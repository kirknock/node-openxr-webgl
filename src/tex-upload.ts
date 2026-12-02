/**
 * The shim's texture methods: creation and deletion (foreign swapchain
 * textures are never deleted), parameters, and uploads with WebGL's
 * semantics on top of GLES:
 *
 *  - UNPACK_FLIP_Y_WEBGL (and the other WebGL-only pixelStorei pnames, which
 *    a GL driver would reject) is applied on the CPU, as a browser applies it:
 *    to DOM sources and to uncompressed ArrayBufferView data of any format and
 *    type, but not to ImageBitmaps, whose own imageOrientation decides (WebGL
 *    spec 5.14.8). Babylon's WebGL engine asks for bitmaps flipped at decode
 *    (needsInvertingBitmap) and then sets FLIP_Y as well: flipping them again
 *    put every image texture upside down.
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

/** CPU vertical flip of `height` rows of `rowBytes` each, rows `stride` apart (browser UNPACK_FLIP_Y semantics). */
function flippedCopy(data: Uint8Array, rowBytes: number, height: number, stride = rowBytes): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let row = 0; row < height; row++) {
    out.set(data.subarray(row * stride, row * stride + rowBytes), (height - 1 - row) * stride);
  }
  return out;
}

/**
 * An ImageBitmap: the platform's decoded images (node-openxr-core
 * image-polyfill DecodedImage, a Uint8Array with width/height and close()),
 * which is what createImageBitmap and Babylon's bitmap loading produce.
 */
function isImageBitmap(source: unknown): boolean {
  return source instanceof Uint8Array && typeof (source as { close?: unknown }).close === "function";
}

/** Channels per pixel of an upload's `format` (0: not an uncompressed format the shim knows). */
const FORMAT_CHANNELS = new Map<number, number>([
  [C.RGBA, 4], [C.RGBA_INTEGER, 4], [C.RGB, 3], [C.RGB_INTEGER, 3], [C.RG, 2], [C.RG_INTEGER, 2],
  [C.RED, 1], [C.RED_INTEGER, 1], [C.ALPHA, 1], [C.LUMINANCE, 1], [C.LUMINANCE_ALPHA, 2],
  [C.DEPTH_COMPONENT, 1], [C.DEPTH_STENCIL, 1],
]);
/** Bytes per channel of a `type`; packed types are bytes per whole pixel (channels 1). */
const TYPE_BYTES = new Map<number, number>([
  [C.UNSIGNED_BYTE, 1], [C.BYTE, 1], [C.UNSIGNED_SHORT, 2], [C.SHORT, 2], [C.HALF_FLOAT, 2], [C.UNSIGNED_INT, 4], [C.INT, 4], [C.FLOAT, 4],
]);
const PACKED_TYPE_BYTES = new Map<number, number>([
  [C.UNSIGNED_SHORT_5_6_5, 2], [C.UNSIGNED_SHORT_4_4_4_4, 2], [C.UNSIGNED_SHORT_5_5_5_1, 2],
  [C.UNSIGNED_INT_2_10_10_10_REV, 4], [C.UNSIGNED_INT_10F_11F_11F_REV, 4], [C.UNSIGNED_INT_5_9_9_9_REV, 4],
  [C.UNSIGNED_INT_24_8, 4], [C.FLOAT_32_UNSIGNED_INT_24_8_REV, 8],
]);

/** Bytes per pixel of format/type, or 0 if unknown. */
function bytesPerPixel(format: number, type: number): number {
  const packed = PACKED_TYPE_BYTES.get(type);
  if (packed !== undefined) return packed;
  return (FORMAT_CHANNELS.get(format) ?? 0) * (TYPE_BYTES.get(type) ?? 0);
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
    const rgba = unpackFlipY && !isImageBitmap(source) ? flippedCopy(pixels, pixels.width * 4, pixels.height) : pixels;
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
  /**
   * ArrayBufferView data of a sized upload, its rows reversed when FLIP_Y is
   * set: any uncompressed format and type, rows padded to UNPACK_ALIGNMENT,
   * the result a view of the same kind as `pixels`.
   */
  const sizedPixels = (pixels: ArrayBufferView | null | undefined, width: number, height: number, format: number, type: number) => {
    if (!unpackFlipY || pixels === null || pixels === undefined) return pixels ?? null;
    const bpp = bytesPerPixel(format, type);
    if (bpp === 0) {
      if (!warnedNoFlip) {
        warnedNoFlip = true;
        webgl2ShimLog.warn(`UNPACK_FLIP_Y ignored for an upload of format 0x${format.toString(16)}, type 0x${type.toString(16)}`);
      }
      return pixels;
    }
    const rowBytes = width * bpp;
    const stride = Math.ceil(rowBytes / unpackAlignment) * unpackAlignment;
    const bytes = new Uint8Array(pixels.buffer, pixels.byteOffset, Math.min(pixels.byteLength, stride * (height - 1) + rowBytes));
    const flipped = flippedCopy(bytes, rowBytes, height, stride);
    const View = pixels.constructor as new (buffer: ArrayBuffer, byteOffset: number, length: number) => ArrayBufferView;
    const element = (pixels as unknown as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
    return element === 1 || flipped.byteLength % element === 0 ? new View(flipped.buffer as ArrayBuffer, 0, flipped.byteLength / element) : flipped;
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
