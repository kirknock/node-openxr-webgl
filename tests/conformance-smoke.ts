/**
 * W-Phase 3 gate check: the OpenXR->IWER driver end-to-end, verified purely
 * through the public WebXR Device API (no Babylon).
 *
 * Boots the native OpenXR session + input, installs IWER, drives it with
 * OpenXrIwerDriver inside the real frame loop, then — as a WebXR
 * application — asserts:
 *   - immersive-vr session + 'local' reference space via navigator.xr
 *   - frames delivered to session.requestAnimationFrame
 *   - getViewerPose: finite head pose, 2 stereo views, 16-float projections
 *   - input sources: 2 controllers (synthesized poses — this runtime's
 *     devices are select-only), handedness, profiles, xr-standard gamepad
 *     layout (4 buttons, 4 axes)
 *   - injected trigger press -> selectstart/selectend event pair and
 *     buttons[0].pressed visible in a frame
 *
 * Usage: npm run smoke:webxr [-- --frames 24]
 */
import { OpenXrGlesSession } from "../src/gles-session.js";
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { FrameTiming } from "@kirknock/node-openxr-core/timing.js";
import { OpenXrInput } from "@kirknock/node-openxr-core/xr/input.js";
import { installIwerRuntime } from "@kirknock/node-openxr-core/webxr/iwer-runtime.js";
import { createFakeGlContext } from "@kirknock/node-openxr-core/platform/env-shims.js";
import { OpenXrIwerDriver } from "@kirknock/node-openxr-core/webxr/openxr-driver.js";

function argInt(name: string, fallback: number): number {
  const argv = process.argv;
  const i = argv.indexOf(`--${name}`);
  if (i !== -1 && i + 1 < argv.length) return Number(argv[i + 1]);
  return fallback;
}

// Controllers on this Monado expose no pose outputs; synthesize for the
// full-pipeline check.
process.env.XR_SYNTH_INPUT ??= "1";

interface Check {
  name: string;
  pass: boolean;
  detail?: string;
}

