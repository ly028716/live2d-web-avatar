import {
  EXPRESSIONS,
  clamp,
  lerp,
  stepSpring,
  computeLayerTransforms,
  resolveExpressionState,
} from "../rig.js";
import { renderAvatarFrame } from "../core/avatar-renderer.js";
import { recordCanvasLoop } from "../core/exporter.js";

export const VIDEO_ASPECT_PRESETS = Object.freeze({
  landscape: Object.freeze({ id: "landscape", label: "16:9 横屏 (1280×720)", width: 1280, height: 720 }),
  portrait: Object.freeze({ id: "portrait", label: "9:16 竖屏 (720×1280)", width: 720, height: 1280 }),
});

const VIDEO_BG_THEMES = Object.freeze({
  crimson: { top: "#3b1429", mid: "#200c18", bottom: "#0e0810", accent: "#ff6b8b" },
  midnight: { top: "#132042", mid: "#11162c", bottom: "#090b15", accent: "#6ee7ff" },
  warm: { top: "#3b2314", mid: "#22140d", bottom: "#100a08", accent: "#ffd166" },
  neon: { top: "#281242", mid: "#16112b", bottom: "#0b0916", accent: "#c77dff" },
});

/**
 * Build a default 3-scene short video timeline from a CharacterPack.
 */
export function buildDefaultVideoTimeline(pack) {
  const manifest = pack?.manifest && typeof pack.manifest === "object" ? pack.manifest : {};
  const voices = Array.isArray(manifest.voices) ? manifest.voices : [];
  const v0 = voices[0] || {};
  const v1 = voices[1] || {};
  const v2 = voices[2] || {};

  return [
    {
      id: "scene-1",
      title: "镜头 1 · 开场问候",
      durationMs: 3200,
      bgTheme: "crimson",
      cameraMotion: "zoom-in",
      expression: v0.expression || "happy",
      voiceId: v0.id || "",
      subtitle: v0.text || "欢迎回来，主人！今天也请多多关照哦！",
    },
    {
      id: "scene-2",
      title: "镜头 2 · 互动特写",
      durationMs: 3200,
      bgTheme: "midnight",
      cameraMotion: "pan-right",
      expression: v1.expression || "shy",
      voiceId: v1.id || "",
      subtitle: v1.text || "那个…一直在看着我吗？会有点不好意思啦。",
    },
    {
      id: "scene-3",
      title: "镜头 3 · 茶会尾声",
      durationMs: 3200,
      bgTheme: "warm",
      cameraMotion: "zoom-out",
      expression: v2.expression || "sparkle",
      voiceId: v2.id || "",
      subtitle: v2.text || "红茶与微笑，随时都为你准备好了 ✨",
    },
  ];
}

/**
 * Compute total duration of all scenes in milliseconds.
 */
export function computeVideoTotalDuration(scenes = []) {
  if (!Array.isArray(scenes) || scenes.length === 0) return 0;
  return scenes.reduce((sum, s) => sum + Math.max(1000, Number(s?.durationMs) || 3000), 0);
}

/**
 * Resolve active scene, local progress [0, 1], and crossfade alpha at timeline position `timeMs`.
 */
export function resolveVideoSceneAtTime(scenes = [], timeMs = 0) {
  if (!Array.isArray(scenes) || scenes.length === 0) {
    return { sceneIndex: 0, scene: null, localMs: 0, progress: 0, fadeAlpha: 1 };
  }

  const total = computeVideoTotalDuration(scenes);
  const clamped = clamp(Number.isFinite(timeMs) ? timeMs : 0, 0, total);
  let cursor = 0;

  for (let i = 0; i < scenes.length; i++) {
    const dur = Math.max(1000, Number(scenes[i]?.durationMs) || 3000);
    if (clamped < cursor + dur || i === scenes.length - 1) {
      const localMs = clamp(clamped - cursor, 0, dur);
      const progress = clamp(localMs / dur, 0, 1);
      const fadeMs = Math.min(350, dur * 0.25);
      let fadeAlpha = 1;
      if (localMs < fadeMs) fadeAlpha = localMs / fadeMs;
      else if (dur - localMs < fadeMs) fadeAlpha = (dur - localMs) / fadeMs;

      return {
        sceneIndex: i,
        scene: scenes[i],
        localMs,
        progress,
        fadeAlpha: Number(clamp(fadeAlpha, 0, 1).toFixed(4)),
      };
    }
    cursor += dur;
  }

  return { sceneIndex: 0, scene: scenes[0], localMs: 0, progress: 0, fadeAlpha: 1 };
}

