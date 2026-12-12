import {
  clamp,
  lerp,
  stepSpring,
  computeLayerTransforms,
  resolveExpressionState,
} from "../rig.js";
import { renderAvatarFrame } from "../core/avatar-renderer.js";

/**
 * Build 3 story chapters from a CharacterPack for the 2.5D parallax showcase.
 */
export function buildParallaxChapters(pack) {
  const manifest = pack?.manifest && typeof pack.manifest === "object" ? pack.manifest : {};
  const name =
    typeof manifest.name === "string" && manifest.name.trim()
      ? manifest.name.trim()
      : "Live2D 角色";
  const card = manifest.card && typeof manifest.card === "object" ? manifest.card : {};
  const voices = Array.isArray(manifest.voices) ? manifest.voices : [];
  const imageMap = pack?.images || pack?.parts || {};
  const partKeys = Object.keys(imageMap).filter((k) => Boolean(imageMap[k]));

  const firstVoice = voices[0] || null;
  const secondVoice = voices[1] || firstVoice;
  const thirdVoice = voices[2] || secondVoice;

  return [
    {
      id: "profile",
      badge: "CHAPTER 01",
      title: `${name} · 角色档案`,
      subtitle: card.title || "Interactive 2.5D Persona",
      description:
        card.quote ||
        "随着页面滚动与鼠标视差，角色会实时呼吸、眨眼并注视你的视线方向。",
      expression: firstVoice?.expression || "default",
      voiceId: firstVoice?.id || null,
      voiceText: firstVoice?.text || "欢迎来到我的 2.5D 角色专题空间！",
      metrics: [
        { label: "稀有度", value: card.rarity || "SSR" },
        { label: "编号", value: card.serial || "#001" },
        { label: "魅力", value: String(card.stats?.charm ?? 95) },
      ],
    },
    {
      id: "rigging",
      badge: "CHAPTER 02",
      title: "分层拆件与物理解析",
      subtitle: "Layered 2.5D Rigging",
      description:
        "主体、前发、双马尾与多态眼口独立分层绘制，结合弹簧阻尼与视差权重，实现轻量级网页端 2.5D 立体感。",
      expression: "sparkle",
      voiceId: secondVoice?.id || null,
      voiceText: secondVoice?.text || "每一缕发丝和眨眼动作都在实时解算中哦。",
      metrics: [
        { label: "已加载部件", value: `${partKeys.length} 层` },
        { label: "画布基准", value: `${pack?.rig?.canvas?.width || 482}×${pack?.rig?.canvas?.height || 736}` },
        { label: "双马尾物理", value: imageMap.twintail_left || imageMap.twintail_right ? "已启用" : "自适应" },
      ],
    },
    {
      id: "quotes",
      badge: "CHAPTER 03",
      title: "性格语录与实时互动",
      subtitle: "Voice & Lip-Sync",
      description:
        "点击下方台词卡片即可直接触发角色配音与实时波形口型同步，感受会呼吸的角色专题网页。",
      expression: thirdVoice?.expression || "happy",
      voiceId: thirdVoice?.id || null,
      voiceText: thirdVoice?.text || "要来一杯红茶吗？随时为你准备好了哦！",
      metrics: [
        { label: "内置台词", value: `${voices.length} 条` },
        { label: "口型驱动", value: "AnalyserNode" },
        { label: "渲染引擎", value: "Canvas 2D" },
      ],
    },
  ];
}

/**
 * Compute multi-layer 2.5D parallax offsets and active chapter index from scroll + mouse.
 */
