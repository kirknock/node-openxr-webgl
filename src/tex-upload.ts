/**
 * The shim's texture methods: creation and deletion (foreign swapchain
 * textures are never deleted), parameters, and uploads with WebGL's
 * semantics on top of GLES:
 *
 *  - UNPACK_FLIP_Y_WEBGL (and the other WebGL-only pixelStorei pnames, which
 *    a GL driver would reject) is applied on the CPU: browsers flip both DOM
 *    sources and ArrayBufferView data, so RGBA8 uploads are flipped here.
 *  - The DOM-source overloads take decoded images from the headless image
 *    polyfill (a Uint8Array subclass with width/height getters), 2D canvases
 *    (read through getImageData) and ImageData — headless has no real DOM
 *    images. Their source sits at a FIXED argument position that shifts the
 *    following args:
 *
 *      texImage2D(target, level, internalformat, format, type, source)     // 6-arg
 *      texSubImage2D(target, level, xoff, yoff, format, type, source)      // 7-arg
 *
 *    Mapped onto the 9-slot signature, the source lands in `border`
 *    (texImage2D) / `format` (texSubImage2D), with the call's format/type in
 *    the `width`/`height` slots. Babylon's bitmap upload (thinEngine
 *    _uploadImageToTexture) uses exactly these forms.
 *    The source's RGBA8 pixels are converted to the call's format, as a
 *    browser converts a DOM source: Babylon uploads .jpg textures as RGB.
 */
import { GL_CONSTANTS as C } from "./generated/gl-constants.gen.js";
import type { RawGl } from "./gles3-bindings.js";
import { deleteObject, genObject, GlSampler, GlTexture, nameOf } from "./gl-objects.js";
import { logger } from "@kirknock/node-openxr-core/log.js";

const webgl2ShimLog = logger("webgl2-shim");

const WEBGL_ONLY_PIXELSTORE = new Set<number>([C.UNPACK_FLIP_Y_WEBGL, C.UNPACK_PREMULTIPLY_ALPHA_WEBGL, C.UNPACK_COLORSPACE_CONVERSION_WEBGL]);

type DomPixels = Uint8Array & { width: number; height: number };

/** CPU vertical flip of an RGBA8 buffer (browser UNPACK_FLIP_Y semantics). */
function flippedCopy(data: Uint8Array, width: number, height: number): Uint8Array {
  const rowBytes = width * 4;
  const out = new Uint8Array(data.length);
  for (let row = 0; row < height; row++) {
    out.set(data.subarray(row * rowBytes, (row + 1) * rowBytes), (height - 1 - row) * rowBytes);
  }
  return out;
}

/**
 * Any DOM-ish texture source as RGBA8 bytes (top row first) + size, or null:
 * a decoded image (already its bytes), a 2D canvas (e.g. @napi-rs/canvas
 * behind document.createElement — read via getImageData, straight alpha like
 * WebGL's default unpack), or an ImageData-like { data, width, height }.
 */
export function asDomPixels(v: unknown): DomPixels | null {
  if (v === null || typeof v !== "object") return null;
  const o = v as {
    width?: unknown;
    height?: unknown;
    data?: unknown;
    getContext?: (type: string) => { getImageData?(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } } | null;
  };
  if (typeof o.width !== "number" || typeof o.height !== "number") return null;
  if (v instanceof Uint8Array) return v as DomPixels;
  let data: Uint8Array | Uint8ClampedArray | null = null;
  if (typeof o.getContext === "function") {
    const ctx = o.getContext("2d");
    if (ctx?.getImageData === undefined) return null;
    data = ctx.getImageData(0, 0, o.width, o.height).data;
  } else if (o.data instanceof Uint8ClampedArray || o.data instanceof Uint8Array) {
    data = o.data;
  }
  if (data === null) return null;
  return Object.assign(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), { width: o.width, height: o.height });
}

/** RGBA8 pixels in an RGB upload's layout (alpha dropped). */
function rgbFromRgba(rgba: Uint8Array): Uint8Array {
  const out = new Uint8Array((rgba.length / 4) * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    out[j] = rgba[i];
    out[j + 1] = rgba[i + 1];
    out[j + 2] = rgba[i + 2];
  }
  return out;
}

