/**
 * W-Phase 1 gate check: OpenXR input plumbing against the live Monado.
 *
 * Attaches the action set with suggested bindings to a real session and,
 * while the frame loop runs, logs per hand: the runtime-selected interaction
 * profile, grip/aim pose activity + located positions, select/squeeze button
 * states, trigger value, and thumbstick/trackpad axes from the simulated
 * "Remote Left/Right Controller" devices.
 *
 * Usage: npm run probe:input [-- --frames 90]
 */
import { OpenXrGlesSession } from "../gles-session.js";
import { resolveProfile } from "@kirknock/node-openxr-core/config/profile.js";
import { xrEnv, xrEnvDebug } from "@kirknock/node-openxr-core/config/config.js";
import { FrameTiming } from "@kirknock/node-openxr-core/timing.js";
import { argInt } from "@kirknock/node-openxr-core/args.js";
import { OpenXrInput, type HandInputState } from "@kirknock/node-openxr-core/xr/input.js";

function describeHand(hand: HandInputState): string {
  const g = hand.grip;
  return (
    `connected=${hand.connected} ` +
    `grip(${g.valid ? "valid" : "invalid"} p=${g.position.x.toFixed(3)},${g.position.y.toFixed(3)},${g.position.z.toFixed(3)}) ` +
    `select=${hand.select.pressed ? "DOWN" : "up"} squeeze=${hand.squeeze.pressed ? "DOWN" : "up"} ` +
    `trigger=${hand.triggerValue.toFixed(2)} ` +
    `lower=${hand.buttonLower ? "DOWN" : "up"} upper=${hand.buttonUpper ? "DOWN" : "up"} ` +
    `stick=(${hand.thumbstick.x.toFixed(2)},${hand.thumbstick.y.toFixed(2)}${hand.thumbstick.active ? "" : " off"}) ` +
    `pad=(${hand.trackpad.x.toFixed(2)},${hand.trackpad.y.toFixed(2)}${hand.trackpad.active ? "" : " off"})`
  );
}

async function main(): Promise<void> {
  const frames = argInt("frames", 90);
  const env = xrEnv(process.env, xrEnvDebug(process.env));
  const session = new OpenXrGlesSession(resolveProfile(env), new FrameTiming(false), env);
  try {
    await session.init("node-openxr-input-probe");

    const input = new OpenXrInput(session.xrHandle);
    input.init();
    input.attach(session);

    console.log(
      `[input-probe] profiles chosen: left="${input.currentProfile(session.sessionHandle, 0)}" ` +
        `right="${input.currentProfile(session.sessionHandle, 1)}"`,
    );

    await session.begin();

    let frameIndex = 0;
    let lastHands: [HandInputState, HandInputState] | null = null;
    const stats = await session.runFrames(
      (_eye, w, h) => new Uint8Array(w * h * 4), // black frames
      frames,
      undefined,
      (displayTime) => {
        input.sync(session.sessionHandle);
        lastHands = input.readHands(session, displayTime);
        if (frameIndex % 15 === 0) {
          console.log(`[input-probe] frame ${frameIndex} state=${session.stateLabel}`);
          console.log(`[input-probe]   left : ${describeHand(lastHands[0])}`);
          console.log(`[input-probe]   right: ${describeHand(lastHands[1])}`);
        }
        frameIndex++;
      },
    );

    if (lastHands !== null) {
      console.log(
        `\n[input-probe] final left : ${describeHand(lastHands[0])}\n[input-probe] final right: ${describeHand(lastHands[1])}`,
      );
    }
    console.log(`[input-probe] DONE: ${stats.framesSubmitted} frames — INPUT PROBE OK`);
  } finally {
    await session.shutdown();
  }
  process.exit(0);
}

main().catch((err: unknown) => {
  console.error("[input-probe] FAILED:", err);
  process.exit(1);
});
