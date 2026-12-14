import {
  EXPRESSIONS,
  clamp,
  lerp,
  stepSpring,
  computeLayerTransforms,
  resolveExpressionState,
} from "../rig.js";
import { renderAvatarFrame } from "../core/avatar-renderer.js";

const COMIC_BG_THEMES = Object.freeze({
  crimson: { top: "#381528", bottom: "#120a14", dot: "rgba(255, 107, 139, 0.14)" },
  midnight: { top: "#182038", bottom: "#0b0e18", dot: "rgba(110, 231, 255, 0.12)" },
  warm: { top: "#352116", bottom: "#140d0a", dot: "rgba(255, 209, 102, 0.14)" },
});

/**
 * Build a 4-panel default motion-comic script from a CharacterPack.
 */
export function buildDefaultComicScript(pack) {
  const manifest = pack?.manifest && typeof pack.manifest === "object" ? pack.manifest : {};
  const charName =
    typeof manifest.name === "string" && manifest.name.trim()
      ? manifest.name.trim()
      : "Live2D 角色";
  const voices = Array.isArray(manifest.voices) ? manifest.voices : [];
  const v0 = voices[0] || {};
  const v1 = voices[1] || {};
  const v2 = voices[2] || {};

  return [
    {
      id: "panel-1",
      title: "第 1 格 · 初次问候",
      durationMs: 3600,
      bgTheme: "crimson",
      expression: v0.expression || "happy",
      zoomStart: 1.0,
      zoomEnd: 1.08,
      panX: 0,
      panY: 0,
      lookX: 0.15,
      lookY: -0.05,
      speaker: charName,
      text: v0.text || "欢迎回来，主人！今天过得怎么样？",
      voiceId: v0.id || null,
    },
    {
      id: "panel-2",
      title: "第 2 格 · 近景凝视",
      durationMs: 3600,
      bgTheme: "midnight",
      expression: v1.expression || "shy",
      zoomStart: 1.12,
      zoomEnd: 1.24,
      panX: -12,
      panY: 22,
      lookX: -0.35,
      lookY: 0.1,
      speaker: charName,
      text: v1.text || "那个…请不要一直盯着我看啦，会害羞的。",
      voiceId: v1.id || null,
    },
    {
      id: "panel-3",
      title: "第 3 格 · 茶会邀请",
      durationMs: 3600,
      bgTheme: "warm",
      expression: v2.expression || "default",
      zoomStart: 1.04,
      zoomEnd: 1.12,
      panX: 10,
      panY: 8,
      lookX: 0.25,
      lookY: 0,
      speaker: charName,
      text: v2.text || "要来一杯红茶吗？随时为你准备好了哦！",
      voiceId: v2.id || null,
    },
    {
      id: "panel-4",
      title: "第 4 格 · 闪耀尾声",
      durationMs: 3200,
      bgTheme: "crimson",
      expression: "sparkle",
      zoomStart: 1.06,
      zoomEnd: 1.0,
      panX: 0,
      panY: 0,
      lookX: 0,
      lookY: -0.08,
      speaker: charName,
      text: "今天的茶会时光，也请多多关照啦 ✨",
      voiceId: null,
    },
  ];
}

/**
 * Interpolate camera zoom and pan transform for a comic panel at progress [0, 1].
 */
export function computeComicPanelTransform(panel = {}, progress = 0) {
  const t = clamp(Number.isFinite(progress) ? progress : 0, 0, 1);
  // Smoothstep easing
  const eased = t * t * (3 - 2 * t);
  const z0 = Number.isFinite(panel.zoomStart) ? panel.zoomStart : 1.0;
  const z1 = Number.isFinite(panel.zoomEnd) ? panel.zoomEnd : 1.08;
  const px = Number.isFinite(panel.panX) ? panel.panX : 0;
  const py = Number.isFinite(panel.panY) ? panel.panY : 0;

  return {
    scale: Number(lerp(z0, z1, eased).toFixed(4)),
    offsetX: Number((px * eased).toFixed(2)),
    offsetY: Number((py * eased).toFixed(2)),
  };
}

