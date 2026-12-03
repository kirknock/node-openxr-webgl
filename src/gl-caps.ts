/**
 * The shim's capability queries: getParameter with WebGL's return shapes,
 * browser-style VERSION strings, and getExtension — WebGL1-era caps that
 * WebGL2 folded into core reported present, the float render-target and
 * anisotropy extensions mapped onto the native ones, and
 * OES_draw_buffers_indexed over the ES 3.2 indexed-state entry points.
 */
import { GL_CONSTANTS as C } from "./generated/gl-constants.gen.js";
import type { RawGl } from "./gles3-bindings.js";
import { debugLogger } from "@kirknock/node-openxr-core/log.js";
import type { XrEnvDebug } from "@kirknock/node-openxr-core/config/xr-env-debug.js";

const UNMASKED_VENDOR = 0x9245; // WEBGL_debug_renderer_info
const UNMASKED_RENDERER = 0x9246;

const STRING_PARAMS = new Set<number>([C.VERSION, C.RENDERER, C.VENDOR, C.SHADING_LANGUAGE_VERSION]);
/** getParameter pnames returning arrays: pname -> [component count, float?]. */
const ARRAY_PARAMS = new Map<number, readonly [number, boolean]>([
  [C.ALIASED_POINT_SIZE_RANGE, [2, true]],
  [C.ALIASED_LINE_WIDTH_RANGE, [2, true]],
  [C.MAX_VIEWPORT_DIMS, [2, false]],
  [C.SCISSOR_BOX, [4, false]],
  [C.VIEWPORT, [4, false]],
  [C.COLOR_CLEAR_VALUE, [4, true]],
  [C.BLEND_COLOR, [4, true]],
]);
const BOOLEAN_PARAMS = new Set<number>([C.DEPTH_WRITEMASK]);
const FLOAT_PARAMS = new Set<number>([C.MAX_TEXTURE_MAX_ANISOTROPY_EXT]);

