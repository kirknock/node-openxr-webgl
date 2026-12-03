/**
 * WebGL2 API shim over the process's current GLES 3.x context (koffi FFI).
 *
 * The EGL context created by gles-ffi.ts is already current on this
 * thread and is GLES 3.0+ — the same feature level WebGL2 exposes — so this
 * shim is a thin adapter: GL object handles become JS wrapper objects,
 * WebGL's dynamic typing is resolved with small dispatch tables, and calls
 * pass straight through to libGLESv2.so.2. This is what lets Babylon's
 * WebGL2 Engine live on the SAME context that owns the OpenXR swapchain GL
 * textures (direct-to-swapchain rendering) with no GPU copy.
 *
 * This file holds the state, buffer, vertex-array, drawing, framebuffer and
 * sync methods and assembles the rest:
 *  - gl-objects.ts: the wrapper objects (textures carry a `foreign` flag:
 *    runtime-owned swapchain names the engine may not delete).
 *  - tex-upload.ts: textures and samplers; UNPACK_FLIP_Y applied on the CPU,
 *    DOM-source overloads for decoded images, 2D canvases and ImageData.
 *  - default-framebuffer.ts: what bindFramebuffer(null) binds — a dummy, or
 *    the acquired swapchain image (setDefaultFramebufferTarget).
 *  - gl-programs.ts: shaders, programs and uniforms.
 *  - gl-caps.ts: getParameter (browser-style VERSION strings) and extensions.
 *
 * XR_GL_DEBUG=1 wraps every call with a glGetError check.
 */
import koffi from "koffi";
import type { XrEnvDebug } from "@kirknock/node-openxr-core/config/xr-env-debug.js";
import { GL_CONSTANTS } from "./generated/gl-constants.gen.js";
import { loadGles3, type RawFn, type RawGl } from "./gles3-bindings.js";
import { logger } from "@kirknock/node-openxr-core/log.js";
import {
  deleteObject,
  genObject,
  GlBuffer,
  GlFramebuffer,
  GlProgram,
  GlQuery,
  GlRenderbuffer,
  GlSync,
  GlTexture,
  GlTransformFeedback,
  GlVertexArray,
  nameOf,
} from "./gl-objects.js";
import { textureMethods } from "./tex-upload.js";
import { DefaultFramebuffer } from "./default-framebuffer.js";
import { programMethods } from "./gl-programs.js";
import { capabilityMethods } from "./gl-caps.js";

export { GlTexture } from "./gl-objects.js";

const webgl2ShimLog = logger("webgl2-shim");
const C = GL_CONSTANTS;

/** WebGL accepts DEPTH_STENCIL as a renderbuffer format; GLES 3 needs the sized one. */
const sizedRenderbufferFormat = (format: number): number => (format === C.DEPTH_STENCIL ? C.DEPTH24_STENCIL8 : format);

/**
 * Bytes of elements [offset, offset + length) of `view` (length 0: to the
 * end): WebGL2's srcOffset/length (bufferData, bufferSubData) and
 * dstOffset/length (getBufferSubData) count elements of the view's type.
 */
