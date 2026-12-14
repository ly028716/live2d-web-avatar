import {
  clamp,
  lerp,
  stepSpring,
  computeLayerTransforms,
  resolveExpressionState,
} from "../rig.js";
import { renderAvatarFrame } from "../core/avatar-renderer.js";

export const MINIGAME_ITEMS = Object.freeze([
  Object.freeze({ id: "tea", label: "红茶", icon: "🍵", points: 10, good: true, speed: 195, radius: 22 }),
  Object.freeze({ id: "macaron", label: "马卡龙", icon: "🧁", points: 20, good: true, speed: 225, radius: 22 }),
  Object.freeze({ id: "cake", label: "金箔蛋糕", icon: "🍰", points: 35, good: true, speed: 265, radius: 24 }),
  Object.freeze({ id: "chili", label: "魔鬼辣椒", icon: "🌶️", points: 0, good: false, speed: 240, radius: 21 }),
]);

/**
 * Create initial pure state for the 2D tea-party catch mini-game.
 */
export function createMinigameState({
  width = 560,
  height = 620,
  durationSec = 45,
  lives = 3,
} = {}) {
  const safeW = Number.isFinite(width) && width > 0 ? width : 560;
  const safeH = Number.isFinite(height) && height > 0 ? height : 620;
  const trayWidth = 116;

  return {
    width: safeW,
    height: safeH,
    status: "idle", // "idle" | "playing" | "gameover"
    score: 0,
    combo: 0,
    maxCombo: 0,
    lives: Number.isFinite(lives) && lives > 0 ? Math.floor(lives) : 3,
    timeLeft: Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 45,
    trayX: safeW / 2,
    trayY: safeH - 52,
    trayWidth,
    trayHeight: 20,
    spawnTimer: 0.4,
    nextItemId: 1,
    items: [],
    popups: [],
    reaction: { expr: "default", timer: 0 },
  };
}

/**
 * Spawn a falling item inside stage bounds.
 */
export function spawnMinigameItem(state, rng = Math.random) {
  const r = clamp(Number(rng()), 0, 0.999999);
  // 22% chili, 35% tea, 28% macaron, 15% cake
  let template = MINIGAME_ITEMS[0];
  if (r < 0.22) template = MINIGAME_ITEMS[3];
  else if (r < 0.57) template = MINIGAME_ITEMS[0];
  else if (r < 0.85) template = MINIGAME_ITEMS[1];
  else template = MINIGAME_ITEMS[2];

  const margin = 36;
  const span = Math.max(40, (state?.width || 560) - margin * 2);
  const x = margin + clamp(Number(rng()), 0, 1) * span;
  const speedBoost = 1 + Math.min(0.45, (state?.score || 0) / 800);

  return {
    uid: state.nextItemId++,
    ...template,
    x,
    y: -24,
    speed: template.speed * speedBoost,
    rot: (clamp(Number(rng()), 0, 1) - 0.5) * 0.5,
  };
}

/**
 * Advance one frame of minigame physics, collisions, scoring, and avatar reactions.
 */
