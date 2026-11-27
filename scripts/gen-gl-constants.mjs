/**
 * Generates src/generated/gl-constants.gen.ts from the system GLES
 * headers (same pattern as gen-xr-abi.mjs for OpenXR).
 *
 * Parses the system GLES headers (GLES2/gl2.h, GLES3/gl3.h, ...) for
 * `#define GL_<NAME> 0xNNNN` and merges
 * them with a hand-maintained table of WebGL-specific enums (0x924x range)
 * and browser-named compression formats that Babylon references but GLES
 * core headers don't carry under the WebGL name.
 *
 * Usage: npm run gen:gl
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";

const HEADER_DIRS = [
  "/usr/include/GLES2",
  "/usr/include/GLES3",
];

// WebGL/browser-only enums Babylon touches that no GLES core header defines
// under the WebGL name (webgl.spec.flgl / registry values).
const WEBGL_EXTRA = {
  UNPACK_FLIP_Y_WEBGL: 0x9240,
  UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
  CONTEXT_LOST_WEBGL: 0x9242,
  UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9244,
  BROWSER_DEFAULT_WEBGL: 0x9245,
  // Compressed-format aliases Babylon probes by these WebGL registry names.
  COMPRESSED_RGB_S3TC_DXT1_EXT: 0x83f0,
  COMPRESSED_RGBA_S3TC_DXT1_EXT: 0x83f1,
  COMPRESSED_RGBA_S3TC_DXT3_EXT: 0x83f2,
  COMPRESSED_RGBA_S3TC_DXT5_EXT: 0x83f3,
  COMPRESSED_SRGB_S3TC_DXT1_EXT: 0x8c4c,
  COMPRESSED_SRGB_ALPHA_S3TC_DXT1_EXT: 0x8c4d,
  COMPRESSED_SRGB_ALPHA_S3TC_DXT3_EXT: 0x8c4e,
  COMPRESSED_SRGB_ALPHA_S3TC_DXT5_EXT: 0x8c4f,
  COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT: 0x8e8d,
  COMPRESSED_RGB_BPTC_SIGNED_FLOAT_EXT: 0x8e8e,
  COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT_EXT: 0x8e8f,
  COMPRESSED_RGBA_BPTC_UNORM_EXT: 0x8e8c,
  COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR: 0x93d0,
  COMPRESSED_SRGB8_ALPHA8_ASTC_5x4_KHR: 0x93d1,
  COMPRESSED_SRGB8_ALPHA8_ASTC_5x5_KHR: 0x93d2,
  COMPRESSED_SRGB8_ALPHA8_ASTC_6x5_KHR: 0x93d3,
  COMPRESSED_SRGB8_ALPHA8_ASTC_6x6_KHR: 0x93d4,
  COMPRESSED_SRGB8_ALPHA8_ASTC_8x5_KHR: 0x93d5,
  COMPRESSED_SRGB8_ALPHA8_ASTC_8x6_KHR: 0x93d6,
  COMPRESSED_SRGB8_ALPHA8_ASTC_8x8_KHR: 0x93d7,
  COMPRESSED_SRGB8_ALPHA8_ASTC_10x5_KHR: 0x93d8,
  COMPRESSED_SRGB8_ALPHA8_ASTC_10x6_KHR: 0x93d9,
  COMPRESSED_SRGB8_ALPHA8_ASTC_10x8_KHR: 0x93da,
  COMPRESSED_SRGB8_ALPHA8_ASTC_10x10_KHR: 0x93db,
  COMPRESSED_SRGB8_ALPHA8_ASTC_12x10_KHR: 0x93dc,
  COMPRESSED_SRGB8_ALPHA8_ASTC_12x12_KHR: 0x93dd,
  COMPRESSED_RGBA_ASTC_4x4_WEBGL: 0x93b0,
  HALF_FLOAT_OES: 0x8d55,
  // Timer-query ext names Babylon reads off the ext object.
  GPU_DISJOINT_EXT: 0x90f3,
  TIMESTAMP_EXT: 0x8e28,
  TIME_ELAPSED_EXT: 0x88bf,
  QUERY_COUNTER_BITS_EXT: 0x8864,
  CURRENT_QUERY_EXT: 0x8865,
  QUERY_RESULT_EXT: 0x8866,
  QUERY_RESULT_AVAILABLE_EXT: 0x8867,
};

// Upper case, plus an "x" between digits (FLOAT_MAT2x3, ASTC_10x10); other
// lower-case names are extension markers (#define GL_OES_foo 1), not enums.
const DEFINE_RE = /^#define\s+(GL_(?:[A-Z0-9_]|(?<=\d)x(?=\d))+)\s+(0x[0-9A-Fa-f]+|\d+)\s*$/;

const collected = new Map(); // name (no GL_ prefix) -> number
let totalDefines = 0;

for (const dir of HEADER_DIRS) {
  const files = ["gl2.h", "gl3.h", "gl31.h", "gl32.h", "gl2ext.h", "gl3ext.h"]
    .map((f) => join(dir, f))
    .filter((p) => existsSync(p));
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const line of text.split("\n")) {
      const m = DEFINE_RE.exec(line.trim());
      if (m === null) continue;
      totalDefines++;
      const name = m[1].slice(3); // strip GL_
      if (name.startsWith("ES_VERSION")) continue;
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) continue; // e.g. GL_3DC_X_AMD
      if (collected.has(name)) continue; // first (core) wins
      collected.set(name, Number(m[2]));
    }
  }
}

for (const [name, value] of Object.entries(WEBGL_EXTRA)) {
  if (!collected.has(name)) collected.set(name, value);
}

const entries = [...collected.entries()]
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([name, value]) => `  ${name}: 0x${value.toString(16)},`);

const out = `/**
 * MACHINE-GENERATED — do not edit by hand.
 * Source: system GLES headers, gl2.h/gl3.h/gl31.h/gl32.h/gl2ext.h/gl3ext.h
 *         (${totalDefines} numeric GL defines parsed)
 *         + packages/webgl/scripts/gen-gl-constants.mjs WEBGL_EXTRA table.
 * Regenerate: node packages/webgl/scripts/gen-gl-constants.mjs
 *
 * WebGL2 enum values on the shim context (WebGL2 uses GL ES values 1:1).
 */
export const GL_CONSTANTS: Readonly<Record<string, number>> = Object.freeze({
${entries.join("\n")}
});

export const GL_CONSTANT_COUNT = ${collected.size};
`;

const outPath = new URL("../src/generated/gl-constants.gen.ts", import.meta.url).pathname;
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, out);
console.log(`wrote ${outPath} (${collected.size} constants from ${totalDefines} header defines)`);