export function computeParallaxOffsets({
  scrollProgress = 0,
  mouseX = 0,
  mouseY = 0,
  chapterCount = 3,
} = {}) {
  const safeScroll = Number.isFinite(scrollProgress) ? clamp(scrollProgress, 0, 1) : 0;
  const mx = Number.isFinite(mouseX) ? clamp(mouseX, -1, 1) : 0;
  const my = Number.isFinite(mouseY) ? clamp(mouseY, -1, 1) : 0;
  const count = Number.isFinite(chapterCount) && chapterCount > 0 ? Math.floor(chapterCount) : 3;

  const activeChapterIndex = Math.min(count - 1, Math.floor(safeScroll * count));

  return {
    scrollProgress: safeScroll,
    activeChapterIndex,
    bgOffsetX: Number((-mx * 26).toFixed(2)),
    bgOffsetY: Number((-my * 18 - safeScroll * 45).toFixed(2)),
    fgOffsetX: Number((mx * 16).toFixed(2)),
    fgOffsetY: Number((my * 12).toFixed(2)),
    avatarLookX: Number(clamp(mx * 0.8 + (safeScroll - 0.5) * 0.35, -1, 1).toFixed(3)),
    avatarLookY: Number(clamp(my * 0.7 - (safeScroll - 0.5) * 0.25, -1, 1).toFixed(3)),
    avatarScale: Number((1 + Math.sin(safeScroll * Math.PI) * 0.08).toFixed(3)),
    avatarShiftY: Number(((0.5 - safeScroll) * 24).toFixed(2)),
  };
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function buildParallaxMarkup(chapters, characterName) {
  const navDots = chapters
    .map(
      (ch, idx) =>
        `<button type="button" class="parallax-dot${idx === 0 ? " active" : ""}" data-chapter-idx="${idx}">${ch.badge}</button>`
    )
    .join("");

  const cardsHtml = chapters
    .map(
      (ch, idx) => `
      <section class="parallax-chapter${idx === 0 ? " is-active" : ""}" data-chapter-idx="${idx}">
        <span class="badge">${ch.badge}</span>
        <h2>${ch.title}</h2>
        <p class="parallax-subtitle">${ch.subtitle}</p>
        <p class="parallax-desc">${ch.description}</p>
        <div class="parallax-metrics">
          ${ch.metrics
            .map(
              (m) => `
            <div class="parallax-metric">
              <span>${m.label}</span>
              <strong>${m.value}</strong>
            </div>`
            )
            .join("")}
        </div>
        <div class="parallax-chapter-actions">
          <button type="button" class="action-btn parallax-speak-btn" data-chapter-idx="${idx}">
            🔊 试听章节台词
          </button>
        </div>
      </section>`
    )
    .join("");

  return `
    <div class="parallax-shell" id="parallaxShell">
      <div class="parallax-bg-orb orb-a" id="parallaxOrbA"></div>
      <div class="parallax-bg-orb orb-b" id="parallaxOrbB"></div>

      <div class="parallax-grid">
        <aside class="parallax-sticky-stage">
          <div class="parallax-stage-header">
            <span class="badge">2.5D PARALLAX</span>
            <h1>${characterName}</h1>
          </div>
          <div class="parallax-canvas-box" id="parallaxCanvasBox">
            <canvas id="parallaxAvatarCanvas" width="520" height="720"></canvas>
            <div class="speech-bubble" id="parallaxSpeechBubble"></div>
          </div>
          <div class="parallax-nav-dots" id="parallaxNavDots">${navDots}</div>
        </aside>

        <main class="parallax-story-column" id="parallaxStoryColumn">
          ${cardsHtml}
        </main>
      </div>
    </div>
  `;
}

export function createParallaxMode() {
  let mounted = false;
  let rafId = null;
  let lastTime = 0;
  let cleanups = [];
  let hostContainer = null;
  let activeVoicePlayer = null;
  let speechHideTimer = null;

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

      const chapters = buildParallaxChapters(pack);
      const characterName = pack?.manifest?.name || "Live2D 角色";
      container.innerHTML = buildParallaxMarkup(chapters, characterName);

      const shellEl = container.querySelector("#parallaxShell");
      const orbAEl = container.querySelector("#parallaxOrbA");
      const orbBEl = container.querySelector("#parallaxOrbB");
      const canvasBoxEl = container.querySelector("#parallaxCanvasBox");
      const avatarCanvas = container.querySelector("#parallaxAvatarCanvas");
      const avatarCtx = avatarCanvas?.getContext?.("2d");
      const speechBubbleEl = container.querySelector("#parallaxSpeechBubble");
      const chapterEls = Array.from(container.querySelectorAll(".parallax-chapter"));
      const dotEls = Array.from(container.querySelectorAll(".parallax-dot"));
      const speakBtns = Array.from(container.querySelectorAll(".parallax-speak-btn"));

      const state = {
        scrollProgress: 0,
        mouseX: 0,
        mouseY: 0,
        activeChapterIndex: 0,
        expression: chapters[0]?.expression || "default",
        lookX: { value: 0, velocity: 0 },
        lookY: { value: 0, velocity: 0 },
        twintailLeft: { value: 0, velocity: 0 },
        twintailRight: { value: 0, velocity: 0 },
        lipLevel: 0,
        blinkTimer: 2.0,
        blinkElapsed: -1,
      };

      const addListener = (target, type, fn, opts) => {
        if (!target?.addEventListener) return;
        target.addEventListener(type, fn, opts);
        cleanups.push(() => target.removeEventListener(type, fn, opts));
      };

      const showBubble = (text, durationMs = 3200) => {
        if (!speechBubbleEl || !text) return;
        speechBubbleEl.textContent = text;
        speechBubbleEl.classList.add("visible");
        if (speechHideTimer !== null) {
          clearTimeout(speechHideTimer);
        }
        speechHideTimer = setTimeout(() => {
          speechBubbleEl?.classList?.remove?.("visible");
          speechHideTimer = null;
        }, durationMs);
      };

      const syncChapterHighlight = (idx) => {
        if (idx === state.activeChapterIndex && chapterEls[idx]?.classList.contains("is-active")) {
          return;
        }
        state.activeChapterIndex = idx;
        const chapter = chapters[idx];
        if (chapter) {
          state.expression = chapter.expression || "default";
        }
        chapterEls.forEach((el, i) => el.classList.toggle("is-active", i === idx));
        dotEls.forEach((el, i) => el.classList.toggle("active", i === idx));
      };

      const updateScrollProgress = () => {
        if (!shellEl || typeof globalThis.window === "undefined") return;
        const docEl = globalThis.document?.documentElement;
        const maxScroll = Math.max(
          1,
          (docEl?.scrollHeight || 0) - (globalThis.window?.innerHeight || 0)
        );
        const scrollTop = globalThis.window?.scrollY || docEl?.scrollTop || 0;
        state.scrollProgress = clamp(scrollTop / maxScroll, 0, 1);
      };

      if (typeof globalThis.window !== "undefined") {
        addListener(globalThis.window, "scroll", updateScrollProgress, { passive: true });
      }

      addListener(shellEl, "pointermove", (e) => {
        const rect = shellEl.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        state.mouseX = clamp(((e.clientX - rect.left) / rect.width - 0.5) * 2, -1, 1);
        state.mouseY = clamp(((e.clientY - rect.top) / rect.height - 0.5) * 2, -1, 1);
      });

      addListener(shellEl, "pointerleave", () => {
        state.mouseX = 0;
        state.mouseY = 0;
      });

      dotEls.forEach((dot) => {
        addListener(dot, "click", () => {
          const idx = Number(dot.dataset.chapterIdx || 0);
          const targetEl = chapterEls[idx];
          syncChapterHighlight(idx);
          targetEl?.scrollIntoView?.({ behavior: "smooth", block: "center" });
        });
      });

      speakBtns.forEach((btn) => {
        addListener(btn, "click", () => {
          const idx = Number(btn.dataset.chapterIdx || 0);
          const chapter = chapters[idx];
          if (!chapter) return;
          syncChapterHighlight(idx);
          const voice =
            (pack.manifest?.voices || []).find((v) => v.id === chapter.voiceId) || {
              text: chapter.voiceText,
              expression: chapter.expression,
            };
          showBubble(voice.text || chapter.voiceText);
          if (voice.expression) {
            state.expression = voice.expression;
          }
          activeVoicePlayer?.playLine?.({
            text: voice.text || chapter.voiceText,
            audioSrc: voice.audioUrl || undefined,
            speedRate: 1.0,
            });
        });
      });

      updateScrollProgress();
      lastTime = nowMs();

      const tick = (now) => {
        if (!mounted) return;
        const dt = clamp((now - lastTime) / 1000, 0.001, 0.05);
        lastTime = now;
        const timeSec = now / 1000;

        const offsets = computeParallaxOffsets({
          scrollProgress: state.scrollProgress,
          mouseX: state.mouseX,
          mouseY: state.mouseY,
          chapterCount: chapters.length,
        });

        syncChapterHighlight(offsets.activeChapterIndex);

        if (orbAEl) {
          orbAEl.style.transform = `translate3d(${offsets.bgOffsetX}px, ${offsets.bgOffsetY}px, 0)`;
        }
        if (orbBEl) {
          orbBEl.style.transform = `translate3d(${-offsets.bgOffsetX * 0.7}px, ${-offsets.bgOffsetY * 0.5}px, 0)`;
        }
        if (canvasBoxEl) {
          canvasBoxEl.style.transform = `translate3d(${offsets.fgOffsetX * 0.45}px, ${offsets.fgOffsetY * 0.45 + offsets.avatarShiftY * 0.35}px, 0) scale(${offsets.avatarScale})`;
        }

        state.lookX = stepSpring(state.lookX, offsets.avatarLookX, dt, 110, 15);
        state.lookY = stepSpring(state.lookY, offsets.avatarLookY, dt, 110, 15);

        const hairTarget = -state.lookX.value * 0.08;
        state.twintailLeft = stepSpring(state.twintailLeft, hairTarget, dt, 75, 7.5);
        state.twintailRight = stepSpring(state.twintailRight, hairTarget, dt, 75, 7.5);

        let blinkProgress = 0;
        if (state.blinkElapsed >= 0) {
          state.blinkElapsed += dt;
          blinkProgress = state.blinkElapsed / 0.16;
          if (blinkProgress >= 1) {
            state.blinkElapsed = -1;
            state.blinkTimer = 2.4 + Math.random() * 2.8;
            blinkProgress = 0;
          }
        } else {
          state.blinkTimer -= dt;
          if (state.blinkTimer <= 0) {
            state.blinkElapsed = 0;
          }
        }

        const lipSample = activeVoicePlayer?.sampleLipLevel?.(now) ?? 0;
        state.lipLevel = lerp(state.lipLevel, lipSample, 1 - Math.exp(-20 * dt));

        if (avatarCtx && avatarCanvas) {
          avatarCtx.clearRect(0, 0, avatarCanvas.width, avatarCanvas.height);
          const expr = resolveExpressionState({
            expression: state.expression,
            lipLevel: state.lipLevel,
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
            paddingRatio: 0.92,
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
      if (speechHideTimer !== null) {
        clearTimeout(speechHideTimer);
        speechHideTimer = null;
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