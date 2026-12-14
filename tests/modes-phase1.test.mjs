import test from "node:test";
import assert from "node:assert/strict";
import {
  computeCanvasFitTransform,
  clientToRigCoords,
  resolveOverlayStickerSpec,
  renderAvatarFrame,
} from "../src/core/avatar-renderer.js";
import {
  computeAudioPlayConfig,
  createVoicePlayer,
} from "../src/core/voice-player.js";
import {
  exportCanvasPng,
  recordCanvasLoop,
} from "../src/core/exporter.js";
import {
  resolveVtuberShortcutKey,
  stepPatCombo,
  createVtuberMode,
} from "../src/modes/vtuber.js";
import {
  resolveMemeBackgroundSpec,
  createMemeMode,
} from "../src/modes/meme.js";
import {
  sanitizeCustomSpeechText,
  createVoiceStudioMode,
} from "../src/modes/voice-studio.js";
import {
  MODE_CATALOG,
  resolveTargetMode,
  switchMode,
  applyPackTheme,
} from "../src/main.js";
import { EXPRESSIONS, computeLayerTransforms, resolveExpressionState } from "../src/rig.js";

test("computeCanvasFitTransform centers rig inside canvas with paddingRatio and guards <= 0 sizes", () => {
  const fit = computeCanvasFitTransform(964, 1472, 482, 736, 0.92);
  assert.ok(Math.abs(fit.scale - 2 * 0.92) < 1e-9);
  assert.ok(Math.abs(fit.originX - (964 - 482 * fit.scale) / 2) < 1e-9);
  assert.ok(Math.abs(fit.originY - (1472 - 736 * fit.scale) / 2) < 1e-9);

  // Wide canvas centers horizontally
  const wide = computeCanvasFitTransform(1200, 800, 482, 736, 0.92);
  const expectedScale = (800 / 736) * 0.92;
  assert.ok(Math.abs(wide.scale - expectedScale) < 1e-9);
  assert.ok(Math.abs(wide.originX - (1200 - 482 * expectedScale) / 2) < 1e-9);
  assert.ok(Math.abs(wide.originY - (800 - 736 * expectedScale) / 2) < 1e-9);

  // Zero or negative dimensions never produce NaN, Infinity, or negative scale
  for (const args of [
    [0, 600, 482, 736],
    [600, 0, 482, 736],
    [600, 800, 0, 736],
    [600, 800, 482, -10],
    [-100, -200, 0, 0],
    [NaN, 800, 482, 736],
  ]) {
    const safe = computeCanvasFitTransform(...args);
    assert.ok(Number.isFinite(safe.scale) && safe.scale >= 0);
    assert.ok(Number.isFinite(safe.originX));
    assert.ok(Number.isFinite(safe.originY));
  }
});

test("clientToRigCoords converts client coordinates and round-trips bidirectionally", () => {
  const rect = { left: 100, top: 50, width: 600, height: 800 };
  const rigSize = { width: 482, height: 736 };
  const paddingRatio = 0.92;
  const { scale, originX, originY } = computeCanvasFitTransform(
    rect.width,
    rect.height,
    rigSize.width,
    rigSize.height,
    paddingRatio
  );

  // Forward rig point -> client point -> inverse back to rig point
  const testRigPoints = [
    { rx: 0, ry: 0 },
    { rx: 243, ry: 134 },
    { rx: 482, ry: 736 },
    { rx: 120.5, ry: 412.25 },
  ];

  for (const pt of testRigPoints) {
    const clientX = rect.left + originX + pt.rx * scale;
    const clientY = rect.top + originY + pt.ry * scale;
    const coords = clientToRigCoords(clientX, clientY, rect, rigSize, paddingRatio);
    assert.ok(Math.abs(coords.rx - pt.rx) < 1e-6);
    assert.ok(Math.abs(coords.ry - pt.ry) < 1e-6);
    assert.ok(coords.nx >= -1 && coords.nx <= 1);
    assert.ok(coords.ny >= -1 && coords.ny <= 1);
  }

  // Normalized look-at clamping at extremes
  const farTopLeft = clientToRigCoords(-500, -500, rect, rigSize, paddingRatio);
  assert.equal(farTopLeft.nx, -1);
  assert.equal(farTopLeft.ny, -1);

  const farBottomRight = clientToRigCoords(2000, 2000, rect, rigSize, paddingRatio);
  assert.equal(farBottomRight.nx, 1);
  assert.equal(farBottomRight.ny, 1);

  // Center horizontally (0.5) and neutral vertical (0.35) yield nx=0, ny=0
  const neutral = clientToRigCoords(
    rect.left + rect.width * 0.5,
    rect.top + rect.height * 0.35,
    rect,
    rigSize,
    paddingRatio
  );
  assert.ok(Math.abs(neutral.nx) < 1e-9);
  assert.ok(Math.abs(neutral.ny) < 1e-9);
});

test("resolveOverlayStickerSpec resolves sparkle, anger, sweat specs and returns null for unknown/empty", () => {
  const fullRig = {
    canvas: { width: 482, height: 736 },
    pivots: {
      eyes: { cx: 250, cy: 140 },
      head: { x: 250, y: 200 },
    },
  };

  const sparkle = resolveOverlayStickerSpec("sparkle", fullRig);
  assert.equal(sparkle?.type, "sparkle");
  assert.ok(Array.isArray(sparkle.points) && sparkle.points.length >= 3);
  for (const p of sparkle.points) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && p.size > 0);
  }

  const anger = resolveOverlayStickerSpec("anger", fullRig);
  assert.equal(anger?.type, "anger");
  assert.ok(anger.x > fullRig.pivots.eyes.cx);
  assert.ok(anger.y < fullRig.pivots.eyes.cy);
  assert.ok(anger.size > 0);

  const sweat = resolveOverlayStickerSpec("sweat", fullRig);
  assert.equal(sweat?.type, "sweat");
  assert.ok(Number.isFinite(sweat.x) && Number.isFinite(sweat.y) && sweat.size > 0);

  // Fallback when pivots are omitted (uses default center { cx: 243, cy: 134 })
  const fallbackSparkle = resolveOverlayStickerSpec("sparkle", { canvas: { width: 482, height: 736 } });
  assert.equal(fallbackSparkle?.type, "sparkle");
  assert.ok(fallbackSparkle.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));

  const fallbackAnger = resolveOverlayStickerSpec("anger", {});
  assert.equal(fallbackAnger?.type, "anger");
  assert.ok(fallbackAnger.x > 243 && fallbackAnger.y < 134);

  // Unknown or empty values return null
  assert.equal(resolveOverlayStickerSpec(null, fullRig), null);
  assert.equal(resolveOverlayStickerSpec(undefined, fullRig), null);
  assert.equal(resolveOverlayStickerSpec("", fullRig), null);
  assert.equal(resolveOverlayStickerSpec("unknown-effect", fullRig), null);
});