/**
 * Advance motion-comic playback timeline by `dtMs`.
 */
export function stepComicPlayback(
  prevState = { panelIndex: 0, elapsedMs: 0, playing: true, loop: true },
  dtMs = 0,
  panels = []
) {
  const total = Array.isArray(panels) ? panels.length : 0;
  if (total === 0) {
    return {
      state: { ...prevState, panelIndex: 0, elapsedMs: 0, playing: false },
      panelProgress: 0,
      changedPanel: false,
      finished: true,
    };
  }

  let panelIndex = clamp(Math.floor(prevState.panelIndex || 0), 0, total - 1);
  let elapsedMs = Math.max(0, prevState.elapsedMs || 0);
  let playing = Boolean(prevState.playing);
  const loop = Boolean(prevState.loop);
  let changedPanel = false;
  let finished = false;

  const safeDt = Math.max(0, Number.isFinite(dtMs) ? dtMs : 0);
  if (playing) {
    elapsedMs += safeDt;
    const currentDur = Math.max(800, panels[panelIndex]?.durationMs || 3200);
    if (elapsedMs >= currentDur) {
      if (panelIndex + 1 < total) {
        panelIndex += 1;
        elapsedMs = 0;
        changedPanel = true;
      } else if (loop) {
        panelIndex = 0;
        elapsedMs = 0;
        changedPanel = true;
      } else {
        elapsedMs = currentDur;
        playing = false;
        finished = true;
      }
    }
  }

  const activeDur = Math.max(800, panels[panelIndex]?.durationMs || 3200);
  const panelProgress = clamp(elapsedMs / activeDur, 0, 1);

  return {
    state: { panelIndex, elapsedMs, playing, loop },
    panelProgress,
    changedPanel,
    finished,
  };
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function drawComicFrame({ ctx, panel, progress, pack, images, avatarState, xform, expr, dt }) {
  const width = ctx.canvas.width;
  const height = ctx.canvas.height;
  ctx.clearRect(0, 0, width, height);

  const theme = COMIC_BG_THEMES[panel.bgTheme] || COMIC_BG_THEMES.crimson;
  const cam = computeComicPanelTransform(panel, progress);

  // 1. Comic backdrop + halftone dots
  const grad = ctx.createLinearGradient(0, 0, 0, height);
  grad.addColorStop(0, theme.top);
  grad.addColorStop(1, theme.bottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.fillStyle = theme.dot;
  for (let y = 18; y < height; y += 28) {
    for (let x = 18; x < width; x += 28) {
      ctx.beginPath();
      ctx.arc(x, y, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();

  // 2. Camera-transformed Live2D Avatar (clipped inside manga frame)
  ctx.save();
  ctx.beginPath();
  ctx.rect(12, 12, width - 24, height - 24);
  ctx.clip();
  ctx.translate(width / 2 + cam.offsetX, height * 0.3 + cam.offsetY);
  ctx.scale(cam.scale, cam.scale);
  ctx.translate(-width / 2, -height * 0.3);
  renderAvatarFrame(ctx, {
    images,
    rig: pack.rig,
    state: avatarState,
    xform,
    expr,
    dt,
    showShadow: false,
    showRigOverlay: false,
    paddingRatio: 0.8,
  });
  ctx.restore();

  // 3. Manga frame border
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 10, width - 20, height - 20);
  ctx.restore();

  // 4. Dialogue caption box at bottom
  const boxH = 104;
  const boxY = height - boxH - 22;
  ctx.save();
  ctx.fillStyle = "rgba(12, 12, 20, 0.9)";
  ctx.strokeStyle = "rgba(255, 107, 139, 0.75)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(26, boxY, width - 52, boxH, 14);
  ctx.fill();
  ctx.stroke();

  // Speaker tag
  ctx.fillStyle = "#ff6b8b";
  ctx.beginPath();
  ctx.roundRect(42, boxY - 14, 150, 26, 999);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = '700 13px "Inter", "PingFang SC", sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(panel.speaker || "角色", 117, boxY - 1, 136);

  // Dialogue text
  ctx.fillStyle = "#f4f1f4";
  ctx.font = '600 18px "Inter", "PingFang SC", sans-serif';
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(panel.text || "", 46, boxY + 26, width - 92);

  // Progress bar at bottom of dialogue box
  ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
  ctx.fillRect(46, boxY + boxH - 16, width - 92, 4);
  ctx.fillStyle = "#ffd166";
  ctx.fillRect(46, boxY + boxH - 16, (width - 92) * progress, 4);
  ctx.restore();
}

function buildComicMarkup() {
  return `
    <div class="app-shell comic-shell">
      <main class="stage-panel comic-stage" data-bg="studio">
        <header class="stage-header">
          <div class="brand">
            <span class="badge">MOTION COMIC</span>
            <h1 id="comicTitle"></h1>
          </div>
          <div class="status-pill">
            <span class="dot"></span>
            <span id="comicPanelStatus">第 1 / 4 格</span>
          </div>
        </header>

        <div class="comic-canvas-wrap">
          <canvas id="comicCanvas" width="660" height="540"></canvas>
        </div>

        <div class="comic-strip" id="comicStrip"></div>
      </main>

      <aside class="control-panel">
        <section class="panel-section">
          <h2>播放控制</h2>
          <div class="comic-transport">
            <button type="button" class="chip" id="comicPrevBtn">⏮ 上一格</button>
            <button type="button" class="action-btn primary" id="comicPlayBtn">⏸ 暂停</button>
            <button type="button" class="chip" id="comicNextBtn">下一格 ⏭</button>
          </div>
          <label class="toggle-row">
            <span>自动触发章节配音</span>
            <input type="checkbox" id="comicAutoVoiceToggle" checked />
          </label>
          <label class="toggle-row">
            <span>循环播放全篇</span>
            <input type="checkbox" id="comicLoopToggle" checked />
          </label>
        </section>

        <section class="panel-section">
          <h2>编辑当前分镜</h2>
          <div class="input-stack">
            <label class="slider-row">
              <span><span>台词文本</span></span>
              <textarea class="text-input" id="comicTextInput" rows="3" maxlength="100"></textarea>
            </label>
            <label class="slider-row">
              <span><span>角色表情</span></span>
              <select class="select-input" id="comicExprSelect"></select>
            </label>
            <label class="slider-row">
              <span><span>背景氛围</span></span>
              <select class="select-input" id="comicBgSelect">
                <option value="crimson">绯红茶室</option>
                <option value="midnight">星夜蓝调</option>
                <option value="warm">暖阳午后</option>
              </select>
            </label>
          </div>
        </section>
      </aside>
    </div>
  `;
}

export function createComicMode() {
  let mounted = false;
  let rafId = null;
  let lastTime = 0;
  let cleanups = [];
  let hostContainer = null;
  let activeVoicePlayer = null;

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

      container.innerHTML = buildComicMarkup();

      const panels = buildDefaultComicScript(pack);
      let playback = { panelIndex: 0, elapsedMs: 0, playing: true, loop: true };
      let autoVoice = true;

      const titleEl = container.querySelector("#comicTitle");
      const statusEl = container.querySelector("#comicPanelStatus");
      const canvas = container.querySelector("#comicCanvas");
      const ctx = canvas?.getContext?.("2d");
      const stripEl = container.querySelector("#comicStrip");

      const prevBtn = container.querySelector("#comicPrevBtn");
      const playBtn = container.querySelector("#comicPlayBtn");
      const nextBtn = container.querySelector("#comicNextBtn");
      const autoVoiceToggle = container.querySelector("#comicAutoVoiceToggle");
      const loopToggle = container.querySelector("#comicLoopToggle");
      const textInput = container.querySelector("#comicTextInput");
      const exprSelect = container.querySelector("#comicExprSelect");
      const bgSelect = container.querySelector("#comicBgSelect");

      if (titleEl) titleEl.textContent = `${pack?.manifest?.name || "Live2D 角色"} · 动态漫画`;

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

      const playCurrentPanelVoice = () => {
        if (!autoVoice || !activeVoicePlayer) return;
        const panel = panels[playback.panelIndex];
        if (!panel) return;
        const voice = (pack.manifest?.voices || []).find((v) => v.id === panel.voiceId);
        activeVoicePlayer.playLine?.({
          text: panel.text,
          audioSrc: voice?.audioUrl || undefined,
          speedRate: 1.0,
        });
      };

      const syncPanelControls = () => {
        const panel = panels[playback.panelIndex];
        if (!panel) return;
        if (statusEl) statusEl.textContent = `第 ${playback.panelIndex + 1} / ${panels.length} 格`;
        if (textInput) textInput.value = panel.text || "";
        if (exprSelect) exprSelect.value = panel.expression || "default";
        if (bgSelect) bgSelect.value = panel.bgTheme || "crimson";
        if (playBtn) playBtn.textContent = playback.playing ? "⏸ 暂停" : "▶ 播放";
        if (stripEl) {
          for (const el of stripEl.querySelectorAll(".comic-strip-btn")) {
            el.classList.toggle("active", Number(el.dataset.idx) === playback.panelIndex);
          }
        }
      };

      const jumpToPanel = (idx, triggerVoice = true) => {
        playback = {
          ...playback,
          panelIndex: clamp(idx, 0, panels.length - 1),
          elapsedMs: 0,
        };
        syncPanelControls();
        if (triggerVoice) playCurrentPanelVoice();
      };

      if (stripEl) {
        panels.forEach((p, idx) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `chip comic-strip-btn${idx === 0 ? " active" : ""}`;
          btn.dataset.idx = String(idx);
          btn.textContent = p.title;
          addListener(btn, "click", () => jumpToPanel(idx, true));
          stripEl.appendChild(btn);
        });
      }

      addListener(prevBtn, "click", () => {
        jumpToPanel((playback.panelIndex - 1 + panels.length) % panels.length, true);
      });
      addListener(nextBtn, "click", () => {
        jumpToPanel((playback.panelIndex + 1) % panels.length, true);
      });
      addListener(playBtn, "click", () => {
        playback = { ...playback, playing: !playback.playing };
        syncPanelControls();
      });
      addListener(autoVoiceToggle, "change", () => {
        autoVoice = Boolean(autoVoiceToggle.checked);
      });
      addListener(loopToggle, "change", () => {
        playback = { ...playback, loop: Boolean(loopToggle.checked) };
      });
      addListener(textInput, "input", () => {
        const panel = panels[playback.panelIndex];
        if (panel) panel.text = textInput.value;
      });
      addListener(exprSelect, "change", () => {
        const panel = panels[playback.panelIndex];
        if (panel) panel.expression = exprSelect.value;
      });
      addListener(bgSelect, "change", () => {
        const panel = panels[playback.panelIndex];
        if (panel) panel.bgTheme = bgSelect.value;
      });

      syncPanelControls();
      playCurrentPanelVoice();
      lastTime = nowMs();

      const tick = (now) => {
        if (!mounted) return;
        const dtMs = clamp(now - lastTime, 1, 50);
        const dt = dtMs / 1000;
        lastTime = now;
        const timeSec = now / 1000;

        const step = stepComicPlayback(playback, dtMs, panels);
        playback = step.state;
        if (step.changedPanel) {
          syncPanelControls();
          playCurrentPanelVoice();
        } else if (step.finished) {
          syncPanelControls();
        }

        const activePanel = panels[playback.panelIndex] || panels[0];
        avatarState.lookX = stepSpring(avatarState.lookX, activePanel.lookX || 0, dt, 90, 14);
        avatarState.lookY = stepSpring(avatarState.lookY, activePanel.lookY || 0, dt, 90, 14);
        const hairTarget = -avatarState.lookX.value * 0.08;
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

        const lipSample = activeVoicePlayer?.sampleLipLevel?.(now) ?? 0;
        avatarState.lipLevel = lerp(avatarState.lipLevel, lipSample, 1 - Math.exp(-20 * dt));

        if (ctx) {
          const expr = resolveExpressionState({
            expression: activePanel.expression || "default",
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
          drawComicFrame({
            ctx,
            panel: activePanel,
            progress: step.panelProgress,
            pack,
            images,
            avatarState,
            xform,
            expr,
            dt,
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