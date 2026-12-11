import {
  EXPRESSIONS,
  clamp,
  computeLayerTransforms,
  computeMemeLayout,
  resolveExpressionState,
} from "../rig.js";
import { renderAvatarFrame } from "../core/avatar-renderer.js";
import { exportCanvasPng, recordCanvasLoop } from "../core/exporter.js";

const MEME_SIZE = 512;
const PADDING_RATIO = 0.9;
const DEFAULT_SOLID_COLOR = "#1f2235";
const DEFAULT_RADIAL_COLOR = "#2a1626";

const OVERLAY_OPTIONS = [
  { id: "auto", label: "随表情自动" },
  { id: "none", label: "无贴纸" },
  { id: "sparkle", label: "星星高光 ✨" },
  { id: "anger", label: "怒气符号 💢" },
  { id: "sweat", label: "流汗 💧" },
];

const BACKGROUND_OPTIONS = [
  { id: "transparent", label: "透明贴纸" },
  { id: "solid", label: "纯色背景" },
  { id: "radial", label: "漫画放射线" },
];

/**
 * Resolve meme canvas background rendering specification without touching DOM.
 */
export function resolveMemeBackgroundSpec(bgType = "transparent", customColor) {
  const safeColor =
    typeof customColor === "string" && customColor.trim() ? customColor.trim() : "";

  if (bgType === "transparent") {
    return {
      type: "transparent",
      clearOnly: true,
      color: null,
    };
  }

  if (bgType === "radial") {
    return {
      type: "radial",
      clearOnly: false,
      color: safeColor || DEFAULT_RADIAL_COLOR,
      rayColor: "rgba(255, 255, 255, 0.14)",
      rayCount: 16,
    };
  }

  return {
    type: "solid",
    clearOnly: false,
    color: safeColor || DEFAULT_SOLID_COLOR,
  };
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function drawMemeBackground(ctx, spec, size, timeSec) {
  ctx.clearRect(0, 0, size, size);
  if (!spec || spec.clearOnly) return;

  ctx.save();
  ctx.fillStyle = spec.color;
  ctx.fillRect(0, 0, size, size);

  if (spec.type === "radial") {
    const cx = size / 2;
    const cy = size * 0.48;
    const radius = size * 0.85;
    const count = spec.rayCount || 16;
    const step = (Math.PI * 2) / count;
    const halfWedge = step * 0.28;
    const spin = timeSec * 0.12;

    ctx.fillStyle = spec.rayColor || "rgba(255, 255, 255, 0.14)";
    for (let i = 0; i < count; i++) {
      const angle = spin + i * step;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(
        cx + Math.cos(angle - halfWedge) * radius,
        cy + Math.sin(angle - halfWedge) * radius
      );
      ctx.lineTo(
        cx + Math.cos(angle + halfWedge) * radius,
        cy + Math.sin(angle + halfWedge) * radius
      );
      ctx.closePath();
      ctx.fill();
    }
  }

  ctx.restore();
}

function drawMemeCaptions(ctx, topText, bottomText, size) {
  const hasTop = Boolean(String(topText ?? "").trim());
  const hasBottom = Boolean(String(bottomText ?? "").trim());
  if (!hasTop && !hasBottom) return;

  const layout = computeMemeLayout({ topText, bottomText, size });
  const lineHeight = layout.fontSize * 1.15;

  ctx.save();
  ctx.font = `900 ${layout.fontSize}px "Impact", "PingFang SC", "Microsoft YaHei", sans-serif`;
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  ctx.miterLimit = 2;
  ctx.lineWidth = Math.max(4, Math.round(layout.fontSize * 0.18));
  ctx.strokeStyle = "#111118";
  ctx.fillStyle = "#ffffff";

  if (layout.topLines.length > 0) {
    ctx.textBaseline = "top";
    layout.topLines.forEach((line, idx) => {
      const y = layout.padding + idx * lineHeight;
      ctx.strokeText(line, size / 2, y, layout.maxWidth);
      ctx.fillText(line, size / 2, y, layout.maxWidth);
    });
  }

  if (layout.bottomLines.length > 0) {
    ctx.textBaseline = "bottom";
    const total = layout.bottomLines.length;
    layout.bottomLines.forEach((line, idx) => {
      const y = size - layout.padding - (total - 1 - idx) * lineHeight;
      ctx.strokeText(line, size / 2, y, layout.maxWidth);
      ctx.fillText(line, size / 2, y, layout.maxWidth);
    });
  }

  ctx.restore();
}

function buildMemeMarkup() {
  return `
    <div class="app-shell meme-shell">
      <main class="stage-panel meme-stage" id="memeStagePanel" data-bg="grid">
        <header class="stage-header">
          <div class="brand">
            <span class="badge">MEME STUDIO</span>
            <h1 id="memeTitle"></h1>
          </div>
          <div class="status-pill" id="memeStatusPill">
            <span class="dot"></span>
            <span id="memeStatusText"></span>
          </div>
        </header>

        <div class="canvas-wrap meme-canvas-wrap">
          <canvas id="memeCanvas" class="meme-canvas" width="512" height="512" aria-label="512x512 表情包与透明贴纸画布"></canvas>
        </div>

        <footer class="stage-hint">
          <span>🖼️ 固定 512×512 贴纸画布</span>
          <span>✨ 透明模式下画布保持 Alpha 通道可直出贴纸</span>
          <span>🎬 支持录制 2 秒呼吸摇摆动态 WebM</span>
        </footer>
      </main>

      <aside class="control-panel">
        <section class="panel-card">
          <h2>表情预设 Expressions</h2>
          <div class="btn-grid" id="memeExprGrid"></div>
        </section>

        <section class="panel-card">
          <h2>姿态与表情微调 Pose &amp; Face</h2>
          <div class="slider-group">
            <label class="slider-row">
              <span>水平朝向 lookX <strong id="lookXVal">0.00</strong></span>
              <input type="range" id="lookXInput" min="-1" max="1" step="0.05" value="0" />
            </label>
            <label class="slider-row">
              <span>垂直朝向 lookY <strong id="lookYVal">0.00</strong></span>
              <input type="range" id="lookYInput" min="-1" max="1" step="0.05" value="0" />
            </label>
            <label class="slider-row">
              <span>张嘴幅度 lipLevel <strong id="lipVal">0.00</strong></span>
              <input type="range" id="lipInput" min="0" max="1" step="0.05" value="0" />
            </label>
            <label class="slider-row">
              <span>脸红强度 patBoost <strong id="patVal">0.00</strong></span>
              <input type="range" id="patInput" min="0" max="1" step="0.05" value="0" />
            </label>
            <label class="slider-row">
              <span>贴纸特效覆盖</span>
              <select id="overlaySelect" class="select-input"></select>
            </label>
          </div>
        </section>

        <section class="panel-card">
          <h2>上下配文 Captions</h2>
          <div class="input-stack">
            <input type="text" id="topTextInput" class="text-input" placeholder="顶部配文（如：早安，打工人！）" maxlength="60" />
            <input type="text" id="bottomTextInput" class="text-input" placeholder="底部配文（如：今天也要加油哦）" maxlength="60" />
          </div>
        </section>

        <section class="panel-card">
          <h2>背景风格 Background</h2>
          <div class="bg-row" id="memeBgRow"></div>
          <label class="color-row" id="memeColorRow" hidden>
            <span>自定义背景色</span>
            <input type="color" id="memeColorInput" value="#1f2235" />
          </label>
        </section>

        <section class="panel-card">
          <h2>导出贴纸与动图 Export</h2>
          <div class="export-actions">
            <button type="button" class="mic-btn" id="exportPngBtn">🖼️ 导出透明 PNG</button>
            <button type="button" class="mic-btn" id="exportWebmBtn">🎬 导出 2s 动图 WebM</button>
          </div>
          <p class="export-note" id="exportFeedback" role="status"></p>
        </section>
      </aside>
    </div>
  `;
}

/**
 * Create Gameplay 7: Meme & Transparent Sticker Generator mode controller.
 */
export function createMemeMode() {
  let mounted = false;
  let mountedContainer = null;
  let activeVoicePlayer = null;
  let rafId = null;

  function unmount() {
    mounted = false;

    if (rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
      rafId = null;
    }

    activeVoicePlayer?.stopAll?.();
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
    mounted = true;
    mountedContainer = container;

    const pack = context?.pack || {};
    const manifest = pack.manifest || {};
    const packId = manifest.id || "avatar";
    const rig = pack.rig || {};
    const images = pack.images || {};
    activeVoicePlayer = context?.voicePlayer || null;

    container.innerHTML = buildMemeMarkup();

    const stagePanel = container.querySelector("#memeStagePanel");
    const titleEl = container.querySelector("#memeTitle");
    const statusText = container.querySelector("#memeStatusText");
    const canvas = container.querySelector("#memeCanvas");
    const ctx = canvas.getContext("2d");
    const exprGrid = container.querySelector("#memeExprGrid");
    const lookXInput = container.querySelector("#lookXInput");
    const lookYInput = container.querySelector("#lookYInput");
    const lipInput = container.querySelector("#lipInput");
    const patInput = container.querySelector("#patInput");
    const lookXVal = container.querySelector("#lookXVal");
    const lookYVal = container.querySelector("#lookYVal");
    const lipVal = container.querySelector("#lipVal");
    const patVal = container.querySelector("#patVal");
    const overlaySelect = container.querySelector("#overlaySelect");
    const topTextInput = container.querySelector("#topTextInput");
    const bottomTextInput = container.querySelector("#bottomTextInput");
    const bgRow = container.querySelector("#memeBgRow");
    const colorRow = container.querySelector("#memeColorRow");
    const colorInput = container.querySelector("#memeColorInput");
    const exportPngBtn = container.querySelector("#exportPngBtn");
    const exportWebmBtn = container.querySelector("#exportWebmBtn");
    const exportFeedback = container.querySelector("#exportFeedback");

    canvas.width = MEME_SIZE;
    canvas.height = MEME_SIZE;

    titleEl.textContent = `${manifest.name || "Live2D 角色"} · 表情包生成器`;
    statusText.textContent = "512×512 透明贴纸实时预览中";

    const state = {
      expression: "happy",
      lookX: 0,
      lookY: 0,
      lipLevel: 0,
      patBoost: 0,
      overlayOverride: "auto",
      topText: "",
      bottomText: "",
      bgType: "transparent",
      customColor: DEFAULT_SOLID_COLOR,
      nextBlinkAt: nowMs() + 2600,
      blinkStart: -1,
      blinkDuration: 180,
      isExporting: false,
    };

    const exprButtons = new Map();
    for (const [key, preset] of Object.entries(EXPRESSIONS)) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = key === state.expression ? "chip active" : "chip";
      btn.dataset.expr = key;
      btn.textContent = preset.label || key;
      btn.addEventListener("click", () => {
        state.expression = key;
        for (const [k, b] of exprButtons.entries()) {
          b.classList.toggle("active", k === key);
        }
        renderMemeFrame(nowMs());
      });
      exprGrid.appendChild(btn);
      exprButtons.set(key, btn);
    }

    for (const opt of OVERLAY_OPTIONS) {
      const optionEl = doc.createElement("option");
      optionEl.value = opt.id;
      optionEl.textContent = opt.label;
      overlaySelect.appendChild(optionEl);
    }
    overlaySelect.value = state.overlayOverride;
    overlaySelect.addEventListener("change", (e) => {
      state.overlayOverride = e.target.value;
      renderMemeFrame(nowMs());
    });

    function wireSlider(inputEl, valEl, key) {
      inputEl.addEventListener("input", (e) => {
        const num = Number(e.target.value);
        state[key] = Number.isFinite(num) ? num : 0;
        valEl.textContent = state[key].toFixed(2);
        renderMemeFrame(nowMs());
      });
    }

    wireSlider(lookXInput, lookXVal, "lookX");
    wireSlider(lookYInput, lookYVal, "lookY");
    wireSlider(lipInput, lipVal, "lipLevel");
    wireSlider(patInput, patVal, "patBoost");

    topTextInput.addEventListener("input", (e) => {
      state.topText = e.target.value;
      renderMemeFrame(nowMs());
    });
    bottomTextInput.addEventListener("input", (e) => {
      state.bottomText = e.target.value;
      renderMemeFrame(nowMs());
    });

    const bgButtons = [];
    function syncBackgroundUi() {
      const spec = resolveMemeBackgroundSpec(state.bgType, state.customColor);
      stagePanel.dataset.bg = spec.clearOnly ? "grid" : "studio";
      colorRow.hidden = spec.clearOnly;
      for (const btn of bgButtons) {
        btn.classList.toggle("active", btn.dataset.bg === state.bgType);
      }
      if (spec.type === "radial" && colorInput.value === DEFAULT_SOLID_COLOR) {
        colorInput.value = DEFAULT_RADIAL_COLOR;
        state.customColor = DEFAULT_RADIAL_COLOR;
      } else if (spec.type === "solid" && colorInput.value === DEFAULT_RADIAL_COLOR) {
        colorInput.value = DEFAULT_SOLID_COLOR;
        state.customColor = DEFAULT_SOLID_COLOR;
      }
    }

    for (const bg of BACKGROUND_OPTIONS) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = bg.id === state.bgType ? "bg-chip active" : "bg-chip";
      btn.dataset.bg = bg.id;
      btn.textContent = bg.label;
      btn.addEventListener("click", () => {
        state.bgType = bg.id;
        syncBackgroundUi();
        renderMemeFrame(nowMs());
      });
      bgRow.appendChild(btn);
      bgButtons.push(btn);
    }

    colorInput.addEventListener("input", (e) => {
      state.customColor = e.target.value;
      renderMemeFrame(nowMs());
    });

    syncBackgroundUi();

    function renderMemeFrame(now, { forceTransparent = false } = {}) {
      if (!ctx) return;
      const tSec = now / 1000;

      let blinkProgress = -1;
      if (state.blinkStart < 0 && now >= state.nextBlinkAt) {
        state.blinkStart = now;
      }
      if (state.blinkStart >= 0) {
        blinkProgress = (now - state.blinkStart) / state.blinkDuration;
        if (blinkProgress >= 1) {
          state.blinkStart = -1;
          blinkProgress = -1;
          state.nextBlinkAt = now + 2400 + Math.random() * 2400;
        }
      }

      const spec = forceTransparent
        ? resolveMemeBackgroundSpec("transparent")
        : resolveMemeBackgroundSpec(state.bgType, state.customColor);

      drawMemeBackground(ctx, spec, MEME_SIZE, tSec);

      const expr = resolveExpressionState({
        expression: state.expression,
        lipLevel: state.lipLevel,
        blinkProgress,
        autoBlink: true,
        patBoost: state.patBoost,
      });

      if (state.overlayOverride !== "auto") {
        expr.overlayEffect =
          state.overlayOverride === "none" ? null : state.overlayOverride;
      }

      const xform = computeLayerTransforms({
        time: tSec,
        lookX: clamp(state.lookX, -1, 1),
        lookY: clamp(state.lookY, -1, 1),
        twintailLeftAngle: Math.sin(tSec * 2.1) * 0.04,
        twintailRightAngle: -Math.sin(tSec * 2.1) * 0.04,
        bounceY: 0,
        breathingEnabled: true,
      });

      renderAvatarFrame(ctx, {
        images,
        rig,
        state: {},
        xform,
        expr,
        dt: 0.016,
        showShadow: !spec.clearOnly,
        showRigOverlay: false,
        paddingRatio: PADDING_RATIO,
      });

      drawMemeCaptions(ctx, state.topText, state.bottomText, MEME_SIZE);
    }

    function setExportBusy(busy, message = "") {
      state.isExporting = busy;
      exportPngBtn.disabled = busy;
      exportWebmBtn.disabled = busy;
      if (message) {
        exportFeedback.textContent = message;
        statusText.textContent = message;
      }
    }

    exportPngBtn.addEventListener("click", async () => {
      if (state.isExporting) return;
      setExportBusy(true, "⏳ 正在导出透明 PNG...");
      try {
        // Clear to alpha-transparent canvas and redraw before snapshotting PNG.
        renderMemeFrame(nowMs(), { forceTransparent: true });
        await exportCanvasPng(canvas, `${packId}-sticker.png`);
        if (!mounted) return;
        exportFeedback.textContent = `✅ 已导出 ${packId}-sticker.png`;
        statusText.textContent = "512×512 透明 PNG 导出完成";
      } catch (err) {
        if (!mounted) return;
        const msg = err?.message || "导出 PNG 失败，请稍后重试。";
        exportFeedback.textContent = `⚠️ ${msg}`;
        statusText.textContent = "导出失败";
      } finally {
        if (mounted) {
          setExportBusy(false);
          renderMemeFrame(nowMs());
        }
      }
    });

    exportWebmBtn.addEventListener("click", async () => {
      if (state.isExporting) return;
      setExportBusy(true, "🎬 正在录制 2s 动图 WebM...");
      exportWebmBtn.textContent = "⏳ 录制中 (2s)...";
      try {
        const res = await recordCanvasLoop({
          canvas,
          durationMs: 2000,
          fps: 30,
          filename: `${packId}-meme.webm`,
        });
        if (res?.url) {
          const timer = setTimeout(() => {
            globalThis.URL?.revokeObjectURL?.(res.url);
          }, 1000);
          timer?.unref?.();
        }
        if (!mounted) return;
        exportFeedback.textContent = `✅ 已导出 ${packId}-meme.webm`;
        statusText.textContent = "2s 动图 WebM 导出完成";
      } catch (err) {
        if (!mounted) return;
        const msg = err?.message || "录制 WebM 失败，当前浏览器可能不支持 MediaRecorder。";
        exportFeedback.textContent = `⚠️ ${msg}`;
        statusText.textContent = "录制失败";
      } finally {
        if (mounted) {
          exportWebmBtn.textContent = "🎬 导出 2s 动图 WebM";
          setExportBusy(false);
        }
      }
    });

    function frame(now) {
      if (!mounted) return;
      renderMemeFrame(now);
      if (mounted && typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(frame);
      }
    }

    renderMemeFrame(nowMs());
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(frame);
    }
  }

  return { mount, unmount };
}