test("renderAvatarFrame safely skips omitted optional parts and missing pivots without throwing", () => {
  const drawImageCalls = [];
  const fillTextCalls = [];
  const ellipseCalls = [];

  const mockGrad = { addColorStop() {} };
  const mockCtx = {
    canvas: { width: 482, height: 736 },
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    ellipse(...args) {
      ellipseCalls.push(args);
    },
    arc() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    createRadialGradient() {
      return mockGrad;
    },
    drawImage(img, ...rest) {
      drawImageCalls.push({ name: img.name, rest });
    },
    fillText(text, x, y) {
      fillTextCalls.push({ text, x, y });
    },
  };

  // Minimal pack: no twintails, no front_hair, no hitboxes/blush/shadow, minimal pivots
  const minimalImages = {
    body_base: { name: "body_base", width: 482, height: 736 },
    eye_open: { name: "eye_open", width: 120, height: 54 },
    mouth_smile: { name: "mouth_smile", width: 40, height: 15 },
  };
  const minimalRig = {
    canvas: { width: 482, height: 736 },
    pivots: {
      body: { x: 245, y: 540 },
      head: { x: 243, y: 195 },
      eyes: { cx: 243, cy: 134 },
      mouth: { cx: 245, cy: 173 },
    },
  };

  const xform = computeLayerTransforms({ time: 0.5, lookX: 0.2, lookY: -0.1 });
  const expr = resolveExpressionState({ expression: "sparkle" });

  assert.doesNotThrow(() => {
    renderAvatarFrame(mockCtx, {
      images: minimalImages,
      rig: minimalRig,
      state: { particles: [{ x: 240, y: 100, vx: 0, vy: -20, life: 0.8, text: "♥" }] },
      xform,
      expr,
      dt: 0.016,
      showShadow: true,
      showRigOverlay: true,
    });
  });

  // Ground shadow fell back to resolveRigGeometry default { cx: 243, cy: 725, rx: 115, ry: 14 }
  assert.ok(
    ellipseCalls.some((args) => args[0] === 243 && args[1] === 725 && args[2] === 115 && args[3] === 14)
  );

  // Only body_base, eye_open, mouth_smile drawn; optional layers skipped
  assert.deepEqual(
    drawImageCalls.map((c) => c.name),
    ["body_base", "eye_open", "mouth_smile"]
  );

  // Rig overlay drew BODY, HEAD, EYES, MOUTH and skipped F_HAIR, L_TAIL, R_TAIL
  const labels = fillTextCalls.map((c) => c.text);
  assert.ok(labels.includes("BODY"));
  assert.ok(labels.includes("HEAD"));
  assert.ok(labels.includes("EYES"));
  assert.ok(labels.includes("MOUTH"));
  assert.ok(!labels.includes("F_HAIR"));
  assert.ok(!labels.includes("L_TAIL"));
  assert.ok(!labels.includes("R_TAIL"));
  assert.ok(labels.includes("♥"));
});

test("renderAvatarFrame draws optional twintails (10 strips each), front_hair, and anger/sweat overlays when present", () => {
  const drawCounts = {};
  const mockGrad = { addColorStop() {} };
  const mockCtx = {
    canvas: { width: 482, height: 736 },
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    ellipse() {},
    arc() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    createRadialGradient() {
      return mockGrad;
    },
    drawImage(img) {
      drawCounts[img.name] = (drawCounts[img.name] || 0) + 1;
    },
    fillText() {},
  };

  const fullImages = {
    body_base: { name: "body_base", width: 482, height: 736 },
    twintail_left: { name: "twintail_left", width: 143, height: 338 },
    twintail_right: { name: "twintail_right", width: 147, height: 338 },
    front_hair: { name: "front_hair", width: 147, height: 174 },
    eye_open: { name: "eye_open", width: 122, height: 54 },
    eye_half: { name: "eye_half", width: 123, height: 51 },
    mouth_neutral: { name: "mouth_neutral", width: 39, height: 11 },
    mouth_surprised: { name: "mouth_surprised", width: 22, height: 28 },
  };
  const fullRig = {
    canvas: { width: 482, height: 736 },
    pivots: {
      body: { x: 245, y: 540 },
      head: { x: 243, y: 195 },
      twintail_left: { x: 168, y: 72, x0: 37, y0: 30 },
      twintail_right: { x: 318, y: 72, x0: 307, y0: 30 },
      eyes: { cx: 243, cy: 134 },
      mouth: { cx: 245, cy: 173 },
      front_hair: { cx: 243, cy: 108 },
    },
  };

  renderAvatarFrame(mockCtx, {
    images: fullImages,
    rig: fullRig,
    xform: computeLayerTransforms({ time: 0.2 }),
    expr: resolveExpressionState({ expression: "annoyed" }),
    showShadow: false,
  });

  assert.equal(drawCounts.twintail_left, 10);
  assert.equal(drawCounts.twintail_right, 10);
  assert.equal(drawCounts.body_base, 1);
  assert.equal(drawCounts.front_hair, 1);
  assert.equal(drawCounts.eye_half, 1);
  assert.equal(drawCounts.mouth_neutral, 1);

  assert.doesNotThrow(() => {
    renderAvatarFrame(mockCtx, {
      images: fullImages,
      rig: fullRig,
      xform: computeLayerTransforms({ time: 0.4 }),
      expr: resolveExpressionState({ expression: "sweat" }),
    });
  });
});

test("renderAvatarFrame draws pupils under eye sprite (clipped, hidden when closed) and brows with browOffsetY", () => {
  function runFrame(expression, eyeKeyOverride) {
    const calls = [];
    const mockGrad = { addColorStop() {} };
    const mockCtx = {
      canvas: { width: 482, height: 736 },
      save() {},
      restore() {},
      translate(x, y) {
        calls.push({ op: "translate", x, y });
      },
      rotate(a) {
        calls.push({ op: "rotate", a });
      },
      scale() {},
      beginPath() {},
      rect(...args) {
        calls.push({ op: "rect", args });
      },
      clip() {
        calls.push({ op: "clip" });
      },
      ellipse() {},
      arc() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      closePath() {},
      fill() {},
      stroke() {},
      createRadialGradient() {
        return mockGrad;
      },
      drawImage(img, x, y) {
        calls.push({ op: "draw", name: img.name, x, y });
      },
      fillText() {},
    };
    const images = {
      body_base: { name: "body_base", width: 482, height: 736 },
      eye_open: { name: "eye_open", width: 120, height: 54 },
      eye_closed: { name: "eye_closed", width: 120, height: 46 },
      mouth_smile: { name: "mouth_smile", width: 40, height: 15 },
      pupil_left: { name: "pupil_left", width: 20, height: 20 },
      pupil_right: { name: "pupil_right", width: 20, height: 20 },
      brow_left: { name: "brow_left", width: 30, height: 8 },
      brow_right: { name: "brow_right", width: 30, height: 8 },
    };
    const rig = {
      canvas: { width: 482, height: 736 },
      pivots: {
        body: { x: 245, y: 540 },
        head: { x: 243, y: 195 },
        eyes: { cx: 243, cy: 134 },
        mouth: { cx: 245, cy: 173 },
        pupil_left: { cx: 215, cy: 134 },
        pupil_right: { cx: 271, cy: 134 },
        brow_left: { cx: 215, cy: 110 },
        brow_right: { cx: 271, cy: 110 },
      },
    };
    const expr = resolveExpressionState({ expression });
    if (eyeKeyOverride) expr.eyeKey = eyeKeyOverride;
    renderAvatarFrame(mockCtx, {
      images,
      rig,
      xform: computeLayerTransforms({ time: 0 }),
      expr,
      showShadow: false,
    });
    return calls;
  }

  const open = runFrame("surprised");
  const names = open.filter((c) => c.op === "draw").map((c) => c.name);
  // Pupils are drawn before the eye sprite; brows after it and before the mouth.
  assert.deepEqual(names, [
    "body_base",
    "pupil_left",
    "pupil_right",
    "eye_open",
    "brow_left",
    "brow_right",
    "mouth_smile", // surprised mouth image absent in this fixture -> falls back to mouth_smile
  ]);
  assert.ok(open.some((c) => c.op === "clip"));

  // surprised: browOffsetY = -3.5 shifts brows (not the eye sprite); drawn via translate+rotate
  const browIdx = open.findIndex((c) => c.name === "brow_left");
  const browT = open[browIdx - 2];
  const browR = open[browIdx - 1];
  assert.equal(browT.op, "translate");
  assert.equal(browR.op, "rotate");
  assert.ok(Math.abs(browT.y - (110 - 3.5)) < 3);
  const eyeY = open.find((c) => c.name === "eye_open").y;
  assert.ok(Math.abs(eyeY - (134 - 27)) < 3);

  // Tilt is mirrored between brows: left = +tilt, right = -tilt (surprised tilt = -0.06)
  const rightIdx = open.findIndex((c) => c.name === "brow_right");
  assert.ok(Math.abs(browR.a - -0.06) < 1e-9);
  assert.ok(Math.abs(open[rightIdx - 1].a - 0.06) < 1e-9);

  // Angry preset tilts inner ends down; worried tilts them up
  assert.ok(resolveExpressionState({ expression: "annoyed" }).browTilt > 0);
  assert.ok(resolveExpressionState({ expression: "sweat" }).browTilt < 0);
  assert.equal(resolveExpressionState({ expression: "default" }).browTilt, 0);

  // Closed eye hides pupils entirely and skips the clip
  const closed = runFrame("default", "eye_closed");
  const closedNames = closed.filter((c) => c.op === "draw").map((c) => c.name);
  assert.ok(!closedNames.includes("pupil_left"));
  assert.ok(closedNames.includes("eye_closed"));
  assert.ok(!closed.some((c) => c.op === "clip"));
});

