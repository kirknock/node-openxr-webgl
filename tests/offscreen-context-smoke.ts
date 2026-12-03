/**
 * A canvas the page creates gives its own WebGL2 context (offscreen-context.ts),
 * as in a browser:
 *
 *   - Babylon's DumpDataAsync (the glTF serializer's texture export) renders
 *     pixels in a second engine on such a canvas and encodes it: the PNG
 *     decodes to exactly the pixels given, a pixel of alpha 10 included
 *     (DumpTools asks for premultipliedAlpha false)
 *   - the page's own context keeps its state and stays current
 */
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { decodeImage } from "@kirknock/node-openxr-core/platform/image-polyfill.js";
import { createHeadlessGlesContext } from "../src/gles-ffi.js";
import { createWebGL2Context } from "../src/webgl2-shim.js";
import { createBrowserEnvironment } from "../src/webgl2-engine.js";

function fail(msg: string): never {
  console.error(`OFFSCREEN CONTEXT SMOKE: FAIL (${msg})`);
  process.exit(1);
}

type Any = Record<string, any>;

async function main(): Promise<void> {
  const env = xrEnv(process.env, xrEnvDebug(process.env));
  createHeadlessGlesContext(resolveProfile(env), env);
  const gl = createWebGL2Context(env.debug) as unknown as Any;
  const canvas = await createBrowserEnvironment(gl as never, 64, 64, env);
  const BABYLON = (await import("@babylonjs/core")) as Any;
  const engine: Any = new BABYLON.Engine(canvas, false);

  // Page state the second context must not touch.
  gl.clearColor(0.25, 0.5, 0.75, 1);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);

  const pixels = new Uint8Array([200, 100, 50, 10, 0, 255, 0, 255]);
  const png = (await BABYLON.DumpTools.DumpDataAsync(2, 1, pixels, "image/png", undefined, false, true)) as ArrayBuffer;
  const decoded = decodeImage(new Uint8Array(png));
  if (decoded.width !== 2 || decoded.height !== 1 || [...pixels].some((v, i) => decoded[i] !== v)) {
    fail(`DumpDataAsync encoded ${decoded.width}x${decoded.height} ${Array.from(decoded).join(",")}, not ${[...pixels].join(",")}`);
  }
  console.log("[offscreen] DumpDataAsync through a second context: exact pixels");

  const clear = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
  if (clear[0] !== 0.25 || clear[2] !== 0.75) fail(`the page's clear colour became ${Array.from(clear).join(",")}`);
  if (gl.getParameter(gl.TEXTURE_BINDING_2D) !== texture.name) fail("the page's texture binding changed");
  if (gl.getError() !== gl.NO_ERROR) fail("GL error on the page's context");
  console.log("[offscreen] the page's context kept its state");

  engine.dispose();
  console.log("OFFSCREEN CONTEXT SMOKE: PASS");
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error(err);
  fail("exception");
});
