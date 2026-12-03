/**
 * The environment BRDF LUT on WebGL2 (node-openxr-core headless-rgbd.ts
 * expands it on the CPU): its rows must be in the orientation Babylon samples,
 * v = roughness, so the first row is roughness 0.
 *
 * Babylon's LUT holds the F0 weight in green (reflectance =
 * (F90 - F0) * x + F0 * y). At NdotV ~ 1 it is ~1 for a smooth surface and
 * falls with roughness. The LUT once landed upside down on WebGL2 only, and
 * PBR read roughness 0 from the roughness-1 row: smooth surfaces and PBR
 * skyboxes came out too bright (Babylon.js's PBR visualization tests).
 */
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { createHeadlessGlesContext } from "../src/gles-ffi.js";
import { createWebGL2Context } from "../src/webgl2-shim.js";
import { createBrowserEnvironment } from "../src/webgl2-engine.js";

const SIZE = 64;

function fail(msg: string): never {
  console.error(`PBR BRDF LUT SMOKE: FAIL (${msg})`);
  process.exit(1);
}

type Any = Record<string, any>;

async function main(): Promise<void> {
  const env = xrEnv(process.env, xrEnvDebug(process.env));
  createHeadlessGlesContext(resolveProfile(env), env);
  const gl = createWebGL2Context(env.debug);
  const canvas = await createBrowserEnvironment(gl, SIZE, SIZE, env);
  const BABYLON = (await import("@babylonjs/core")) as Any;
  const engine: Any = new BABYLON.Engine(canvas, false);
  const scene: Any = new BABYLON.Scene(engine);

  const lut: Any = BABYLON.GetEnvironmentBRDFTexture(scene);
  const deadline = Date.now() + 20000;
  while (!(lut.isReady() && lut.getInternalTexture()?.isReady === true && lut.getInternalTexture()._isRGBD === false)) {
    if (Date.now() > deadline) fail("the LUT was not expanded within 20 s");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const internal = lut.getInternalTexture();
  const { width, height } = internal;
  const texels = (await engine._readTexturePixels(internal, width, height, -1, 0)) as Float32Array | Uint16Array;
  if (!(texels instanceof Float32Array)) fail(`readback is ${texels.constructor.name}, not Float32Array`);

  // NdotV ~ 1 is the last column; the first row read back is the first row uploaded (v = 0).
  const green = (row: number): number => texels[(row * width + (width - 1)) * 4 + 1];
  const smooth = green(0);
  const rough = green(height - 1);
  console.log(`[pbr-brdf-lut] ${width}x${height}, F0 weight at NdotV~1: roughness 0 -> ${smooth.toFixed(3)}, roughness 1 -> ${rough.toFixed(3)}`);
  if (!(smooth > 0.9)) fail(`F0 weight at roughness 0 is ${smooth.toFixed(3)}, not ~1: the LUT is upside down`);
  if (!(rough < smooth - 0.2)) fail(`F0 weight at roughness 1 (${rough.toFixed(3)}) is not well below roughness 0 (${smooth.toFixed(3)})`);

  scene.dispose();
  engine.dispose();
  console.log("PBR BRDF LUT SMOKE: PASS");
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error(err);
  fail("exception");
});
