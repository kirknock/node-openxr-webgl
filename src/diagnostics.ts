/**
 * Platform diagnostics, log-only, app-agnostic, all off by default. Those
 * that read pixels read back the whole rendered side-by-side swapchain image
 * (left eye | right eye), which makes the CPU wait for the GPU:
 *
 *   - XR_PIXEL_DEBUG (every 30 frames): left/right eye centre, left-eye top
 *   - XR_INPUT_DEBUG (every 30 frames): raw OpenXR eye pose vs the
 *     position of Babylon's active (XR) camera
 *   - XR_SCENE_DEBUG (every frame — reads back each frame, costs fps):
 *     floor-flash probe — near-white share of the left eye's lower third;
 *     logged every 30 frames and on spikes, with the meshes drawn then
 */
import { debugLogger, type Logger } from "@kirknock/node-openxr-core/log.js";
import type { EyeViewPose } from "@kirknock/node-openxr-core/xr/session.js";
import type { WebGL2Shim, WebGL2ShimExtras } from "./webgl2-shim.js";
import type { XrEnvDebug } from "@kirknock/node-openxr-core/config/xr-env-debug.js";

type BabylonScene = {
  activeCamera: { globalPosition: { x: number; y: number; z: number } } | null;
  getActiveMeshes(): { data: Array<{ name: string; material: { name: string } | null }>; length: number };
};

export class PlatformDiagnostics {
  /** Last pixel sample, for the DONE line (empty without XR_PIXEL_DEBUG). */
  lastSample = "";
  private whiteBaseline = -1;
  private engineStore: { LastCreatedScene: BabylonScene | null } | null = null;

  private readonly pixelDebugLog: Logger;
  private readonly poseDebugLog: Logger;
  private readonly sceneDebugLog: Logger;

  constructor(
    private readonly gl: WebGL2Shim & WebGL2ShimExtras,
    debug: XrEnvDebug,
  ) {
    this.pixelDebugLog = debugLogger(debug, "pixel", "main");
    this.poseDebugLog = debugLogger(debug, "input", "pose:debug");
    this.sceneDebugLog = debugLogger(debug, "scene", "scene:debug");
  }

  async init(): Promise<void> {
    if (this.poseDebugLog.enabled || this.sceneDebugLog.enabled) {
      const { EngineStore } = await import("@babylonjs/core/Engines/engineStore.js");
      this.engineStore = EngineStore;
    }
  }

  /** Called with the rendered image still acquired. */
  frameRendered(frame: number, glName: number, width: number, height: number, views: EyeViewPose[]): void {
    if (this.poseDebugLog.enabled && frame % 30 === 0) this.logPose(frame, views);
    const sample = this.pixelDebugLog.enabled && frame % 30 === 0;
    if (!sample && !this.sceneDebugLog.enabled) return;
    const px = this.gl.readForeignTexturePixels(glName, width, height);
    if (sample) {
      const at = (x: number, y: number): string => {
        const i = (Math.floor(y) * width + Math.floor(x)) * 4;
        return `${px[i]},${px[i + 1]},${px[i + 2]},${px[i + 3]}`;
      };
      this.lastSample = `frame ${frame}: left-eye center=(${at(width / 4, height / 2)}) right-eye center=(${at((3 * width) / 4, height / 2)}) top=(${at(width / 4, height - 5)})`;
      this.pixelDebugLog.info(this.lastSample);
    }
    if (this.sceneDebugLog.enabled) this.sceneProbe(frame, px, width, height);
  }

  private logPose(frame: number, views: EyeViewPose[]): void {
    const v = views[0];
    if (v === undefined) return;
    const f = (n: number): string => n.toFixed(3);
    const cam = this.engineStore?.LastCreatedScene?.activeCamera?.globalPosition;
    this.poseDebugLog.info(
      `frame ${frame} eye0 pos=(${f(v.position.x)},${f(v.position.y)},${f(v.position.z)}) ` +
        `quat=(${f(v.orientation.x)},${f(v.orientation.y)},${f(v.orientation.z)},${f(v.orientation.w)}) ` +
        `fov=(l${f(v.fov.angleLeft)} r${f(v.fov.angleRight)} u${f(v.fov.angleUp)} d${f(v.fov.angleDown)})` +
        (cam !== undefined ? ` -> babylon camera=(${f(cam.x)},${f(cam.y)},${f(cam.z)})` : ""),
    );
  }

  private sceneProbe(frame: number, px: Uint8Array, width: number, height: number): void {
    let white = 0;
    let n = 0;
    for (let y = 0; y < Math.floor(height / 3); y += 4) {
      for (let x = 0; x < width / 2; x += 4) {
        const i = (y * width + x) * 4;
        n++;
        if (px[i] > 200 && px[i + 1] > 200 && px[i + 2] > 200) white++;
      }
    }
    const pct = (100 * white) / n;
    const base = this.whiteBaseline;
    const spike = base >= 0 && pct > Math.max(5, base * 4);
    this.whiteBaseline = base < 0 ? pct : base * 0.95 + Math.min(pct, base * 2 + 1) * 0.05;
    if (!spike && frame % 30 !== 0) return;
    this.sceneDebugLog.info(`frame ${frame}: floorWhite=${pct.toFixed(1)}% baseline=${this.whiteBaseline.toFixed(1)}%${spike ? " SPIKE" : ""}`);
    if (spike) {
      const active = this.engineStore?.LastCreatedScene?.getActiveMeshes();
      const drawn = active === undefined ? [] : active.data.slice(0, active.length).map((m) => `${m.name}(${m.material?.name ?? "-"})`);
      this.sceneDebugLog.info(`frame ${frame}: drawn=[${drawn.join(" ")}]`);
    }
  }
}
