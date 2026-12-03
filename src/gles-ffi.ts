/**
 * EGL + OpenGL ES bindings via koffi.
 *
 * Creates a windowless (surfaceless when available) GLES 3 context that is
 * used both for the OpenXR XR_MNDX_egl_enable session binding and for
 * writing pixels into OpenXR GLES swapchain images (glTexSubImage2D).
 *
 * All EGL/GL numeric constants below are the fixed spec values.
 */
import koffi from "koffi";
import { openSync } from "node:fs";
import { settleAutoProfile, type AppProfile } from "@kirknock/node-openxr-core/config/profile.js";
import type { XrEnv } from "@kirknock/node-openxr-core/config/xr-env.js";
import { debugLogger, logger } from "@kirknock/node-openxr-core/log.js";

const glesLog = logger("gles");
/** GBM probe failures are expected on machines without it — XR_INPUT_DEBUG only. */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
export const EGL = {
  SUCCESS: 0x3000,
  BAD_DISPLAY: 0x3008,
  BAD_ALLOC: 0x3003,
  NOT_INITIALIZED: 0x3001,
  FALSE: 0,
  TRUE: 1,

  NONE: 0x3038,
  VENDOR: 0x3053,
  VERSION: 0x3054,
  EXTENSIONS: 0x3055,

  SURFACE_TYPE: 0x3033,
  RENDERABLE_TYPE: 0x3040,
  PBUFFER_BIT: 0x0001,
  OPENGL_ES3_BIT: 0x00000040,

  CONTEXT_CLIENT_VERSION: 0x3098,
  OPENGL_ES_API: 0x30a0,

  PLATFORM_SURFACELESS_MESA: 0x31dd,
  PLATFORM_GBM_MESA: 0x31d6,
} as const;

export const GL = {
  NO_ERROR: 0,
  TEXTURE_2D: 0x0de1,
  UNPACK_ALIGNMENT: 0x0cf5,
  RGBA: 0x1908,
  UNSIGNED_BYTE: 0x1401,
  RGBA8: 0x8058,
} as const;

type XrFn = (...args: unknown[]) => unknown;

export interface GlesContext {
  platform: "gbm-mesa" | "surfaceless-mesa" | "default";
  display: unknown;
  config: unknown;
  context: unknown;
  /** Raw PFNEGLGETPROCADDRESSPROC pointer, needed by XrGraphicsBindingEGLMNDX. */
  getProcAddressPtr: unknown;
  vendor: string;
  version: string;
  clientExtensions: string;
  glVersion: string;
  glRenderer: string;
  /** True when the GL renderer is a software rasterizer (llvmpipe et al). */
  software: boolean;
  egl: {
    makeCurrent: XrFn;
    destroyContext: XrFn;
    terminate: XrFn;
    getError: XrFn;
    createContext: XrFn;
    getCurrentContext: XrFn;
  };
  gl: {
    getString: XrFn;
    bindTexture: XrFn;
    pixelStorei: XrFn;
    texSubImage2D: XrFn;
    flush: XrFn;
    finish: XrFn;
    getError: XrFn;
  };
}

let lastContext: GlesContext | null = null;

/** The context createHeadlessGlesContext made last (the page's), or null. */
export function headlessGlesContext(): GlesContext | null {
  return lastContext;
}

/**
 * Another GLES 3 context on the same display and config, not sharing objects
 * with the first: a second canvas's WebGL context (offscreen-context.ts).
 * Not made current.
 */
export function createSecondGlesContext(base: GlesContext): unknown {
  const attribs = new Int32Array([EGL.CONTEXT_CLIENT_VERSION, 3, EGL.NONE]);
  const context = base.egl.createContext(base.display, base.config, null, attribs);
  if (context === null || context === undefined) eglFail(base.egl.getError, "eglCreateContext (second context)");
  return context;
}

function eglFail(eglGetError: XrFn, what: string): never {
  throw new Error(`${what} failed: EGL error 0x${Number(eglGetError()).toString(16)}`);
}

/**
 * Creates a current GLES3 context on this thread. Platform order depends on
 * the profile: perf targets hardware GL via GBM (the NVIDIA-capable path)
 * first; dev prefers the dependency-free Mesa surfaceless platform. The
 * profile's auto mode is settled once the real GL renderer string is known
 * (software rasterizer => dev).
 */
