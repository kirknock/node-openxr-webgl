/**
 * WebGL's shading language semantics on top of a GLES driver, applied to the
 * source handed to glShaderSource, as a browser's translator (ANGLE) does:
 *
 *  - std140 for every uniform block. WebGL 2 supports only std140 (the
 *    `shared` and `packed` layouts are not available), so a block declared
 *    without a layout is std140 in a browser. GLES defaults to `shared`,
 *    whose offsets the driver picks: Mesa laid out Babylon's node material
 *    light block differently from the UBO data, and clustered lights read
 *    their slice ranges from the wrong place (everything black).
 *  - Full precision. Desktop browsers compute every float, int and sampler
 *    at highp whatever the shader declares; Mesa lowers mediump/lowp to
 *    16 bits. Babylon's clustered-lighting tile mask (one bit per light, up
 *    to 2^22) read through a default-lowp sampler lost every bit above
 *    2^11, and lights vanished in whole screen tiles.
 *  - Zero-initialized locals. Browsers initialize local variables declared
 *    without a value to zero for WebGL; GLES leaves them undefined, and Mesa
 *    leaves garbage. Babylon's area lights accumulate into an uninitialized
 *    `lightingInfo result;` (result.diffuse += ...): on Mesa they lit nothing.
 *    Mesa's glsl_zero_init option is not applied to this context, so the
 *    source is rewritten: a builtin-typed local gets `= T(0)`, a struct local
 *    has each field set to zero after its declaration (from the shader's own
 *    struct definitions), arrays element by element.
 *
 * The defaults are inserted after #version and any #extension lines, at the
 * top preprocessor level; precision qualifiers in the code become highp.
 */

const SAMPLERS_100 = ["sampler2D", "samplerCube"];
const SAMPLERS_300 = [
  "sampler2D", "sampler3D", "samplerCube", "sampler2DArray", "sampler2DShadow", "samplerCubeShadow", "sampler2DArrayShadow",
  "isampler2D", "isampler3D", "isamplerCube", "isampler2DArray", "usampler2D", "usampler3D", "usamplerCube", "usampler2DArray",
];

const BUILTIN_TYPES = [
  "float", "int", "uint", "bool",
  "vec2", "vec3", "vec4", "ivec2", "ivec3", "ivec4", "uvec2", "uvec3", "uvec4", "bvec2", "bvec3", "bvec4",
  "mat2", "mat3", "mat4", "mat2x2", "mat2x3", "mat2x4", "mat3x2", "mat3x3", "mat3x4", "mat4x2", "mat4x3", "mat4x4",
];

/** The zero of a builtin type: `T(0)` (bool(0) is false, matN(0.0) the zero matrix). */
function zeroOf(type: string): string {
  return type.startsWith("mat") ? `${type}(0.0)` : `${type}(0)`;
}

interface Field {
  type: string;
  name: string;
  /** Array length expression, if an array. */
  length?: string;
}

/** `type a, b[N];` declarator lists, as fields or locals. */
function declarators(list: string): { name: string; length?: string }[] {
  return list.split(",").map((d) => {
    const m = /^\s*(\w+)\s*(?:\[\s*([^\]]+?)\s*\])?\s*$/.exec(d);
    return m === null ? { name: "" } : { name: m[1], length: m[2] };
  }).filter((d) => d.name !== "");
}

/** The struct types a shader defines, with their fields. */
function structDefinitions(source: string): Map<string, Field[]> {
  const structs = new Map<string, Field[]>();
  for (const m of source.matchAll(/\bstruct\s+(\w+)\s*\{([^}]*)\}/g)) {
    // Fields under preprocessor conditionals can't be known here: such a struct is left alone.
    if (m[2].includes("#")) continue;
    const fields: Field[] = [];
    for (const statement of m[2].split(";")) {
      const f = /^\s*(?:(?:highp|mediump|lowp)\s+)?(\w+)\s+(.+?)\s*$/s.exec(statement);
      if (f !== null) for (const d of declarators(f[2])) fields.push({ type: f[1], ...d });
    }
    structs.set(m[1], fields);
  }
  return structs;
}

