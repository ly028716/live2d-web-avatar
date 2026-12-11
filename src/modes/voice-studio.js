import {
  EXPRESSIONS,
  clamp,
  lerp,
  stepSpring,
  resolveExpressionState,
  computeLayerTransforms,
} from "../rig.js";
import { clientToRigCoords, renderAvatarFrame } from "../core/avatar-renderer.js";
import { computeAudioPlayConfig } from "../core/voice-player.js";

const PADDING_RATIO = 0.92;
const DEFAULT_RIG_WIDTH = 482;
const DEFAULT_RIG_HEIGHT = 736;
const DEFAULT_MAX_SPEECH_LENGTH = 120;
const DEFAULT_STATUS_TEXT = "配音工坊就绪 · 选择预设台词、自定义文本或开启麦克风";
const MIC_STATUS_TEXT = "🎙️ 麦克风实时口型同步中";

/**
 * Sanitize custom speech text for TTS audition without touching DOM.
 */
export function sanitizeCustomSpeechText(text, maxLength = DEFAULT_MAX_SPEECH_LENGTH) {
  if (typeof text !== "string") return "";
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";

  const limit = Number.isFinite(maxLength)
    ? Math.max(1, Math.floor(maxLength))
    : DEFAULT_MAX_SPEECH_LENGTH;

  return normalized.length > limit ? normalized.slice(0, limit) : normalized;
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function buildVoiceStudioMarkup() {
  return `
    <div class="app-shell voice-studio-shell">
      <main class="stage-panel voice-studio-stage" id="voiceStagePanel" data-bg="studio">
        <header class="stage-header">
          <div class="brand">
            <span class="badge">VOICE STUDIO</span>
            <h1 id="voiceStudioTitle"></h1>
          </div>
          <div class="status-pill">
            <span class="dot"></span>
            <span id="voiceStatusText"></span>
          </div>
        </header>

        <div class="canvas-wrap">
          <canvas id="voiceAvatarCanvas" aria-label="角色配音工坊实时口型舞台"></canvas>
          <div class="speech-bubble" id="voiceSpeechBubble" hidden></div>
        </div>

        <footer class="stage-hint voice-meter-bar">
          <span>🎙️ 实时口型电平：<strong id="voiceLipPercent">0%</strong></span>
          <div class="meter-track studio-meter-track" title="口型音量">
            <div class="meter-fill" id="voiceLipMeter"></div>
          </div>
          <span>👀 移动鼠标可微调角色视线</span>
        </footer>
      </main>

      <aside class="control-panel">
        <section class="panel-card">
          <h2>预设台词试听 Preset Voices</h2>
          <div class="voice-list" id="studioVoiceList"></div>
        </section>

        <section class="panel-card">
          <h2>语速调节 Speech Rate</h2>
          <label class="slider-row">
            <span>当前语速倍率 <strong id="speedRateVal">1.00x</strong></span>
            <input type="range" id="speedRateInput" min="0.75" max="1.35" step="0.05" value="1.00" />
          </label>
        </section>

        <section class="panel-card">
          <h2>自定义文本试听 Custom TTS</h2>
          <div class="input-stack">
            <textarea
              id="customSpeechInput"
              class="text-input"
              rows="2"
              maxlength="120"
              placeholder="输入最多 120 字台词，点击试听（支持女声合成与口型联动）"
            ></textarea>
            <div class="voice-custom-actions">
              <button type="button" class="mic-btn" id="customSpeakBtn">🔊 试听自定义台词</button>
              <button type="button" class="chip" id="stopVoiceBtn">⏹ 停止</button>
            </div>
            <p class="export-note" id="customSpeechHint" role="status"></p>
          </div>
        </section>

        <section class="panel-card">
          <h2>麦克风实时口型 Mic Lip-Sync</h2>
          <div class="mic-row">
            <button type="button" class="mic-btn" id="studioMicBtn">🎙️ 开启麦克风实时口型</button>
            <div class="mic-percent-row">
              <span>实时音量</span>
              <strong id="studioMicPercent">0%</strong>
            </div>
          </div>
        </section>

        <section class="panel-card cli-card">
          <h2>二创配音批量生成 CLI</h2>
          <p class="cli-desc">将台词写入角色包 <code>pack.json</code> 后，可执行以下脚本批量生成本地配音：</p>
          <pre class="cli-code"><code id="voiceCliCode"></code></pre>
        </section>
      </aside>
    </div>
  `;
}

/**
 * Create Gameplay 8: Character Voice Studio mode controller.
 */
export function createVoiceStudioMode() {
  let mounted = false;
  let mountedContainer = null;
  let activeVoicePlayer = null;
  let rafId = null;
  let bubbleTimer = null;
  let micErrorTimer = null;
  let hintTimer = null;
  let resizeHandler = null;
  let speechToken = 0;

  function unmount() {
    mounted = false;
    speechToken += 1;

    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (typeof window !== "undefined" && resizeHandler) {
      window.removeEventListener("resize", resizeHandler);
    }
    resizeHandler = null;

    if (bubbleTimer !== null) {
      clearTimeout(bubbleTimer);
      bubbleTimer = null;
    }
    if (micErrorTimer !== null) {
      clearTimeout(micErrorTimer);
      micErrorTimer = null;
    }
    if (hintTimer !== null) {
      clearTimeout(hintTimer);
      hintTimer = null;
    }

    activeVoicePlayer?.stopAll?.();
    if (activeVoicePlayer?.isMicActive?.()) {
      activeVoicePlayer.stopMic();
    }
    activeVoicePlayer = null;

    if (mountedContainer) {
      mountedContainer.innerHTML = "";
      mountedContainer = null;
    }
  }

  function mount(container, context = {}) {
    unmount();
    if (!container) return;

    const doc = container.ownerDocument || globalThis.document;
    const win = globalThis.window;

    mounted = true;
    mountedContainer = container;

    const pack = context?.pack || {};
    const manifest = pack.manifest || {};
    const packId = manifest.id || "maid-gothic";
    const rig = pack.rig || {};
    const images = pack.images || {};
    const voicePlayer = context?.voicePlayer || null;
    activeVoicePlayer = voicePlayer;

    const rigWidth =
      Number.isFinite(rig?.canvas?.width) && rig.canvas.width > 0
        ? rig.canvas.width
        : DEFAULT_RIG_WIDTH;
    const rigHeight =
      Number.isFinite(rig?.canvas?.height) && rig.canvas.height > 0
        ? rig.canvas.height
        : DEFAULT_RIG_HEIGHT;
    const rigSize = { width: rigWidth, height: rigHeight };

    container.innerHTML = buildVoiceStudioMarkup();

    const titleEl = container.querySelector("#voiceStudioTitle");
    const voiceCliCode = container.querySelector("#voiceCliCode");
    if (voiceCliCode) {
      voiceCliCode.textContent = `python scripts/generate_voices.py --pack-dir assets/packs/${packId}`;
    }
    const statusText = container.querySelector("#voiceStatusText");
    const canvas = container.querySelector("#voiceAvatarCanvas");
    const ctx = canvas.getContext("2d");
    const speechBubble = container.querySelector("#voiceSpeechBubble");
    const lipPercentEl = container.querySelector("#voiceLipPercent");
    const lipMeter = container.querySelector("#voiceLipMeter");
    const studioMicPercent = container.querySelector("#studioMicPercent");
    const voiceList = container.querySelector("#studioVoiceList");
    const speedRateInput = container.querySelector("#speedRateInput");
    const speedRateVal = container.querySelector("#speedRateVal");
    const customSpeechInput = container.querySelector("#customSpeechInput");
    const customSpeakBtn = container.querySelector("#customSpeakBtn");
    const stopVoiceBtn = container.querySelector("#stopVoiceBtn");
    const customSpeechHint = container.querySelector("#customSpeechHint");
    const micBtn = container.querySelector("#studioMicBtn");

    titleEl.textContent = `${manifest.name || "Live2D 角色"} · 角色配音工坊`;
    statusText.textContent = DEFAULT_STATUS_TEXT;

    const state = {
      expression: "default",
      speedRate: 1.0,
      targetLookX: 0,
      targetLookY: 0,
      lookX: { value: 0, velocity: 0 },
      lookY: { value: 0, velocity: 0 },
      lipLevel: 0,
      nextBlinkAt: nowMs() + 2600,
      blinkStart: -1,
      blinkDuration: 190,
    };

    function clearBubbleTimer() {
      if (bubbleTimer !== null) {
        clearTimeout(bubbleTimer);
        bubbleTimer = null;
      }
    }

    function hideBubbleAfter(delayMs, token) {
      clearBubbleTimer();
      bubbleTimer = setTimeout(() => {
        bubbleTimer = null;
        if (!mounted || token !== speechToken) return;
        if (speechBubble) {
          speechBubble.hidden = true;
        }
        state.expression = "default";
        statusText.textContent = activeVoicePlayer?.isMicActive?.()
          ? MIC_STATUS_TEXT
          : DEFAULT_STATUS_TEXT;
      }, delayMs);
    }

    function showHint(message) {
      if (hintTimer !== null) {
        clearTimeout(hintTimer);
        hintTimer = null;
      }
      customSpeechHint.textContent = message;
      if (message) {
        hintTimer = setTimeout(() => {
          hintTimer = null;
          if (mounted) customSpeechHint.textContent = "";
        }, 2400);
      }
    }

    function triggerSpeech({ text, audioSrc, expression = "default" }) {
      const token = ++speechToken;
      clearBubbleTimer();

      state.expression = EXPRESSIONS[expression] ? expression : "default";
      speechBubble.textContent = text;
      speechBubble.hidden = false;
      statusText.textContent = `正在试听（${state.speedRate.toFixed(2)}x）：${text.slice(0, 18)}${
        text.length > 18 ? "…" : ""
      }`;

      if (voicePlayer && typeof voicePlayer.playLine === "function") {
        voicePlayer
          .playLine({
            text,
            audioSrc,
            speedRate: state.speedRate,
            onEnd: () => {
              if (!mounted || token !== speechToken) return;
              hideBubbleAfter(700, token);
            },
          })
          .catch(() => {
            if (!mounted || token !== speechToken) return;
            hideBubbleAfter(1800, token);
          });
      } else {
        hideBubbleAfter(1800, token);
      }
    }

    // Preset voice cards
    const voices = Array.isArray(manifest.voices) ? manifest.voices : [];
    if (voices.length === 0) {
      const emptyEl = doc.createElement("div");
      emptyEl.className = "empty-voices";
      emptyEl.textContent = "当前角色包未配置预设台词，可直接在下方输入文本试听。";
      voiceList.appendChild(emptyEl);
    } else {
      for (const voice of voices) {
        const lineText = voice?.text || voice?.id || "台词";
        const exprKey =
          voice?.expression && EXPRESSIONS[voice.expression] ? voice.expression : "default";
        const exprLabel = EXPRESSIONS[exprKey]?.label || exprKey;

        const card = doc.createElement("div");
        card.className = "voice-card";

        const meta = doc.createElement("div");
        meta.className = "voice-card-meta";

        const badge = doc.createElement("span");
        badge.className = "badge";
        badge.textContent = voice?.tag ? `${exprLabel} · ${voice.tag}` : exprLabel;

        const textSpan = doc.createElement("p");
        textSpan.className = "voice-card-text";
        textSpan.textContent = `“${lineText}”`;

        meta.appendChild(badge);
        meta.appendChild(textSpan);

        const playBtn = doc.createElement("button");
        playBtn.type = "button";
        playBtn.className = "voice-btn voice-play-btn";
        playBtn.textContent = "▶ 试听";
        playBtn.addEventListener("click", () => {
          triggerSpeech({
            text: lineText,
            audioSrc: voice?.audioUrl || undefined,
            expression: exprKey,
          });
        });

        card.appendChild(meta);
        card.appendChild(playBtn);
        voiceList.appendChild(card);
      }
    }

    // Speed rate slider
    speedRateInput.addEventListener("input", (e) => {
      const cfg = computeAudioPlayConfig(e.target.value);
      state.speedRate = cfg.playbackRate;
      speedRateVal.textContent = `${cfg.playbackRate.toFixed(2)}x`;
    });

    // Custom speech audition & stop
    function handleCustomSpeak() {
      const sanitized = sanitizeCustomSpeechText(
        customSpeechInput.value,
        DEFAULT_MAX_SPEECH_LENGTH
      );
      if (!sanitized) {
        showHint("请输入要试听的台词文本");
        return;
      }
      customSpeechInput.value = sanitized;
      showHint("");
      triggerSpeech({ text: sanitized, expression: "happy" });
    }

    customSpeakBtn.addEventListener("click", handleCustomSpeak);
    customSpeechInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleCustomSpeak();
      }
    });

    stopVoiceBtn.addEventListener("click", () => {
      speechToken += 1;
      clearBubbleTimer();
      voicePlayer?.stopAll?.();
      speechBubble.hidden = true;
      state.expression = "default";
      statusText.textContent = activeVoicePlayer?.isMicActive?.()
        ? MIC_STATUS_TEXT
        : DEFAULT_STATUS_TEXT;
    });

    // Microphone toggle
    function syncMicButton(active) {
      micBtn.classList.toggle("active", active);
      micBtn.textContent = active
        ? "🟢 麦克风口型同步中 (点击关闭)"
        : "🎙️ 开启麦克风实时口型";
    }

    syncMicButton(Boolean(voicePlayer?.isMicActive?.()));

    micBtn.addEventListener("click", async () => {
      if (!voicePlayer || micBtn.disabled) return;
      if (micErrorTimer !== null) {
        clearTimeout(micErrorTimer);
        micErrorTimer = null;
      }
      if (voicePlayer.isMicActive?.()) {
        voicePlayer.stopMic?.();
        syncMicButton(false);
        statusText.textContent = DEFAULT_STATUS_TEXT;
        return;
      }
      micBtn.disabled = true;
      try {
        const res = await voicePlayer.startMic?.();
        if (!mounted || res?.active === false || !voicePlayer.isMicActive?.()) {
          if (!mounted) {
            voicePlayer.stopMic?.();
          } else {
            syncMicButton(false);
          }
          return;
        }
        syncMicButton(true);
        statusText.textContent = MIC_STATUS_TEXT;
      } catch {
        if (!mounted) return;
        micBtn.textContent = "⚠️ 无法访问麦克风";
        micErrorTimer = setTimeout(() => {
          micErrorTimer = null;
          if (mounted) syncMicButton(false);
        }, 2000);
      } finally {
        if (mounted) {
          micBtn.disabled = false;
        }
      }
    });

    // Subtle pointer look-at tracking
    canvas.addEventListener("pointermove", (e) => {
      const { nx, ny } = clientToRigCoords(
        e.clientX,
        e.clientY,
        canvas.getBoundingClientRect(),
        rigSize,
        PADDING_RATIO
      );
      state.targetLookX = nx * 0.65;
      state.targetLookY = ny * 0.65;
    });

    canvas.addEventListener("pointerleave", () => {
      state.targetLookX = 0;
      state.targetLookY = 0;
    });

    function resizeCanvas() {
      const dpr = win?.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    }

    resizeHandler = resizeCanvas;
    win?.addEventListener("resize", resizeHandler);
    resizeCanvas();

    let lastTime = nowMs();
    function frame(now) {
      if (!mounted) return;

      const dt = clamp((now - lastTime) / 1000, 0, 0.05);
      lastTime = now;
      const tSec = now / 1000;

      // Auto-blink
      let blinkProgress = -1;
      if (state.blinkStart < 0 && now >= state.nextBlinkAt) {
        state.blinkStart = now;
      }
      if (state.blinkStart >= 0) {
        blinkProgress = (now - state.blinkStart) / state.blinkDuration;
        if (blinkProgress >= 1) {
          state.blinkStart = -1;
          blinkProgress = -1;
          state.nextBlinkAt = now + 2200 + Math.random() * 2800;
        }
      }

      // Lip-sync sampling & percentage display
      const targetLip = voicePlayer ? voicePlayer.sampleLipLevel(now) : 0;
      state.lipLevel = lerp(state.lipLevel, targetLip, 0.35);
      const pct = `${Math.round(clamp(state.lipLevel, 0, 1) * 100)}%`;
      lipMeter.style.width = pct;
      lipPercentEl.textContent = pct;
      studioMicPercent.textContent = pct;

      // Smooth pointer look-at
      state.lookX = stepSpring(state.lookX, state.targetLookX, dt, 100, 15);
      state.lookY = stepSpring(state.lookY, state.targetLookY, dt, 100, 15);

      const expr = resolveExpressionState({
        expression: state.expression,
        lipLevel: state.lipLevel,
        blinkProgress,
        autoBlink: true,
        patBoost: 0,
      });

      const xform = computeLayerTransforms({
        time: tSec,
        lookX: state.lookX.value,
        lookY: state.lookY.value,
        twintailLeftAngle: -state.lookX.value * 0.06,
        twintailRightAngle: -state.lookX.value * 0.06,
        bounceY: 0,
        breathingEnabled: true,
      });

      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        renderAvatarFrame(ctx, {
          images,
          rig,
          state: {},
          xform,
          expr,
          dt,
          showShadow: true,
          showRigOverlay: false,
          paddingRatio: PADDING_RATIO,
        });
      }

      if (mounted && typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(frame);
      }
    }

    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(frame);
    }
  }

  return { mount, unmount };
}
