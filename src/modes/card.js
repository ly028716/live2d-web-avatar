import {
  EXPRESSIONS,
  clamp,
  lerp,
  stepSpring,
  computeLayerTransforms,
  resolveExpressionState,
} from "../rig.js";
import { renderAvatarFrame } from "../core/avatar-renderer.js";
import { exportCanvasPng } from "../core/exporter.js";

export const RARITY_THEMES = Object.freeze({
  R: Object.freeze({
    id: "R",
    label: "R · 典藏银",
    borderGradient: "linear-gradient(135deg, #94a3b8 0%, #e2e8f0 48%, #64748b 100%)",
    borderStart: "#94a3b8",
    borderEnd: "#cbd5e1",
    badgeBg: "rgba(148, 163, 184, 0.25)",
    badgeText: "#e2e8f0",
    bgTop: "#171c2b",
    bgBottom: "#0e121c",
    glowColor: "rgba(148, 163, 184, 0.28)",
    holoOpacity: 0.26,
  }),
  SR: Object.freeze({
    id: "SR",
    label: "SR · 幻紫金",
    borderGradient: "linear-gradient(135deg, #a855f7 0%, #f472b6 50%, #facc15 100%)",
    borderStart: "#a855f7",
    borderEnd: "#facc15",
    badgeBg: "rgba(168, 85, 247, 0.28)",
    badgeText: "#f3e8ff",
    bgTop: "#241638",
    bgBottom: "#120d1e",
    glowColor: "rgba(168, 85, 247, 0.34)",
    holoOpacity: 0.42,
  }),
  SSR: Object.freeze({
    id: "SSR",
    label: "SSR · 绯红金",
    borderGradient: "linear-gradient(135deg, #ff6b8b 0%, #ffd166 50%, #ff8fab 100%)",
    borderStart: "#ff6b8b",
    borderEnd: "#ffd166",
    badgeBg: "rgba(255, 209, 102, 0.24)",
    badgeText: "#ffe9a3",
    bgTop: "#321426",
    bgBottom: "#130b14",
    glowColor: "rgba(255, 107, 139, 0.42)",
    holoOpacity: 0.56,
  }),
});

const DEFAULT_STATS = Object.freeze({ charm: 90, elegance: 88, wit: 85 });

function clampStat(value, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return clamp(Math.round(num), 0, 100);
}

/**
 * Normalize card metadata from a CharacterPack with safe defaults.
 */
export function normalizeCardConfig(pack) {
  const manifest = pack?.manifest && typeof pack.manifest === "object" ? pack.manifest : {};
  const rawCard = manifest.card && typeof manifest.card === "object" ? manifest.card : {};
  const rawStats = rawCard.stats && typeof rawCard.stats === "object" ? rawCard.stats : {};

  const rawRarity = typeof rawCard.rarity === "string" ? rawCard.rarity.trim().toUpperCase() : "SSR";
  const rarity = Object.prototype.hasOwnProperty.call(RARITY_THEMES, rawRarity)
    ? rawRarity
    : "SSR";

  const characterName =
    typeof manifest.name === "string" && manifest.name.trim()
      ? manifest.name.trim()
      : "Live2D 角色";

  const title =
    typeof rawCard.title === "string" && rawCard.title.trim()
      ? rawCard.title.trim()
      : characterName;

  const serial =
    typeof rawCard.serial === "string" && rawCard.serial.trim()
      ? rawCard.serial.trim()
      : "#001";

  const quote =
    typeof rawCard.quote === "string" && rawCard.quote.trim()
      ? rawCard.quote.trim()
      : manifest.voices?.[0]?.text || "今天也请多多关照。";

  const signature =
    typeof rawCard.signature === "string" && rawCard.signature.trim()
      ? rawCard.signature.trim()
      : `${characterName} · Collection`;

  return {
    characterName,
    title,
    rarity,
    serial,
    quote,
    signature,
    stats: {
      charm: clampStat(rawStats.charm, DEFAULT_STATS.charm),
      elegance: clampStat(rawStats.elegance, DEFAULT_STATS.elegance),
      wit: clampStat(rawStats.wit, DEFAULT_STATS.wit),
    },
  };
}

