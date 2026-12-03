/**
 * startNodeXR(): the platform (platform/node-xr.ts) around WebGL2. The session
 * uses ONE side-by-side swapchain (2W x H). The WebGL2 shim's default framebuffer
 * is redirected to the acquired image, so the XRWebGLLayer Babylon creates
 * (framebuffer = null, IWER's left|right viewports) renders straight into it; the
 * projection layer submits each half as that eye's sub-image. IWER clears the
 * layer to transparent black each frame, as browsers do.
 */
import { startPlatform, type NodeXrPlatform } from "@kirknock/node-openxr-core/platform/node-xr.js";
import type { XrEnv } from "@kirknock/node-openxr-core/config/xr-env.js";
import type { OpenXrGlesSession } from "./gles-session.js";
import type { WebGL2Shim, WebGL2ShimExtras } from "./webgl2-shim.js";
import { GL_CONSTANTS } from "./generated/gl-constants.gen.js";
import { createBrowserEnvironment } from "./webgl2-engine.js";

export interface WebGlInternals {
  session: OpenXrGlesSession;
  gl: WebGL2Shim & WebGL2ShimExtras;
  /** Called after each rendered frame with the acquired image (still bound). */
  onFrameRendered?: (frame: number, glName: number, width: number, height: number) => void;
}

export async function startNodeXR(options: { applicationName?: string; passthrough?: boolean; env: XrEnv }): Promise<NodeXrPlatform<WebGlInternals>> {
  return startPlatform<number, WebGlInternals>(options, async (profile, timing, applicationName, _iwerDevice, env) => {
    // OpenXR session: creates the EGL context and a side-by-side swapchain.
    const { OpenXrGlesSession } = await import("./gles-session.js");
    const session = new OpenXrGlesSession(profile, timing, env);
    // Starts opaque; run() switches to see-through if the app enters immersive-ar.
    await session.init(applicationName, { swapchainLayout: "side-by-side", seeThrough: false });
    const { width, height } = session.swapchainImageSize;

    // WebGL2 on that context + the browser surface the app's Babylon uses.
    const { createWebGL2Context } = await import("./webgl2-shim.js");
    const gl = createWebGL2Context(env.debug);
    gl.setDrawingBufferSize(width, height);
    const canvas = await createBrowserEnvironment(gl, width, height, env);

    const { PlatformDiagnostics } = await import("./diagnostics.js");
    const diagnostics = new PlatformDiagnostics(gl, env.debug);
    const internals: WebGlInternals = { session, gl };
    return {
      session,
      canvas,
      internals,
      description: `side-by-side swapchain ${width}x${height}, canvas/default framebuffer ${width}x${height}`,
      get lastSample() {
        return diagnostics.lastSample;
      },
      prepare: () => diagnostics.init(),
      describe(report) {
        const gles = session.glesContext;
        report.gl = { platform: gles.platform, vendor: gles.vendor, renderer: gles.glRenderer, version: gles.glVersion, software: gles.software };
      },
      beginFrame([glName]) {
        gl.setDefaultFramebufferTarget(glName, width, height);
      },
      endFrame(frame, [glName], views) {
        // Re-bind: content may have left an offscreen target bound.
        gl.bindFramebuffer(GL_CONSTANTS.FRAMEBUFFER, null);
        diagnostics.frameRendered(frame, glName, width, height, views);
        internals.onFrameRendered?.(frame, glName, width, height);
      },
      shutdown() {
        gl.setDefaultFramebufferTarget(null, width, height);
      },
    };
  });
}
