/**
 * What a WebGL2 run installs on top of the shared browser surface
 * (platform/browser-env.ts), for Babylon's Engine on the koffi/EGL context: the
 * WebGL classes' constants, the app's canvas, and preloading of the material
 * GLSL modules whose lazy import()s can never settle under tsx (see webgl2-smoke
 * level c). Also used by GL tests that render without an XR runtime.
 */
import { installWebGL2GlobalClasses, type WebGL2Shim } from "./webgl2-shim.js";
import { createHeadlessCanvas, type HeadlessCanvas } from "@kirknock/node-openxr-core/platform/headless-canvas.js";
import { installBrowserEnvironment, type AppCanvas } from "@kirknock/node-openxr-core/platform/browser-env.js";
import { preloadStandardMaterialShaders, SHADER_LANGUAGE } from "@kirknock/node-openxr-core/platform/babylon-headless.js";
import { setCanvasWebGLFactory } from "@kirknock/node-openxr-core/platform/canvas-2d.js";
import { createOffscreenWebGL2 } from "./offscreen-context.js";

/** Canvas whose getContext("webgl2") returns the koffi-backed shim. */
export function createHeadlessWebglCanvas(gl: WebGL2Shim, width = 1, height = 1): HeadlessCanvas {
  return createHeadlessCanvas(width, height, (type) => (type === "webgl2" || type === "experimental-webgl2" ? gl : null));
}

/** The browser surface on a WebGL2 shim context, whose canvas it returns. */
export async function createBrowserEnvironment(gl: WebGL2Shim, width: number, height: number): Promise<AppCanvas> {
  installWebGL2GlobalClasses();
  const canvas = await installBrowserEnvironment(width, height, () => createHeadlessWebglCanvas(gl, width, height));
  // Browser invariant IWER relies on: the context knows its canvas.
  gl.canvas = canvas;
  // Canvases the page creates get their own WebGL2 context (offscreen-context.ts).
  setCanvasWebGLFactory((element) => {
    const offscreen = createOffscreenWebGL2(element);
    if (offscreen !== null) (offscreen.gl as unknown as { canvas: unknown }).canvas = element;
    return offscreen;
  });
  await preloadStandardMaterialShaders(SHADER_LANGUAGE.GLSL);
  return canvas;
}
