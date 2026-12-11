import {
  EXPRESSIONS,
  clamp,
  lerp,
  stepSpring,
  resolveExpressionState,
  computeLayerTransforms,
  hitTestAvatar,
} from "../rig.js";
import { clientToRigCoords, renderAvatarFrame } from "../core/avatar-renderer.js";

const PADDING_RATIO = 0.92;
const DEFAULT_RIG_WIDTH = 482;
const DEFAULT_RIG_HEIGHT = 736;
const DEFAULT_PAT_WINDOW_MS = 1800;

const EXPRESSION_ICONS = {
  default: "😊",
  happy: "✨",
  wink: "😉",
  surprised: "😮",
  shy: "😳",
  sparkle: "🌟",
  annoyed: "😤",
  sweat: "💦",
};

const STAGE_BACKGROUNDS = [
  { id: "studio", label: "暗夜工作室" },
  { id: "crimson", label: "绯红茶会" },
  { id: "grid", label: "透明棋盘格" },
];

const DEFAULT_STATUS_TEXT = "鼠标跟随中 · 点击头部摸头 / 点击双马尾互动";

/**
 * Resolve numeric shortcut key ("1".."8") to an expression key.
 * Returns null when a text input is focused or the key is out of range.
 */
export function resolveVtuberShortcutKey(
  key,
  expressionKeys = Object.keys(EXPRESSIONS),
  isTextInputFocused = false
) {
  if (isTextInputFocused || !Array.isArray(expressionKeys)) {
    return null;
  }
  if (typeof key !== "string" || !/^[1-9]$/.test(key)) {
    return null;
  }
  const index = Number(key) - 1;
  return index >= 0 && index < expressionKeys.length ? expressionKeys[index] : null;
}

/**
 * Advance the head-pat combo state machine within `windowMs`.
 */
export function stepPatCombo(
  prevCombo = { count: 0, lastAt: -Infinity },
  nowMs = 0,
  windowMs = DEFAULT_PAT_WINDOW_MS
) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
  const safeWindow =
    Number.isFinite(windowMs) && windowMs >= 0 ? windowMs : DEFAULT_PAT_WINDOW_MS;
  const prevLastAt = Number.isFinite(prevCombo?.lastAt) ? prevCombo.lastAt : -Infinity;
  const prevCount =
    Number.isFinite(prevCombo?.count) && prevCombo.count > 0
      ? Math.floor(prevCombo.count)
      : 0;

  const count = safeNow - prevLastAt <= safeWindow ? prevCount + 1 : 1;
  return {
    count,
    lastAt: safeNow,
    triggeredSpecial: count >= 3,
  };
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function isEditableElement(el) {
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    Boolean(el.isContentEditable)
  );
}

function buildStageMarkup() {
  return `
    <div class="app-shell">
      <main class="stage-panel" id="stagePanel" data-bg="studio">
        <header class="stage-header">
          <div class="brand">
            <span class="badge">2.5D LIVE RIG</span>
            <h1 id="vtuberTitle"></h1>
          </div>
          <div class="status-pill" id="statusPill">
            <span class="dot"></span>
            <span id="statusText"></span>
          </div>
        </header>

        <div class="canvas-wrap">
          <canvas id="avatarCanvas" aria-label="2.5D Live2D 交互角色画布"></canvas>
          <div class="speech-bubble" id="speechBubble" hidden></div>
        </div>

        <footer class="stage-hint">
          <span>👆 点击头部：摸头互动（3连击惊喜）</span>
          <span>🎀 点击双马尾/裙摆：物理晃动</span>
          <span>👀 移动鼠标：2.5D 视线与头部追踪</span>
          <span>⌨️ 数字键 1-8：切换表情</span>
        </footer>
      </main>

      <aside class="control-panel">
        <section class="panel-card">
          <h2>表情切换 Expressions</h2>
          <div class="btn-grid" id="expressionGrid"></div>
        </section>

        <section class="panel-card">
          <h2>语音与口型 Lip-Sync</h2>
          <div class="voice-list" id="voiceList"></div>
          <div class="mic-row">
            <button type="button" class="mic-btn" id="micBtn">🎙️ 开启麦克风实时口型</button>
            <div class="meter-track" title="口型音量">
              <div class="meter-fill" id="lipMeter"></div>
            </div>
          </div>
        </section>

        <section class="panel-card">
          <h2>物理与骨骼控制 Rigging</h2>
          <label class="toggle-row">
            <span>鼠标视线追踪</span>
            <input type="checkbox" id="toggleTrack" checked />
          </label>
          <label class="toggle-row">
            <span>自动眨眼</span>
            <input type="checkbox" id="toggleBlink" checked />
          </label>
          <label class="toggle-row">
            <span>呼吸与双马尾物理</span>
            <input type="checkbox" id="togglePhysics" checked />
          </label>
          <label class="toggle-row">
            <span>显示骨骼 / 部件调试层</span>
            <input type="checkbox" id="toggleRigOverlay" />
          </label>
        </section>

        <section class="panel-card">
          <h2>舞台背景 Stage</h2>
          <div class="bg-row" id="bgRow"></div>
        </section>

        <section class="panel-card parts-card">
          <h2>已拆解 Live2D 部件</h2>
          <div class="parts-strip" id="partsStrip"></div>
        </section>
      </aside>
    </div>
  `;
}

