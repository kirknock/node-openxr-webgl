/**
 * What WebGL's default framebuffer (bindFramebuffer(target, null)) is on the
 * shim. Surfaceless EGL has NO default framebuffer: Babylon's main-pass
 * clear/bind of "framebuffer 0" would raise INVALID_FRAMEBUFFER_OPERATION.
 * So null binds a hidden dummy FBO, a valid (never displayed) "canvas" —
 * or, while a target is set, an FBO on the acquired swapchain image, which is
 * what an XRWebGLLayer with a null framebuffer renders into.
 *
 * Everything here may run lazily inside a WebGL call, so it restores the GL
 * bindings it touches: engines cache theirs, and a leaked glBindTexture once
 * made the next upload land in the wrong texture (smoke:canvas2d).
 */
import { GL_CONSTANTS as C } from "./generated/gl-constants.gen.js";
import type { RawFn, RawGl } from "./gles3-bindings.js";

export class DefaultFramebuffer {
  private dummy: number | null = null;
  private scratchRead: number | null = null;
  private present: number | null = null;
  private presentDepthStencil: number | null = null;
  private presentSize = { width: 0, height: 0 };
  private presentActive = false;

  constructor(private readonly raw: RawGl) {}

  /** The GL name standing in for WebGL's default framebuffer right now. */
  name(): number {
    return this.presentActive && this.present !== null ? this.present : this.ensureDummy();
  }

  /**
   * Makes the default framebuffer an FBO whose color attachment is
   * `colorTexture` (a foreign texture, e.g. the acquired swapchain image) with
   * a depth/stencil renderbuffer of its size; `null` restores the dummy.
   * Leaves the default framebuffer bound.
   */
  setTarget(colorTexture: number | null, width: number, height: number): void {
    const raw = this.raw;
    if (colorTexture === null) {
      this.presentActive = false;
      raw.glBindFramebuffer(C.FRAMEBUFFER, this.ensureDummy());
      return;
    }
    this.present ??= genName(raw.glGenFramebuffers);
    raw.glBindFramebuffer(C.FRAMEBUFFER, this.present);
    if (this.presentDepthStencil === null || this.presentSize.width !== width || this.presentSize.height !== height) {
      this.presentDepthStencil ??= genName(raw.glGenRenderbuffers);
      const previousRenderbuffer = this.integer(C.RENDERBUFFER_BINDING);
      raw.glBindRenderbuffer(C.RENDERBUFFER, this.presentDepthStencil);
      raw.glRenderbufferStorage(C.RENDERBUFFER, C.DEPTH24_STENCIL8, width, height);
      raw.glBindRenderbuffer(C.RENDERBUFFER, previousRenderbuffer);
      raw.glFramebufferRenderbuffer(C.FRAMEBUFFER, C.DEPTH_STENCIL_ATTACHMENT, C.RENDERBUFFER, this.presentDepthStencil);
      this.presentSize = { width, height };
    }
    raw.glFramebufferTexture2D(C.FRAMEBUFFER, C.COLOR_ATTACHMENT0, C.TEXTURE_2D, colorTexture, 0);
    const status = Number(raw.glCheckFramebufferStatus(C.FRAMEBUFFER));
    if (status !== C.FRAMEBUFFER_COMPLETE) {
      throw new Error(`webgl2-shim: default framebuffer target incomplete (0x${status.toString(16)})`);
    }
    this.clearDepthStencil();
    this.presentActive = true;
  }

  /**
   * Depth 1, stencil 0: what WebGL's drawing buffer starts with, and what an
   * XR frame's framebuffer holds at the start of each frame. GLES leaves a new
   * renderbuffer undefined (Mesa: depth 0), and a page that draws into the
   * canvas with depth testing on without clearing it first (a frame graph's
   * last post process) drew nothing. glClear obeys the scissor test and the
   * depth and stencil write masks: those are set for the clear and restored.
   */
  private clearDepthStencil(): void {
    const raw = this.raw;
    const scissor = Number(raw.glIsEnabled(C.SCISSOR_TEST)) !== 0;
    const depthMask = new Uint8Array(1);
    raw.glGetBooleanv(C.DEPTH_WRITEMASK, depthMask);
    const stencilFront = this.integer(C.STENCIL_WRITEMASK);
    const stencilBack = this.integer(C.STENCIL_BACK_WRITEMASK);
    if (scissor) raw.glDisable(C.SCISSOR_TEST);
    raw.glDepthMask(1);
    raw.glStencilMask(0xff);
    raw.glClearBufferfi(C.DEPTH_STENCIL, 0, 1, 0);
    if (scissor) raw.glEnable(C.SCISSOR_TEST);
    raw.glDepthMask(depthMask[0]);
    raw.glStencilMaskSeparate(C.FRONT, stencilFront);
    raw.glStencilMaskSeparate(C.BACK, stencilBack);
  }

  /** RGBA8 pixels of a foreign texture through a scratch FBO (diagnostics); rebinds the default framebuffer. */
  readForeignTexturePixels(name: number, width: number, height: number): Uint8Array {
    const raw = this.raw;
    this.scratchRead ??= genName(raw.glGenFramebuffers);
    raw.glBindFramebuffer(C.FRAMEBUFFER, this.scratchRead);
    raw.glFramebufferTexture2D(C.FRAMEBUFFER, C.COLOR_ATTACHMENT0, C.TEXTURE_2D, name, 0);
    const pixels = new Uint8Array(width * height * 4);
    raw.glReadPixels(0, 0, width, height, C.RGBA, C.UNSIGNED_BYTE, pixels);
    raw.glBindFramebuffer(C.FRAMEBUFFER, this.name());
    return pixels;
  }

  private ensureDummy(): number {
    if (this.dummy !== null) return this.dummy;
    const raw = this.raw;
    const fbo = genName(raw.glGenFramebuffers);
    const texture = genName(raw.glGenTextures);
    // Runs inside bindFramebuffer(null): restore the caller's texture binding.
    const previousTexture = this.integer(C.TEXTURE_BINDING_2D);
    raw.glBindTexture(C.TEXTURE_2D, texture);
    raw.glTexImage2D(C.TEXTURE_2D, 0, C.RGBA8, 16, 16, 0, C.RGBA, C.UNSIGNED_BYTE, null);
    raw.glBindTexture(C.TEXTURE_2D, previousTexture);
    raw.glBindFramebuffer(C.FRAMEBUFFER, fbo);
    raw.glFramebufferTexture2D(C.FRAMEBUFFER, C.COLOR_ATTACHMENT0, C.TEXTURE_2D, texture, 0);
    raw.glBindFramebuffer(C.FRAMEBUFFER, 0);
    this.dummy = fbo;
    return fbo;
  }

  /** Current integer GL state (e.g. a binding), for save/restore. */
  private integer(pname: number): number {
    const out = new Int32Array(1);
    this.raw.glGetIntegerv(pname, out);
    return out[0];
  }
}

function genName(gen: RawFn): number {
  const out = new Uint32Array(1);
  gen(1, out);
  return out[0];
}