export function capabilityMethods(raw: RawGl, debug: XrEnvDebug) {
  /** Extensions Babylon probes and the shim does not offer — routine, so debug only. */
  const extensionProbeLog = debugLogger(debug, "gl", "webgl2-shim");
  const esVersion = /OpenGL ES (\d+)\.(\d+)/.exec(String(raw.glGetString(C.VERSION)));
  const esAtLeast32 = esVersion !== null && Number(esVersion[1]) * 10 + Number(esVersion[2]) >= 32;
  const probedMissingExtensions = new Set<string>();

  const stringFor = (pname: number): string => {
    const native = String(raw.glGetString(pname));
    if (native.startsWith("WebGL")) return native;
    if (pname === C.VERSION) return `WebGL 2.0 (${native})`;
    if (pname === C.SHADING_LANGUAGE_VERSION) return `WebGL 2.0 GLSL ES 3.00 (${native})`;
    return native;
  };
  const extensions = (): string[] =>
    String(raw.glGetString(C.EXTENSIONS))
      .split(" ")
      .filter((s) => s.length > 0);

  const indexedEntryPoints = ["glEnablei", "glDisablei", "glBlendEquationSeparatei", "glBlendFuncSeparatei", "glColorMaski"];
  let drawBuffersIndexedExtension: object | null | undefined;
  const drawBuffersIndexed = (): object | null => {
    if (drawBuffersIndexedExtension !== undefined) return drawBuffersIndexedExtension;
    const native = new Set(extensions());
    const supported =
      (esAtLeast32 || native.has("GL_OES_draw_buffers_indexed") || native.has("GL_EXT_draw_buffers_indexed")) &&
      indexedEntryPoints.every((fn) => raw[fn] !== undefined);
    const bool = (v: boolean): number => (v ? 1 : 0);
    drawBuffersIndexedExtension = supported
      ? {
          enableiOES: (target: number, index: number) => raw.glEnablei(target, index),
          disableiOES: (target: number, index: number) => raw.glDisablei(target, index),
          blendEquationiOES: (buf: number, mode: number) => raw.glBlendEquationSeparatei(buf, mode, mode),
          blendEquationSeparateiOES: (buf: number, modeRGB: number, modeAlpha: number) => raw.glBlendEquationSeparatei(buf, modeRGB, modeAlpha),
          blendFunciOES: (buf: number, src: number, dst: number) => raw.glBlendFuncSeparatei(buf, src, dst, src, dst),
          blendFuncSeparateiOES: (buf: number, srcRGB: number, dstRGB: number, srcAlpha: number, dstAlpha: number) =>
            raw.glBlendFuncSeparatei(buf, srcRGB, dstRGB, srcAlpha, dstAlpha),
          colorMaskiOES: (buf: number, r: boolean, g: boolean, b: boolean, a: boolean) => raw.glColorMaski(buf, bool(r), bool(g), bool(b), bool(a)),
        }
      : null;
    return drawBuffersIndexedExtension;
  };

  const extensionFor = (name: string): object | null => {
    if (name === "WEBGL_debug_renderer_info") {
      return { UNMASKED_VENDOR_WEBGL: UNMASKED_VENDOR, UNMASKED_RENDERER_WEBGL: UNMASKED_RENDERER };
    }
    const native = new Set(extensions());
    if (name === "EXT_texture_filter_anisotropic" || name === "WEBKIT_EXT_texture_filter_anisotropic") {
      // Every name Babylon reads off this extension (spec:
      // MAX_TEXTURE_MAX_ANISOTROPY_EXT; Babylon's state code also reads
      // TEXTURE_MAX_ANISOTROPY_EXT / MAX_ANISOTROPY_EXT).
      return native.has("GL_EXT_texture_filter_anisotropic")
        ? {
            MAX_TEXTURE_MAX_ANISOTROPY_EXT: C.MAX_TEXTURE_MAX_ANISOTROPY_EXT,
            TEXTURE_MAX_ANISOTROPY_EXT: C.TEXTURE_MAX_ANISOTROPY_EXT,
            MAX_ANISOTROPY_EXT: C.TEXTURE_MAX_ANISOTROPY_EXT,
          }
        : null;
    }
    // WebGL1-era caps that WebGL2 folded into core — reporting them as
    // present matches the browser behavior Babylon expects.
    if (name === "OES_element_index_uint" || name === "OES_texture_float" || name === "OES_texture_half_float") {
      return {};
    }
    // Float render targets / filtering / blending: core in GLES 3.2 or a
    // native extension. Without them Babylon silently drops float and
    // half-float render targets to 8-bit.
    if (name === "EXT_color_buffer_float") {
      return esAtLeast32 || native.has("GL_EXT_color_buffer_float") ? {} : null;
    }
    if (name === "EXT_color_buffer_half_float") {
      return esAtLeast32 || native.has("GL_EXT_color_buffer_half_float") || native.has("GL_EXT_color_buffer_float")
        ? {
            RGBA16F_EXT: C.RGBA16F,
            RGB16F_EXT: C.RGB16F,
            FRAMEBUFFER_ATTACHMENT_COMPONENT_TYPE_EXT: C.FRAMEBUFFER_ATTACHMENT_COMPONENT_TYPE,
            UNSIGNED_NORMALIZED_EXT: C.UNSIGNED_NORMALIZED,
          }
        : null;
    }
    if ((name === "OES_texture_float_linear" || name === "EXT_float_blend") && native.has(`GL_${name}`)) return {};
    // Per-draw-buffer blend state: core in GLES 3.2 (glEnablei, glBlendFuncSeparatei,
    // ...), resolved optionally in gles3-bindings.ts. Without it Babylon's
    // caps.blendParametersPerTarget is false, and the geometry buffer renderer
    // and FrameGraph geometry tasks refuse transparent mesh-blending tags.
    if (name === "OES_draw_buffers_indexed") return drawBuffersIndexed();
    // Lets Babylon poll for link completion instead of waiting on LINK_STATUS,
    // so a material's first use does not stall the frame on its shaders.
    if (name === "KHR_parallel_shader_compile" && native.has("GL_KHR_parallel_shader_compile")) {
      return { COMPLETION_STATUS_KHR: C.COMPLETION_STATUS_KHR };
    }
    if (!probedMissingExtensions.has(name)) {
      probedMissingExtensions.add(name);
      extensionProbeLog.info(`getExtension("${name}") -> null`);
    }
    return null;
  };

  return {
    getError: (): number => Number(raw.glGetError()),
    getParameter: (pname: number): unknown => {
      if (STRING_PARAMS.has(pname)) return stringFor(pname);
      if (pname === UNMASKED_VENDOR) return String(raw.glGetString(C.VENDOR));
      if (pname === UNMASKED_RENDERER) return String(raw.glGetString(C.RENDERER));
      if (pname === C.COMPRESSED_TEXTURE_FORMATS) {
        const count = new Int32Array(1);
        raw.glGetIntegerv(C.NUM_COMPRESSED_TEXTURE_FORMATS, count);
        const out = new Int32Array(Math.max(0, count[0]));
        if (count[0] > 0) raw.glGetIntegerv(C.COMPRESSED_TEXTURE_FORMATS, out);
        return out;
      }
      const array = ARRAY_PARAMS.get(pname);
      if (array !== undefined) {
        const [components, float] = array;
        const out = float ? new Float32Array(components) : new Int32Array(components);
        (float ? raw.glGetFloatv : raw.glGetIntegerv)(pname, out);
        return out;
      }
      if (BOOLEAN_PARAMS.has(pname)) {
        const out = new Uint8Array(1);
        raw.glGetBooleanv(pname, out);
        return out[0] !== 0;
      }
      const out = FLOAT_PARAMS.has(pname) ? new Float32Array(1) : new Int32Array(1);
      (FLOAT_PARAMS.has(pname) ? raw.glGetFloatv : raw.glGetIntegerv)(pname, out);
      return out[0];
    },
    getSupportedExtensions: (): string[] => extensions().map((e) => e.toLowerCase()),
    getExtension: (name: string): object | null => extensionFor(name),
    getIndexedParameter: (target: number, index: number): number => {
      const out = new Int32Array(1);
      raw.glGetIntegeri_v(target, index, out);
      return out[0];
    },
    getInternalformatParameter: (target: number, internalformat: number, pname: number): Int32Array => {
      const len = new Int32Array(1);
      raw.glGetInternalformativ(target, internalformat, pname, 0, len);
      const out = new Int32Array(Math.max(0, len[0]));
      if (len[0] > 0) raw.glGetInternalformativ(target, internalformat, pname, out.length, out);
      return out;
    },
  };
}