function elementBytes(view: ArrayBufferView, offset: number, length: number): ArrayBufferView {
  if (offset === 0 && length === 0) return view;
  const size = (view as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
  const start = offset * size;
  return new Uint8Array(view.buffer, view.byteOffset + start, length > 0 ? length * size : view.byteLength - start);
}

/**
 * Ensures globalThis.WebGL2RenderingContext exists with the full enum set
 * as STATIC constants — Babylon reads e.g. WebGL2RenderingContext.SRGB
 * directly off the class (thinEngine _initGLContext). Patches statics onto
 * an existing (empty) stub — e.g. IWER's — instead of replacing it.
 */
export function installWebGL2GlobalClasses(): void {
  const G = globalThis as Record<string, unknown>;
  let cls = G.WebGL2RenderingContext as (new () => unknown) | undefined;
  if (typeof cls !== "function") {
    cls = class WebGL2RenderingContext {};
    G.WebGL2RenderingContext = cls;
  }
  const target = cls as unknown as Record<string, unknown>;
  for (const [name, value] of Object.entries(GL_CONSTANTS)) {
    if (target[name] === undefined) target[name] = value;
  }
  if (G.WebGLRenderingContext === undefined) {
    G.WebGLRenderingContext = cls;
  }
}

function shimMethods(raw: RawGl, defaultFramebuffer: DefaultFramebuffer, textures: ReturnType<typeof textureMethods>["methods"], debug: XrEnvDebug) {
  const missingMethodCalls = new Set<string>();
  /** The GL framebuffer bound for `binding` (DRAW_/READ_FRAMEBUFFER_BINDING). */
  const boundFramebuffer = (binding: number): number => {
    const out = new Int32Array(1);
    raw.glGetIntegerv(binding, out);
    return out[0];
  };
  /** WebGL2's indexed state is ES 3.2: calls `fn` when the driver has it, else warns once. */
  const optional = (method: string, fn: RawFn | undefined, call: (fn: RawFn) => void): void => {
    if (fn !== undefined) {
      call(fn);
    } else if (!missingMethodCalls.has(method)) {
      missingMethodCalls.add(method);
      webgl2ShimLog.warn(`${method}: driver lacks the ES 3.2 entry point`);
    }
  };
  const b = (flag: boolean): number => (flag ? 1 : 0);

  return {
    // --- properties ---------------------------------------------------------
    canvas: null as unknown,
    isContextLost: () => false,
    getContextAttributes: () => ({
      alpha: false,
      antialias: false,
      depth: true,
      stencil: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: "default",
      failIfMajorPerformanceCaveat: false,
      desynchronized: false,
    }),

    // --- state --------------------------------------------------------------
    blendColor: (r: number, g: number, bl: number, a: number) => raw.glBlendColor(r, g, bl, a),
    blendEquation: (mode: number) => raw.glBlendEquation(mode),
    blendEquationSeparate: (modeRGB: number, modeAlpha: number) => raw.glBlendEquationSeparate(modeRGB, modeAlpha),
    blendFunc: (sf: number, df: number) => raw.glBlendFunc(sf, df),
    blendFuncSeparate: (srcRGB: number, dstRGB: number, srcA: number, dstA: number) => raw.glBlendFuncSeparate(srcRGB, dstRGB, srcA, dstA),
    clear: (mask: number) => raw.glClear(mask),
    clearColor: (r: number, g: number, bl: number, a: number) => raw.glClearColor(r, g, bl, a),
    clearDepth: (d: number) => raw.glClearDepthf(d),
    clearStencil: (s: number) => raw.glClearStencil(s),
    colorMask: (r: boolean, g: boolean, bl: boolean, a: boolean) => raw.glColorMask(b(r), b(g), b(bl), b(a)),
    cullFace: (mode: number) => raw.glCullFace(mode),
    depthFunc: (func: number) => raw.glDepthFunc(func),
    depthMask: (flag: boolean) => raw.glDepthMask(b(flag)),
    depthRange: (n: number, f: number) => raw.glDepthRangef(n, f),
    disable: (cap: number) => raw.glDisable(cap),
    enable: (cap: number) => raw.glEnable(cap),
    isEnabled: (cap: number): boolean => Number(raw.glIsEnabled(cap)) !== 0,
    finish: () => raw.glFinish(),
    flush: () => raw.glFlush(),
    frontFace: (mode: number) => raw.glFrontFace(mode),
    lineWidth: (w: number) => raw.glLineWidth(w),
    polygonOffset: (factor: number, units: number) => raw.glPolygonOffset(factor, units),
    sampleCoverage: (value: number, invert: boolean) => raw.glSampleCoverage(value, b(invert)),
    hint: (target: number, mode: number) => raw.glHint(target, mode),
    scissor: (x: number, y: number, w: number, h: number) => raw.glScissor(x, y, w, h),
    stencilFunc: (func: number, ref: number, mask: number) => raw.glStencilFunc(func, ref, mask),
    stencilFuncSeparate: (face: number, func: number, ref: number, mask: number) => raw.glStencilFuncSeparate(face, func, ref, mask),
    stencilMask: (mask: number) => raw.glStencilMask(mask),
    stencilMaskSeparate: (face: number, mask: number) => raw.glStencilMaskSeparate(face, mask),
    stencilOp: (sfail: number, dpfail: number, dppass: number) => raw.glStencilOp(sfail, dpfail, dppass),
    stencilOpSeparate: (face: number, sfail: number, dpfail: number, dppass: number) => raw.glStencilOpSeparate(face, sfail, dpfail, dppass),
    viewport: (x: number, y: number, w: number, h: number) => raw.glViewport(x, y, w, h),

    // WebGL2 indexed state (ES 3.2 entry points, resolved optionally)
    blendEquationIndexed: (mode: number, index: number) =>
      optional("blendEquationIndexed", raw.glBlendEquationSeparatei, (f) => f(index, mode, mode)),
    blendEquationSeparateIndexed: (modeRGB: number, modeAlpha: number, index: number) =>
      optional("blendEquationSeparateIndexed", raw.glBlendEquationSeparatei, (f) => f(index, modeRGB, modeAlpha)),
    blendFuncIndexed: (src: number, dst: number, index: number) =>
      optional("blendFuncIndexed", raw.glBlendFuncSeparatei, (f) => f(index, src, dst, src, dst)),
    blendFuncSeparateIndexed: (srcRGB: number, dstRGB: number, srcA: number, dstA: number, index: number) =>
      optional("blendFuncSeparateIndexed", raw.glBlendFuncSeparatei, (f) => f(index, srcRGB, dstRGB, srcA, dstA)),
    colorMaskIndexed: (r: boolean, g: boolean, bl: boolean, a: boolean, index: number) =>
      optional("colorMaskIndexed", raw.glColorMaski, (f) => f(index, b(r), b(g), b(bl), b(a))),
    disableIndexed: (target: number, index: number) => optional("disableIndexed", raw.glDisablei, (f) => f(target, index)),
    enableIndexed: (target: number, index: number) => optional("enableIndexed", raw.glEnablei, (f) => f(target, index)),

    ...textures,

    // --- buffers ------------------------------------------------------------
    bindBuffer: (target: number, buffer: GlBuffer | null) => raw.glBindBuffer(target, nameOf(buffer)),
    createBuffer: (): GlBuffer | null => genObject(raw.glGenBuffers, GlBuffer),
    deleteBuffer: (buffer: GlBuffer | null) => deleteObject(raw.glDeleteBuffers, buffer),
    bindBufferBase: (target: number, index: number, buffer: GlBuffer | null) => raw.glBindBufferBase(target, index, nameOf(buffer)),
    bindBufferRange: (target: number, index: number, buffer: GlBuffer | null, offset: number, size: number) =>
      raw.glBindBufferRange(target, index, nameOf(buffer), offset, size),
    bufferData: (target: number, srcDataOrSize: ArrayBufferView | number, usage: number, srcOffset = 0, length = 0) => {
      if (typeof srcDataOrSize === "number") {
        raw.glBufferData(target, srcDataOrSize, null, usage);
        return;
      }
      const data = elementBytes(srcDataOrSize, srcOffset, length);
      raw.glBufferData(target, data.byteLength, data, usage);
    },
    bufferSubData: (target: number, dstByteOffset: number, srcData: ArrayBufferView, srcOffset = 0, length = 0) => {
      const data = elementBytes(srcData, srcOffset, length);
      raw.glBufferSubData(target, dstByteOffset, data.byteLength, data);
    },
    copyBufferSubData: (readTarget: number, writeTarget: number, readOffset: number, writeOffset: number, size: number) =>
      raw.glCopyBufferSubData(readTarget, writeTarget, readOffset, writeOffset, size),
    // GLES 3 has no glGetBufferSubData (desktop GL; it fails with
    // INVALID_OPERATION here): map the range for reading and copy, as
    // browsers implement it on ES.
    getBufferSubData: (target: number, srcByteOffset: number, dstBuffer: ArrayBufferView, dstOffset = 0, length = 0) => {
      const data = elementBytes(dstBuffer, dstOffset, length);
      if (data.byteLength === 0) return;
      const mapped = raw.glMapBufferRange(target, srcByteOffset, data.byteLength, C.MAP_READ_BIT);
      if (mapped === null || mapped === undefined) return; // GL error set (e.g. range outside the buffer)
      try {
        new Uint8Array(data.buffer, data.byteOffset, data.byteLength).set(new Uint8Array(koffi.view(mapped, data.byteLength)));
      } finally {
        raw.glUnmapBuffer(target);
      }
    },
    getBufferParameter: (target: number, pname: number): number => {
      const out = new Int32Array(1);
      raw.glGetBufferParameteriv(target, pname, out);
      return out[0];
    },

    // --- vertex arrays ------------------------------------------------------
    bindVertexArray: (vao: GlVertexArray | null) => raw.glBindVertexArray(nameOf(vao)),
    createVertexArray: (): GlVertexArray | null => genObject(raw.glGenVertexArrays, GlVertexArray),
    deleteVertexArray: (vao: GlVertexArray | null) => deleteObject(raw.glDeleteVertexArrays, vao),
    isVertexArray: (vao: GlVertexArray | null): boolean => vao != null && Number(raw.glIsVertexArray(vao.name)) !== 0,
    disableVertexAttribArray: (index: number) => raw.glDisableVertexAttribArray(index),
    enableVertexAttribArray: (index: number) => raw.glEnableVertexAttribArray(index),
    vertexAttribDivisor: (index: number, divisor: number) => raw.glVertexAttribDivisor(index, divisor),
    // Constant attribute values; the 1-3 component forms fill the rest with (0, 0, 1) as GL does.
    vertexAttrib1f: (index: number, x: number) => raw.glVertexAttrib4f(index, x, 0, 0, 1),
    vertexAttrib2f: (index: number, x: number, y: number) => raw.glVertexAttrib4f(index, x, y, 0, 1),
    vertexAttrib3f: (index: number, x: number, y: number, z: number) => raw.glVertexAttrib4f(index, x, y, z, 1),
    vertexAttrib4f: (index: number, x: number, y: number, z: number, w: number) => raw.glVertexAttrib4f(index, x, y, z, w),
    vertexAttrib1fv: (index: number, v: ArrayLike<number>) => raw.glVertexAttrib4f(index, v[0], 0, 0, 1),
    vertexAttrib2fv: (index: number, v: ArrayLike<number>) => raw.glVertexAttrib4f(index, v[0], v[1], 0, 1),
    vertexAttrib3fv: (index: number, v: ArrayLike<number>) => raw.glVertexAttrib4f(index, v[0], v[1], v[2], 1),
    vertexAttrib4fv: (index: number, v: ArrayLike<number>) => raw.glVertexAttrib4f(index, v[0], v[1], v[2], v[3]),
    vertexAttribI4i: (index: number, x: number, y: number, z: number, w: number) => raw.glVertexAttribI4i(index, x, y, z, w),
    vertexAttribI4ui: (index: number, x: number, y: number, z: number, w: number) => raw.glVertexAttribI4ui(index, x, y, z, w),
    vertexAttribI4iv: (index: number, v: ArrayLike<number>) => raw.glVertexAttribI4i(index, v[0], v[1], v[2], v[3]),
    vertexAttribI4uiv: (index: number, v: ArrayLike<number>) => raw.glVertexAttribI4ui(index, v[0], v[1], v[2], v[3]),
    vertexAttribPointer: (index: number, size: number, type: number, normalized: boolean, stride: number, offset: number) =>
      raw.glVertexAttribPointer(index, size, type, b(normalized), stride, offset),
    vertexAttribIPointer: (index: number, size: number, type: number, stride: number, offset: number) =>
      raw.glVertexAttribIPointer(index, size, type, stride, offset),
    getVertexAttrib: (index: number, pname: number): number | Float32Array => {
      if (pname === C.CURRENT_VERTEX_ATTRIB) {
        const out = new Float32Array(4);
        raw.glGetVertexAttribfv(index, pname, out);
        return out;
      }
      const out = new Int32Array(1);
      raw.glGetVertexAttribiv(index, pname, out);
      return out[0];
    },

    // --- drawing ------------------------------------------------------------
    drawArrays: (mode: number, first: number, count: number) => raw.glDrawArrays(mode, first, count),
    drawElements: (mode: number, count: number, type: number, offset: number) => raw.glDrawElements(mode, count, type, offset),
    drawArraysInstanced: (mode: number, first: number, count: number, instanceCount: number) =>
      raw.glDrawArraysInstanced(mode, first, count, instanceCount),
    drawElementsInstanced: (mode: number, count: number, type: number, offset: number, instanceCount: number) =>
      raw.glDrawElementsInstanced(mode, count, type, offset, instanceCount),
    // WebGL's default framebuffer takes [BACK] / BACK; the FBO standing in for
    // it takes COLOR_ATTACHMENT0 (Babylon's frame graphs clear the canvas
    // through drawBuffers([BACK]), an INVALID_OPERATION on the FBO).
    drawBuffers: (buffers: ArrayLike<number>) => {
      const onDefault = boundFramebuffer(C.DRAW_FRAMEBUFFER_BINDING) === defaultFramebuffer.name();
      raw.glDrawBuffers(buffers.length, Int32Array.from(buffers, (x) => (onDefault && x === C.BACK ? C.COLOR_ATTACHMENT0 : x)));
    },
    readBuffer: (src: number) => {
      const onDefault = boundFramebuffer(C.READ_FRAMEBUFFER_BINDING) === defaultFramebuffer.name();
      raw.glReadBuffer(onDefault && src === C.BACK ? C.COLOR_ATTACHMENT0 : src);
    },
    clearBufferfv: (buffer: number, drawbuffer: number, values: ArrayLike<number>) => raw.glClearBufferfv(buffer, drawbuffer, Float32Array.from(values)),
    clearBufferiv: (buffer: number, drawbuffer: number, values: ArrayLike<number>) => raw.glClearBufferiv(buffer, drawbuffer, Int32Array.from(values)),
    clearBufferuiv: (buffer: number, drawbuffer: number, values: ArrayLike<number>) => raw.glClearBufferuiv(buffer, drawbuffer, Int32Array.from(values)),
    clearBufferfi: (buffer: number, drawbuffer: number, depth: number, stencil: number) => raw.glClearBufferfi(buffer, drawbuffer, depth, stencil),

    // --- transform feedback -------------------------------------------------
    bindTransformFeedback: (target: number, tf: GlTransformFeedback | null) => raw.glBindTransformFeedback(target, nameOf(tf)),
    createTransformFeedback: (): GlTransformFeedback | null => genObject(raw.glGenTransformFeedbacks, GlTransformFeedback),
    deleteTransformFeedback: (tf: GlTransformFeedback | null) => deleteObject(raw.glDeleteTransformFeedbacks, tf),
    beginTransformFeedback: (mode: number) => raw.glBeginTransformFeedback(mode),
    endTransformFeedback: () => raw.glEndTransformFeedback(),
    pauseTransformFeedback: () => raw.glPauseTransformFeedback(),
    resumeTransformFeedback: () => raw.glResumeTransformFeedback(),
    transformFeedbackVaryings: (program: GlProgram, varyings: string[], bufferMode: number) =>
      raw.glTransformFeedbackVaryings(program.name, varyings.length, varyings, bufferMode),

    // --- framebuffers -------------------------------------------------------
    bindFramebuffer: (target: number, fb: GlFramebuffer | null) =>
      raw.glBindFramebuffer(target, fb === null || fb === undefined ? defaultFramebuffer.name() : fb.name),
    createFramebuffer: (): GlFramebuffer | null => genObject(raw.glGenFramebuffers, GlFramebuffer),
    deleteFramebuffer: (fb: GlFramebuffer | null) => deleteObject(raw.glDeleteFramebuffers, fb),
    checkFramebufferStatus: (target: number): number => Number(raw.glCheckFramebufferStatus(target)),
    framebufferTexture2D: (target: number, attachment: number, textarget: number, texture: GlTexture | null, level: number) =>
      raw.glFramebufferTexture2D(target, attachment, textarget, nameOf(texture), level),
    framebufferTextureLayer: (target: number, attachment: number, texture: GlTexture | null, level: number, layer: number) =>
      raw.glFramebufferTextureLayer(target, attachment, nameOf(texture), level, layer),
    framebufferRenderbuffer: (target: number, attachment: number, renderbuffertarget: number, rb: GlRenderbuffer | null) =>
      raw.glFramebufferRenderbuffer(target, attachment, renderbuffertarget, nameOf(rb)),
    blitFramebuffer: (sx0: number, sy0: number, sx1: number, sy1: number, dx0: number, dy0: number, dx1: number, dy1: number, mask: number, filter: number) =>
      raw.glBlitFramebuffer(sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, mask, filter),
    invalidateFramebuffer: (target: number, attachments: ArrayLike<number>) =>
      raw.glInvalidateFramebuffer(target, attachments.length, Int32Array.from(attachments)),
    invalidateSubFramebuffer: (target: number, attachments: ArrayLike<number>, x: number, y: number, w: number, h: number) =>
      raw.glInvalidateSubFramebuffer(target, attachments.length, Int32Array.from(attachments), x, y, w, h),
    getFramebufferAttachmentParameter: (target: number, attachment: number, pname: number): number => {
      const out = new Int32Array(1);
      raw.glGetFramebufferAttachmentParameteriv(target, attachment, pname, out);
      return out[0];
    },
    readPixels: (x: number, y: number, w: number, h: number, format: number, type: number, pixels?: ArrayBufferView | number): ArrayBufferView | undefined => {
      // Into the bound PIXEL_PACK_BUFFER (Babylon's async readbacks: PBO + fence).
      if (typeof pixels === "number") {
        raw.glReadPixelsOffset(x, y, w, h, format, type, pixels);
        return undefined;
      }
      const out = pixels ?? (type === C.FLOAT ? new Float32Array(w * h * 4) : new Uint8Array(w * h * 4));
      raw.glReadPixels(x, y, w, h, format, type, out);
      return pixels === undefined ? out : undefined;
    },

    // --- renderbuffers ------------------------------------------------------
    bindRenderbuffer: (target: number, rb: GlRenderbuffer | null) => raw.glBindRenderbuffer(target, nameOf(rb)),
    createRenderbuffer: (): GlRenderbuffer | null => genObject(raw.glGenRenderbuffers, GlRenderbuffer),
    deleteRenderbuffer: (rb: GlRenderbuffer | null) => deleteObject(raw.glDeleteRenderbuffers, rb),
    // Babylon passes DEPTH_STENCIL for any stencil render target, e.g. a post-process's input.
    renderbufferStorage: (target: number, internalformat: number, w: number, h: number) =>
      raw.glRenderbufferStorage(target, sizedRenderbufferFormat(internalformat), w, h),
    renderbufferStorageMultisample: (target: number, samples: number, internalformat: number, w: number, h: number) =>
      raw.glRenderbufferStorageMultisample(target, samples, sizedRenderbufferFormat(internalformat), w, h),
    getRenderbufferParameter: (target: number, pname: number): number => {
      const out = new Int32Array(1);
      raw.glGetRenderbufferParameteriv(target, pname, out);
      return out[0];
    },

    ...programMethods(raw),

    // --- sync / queries -----------------------------------------------------
    fenceSync: (condition: number, flags: number): GlSync | null => {
      const ptr = raw.glFenceSync(condition, flags);
      return ptr !== null && ptr !== undefined ? new GlSync(ptr) : null;
    },
    clientWaitSync: (sync: GlSync, flags: number, timeout: number): number => Number(raw.glClientWaitSync(sync.ptr, flags, timeout)),
    waitSync: (sync: GlSync, flags: number, timeout: number) => raw.glWaitSync(sync.ptr, flags, timeout),
    deleteSync: (sync: GlSync | null) => {
      if (sync !== null && sync !== undefined) raw.glDeleteSync(sync.ptr);
    },
    getSyncParameter: (sync: GlSync, pname: number): number => {
      const len = new Int32Array(1);
      const out = new Int32Array(1);
      raw.glGetSynciv(sync.ptr, pname, 1, len, out);
      return out[0];
    },
    createQuery: (): GlQuery | null => genObject(raw.glGenQueries, GlQuery),
    deleteQuery: (q: GlQuery | null) => deleteObject(raw.glDeleteQueries, q),
    beginQuery: (target: number, q: GlQuery) => raw.glBeginQuery(target, q.name),
    endQuery: (target: number) => raw.glEndQuery(target),
    getQuery: (target: number, pname: number): GlQuery | number | null => {
      const out = new Int32Array(1);
      raw.glGetQueryiv(target, pname, out);
      if (pname === C.QUERY_COUNTER_BITS_EXT) return out[0];
      return out[0] !== 0 ? new GlQuery(out[0]) : null;
    },
    getQueryParameter: (q: GlQuery, pname: number): boolean | number => {
      const out = new Uint32Array(1);
      raw.glGetQueryObjectuiv(q.name, pname, out);
      if (pname === C.QUERY_RESULT_AVAILABLE) return out[0] !== 0;
      return out[0];
    },

    ...capabilityMethods(raw, debug),
  };
}

/**
 * The shim as TypeScript sees it: the WebGL2RenderingContext methods it
 * implements (duck-typed). The GL constants are on the object as well, as on
 * a real context; code reads them from GL_CONSTANTS.
 */
export type WebGL2Shim = ReturnType<typeof shimMethods> & {
  readonly drawingBufferWidth: number;
  readonly drawingBufferHeight: number;
};

export interface WebGL2ShimExtras {
  /** Raw koffi bindings (diagnostics/escape hatch; e.g. glFinish fences). */
  readonly raw: RawGl;
  /** Wraps a foreign (runtime-owned) GL texture name for engine use. */
  wrapForeignTexture(name: number): GlTexture;
  /** Report render surface size for drawingBufferWidth/Height. */
  setDrawingBufferSize(width: number, height: number): void;
  /** Count of refused deletions of foreign textures (test hook). */
  readonly foreignDeleteAttempts: number;
  /**
   * Redirects the WebGL default framebuffer (bindFramebuffer(target, null))
   * to an FBO whose color attachment is the given foreign texture — e.g.
   * the acquired OpenXR swapchain image — plus a shim-owned depth/stencil
   * renderbuffer, and sets drawingBufferWidth/Height to its size. This is
   * what an XRWebGLLayer with a null framebuffer renders into. Leaves the
   * default framebuffer bound. `null` restores the inert stand-in.
   */
  setDefaultFramebufferTarget(colorTexture: number | null, width: number, height: number): void;
  /**
   * Reads RGBA8 pixels out of a foreign (swapchain) texture via a cached
   * scratch FBO. For low-frequency diagnostics only — call while the image
   * is acquired (between rendering and release).
   */
  readForeignTexturePixels(name: number, width: number, height: number): Uint8Array;
}

export function createWebGL2Context(debug: XrEnvDebug): WebGL2Shim & WebGL2ShimExtras {
  const raw = loadGles3();
  if (raw.missing.length > 0) {
    webgl2ShimLog.warn(`not exported by driver: ${raw.missing.join(", ")}`);
  }

  // A GLES context must be current on this thread (created by gles-ffi.ts).
  const version = String(raw.glGetString(C.VERSION));
  if (!version.startsWith("OpenGL ES")) {
    throw new Error(`webgl2-shim: no GLES context current on this thread (glGetString(VERSION)="${version}")`);
  }

  let drawingBufferWidth = 1;
  let drawingBufferHeight = 1;
  const defaultFramebuffer = new DefaultFramebuffer(raw);
  const textures = textureMethods(raw);
  const methods: Record<string, unknown> = shimMethods(raw, defaultFramebuffer, textures.methods, debug);
  const gl: Record<string, unknown> = { ...GL_CONSTANTS, ...methods };

  // XR_GL_DEBUG=1: per-call glGetError assert (huge slowdown; debugging only).
  // XR_GL_DEBUG=1 XR_GL_TRACE=all additionally logs key pipeline calls.
  if (debug.gl) {
    for (const [key, value] of Object.entries(methods)) {
      if (typeof value !== "function") continue;
      const original = value as (...a: unknown[]) => unknown;
      if (
        debug.glTraceAll &&
        /^(compileShader|linkProgram|useProgram|bindFramebuffer|framebufferTexture2D|framebufferRenderbuffer|renderbufferStorage|drawElements|drawArrays|drawElementsInstanced|drawArraysInstanced|bindBufferBase|viewport|enableVertexAttribArray|vertexAttribPointer|texStorage2D)$/.test(key)
      ) {
        gl[key] = (...args: unknown[]) => {
          webgl2ShimLog.info(`${key}(${args.join(",")})`);
          return original(...args);
        };
        continue;
      }
      gl[key] = (...args: unknown[]) => {
        const result = original(...args);
        const err = Number(raw.glGetError());
        if (err !== 0) {
          webgl2ShimLog.warn(
            `GL error 0x${err.toString(16)} after ${key}(${args.map((a) => (typeof a === "object" && a !== null ? "[obj]" : String(a))).join(",")})`,
          );
        }
        return result;
      };
    }
  }

  const extras: Omit<WebGL2ShimExtras, "foreignDeleteAttempts"> = {
    raw,
    wrapForeignTexture: (name) => new GlTexture(name, true),
    setDrawingBufferSize: (w, h) => {
      drawingBufferWidth = w;
      drawingBufferHeight = h;
    },
    readForeignTexturePixels: (name, width, height) => defaultFramebuffer.readForeignTexturePixels(name, width, height),
    setDefaultFramebufferTarget: (colorTexture, width, height) => {
      defaultFramebuffer.setTarget(colorTexture, width, height);
      if (colorTexture !== null) {
        drawingBufferWidth = width;
        drawingBufferHeight = height;
      }
    },
  };
  Object.assign(gl, extras);
  // Properties with live getters (must not be Object.assign'ed as values).
  Object.defineProperties(gl, {
    drawingBufferWidth: { get: () => drawingBufferWidth, enumerable: true },
    drawingBufferHeight: { get: () => drawingBufferHeight, enumerable: true },
    foreignDeleteAttempts: { get: () => textures.stats.foreignDeleteAttempts, enumerable: true },
  });

  return gl as unknown as WebGL2Shim & WebGL2ShimExtras;
}