/**
 * Compute 3D card tilt angles, holo glare coordinates, and inner avatar look-at.
 */
export function computeCardTilt({ pointerX = 0, pointerY = 0, rect, maxDeg = 14 } = {}) {
  const width = rect?.width ?? 0;
  const height = rect?.height ?? 0;
  const left = rect?.left ?? 0;
  const top = rect?.top ?? 0;
  const safeMaxDeg = Number.isFinite(maxDeg) && maxDeg > 0 ? maxDeg : 14;

  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return {
      rotateX: 0,
      rotateY: 0,
      glareX: 50,
      glareY: 50,
      lookX: 0,
      lookY: 0,
    };
  }

  const nx = clamp(((pointerX - left) / width - 0.5) * 2, -1, 1);
  const ny = clamp(((pointerY - top) / height - 0.5) * 2, -1, 1);

  return {
    rotateX: Number((-ny * safeMaxDeg).toFixed(3)),
    rotateY: Number((nx * safeMaxDeg).toFixed(3)),
    glareX: Number(((nx * 0.5 + 0.5) * 100).toFixed(2)),
    glareY: Number(((ny * 0.5 + 0.5) * 100).toFixed(2)),
    lookX: Number((nx * 0.72).toFixed(3)),
    lookY: Number((ny * 0.65).toFixed(3)),
  };
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function wrapCardText(ctx, text, maxWidth) {
  const raw = String(text || "").trim();
  if (!raw) return [];
  const lines = [];
  let current = "";
  for (const ch of raw) {
    const next = current + ch;
    if (ctx.measureText(next).width > maxWidth && current) {
      lines.push(current);
      current = ch;
      if (lines.length >= 2) break;
    } else {
      current = next;
    }
  }
  if (current && lines.length < 2) {
    lines.push(current);
  }
  return lines;
}