test("computeAudioPlayConfig clamps speedRate in [0.75, 1.35] and falls back on non-finite input", () => {
  const def = computeAudioPlayConfig();
  assert.equal(def.playbackRate, 1.0);
  assert.equal(def.ttsRate, 1.0);
  assert.ok(Math.abs(def.ttsPitch - 1.15) < 1e-9);

  const slow = computeAudioPlayConfig(0.3);
  assert.equal(slow.playbackRate, 0.75);
  assert.equal(slow.ttsRate, 0.75);
  assert.ok(slow.ttsPitch >= 0.85 && slow.ttsPitch <= 1.5);
  assert.ok(Math.abs(slow.ttsPitch - (1.15 + (0.75 - 1) * 0.25)) < 1e-9);

  const fast = computeAudioPlayConfig(2.5);
  assert.equal(fast.playbackRate, 1.35);
  assert.equal(fast.ttsRate, 1.35);
  assert.ok(fast.ttsPitch >= 0.85 && fast.ttsPitch <= 1.5);
  assert.ok(Math.abs(fast.ttsPitch - (1.15 + (1.35 - 1) * 0.25)) < 1e-9);

  for (const invalid of [NaN, Infinity, -Infinity, null, "not-a-number"]) {
    const cfg = computeAudioPlayConfig(invalid);
    assert.equal(cfg.playbackRate, 1.0);
    assert.equal(cfg.ttsRate, 1.0);
    assert.ok(Math.abs(cfg.ttsPitch - 1.15) < 1e-9);
  }
});

test("createVoicePlayer manages playback fallback, lip-sync sampling, mic cleanup, and dispose", async () => {
  const origAudio = globalThis.Audio;
  const origAudioCtx = globalThis.AudioContext;
  const origSynth = globalThis.speechSynthesis;
  const origUtter = globalThis.SpeechSynthesisUtterance;
  const origNavigator = globalThis.navigator;

  let spokenUtterance = null;
  let cancelledCount = 0;
  let closedAudioCtxCount = 0;
  let stoppedTracks = 0;

  globalThis.Audio = class MockAudio {
    constructor() {
      this.listeners = {};
      this.playbackRate = 1;
    }
    addEventListener(ev, fn) {
      this.listeners[ev] = fn;
    }
    pause() {}
    async play() {
      throw new Error("Audio decode failed");
    }
  };

  globalThis.AudioContext = class MockAudioContext {
    constructor() {
      this.state = "running";
    }
    createMediaElementSource() {
      return { connect() {} };
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createAnalyser() {
      return {
        fftSize: 256,
        frequencyBinCount: 32,
        connect() {},
        disconnect() {},
        getByteFrequencyData(arr) {
          arr.fill(73);
        },
      };
    }
    async close() {
      closedAudioCtxCount++;
    }
  };

  globalThis.SpeechSynthesisUtterance = class MockUtterance {
    constructor(text) {
      this.text = text;
    }
  };
  globalThis.speechSynthesis = {
    cancel() {
      cancelledCount++;
    },
    getVoices() {
      return [
        { name: "Microsoft Kangkang", lang: "zh-CN" },
        { name: "Microsoft Xiaoyi Online (Natural)", lang: "zh-CN" },
      ];
    },
    speak(utter) {
      spokenUtterance = utter;
    },
  };

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        async getUserMedia() {
          return {
            getTracks() {
              return [{ stop: () => stoppedTracks++ }];
            },
          };
        },
      },
    },
  });

  try {
    const player = createVoicePlayer();
    assert.equal(player.isMicActive(), false);
    assert.equal(player.isPlaying(), false);

    // Fallback to TTS when audio play fails
    let ended = false;
    await player.playLine({
      text: "主人早安！",
      audioSrc: "./missing.mp3",
      speedRate: 1.2,
      onEnd: () => {
        ended = true;
      },
    });
    assert.ok(spokenUtterance);
    assert.equal(spokenUtterance.voice?.name, "Microsoft Xiaoyi Online (Natural)");
    assert.equal(spokenUtterance.rate, 1.2);
    assert.equal(player.isPlaying(), true);

    const synthLevel = player.sampleLipLevel(performance.now());
    assert.ok(synthLevel >= 0.08 && synthLevel <= 0.95);

    spokenUtterance.onend?.();
    assert.equal(ended, true);
    assert.equal(player.isPlaying(), false);

    // Mic start / sample / stop releases media tracks
    await player.startMic();
    assert.equal(player.isMicActive(), true);
    assert.equal(player.sampleLipLevel(performance.now()), 0.5);

    player.stopMic();
    assert.equal(player.isMicActive(), false);
    assert.equal(stoppedTracks, 1);

    // stopAll cancels TTS without closing reusable voice AudioContext; dispose closes it
    player.stopAll();
    assert.ok(cancelledCount >= 1);
    const beforeDisposeCloses = closedAudioCtxCount;
    player.dispose();
    assert.ok(closedAudioCtxCount > beforeDisposeCloses);
  } finally {
    globalThis.Audio = origAudio;
    globalThis.AudioContext = origAudioCtx;
    globalThis.speechSynthesis = origSynth;
    globalThis.SpeechSynthesisUtterance = origUtter;
    if (origNavigator === undefined) {
      delete globalThis.navigator;
    } else {
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: origNavigator,
      });
    }
  }
});

test("recordCanvasLoop throws clear Chinese error when captureStream or MediaRecorder is unsupported", async () => {
  await assert.rejects(
    () => recordCanvasLoop({ canvas: {} }),
    (err) => err instanceof Error && /captureStream|录制/.test(err.message)
  );

  const origRecorder = globalThis.MediaRecorder;
  delete globalThis.MediaRecorder;
  try {
    await assert.rejects(
      () => recordCanvasLoop({ canvas: { captureStream: () => ({}) } }),
      (err) => err instanceof Error && /MediaRecorder|录制/.test(err.message)
    );
  } finally {
    if (origRecorder !== undefined) {
      globalThis.MediaRecorder = origRecorder;
    }
  }
});

