/**
 * The GLES graphics of an OpenXR session (XR_KHR_opengl_es_enable +
 * XR_MNDX_egl_enable): an EGL context on this thread, the session bound to it
 * with XrGraphicsBindingEGLMNDX, and swapchains.ts for the images. Swapchain GL
 * names are only valid in that context, which WebGL2 then runs on.
 */
import * as gen from "@kirknock/node-openxr-core/xr/generated/xr-abi.gen.js";
import { resolveXrFunction } from "@kirknock/node-openxr-core/xr/xr-loader.js";
import { createHeadlessGlesContext, type GlesContext } from "./gles-ffi.js";
import { EyeSwapchains, type SwapchainLayout } from "./swapchains.js";
import { OpenXrSession } from "@kirknock/node-openxr-core/xr/session.js";
import {
  createBoundSession,
  queryGraphicsRequirements,
  type SessionContext,
  type SessionGraphics,
} from "@kirknock/node-openxr-core/xr/session-graphics.js";
import { logger } from "@kirknock/node-openxr-core/log.js";

const sessionLog = logger("session");

const GET_REQUIREMENTS =
  "int32_t xrGetOpenGLESGraphicsRequirementsKHR(void *instance, uint64_t systemId, _Inout_ XrGraphicsRequirementsOpenGLESKHR *graphicsRequirements)";

class GlesSessionGraphics implements SessionGraphics<number> {
  readonly extensions = ["XR_KHR_opengl_es_enable", "XR_MNDX_egl_enable"];
  readonly finishStage = "glFlush";
  layout: SwapchainLayout | undefined;
  gles!: GlesContext;
  private swapchains: EyeSwapchains | null = null;

  constructor(
    private readonly profile: import("@kirknock/node-openxr-core/config/profile.js").AppProfile,
    private readonly env: import("@kirknock/node-openxr-core/config/xr-env.js").XrEnv,
  ) {}

  createSession(context: SessionContext): unknown {
    const { xr, bootstrap } = context;
    // GLES context on this thread, then the session bound to it.
    this.gles = createHeadlessGlesContext(this.profile, this.env);
    sessionLog.info(
      `EGL platform=${this.gles.platform} vendor=${this.gles.vendor} ` +
        `gl=${this.gles.glVersion} renderer=${this.gles.glRenderer}`,
    );

    // Spec requirement: query graphics requirements before xrCreateSession.
    const getRequirements = resolveXrFunction(bootstrap, xr.raw, "xrGetOpenGLESGraphicsRequirementsKHR", GET_REQUIREMENTS);
    const range = queryGraphicsRequirements(getRequirements, context, gen.XR_TYPE_GRAPHICS_REQUIREMENTS_OPENGL_ES_KHR, "xrGetOpenGLESGraphicsRequirementsKHR");
    sessionLog.info(`runtime GLES requirements: ${range}`);

    const session = createBoundSession(
      context,
      "XrGraphicsBindingEGLMNDX",
      {
        type: gen.XR_TYPE_GRAPHICS_BINDING_EGL_MNDX,
        next: null,
        getProcAddress: this.gles.getProcAddressPtr,
        display: this.gles.display,
        config: this.gles.config,
        context: this.gles.context,
      },
      "xrCreateSession(EGL)",
    );
    sessionLog.info("session created (GLES/EGL binding accepted)");
    return session;
  }

  createSwapchains({ xr, bootstrap }: SessionContext, session: unknown, eyeCount: number, width: number, height: number): EyeSwapchains {
    this.swapchains = new EyeSwapchains(xr, bootstrap, session, eyeCount, width, height, this.layout);
    return this.swapchains;
  }

  finishRendering(): void {
    this.gles.gl.flush();
  }

  uploadPixels(eye: number, pixels: Uint8Array): void {
    this.swapchains!.upload(eye, pixels, this.gles);
  }
}

export class OpenXrGlesSession extends OpenXrSession<number> {
  private readonly glesGraphics: GlesSessionGraphics;

  constructor(
    profile: import("@kirknock/node-openxr-core/config/profile.js").AppProfile,
    timing: import("@kirknock/node-openxr-core/timing.js").FrameTiming,
    env: import("@kirknock/node-openxr-core/config/xr-env.js").XrEnv,
  ) {
    const graphics = new GlesSessionGraphics(profile, env);
    super(profile, timing, graphics, env);
    this.glesGraphics = graphics;
  }

  get glesContext(): GlesContext {
    return this.glesGraphics.gles;
  }

  /**
   * `swapchainLayout`: "per-eye" (default; the eye-target renderer and the
   * pattern tool) or "side-by-side" (one 2W x H image, rendered through the
   * WebGL default framebuffer like a browser's XRWebGLLayer).
   */
  override async init(applicationName: string, options: { swapchainLayout?: SwapchainLayout; seeThrough?: boolean } = {}): Promise<void> {
    this.glesGraphics.layout = options.swapchainLayout;
    await super.init(applicationName, options);
  }
}
