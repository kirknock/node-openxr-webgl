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
 *
 * The defaults are inserted after #version and any #extension lines, at the
 * top preprocessor level; precision qualifiers in the code become highp.
 */

const SAMPLERS_100 = ["sampler2D", "samplerCube"];
const SAMPLERS_300 = [
  "sampler2D", "sampler3D", "samplerCube", "sampler2DArray", "sampler2DShadow", "samplerCubeShadow", "sampler2DArrayShadow",
  "isampler2D", "isampler3D", "isamplerCube", "isampler2DArray", "usampler2D", "usampler3D", "usamplerCube", "usampler2DArray",
];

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
  const lines = source.replace(/\b(lowp|mediump)\b/g, "highp").split("\n");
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