test("exportCanvasPng converts canvas to PNG blob and triggers download", async () => {
  const origDoc = globalThis.document;
  const origCreateUrl = globalThis.URL.createObjectURL;
  const origRevokeUrl = globalThis.URL.revokeObjectURL;

  const clicked = [];
  const fakeAnchor = {
    href: "",
    download: "",
    click() {
      clicked.push({ href: this.href, download: this.download });
    },
    remove() {},
  };

  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, "a");
      return fakeAnchor;
    },
    body: {
      appendChild() {},
    },
  };
  globalThis.URL.createObjectURL = () => "blob:png-1";
  globalThis.URL.revokeObjectURL = () => {};

  try {
    const fakeBlob = new Blob(["png"], { type: "image/png" });
    const fakeCanvas = {
      toBlob(cb, mime) {
        assert.equal(mime, "image/png");
        cb(fakeBlob);
      },
    };
    const result = await exportCanvasPng(fakeCanvas, "test-avatar.png");
    assert.equal(result, fakeBlob);
    assert.deepEqual(clicked, [{ href: "blob:png-1", download: "test-avatar.png" }]);
  } finally {
    globalThis.document = origDoc;
    globalThis.URL.createObjectURL = origCreateUrl;
    globalThis.URL.revokeObjectURL = origRevokeUrl;
  }
});

test("recordCanvasLoop merges optional audioStream, triggers webm download, and returns { blob, url, mimeType }", async () => {
  const origDoc = globalThis.document;
  const origRecorder = globalThis.MediaRecorder;
  const origStream = globalThis.MediaStream;
  const origCreateUrl = globalThis.URL.createObjectURL;

  const downloads = [];
  let stoppedVideoTracks = 0;
  let capturedStreamTracks = null;

  globalThis.document = {
    createElement() {
      return {
        href: "",
        download: "",
        click() {
          downloads.push({ href: this.href, download: this.download });
        },
        remove() {},
      };
    },
    body: { appendChild() {} },
  };
  globalThis.URL.createObjectURL = () => "blob:webm-1";
  globalThis.MediaStream = class MockMediaStream {
    constructor(tracks) {
      this.tracks = tracks;
      capturedStreamTracks = tracks;
    }
  };
  globalThis.MediaRecorder = class MockMediaRecorder {
    static isTypeSupported(mime) {
      return mime === "video/webm;codecs=vp8,opus";
    }
    constructor(stream, opts) {
      this.stream = stream;
      this.mimeType = opts?.mimeType || "video/webm";
      this.state = "inactive";
    }
    start() {
      this.state = "recording";
      this.ondataavailable?.({ data: new Blob(["chunk1"], { type: this.mimeType }) });
    }
    stop() {
      this.state = "inactive";
      this.onstop?.();
    }
  };

  try {
    const videoTrack = { kind: "video", stop: () => stoppedVideoTracks++ };
    const audioTrack = { kind: "audio", stop: () => {} };
    const fakeCanvas = {
      captureStream(fps) {
        assert.equal(fps, 24);
        return {
          getVideoTracks: () => [videoTrack],
          getTracks: () => [videoTrack],
        };
      },
    };
    const fakeAudioStream = {
      getAudioTracks: () => [audioTrack],
    };

    const result = await recordCanvasLoop({
      canvas: fakeCanvas,
      durationMs: 20,
      fps: 24,
      filename: "loop.webm",
      audioStream: fakeAudioStream,
    });

    assert.deepEqual(capturedStreamTracks, [videoTrack, audioTrack]);
    assert.equal(stoppedVideoTracks, 1);
    assert.equal(result.url, "blob:webm-1");
    assert.equal(result.mimeType, "video/webm;codecs=vp8,opus");
    assert.ok(result.blob instanceof Blob);
    assert.deepEqual(downloads, [{ href: "blob:webm-1", download: "loop.webm" }]);
  } finally {
    globalThis.document = origDoc;
    globalThis.MediaRecorder = origRecorder;
    globalThis.MediaStream = origStream;
    globalThis.URL.createObjectURL = origCreateUrl;
  }
});

test("createVoicePlayer ignores stale TTS callbacks and interrupted async audio.play() resolutions", async () => {
  const origAudio = globalThis.Audio;
  const origAudioCtx = globalThis.AudioContext;
  const origSynth = globalThis.speechSynthesis;
  const origUtter = globalThis.SpeechSynthesisUtterance;

  const utterances = [];
  let resolvePlay = null;
  let pausedCount = 0;
  let lastAudioInstance = null;

  globalThis.Audio = class MockAsyncAudio {
    constructor() {
      this.listeners = {};
      this.playbackRate = 1;
      lastAudioInstance = this;
    }
    addEventListener(ev, fn) {
      this.listeners[ev] = fn;
    }
    pause() {
      pausedCount++;
    }
    play() {
      return new Promise((resolve) => {
        resolvePlay = resolve;
      });
    }
  };

  globalThis.AudioContext = class MockAudioContext {
    constructor() {
      this.state = "running";
    }
    createMediaElementSource() {
      return { connect() {} };
    }
    createAnalyser() {
      return {
        fftSize: 256,
        frequencyBinCount: 32,
        connect() {},
        getByteFrequencyData() {},
      };
    }
    async close() {}
  };

  globalThis.SpeechSynthesisUtterance = class MockUtterance {
    constructor(text) {
      this.text = text;
    }
  };
  globalThis.speechSynthesis = {
    cancel() {},
    getVoices() {
      return [];
    },
    speak(utter) {
      utterances.push(utter);
    },
  };

  try {
    const player = createVoicePlayer();

    // 1. TTS interruption: first utterance's async onerror/onend must not cancel second utterance
    let firstEnded = false;
    let secondEnded = false;
    await player.playLine({
      text: "第一句台词",
      onEnd: () => {
        firstEnded = true;
      },
    });
    await player.playLine({
      text: "第二句台词",
      onEnd: () => {
        secondEnded = true;
      },
    });

    assert.equal(utterances.length, 2);
    // Browser asynchronously fires onerror/onend for the cancelled first utterance
    utterances[0].onerror?.();
    utterances[0].onend?.();

    assert.equal(firstEnded, false);
    assert.equal(secondEnded, false);
    assert.equal(player.isPlaying(), true);
    assert.ok(player.sampleLipLevel(performance.now()) > 0);

    utterances[1].onend?.();
    assert.equal(secondEnded, true);
    assert.equal(player.isPlaying(), false);

    // 2. Async audio.play() interrupted by stopAll() before play() resolves
    let audioEnded = false;
    const playPromise = player.playLine({
      text: "音频台词",
      audioSrc: "./line.mp3",
      onEnd: () => {
        audioEnded = true;
      },
    });
    assert.ok(typeof resolvePlay === "function");
    player.stopAll();
    resolvePlay();
    await playPromise;

    assert.equal(player.isPlaying(), false);
    assert.equal(audioEnded, false);
    assert.ok(pausedCount >= 1);

    // 3. Stale audio 'ended' event fired after stopAll() must be ignored
    lastAudioInstance.listeners.ended?.();
    assert.equal(audioEnded, false);
  } finally {
    globalThis.Audio = origAudio;
    globalThis.AudioContext = origAudioCtx;
    globalThis.speechSynthesis = origSynth;
    globalThis.SpeechSynthesisUtterance = origUtter;
  }
});

