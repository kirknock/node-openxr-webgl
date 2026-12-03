/**
 * 2D canvas smoke — the platform's document canvas (@napi-rs/canvas) is a
 * valid WebGL texture source through the shim, as Babylon's DynamicTexture
 * uses it (6-arg texImage2D DOM overload, and texSubImage2D).
 *
 *   1. document.createElement("canvas") yields a 2D-capable canvas
 *   2. draw left half red / right half blue, upload with texImage2D
 *   3. read the texture back: colors land on the correct halves, rows
 *      top-first (no UNPACK_FLIP_Y) — then flipped with UNPACK_FLIP_Y
 *   4. texSubImage2D from the canvas updates the texture
 */
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { createHeadlessGlesContext } from "../src/gles-ffi.js";
import { createWebGL2Context } from "../src/webgl2-shim.js";
import { documentShim } from "@kirknock/node-openxr-core/platform/headless-canvas.js";
import { installCanvas2d } from "@kirknock/node-openxr-core/platform/canvas-2d.js";

const W = 64;
const H = 32;

function fail(msg: string): never {
  console.error(`CANVAS2D SMOKE: FAIL (${msg})`);
  process.exit(1);
}

interface Ctx2d {
  fillStyle: string;
  fillRect(x: number, y: number, w: number, h: number): void;
}

const env = xrEnv(process.env, xrEnvDebug(process.env));
createHeadlessGlesContext(resolveProfile(env), env);
const gl = createWebGL2Context(env.debug) as unknown as Record<string, any>;
documentShim();
installCanvas2d();

const canvas = (globalThis as unknown as { document: { createElement(t: string): any } }).document.createElement("canvas");
canvas.width = W;
canvas.height = H;
const ctx = canvas.getContext("2d") as Ctx2d | null;
if (ctx === null) fail("document canvas has no 2d context");
const paint = (top: string, bottom: string): void => {
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, W, H / 2);
  ctx.fillStyle = bottom;
  ctx.fillRect(0, H / 2, W, H / 2);
};

const tex = gl.createTexture();
gl.bindTexture(gl.TEXTURE_2D, tex);
const pixelAt = (px: Uint8Array, x: number, y: number): number[] => Array.from(px.subarray((y * W + x) * 4, (y * W + x) * 4 + 4));
const isColor = (p: number[], rgb: [number, number, number]): boolean => p.every((v, i) => i === 3 ? v === 255 : Math.abs(v - rgb[i]) < 3);

// texImage2D, no flip: row 0 (GL bottom / first uploaded row) = canvas top.
paint("#ff0000", "#0000ff");
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
let px = gl.readForeignTexturePixels(tex.name, W, H);
if (!isColor(pixelAt(px, 4, 2), [255, 0, 0]) || !isColor(pixelAt(px, 4, H - 3), [0, 0, 255])) {
  fail(`texImage2D colors wrong: row0=${pixelAt(px, 4, 2)} rowN=${pixelAt(px, 4, H - 3)}`);
}
console.log("[smoke] texImage2D(canvas): rows top-first, colors exact");

// With UNPACK_FLIP_Y the canvas top lands in the last row.
gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
px = gl.readForeignTexturePixels(tex.name, W, H);
if (!isColor(pixelAt(px, 4, 2), [0, 0, 255]) || !isColor(pixelAt(px, 4, H - 3), [255, 0, 0])) {
  fail(`UNPACK_FLIP_Y not applied: row0=${pixelAt(px, 4, 2)} rowN=${pixelAt(px, 4, H - 3)}`);
}
console.log("[smoke] UNPACK_FLIP_Y honoured for canvas sources");

// texSubImage2D (7-arg DOM overload) from a repainted canvas.
paint("#00ff00", "#00ff00");
gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
px = gl.readForeignTexturePixels(tex.name, W, H);
if (!isColor(pixelAt(px, 4, 2), [0, 255, 0])) fail(`texSubImage2D not applied: ${pixelAt(px, 4, 2)}`);
console.log("[smoke] texSubImage2D(canvas) updates the texture");

console.log("CANVAS2D SMOKE: PASS");
process.exit(0);