/**
 * Create the enhanced VTuber interactive stage mode controller.
 */
export function createVtuberMode() {
  let mounted = false;
  let mountedContainer = null;
  let activeVoicePlayer = null;
  let rafId = null;
  let bubbleTimer = null;
  let micErrorTimer = null;
  let resizeHandler = null;
  let keydownHandler = null;
  let speechToken = 0;

  function unmount() {
    mounted = false;
    speechToken += 1;

    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    if (typeof window !== "undefined") {
      if (resizeHandler) {
        window.removeEventListener("resize", resizeHandler);
      }
      if (keydownHandler) {
        window.removeEventListener("keydown", keydownHandler);
      }
    }
    resizeHandler = null;
    keydownHandler = null;

    if (bubbleTimer !== null) {
      clearTimeout(bubbleTimer);
      bubbleTimer = null;
    }
    if (micErrorTimer !== null) {
      clearTimeout(micErrorTimer);
      micErrorTimer = null;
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

    container.innerHTML = buildStageMarkup();

    const stagePanel = container.querySelector("#stagePanel");
    const titleEl = container.querySelector("#vtuberTitle");
    const statusText = container.querySelector("#statusText");
    const canvas = container.querySelector("#avatarCanvas");
    const ctx = canvas.getContext("2d");
    const speechBubble = container.querySelector("#speechBubble");
    const expressionGrid = container.querySelector("#expressionGrid");
    const voiceList = container.querySelector("#voiceList");
    const micBtn = container.querySelector("#micBtn");
    const lipMeter = container.querySelector("#lipMeter");
    const toggleTrack = container.querySelector("#toggleTrack");
    const toggleBlink = container.querySelector("#toggleBlink");
    const togglePhysics = container.querySelector("#togglePhysics");
    const toggleRigOverlay = container.querySelector("#toggleRigOverlay");
    const bgRow = container.querySelector("#bgRow");
    const partsStrip = container.querySelector("#partsStrip");

    titleEl.textContent = `${manifest.name || "Live2D 角色"} · 交互角色舞台`;
    statusText.textContent = DEFAULT_STATUS_TEXT;

    const expressionKeys = Object.keys(EXPRESSIONS);
    const exprButtons = new Map();

    const state = {
      expression: "default",
      autoExpressionUntil: 0,
      prevExpression: "default",
      targetLookX: 0,
      targetLookY: 0,
      lookX: { value: 0, velocity: 0 },
      lookY: { value: 0, velocity: 0 },
      twintailLeft: { value: 0, velocity: 0 },
      twintailRight: { value: 0, velocity: 0 },
      bounceY: { value: 0, velocity: 0 },
      patBoost: 0,
      patCombo: { count: 0, lastAt: -Infinity },
      particles: [],
      nextBlinkAt: nowMs() + 2600,
      blinkStart: -1,
      blinkDuration: 190,
      lipLevel: 0,
      trackEnabled: true,
      blinkEnabled: true,
      physicsEnabled: true,
      rigOverlay: false,
    };

    function syncExpressionButtons(activeKey) {
      for (const [key, btn] of exprButtons.entries()) {
        btn.classList.toggle("active", key === activeKey);
      }
    }

    function setManualExpression(exprKey) {
      if (!EXPRESSIONS[exprKey]) return;
      state.expression = exprKey;
      state.prevExpression = exprKey;
      state.autoExpressionUntil = 0;
      syncExpressionButtons(exprKey);
      if (statusText) {
        statusText.textContent = DEFAULT_STATUS_TEXT;
      }
    }

    function setTemporaryExpression(exprKey, untilMs) {
      if (!EXPRESSIONS[exprKey]) return;
      if (state.autoExpressionUntil <= 0) {
        state.prevExpression = state.expression;
      }
      state.expression = exprKey;
      state.autoExpressionUntil = untilMs;
      syncExpressionButtons(exprKey);
    }

    function hideBubbleAfter(delayMs, token = speechToken) {
      if (bubbleTimer !== null) {
        clearTimeout(bubbleTimer);
      }
      bubbleTimer = setTimeout(() => {
        bubbleTimer = null;
        if (mounted && token === speechToken && speechBubble) {
          speechBubble.hidden = true;
        }
      }, delayMs);
    }

    function showBubble(text, hideDelayMs = null) {
      const token = ++speechToken;
      if (!speechBubble) return token;
      if (bubbleTimer !== null) {
        clearTimeout(bubbleTimer);
        bubbleTimer = null;
      }
      speechBubble.textContent = text;
      speechBubble.hidden = false;
      if (Number.isFinite(hideDelayMs)) {
        hideBubbleAfter(hideDelayMs, token);
      }
      return token;
    }

    function spawnParticles(rx, ry, count, spreadX = 70) {
      for (let i = 0; i < count; i++) {
        state.particles.push({
          x: rx + (Math.random() - 0.5) * spreadX,
          y: ry - 15 + (Math.random() - 0.5) * 28,
          vy: -38 - Math.random() * 34,
          vx: (Math.random() - 0.5) * 28,
          life: 1.0,
          text: i % 2 === 0 ? "♥" : "✨",
        });
      }
    }

    // Populate 8 expressions with 1~8 shortcut badges
    expressionKeys.forEach((key, idx) => {
      const preset = EXPRESSIONS[key];
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = key === state.expression ? "chip active" : "chip";
      btn.dataset.expr = key;
      btn.textContent = `${idx + 1} · ${EXPRESSION_ICONS[key] || "✨"} ${preset.label}`;
      btn.addEventListener("click", () => setManualExpression(key));
      expressionGrid.appendChild(btn);
      exprButtons.set(key, btn);
    });

    // Populate voice buttons from pack.manifest.voices
    const voices = Array.isArray(manifest.voices) ? manifest.voices : [];
    if (voices.length === 0) {
      const emptyNote = doc.createElement("div");
      emptyNote.className = "empty-voices";
      emptyNote.textContent = "当前角色包未配置预设台词";
      voiceList.appendChild(emptyNote);
    } else {
      for (const voice of voices) {
        const text = voice?.text || voice?.id || "台词";
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "voice-btn";
        btn.textContent = `💬 “${text}”`;
        btn.addEventListener("click", () => {
          if (voice?.expression && EXPRESSIONS[voice.expression]) {
            setManualExpression(voice.expression);
          }
          const token = showBubble(text);
          if (voicePlayer && typeof voicePlayer.playLine === "function") {
            voicePlayer
              .playLine({
                text,
                audioSrc: voice?.audioUrl || undefined,
                speedRate: 1.0,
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
        });
        voiceList.appendChild(btn);
      }
    }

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

    // Rigging switches
    toggleTrack.addEventListener("change", (e) => {
      state.trackEnabled = e.target.checked;
    });
    toggleBlink.addEventListener("change", (e) => {
      state.blinkEnabled = e.target.checked;
    });
    togglePhysics.addEventListener("change", (e) => {
      state.physicsEnabled = e.target.checked;
    });
    toggleRigOverlay.addEventListener("change", (e) => {
      state.rigOverlay = e.target.checked;
    });

    // Background switcher
    const bgButtons = [];
    for (const bg of STAGE_BACKGROUNDS) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = bg.id === "studio" ? "bg-chip active" : "bg-chip";
      btn.dataset.bg = bg.id;
      btn.textContent = bg.label;
      btn.addEventListener("click", () => {
        stagePanel.dataset.bg = bg.id;
        for (const item of bgButtons) {
          item.classList.toggle("active", item === btn);
        }
      });
      bgRow.appendChild(btn);
      bgButtons.push(btn);
    }

    // Parts strip: render only loaded available parts from images
    for (const [partName, img] of Object.entries(images)) {
      if (!img) continue;
      const item = doc.createElement("div");
      item.className = "part-thumb";
      if (img.src) {
        const imgEl = doc.createElement("img");
        imgEl.src = img.src;
        imgEl.alt = partName;
        item.appendChild(imgEl);
      }
      const label = doc.createElement("span");
      label.textContent = partName.replace(/_/g, " ");
      item.appendChild(label);
      partsStrip.appendChild(item);
    }

    // Canvas pointer interactions
    let lastPointerX = null;

    canvas.addEventListener("pointermove", (e) => {
      const { nx, ny } = clientToRigCoords(
        e.clientX,
        e.clientY,
        canvas.getBoundingClientRect(),
        rigSize,
        PADDING_RATIO
      );
      if (state.trackEnabled) {
        state.targetLookX = nx;
        state.targetLookY = ny;
      }
      if (lastPointerX !== null && state.physicsEnabled) {
        const dx = clamp((e.clientX - lastPointerX) * 0.0025, -0.18, 0.18);
        state.twintailLeft.velocity += dx * 6.5;
        state.twintailRight.velocity += dx * 6.5;
      }
      lastPointerX = e.clientX;
    });

    canvas.addEventListener("pointerleave", () => {
      state.targetLookX = 0;
      state.targetLookY = 0;
      lastPointerX = null;
    });

    canvas.addEventListener("pointerdown", (e) => {
      const { rx, ry } = clientToRigCoords(
        e.clientX,
        e.clientY,
        canvas.getBoundingClientRect(),
        rigSize,
        PADDING_RATIO
      );
      const hit = hitTestAvatar(rig, rx, ry);
      if (hit === "none") return;

      const now = nowMs();
      if (hit === "head") {
        state.patCombo = stepPatCombo(state.patCombo, now, DEFAULT_PAT_WINDOW_MS);
        state.patBoost = 1.0;

        if (state.patCombo.triggeredSpecial) {
          state.bounceY.velocity += 180;
          setTemporaryExpression("sparkle", now + 1300);
          spawnParticles(rx, ry, 14, 100);
          showBubble("好开心~ 最喜欢主人的摸头啦！✨", 1800);
          statusText.textContent = `摸头 ${state.patCombo.count} 连击！触发星星眼惊喜 ✨`;
        } else {
          state.bounceY.velocity += 130;
          setTemporaryExpression("wink", now + 900);
          spawnParticles(rx, ry, 6, 70);
          statusText.textContent = `摸头互动中 (${state.patCombo.count}/3 连击解锁惊喜)`;
        }
        return;
      }

      // hit === "body"
      const side = rx < rigWidth / 2 ? -1 : 1;
      state.twintailLeft.velocity += side * 2.4;
      state.twintailRight.velocity += side * 2.4;
      state.bounceY.velocity -= 80;
      setTemporaryExpression("surprised", now + 850);
      statusText.textContent = "戳到了双马尾/服装，触发物理摇摆！";
    });

    // Global resize & keyboard shortcut listeners
    function resizeCanvas() {
      const dpr = win?.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    }

    function onKeyDown(e) {
      if (!mounted || e.ctrlKey || e.metaKey || e.altKey) return;
      const focused =
        isEditableElement(doc?.activeElement) || isEditableElement(e.target);
      const nextExpr = resolveVtuberShortcutKey(e.key, expressionKeys, focused);
      if (nextExpr) {
        e.preventDefault?.();
        setManualExpression(nextExpr);
      }
    }

    resizeHandler = resizeCanvas;
    keydownHandler = onKeyDown;
    win?.addEventListener("resize", resizeHandler);
    win?.addEventListener("keydown", keydownHandler);
    resizeCanvas();

    let lastTime = nowMs();
    function frame(now) {
      if (!mounted) return;

      const dt = clamp((now - lastTime) / 1000, 0, 0.05);
      lastTime = now;
      const tSec = now / 1000;

      if (state.autoExpressionUntil > 0 && now > state.autoExpressionUntil) {
        state.expression = state.prevExpression;
        state.autoExpressionUntil = 0;
        syncExpressionButtons(state.expression);
        statusText.textContent = DEFAULT_STATUS_TEXT;
      }

      // Blink scheduler
      let blinkProgress = -1;
      if (state.blinkEnabled) {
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
      }

      // Lip-sync level
      const targetLip = voicePlayer ? voicePlayer.sampleLipLevel(now) : 0;
      state.lipLevel = lerp(state.lipLevel, targetLip, 0.35);
      lipMeter.style.width = `${Math.round(state.lipLevel * 100)}%`;

      // Spring physics step
      const tx = state.trackEnabled ? state.targetLookX : 0;
      const ty = state.trackEnabled ? state.targetLookY : 0;
      state.lookX = stepSpring(state.lookX, tx, dt, 110, 15);
      state.lookY = stepSpring(state.lookY, ty, dt, 110, 15);

      const hairTarget = state.physicsEnabled ? -state.lookX.value * 0.08 : 0;
      state.twintailLeft = stepSpring(state.twintailLeft, hairTarget, dt, 75, 7.5);
      state.twintailRight = stepSpring(state.twintailRight, hairTarget, dt, 75, 7.5);
      state.bounceY = stepSpring(state.bounceY, 0, dt, 160, 12);
      state.patBoost = Math.max(0, state.patBoost - dt * 0.75);

      const expr = resolveExpressionState({
        expression: state.expression,
        lipLevel: state.lipLevel,
        blinkProgress,
        autoBlink: state.blinkEnabled,
        patBoost: state.patBoost,
      });

      const xform = computeLayerTransforms({
        time: tSec,
        lookX: state.lookX.value,
        lookY: state.lookY.value,
        twintailLeftAngle: state.twintailLeft.value,
        twintailRightAngle: state.twintailRight.value,
        bounceY: state.bounceY.value,
        breathingEnabled: state.physicsEnabled,
      });

      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        renderAvatarFrame(ctx, {
          images,
          rig,
          state,
          xform,
          expr,
          dt,
          showShadow: true,
          showRigOverlay: state.rigOverlay,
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
