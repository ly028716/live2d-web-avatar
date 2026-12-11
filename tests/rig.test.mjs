import test from "node:test";
import assert from "node:assert/strict";
import {
  stepSpring,
  computeBlinkEyeKey,
  resolveExpressionState,
  computeLayerTransforms,
  computeLipLevelFromSpectrum,
  pickPreferredVoice,
} from "../src/rig.js";

test("stepSpring converges toward target", () => {
  let state = { value: 0, velocity: 0 };
  for (let i = 0; i < 120; i++) {
    state = stepSpring(state, 1.0, 1 / 60);
  }
  assert.ok(Math.abs(state.value - 1.0) < 0.02, `Expected ~1.0, got ${state.value}`);
});

test("computeBlinkEyeKey cycles through half and closed", () => {
  assert.equal(computeBlinkEyeKey("eye_open", -1, true), "eye_open");
  assert.equal(computeBlinkEyeKey("eye_open", 0.1, true), "eye_half");
  assert.equal(computeBlinkEyeKey("eye_open", 0.4, true), "eye_closed");
  assert.equal(computeBlinkEyeKey("eye_open", 0.8, true), "eye_half");
  assert.equal(computeBlinkEyeKey("eye_wink", 0.4, true), "eye_wink");
  assert.equal(computeBlinkEyeKey("eye_open", 0.4, false), "eye_open");
});

test("resolveExpressionState maps lipLevel to mouth shapes", () => {
  const quiet = resolveExpressionState({ expression: "default", lipLevel: 0 });
  assert.equal(quiet.mouthKey, "mouth_smile");

  const mid = resolveExpressionState({ expression: "default", lipLevel: 0.35 });
  assert.equal(mid.mouthKey, "mouth_surprised");

  const loud = resolveExpressionState({ expression: "default", lipLevel: 0.8 });
  assert.equal(loud.mouthKey, "mouth_happy");
});

test("computeLayerTransforms produces 2.5D parallax offsets", () => {
  const rightLook = computeLayerTransforms({ time: 0, lookX: 1, lookY: -1 });
  assert.ok(rightLook.head.offsetX > rightLook.body.offsetX);
  assert.ok(rightLook.eyes.offsetX > rightLook.mouth.offsetX);
  assert.ok(rightLook.frontHair.offsetX > rightLook.eyes.offsetX);
  assert.ok(rightLook.frontHair.offsetY < 0);
  assert.ok(rightLook.head.rotate > 0);
});

test("computeLipLevelFromSpectrum normalizes and clamps frequency bins", () => {
  assert.equal(computeLipLevelFromSpectrum(new Uint8Array(32).fill(0)), 0);
  assert.equal(computeLipLevelFromSpectrum(new Uint8Array(32).fill(73)), 0.5);
  assert.equal(computeLipLevelFromSpectrum(new Uint8Array(32).fill(255)), 1);
  assert.equal(computeLipLevelFromSpectrum([]), 0);
});

test("pickPreferredVoice prefers natural cute Chinese female voices", () => {
  const voices = [
    { name: "Microsoft Kangkang - Chinese (Simplified, PRC)", lang: "zh-CN" },
    { name: "Microsoft Huihui - Chinese (Simplified, PRC)", lang: "zh-CN" },
    { name: "Microsoft Xiaoxiao Online (Natural) - Chinese (Mainland)", lang: "zh-CN" },
    { name: "Microsoft Xiaoyi Online (Natural) - Chinese (Mainland)", lang: "zh-CN" },
    { name: "Google US English", lang: "en-US" },
  ];
  const picked = pickPreferredVoice(voices);
  assert.equal(picked?.name, "Microsoft Xiaoyi Online (Natural) - Chinese (Mainland)");
  assert.equal(pickPreferredVoice([{ name: "English", lang: "en-US" }]), null);
});
