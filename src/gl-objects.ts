/**
 * The JS objects the WebGL2 shim hands out for GL names (the WebGLTexture,
 * WebGLBuffer, … Babylon passes around), and their create/delete pattern.
 */
import type { RawFn } from "./gles3-bindings.js";

export class GlTexture {
  constructor(
    public name: number,
    /** Runtime-owned (OpenXR swapchain) — never deletable by the engine. */
    public foreign = false,
  ) {}
}

export class GlBuffer {
  constructor(public name: number) {}
}
export class GlFramebuffer {
  constructor(public name: number) {}
}
export class GlRenderbuffer {
  constructor(public name: number) {}
}
export class GlShader {
  constructor(public name: number) {}
}
export class GlProgram {
  constructor(public name: number) {}
  /** location -> GLenum type cache (for getUniform return typing). */
  readonly uniformTypeByLocation = new Map<number, number>();
  uniformTypesBuilt = false;
}
export class GlVertexArray {
  constructor(public name: number) {}
}
export class GlQuery {
  constructor(public name: number) {}
}
export class GlSampler {
  constructor(public name: number) {}
}
export class GlTransformFeedback {
  constructor(public name: number) {}
}
export class GlSync {
  constructor(public ptr: unknown) {}
}
export class GlUniformLocation {
  constructor(public location: number) {}
}

export class WebGLShaderPrecisionFormatShim {
  constructor(
    public readonly rangeMin: number,
    public readonly rangeMax: number,
    public readonly precision: number,
  ) {}
}

/** GL name of a WebGL object (null -> 0, as WebGL binds "nothing"). */
export const nameOf = (o: { name: number } | null | undefined): number => (o === null || o === undefined ? 0 : o.name);

/** One name from glGen*, wrapped; null when GL returns 0, as WebGL's create* do. */
export function genObject<T>(gen: RawFn, wrap: new (name: number) => T): T | null {
  const out = new Uint32Array(1);
  gen(1, out);
  return out[0] !== 0 ? new wrap(out[0]) : null;
}

/** glDelete* one name; null is ignored, as in WebGL. */
export function deleteObject(del: RawFn, object: { name: number } | null | undefined): void {
  if (object === null || object === undefined) return;
  del(1, new Uint32Array([object.name]));
}