/** Statements setting `target` (of `type`) to zero, or null if some part's zero is unknown. */
function zeroStatements(target: string, type: string, length: string | undefined, structs: Map<string, Field[]>, depth = 0): string | null {
  if (length !== undefined) {
    const index = `_zi${depth}`;
    const inner = zeroStatements(`${target}[${index}]`, type, undefined, structs, depth + 1);
    return inner === null ? null : `for (int ${index} = 0; ${index} < int(${length}); ++${index}) { ${inner} }`;
  }
  if (BUILTIN_TYPES.includes(type)) return `${target} = ${zeroOf(type)};`;
  const fields = structs.get(type);
  if (fields === undefined || depth > 8) return null;
  const parts = fields.map((f) => zeroStatements(`${target}.${f.name}`, f.type, f.length, structs, depth + 1));
  return parts.includes(null) ? null : parts.join(" ");
}

/** Kind of each `{` scope: function code, or a struct / interface block body. */
function scopeKinds(source: string): ("code" | "type")[] {
  const kinds: ("code" | "type")[] = [];
  let last = 0;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === ";" || c === "}") last = i + 1;
    if (c === "{") {
      const before = source.slice(last, i);
      kinds.push(/\bstruct\b|\b(?:uniform|in|out|buffer)\s+\w+\s*$/.test(before) ? "type" : "code");
      last = i + 1;
    }
  }
  return kinds;
}

/** Locals declared without a value, zero-initialized (see the module comment). */
function zeroInitLocals(source: string): string {
  const structs = structDefinitions(source);
  const types = [...BUILTIN_TYPES, ...structs.keys()].join("|");
  const kinds = scopeKinds(source);
  // Scope of every character: the kind of the innermost open brace, or global.
  const scopeAt: ("global" | "code" | "type")[] = [];
  const stack: ("code" | "type")[] = [];
  let next = 0;
  for (let i = 0; i < source.length; i++) {
    if (source[i] === "{") stack.push(kinds[next++]);
    else if (source[i] === "}") stack.pop();
    scopeAt.push(stack.length === 0 ? "global" : stack.includes("type") ? "type" : "code");
  }
  const declaration = new RegExp(`(^|[;{}])(\\s*)((?:(?:highp|mediump|lowp)\\s+)?)(${types})\\s+(\\w+\\s*(?:\\[[^\\];]*\\])?(?:\\s*,\\s*\\w+\\s*(?:\\[[^\\];]*\\])?)*)\\s*;`, "gm");
  return source.replace(declaration, (all: string, boundary: string, space: string, precision: string, type: string, list: string, offset: number) => {
    if (scopeAt[offset + boundary.length] !== "code") return all;
    const vars = declarators(list);
    if (vars.length === 0 || /\b(?:return|else)\b/.test(type)) return all;
    if (BUILTIN_TYPES.includes(type) && vars.every((v) => v.length === undefined)) {
      return `${boundary}${space}${precision}${type} ${vars.map((v) => `${v.name} = ${zeroOf(type)}`).join(", ")};`;
    }
    const zeros = vars.map((v) => zeroStatements(v.name, type, v.length, structs));
    if (zeros.includes(null)) return all;
    return `${all} ${zeros.join(" ")}`;
  });
}

/** Where the defaults go: after #version/#extension lines, outside any #if block. */
function insertionLine(lines: string[]): number {
  let at = 0;
  let depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith("#")) {
      const directive = /^#\s*(\w+)/.exec(line)?.[1] ?? "";
      if (directive === "if" || directive === "ifdef" || directive === "ifndef") depth++;
      else if (directive === "endif") depth = Math.max(0, depth - 1);
      // An #extension inside a conditional moves the point past its #endif.
      if (directive === "version" || directive === "extension") at = i + 1;
      if (directive === "endif" && depth === 0 && at > 0 && at <= i) at = i + 1;
      continue;
    }
    if (line === "" || line.startsWith("//")) continue;
    break; // the first code line: extensions are all before it
  }
  return at;
}

/** The source a GLES driver should compile for WebGL `source` (see the module comment). */
export function webglShaderSource(source: string): string {
  const es300 = /^\s*#\s*version\s+300\s+es\b/m.test(source);
  const lines = zeroInitLocals(source).replace(/\b(lowp|mediump)\b/g, "highp").split("\n");
  const samplers = es300 ? SAMPLERS_300 : SAMPLERS_100;
  const defaults = [
    "precision highp float;",
    "precision highp int;",
    ...samplers.map((type) => `precision highp ${type};`),
    ...(es300 ? ["layout(std140) uniform;"] : []),
  ].join(" ");
  lines.splice(insertionLine(lines), 0, defaults);
  return lines.join("\n");
}