export function stepMinigameFrame(
  prevState,
  dt,
  { targetTrayX = null, rng = Math.random } = {}
) {
  const state = {
    ...prevState,
    items: [...(prevState.items || [])],
    popups: [...(prevState.popups || [])],
    reaction: { ...(prevState.reaction || { expr: "default", timer: 0 }) },
  };
  const events = [];

  const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
  if (state.status !== "playing") {
    return { state, events };
  }

  // Update reaction timer
  if (state.reaction.timer > 0) {
    state.reaction.timer = Math.max(0, state.reaction.timer - safeDt);
    if (state.reaction.timer === 0) {
      state.reaction.expr = "default";
    }
  }

  // Move tray smoothly toward target
  const halfTray = state.trayWidth / 2;
  if (Number.isFinite(targetTrayX)) {
    const clampedTarget = clamp(targetTrayX, halfTray + 8, state.width - halfTray - 8);
    state.trayX = lerp(state.trayX, clampedTarget, 1 - Math.exp(-22 * safeDt));
  }

  // Countdown
  state.timeLeft = Math.max(0, state.timeLeft - safeDt);
  if (state.timeLeft <= 0) {
    state.status = "gameover";
    events.push({ type: "gameover", reason: "timeout" });
    return { state, events };
  }

  // Spawn items
  state.spawnTimer -= safeDt;
  if (state.spawnTimer <= 0) {
    state.items.push(spawnMinigameItem(state, rng));
    const cadence = Math.max(0.36, 0.85 - Math.min(0.42, state.score / 1000));
    state.spawnTimer = cadence;
  }

  // Update popups
  state.popups = state.popups
    .map((p) => ({ ...p, y: p.y - 38 * safeDt, life: p.life - safeDt }))
    .filter((p) => p.life > 0);

  // Move items & test collisions
  const remaining = [];
  const trayTop = state.trayY - state.trayHeight / 2;
  const trayBottom = state.trayY + state.trayHeight / 2;

  for (const item of state.items) {
    const nextItem = { ...item, y: item.y + item.speed * safeDt };
    const hitX = Math.abs(nextItem.x - state.trayX) <= halfTray + nextItem.radius * 0.72;
    const hitY =
      nextItem.y + nextItem.radius * 0.6 >= trayTop &&
      nextItem.y - nextItem.radius * 0.6 <= trayBottom;

    if (hitX && hitY) {
      if (nextItem.good) {
        state.combo += 1;
        state.maxCombo = Math.max(state.maxCombo, state.combo);
        const mult = 1 + Math.floor(state.combo / 5) * 0.25;
        const gained = Math.round(nextItem.points * mult);
        state.score += gained;
        state.reaction = {
          expr: nextItem.id === "cake" || state.combo >= 5 ? "sparkle" : "happy",
          timer: 1.1,
        };
        state.popups.push({
          x: nextItem.x,
          y: trayTop - 10,
          text: state.combo >= 3 ? `+${gained} (${state.combo}连击!)` : `+${gained}`,
          color: "#ffd166",
          life: 0.85,
        });
        events.push({ type: "catch_good", item: nextItem, gained, combo: state.combo });
      } else {
        state.lives = Math.max(0, state.lives - 1);
        state.combo = 0;
        state.reaction = { expr: "surprised", timer: 1.3 };
        state.popups.push({
          x: nextItem.x,
          y: trayTop - 10,
          text: "好辣! -1 ❤️",
          color: "#ff6b8b",
          life: 0.95,
        });
        events.push({ type: "catch_bad", item: nextItem, lives: state.lives });
        if (state.lives <= 0) {
          state.status = "gameover";
          events.push({ type: "gameover", reason: "lives" });
        }
      }
      continue;
    }

    if (nextItem.y - nextItem.radius > state.height) {
      if (nextItem.good) {
        state.combo = 0;
        state.reaction = { expr: "sweat", timer: 0.7 };
        events.push({ type: "miss_good", item: nextItem });
      }
      continue;
    }

    remaining.push(nextItem);
  }

  state.items = remaining;
  return { state, events };
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function drawMinigameCanvas(ctx, state, backdrop = null) {
  const { width, height } = state;
  ctx.clearRect(0, 0, width, height);

  // 1. Tea-party parlor backdrop gradient + warm spotlight
  const grad = ctx.createLinearGradient(0, 0, 0, height);
  grad.addColorStop(0, "#24162b");
  grad.addColorStop(0.55, "#191224");
  grad.addColorStop(1, "#100c18");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  const glow = ctx.createRadialGradient(width / 2, height * 0.38, 20, width / 2, height * 0.42, width * 0.62);
  glow.addColorStop(0, "rgba(255, 107, 139, 0.22)");
  glow.addColorStop(0.6, "rgba(155, 93, 229, 0.08)");
  glow.addColorStop(1, "rgba(16, 12, 24, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  // Subtle gothic arch framing + floating tea-party sparkles
  ctx.save();
  ctx.strokeStyle = "rgba(255, 227, 234, 0.08)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(18, 18, width - 36, height - 36, [180, 180, 16, 16]);
  ctx.stroke();

  const t = backdrop?.timeSec || 0;
  for (let i = 0; i < 12; i++) {
    const sx = ((i * 97 + t * (8 + (i % 3) * 4)) % (width - 60)) + 30;
    const sy = ((i * 73 + Math.sin(t * 0.9 + i) * 18) % (height - 140)) + 40;
    ctx.fillStyle = i % 2 === 0 ? "rgba(255, 209, 102, 0.22)" : "rgba(255, 138, 161, 0.2)";
    ctx.beginPath();
    ctx.arc(sx, sy, 1.8 + (i % 3) * 0.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // 2. Live2D Maid as interactive background illustration
  if (backdrop?.images && backdrop?.rig) {
    ctx.save();
    ctx.globalAlpha = state.status === "playing" ? 0.34 : 0.45;
    ctx.translate(0, 26);
    renderAvatarFrame(ctx, {
      images: backdrop.images,
      rig: backdrop.rig,
      state: backdrop.avatarState,
      xform: backdrop.xform,
      expr: backdrop.expr,
      dt: backdrop.dt || 0,
      showShadow: false,
      showRigOverlay: false,
      paddingRatio: 0.96,
    });
    ctx.restore();
  }

  // 3. Tea table runner at the bottom
  ctx.save();
  const tableGrad = ctx.createLinearGradient(0, state.trayY + 10, 0, height);
  tableGrad.addColorStop(0, "rgba(74, 28, 48, 0.55)");
  tableGrad.addColorStop(1, "rgba(24, 12, 22, 0.85)");
  ctx.fillStyle = tableGrad;
  ctx.fillRect(0, state.trayY + 12, width, height - state.trayY);
  ctx.strokeStyle = "rgba(255, 138, 161, 0.25)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, state.trayY + 12);
  ctx.lineTo(width, state.trayY + 12);
  ctx.stroke();
  ctx.restore();

  // 4. Falling items
  for (const item of state.items) {
    ctx.save();
    ctx.translate(item.x, item.y);
    ctx.rotate(item.rot);
    ctx.beginPath();
    ctx.arc(0, 0, item.radius + 2, 0, Math.PI * 2);
    ctx.fillStyle = item.good ? "rgba(28, 22, 40, 0.72)" : "rgba(72, 16, 28, 0.8)";
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = item.good ? "rgba(255, 227, 234, 0.42)" : "rgba(255, 92, 122, 0.65)";
    ctx.stroke();
    ctx.font = "28px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(item.icon, 0, 2);
    ctx.restore();
  }

  // 5. Silver tea tray
  const tx = state.trayX - state.trayWidth / 2;
  const ty = state.trayY - state.trayHeight / 2;
  ctx.save();
  const trayGrad = ctx.createLinearGradient(tx, ty, tx, ty + state.trayHeight);
  trayGrad.addColorStop(0, "#fff0f4");
  trayGrad.addColorStop(0.5, "#ff8aa1");
  trayGrad.addColorStop(1, "#d84768");
  ctx.fillStyle = trayGrad;
  ctx.beginPath();
  ctx.roundRect(tx, ty, state.trayWidth, state.trayHeight, 10);
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();

  // Score popups
  for (const p of state.popups) {
    ctx.save();
    ctx.globalAlpha = clamp(p.life / 0.85, 0, 1);
    ctx.font = '800 16px "Inter", "PingFang SC", sans-serif';
    ctx.textAlign = "center";
    ctx.fillStyle = p.color;
    ctx.fillText(p.text, p.x, p.y);
    ctx.restore();
  }

  // Idle / Gameover overlay
  if (state.status !== "playing") {
    ctx.save();
    ctx.fillStyle = "rgba(10, 10, 18, 0.72)";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.font = '800 28px "Inter", "PingFang SC", sans-serif';
    ctx.fillText(
      state.status === "gameover" ? "茶会结束！" : "女仆茶会接茶挑战",
      width / 2,
      height / 2 - 26
    );
    ctx.fillStyle = "#ffd166";
    ctx.font = '600 18px "Inter", "PingFang SC", sans-serif';
    ctx.fillText(
      state.status === "gameover"
        ? `最终得分：${state.score} · 最高连击：${state.maxCombo}`
        : "移动鼠标或 ←/→ 方向键接住红茶与甜点，躲开辣椒！",
      width / 2,
      height / 2 + 14
    );
    ctx.restore();
  }
}

function buildMinigameMarkup() {
  return `
    <div class="app-shell minigame-shell">
      <main class="stage-panel minigame-stage" data-bg="studio">
        <header class="stage-header">
          <div class="brand">
            <span class="badge">TEA PARTY GAME</span>
            <h1 id="gameTitle"></h1>
          </div>
          <div class="game-hud">
            <span class="hud-pill">得分 <strong id="gameScore">0</strong></span>
            <span class="hud-pill">连击 <strong id="gameCombo">0</strong></span>
            <span class="hud-pill">生命 <strong id="gameLives">❤️❤️❤️</strong></span>
            <span class="hud-pill">剩余 <strong id="gameTime">45s</strong></span>
          </div>
        </header>

        <div class="minigame-canvas-wrap">
          <canvas id="minigameCanvas" width="560" height="620"></canvas>
        </div>
      </main>

      <aside class="control-panel">
        <section class="panel-section">
          <h2>Live2D 实时应援</h2>
          <div class="mini-avatar-box">
            <canvas id="gameAvatarCanvas" width="300" height="360"></canvas>
            <div class="speech-bubble" id="gameSpeechBubble"></div>
          </div>
        </section>

        <section class="panel-section">
          <h2>游戏控制</h2>
          <div class="export-actions">
            <button type="button" class="action-btn primary" id="gameStartBtn">▶ 开始茶会挑战</button>
          </div>
          <p class="export-note" id="gameStatusNote">使用鼠标左右移动或键盘 A/D、←/→ 控制托盘。</p>
        </section>

        <section class="panel-section">
          <h2>道具说明</h2>
          <div class="item-legend">
            <div><span>🍵 红茶</span><strong>+10</strong></div>
            <div><span>🧁 马卡龙</span><strong>+20</strong></div>
            <div><span>🍰 金箔蛋糕</span><strong>+35</strong></div>
            <div><span>🌶️ 魔鬼辣椒</span><strong>-1 ❤️</strong></div>
          </div>
        </section>
      </aside>
    </div>
  `;
}

export function createMinigameMode() {
  let mounted = false;
  let rafId = null;
  let lastTime = 0;
  let cleanups = [];
  let hostContainer = null;
  let activeVoicePlayer = null;
  let bubbleTimer = null;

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

      container.innerHTML = buildMinigameMarkup();

      const titleEl = container.querySelector("#gameTitle");
      const scoreEl = container.querySelector("#gameScore");
      const comboEl = container.querySelector("#gameCombo");
      const livesEl = container.querySelector("#gameLives");
      const timeEl = container.querySelector("#gameTime");
      const gameCanvas = container.querySelector("#minigameCanvas");
      const gameCtx = gameCanvas?.getContext?.("2d");
      const avatarCanvas = container.querySelector("#gameAvatarCanvas");
      const avatarCtx = avatarCanvas?.getContext?.("2d");
      const bubbleEl = container.querySelector("#gameSpeechBubble");
      const startBtn = container.querySelector("#gameStartBtn");
      const statusNote = container.querySelector("#gameStatusNote");

      const charName = pack?.manifest?.name || "Live2D 角色";
      if (titleEl) titleEl.textContent = `${charName} · 2D 茶会接茶`;

      let gameState = createMinigameState({ width: 560, height: 620 });
      let targetTrayX = gameState.trayX;
      const keysHeld = new Set();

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

      const showBubble = (text, durationMs = 2400) => {
        if (!bubbleEl || !text) return;
        bubbleEl.textContent = text;
        bubbleEl.classList.add("visible");
        if (bubbleTimer !== null) clearTimeout(bubbleTimer);
        bubbleTimer = setTimeout(() => {
          bubbleEl?.classList?.remove?.("visible");
          bubbleTimer = null;
        }, durationMs);
      };

      const syncHud = () => {
        if (scoreEl) scoreEl.textContent = String(gameState.score);
        if (comboEl) comboEl.textContent = String(gameState.combo);
        if (livesEl) livesEl.textContent = gameState.lives > 0 ? "❤️".repeat(gameState.lives) : "💔";
        if (timeEl) timeEl.textContent = `${Math.ceil(gameState.timeLeft)}s`;
      };

      const startGame = () => {
        gameState = createMinigameState({ width: 560, height: 620 });
        gameState.status = "playing";
        targetTrayX = gameState.trayX;
        if (startBtn) startBtn.textContent = "🔄 重新开始";
        if (statusNote) statusNote.textContent = "接住红茶与甜点累计连击，小心辣椒！";
        showBubble("茶会开始啦，接稳哦！");
        syncHud();
      };

      addListener(startBtn, "click", startGame);

      addListener(gameCanvas, "pointermove", (e) => {
        if (!gameCanvas) return;
        const rect = gameCanvas.getBoundingClientRect();
        if (!rect.width) return;
        targetTrayX = ((e.clientX - rect.left) / rect.width) * gameState.width;
      });

      if (typeof globalThis.window !== "undefined") {
        addListener(globalThis.window, "keydown", (e) => {
          keysHeld.add(e.key.toLowerCase());
        });
        addListener(globalThis.window, "keyup", (e) => {
          keysHeld.delete(e.key.toLowerCase());
        });
      }

      syncHud();
      lastTime = nowMs();

      const tick = (now) => {
        if (!mounted) return;
        const dt = clamp((now - lastTime) / 1000, 0.001, 0.05);
        lastTime = now;
        const timeSec = now / 1000;

        if (gameState.status === "playing") {
          const moveSpeed = 420 * dt;
          if (keysHeld.has("arrowleft") || keysHeld.has("a")) {
            targetTrayX = clamp(targetTrayX - moveSpeed, 58, gameState.width - 58);
          }
          if (keysHeld.has("arrowright") || keysHeld.has("d")) {
            targetTrayX = clamp(targetTrayX + moveSpeed, 58, gameState.width - 58);
          }

          const step = stepMinigameFrame(gameState, dt, { targetTrayX });
          gameState = step.state;
          syncHud();

          for (const ev of step.events) {
            if (ev.type === "catch_good" && ev.combo === 5) {
              showBubble("好厉害！5 连击达成✨");
            } else if (ev.type === "catch_bad") {
              showBubble("哇！好辣！小心辣椒呀💦");
            } else if (ev.type === "gameover") {
              if (statusNote) {
                statusNote.textContent = `挑战结束！最终得分 ${gameState.score}，最高连击 ${gameState.maxCombo}`;
              }
              const voices = pack.manifest?.voices || [];
              const endVoice = voices[0];
              if (endVoice) {
                showBubble(endVoice.text);
                activeVoicePlayer?.playLine?.({
                  text: endVoice.text,
                  audioSrc: endVoice.audioUrl || undefined,
                  speedRate: 1.0,
                });
              }
            }
          }
        }

        // Update Live2D companion (shared by main stage backdrop & sidebar preview)
        const normTray = clamp((gameState.trayX / gameState.width - 0.5) * 2, -1, 1);
        avatarState.lookX = stepSpring(avatarState.lookX, normTray * 0.85, dt, 110, 15);
        avatarState.lookY = stepSpring(avatarState.lookY, 0.25, dt, 110, 15);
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

        const lipSample = activeVoicePlayer?.sampleLipLevel?.(now) ?? 0;
        avatarState.lipLevel = lerp(avatarState.lipLevel, lipSample, 1 - Math.exp(-20 * dt));

        const expr = resolveExpressionState({
          expression: gameState.reaction.expr || "default",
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

        if (gameCtx) {
          drawMinigameCanvas(gameCtx, gameState, {
            images,
            rig: pack.rig,
            avatarState,
            xform,
            expr,
            dt,
            timeSec,
          });
        }

        if (avatarCtx && avatarCanvas) {
          avatarCtx.clearRect(0, 0, avatarCanvas.width, avatarCanvas.height);
          renderAvatarFrame(avatarCtx, {
            images,
            rig: pack.rig,
            state: avatarState,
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
      if (bubbleTimer !== null) {
        clearTimeout(bubbleTimer);
        bubbleTimer = null;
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