async function main(): Promise<void> {
  const frames = argInt("frames", 24);
  const env = xrEnv(process.env, xrEnvDebug(process.env));

  // --- WebXR runtime first (same order as the app: shims before OpenXR) --
  const { device, pump } = installIwerRuntime(env.debug);

  // --- native side -----------------------------------------------------
  const session = new OpenXrGlesSession(resolveProfile(env), new FrameTiming(false), env);
  await session.init("node-openxr-webxr-smoke");
  const input = new OpenXrInput(session.xrHandle);
  input.init();
  input.attach(session);
  await session.begin();

  const driver = new OpenXrIwerDriver(device, session, input, pump, env);

  // --- application side (pure WebXR API) -------------------------------
  const xr = (navigator as { xr: XRSystem }).xr;
  const wxrSession = await xr.requestSession("immersive-vr", {
    optionalFeatures: ["local-floor"],
  });
  const refSpace = await wxrSession.requestReferenceSpace("local");
  const XRWebGLLayerCtor = (globalThis as unknown as {
    XRWebGLLayer: new (s: unknown, c: unknown) => unknown;
  }).XRWebGLLayer;
  void wxrSession.updateRenderState({
    baseLayer: new XRWebGLLayerCtor(wxrSession, createFakeGlContext()) as XRWebGLLayer,
  });

  const checks: Check[] = [];
  const selectStarts: Array<{ handedness: string }> = [];
  const selectEnds: Array<{ handedness: string }> = [];
  wxrSession.addEventListener("selectstart", (e) => {
    selectStarts.push({ handedness: (e).inputSource.handedness });
  });
  wxrSession.addEventListener("selectend", (e) => {
    selectEnds.push({ handedness: (e).inputSource.handedness });
  });

  let webxrFrames = 0;
  let sawPressedTrigger = false;
  let viewerPoseDetail = "";
  let inputDetail = "";

  const onFrame: XRFrameRequestCallback = (_time, frame) => {
    webxrFrames++;
    const pose = frame.getViewerPose(refSpace);
    if (pose != null) {
      const p = pose.transform.position;
      const finite = [p.x, p.y, p.z].every(Number.isFinite);
      const viewsOk = pose.views.length === 2;
      const projOk = pose.views.every(
        (v) => v.projectionMatrix != null && v.projectionMatrix.length === 16,
      );
      viewerPoseDetail = `head=(${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}) ` +
        `views=${pose.views.length} ipd=${device.ipd.toFixed(3)} fovy=${device.fovy.toFixed(3)}`;
      if (webxrFrames === 5) {
        checks.push({ name: "viewer pose finite", pass: finite });
        checks.push({ name: "stereo views (2)", pass: viewsOk });
        checks.push({ name: "per-view projectionMatrix (16)", pass: projOk });
      }
    }

    const sources = Array.from(wxrSession.inputSources);
    if (webxrFrames === 5) {
      const twoControllers = sources.length === 2;
      const handed = sources.some((s) => s.handedness === "left") &&
        sources.some((s) => s.handedness === "right");
      // Primary profile is oculus-touch (see iwer-runtime.ts: full offline
      // layout covering trigger/squeeze/thumbstick and the two face buttons
      // per hand; generic-trigger is the fallback id).
      const profile = sources.every((s) => s.profiles.includes("oculus-touch"));
      const layout = sources.every(
        (s) =>
          s.gamepad != null && s.gamepad.buttons.length === 6 && s.gamepad.axes.length === 4,
      );
      inputDetail = sources
        .map(
          (s) =>
            `${s.handedness}:profiles=[${s.profiles.join(",")}] ` +
            `buttons=${s.gamepad?.buttons.length} axes=${s.gamepad?.axes.length}`,
        )
        .join(" | ");
      checks.push({ name: "2 input sources", pass: twoControllers, detail: inputDetail });
      checks.push({ name: "handedness left+right", pass: handed });
      checks.push({ name: "generic profile advertised", pass: profile });
      checks.push({ name: "xr-standard gamepad layout", pass: layout });
    }

    // Inject a trigger press during frames 8..12 via the driver hook.
    if (webxrFrames >= 8 && webxrFrames < 12) {
      const left = sources.find((s) => s.handedness === "left");
      if (left?.gamepad != null && left.gamepad.buttons[0]?.pressed) {
        sawPressedTrigger = true;
      }
    }
    wxrSession.requestAnimationFrame(onFrame);
  };
  wxrSession.requestAnimationFrame(onFrame);

  // Inject trigger through the driver hook while frames run.
  driver.inputOverride = (hand) =>
    hand === 0 ? { trigger: 1 } : undefined;

  await session.runFrames(
    (_eye, w, h) => new Uint8Array(w * h * 4),
    frames,
    undefined,
    (displayTime, eyePoses) => driver.syncFrame(displayTime, eyePoses),
  );
  // Release the trigger and drive a few more frames for selectend.
  driver.inputOverride = undefined;
  await session.runFrames(
    (_eye, w, h) => new Uint8Array(w * h * 4),
    5,
    undefined,
    (displayTime, eyePoses) => driver.syncFrame(displayTime, eyePoses),
  );

  checks.push({ name: "frames delivered to WebXR rAF", pass: webxrFrames >= 10, detail: `${webxrFrames} frames` });
  checks.push({ name: "buttons[0].pressed observed", pass: sawPressedTrigger });
  checks.push({
    name: "selectstart event",
    pass: selectStarts.length >= 1,
    detail: selectStarts.map((s) => s.handedness).join(",") || "none",
  });
  checks.push({
    name: "selectend event",
    pass: selectEnds.length >= 1,
    detail: selectEnds.map((s) => s.handedness).join(",") || "none",
  });

  await wxrSession.end();
  await session.shutdown();

  console.log(`\n[webxr-smoke] ${viewerPoseDetail}`);
  console.log(`[webxr-smoke] input: ${inputDetail}`);
  let failed = 0;
  for (const check of checks) {
    if (!check.pass) failed++;
    console.log(`  ${check.pass ? "[x]" : "[ ]"} ${check.name}${check.detail ? ` (${check.detail})` : ""}`);
  }
  if (failed > 0) {
    console.error(`[webxr-smoke] FAILED (${failed} checks)`);
    process.exit(1);
  }
  console.log(`[webxr-smoke] all ${checks.length} checks passed — WEBXR CONFORMANCE SMOKE PASS`);
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error("[webxr-smoke] FAILED:", err);
  process.exit(1);
});