export function createHeadlessGlesContext(profile: AppProfile, env: XrEnv): GlesContext {
  const glesDebugLog = debugLogger(env.debug, "input", "gles");
  const eglLib = koffi.load("libEGL.so.1");
  const glLib = koffi.load("libGLESv2.so.2");

  const eglGetError = eglLib.func("int32_t eglGetError()") as XrFn;
  const eglGetDisplay = eglLib.func("void *eglGetDisplay(void *display_id)") as XrFn;
  const eglInitialize = eglLib.func(
    "int32_t eglInitialize(void *dpy, _Out_ int32_t *major, _Out_ int32_t *minor)",
  ) as XrFn;
  const eglQueryString = eglLib.func("const char *eglQueryString(void *dpy, int32_t name)") as XrFn;
  const eglChooseConfig = eglLib.func(
    "int32_t eglChooseConfig(void *dpy, const int32_t *attrib_list, _Out_ void **configs, int32_t config_size, _Out_ int32_t *num_config)",
  ) as XrFn;
  const eglBindAPI = eglLib.func("int32_t eglBindAPI(int32_t api)") as XrFn;
  const eglCreateContext = eglLib.func(
    "void *eglCreateContext(void *dpy, void *config, void *share_context, const int32_t *attrib_list)",
  ) as XrFn;
  const eglMakeCurrent = eglLib.func(
    "int32_t eglMakeCurrent(void *dpy, void *draw, void *read, void *ctx)",
  ) as XrFn;
  const eglDestroyContext = eglLib.func(
    "int32_t eglDestroyContext(void *dpy, void *ctx)",
  ) as XrFn;
  const eglTerminate = eglLib.func("int32_t eglTerminate(void *dpy)") as XrFn;
  const eglGetCurrentContext = eglLib.func("void *eglGetCurrentContext()") as XrFn;

  // eglGetProcAddress doubles as the MNDX binding's getProcAddress member.
  const eglGetProcAddress = eglLib.func(
    "void *eglGetProcAddress(const char *name)",
  ) as XrFn;
  const getProcAddressPtr = eglLib.symbol("eglGetProcAddress", "void *");
  const getPlatformDisplayExt = koffi.decode(
    eglGetProcAddress("eglGetPlatformDisplayEXT"),
    koffi.proto("void *eglGetPlatformDisplayEXT(int32_t platform, void *native_display, const int32_t *attrib_list)"),
  ) as XrFn;

  const glGetString = glLib.func("const char *glGetString(uint32_t name)") as XrFn;
  const glBindTexture = glLib.func(
    "void glBindTexture(uint32_t target, uint32_t texture)",
  ) as XrFn;
  const glPixelStorei = glLib.func(
    "void glPixelStorei(uint32_t pname, int32_t param)",
  ) as XrFn;
  const glTexSubImage2D = glLib.func(
    "void glTexSubImage2D(uint32_t target, int32_t level, int32_t xoffset, int32_t yoffset, int32_t width, int32_t height, uint32_t format, uint32_t type, const void *pixels)",
  ) as XrFn;
  const glFlush = glLib.func("void glFlush()") as XrFn;
  const glFinish = glLib.func("void glFinish()") as XrFn;
  const glGetError = glLib.func("int32_t glGetError()") as XrFn;

  // --- display: platform cascade ------------------------------------------
  const clientExtensions = String(eglQueryString(null, EGL.EXTENSIONS));
  const gbmAvailable = clientExtensions.includes("EGL_MESA_platform_gbm");
  const surfacelessAvailable = clientExtensions.includes("EGL_MESA_platform_surfaceless");

  const attemptGbm = (): unknown => {
    if (!gbmAvailable) return null;
    try {
      const gbmLib = koffi.load("libgbm.so.1");
      const gbmCreateDevice = gbmLib.func("void *gbm_create_device(int32_t fd)") as XrFn;
      const fd = openSync("/dev/dri/renderD128", "r+");
      const gbmDevice = gbmCreateDevice(fd);
      if (gbmDevice === null || gbmDevice === undefined) return null;
      const display = getPlatformDisplayExt(EGL.PLATFORM_GBM_MESA, gbmDevice, null);
      return display ?? null;
    } catch (err) {
      glesDebugLog.warn("GBM platform attempt failed:", err);
      return null;
    }
  };
  const attemptSurfaceless = (): unknown => {
    if (!surfacelessAvailable) return null;
    return getPlatformDisplayExt(EGL.PLATFORM_SURFACELESS_MESA, null, null) ?? null;
  };

  let platform: GlesContext["platform"] = "default";
  let display: unknown = null;
  const attempts: Array<[GlesContext["platform"], () => unknown]> =
    profile.mode === "perf"
      ? [
          ["gbm-mesa", attemptGbm],
          ["surfaceless-mesa", attemptSurfaceless],
        ]
      : [
          ["surfaceless-mesa", attemptSurfaceless],
          ["gbm-mesa", attemptGbm],
        ];
  for (const [name, attempt] of attempts) {
    display = attempt();
    if (display !== null && display !== undefined) {
      platform = name;
      break;
    }
  }
  if (display === null || display === undefined) {
    display = eglGetDisplay(null);
    platform = "default";
  }
  if (display === null || display === undefined) {
    eglFail(eglGetError, "eglGetDisplay");
  }

  const majorOut = [0];
  const minorOut = [0];
  if (eglInitialize(display, majorOut, minorOut) !== EGL.TRUE) {
    eglFail(eglGetError, "eglInitialize");
  }

  // --- config: GLES3 renderable --------------------------------------------
  const cfgAttribs = new Int32Array([
    EGL.RENDERABLE_TYPE, EGL.OPENGL_ES3_BIT,
    EGL.SURFACE_TYPE, EGL.PBUFFER_BIT, // harmless on surfaceless, needed by some drivers
    EGL.NONE,
  ]);
  const configs = [null];
  const numConfig = [0];
  if (eglChooseConfig(display, cfgAttribs, configs, 1, numConfig) !== EGL.TRUE || numConfig[0] < 1) {
    eglFail(eglGetError, "eglChooseConfig");
  }
  const config = configs[0];

  // --- context: GLES 3.0 ----------------------------------------------------
  if (eglBindAPI(EGL.OPENGL_ES_API) !== EGL.TRUE) {
    eglFail(eglGetError, "eglBindAPI(EGL_OPENGL_ES_API)");
  }
  const ctxAttribs = new Int32Array([EGL.CONTEXT_CLIENT_VERSION, 3, EGL.NONE]);
  const context = eglCreateContext(display, config, null, ctxAttribs);
  if (context === null || context === undefined) {
    eglFail(eglGetError, "eglCreateContext");
  }
  if (eglMakeCurrent(display, null, null, context) !== EGL.TRUE) {
    eglFail(eglGetError, "eglMakeCurrent (surfaceless context)");
  }

  const glVersion = String(glGetString(0x1f02)); // GL_VERSION
  const glRenderer = String(glGetString(0x1f01)); // GL_RENDERER
  const software = /llvmpipe|softpipe|swiftshader/i.test(glRenderer);
  const settled = settleAutoProfile(profile, glRenderer, env);
  if (software) {
    if (settled.mode === "perf") {
      glesLog.warn(
        `WARNING: GL context is SOFTWARE (${glRenderer}) on a perf profile — ` +
          "this fully explains low fps. Check the GBM/NVIDIA EGL path " +
          "(profile perf tries GBM via /dev/dri/renderD128 first).",
      );
    } else {
      glesLog.info(`software GL (${glRenderer}) — dev profile, expected on the VM`);
    }
  } else {
    glesLog.info(`hardware GL renderer: ${glRenderer}`);
  }

  lastContext = {
    platform,
    display,
    config,
    context,
    getProcAddressPtr,
    vendor: String(eglQueryString(display, EGL.VENDOR)),
    version: String(eglQueryString(display, EGL.VERSION)),
    clientExtensions,
    glVersion,
    glRenderer,
    software,
    egl: {
      makeCurrent: eglMakeCurrent,
      destroyContext: eglDestroyContext,
      terminate: eglTerminate,
      getError: eglGetError,
      createContext: eglCreateContext,
      getCurrentContext: eglGetCurrentContext,
    },
    gl: {
      getString: glGetString,
      bindTexture: glBindTexture,
      pixelStorei: glPixelStorei,
      texSubImage2D: glTexSubImage2D,
      flush: glFlush,
      finish: glFinish,
      getError: glGetError,
    },
  };
  return lastContext;
}
