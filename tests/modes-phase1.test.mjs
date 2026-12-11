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

test("MODE_CATALOG lists 3 enabled modes and 6 planned disabled modes", () => {
  assert.equal(Array.isArray(MODE_CATALOG), true);
  assert.equal(MODE_CATALOG.length, 9);

  const enabled = MODE_CATALOG.filter((item) => item.enabled === true);
  const disabled = MODE_CATALOG.filter((item) => item.enabled === false);

  assert.deepEqual(
    enabled.map((m) => m.id),
    ["vtuber", "meme", "voice"]
  );
  assert.equal(enabled.find((m) => m.id === "vtuber")?.label, "1/ Live2D 舞台");
  assert.equal(enabled.find((m) => m.id === "meme")?.label, "7/ 表情包生成");
  assert.equal(enabled.find((m) => m.id === "voice")?.label, "8/ 角色配音");

  assert.deepEqual(
    disabled.map((m) => m.id),
    ["card", "world360", "comic", "minigame", "parallax", "video"]
  );
});

test("resolveTargetMode allows enabled transitions and blocks same-mode, disabled, and unknown targets", () => {
  const memeTarget = resolveTargetMode("meme", "vtuber");
  assert.equal(memeTarget?.id, "meme");
  assert.equal(memeTarget?.enabled, true);

  const voiceTarget = resolveTargetMode("voice", "meme");
  assert.equal(voiceTarget?.id, "voice");

  // Same mode blocked
  assert.equal(resolveTargetMode("vtuber", "vtuber"), null);

  // Disabled planned modes blocked
  for (const plannedId of ["card", "world360", "comic", "minigame", "parallax", "video"]) {
    assert.equal(resolveTargetMode(plannedId, "vtuber"), null);
  }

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