function renderExportCardCanvas({
  pack,
  images,
  cardState,
  xform,
  expr,
  width = 720,
  height = 1040,
}) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("无法创建离屏画布上下文。");
  }

  const theme = RARITY_THEMES[cardState.rarity] || RARITY_THEMES.SSR;
  const pad = 20;

  ctx.save();
  drawRoundedRectPath(ctx, 0, 0, width, height, 36);
  ctx.clip();

  const borderGrad = ctx.createLinearGradient(0, 0, width, height);
  borderGrad.addColorStop(0, theme.borderStart);
  borderGrad.addColorStop(0.5, "#ffffff");
  borderGrad.addColorStop(1, theme.borderEnd);
  ctx.fillStyle = borderGrad;
  ctx.fillRect(0, 0, width, height);

  drawRoundedRectPath(ctx, pad, pad, width - pad * 2, height - pad * 2, 24);
  ctx.clip();

  const bgGrad = ctx.createLinearGradient(0, pad, 0, height - pad);
  bgGrad.addColorStop(0, theme.bgTop);
  bgGrad.addColorStop(1, theme.bgBottom);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(pad, pad, width - pad * 2, height - pad * 2);

  const aura = ctx.createRadialGradient(
    width * 0.5,
    height * 0.36,
    20,
    width * 0.5,
    height * 0.4,
    width * 0.55
  );
  aura.addColorStop(0, theme.glowColor);
  aura.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = aura;
  ctx.fillRect(pad, pad, width - pad * 2, height * 0.72);

  const avatarCanvas = document.createElement("canvas");
  avatarCanvas.width = width - pad * 2;
  avatarCanvas.height = Math.round(height * 0.68);
  const avatarCtx = avatarCanvas.getContext("2d");
  if (avatarCtx) {
    renderAvatarFrame(avatarCtx, {
      images,
      rig: pack.rig,
      state: cardState,
      xform,
      expr,
      dt: 0,
      showShadow: true,
      showRigOverlay: false,
      paddingRatio: 0.94,
    });
    ctx.drawImage(avatarCanvas, pad, pad + 34);
  }

  if (cardState.holoEnabled) {
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    const holoGrad = ctx.createLinearGradient(0, 0, width, height);
    holoGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
    holoGrad.addColorStop(0.32, "rgba(110, 231, 255, 0.14)");
    holoGrad.addColorStop(0.5, "rgba(255, 130, 196, 0.22)");
    holoGrad.addColorStop(0.68, "rgba(255, 226, 112, 0.14)");
    holoGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = holoGrad;
    ctx.fillRect(pad, pad, width - pad * 2, height - pad * 2);
    ctx.restore();
  }

  ctx.save();
  ctx.fillStyle = "rgba(10, 10, 18, 0.65)";
  drawRoundedRectPath(ctx, pad + 22, pad + 20, 112, 42, 21);
  ctx.fill();
  ctx.strokeStyle = theme.borderStart;
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = theme.badgeText;
  ctx.font = '800 22px "Inter", "PingFang SC", sans-serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(cardState.rarity, pad + 78, pad + 42);

  ctx.fillStyle = "rgba(244, 241, 244, 0.85)";
  ctx.font = '600 20px ui-monospace, "Cascadia Code", monospace';
  ctx.textAlign = "right";
  ctx.fillText(cardState.serial, width - pad - 24, pad + 42);
  ctx.restore();

  const panelTop = height - pad - 270;
  const panelH = 250;
  ctx.save();
  const panelGrad = ctx.createLinearGradient(0, panelTop - 40, 0, height - pad);
  panelGrad.addColorStop(0, "rgba(12, 12, 20, 0)");
  panelGrad.addColorStop(0.22, "rgba(14, 14, 24, 0.88)");
  panelGrad.addColorStop(1, "rgba(10, 10, 18, 0.96)");
  ctx.fillStyle = panelGrad;
  ctx.fillRect(pad, panelTop - 40, width - pad * 2, panelH + 40);

  const textLeft = pad + 28;
  const textMaxW = width - (pad + 28) * 2;

  ctx.fillStyle = "#ffffff";
  ctx.font = '800 34px "Inter", "PingFang SC", sans-serif';
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  ctx.fillText(cardState.title, textLeft, panelTop + 8, textMaxW);

  ctx.fillStyle = "rgba(244, 241, 244, 0.78)";
  ctx.font = '500 21px "Inter", "PingFang SC", sans-serif';
  const quoteLines = wrapCardText(ctx, `“${cardState.quote}”`, textMaxW);
  quoteLines.forEach((line, idx) => {
    ctx.fillText(line, textLeft, panelTop + 56 + idx * 28, textMaxW);
  });

  const statsY = panelTop + 128;
  const statItems = [
    { label: "CHARM", val: cardState.stats.charm },
    { label: "ELEGANCE", val: cardState.stats.elegance },
    { label: "WIT", val: cardState.stats.wit },
  ];
  const pillW = (textMaxW - 24) / 3;
  statItems.forEach((st, idx) => {
    const px = textLeft + idx * (pillW + 12);
    ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
    drawRoundedRectPath(ctx, px, statsY, pillW, 58, 12);
    ctx.fill();
    ctx.fillStyle = "rgba(244, 241, 244, 0.62)";
    ctx.font = '600 14px "Inter", sans-serif';
    ctx.fillText(st.label, px + 14, statsY + 10);
    ctx.fillStyle = theme.badgeText;
    ctx.font = '800 22px "Inter", sans-serif';
    ctx.fillText(String(st.val), px + 14, statsY + 29);
  });

  ctx.fillStyle = "rgba(244, 241, 244, 0.56)";
  ctx.font = 'italic 500 17px "Inter", "PingFang SC", sans-serif';
  ctx.fillText(cardState.signature, textLeft, height - pad - 34, textMaxW);
  ctx.restore();

  ctx.restore();
  return canvas;
}

