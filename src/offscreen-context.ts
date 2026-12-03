/**
 * WebGL2 contexts for canvases a page creates (document.createElement("canvas")
 * then getContext("webgl2")), as a browser gives each canvas its own context.
 * Babylon's DumpTools (the glTF serializer's texture export, screenshots of
 * raw data) render into such a canvas with a second engine and encode it
 * with toBlob; it threw "DumpData: No WebGL context available".
 *
 * Each canvas gets its own EGL context on the page's display (no shared
 * objects, as between browser contexts), with the WebGL2 shim over it. The
 * page's own context stays the one current between calls: every method of
 * this shim makes its context current and restores the previous one, so the
 * page's engine and an OpenXR session bound to the page's context never see
 * the switch, at two eglMakeCurrent calls per call on this context.
 *
 * The drawing buffer is an RGBA8 texture of the canvas's size, followed
 * when the canvas is resized, and starts cleared (webgl #7).
 */
import koffi from "koffi";
import { GL_CONSTANTS as C } from "./generated/gl-constants.gen.js";
import { createSecondGlesContext, headlessGlesContext } from "./gles-ffi.js";
import { createWebGL2Context, type WebGL2Shim, type WebGL2ShimExtras } from "./webgl2-shim.js";
import { setCanvasWebGLFactory } from "@kirknock/node-openxr-core/platform/canvas-2d.js";
import type { XrEnvDebug } from "@kirknock/node-openxr-core/config/xr-env-debug.js";

interface SizedCanvas {
  width: number;
  height: number;
}

/** A canvas's own WebGL2 context, and a readback of its drawing buffer. */
export interface OffscreenWebGL2 {
  gl: WebGL2Shim & WebGL2ShimExtras;
  /** The drawing buffer, top row first, RGBA as GL has it. */
  readPixels(): { data: Uint8Array; width: number; height: number };
}

const address = (pointer: unknown): bigint => (pointer === null || pointer === undefined ? 0n : BigInt(koffi.address(pointer)));

/** A new WebGL2 context for `canvas`, or null when no page GLES context exists. */
export function createOffscreenWebGL2(canvas: SizedCanvas, debug: XrEnvDebug): OffscreenWebGL2 | null {
  const base = headlessGlesContext();
  if (base === null) return null;
  const context = createSecondGlesContext(base);
  const { display, egl } = base;

  let depth = 0;
  let previous: unknown = null;
  const enter = (): void => {
    if (depth++ > 0) return;
    previous = egl.getCurrentContext();
    if (address(previous) !== address(context)) egl.makeCurrent(display, null, null, context);
  };
  const leave = (): void => {
    if (--depth > 0) return;
    if (address(previous) !== address(context)) egl.makeCurrent(display, null, null, previous);
  };

  enter();
  let gl: WebGL2Shim & WebGL2ShimExtras;
  try {
    gl = createWebGL2Context(debug);
  } finally {
    leave();
  }
  const raw = gl.raw;
  // The methods followCanvas and readPixels use, before the wrapping below routes them through followCanvas.
  const setTarget = gl.setDefaultFramebufferTarget.bind(gl);
  const readTexture = gl.readForeignTexturePixels.bind(gl);

  // The drawing buffer: a texture of the canvas's size, made the default framebuffer.
  let target = 0;
  let defaultBefore = 0;
  let size = { width: 0, height: 0 };
  const integer = (pname: number): number => {
    const out = new Int32Array(1);
    raw.glGetIntegerv(pname, out);
    return out[0];
  };
  const followCanvas = (): void => {
    const width = Math.max(1, Math.floor(canvas.width));
    const height = Math.max(1, Math.floor(canvas.height));
    if (target !== 0 && width === size.width && height === size.height) return;
    const bindings = [integer(C.TEXTURE_BINDING_2D), integer(C.DRAW_FRAMEBUFFER_BINDING), integer(C.READ_FRAMEBUFFER_BINDING)];
    if (target === 0) {
      const names = new Uint32Array(1);
      raw.glGenTextures(1, names);
      target = names[0];
    }
    raw.glBindTexture(C.TEXTURE_2D, target);
    raw.glTexImage2D(C.TEXTURE_2D, 0, C.RGBA8, width, height, 0, C.RGBA, C.UNSIGNED_BYTE, new Uint8Array(width * height * 4));
    raw.glBindTexture(C.TEXTURE_2D, bindings[0]);
    setTarget(target, width, height); // leaves the default framebuffer (an FBO on the target) bound
    // A page framebuffer bound before stays bound; GL's 0 (none, surfaceless)
    // or the default framebuffer means WebGL's default: the one now bound.
    const defaultName = integer(C.DRAW_FRAMEBUFFER_BINDING);
    if (bindings[1] !== 0 && bindings[1] !== defaultName && bindings[1] !== defaultBefore) raw.glBindFramebuffer(C.DRAW_FRAMEBUFFER, bindings[1]);
    if (bindings[2] !== 0 && bindings[2] !== defaultName && bindings[2] !== defaultBefore) raw.glBindFramebuffer(C.READ_FRAMEBUFFER, bindings[2]);
    defaultBefore = defaultName;
    size = { width, height };
  };
  enter();
  try {
    followCanvas();
  } finally {
    leave();
  }

  // Every method runs on this context, with the drawing buffer at the canvas's size.
  const wrapped = gl as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(wrapped)) {
    if (typeof value !== "function") continue;
    const method = value as (...args: unknown[]) => unknown;
    wrapped[key] = (...args: unknown[]) => {
      enter();
      try {
        followCanvas();
        return method(...args);
      } finally {
        leave();
      }
    };
  }

  return {
    gl,
    readPixels() {
      enter();
      try {
        followCanvas();
        const { width, height } = size;
        // Read through a scratch framebuffer, keeping the page's bindings as they were.
        const bindings = [integer(C.DRAW_FRAMEBUFFER_BINDING), integer(C.READ_FRAMEBUFFER_BINDING), integer(C.PIXEL_PACK_BUFFER_BINDING), integer(C.PACK_ALIGNMENT)];
        raw.glBindBuffer(C.PIXEL_PACK_BUFFER, 0);
        raw.glPixelStorei(C.PACK_ALIGNMENT, 4);
        const rows = readTexture(target, width, height);
        raw.glBindFramebuffer(C.DRAW_FRAMEBUFFER, bindings[0]);
        raw.glBindFramebuffer(C.READ_FRAMEBUFFER, bindings[1]);
        raw.glBindBuffer(C.PIXEL_PACK_BUFFER, bindings[2]);
        raw.glPixelStorei(C.PACK_ALIGNMENT, bindings[3]);
        const data = new Uint8Array(rows.length);
        const stride = width * 4;
        for (let y = 0; y < height; y++) data.set(rows.subarray((height - 1 - y) * stride, (height - y) * stride), y * stride);
        return { data, width, height };
      } finally {
        leave();
      }
    },
  };
}

/**
 * Canvases the page creates get their own WebGL2 context. createBrowserEnvironment
 * installs it on WebGL2 pages; a WebGPU page installs it after creating a GLES
 * context (createHeadlessGlesContext), as a browser offers WebGL there too
 * (Babylon's DumpTools always draw with WebGL).
 */
export function installCanvasWebGL(debug: XrEnvDebug): void {
  setCanvasWebGLFactory((element) => {
    const offscreen = createOffscreenWebGL2(element, debug);
    if (offscreen !== null) (offscreen.gl as unknown as { canvas: unknown }).canvas = element;
    return offscreen;
  });
}