/**
 * Compute camera scale and offset for a scene's camera motion preset.
 */
export function computeVideoCameraMotion(motion = "zoom-in", progress = 0) {
  const t = clamp(Number.isFinite(progress) ? progress : 0, 0, 1);
  const eased = t * t * (3 - 2 * t);

  if (motion === "zoom-out") {
    return { scale: Number(lerp(1.16, 1.0, eased).toFixed(4)), offsetX: 0, offsetY: 0 };
  }
  if (motion === "pan-right") {
    return {
      scale: 1.08,
      offsetX: Number(lerp(-22, 22, eased).toFixed(2)),
      offsetY: 0,
    };
  }
  if (motion === "static") {
    return { scale: 1.0, offsetX: 0, offsetY: 0 };
  }
  // default: zoom-in
  return { scale: Number(lerp(1.0, 1.15, eased).toFixed(4)), offsetX: 0, offsetY: 0 };
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function drawVideoFrame({
  ctx,
  scene,
  sceneIndex,
  totalScenes,
  progress,
  globalProgress,
  fadeAlpha,
  pack,
  images,
  avatarState,
  xform,
  expr,
  dt,
  timeSec,
}) {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const isPortrait = H > W;
  const theme = VIDEO_BG_THEMES[scene?.bgTheme] || VIDEO_BG_THEMES.crimson;
  const cam = computeVideoCameraMotion(scene?.cameraMotion, progress);

  ctx.clearRect(0, 0, W, H);

  // 1. Cinematic backdrop gradient
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, theme.top);
  grad.addColorStop(0.55, theme.mid);
  grad.addColorStop(1, theme.bottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Soft stage spotlight & floating bokeh particles
  const spot = ctx.createRadialGradient(W / 2, H * 0.42, 20, W / 2, H * 0.45, Math.max(W, H) * 0.55);
  spot.addColorStop(0, `${theme.accent}33`);
  spot.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = spot;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  for (let i = 0; i < 16; i++) {
    const px = ((i * 137 + timeSec * (14 + (i % 4) * 5)) % (W + 40)) - 20;
    const py = ((i * 97 + Math.sin(timeSec * 0.8 + i) * 24) % (H - 80)) + 40;
    ctx.fillStyle = i % 2 === 0 ? "rgba(255, 255, 255, 0.14)" : `${theme.accent}44`;
    ctx.beginPath();
    ctx.arc(px, py, 2.5 + (i % 4) * 1.4, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 2. Camera-transformed Live2D character
  ctx.save();
  ctx.translate(W / 2 + cam.offsetX, H * 0.36 + cam.offsetY);
  ctx.scale(cam.scale, cam.scale);
  ctx.translate(-W / 2, -H * 0.36);
  renderAvatarFrame(ctx, {
    images,
    rig: pack.rig,
    state: avatarState,
    xform,
    expr,
    dt,
    showShadow: true,
    showRigOverlay: false,
    paddingRatio: isPortrait ? 0.78 : 0.86,
  });
  ctx.restore();

  // 3. Top subtle cinema HUD badge
  ctx.save();
  const badgeText = `${pack?.manifest?.name || "Live2D"} · SCENE ${sceneIndex + 1}/${totalScenes}`;
  ctx.font = `700 ${isPortrait ? 20 : 18}px "Inter", "PingFang SC", sans-serif`;
  const tw = ctx.measureText(badgeText).width;
  ctx.fillStyle = "rgba(12, 12, 20, 0.65)";
  ctx.strokeStyle = `${theme.accent}99`;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(28, 24, tw + 34, 38, 999);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(badgeText, 45, 43);
  ctx.restore();

  // 4. Cinematic subtitle bar at bottom
  const subtitle = (scene?.subtitle || "").trim();
  if (subtitle) {
    ctx.save();
    const fontSize = isPortrait ? 30 : 28;
    const barH = isPortrait ? 124 : 96;
    const barY = H - barH - 36;
    ctx.fillStyle = "rgba(10, 10, 18, 0.82)";
    ctx.strokeStyle = `${theme.accent}aa`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(40, barY, W - 80, barH, 16);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.font = `600 ${fontSize}px "Inter", "PingFang SC", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(subtitle, W / 2, barY + barH / 2, W - 128);
    ctx.restore();
  }

  // 5. Global playback progress line
  ctx.fillStyle = "rgba(255, 255, 255, 0.14)";
  ctx.fillRect(0, H - 6, W, 6);
  ctx.fillStyle = theme.accent;
  ctx.fillRect(0, H - 6, W * clamp(globalProgress, 0, 1), 6);

  // 6. Scene crossfade veil
  if (fadeAlpha < 1) {
    ctx.fillStyle = `rgba(8, 8, 14, ${(1 - fadeAlpha) * 0.88})`;
    ctx.fillRect(0, 0, W, H);
  }
}

/**
 * Schedule preset MP3 audio clips onto a Web Audio MediaStreamDestination for synchronized WebM recording.
 */
async function buildScheduledAudioMix(scenes, pack) {
  const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (typeof AudioCtx !== "function" || typeof fetch !== "function") {
    return { audioStream: null, cleanup: () => {} };
  }

  const voices = Array.isArray(pack?.manifest?.voices) ? pack.manifest.voices : [];
  const hasAnyMp3 = scenes.some((s) => {
    const v = voices.find((item) => item.id === s.voiceId);
    return Boolean(v?.audioUrl);
  });
  if (!hasAnyMp3) {
    return { audioStream: null, cleanup: () => {} };
  }

  const audioCtx = new AudioCtx();
  const dest = audioCtx.createMediaStreamDestination();
  const bufferCache = new Map();

  let offsetSec = 0;
  for (const scene of scenes) {
    const durSec = Math.max(1, (Number(scene.durationMs) || 3000) / 1000);
    const voice = voices.find((v) => v.id === scene.voiceId);
    if (voice?.audioUrl) {
      try {
        let audioBuf = bufferCache.get(voice.audioUrl);
        if (!audioBuf) {
          const resp = await fetch(voice.audioUrl);
          if (resp.ok) {
            const arr = await resp.arrayBuffer();
            audioBuf = await audioCtx.decodeAudioData(arr);
            bufferCache.set(voice.audioUrl, audioBuf);
          }
        }
        if (audioBuf) {
          const srcNode = audioCtx.createBufferSource();
          srcNode.buffer = audioBuf;
          srcNode.connect(dest);
          srcNode.connect(audioCtx.destination);
          srcNode.start(audioCtx.currentTime + offsetSec + 0.12);
        }
      } catch {
        // Ignore single clip decode failures and keep recording video smoothly
      }
    }
    offsetSec += durSec;
  }

  return {
    audioStream: dest.stream,
    cleanup: () => {
      try {
        audioCtx.close();
      } catch {
        // ignore
      }
    },
  };
}

function buildVideoMakerMarkup() {
  return `
    <div class="app-shell video-shell">
      <main class="stage-panel video-stage" data-bg="studio">
        <header class="stage-header">
          <div class="brand">
            <span class="badge">VIDEO MAKER</span>
            <h1 id="videoTitle"></h1>
          </div>
          <div class="status-pill">
            <span class="dot"></span>
            <span id="videoStatusText">就绪 · 共 3 段镜头</span>
          </div>
        </header>

        <div class="video-canvas-wrap">
          <canvas id="videoCanvas" width="1280" height="720"></canvas>
        </div>

        <div class="video-timeline" id="videoTimeline"></div>
      </main>

      <aside class="control-panel">
        <section class="panel-section">
          <h2>画幅与导出</h2>
          <div class="chip-grid" id="videoAspectGrid"></div>
          <div class="export-actions" style="margin-top: 10px;">
            <button type="button" class="action-btn" id="videoPreviewBtn">▶ 预览全片</button>
            <button type="button" class="action-btn primary" id="videoExportBtn">🎬 录制并导出 WebM</button>
          </div>
          <p class="export-note" id="videoExportNote">导出全程在浏览器本地完成；选择预设配音可自动混入 MP3 音轨。</p>
          <div class="video-result-box" id="videoResultBox" style="display: none;">
            <video id="videoResultPlayer" controls playsinline></video>
          </div>
        </section>

        <section class="panel-section">
          <h2>编辑当前镜头</h2>
          <div class="input-stack">
            <label class="slider-row">
              <span><span>字幕台词</span></span>
              <textarea class="text-input" id="videoSubtitleInput" rows="2" maxlength="90"></textarea>
            </label>
            <label class="slider-row">
              <span><span>绑定配音 (MP3)</span></span>
              <select class="select-input" id="videoVoiceSelect"></select>
            </label>
            <label class="slider-row">
              <span><span>角色表情</span></span>
              <select class="select-input" id="videoExprSelect"></select>
            </label>
            <label class="slider-row">
              <span><span>镜头运镜</span></span>
              <select class="select-input" id="videoMotionSelect">
                <option value="zoom-in">缓慢推进 (Zoom In)</option>
                <option value="zoom-out">缓缓拉远 (Zoom Out)</option>
                <option value="pan-right">水平摇镜 (Pan Right)</option>
                <option value="static">固定机位 (Static)</option>
              </select>
            </label>
            <label class="slider-row">
              <span><span>背景氛围</span></span>
              <select class="select-input" id="videoBgSelect">
                <option value="crimson">绯红茶室</option>
                <option value="midnight">星夜蓝调</option>
                <option value="warm">暖阳午后</option>
                <option value="neon">赛博霓虹</option>
              </select>
            </label>
            <label class="slider-row">
              <span><span>镜头时长</span><strong id="videoDurLabel">3.2s</strong></span>
              <input type="range" id="videoDurRange" min="1500" max="6000" step="100" value="3200" />
            </label>
          </div>
          <div class="chip-grid" style="margin-top: 8px;">
            <button type="button" class="chip" id="videoAddSceneBtn">＋ 新增镜头</button>
            <button type="button" class="chip" id="videoRemoveSceneBtn">－ 删除当前镜头</button>
          </div>
        </section>
      </aside>
    </div>
  `;
}

export function createVideoMakerMode() {
  let mounted = false;
  let rafId = null;
  let lastTime = 0;
  let cleanups = [];
  let hostContainer = null;
  let activeVoicePlayer = null;
  let exportedVideoUrl = null;

  return {
    mount(container, context = {}) {
      if (!container) return;
      this.unmount();
      mounted = true;
      hostContainer = container;

      const { pack, voicePlayer } = context;
      activeVoicePlayer = voicePlayer || null;
      const images = pack?.images || pack?.parts;

      if (!pack?.rig || !images) {
        container.innerHTML = `<div class="mode-empty">当前角色包尚未加载完成。</div>`;
        return;
      }

      container.innerHTML = buildVideoMakerMarkup();

      const titleEl = container.querySelector("#videoTitle");
      const statusEl = container.querySelector("#videoStatusText");
      const canvas = container.querySelector("#videoCanvas");
      const ctx = canvas?.getContext?.("2d");
      const timelineEl = container.querySelector("#videoTimeline");
      const aspectGrid = container.querySelector("#videoAspectGrid");
      const previewBtn = container.querySelector("#videoPreviewBtn");
      const exportBtn = container.querySelector("#videoExportBtn");
      const exportNote = container.querySelector("#videoExportNote");
      const resultBox = container.querySelector("#videoResultBox");
      const resultPlayer = container.querySelector("#videoResultPlayer");

      const subtitleInput = container.querySelector("#videoSubtitleInput");
      const voiceSelect = container.querySelector("#videoVoiceSelect");
      const exprSelect = container.querySelector("#videoExprSelect");
      const motionSelect = container.querySelector("#videoMotionSelect");
      const bgSelect = container.querySelector("#videoBgSelect");
      const durRange = container.querySelector("#videoDurRange");
      const durLabel = container.querySelector("#videoDurLabel");
      const addSceneBtn = container.querySelector("#videoAddSceneBtn");
      const removeSceneBtn = container.querySelector("#videoRemoveSceneBtn");

      const charName = pack?.manifest?.name || "Live2D 角色";
      if (titleEl) titleEl.textContent = `${charName} · 短片合成工坊`;

      let scenes = buildDefaultVideoTimeline(pack);
      let selectedSceneIndex = 0;
      let aspectId = "landscape";
      let playing = false;
      let recording = false;
      let playheadMs = 0;
      let lastTriggeredSceneIdx = -1;

      const voices = Array.isArray(pack?.manifest?.voices) ? pack.manifest.voices : [];

      if (voiceSelect) {
        const noneOpt = document.createElement("option");
        noneOpt.value = "";
        noneOpt.textContent = "无 MP3（纯字幕 + 模拟口型）";
        voiceSelect.appendChild(noneOpt);
        for (const v of voices) {
          const opt = document.createElement("option");
          opt.value = v.id;
          opt.textContent = `🔊 ${v.id} · ${(v.text || "").slice(0, 14)}`;
          voiceSelect.appendChild(opt);
        }
      }

      if (exprSelect) {
        Object.entries(EXPRESSIONS).forEach(([key, preset]) => {
          const opt = document.createElement("option");
          opt.value = key;
          opt.textContent = preset.label;
          exprSelect.appendChild(opt);
        });
      }

      const avatarState = {
        lookX: { value: 0, velocity: 0 },
        lookY: { value: 0, velocity: 0 },
        twintailLeft: { value: 0, velocity: 0 },
        twintailRight: { value: 0, velocity: 0 },
        lipLevel: 0,
        blinkTimer: 2.2,
        blinkElapsed: -1,
      };

      const addListener = (target, type, fn, opts) => {
        if (!target?.addEventListener) return;
        target.addEventListener(type, fn, opts);
        cleanups.push(() => target.removeEventListener(type, fn, opts));
      };

      const applyAspect = (nextAspectId) => {
        const preset = VIDEO_ASPECT_PRESETS[nextAspectId] || VIDEO_ASPECT_PRESETS.landscape;
        aspectId = preset.id;
        if (canvas) {
          canvas.width = preset.width;
          canvas.height = preset.height;
          canvas.dataset.aspect = preset.id;
        }
        if (aspectGrid) {
          for (const btn of aspectGrid.querySelectorAll(".chip")) {
            btn.classList.toggle("active", btn.dataset.aspectId === aspectId);
          }
        }
      };

      if (aspectGrid) {
        for (const preset of Object.values(VIDEO_ASPECT_PRESETS)) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `chip${preset.id === aspectId ? " active" : ""}`;
          btn.dataset.aspectId = preset.id;
          btn.textContent = preset.label;
          addListener(btn, "click", () => {
            if (!recording) applyAspect(preset.id);
          });
          aspectGrid.appendChild(btn);
        }
      }

      const renderTimelineBar = () => {
        if (!timelineEl) return;
        timelineEl.innerHTML = "";
        scenes.forEach((s, idx) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `chip video-scene-pill${idx === selectedSceneIndex ? " active" : ""}`;
          btn.textContent = `${idx + 1}. ${(s.subtitle || s.title).slice(0, 10)} (${(s.durationMs / 1000).toFixed(1)}s)`;
          addListener(btn, "click", () => {
            if (recording) return;
            selectedSceneIndex = idx;
            playing = false;
            let offset = 0;
            for (let i = 0; i < idx; i++) offset += scenes[i].durationMs;
            playheadMs = offset + scenes[idx].durationMs * 0.45;
            syncEditorFields();
            renderTimelineBar();
          });
          timelineEl.appendChild(btn);
        });
      };

      const syncEditorFields = () => {
        const s = scenes[selectedSceneIndex];
        if (!s) return;
        if (subtitleInput) subtitleInput.value = s.subtitle || "";
        if (voiceSelect) voiceSelect.value = s.voiceId || "";
        if (exprSelect) exprSelect.value = s.expression || "default";
        if (motionSelect) motionSelect.value = s.cameraMotion || "zoom-in";
        if (bgSelect) bgSelect.value = s.bgTheme || "crimson";
        if (durRange) durRange.value = String(s.durationMs || 3200);
        if (durLabel) durLabel.textContent = `${((s.durationMs || 3200) / 1000).toFixed(1)}s`;
        const totalSec = (computeVideoTotalDuration(scenes) / 1000).toFixed(1);
        if (statusEl && !recording) {
          statusEl.textContent = playing
            ? `预览中 · 镜头 ${selectedSceneIndex + 1}/${scenes.length}`
            : `就绪 · 共 ${scenes.length} 段 (${totalSec}s)`;
        }
        if (previewBtn) previewBtn.textContent = playing ? "⏹ 停止预览" : "▶ 预览全片";
      };

      addListener(subtitleInput, "input", () => {
        const s = scenes[selectedSceneIndex];
        if (s) {
          s.subtitle = subtitleInput.value;
          renderTimelineBar();
        }
      });

      addListener(voiceSelect, "change", () => {
        const s = scenes[selectedSceneIndex];
        if (!s) return;
        s.voiceId = voiceSelect.value;
        const matched = voices.find((v) => v.id === s.voiceId);
        if (matched?.text) {
          s.subtitle = matched.text;
          if (matched.expression) s.expression = matched.expression;
          syncEditorFields();
          renderTimelineBar();
        }
      });

      addListener(exprSelect, "change", () => {
        const s = scenes[selectedSceneIndex];
        if (s) s.expression = exprSelect.value;
      });

      addListener(motionSelect, "change", () => {
        const s = scenes[selectedSceneIndex];
        if (s) s.cameraMotion = motionSelect.value;
      });

      addListener(bgSelect, "change", () => {
        const s = scenes[selectedSceneIndex];
        if (s) s.bgTheme = bgSelect.value;
      });

      addListener(durRange, "input", () => {
        const s = scenes[selectedSceneIndex];
        if (s) {
          s.durationMs = Number(durRange.value) || 3200;
          syncEditorFields();
          renderTimelineBar();
        }
      });

      addListener(addSceneBtn, "click", () => {
        if (recording || scenes.length >= 4) return;
        scenes.push({
          id: `scene-${Date.now()}`,
          title: `镜头 ${scenes.length + 1}`,
          durationMs: 3000,
          bgTheme: "neon",
          cameraMotion: "zoom-in",
          expression: "happy",
          voiceId: "",
          subtitle: "感谢收看今天的特别短片！",
        });
        selectedSceneIndex = scenes.length - 1;
        syncEditorFields();
        renderTimelineBar();
      });

      addListener(removeSceneBtn, "click", () => {
        if (recording || scenes.length <= 2) return;
        scenes.splice(selectedSceneIndex, 1);
        selectedSceneIndex = clamp(selectedSceneIndex, 0, scenes.length - 1);
        playheadMs = 0;
        syncEditorFields();
        renderTimelineBar();
      });

      addListener(previewBtn, "click", () => {
        if (recording) return;
        playing = !playing;
        if (playing) {
          playheadMs = 0;
          lastTriggeredSceneIdx = -1;
        } else {
          activeVoicePlayer?.stopAll?.();
        }
        syncEditorFields();
      });

      addListener(exportBtn, "click", async () => {
        if (recording || !canvas) return;
        recording = true;
        playing = true;
        playheadMs = 0;
        lastTriggeredSceneIdx = -1;
        activeVoicePlayer?.stopAll?.();

        if (exportBtn) {
          exportBtn.disabled = true;
          exportBtn.textContent = "⏺ 正在合成录制...";
        }
        if (statusEl) statusEl.textContent = "录制中 · 请勿切换标签页";
        if (exportNote) exportNote.textContent = "正在按时间轴逐帧渲染并混入音轨...";

        const totalMs = computeVideoTotalDuration(scenes);
        let audioCleanup = () => {};

        try {
          const mix = await buildScheduledAudioMix(scenes, pack);
          audioCleanup = mix.cleanup;
          const safeId = (pack?.manifest?.id || "avatar").replace(/[^a-z0-9_-]/gi, "_");
          const result = await recordCanvasLoop({
            canvas,
            durationMs: totalMs,
            fps: 30,
            filename: `${safeId}-${aspectId}-movie.webm`,
            audioStream: mix.audioStream,
          });

          if (!mounted) {
            if (result?.url) URL.revokeObjectURL(result.url);
            return;
          }

          if (exportedVideoUrl) URL.revokeObjectURL(exportedVideoUrl);
          exportedVideoUrl = result.url;
          if (resultPlayer && resultBox) {
            resultPlayer.src = exportedVideoUrl;
            resultBox.style.display = "block";
          }
          if (exportNote) {
            exportNote.textContent = `✅ 影片已导出 (${(totalMs / 1000).toFixed(1)}s WebM)，可在下方直接回放！`;
          }
        } catch (err) {
          if (exportNote) {
            exportNote.textContent = `导出失败：${err?.message || "请检查浏览器录制支持"}`;
          }
        } finally {
          audioCleanup();
          recording = false;
          playing = false;
          if (exportBtn) {
            exportBtn.disabled = false;
            exportBtn.textContent = "🎬 录制并导出 WebM";
          }
          syncEditorFields();
        }
      });

      applyAspect("landscape");
      syncEditorFields();
      renderTimelineBar();
      lastTime = nowMs();

      const tick = (now) => {
        if (!mounted) return;
        const dtMs = clamp(now - lastTime, 1, 50);
        const dt = dtMs / 1000;
        lastTime = now;
        const timeSec = now / 1000;

        const totalMs = Math.max(1000, computeVideoTotalDuration(scenes));
        if (playing) {
          playheadMs += dtMs;
          if (playheadMs >= totalMs) {
            if (recording) {
              playheadMs = totalMs;
            } else {
              playheadMs = 0;
              playing = false;
              syncEditorFields();
            }
          }
        }

        const resolved = resolveVideoSceneAtTime(scenes, playheadMs);
        if (playing && resolved.sceneIndex !== lastTriggeredSceneIdx) {
          lastTriggeredSceneIdx = resolved.sceneIndex;
          selectedSceneIndex = resolved.sceneIndex;
          renderTimelineBar();
          if (!recording && resolved.scene) {
            const matchedVoice = voices.find((v) => v.id === resolved.scene.voiceId);
            activeVoicePlayer?.playLine?.({
              text: resolved.scene.subtitle,
              audioSrc: matchedVoice?.audioUrl || undefined,
              speedRate: 1.0,
            });
          }
          syncEditorFields();
        }

        const activeScene = resolved.scene || scenes[selectedSceneIndex] || scenes[0];

        // Gentle cinematic head sway & lip-sync (live audio or rhythmic speech simulation while recording)
        const targetLookX = Math.sin(timeSec * 0.9 + resolved.sceneIndex) * 0.22;
        const targetLookY = Math.cos(timeSec * 0.65) * 0.08;
        avatarState.lookX = stepSpring(avatarState.lookX, targetLookX, dt, 90, 14);
        avatarState.lookY = stepSpring(avatarState.lookY, targetLookY, dt, 90, 14);
        const hairTarget = -avatarState.lookX.value * 0.1;
        avatarState.twintailLeft = stepSpring(avatarState.twintailLeft, hairTarget, dt, 75, 7.5);
        avatarState.twintailRight = stepSpring(avatarState.twintailRight, hairTarget, dt, 75, 7.5);

        let blinkProgress = 0;
        if (avatarState.blinkElapsed >= 0) {
          avatarState.blinkElapsed += dt;
          blinkProgress = avatarState.blinkElapsed / 0.16;
          if (blinkProgress >= 1) {
            avatarState.blinkElapsed = -1;
            avatarState.blinkTimer = 2.4 + Math.random() * 2.5;
            blinkProgress = 0;
          }
        } else {
          avatarState.blinkTimer -= dt;
          if (avatarState.blinkTimer <= 0) avatarState.blinkElapsed = 0;
        }

        let lipSample = activeVoicePlayer?.sampleLipLevel?.(now) ?? 0;
        if (playing && lipSample < 0.05 && (activeScene?.subtitle || "").trim().length > 0) {
          // Simulated natural talking cadence for custom text / recording mode
          lipSample = Math.max(0, Math.sin(timeSec * 14) * 0.45 + Math.sin(timeSec * 7.3) * 0.35 + 0.25);
        }
        avatarState.lipLevel = lerp(avatarState.lipLevel, lipSample, 1 - Math.exp(-20 * dt));

        if (ctx && activeScene) {
          const expr = resolveExpressionState({
            expression: activeScene.expression || "default",
            lipLevel: avatarState.lipLevel,
            blinkProgress,
            autoBlink: avatarState.blinkElapsed >= 0,
            patBoost: 0,
          });
          const xform = computeLayerTransforms({
            time: timeSec,
            lookX: avatarState.lookX.value,
            lookY: avatarState.lookY.value,
            twintailLeftAngle: avatarState.twintailLeft.value,
            twintailRightAngle: avatarState.twintailRight.value,
            bounceY: 0,
            breathingEnabled: true,
          });
          drawVideoFrame({
            ctx,
            scene: activeScene,
            sceneIndex: resolved.sceneIndex,
            totalScenes: scenes.length,
            progress: resolved.progress,
            globalProgress: playheadMs / totalMs,
            fadeAlpha: resolved.fadeAlpha,
            pack,
            images,
            avatarState,
            xform,
            expr,
            dt,
            timeSec,
          });
        }

        if (typeof globalThis.requestAnimationFrame === "function") {
          rafId = globalThis.requestAnimationFrame(tick);
        }
      };

      if (typeof globalThis.requestAnimationFrame === "function") {
        rafId = globalThis.requestAnimationFrame(tick);
      }
    },

    unmount() {
      mounted = false;
      if (rafId !== null && typeof globalThis.cancelAnimationFrame === "function") {
        globalThis.cancelAnimationFrame(rafId);
      }
      rafId = null;
      if (exportedVideoUrl && typeof URL !== "undefined") {
        URL.revokeObjectURL(exportedVideoUrl);
        exportedVideoUrl = null;
      }
      activeVoicePlayer?.stopAll?.();
      activeVoicePlayer = null;
      for (const fn of cleanups) {
        try {
          fn();
        } catch {
          // ignore cleanup errors
        }
      }
      cleanups = [];
      if (hostContainer) {
        hostContainer.innerHTML = "";
        hostContainer = null;
      }
    },
  };
}