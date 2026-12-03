/**
 * Phase 3 gate check: end-to-end OpenXR frame submission with a CPU test
 * pattern (no Babylon.js yet). Verifies against the headless Monado:
 *   EGL/GLES session -> per-eye swapchains -> animated test pattern upload
 *   -> projection-layer xrEndFrame, for N frames.
 *
 * Usage: npm run pattern [-- --frames 120]
 */
import { OpenXrGlesSession } from "../gles-session.js";
import type { FrameSource } from "@kirknock/node-openxr-core/xr/session.js";
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { FrameTiming } from "@kirknock/node-openxr-core/timing.js";
import { argInt } from "@kirknock/node-openxr-core/args.js";

/**
 * Animated stereo test pattern, RGBA8:
 * - dark background with an eye-tinted gradient (left warmer, right cooler)
 *   so the two eyes are distinguishable in logs/dumps,
 * - a green disc in the center (stand-in for the future sphere),
 * - a moving vertical sweep bar proving animation.
 */
function makeTestPattern(): FrameSource {
  const buffers = new Map<string, Uint8Array>();
  return (eye, width, height, frame, _views) => {
    const key = `${eye}:${width}x${height}`;
    let buf = buffers.get(key);
    if (buf === undefined) {
      buf = new Uint8Array(width * height * 4);
      buffers.set(key, buf);
    }

    const sweepX = Math.floor(((frame % 120) / 120) * width);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const bg = (x * 255) / width;
        buf[i] = Math.floor(eye === 0 ? bg : bg * 0.35); // R
        buf[i + 1] = Math.floor(28 + bg * 0.1); // G
        buf[i + 2] = Math.floor(eye === 0 ? bg * 0.35 : bg); // B
        buf[i + 3] = 255; // A
      }
    }

    // Moving sweep bar.
    for (let y = 0; y < height; y++) {
      for (let dx = 0; dx < 8; dx++) {
        const x = (sweepX + dx) % width;
        const i = (y * width + x) * 4;
        buf[i] = 255;
        buf[i + 1] = 255;
        buf[i + 2] = 255;
      }
    }

    // Green disc: radius = 12% of height, centered.
    const cx = width / 2;
    const cy = height / 2;
    const r = height * 0.12;
    const r2 = r * r;
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      if (y < 0 || y >= height) continue;
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        if (x < 0 || x >= width) continue;
        const dx = x - cx;
        const dy = y - cy;
        if (dx * dx + dy * dy <= r2) {
          const i = (y * width + x) * 4;
          buf[i] = 20;
          buf[i + 1] = 217;
          buf[i + 2] = 61;
          buf[i + 3] = 255;
        }
      }
    }
    return buf;
  };
}

async function main(): Promise<void> {
  const frames = argInt("frames", 120);
  const env = xrEnv(process.env, xrEnvDebug(process.env));
  const session = new OpenXrGlesSession(resolveProfile(env), new FrameTiming(false), env);
  const t0 = Date.now();
  try {
    await session.init("node-openxr-pattern");
    await session.begin();
    const stats = await session.runFrames(makeTestPattern(), frames, (s) => {
      console.log(
        `[pattern] frame ${s.framesSubmitted + s.framesSkipped}: submitted=${s.framesSubmitted} skipped=${s.framesSkipped} state=${s.state}`,
      );
    });
    const seconds = (Date.now() - t0) / 1000;
    console.log(
      `\n[pattern] DONE: ${stats.framesSubmitted} frames submitted, ${stats.framesSkipped} skipped, ` +
        `${seconds.toFixed(2)}s (${(stats.framesSubmitted / seconds).toFixed(1)} fps avg) — PATTERN OK`,
    );
  } finally {
    await session.shutdown();
  }
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error("[pattern] FAILED:", err);
  process.exit(1);
});