test("createVoicePlayer preserves new audio playback when earlier audio.play() resolves late", async () => {
  const origAudio = globalThis.Audio;
  const origAudioCtx = globalThis.AudioContext;

  let resolvePlayA = null;
  let resolvePlayB = null;
  let pauseEvents = [];
  let audioInstance = null;

  globalThis.Audio = class MockRaceAudio {
    constructor() {
      this.listeners = {};
      this.src = "";
      this.playbackRate = 1;
      audioInstance = this;
    }
    addEventListener(ev, fn) {
      this.listeners[ev] = fn;
    }
    pause() {
      pauseEvents.push(this.src);
    }
    play() {
      const currentSrc = this.src;
      return new Promise((resolve) => {
        if (currentSrc === "./a.mp3") {
          resolvePlayA = resolve;
        } else {
          resolvePlayB = resolve;
        }
      });
    }
  };

  globalThis.AudioContext = class MockAudioContext {
    constructor() {
      this.state = "running";
    }
    createMediaElementSource() {
      return { connect() {} };
    }
    createAnalyser() {
      return {
        fftSize: 256,
        frequencyBinCount: 32,
        connect() {},
        getByteFrequencyData(arr) {
          arr.fill(73);
        },
      };
    }
    async close() {}
  };

  try {
    const player = createVoicePlayer();

    let endedA = false;
    let endedB = false;
    const promiseA = player.playLine({
      text: "A",
      audioSrc: "./a.mp3",
      onEnd: () => {
        endedA = true;
      },
    });
    assert.ok(typeof resolvePlayA === "function");

    const promiseB = player.playLine({
      text: "B",
      audioSrc: "./b.mp3",
      onEnd: () => {
        endedB = true;
      },
    });
    assert.ok(typeof resolvePlayB === "function");

    // B resolves and starts playing first
    resolvePlayB();
    const resB = await promiseB;
    assert.equal(resB.mode, "audio");
    assert.equal(player.isPlaying(), true);

    const pausesBeforeLateA = pauseEvents.length;

    // A resolves late after B has taken over
    resolvePlayA();
    const resA = await promiseA;
    assert.equal(resA.mode, "cancelled");

    // B must remain playing and NOT be paused by A's cancellation branch
    assert.equal(pauseEvents.length, pausesBeforeLateA);
    assert.equal(player.isPlaying(), true);
    assert.equal(player.sampleLipLevel(performance.now()), 0.5);
    assert.equal(endedA, false);
    assert.equal(endedB, false);

    // B's ended event still fires normally
    audioInstance.listeners.ended?.();
    assert.equal(endedB, true);
    assert.equal(player.isPlaying(), false);
  } finally {
    globalThis.Audio = origAudio;
    globalThis.AudioContext = origAudioCtx;
  }
});

test("recordCanvasLoop rejects on missing URL.createObjectURL or MediaRecorder constructor error and stops tracks", async () => {
  const origRecorder = globalThis.MediaRecorder;
  const origCreateUrl = globalThis.URL?.createObjectURL;

  let stoppedTracks = 0;
  const fakeCanvas = {
    captureStream() {
      const track = { stop: () => stoppedTracks++ };
      return {
        getVideoTracks: () => [track],
        getTracks: () => [track],
      };
    },
  };

  globalThis.MediaRecorder = class ThrowingRecorder {
    static isTypeSupported() {
      return false;
    }
    constructor() {
      throw new Error("Unsupported MediaRecorder config");
    }
  };

  try {
    // 1. Missing URL.createObjectURL rejects before recording
    if (globalThis.URL) {
      globalThis.URL.createObjectURL = undefined;
    }
    await assert.rejects(
      () => recordCanvasLoop({ canvas: fakeCanvas }),
      (err) => err instanceof Error && /createObjectURL/.test(err.message)
    );
    assert.equal(stoppedTracks, 0);

    // 2. Synchronous throw inside MediaRecorder constructor returns rejected Promise and stops tracks
    globalThis.URL.createObjectURL = origCreateUrl;
    await assert.rejects(
      () => recordCanvasLoop({ canvas: fakeCanvas }),
      (err) => err instanceof Error && /Unsupported MediaRecorder config/.test(err.message)
    );
    assert.equal(stoppedTracks, 1);
  } finally {
    globalThis.MediaRecorder = origRecorder;
    if (globalThis.URL) {
      globalThis.URL.createObjectURL = origCreateUrl;
    }
  }
});

test("resolveVtuberShortcutKey maps 1..8 to expression keys, rejects out-of-range, and ignores focused inputs", () => {
  const keys = Object.keys(EXPRESSIONS);
  assert.equal(keys.length, 8);

  // Keys "1".."8" map to the 8 EXPRESSIONS in order
  keys.forEach((expectedKey, idx) => {
    assert.equal(resolveVtuberShortcutKey(String(idx + 1), keys, false), expectedKey);
  });

  // Default arguments work without explicitly passing expressionKeys/isTextInputFocused
  assert.equal(resolveVtuberShortcutKey("1"), keys[0]);
  assert.equal(resolveVtuberShortcutKey("8"), keys[7]);

  // Out-of-range or non-matching keys return null
  for (const invalid of ["0", "9", "10", "a", "Escape", "", null, undefined]) {
    assert.equal(resolveVtuberShortcutKey(invalid, keys, false), null);
  }

  // Respects shorter custom expressionKeys list
  assert.equal(resolveVtuberShortcutKey("2", ["default", "happy"], false), "happy");
  assert.equal(resolveVtuberShortcutKey("3", ["default", "happy"], false), null);

  // Blocks shortcut when a text input is focused
  assert.equal(resolveVtuberShortcutKey("1", keys, true), null);
  assert.equal(resolveVtuberShortcutKey("6", keys, true), null);
});

test("stepPatCombo accumulates combo within window, triggers special at 3+, and resets on timeout", () => {
  const c1 = stepPatCombo(undefined, 1000, 1800);
  assert.deepEqual(c1, { count: 1, lastAt: 1000, triggeredSpecial: false });

  const c2 = stepPatCombo(c1, 2000, 1800);
  assert.deepEqual(c2, { count: 2, lastAt: 2000, triggeredSpecial: false });

  // Boundary exact windowMs (3800 - 2000 === 1800 <= 1800) triggers 3rd combo
  const c3 = stepPatCombo(c2, 3800, 1800);
  assert.deepEqual(c3, { count: 3, lastAt: 3800, triggeredSpecial: true });

  // 4th click within window continues triggering special
  const c4 = stepPatCombo(c3, 4500, 1800);
  assert.deepEqual(c4, { count: 4, lastAt: 4500, triggeredSpecial: true });

  // After exceeding window (4500 + 1801 = 6301), combo resets to count=1
  const reset = stepPatCombo(c4, 6301, 1800);
  assert.deepEqual(reset, { count: 1, lastAt: 6301, triggeredSpecial: false });
});

test("createVtuberMode returns lifecycle controller and unmount stops voicePlayer safely", () => {
  const mode = createVtuberMode();
  assert.equal(typeof mode.mount, "function");
  assert.equal(typeof mode.unmount, "function");
  assert.doesNotThrow(() => mode.unmount());
});