function buildCardMarkup() {
  return `
    <div class="app-shell card-shell">
      <main class="stage-panel card-stage" data-bg="studio">
        <header class="stage-header">
          <div class="brand">
            <span class="badge">HOLO CARD</span>
            <h1 id="cardPageTitle"></h1>
          </div>
          <div class="status-pill">
            <span class="dot"></span>
            <span id="cardStatusText">移动鼠标体验 3D 倾斜与全息镭射</span>
          </div>
        </header>

        <div class="card-perspective" id="cardPerspective">
          <article class="holo-card" id="holoCard" data-rarity="SSR">
            <div class="holo-card-inner" id="holoCardInner">
              <div class="holo-card-top">
                <span class="holo-rarity-badge" id="cardRarityBadge">SSR</span>
                <span class="holo-serial" id="cardSerialText">#001</span>
              </div>

              <div class="holo-avatar-wrap">
                <canvas id="cardAvatarCanvas" width="600" height="720"></canvas>
              </div>

              <div class="holo-foil" id="holoFoil"></div>
              <div class="holo-glare" id="holoGlare"></div>

              <div class="holo-card-footer">
                <h2 class="holo-title" id="cardTitleDisplay"></h2>
                <p class="holo-quote" id="cardQuoteDisplay"></p>
                <div class="holo-stats">
                  <div class="holo-stat">
                    <span>CHARM</span>
                    <strong id="cardStatCharm">96</strong>
                  </div>
                  <div class="holo-stat">
                    <span>ELEGANCE</span>
                    <strong id="cardStatElegance">92</strong>
                  </div>
                  <div class="holo-stat">
                    <span>WIT</span>
                    <strong id="cardStatWit">88</strong>
                  </div>
                </div>
                <div class="holo-signature" id="cardSignatureDisplay"></div>
              </div>
            </div>
          </article>
        </div>
      </main>

      <aside class="control-panel">
        <section class="panel-section">
          <h2>稀有度边框</h2>
          <div class="bg-row" id="cardRarityRow"></div>
        </section>

        <section class="panel-section">
          <h2>卡面角色表情</h2>
          <div class="expr-grid" id="cardExprGrid"></div>
        </section>

        <section class="panel-section">
          <h2>卡面信息自定义</h2>
          <div class="input-stack">
            <label class="slider-row">
              <span><span>称号 Title</span></span>
              <input type="text" class="text-input" id="cardTitleInput" maxlength="40" />
            </label>
            <label class="slider-row">
              <span><span>编号 Serial</span></span>
              <input type="text" class="text-input" id="cardSerialInput" maxlength="16" />
            </label>
            <label class="slider-row">
              <span><span>角色台词 Quote</span></span>
              <textarea class="text-input" id="cardQuoteInput" rows="2" maxlength="90"></textarea>
            </label>
            <label class="slider-row">
              <span><span>签名 Signature</span></span>
              <input type="text" class="text-input" id="cardSignatureInput" maxlength="40" />
            </label>
          </div>
        </section>

        <section class="panel-section">
          <h2>物理与光效</h2>
          <label class="toggle-row">
            <span>3D 鼠标倾斜跟随</span>
            <input type="checkbox" id="cardTiltToggle" checked />
          </label>
          <label class="toggle-row">
            <span>全息镭射高光层</span>
            <input type="checkbox" id="cardHoloToggle" checked />
          </label>
        </section>

        <section class="panel-section">
          <h2>导出闪卡</h2>
          <div class="export-actions">
            <button type="button" class="action-btn primary" id="exportCardPngBtn">🖼️ 导出高清 PNG 闪卡</button>
          </div>
          <p class="export-note" id="cardExportNote"></p>
        </section>
      </aside>
    </div>
  `;
}

