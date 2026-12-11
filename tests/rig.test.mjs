import test from "node:test";
import assert from "node:assert/strict";
import {
  EXPRESSIONS,
  stepSpring,
  computeBlinkEyeKey,
  resolveExpressionState,
  computeLayerTransforms,
  computeLipLevelFromSpectrum,
  pickPreferredVoice,
  resolveRigGeometry,
  hitTestAvatar,
  computeMemeLayout,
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

test("EXPRESSIONS includes extended expressions and resolveExpressionState passes overlayEffect", () => {
  assert.equal(Object.keys(EXPRESSIONS).length, 8);
  assert.equal(EXPRESSIONS.sparkle.overlayEffect, "sparkle");
  assert.equal(EXPRESSIONS.annoyed.overlayEffect, "anger");
  assert.equal(EXPRESSIONS.sweat.overlayEffect, "sweat");

  const sparkleState = resolveExpressionState({ expression: "sparkle" });
  assert.equal(sparkleState.overlayEffect, "sparkle");
  assert.equal(sparkleState.mouthKey, "mouth_happy");
  assert.equal(sparkleState.eyeKey, "eye_open");

  const annoyedState = resolveExpressionState({ expression: "annoyed" });
  assert.equal(annoyedState.overlayEffect, "anger");
  assert.equal(annoyedState.eyeKey, "eye_half");

  const sweatState = resolveExpressionState({ expression: "sweat" });
  assert.equal(sweatState.overlayEffect, "sweat");
  assert.equal(sweatState.mouthKey, "mouth_surprised");

  const defaultState = resolveExpressionState({ expression: "default" });
  assert.equal(defaultState.overlayEffect, null);
  const happyState = resolveExpressionState({ expression: "happy" });
  assert.equal(happyState.overlayEffect, null);
});

test("resolveRigGeometry provides default coordinates and supports partial overrides", () => {
  assert.deepEqual(resolveRigGeometry({}), {
    headHitbox: { x0: 155, y0: 20, x1: 330, y1: 215 },
    blush: { offsetY: 20, spreadX: 37 },
    shadow: { cx: 243, cy: 725, rx: 115, ry: 14 },
  });

  const partial = resolveRigGeometry({
    hitboxes: { head: { x0: 100, y1: 240 } },
    blush: { offsetY: 28 },
  });
  assert.deepEqual(partial, {
    headHitbox: { x0: 100, y0: 20, x1: 330, y1: 240 },
    blush: { offsetY: 28, spreadX: 37 },
    shadow: { cx: 243, cy: 725, rx: 115, ry: 14 },
  });

  const custom = resolveRigGeometry({
    hitboxes: { head: { x0: 120, y0: 10, x1: 360, y1: 230 } },
    blush: { offsetY: 16, spreadX: 42 },
    shadow: { cx: 250, cy: 700, rx: 120, ry: 16 },
  });
  assert.deepEqual(custom, {
    headHitbox: { x0: 120, y0: 10, x1: 360, y1: 230 },
    blush: { offsetY: 16, spreadX: 42 },
    shadow: { cx: 250, cy: 700, rx: 120, ry: 16 },
  });
});

test("hitTestAvatar classifies none, head, and body regions", () => {
  const legacyRig = { canvas: { width: 482, height: 736 } };

  assert.equal(hitTestAvatar(legacyRig, -1, 100), "none");
  assert.equal(hitTestAvatar(legacyRig, 483, 100), "none");
  assert.equal(hitTestAvatar(legacyRig, 200, -5), "none");
  assert.equal(hitTestAvatar(legacyRig, 200, 737), "none");

  assert.equal(hitTestAvatar(legacyRig, 240, 120), "head");
  assert.equal(hitTestAvatar(legacyRig, 155, 20), "head");
  assert.equal(hitTestAvatar(legacyRig, 330, 215), "head");

  assert.equal(hitTestAvatar(legacyRig, 240, 400), "body");
  assert.equal(hitTestAvatar(legacyRig, 50, 120), "body");
  assert.equal(hitTestAvatar({}, 240, 120), "head");
  assert.equal(hitTestAvatar({}, 483, 120), "none");

  const customRig = {
    canvas: { width: 600, height: 800 },
    hitboxes: { head: { x0: 200, y0: 50, x1: 400, y1: 250 } },
  };
  assert.equal(hitTestAvatar(customRig, 550, 750), "body");
  assert.equal(hitTestAvatar(customRig, 300, 150), "head");
  assert.equal(hitTestAvatar(customRig, 160, 30), "body");
});

test("computeMemeLayout wraps bilingual text to <=2 lines and scales fontSize in [22, 42]", () => {
  const emptyLayout = computeMemeLayout({ topText: "", bottomText: "", size: 512 });
  assert.deepEqual(emptyLayout.topLines, []);
  assert.deepEqual(emptyLayout.bottomLines, []);
  assert.ok(emptyLayout.fontSize >= 22 && emptyLayout.fontSize <= 42);
  assert.ok(emptyLayout.padding > 0);
  assert.ok(emptyLayout.maxWidth + emptyLayout.padding * 2 <= 512);

  const shortLayout = computeMemeLayout({ topText: "早安", bottomText: "OK", size: 512 });
  assert.equal(shortLayout.fontSize, 42);
  assert.deepEqual(shortLayout.topLines, ["早安"]);
  assert.deepEqual(shortLayout.bottomLines, ["OK"]);

  const longZh = "今天工作怎么这么多啊我真的已经快要变成小蛋糕了救命啊";
  const longEn = "When the deployment works on the very first try without any warnings";
  const longLayout = computeMemeLayout({
    topText: longZh,
    bottomText: longEn,
    size: 512,
  });

  assert.ok(longLayout.fontSize >= 22 && longLayout.fontSize <= 42);
  assert.ok(longLayout.fontSize < shortLayout.fontSize);
  assert.ok(longLayout.topLines.length >= 1 && longLayout.topLines.length <= 2);
  assert.ok(longLayout.bottomLines.length >= 1 && longLayout.bottomLines.length <= 2);
  assert.ok(longLayout.maxWidth + longLayout.padding * 2 <= 512);

  const estimateWidth = (text, fontSize) => {
    let width = 0;
    for (const ch of text) {
      width += ch.charCodeAt(0) > 255 ? fontSize : fontSize * 0.6;
    }
    return width;
  };
  for (const line of [...longLayout.topLines, ...longLayout.bottomLines]) {
    assert.ok(
      estimateWidth(line, longLayout.fontSize) <= longLayout.maxWidth,
      `Line "${line}" overflows maxWidth ${longLayout.maxWidth} at fontSize ${longLayout.fontSize}`
    );
  }
});