test("resolveMemeBackgroundSpec resolves transparent, radial, solid, and fallback specs", () => {
  assert.deepEqual(resolveMemeBackgroundSpec(), {
    type: "transparent",
    clearOnly: true,
    color: null,
  });
  assert.deepEqual(resolveMemeBackgroundSpec("transparent", "#ff0000"), {
    type: "transparent",
    clearOnly: true,
    color: null,
  });

  assert.deepEqual(resolveMemeBackgroundSpec("radial"), {
    type: "radial",
    clearOnly: false,
    color: "#2a1626",
    rayColor: "rgba(255, 255, 255, 0.14)",
    rayCount: 16,
  });
  assert.deepEqual(resolveMemeBackgroundSpec("radial", "#331122"), {
    type: "radial",
    clearOnly: false,
    color: "#331122",
    rayColor: "rgba(255, 255, 255, 0.14)",
    rayCount: 16,
  });

  assert.deepEqual(resolveMemeBackgroundSpec("solid"), {
    type: "solid",
    clearOnly: false,
    color: "#1f2235",
  });
  assert.deepEqual(resolveMemeBackgroundSpec("solid", "#0a0b10"), {
    type: "solid",
    clearOnly: false,
    color: "#0a0b10",
  });

  // Unknown bgType and empty customColor fall back cleanly
  assert.deepEqual(resolveMemeBackgroundSpec("unknown-bg", ""), {
    type: "solid",
    clearOnly: false,
    color: "#1f2235",
  });
  assert.deepEqual(resolveMemeBackgroundSpec("radial", null), {
    type: "radial",
    clearOnly: false,
    color: "#2a1626",
    rayColor: "rgba(255, 255, 255, 0.14)",
    rayCount: 16,
  });
});

test("sanitizeCustomSpeechText handles non-strings, collapses whitespace, and truncates to maxLength", () => {
  for (const invalid of [null, undefined, 123, {}, [], true]) {
    assert.equal(sanitizeCustomSpeechText(invalid), "");
  }

  assert.equal(sanitizeCustomSpeechText(""), "");
  assert.equal(sanitizeCustomSpeechText("   \n\t  \r\n "), "");

  assert.equal(
    sanitizeCustomSpeechText("  你好，\n\t主人！   今天\t\t很开心  "),
    "你好， 主人！ 今天 很开心"
  );

  // Default maxLength = 120
  const longText = "a".repeat(150);
  const sanitizedDefault = sanitizeCustomSpeechText(longText);
  assert.equal(sanitizedDefault.length, 120);
  assert.equal(sanitizedDefault, "a".repeat(120));

  // Custom maxLength and minimum clamp to 1
  assert.equal(sanitizeCustomSpeechText("hello world", 5), "hello");
  assert.equal(sanitizeCustomSpeechText("hello world", 0), "h");
  assert.equal(sanitizeCustomSpeechText("hello world", -10), "h");
});

test("createMemeMode and createVoiceStudioMode return lifecycle controllers that unmount safely", () => {
  const memeMode = createMemeMode();
  assert.equal(typeof memeMode.mount, "function");
  assert.equal(typeof memeMode.unmount, "function");
  assert.doesNotThrow(() => memeMode.unmount());

  const voiceMode = createVoiceStudioMode();
  assert.equal(typeof voiceMode.mount, "function");
  assert.equal(typeof voiceMode.unmount, "function");
  assert.doesNotThrow(() => voiceMode.unmount());
});

test("MODE_CATALOG lists all 9 enabled modes (Phase 1-4 complete)", () => {
  assert.equal(Array.isArray(MODE_CATALOG), true);
  assert.equal(MODE_CATALOG.length, 9);

  const enabled = MODE_CATALOG.filter((item) => item.enabled === true);
  const disabled = MODE_CATALOG.filter((item) => item.enabled === false);

  assert.deepEqual(
    enabled.map((m) => m.id),
    ["vtuber", "card", "world360", "comic", "minigame", "parallax", "meme", "voice", "video"]
  );
  assert.equal(enabled.find((m) => m.id === "vtuber")?.label, "1/ Live2D 舞台");
  assert.equal(enabled.find((m) => m.id === "card")?.label, "2/ 收藏闪卡");
  assert.equal(enabled.find((m) => m.id === "world360")?.label, "3/ 360° 世界");
  assert.equal(enabled.find((m) => m.id === "comic")?.label, "4/ 动态漫画");
  assert.equal(enabled.find((m) => m.id === "minigame")?.label, "5/ 2D 茶会游戏");
  assert.equal(enabled.find((m) => m.id === "parallax")?.label, "6/ 2.5D 视差网页");
  assert.equal(enabled.find((m) => m.id === "meme")?.label, "7/ 表情包生成");
  assert.equal(enabled.find((m) => m.id === "voice")?.label, "8/ 角色配音");
  assert.equal(enabled.find((m) => m.id === "video")?.label, "9/ 影片生成");

  assert.deepEqual(disabled.map((m) => m.id), []);
});

test("resolveTargetMode allows enabled transitions and blocks same-mode, disabled, and unknown targets", () => {
  const memeTarget = resolveTargetMode("meme", "vtuber");
  assert.equal(memeTarget?.id, "meme");
  assert.equal(memeTarget?.enabled, true);

  const voiceTarget = resolveTargetMode("voice", "meme");
  assert.equal(voiceTarget?.id, "voice");

  const videoTarget = resolveTargetMode("video", "voice");
  assert.equal(videoTarget?.id, "video");

  // Same mode blocked
  assert.equal(resolveTargetMode("vtuber", "vtuber"), null);

  // Disabled custom catalog entry blocked
  assert.equal(
    resolveTargetMode("custom-off", "vtuber", [{ id: "custom-off", enabled: false }]),
    null
  );

  // Unknown or invalid modeId blocked
  for (const invalid of ["unknown", "", null, undefined, 123]) {
    assert.equal(resolveTargetMode(invalid, "vtuber"), null);
  }
});

test("switchMode unmounts current controller strictly before mounting target controller", () => {
  const events = [];
  const container = { id: "modeRoot" };
  const context = { pack: { manifest: { id: "maid-gothic" } }, voicePlayer: { stopAll() {} } };

  const vtuberController = {
    mount(el, ctx) {
      events.push({ type: "vtuber:mount", el, ctx });
    },
    unmount() {
      events.push({ type: "vtuber:unmount" });
    },
  };
  const memeController = {
    mount(el, ctx) {
      events.push({ type: "meme:mount", el, ctx });
    },
    unmount() {
      events.push({ type: "meme:unmount" });
    },
  };

  const factories = {
    vtuber: () => vtuberController,
    meme: () => memeController,
  };

  // Blocked switch (same mode or disabled) must not trigger unmount or mount
  const noOpSame = switchMode({
    modeId: "vtuber",
    currentModeId: "vtuber",
    currentController: vtuberController,
    container,
    context,
    modeFactories: factories,
  });
  assert.equal(noOpSame.switched, false);
  assert.equal(noOpSame.modeId, "vtuber");
  assert.equal(noOpSame.controller, vtuberController);
  assert.deepEqual(events, []);

  const noOpDisabled = switchMode({
    modeId: "card",
    currentModeId: "vtuber",
    currentController: vtuberController,
    container,
    context,
    modeFactories: factories,
  });
  assert.equal(noOpDisabled.switched, false);
  assert.deepEqual(events, []);

  // Enabled switch unmounts vtuber first, then mounts meme
  const switched = switchMode({
    modeId: "meme",
    currentModeId: "vtuber",
    currentController: vtuberController,
    container,
    context,
    modeFactories: factories,
  });
  assert.equal(switched.switched, true);
  assert.equal(switched.modeId, "meme");
  assert.equal(switched.controller, memeController);
  assert.deepEqual(events, [
    { type: "vtuber:unmount" },
    { type: "meme:mount", el: container, ctx: context },
  ]);
});

