/**
 * GLES swapchains for the stereo views: format choice (prefer GL_RGBA8),
 * creation, acquire/wait/release, and the CPU-pixel upload (the `pattern`
 * tool). Both eyes share one geometry. Two layouts:
 *
 *   per-eye       one swapchain per eye (W x H each)
 *   side-by-side  one swapchain (eyeCount*W x H); eye i is the sub-image at
 *                 x = i*W — exactly the viewports an XRWebGLLayer with a
 *                 null framebuffer hands to WebXR content (left | right)
 */
import * as gen from "@kirknock/node-openxr-core/xr/generated/xr-abi.gen.js";
import { resolveXrFunction, type LoaderBootstrap, type XrHandle } from "@kirknock/node-openxr-core/xr/xr-loader.js";
import {
  acquireSwapchainImage,
  createSwapchain,
  destroySwapchains,
  enumerateSwapchainFormats,
  enumerateSwapchainImages,
  releaseSwapchainImage,
} from "@kirknock/node-openxr-core/xr/swapchain.js";
import { GL, type GlesContext } from "./gles-ffi.js";
import type { EyeSubImage } from "@kirknock/node-openxr-core/xr/session-graphics.js";
import { logger } from "@kirknock/node-openxr-core/log.js";

const sessionLog = logger("session");

const ENUMERATE_IMAGES =
  "int32_t xrEnumerateSwapchainImages(void *swapchain, uint32_t imageCapacityInput, _Out_ uint32_t *imageCountOutput, _Inout_ XrSwapchainImageOpenGLESKHR *images)";

function chooseFormat(xr: XrHandle, session: unknown): number {
  const formats = enumerateSwapchainFormats(xr, session);
  const chosen = formats.includes(GL.RGBA8) ? GL.RGBA8 : formats[0];
  sessionLog.info(
    `swapchain formats: [${formats.map((f) => "0x" + f.toString(16)).join(", ")}] -> 0x${chosen.toString(16)}`,
  );
  return chosen;
}

export type SwapchainLayout = "per-eye" | "side-by-side";

export class EyeSwapchains {
  /** Native swapchain handles (one per eye, or one shared). */
  readonly handles: unknown[] = [];
  /** GL texture names: images[swapchain][imageIndex]. */
  readonly images: number[][] = [];
  /** Width of one swapchain image (side-by-side: eyeCount * width). */
  readonly imageWidth: number;

  /** `width`/`height`: the per-eye view size. */
  constructor(
    private readonly xr: XrHandle,
    bootstrap: LoaderBootstrap,
    session: unknown,
    readonly eyeCount: number,
    readonly width: number,
    readonly height: number,
    readonly layout: SwapchainLayout = "per-eye",
  ) {
    const format = chooseFormat(xr, session);
    const count = layout === "side-by-side" ? 1 : eyeCount;
    this.imageWidth = layout === "side-by-side" ? width * eyeCount : width;
    const enumerateImages = resolveXrFunction(bootstrap, xr.raw, "xrEnumerateSwapchainImages", ENUMERATE_IMAGES);
    for (let eye = 0; eye < count; eye++) {
      const swapchain = createSwapchain(xr, session, { format, width: this.imageWidth, height }, `xrCreateSwapchain(eye ${eye})`);
      this.handles.push(swapchain);
      this.images.push(enumerateSwapchainImages(enumerateImages, swapchain, gen.XR_TYPE_SWAPCHAIN_IMAGE_OPENGL_ES_KHR).map(Number));
      sessionLog.info(
        `${layout === "side-by-side" ? "stereo (side-by-side)" : `eye ${eye}:`} swapchain ${this.imageWidth}x${height} with ${this.images[eye].length} images (GL names ${this.images[eye].join(",")})`,
      );
    }
  }

  /** Where eye `eye`'s view is rendered (for the projection layer). */
  subImage(eye: number): EyeSubImage {
    return this.layout === "side-by-side"
      ? { swapchain: 0, x: eye * this.width, y: 0, width: this.width, height: this.height }
      : { swapchain: eye, x: 0, y: 0, width: this.width, height: this.height };
  }

  /** Acquires + waits the next image of swapchain `index`; returns its GL name. */
  acquire(index: number): number {
    return this.images[index][acquireSwapchainImage(this.xr, this.handles[index])];
  }

  release(index: number): void {
    releaseSwapchainImage(this.xr, this.handles[index], `xrReleaseSwapchainImage(${index})`);
  }

  /** CPU pixel path (per-eye layout): acquire, glTexSubImage2D the RGBA8 rows verbatim, release. */
  upload(eye: number, pixels: Uint8Array, gles: GlesContext): void {
    if (this.layout !== "per-eye") throw new Error("EyeSwapchains.upload: per-eye layout only");
    const glTexture = this.acquire(eye);
    gles.gl.bindTexture(GL.TEXTURE_2D, glTexture);
    gles.gl.pixelStorei(GL.UNPACK_ALIGNMENT, 1);
    gles.gl.texSubImage2D(GL.TEXTURE_2D, 0, 0, 0, this.width, this.height, GL.RGBA, GL.UNSIGNED_BYTE, pixels);
    gles.gl.flush();
    const glErr = gles.gl.getError() as number;
    if (glErr !== GL.NO_ERROR) {
      throw new Error(`GL error after texSubImage2D: 0x${glErr.toString(16)}`);
    }
    this.release(eye);
  }

  destroy(): void {
    destroySwapchains(this.xr, this.handles);
    this.images.length = 0;
  }
}
