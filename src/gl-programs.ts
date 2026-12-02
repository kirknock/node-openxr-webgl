/**
 * The shim's shader, program and uniform methods. Uniform setters come from
 * small factories (one per kind: scalar, vector, matrix) instead of one
 * hand-written wrapper each; the array forms take WebGL2's srcOffset and
 * srcLength in elements, as the spec defines them.
 */
import { GL_CONSTANTS as C } from "./generated/gl-constants.gen.js";
import type { RawFn, RawGl } from "./gles3-bindings.js";
import { GlProgram, GlShader, GlUniformLocation, nameOf, WebGLShaderPrecisionFormatShim } from "./gl-objects.js";
import { webglShaderSource } from "./shader-source.js";

const INT_VEC_TYPES = new Set<number>([
  C.INT, C.INT_VEC2, C.INT_VEC3, C.INT_VEC4,
  C.BOOL, C.BOOL_VEC2, C.BOOL_VEC3, C.BOOL_VEC4,
  C.SAMPLER_2D, C.SAMPLER_CUBE, C.SAMPLER_3D, C.SAMPLER_2D_ARRAY, C.SAMPLER_2D_SHADOW,
  C.SAMPLER_2D_ARRAY_SHADOW, C.SAMPLER_CUBE_SHADOW,
  C.INT_SAMPLER_2D, C.INT_SAMPLER_3D, C.INT_SAMPLER_CUBE, C.INT_SAMPLER_2D_ARRAY,
  C.UNSIGNED_INT_SAMPLER_2D, C.UNSIGNED_INT_SAMPLER_3D, C.UNSIGNED_INT_SAMPLER_CUBE,
  C.UNSIGNED_INT_SAMPLER_2D_ARRAY,
]);
const UINT_VEC_TYPES = new Set<number>([C.UNSIGNED_INT, C.UNSIGNED_INT_VEC2, C.UNSIGNED_INT_VEC3, C.UNSIGNED_INT_VEC4]);

/** Values getUniform returns for a uniform of `type` (a matrix: all of its columns). */
function componentsFor(type: number): number {
  switch (type) {
    case C.FLOAT_VEC2: case C.INT_VEC2: case C.BOOL_VEC2: case C.UNSIGNED_INT_VEC2:
      return 2;
    case C.FLOAT_VEC3: case C.INT_VEC3: case C.BOOL_VEC3: case C.UNSIGNED_INT_VEC3:
      return 3;
    case C.FLOAT_VEC4: case C.INT_VEC4: case C.BOOL_VEC4: case C.UNSIGNED_INT_VEC4: case C.FLOAT_MAT2:
      return 4;
    case C.FLOAT_MAT2x3: case C.FLOAT_MAT3x2:
      return 6;
    case C.FLOAT_MAT2x4: case C.FLOAT_MAT4x2:
      return 8;
    case C.FLOAT_MAT3:
      return 9;
    case C.FLOAT_MAT3x4: case C.FLOAT_MAT4x3:
      return 12;
    case C.FLOAT_MAT4:
      return 16;
    default:
      return 1;
  }
}

/** Elements [srcOffset, srcOffset + srcLength) of a uniform array (srcLength 0: to the end), keeping a typed array's own memory. */
function uniformSlice<T extends Float32Array | Int32Array>(
  make: new (values: ArrayLike<number>) => T,
  v: ArrayLike<number>,
  srcOffset: number,
  srcLength: number,
): T {
  const end = srcLength > 0 ? srcOffset + srcLength : v.length;
  if (v instanceof make) return v.subarray(srcOffset, end) as T;
  return new make(Array.prototype.slice.call(v, srcOffset, end) as number[]);
}

type Location = GlUniformLocation | null;
type ScalarSetter = (location: Location, ...values: number[]) => void;
type VectorSetter = (location: Location, values: ArrayLike<number>, srcOffset?: number, srcLength?: number) => void;
type MatrixSetter = (location: Location, transpose: boolean, values: ArrayLike<number>, srcOffset?: number, srcLength?: number) => void;