export function createCardMode() {
  let mounted = false;
  let rafId = null;
  let lastTime = 0;
  let cleanups = [];
  let hostContainer = null;

  return {
    mount(container, context = {}) {
      if (!container) return;
      this.unmount();
      mounted = true;
      hostContainer = container;

      const { pack } = context;
      const images = pack?.images || pack?.parts;
      if (!pack?.rig || !images) {
        container.innerHTML = `<div class="mode-empty">当前角色包尚未加载完成。</div>`;
        return;
      }

      container.innerHTML = buildCardMarkup();

      const cardConfig = normalizeCardConfig(pack);
      const state = {
        rarity: cardConfig.rarity,
        title: cardConfig.title,
        serial: cardConfig.serial,
        quote: cardConfig.quote,
        signature: cardConfig.signature,
        stats: { ...cardConfig.stats },
        expression: "happy",
        tiltEnabled: true,
        holoEnabled: true,
        targetRotateX: 0,
        targetRotateY: 0,
        rotateX: 0,
        rotateY: 0,
        glareX: 50,
        glareY: 50,
        targetLookX: 0,
        targetLookY: 0,
        lookX: { value: 0, velocity: 0 },
        lookY: { value: 0, velocity: 0 },
        twintailLeft: { value: 0, velocity: 0 },
        twintailRight: { value: 0, velocity: 0 },
        blinkTimer: 2.2,
        blinkElapsed: -1,
      };

      const pageTitleEl = container.querySelector("#cardPageTitle");
      const statusTextEl = container.querySelector("#cardStatusText");
      const perspectiveEl = container.querySelector("#cardPerspective");
      const holoCardEl = container.querySelector("#holoCard");
      const holoFoilEl = container.querySelector("#holoFoil");
      const holoGlareEl = container.querySelector("#holoGlare");
      const avatarCanvas = container.querySelector("#cardAvatarCanvas");
      const avatarCtx = avatarCanvas?.getContext?.("2d");

      const rarityBadgeEl = container.querySelector("#cardRarityBadge");
      const serialTextEl = container.querySelector("#cardSerialText");
      const titleDisplayEl = container.querySelector("#cardTitleDisplay");
      const quoteDisplayEl = container.querySelector("#cardQuoteDisplay");
      const statCharmEl = container.querySelector("#cardStatCharm");
      const statEleganceEl = container.querySelector("#cardStatElegance");
      const statWitEl = container.querySelector("#cardStatWit");
      const signatureDisplayEl = container.querySelector("#cardSignatureDisplay");

      const rarityRowEl = container.querySelector("#cardRarityRow");
      const exprGridEl = container.querySelector("#cardExprGrid");
      const titleInput = container.querySelector("#cardTitleInput");
      const serialInput = container.querySelector("#cardSerialInput");
      const quoteInput = container.querySelector("#cardQuoteInput");
      const signatureInput = container.querySelector("#cardSignatureInput");
      const tiltToggle = container.querySelector("#cardTiltToggle");
      const holoToggle = container.querySelector("#cardHoloToggle");
      const exportBtn = container.querySelector("#exportCardPngBtn");
      const exportNote = container.querySelector("#cardExportNote");

      if (pageTitleEl) {
        pageTitleEl.textContent = `${cardConfig.characterName} · 收藏闪卡`;
      }
      if (titleInput) titleInput.value = state.title;
      if (serialInput) serialInput.value = state.serial;
      if (quoteInput) quoteInput.value = state.quote;
      if (signatureInput) signatureInput.value = state.signature;
      if (statCharmEl) statCharmEl.textContent = String(state.stats.charm);
      if (statEleganceEl) statEleganceEl.textContent = String(state.stats.elegance);
      if (statWitEl) statWitEl.textContent = String(state.stats.wit);

      const syncCardVisuals = () => {
        const theme = RARITY_THEMES[state.rarity] || RARITY_THEMES.SSR;
        if (holoCardEl) {
          holoCardEl.dataset.rarity = state.rarity;
          holoCardEl.style.setProperty("--card-border", theme.borderGradient);
          holoCardEl.style.setProperty("--card-bg-top", theme.bgTop);
          holoCardEl.style.setProperty("--card-bg-bottom", theme.bgBottom);
          holoCardEl.style.setProperty("--card-glow", theme.glowColor);
          holoCardEl.style.setProperty("--holo-opacity", state.holoEnabled ? String(theme.holoOpacity) : "0");
        }
        if (rarityBadgeEl) {
          rarityBadgeEl.textContent = state.rarity;
          rarityBadgeEl.style.background = theme.badgeBg;
          rarityBadgeEl.style.color = theme.badgeText;
        }
        if (serialTextEl) serialTextEl.textContent = state.serial || "#001";
        if (titleDisplayEl) titleDisplayEl.textContent = state.title || cardConfig.characterName;
        if (quoteDisplayEl) quoteDisplayEl.textContent = state.quote ? `“${state.quote}”` : "";
        if (signatureDisplayEl) signatureDisplayEl.textContent = state.signature || "";
        if (holoFoilEl) holoFoilEl.style.opacity = state.holoEnabled ? "" : "0";
        if (holoGlareEl) holoGlareEl.style.opacity = state.holoEnabled ? "" : "0";
      };

      const addListener = (target, type, fn, opts) => {
        if (!target?.addEventListener) return;
        target.addEventListener(type, fn, opts);
        cleanups.push(() => target.removeEventListener(type, fn, opts));
      };

      if (rarityRowEl) {
        Object.values(RARITY_THEMES).forEach((theme) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `chip bg-chip${theme.id === state.rarity ? " active" : ""}`;
          btn.textContent = theme.id;
          addListener(btn, "click", () => {
            state.rarity = theme.id;
            for (const el of rarityRowEl.querySelectorAll(".chip")) {
              el.classList.toggle("active", el === btn);
            }
            syncCardVisuals();
          });
          rarityRowEl.appendChild(btn);
        });
      }

      if (exprGridEl) {
        Object.entries(EXPRESSIONS).forEach(([key, preset]) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `chip${key === state.expression ? " active" : ""}`;
          btn.textContent = preset.label;
          addListener(btn, "click", () => {
            state.expression = key;
            for (const el of exprGridEl.querySelectorAll(".chip")) {
              el.classList.toggle("active", el === btn);
            }
          });
          exprGridEl.appendChild(btn);
        });
      }

      addListener(titleInput, "input", () => {
        state.title = titleInput.value.trim() || cardConfig.title;
        syncCardVisuals();
      });
      addListener(serialInput, "input", () => {
        state.serial = serialInput.value.trim() || "#001";
        syncCardVisuals();
      });
      addListener(quoteInput, "input", () => {
        state.quote = quoteInput.value.trim();
        syncCardVisuals();
      });
      addListener(signatureInput, "input", () => {
        state.signature = signatureInput.value.trim();
        syncCardVisuals();
      });

      addListener(tiltToggle, "change", () => {
        state.tiltEnabled = Boolean(tiltToggle.checked);
        if (!state.tiltEnabled) {
          state.targetRotateX = 0;
          state.targetRotateY = 0;
          state.targetLookX = 0;
          state.targetLookY = 0;
          state.glareX = 50;
          state.glareY = 50;
        }
      });

      addListener(holoToggle, "change", () => {
        state.holoEnabled = Boolean(holoToggle.checked);
        syncCardVisuals();
      });

      addListener(perspectiveEl, "pointermove", (e) => {
        if (!state.tiltEnabled || !holoCardEl) return;
        const rect = holoCardEl.getBoundingClientRect();
        const tilt = computeCardTilt({
          pointerX: e.clientX,
          pointerY: e.clientY,
          rect,
          maxDeg: 14,
        });
        state.targetRotateX = tilt.rotateX;
        state.targetRotateY = tilt.rotateY;
        state.glareX = tilt.glareX;
        state.glareY = tilt.glareY;
        state.targetLookX = tilt.lookX;
        state.targetLookY = tilt.lookY;
      });

      addListener(perspectiveEl, "pointerleave", () => {
        state.targetRotateX = 0;
        state.targetRotateY = 0;
        state.targetLookX = 0;
        state.targetLookY = 0;
        state.glareX = 50;
        state.glareY = 50;
      });

      addListener(exportBtn, "click", async () => {
        if (!exportBtn) return;
        exportBtn.disabled = true;
        if (exportNote) {
          exportNote.className = "export-note";
          exportNote.textContent = "正在渲染高清 720×1040 闪卡 PNG...";
        }
        try {
          const expr = resolveExpressionState({
            expression: state.expression,
            lipLevel: 0,
            blinkProgress: 0,
            autoBlink: false,
            patBoost: 0,
          });
          const xform = computeLayerTransforms({
            time: nowMs() / 1000,
            lookX: state.lookX.value,
            lookY: state.lookY.value,
            twintailLeftAngle: state.twintailLeft.value,
            twintailRightAngle: state.twintailRight.value,
            bounceY: 0,
            breathingEnabled: true,
          });
          const offscreen = renderExportCardCanvas({
            pack,
            images,
            cardState: state,
            xform,
            expr,
          });
          const safeId = (pack.id || "avatar").replace(/[^a-z0-9_-]/gi, "-");
          await exportCanvasPng(offscreen, `${safeId}-${state.rarity.toLowerCase()}-card.png`);
          if (exportNote) {
            exportNote.className = "export-note is-success";
            exportNote.textContent = "已导出高清 PNG 闪卡！";
          }
          if (statusTextEl) {
            statusTextEl.textContent = `已导出 ${state.rarity} 收藏闪卡`;
          }
        } catch (err) {
          if (exportNote) {
            exportNote.className = "export-note is-error";
            exportNote.textContent = err?.message || "导出失败";
          }
        } finally {
          exportBtn.disabled = false;
        }
      });

      syncCardVisuals();
      lastTime = nowMs();

      const tick = (now) => {
        if (!mounted) return;
        const dt = clamp((now - lastTime) / 1000, 0.001, 0.05);
        lastTime = now;
        const timeSec = now / 1000;

        state.rotateX = lerp(state.rotateX, state.targetRotateX, 1 - Math.exp(-12 * dt));
        state.rotateY = lerp(state.rotateY, state.targetRotateY, 1 - Math.exp(-12 * dt));
        state.lookX = stepSpring(state.lookX, state.targetLookX, dt, 110, 15);
        state.lookY = stepSpring(state.lookY, state.targetLookY, dt, 110, 15);

        const hairTarget = -state.lookX.value * 0.08;
        state.twintailLeft = stepSpring(state.twintailLeft, hairTarget, dt, 75, 7.5);
        state.twintailRight = stepSpring(state.twintailRight, hairTarget, dt, 75, 7.5);

        let blinkProgress = 0;
        if (state.blinkElapsed >= 0) {
          state.blinkElapsed += dt;
          blinkProgress = state.blinkElapsed / 0.16;
          if (blinkProgress >= 1) {
            state.blinkElapsed = -1;
            state.blinkTimer = 2.6 + Math.random() * 2.8;
            blinkProgress = 0;
          }
        } else {
          state.blinkTimer -= dt;
          if (state.blinkTimer <= 0) {
            state.blinkElapsed = 0;
          }
        }

        if (holoCardEl) {
          holoCardEl.style.transform = `rotateX(${state.rotateX.toFixed(2)}deg) rotateY(${state.rotateY.toFixed(2)}deg)`;
          holoCardEl.style.setProperty("--glare-x", `${state.glareX}%`);
          holoCardEl.style.setProperty("--glare-y", `${state.glareY}%`);
        }

        if (avatarCtx && avatarCanvas) {
          avatarCtx.clearRect(0, 0, avatarCanvas.width, avatarCanvas.height);
          const expr = resolveExpressionState({
            expression: state.expression,
            lipLevel: 0,
            blinkProgress,
            autoBlink: state.blinkElapsed >= 0,
            patBoost: 0,
          });
          const xform = computeLayerTransforms({
            time: timeSec,
            lookX: state.lookX.value,
            lookY: state.lookY.value,
            twintailLeftAngle: state.twintailLeft.value,
            twintailRightAngle: state.twintailRight.value,
            bounceY: 0,
            breathingEnabled: true,
          });
          renderAvatarFrame(avatarCtx, {
            images,
            rig: pack.rig,
            state,
            xform,
            expr,
            dt,
            showShadow: true,
            showRigOverlay: false,
            paddingRatio: 0.94,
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