test("createVoicePlayer.startMic deduplicates concurrent calls, stops late streams after stopMic/dispose, and cleans up on error", async () => {
  const origAudioCtx = globalThis.AudioContext;
  const origNavigator = globalThis.navigator;

  let getUserMediaCalls = 0;
  let pendingResolvers = [];
  let stoppedTracks = 0;
  let closedAudioCtxCount = 0;
  let createdAudioCtxCount = 0;
  let shouldThrowOnMediaStreamSource = false;

  globalThis.AudioContext = class MockMicAudioContext {
    constructor() {
      createdAudioCtxCount++;
      this.state = "running";
    }
    createMediaStreamSource() {
      if (shouldThrowOnMediaStreamSource) {
        throw new Error("MediaStreamSource failed");
      }
      return { connect() {}, disconnect() {} };
    }
    createAnalyser() {
      return {
        fftSize: 256,
        frequencyBinCount: 32,
        connect() {},
        disconnect() {},
        getByteFrequencyData() {},
      };
    }
    async close() {
      closedAudioCtxCount++;
    }
  };

  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia() {
          getUserMediaCalls++;
          return new Promise((resolve) => {
            pendingResolvers.push(() => {
              resolve({
                getTracks() {
                  return [{ stop: () => stoppedTracks++ }];
                },
              });
            });
          });
        },
      },
    },
  });

  try {
    // 1. Concurrent startMic() calls reuse pending promise and only call getUserMedia once
    const player1 = createVoicePlayer();
    const pA = player1.startMic();
    const pB = player1.startMic();
    assert.equal(getUserMediaCalls, 1);
    assert.equal(pendingResolvers.length, 1);

    pendingResolvers.shift()();
    await Promise.all([pA, pB]);
    assert.equal(player1.isMicActive(), true);
    assert.equal(createdAudioCtxCount, 1);
    player1.stopMic();
    assert.equal(stoppedTracks, 1);
    assert.equal(closedAudioCtxCount, 1);

    // 2a. stopMic() while getUserMedia is pending stops stream immediately on resolve
    const player2 = createVoicePlayer();
    const pStopRace = player2.startMic();
    assert.equal(getUserMediaCalls, 2);
    player2.stopMic();

    const ctxCountBeforeResolve = createdAudioCtxCount;
    pendingResolvers.shift()();
    const stopRaceRes = await pStopRace;
    assert.deepEqual(stopRaceRes, { active: false });
    assert.equal(player2.isMicActive(), false);
    assert.equal(stoppedTracks, 2);
    assert.equal(createdAudioCtxCount, ctxCountBeforeResolve);

    // 2b. dispose() while getUserMedia is pending stops stream immediately on resolve
    const player3 = createVoicePlayer();
    const pDisposeRace = player3.startMic();
    assert.equal(getUserMediaCalls, 3);
    player3.dispose();

    pendingResolvers.shift()();
    const disposeRaceRes = await pDisposeRace;
    assert.deepEqual(disposeRaceRes, { active: false });
    assert.equal(player3.isMicActive(), false);
    assert.equal(stoppedTracks, 3);
    assert.equal(createdAudioCtxCount, ctxCountBeforeResolve);

    // 3. createMediaStreamSource throws -> stops stream tracks and closes AudioContext
    const player4 = createVoicePlayer();
    shouldThrowOnMediaStreamSource = true;
    const pFail = player4.startMic();
    assert.equal(getUserMediaCalls, 4);
    pendingResolvers.shift()();
    await assert.rejects(
      () => pFail,
      (err) => err instanceof Error && /MediaStreamSource failed/.test(err.message)
    );
    assert.equal(player4.isMicActive(), false);
    assert.equal(stoppedTracks, 4);
    assert.equal(closedAudioCtxCount, 2);
  } finally {
    globalThis.AudioContext = origAudioCtx;
    if (origNavigator === undefined) {
      delete globalThis.navigator;
    } else {
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: origNavigator,
      });
    }
  }
});

test("applyPackTheme sets valid hex accent/soft and removes properties when accent is missing or invalid", () => {
  const props = new Map();
  const rootEl = {
    style: {
      setProperty(k, v) {
        props.set(k, v);
      },
      removeProperty(k) {
        props.delete(k);
      },
    },
  };

  applyPackTheme({ manifest: { theme: { accent: "#ff6b8b" } } }, rootEl);
  assert.equal(props.get("--accent"), "#ff6b8b");
  assert.equal(props.get("--accent-soft"), "rgba(255, 107, 139, 0.18)");

  // Missing accent resets both CSS variables
  applyPackTheme({ manifest: {} }, rootEl);
  assert.equal(props.has("--accent"), false);
  assert.equal(props.has("--accent-soft"), false);

  // Valid 3-digit hex sets both, then invalid non-hex clears both
  applyPackTheme({ manifest: { theme: { accent: "#abc" } } }, rootEl);
  assert.equal(props.get("--accent"), "#abc");
  assert.equal(props.get("--accent-soft"), "rgba(170, 187, 204, 0.18)");

  applyPackTheme({ manifest: { theme: { accent: "not-a-hex" } } }, rootEl);
  assert.equal(props.has("--accent"), false);
  assert.equal(props.has("--accent-soft"), false);
});

function createMockModeDom() {
  const byId = new Map();

  function makeElement(tagName = "div") {
    const classes = new Set();
    const listeners = new Map();
    const children = [];
    const el = {
      tagName: tagName.toUpperCase(),
      id: "",
      type: "",
      value: "",
      textContent: "",
      hidden: false,
      disabled: false,
      checked: true,
      dataset: {},
      style: {},
      children,
      classList: {
        toggle(cls, force) {
          if (force === undefined) {
            if (classes.has(cls)) {
              classes.delete(cls);
              return false;
            }
            classes.add(cls);
            return true;
          }
          if (force) classes.add(cls);
          else classes.delete(cls);
          return Boolean(force);
        },
        contains(cls) {
          return classes.has(cls);
        },
      },
      set className(val) {
        classes.clear();
        for (const c of String(val || "").split(/\s+/).filter(Boolean)) {
          classes.add(c);
        }
      },
      get className() {
        return Array.from(classes).join(" ");
      },
      appendChild(child) {
        children.push(child);
        return child;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event = {}) {
        const payload = { target: el, preventDefault() {}, ...event };
        for (const fn of listeners.get(type) || []) {
          fn(payload);
        }
      },
      getContext() {
        return null;
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 482, height: 736 };
      },
    };
    return el;
  }

  function registerId(id, tagName = "div") {
    const el = makeElement(tagName);
    el.id = id;
    byId.set(id, el);
    return el;
  }

  const doc = {
    createElement(tag) {
      return makeElement(tag);
    },
  };

  let htmlValue = "";
  const container = {
    ownerDocument: doc,
    get innerHTML() {
      return htmlValue;
    },
    set innerHTML(val) {
      htmlValue = val;
      byId.clear();
      const idRe = /<([a-z0-9-]+)[^>]*\bid="([^"]+)"/gi;
      let match;
      while ((match = idRe.exec(val)) !== null) {
        registerId(match[2], match[1]);
      }
    },
    querySelector(sel) {
      if (typeof sel === "string" && sel.startsWith("#")) {
        return byId.get(sel.slice(1)) || null;
      }
      return null;
    },
  };

  return { container, byId };
}

