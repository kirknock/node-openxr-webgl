/**
 * Standalone environment/capability probe — prints the hardware report
 * (EGL/GL platform+renderer, OpenXR runtime + view config)
 * without starting a session. Useful to attach to bug reports from any
 * machine:  npm run probe:env
 */
import { collectStaticData, printEnvReport } from "@kirknock/node-openxr-core/env-report.js";
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { FrameTiming } from "@kirknock/node-openxr-core/timing.js";

async function main(): Promise<void> {
  const env = xrEnv(process.env, xrEnvDebug(process.env));
  const profile = resolveProfile(env);
  const report = collectStaticData(profile);

  // OpenXR runtime identity + view configuration (instance level only).
  try {
    const { OpenXrGlesSession } = await import("../gles-session.js");
    const session = new OpenXrGlesSession(profile, new FrameTiming(false), env);
    await session.init("node-openxr-env-probe");
    const gles = session.glesContext;
    report.gl = {
      platform: gles.platform,
      vendor: gles.vendor,
      renderer: gles.glRenderer,
      version: gles.glVersion,
      software: gles.software,
    };
    report.openxr = {
      runtimeName: session.runtimeName,
      runtimeVersion: session.runtimeVersion,
      eyeRecommended: session.eyeViews
        .map((e) => `${e.recommendedWidth}x${e.recommendedHeight}`)
        .join("+"),
    };
    await session.shutdown();
  } catch (err) {
    report.openxr = { error: String(err) };
  }

  printEnvReport(report);
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error("[probe:env] FAILED:", err);
  process.exit(1);
});
