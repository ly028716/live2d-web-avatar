import test from "node:test";
import assert from "node:assert/strict";
import {
  stepSpring,
  computeBlinkEyeKey,
  resolveExpressionState,
  computeLayerTransforms,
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
  assert.ok(rightLook.head.rotate > 0);
});