test("createVtuberMode disables micBtn while pending, resets status on manual expression, and guards playLine bubble with speechToken", async () => {
  const { container, byId } = createMockModeDom();
  const mode = createVtuberMode();

  let resolveMic;
  let micActive = false;
  let playLineOnEnd = null;
  const mockVoicePlayer = {
    isMicActive: () => micActive,
    startMic() {
      return new Promise((resolve) => {
        resolveMic = () => {
          micActive = true;
          resolve(true);
        };
      });
    },
    stopMic() {
      micActive = false;
    },
    stopAll() {},
    sampleLipLevel: () => 0,
    playLine({ onEnd }) {
      playLineOnEnd = onEnd;
      return Promise.resolve({ mode: "tts" });
    },
  };

  mode.mount(container, {
    pack: {
      manifest: {
        id: "test-pack",
        name: "Test",
        voices: [{ id: "v1", text: "台词一", expression: "happy" }],
      },
      rig: { canvas: { width: 482, height: 736 }, hitboxes: { head: { x0: 155, y0: 20, x1: 330, y1: 215 } } },
      images: {},
    },
    voicePlayer: mockVoicePlayer,
  });

  try {
    const micBtn = byId.get("micBtn");
    const statusText = byId.get("statusText");
    const canvas = byId.get("avatarCanvas");
    const speechBubble = byId.get("speechBubble");
    const exprGrid = byId.get("expressionGrid");
    const voiceList = byId.get("voiceList");

    // 1. micBtn disabled while startMic() is pending, re-enabled in finally
    micBtn.dispatch("click");
    assert.equal(micBtn.disabled, true);
    resolveMic();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(micBtn.disabled, false);
    assert.equal(micBtn.classList.contains("active"), true);

    // 2. Play a voice line, then trigger 3-hit pat combo -> old playLine onEnd must NOT hide pat bubble
    voiceList.children[0].dispatch("click");
    assert.equal(speechBubble.hidden, false);
    assert.equal(speechBubble.textContent, "台词一");
    assert.equal(typeof playLineOnEnd, "function");

    // 3 head pats inside head hitbox (rx ~ 240, ry ~ 100)
    canvas.dispatch("pointerdown", { clientX: 241, clientY: 100 });
    canvas.dispatch("pointerdown", { clientX: 241, clientY: 100 });
    canvas.dispatch("pointerdown", { clientX: 241, clientY: 100 });
    assert.equal(speechBubble.hidden, false);
    assert.match(speechBubble.textContent, /摸头/);
    assert.match(statusText.textContent, /3 连击/);

    // Old voice onEnd fires late: must NOT schedule hideBubbleAfter(700) to close the pat bubble early
    playLineOnEnd();
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(speechBubble.hidden, false);

    // 3. setManualExpression resets statusText to DEFAULT_STATUS_TEXT
    exprGrid.children[0].dispatch("click");
    assert.equal(statusText.textContent, "鼠标跟随中 · 点击头部摸头 / 点击双马尾互动");
  } finally {
    mode.unmount();
  }
});

test("createVoiceStudioMode disables micBtn while pending, restores statusText on mic stop, and preserves mic status after speech bubble hides", async () => {
  const { container, byId } = createMockModeDom();
  const mode = createVoiceStudioMode();

  let resolveMic;
  let micActive = false;
  let playLineOnEnd = null;
  const mockVoicePlayer = {
    isMicActive: () => micActive,
    startMic() {
      return new Promise((resolve) => {
        resolveMic = () => {
          micActive = true;
          resolve(true);
        };
      });
    },
    stopMic() {
      micActive = false;
    },
    stopAll() {},
    sampleLipLevel: () => 0,
    playLine({ onEnd }) {
      playLineOnEnd = onEnd;
      return Promise.resolve({ mode: "tts" });
    },
  };

  mode.mount(container, {
    pack: {
      manifest: {
        id: "test-pack",
        name: "Test",
        voices: [{ id: "v1", text: "测试台词", expression: "happy" }],
      },
      rig: { canvas: { width: 482, height: 736 } },
      images: {},
    },
    voicePlayer: mockVoicePlayer,
  });

  try {
    const micBtn = byId.get("studioMicBtn");
    const statusText = byId.get("voiceStatusText");
    const voiceList = byId.get("studioVoiceList");
    const speechBubble = byId.get("voiceSpeechBubble");

    // 1. micBtn disabled while pending
    micBtn.dispatch("click");
    assert.equal(micBtn.disabled, true);
    resolveMic();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(micBtn.disabled, false);
    assert.equal(statusText.textContent, "🎙️ 麦克风实时口型同步中");

    // 2. Audition a voice while mic is active -> after bubble hides, mic status is preserved
    const playBtn = voiceList.children[0].children[1];
    playBtn.dispatch("click");
    assert.equal(speechBubble.hidden, false);
    playLineOnEnd();
    await new Promise((r) => setTimeout(r, 760));
    assert.equal(speechBubble.hidden, true);
    assert.equal(statusText.textContent, "🎙️ 麦克风实时口型同步中");

    // 3. Clicking micBtn to turn mic off restores DEFAULT_STATUS_TEXT
    micBtn.dispatch("click");
    assert.equal(micActive, false);
    assert.equal(
      statusText.textContent,
      "配音工坊就绪 · 选择预设台词、自定义文本或开启麦克风"
    );
  } finally {
    mode.unmount();
  }
});

test("createMemeMode revokes WebM blob URL after exportWebmBtn succeeds", async () => {
  const origDoc = globalThis.document;
  const origRecorder = globalThis.MediaRecorder;
  const origCreateUrl = globalThis.URL.createObjectURL;
  const origRevokeUrl = globalThis.URL.revokeObjectURL;

  const revokedUrls = [];
  globalThis.URL.createObjectURL = () => "blob:meme-webm-99";
  globalThis.URL.revokeObjectURL = (url) => revokedUrls.push(url);
  globalThis.document = {
    createElement() {
      return { href: "", download: "", click() {}, remove() {} };
    },
    body: { appendChild() {} },
  };
  globalThis.MediaRecorder = class FastMemeRecorder {
    static isTypeSupported() {
      return true;
    }
    constructor(stream, opts) {
      this.mimeType = opts?.mimeType || "video/webm";
      this.state = "inactive";
    }
    start() {
      this.state = "recording";
      this.ondataavailable?.({ data: new Blob(["x"], { type: this.mimeType }) });
      queueMicrotask(() => this.stop());
    }
    stop() {
      if (this.state === "inactive") return;
      this.state = "inactive";
      this.onstop?.();
    }
  };

  const { container, byId } = createMockModeDom();
  const mode = createMemeMode();
  mode.mount(container, {
    pack: { manifest: { id: "meme-pack", name: "Meme" }, rig: {}, images: {} },
  });

  try {
    const canvas = byId.get("memeCanvas");
    canvas.captureStream = () => ({ getTracks: () => [{ stop() {} }] });
    const exportWebmBtn = byId.get("exportWebmBtn");

    exportWebmBtn.dispatch("click");
    await new Promise((r) => setTimeout(r, 1100));
    assert.ok(revokedUrls.includes("blob:meme-webm-99"));
  } finally {
    mode.unmount();
    globalThis.document = origDoc;
    globalThis.MediaRecorder = origRecorder;
    globalThis.URL.createObjectURL = origCreateUrl;
    globalThis.URL.revokeObjectURL = origRevokeUrl;
  }
});