// A missing uniform's location is null (WebGL ignores the call); `== null` also covers undefined.
// Values convert to numbers as WebIDL does in a browser: Babylon's custom
// procedural textures pass uniforms from their JSON config, where "0.5" is a
// string (koffi rejects it).
const scalar = (fn: RawFn): ScalarSetter => (location, ...values) => {
  if (location != null) fn(location.location, ...values.map(Number));
};
const vector = <T extends Float32Array | Int32Array>(fn: RawFn, size: number, make: new (values: ArrayLike<number>) => T): VectorSetter =>
  (location, values, srcOffset = 0, srcLength = 0) => {
    if (location == null) return;
    const data = uniformSlice(make, values, srcOffset, srcLength);
    fn(location.location, Math.floor(data.length / size), data);
  };
const matrix = (fn: RawFn, size: number): MatrixSetter => (location, transpose, values, srcOffset = 0, srcLength = 0) => {
  if (location == null) return;
  const data = uniformSlice(Float32Array, values, srcOffset, srcLength);
  fn(location.location, Math.floor(data.length / size), transpose ? 1 : 0, data);
};

export function programMethods(raw: RawGl) {
  const sources = new WeakMap<GlShader, string>();
  const cstr = (buf: Buffer, len: number): string => buf.toString("utf8", 0, Math.max(0, len)).replace(/\0+$/g, "");
  /** An info log or source: its length from `lengthPname`, then the string. */
  const readString = (getiv: RawFn, read: RawFn, name: number, lengthPname: number): string => {
    const len = new Int32Array(1);
    getiv(name, lengthPname, len);
    const size = len[0] > 0 ? len[0] + 1 : 2;
    const outLen = new Int32Array(1);
    const buf = Buffer.alloc(size);
    read(name, size, outLen, buf);
    return cstr(buf, Math.min(outLen[0] > 0 ? outLen[0] : size - 1, size - 1));
  };
  /** getActiveAttrib/getActiveUniform: name, size and type of one active variable. */
  const activeInfo = (getActive: RawFn, p: GlProgram, index: number): { name: string; size: number; type: number } => {
    const len = new Int32Array(1);
    const size = new Int32Array(1);
    const type = new Int32Array(1);
    const buf = Buffer.alloc(512);
    getActive(p.name, index, buf.length, len, size, type, buf);
    return { name: cstr(buf, len[0]), size: size[0], type: type[0] };
  };
  const buildUniformTypes = (program: GlProgram): void => {
    if (program.uniformTypesBuilt) return;
    program.uniformTypesBuilt = true;
    const count = new Int32Array(1);
    raw.glGetProgramiv(program.name, C.ACTIVE_UNIFORMS, count);
    for (let i = 0; i < count[0]; i++) {
      const { name, type } = activeInfo(raw.glGetActiveUniform, program, i);
      const loc = Number(raw.glGetUniformLocation(program.name, name.replace(/\[0\]$/, "")));
      if (loc >= 0) program.uniformTypeByLocation.set(loc, type);
    }
  };

  return {
    // --- shaders ------------------------------------------------------------
    createShader: (type: number): GlShader | null => {
      const name = Number(raw.glCreateShader(type));
      return name !== 0 ? new GlShader(name) : null;
    },
    deleteShader: (s: GlShader | null) => {
      if (s !== null && s !== undefined) raw.glDeleteShader(s.name);
    },
    // WebGL's std140-only uniform blocks and desktop precision (shader-source.ts).
    // getShaderSource answers with the page's own source, as a browser does.
    shaderSource: (s: GlShader, source: string) => {
      sources.set(s, source);
      raw.glShaderSource(s.name, 1, [webglShaderSource(source)], null);
    },
    compileShader: (s: GlShader) => raw.glCompileShader(s.name),
    getShaderParameter: (s: GlShader, pname: number): boolean | number => {
      const out = new Int32Array(1);
      raw.glGetShaderiv(s.name, pname, out);
      if (pname === C.COMPILE_STATUS || pname === C.DELETE_STATUS) return out[0] === 1;
      return out[0];
    },
    getShaderInfoLog: (s: GlShader): string => readString(raw.glGetShaderiv, raw.glGetShaderInfoLog, s.name, C.INFO_LOG_LENGTH),
    getShaderSource: (s: GlShader): string => sources.get(s) ?? readString(raw.glGetShaderiv, raw.glGetShaderSource, s.name, C.SHADER_SOURCE_LENGTH),
    getShaderPrecisionFormat: (shaderType: number, precisionType: number): WebGLShaderPrecisionFormatShim => {
      const range = new Int32Array(2);
      const precision = new Int32Array(1);
      raw.glGetShaderPrecisionFormat(shaderType, precisionType, range, precision);
      return new WebGLShaderPrecisionFormatShim(range[0], range[1], precision[0]);
    },

    // --- programs -----------------------------------------------------------
    createProgram: (): GlProgram | null => {
      const name = Number(raw.glCreateProgram());
      return name !== 0 ? new GlProgram(name) : null;
    },
    deleteProgram: (p: GlProgram | null) => {
      if (p !== null && p !== undefined) raw.glDeleteProgram(p.name);
    },
    attachShader: (p: GlProgram, s: GlShader) => raw.glAttachShader(p.name, s.name),
    detachShader: (p: GlProgram, s: GlShader) => raw.glDetachShader(p.name, s.name),
    bindAttribLocation: (p: GlProgram, index: number, name: string) => raw.glBindAttribLocation(p.name, index, name),
    linkProgram: (p: GlProgram) => raw.glLinkProgram(p.name),
    useProgram: (p: GlProgram | null) => raw.glUseProgram(nameOf(p)),
    validateProgram: (p: GlProgram) => raw.glValidateProgram(p.name),
    getProgramParameter: (p: GlProgram, pname: number): boolean | number => {
      const out = new Int32Array(1);
      raw.glGetProgramiv(p.name, pname, out);
      if (pname === C.LINK_STATUS || pname === C.VALIDATE_STATUS || pname === C.DELETE_STATUS) return out[0] === 1;
      return out[0];
    },
    getProgramInfoLog: (p: GlProgram): string => readString(raw.glGetProgramiv, raw.glGetProgramInfoLog, p.name, C.INFO_LOG_LENGTH),
    getAttachedShaders: (p: GlProgram): GlShader[] => {
      const count = new Int32Array(1);
      raw.glGetProgramiv(p.name, C.ATTACHED_SHADERS, count);
      const out = new Uint32Array(Math.max(1, count[0]));
      const cnt = new Int32Array(1);
      raw.glGetAttachedShaders(p.name, out.length, cnt, out);
      return Array.from(out.subarray(0, cnt[0]), (name) => new GlShader(name));
    },
    getAttribLocation: (p: GlProgram, name: string): number => Number(raw.glGetAttribLocation(p.name, name)),
    getActiveAttrib: (p: GlProgram, index: number) => activeInfo(raw.glGetActiveAttrib, p, index),
    getActiveUniform: (p: GlProgram, index: number) => activeInfo(raw.glGetActiveUniform, p, index),
    getUniformLocation: (p: GlProgram, name: string): GlUniformLocation | null => {
      const loc = Number(raw.glGetUniformLocation(p.name, name));
      return loc >= 0 ? new GlUniformLocation(loc) : null;
    },
    getUniform: (p: GlProgram, location: GlUniformLocation): number | Float32Array | Int32Array | Uint32Array => {
      buildUniformTypes(p);
      const type = p.uniformTypeByLocation.get(location.location) ?? C.FLOAT;
      const comps = componentsFor(type);
      const [out, get] = UINT_VEC_TYPES.has(type)
        ? [new Uint32Array(comps), raw.glGetUniformuiv]
        : INT_VEC_TYPES.has(type)
          ? [new Int32Array(comps), raw.glGetUniformiv]
          : [new Float32Array(comps), raw.glGetUniformfv];
      get(p.name, location.location, out);
      return comps === 1 ? out[0] : out;
    },

    // --- uniforms -----------------------------------------------------------
    uniform1f: scalar(raw.glUniform1f),
    uniform2f: scalar(raw.glUniform2f),
    uniform3f: scalar(raw.glUniform3f),
    uniform4f: scalar(raw.glUniform4f),
    uniform1i: scalar(raw.glUniform1i),
    uniform2i: scalar(raw.glUniform2i),
    uniform3i: scalar(raw.glUniform3i),
    uniform4i: scalar(raw.glUniform4i),
    uniform1ui: scalar(raw.glUniform1ui),
    uniform2ui: scalar(raw.glUniform2ui),
    uniform3ui: scalar(raw.glUniform3ui),
    uniform4ui: scalar(raw.glUniform4ui),
    uniform1fv: vector(raw.glUniform1fv, 1, Float32Array),
    uniform2fv: vector(raw.glUniform2fv, 2, Float32Array),
    uniform3fv: vector(raw.glUniform3fv, 3, Float32Array),
    uniform4fv: vector(raw.glUniform4fv, 4, Float32Array),
    uniform1iv: vector(raw.glUniform1iv, 1, Int32Array),
    uniform2iv: vector(raw.glUniform2iv, 2, Int32Array),
    uniform3iv: vector(raw.glUniform3iv, 3, Int32Array),
    uniform4iv: vector(raw.glUniform4iv, 4, Int32Array),
    // The uint forms pass their bits through an Int32Array (same memory layout).
    uniform1uiv: vector(raw.glUniform1uiv, 1, Int32Array),
    uniform2uiv: vector(raw.glUniform2uiv, 2, Int32Array),
    uniform3uiv: vector(raw.glUniform3uiv, 3, Int32Array),
    uniform4uiv: vector(raw.glUniform4uiv, 4, Int32Array),
    uniformMatrix2fv: matrix(raw.glUniformMatrix2fv, 4),
    uniformMatrix3fv: matrix(raw.glUniformMatrix3fv, 9),
    uniformMatrix4fv: matrix(raw.glUniformMatrix4fv, 16),
    uniformMatrix2x3fv: matrix(raw.glUniformMatrix2x3fv, 6),
    uniformMatrix2x4fv: matrix(raw.glUniformMatrix2x4fv, 8),
    uniformMatrix3x2fv: matrix(raw.glUniformMatrix3x2fv, 6),
    uniformMatrix3x4fv: matrix(raw.glUniformMatrix3x4fv, 12),
    uniformMatrix4x2fv: matrix(raw.glUniformMatrix4x2fv, 8),
    uniformMatrix4x3fv: matrix(raw.glUniformMatrix4x3fv, 12),
    uniformBlockBinding: (p: GlProgram, blockIndex: number, blockBinding: number) => raw.glUniformBlockBinding(p.name, blockIndex, blockBinding),
    getUniformBlockIndex: (p: GlProgram, name: string): number => Number(raw.glGetUniformBlockIndex(p.name, name)),
    getActiveUniformBlockName: (p: GlProgram, index: number): string => {
      const len = new Int32Array(1);
      const buf = Buffer.alloc(512);
      raw.glGetActiveUniformBlockName(p.name, index, buf.length, len, buf);
      return cstr(buf, len[0]);
    },
    getActiveUniformBlockParameter: (p: GlProgram, index: number, pname: number): number | Int32Array => {
      const out = new Int32Array(16);
      raw.glGetActiveUniformBlockiv(p.name, index, pname, out);
      if (pname === C.UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES) {
        const count = new Int32Array(1);
        raw.glGetActiveUniformBlockiv(p.name, index, C.UNIFORM_BLOCK_ACTIVE_UNIFORMS, count);
        return out.slice(0, count[0]);
      }
      return out[0];
    },
  };
}