export function textureMethods(raw: RawGl) {
  let unpackFlipY = false;
  let unpackAlignment = 4;
  let warnedDomFormat = false;
  let warnedNoFlip = false;
  let warnedForeignDelete = false;
  const stats = { foreignDeleteAttempts: 0 };

  /**
   * Uploads `source` if it is a DOM-ish one (FLIP_Y applied, converted to
   * `format`); false otherwise. RGB rows are tightly packed, so the upload
   * runs with UNPACK_ALIGNMENT 1 and the caller's alignment comes back after.
   */
  const uploadDom = (source: unknown, format: number, upload: (width: number, height: number, bytes: Uint8Array) => void): boolean => {
    const pixels = asDomPixels(source);
    if (pixels === null) return false;
    const rgba = unpackFlipY ? flippedCopy(pixels, pixels.width, pixels.height) : pixels;
    if (format === C.RGB) {
      raw.glPixelStorei(C.UNPACK_ALIGNMENT, 1);
      upload(pixels.width, pixels.height, rgbFromRgba(rgba));
      raw.glPixelStorei(C.UNPACK_ALIGNMENT, unpackAlignment);
      return true;
    }
    if (format !== C.RGBA && !warnedDomFormat) {
      warnedDomFormat = true;
      webgl2ShimLog.warn(`DOM-source upload as format 0x${format.toString(16)}: the source's RGBA8 pixels are passed as they are`);
    }
    upload(pixels.width, pixels.height, rgba);
    return true;
  };
  /** ArrayBufferView data of a sized upload, flipped when FLIP_Y is set (RGBA8 only). */
  const sizedPixels = (pixels: ArrayBufferView | null | undefined, width: number, height: number, format: number, type: number) => {
    if (!unpackFlipY || pixels === null || pixels === undefined) return pixels ?? null;
    if (pixels instanceof Uint8Array && format === C.RGBA && type === C.UNSIGNED_BYTE) return flippedCopy(pixels, width, height);
    if (!warnedNoFlip) {
      warnedNoFlip = true;
      webgl2ShimLog.warn("UNPACK_FLIP_Y ignored for non-RGBA8 upload");
    }
    return pixels;
  };
  const domOverload = (what: string): never => {
    throw new Error(`webgl2-shim: ${what} DOM-source overload is not supported headless`);
  };

  const methods = {
    pixelStorei: (pname: number, param: number) => {
      if (WEBGL_ONLY_PIXELSTORE.has(pname)) {
        if (pname === C.UNPACK_FLIP_Y_WEBGL) unpackFlipY = param !== 0;
        return;
      }
      if (pname === C.UNPACK_ALIGNMENT) unpackAlignment = param;
      raw.glPixelStorei(pname, param);
    },
    activeTexture: (texture: number) => raw.glActiveTexture(texture),
    bindTexture: (target: number, texture: GlTexture | null) => raw.glBindTexture(target, nameOf(texture)),
    createTexture: (): GlTexture | null => genObject(raw.glGenTextures, GlTexture),
    deleteTexture: (texture: GlTexture | null) => {
      if (texture?.foreign === true) {
        stats.foreignDeleteAttempts++;
        if (!warnedForeignDelete) {
          warnedForeignDelete = true;
          webgl2ShimLog.warn(`deleteTexture(${texture.name}) refused: foreign (swapchain) texture`);
        }
        return;
      }
      deleteObject(raw.glDeleteTextures, texture);
    },
    isTexture: (t: GlTexture | null): boolean => t != null && Number(raw.glIsTexture(t.name)) !== 0,
    generateMipmap: (target: number) => raw.glGenerateMipmap(target),
    texParameterf: (target: number, pname: number, param: number) => raw.glTexParameterf(target, pname, param),
    texParameteri: (target: number, pname: number, param: number) => raw.glTexParameteri(target, pname, param),
    getTexParameter: (target: number, pname: number): number => {
      const out = new Int32Array(1);
      raw.glGetTexParameteriv(target, pname, out);
      return out[0];
    },
    texImage2D: (
      target: number, level: number, internalformat: number,
      width: number | unknown, height: number, border: number | unknown, format: number, type: number,
      pixels?: ArrayBufferView | null,
    ) => {
      // 6-arg DOM overload: source in `border`, the call's format/type in `width`/`height`.
      if (uploadDom(border, Number(width), (w, h, bytes) => raw.glTexImage2D(target, level, internalformat, w, h, 0, Number(width), Number(height), bytes))) return;
      // Source in `width` (shim-specific form): RGBA8.
      if (uploadDom(width, C.RGBA, (w, h, bytes) => raw.glTexImage2D(target, level, internalformat, w, h, 0, C.RGBA, C.UNSIGNED_BYTE, bytes))) return;
      if (typeof width !== "number") domOverload("texImage2D");
      raw.glTexImage2D(target, level, internalformat, width, height, border, format, type, sizedPixels(pixels, width as number, height, format, type));
    },
    texSubImage2D: (
      target: number, level: number, xoffset: number, yoffset: number,
      width: number | unknown, height: number, format: number | unknown, type: number,
      pixels?: ArrayBufferView | null,
    ) => {
      // 7-arg DOM overload: source in `format`, the call's format/type in `width`/`height`.
      if (uploadDom(format, Number(width), (w, h, bytes) => raw.glTexSubImage2D(target, level, xoffset, yoffset, w, h, Number(width), Number(height), bytes))) return;
      if (uploadDom(width, C.RGBA, (w, h, bytes) => raw.glTexSubImage2D(target, level, xoffset, yoffset, w, h, C.RGBA, C.UNSIGNED_BYTE, bytes))) return;
      if (typeof width !== "number") domOverload("texSubImage2D");
      const fmt = format as number;
      raw.glTexSubImage2D(target, level, xoffset, yoffset, width, height, fmt, type, sizedPixels(pixels, width as number, height, fmt, type));
    },
    texImage3D: (
      target: number, level: number, internalformat: number, width: number, height: number,
      depth: number, border: number, format: number, type: number, pixels?: ArrayBufferView | null,
    ) => raw.glTexImage3D(target, level, internalformat, width, height, depth, border, format, type, pixels ?? null),
    texSubImage3D: (
      target: number, level: number, xoffset: number, yoffset: number, zoffset: number,
      width: number, height: number, depth: number, format: number, type: number, pixels?: ArrayBufferView | null,
    ) => raw.glTexSubImage3D(target, level, xoffset, yoffset, zoffset, width, height, depth, format, type, pixels ?? null),
    texStorage2D: (target: number, levels: number, internalformat: number, w: number, h: number) =>
      raw.glTexStorage2D(target, levels, internalformat, w, h),
    texStorage3D: (target: number, levels: number, internalformat: number, w: number, h: number, d: number) =>
      raw.glTexStorage3D(target, levels, internalformat, w, h, d),
    compressedTexImage2D: (target: number, level: number, internalformat: number, w: number, h: number, border: number, data: ArrayBufferView) =>
      raw.glCompressedTexImage2D(target, level, internalformat, w, h, border, data.byteLength, data),
    compressedTexSubImage2D: (target: number, level: number, xoffset: number, yoffset: number, w: number, h: number, format: number, data: ArrayBufferView) =>
      raw.glCompressedTexSubImage2D(target, level, xoffset, yoffset, w, h, format, data.byteLength, data),
    compressedTexImage3D: (target: number, level: number, internalformat: number, w: number, h: number, d: number, border: number, data: ArrayBufferView) =>
      raw.glCompressedTexImage3D(target, level, internalformat, w, h, d, border, data.byteLength, data),
    copyTexImage2D: (t: number, l: number, f: number, x: number, y: number, w: number, h: number, border: number) =>
      raw.glCopyTexImage2D(t, l, f, x, y, w, h, border),
    copyTexSubImage2D: (t: number, l: number, xo: number, yo: number, x: number, y: number, w: number, h: number) =>
      raw.glCopyTexSubImage2D(t, l, xo, yo, x, y, w, h),

    // --- samplers -----------------------------------------------------------
    bindSampler: (unit: number, sampler: GlSampler | null) => raw.glBindSampler(unit, nameOf(sampler)),
    createSampler: (): GlSampler | null => genObject(raw.glGenSamplers, GlSampler),
    deleteSampler: (s: GlSampler | null) => deleteObject(raw.glDeleteSamplers, s),
    samplerParameterf: (s: GlSampler, pname: number, param: number) => raw.glSamplerParameterf(s.name, pname, param),
    samplerParameteri: (s: GlSampler, pname: number, param: number) => raw.glSamplerParameteri(s.name, pname, param),
  };
  return { methods, stats };
}
