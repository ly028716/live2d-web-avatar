import {
  clamp,
  lerp,
  stepSpring,
  resolveExpressionState,
  computeLayerTransforms,
  computeLipLevelFromSpectrum,
  pickPreferredVoice,
} from "./rig.js";

const PART_NAMES = [
  "body_base",
  "twintail_left",
  "twintail_right",
  "front_hair",
  "eye_open",
  "eye_half",
  "eye_wink",
  "eye_closed",
  "mouth_neutral",
  "mouth_smile",
  "mouth_happy",
  "mouth_surprised",
];

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function main() {
  const rigRes = await fetch("./assets/rig.json");
  const rig = await rigRes.json();

  const images = {};
  await Promise.all(
    PART_NAMES.map(async (name) => {
      images[name] = await loadImage(`./assets/${name}.png`);
    })
  );

  // Populate extracted parts inspector strip
  const partsStrip = document.getElementById("partsStrip");
  for (const name of PART_NAMES) {
    const item = document.createElement("div");
    item.className = "part-thumb";
    item.innerHTML = `<img src="./assets/${name}.png" alt="${name}" /><span>${name.replace("_", " ")}</span>`;
    partsStrip.appendChild(item);
  }

  const canvas = document.getElementById("avatarCanvas");
  const ctx = canvas.getContext("2d");
  const speechBubble = document.getElementById("speechBubble");
  const lipMeter = document.getElementById("lipMeter");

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
    particles: [],
    nextBlinkAt: performance.now() + 2600,
    blinkStart: -1,
    blinkDuration: 190,
    synthSpeechUntil: 0,
    voicePlaying: false,
    voiceAnalyser: null,
    voiceData: null,
    lipLevel: 0,
    trackEnabled: true,
    blinkEnabled: true,
    physicsEnabled: true,
    rigOverlay: false,
    micActive: false,
    micAnalyser: null,
    micData: null,
  };

  // Wire UI controls
  const exprButtons = document.querySelectorAll("#expressionGrid .chip");
  exprButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.expression = btn.dataset.expr;
      state.autoExpressionUntil = 0;
      exprButtons.forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  document.getElementById("toggleTrack").addEventListener("change", (e) => {
    state.trackEnabled = e.target.checked;
  });
  document.getElementById("toggleBlink").addEventListener("change", (e) => {
    state.blinkEnabled = e.target.checked;
  });
  document.getElementById("togglePhysics").addEventListener("change", (e) => {
    state.physicsEnabled = e.target.checked;
  });
  document.getElementById("toggleRigOverlay").addEventListener("change", (e) => {
    state.rigOverlay = e.target.checked;
  });

  const stagePanel = document.getElementById("stagePanel");
  document.querySelectorAll("#bgRow .bg-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      stagePanel.dataset.bg = btn.dataset.bg;
      document
        .querySelectorAll("#bgRow .bg-chip")
        .forEach((b) => b.classList.toggle("active", b === btn));
    });
  });

  // Speech lines (pre-generated cute neural voice + Web Audio lip-sync, with browser TTS fallback)
  let bubbleTimer = null;
  const voiceAudio = new Audio();
  voiceAudio.preload = "auto";
  let voiceAudioCtx = null;

  function ensureVoiceAnalyser() {
    if (state.voiceAnalyser) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    voiceAudioCtx = new AudioCtx();
    const src = voiceAudioCtx.createMediaElementSource(voiceAudio);
    const analyser = voiceAudioCtx.createAnalyser();
    analyser.fftSize = 256;
    src.connect(analyser);
    analyser.connect(voiceAudioCtx.destination);
    state.voiceAnalyser = analyser;
    state.voiceData = new Uint8Array(analyser.frequencyBinCount);
  }

  function hideBubbleAfter(delayMs) {
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => {
      speechBubble.hidden = true;
    }, delayMs);
  }

  voiceAudio.addEventListener("ended", () => {
    state.voicePlaying = false;
    hideBubbleAfter(700);
  });

  function speakWithSpeechSynthesis(text) {
    const durationMs = Math.max(1800, text.length * 145);
    state.synthSpeechUntil = performance.now() + durationMs;

    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "zh-CN";
      const preferred = pickPreferredVoice(window.speechSynthesis.getVoices(), "zh");
      if (preferred) utter.voice = preferred;
      utter.pitch = 1.15;
      utter.rate = 1.02;
      utter.onend = () => {
        state.synthSpeechUntil = 0;
      };
      window.speechSynthesis.speak(utter);
    }

    hideBubbleAfter(durationMs + 700);
  }

  async function speakLine(text, voiceKey) {
    speechBubble.textContent = text;
    speechBubble.hidden = false;
    clearTimeout(bubbleTimer);
    state.synthSpeechUntil = 0;
    if ("speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }

    if (voiceKey) {
      try {
        ensureVoiceAnalyser();
        if (voiceAudioCtx && voiceAudioCtx.state === "suspended") {
          await voiceAudioCtx.resume();
        }
        voiceAudio.pause();
        voiceAudio.src = `./assets/voices/${voiceKey}.mp3`;
        voiceAudio.currentTime = 0;
        await voiceAudio.play();
        state.voicePlaying = true;
        return;
      } catch {
        state.voicePlaying = false;
      }
    }

    speakWithSpeechSynthesis(text);
  }

  document.querySelectorAll(".voice-btn").forEach((btn) => {
    btn.addEventListener("click", () => speakLine(btn.dataset.line, btn.dataset.voice));
  });

  // Microphone lip-sync
  const micBtn = document.getElementById("micBtn");
  micBtn.addEventListener("click", async () => {
    if (state.micActive) {
      state.micActive = false;
      micBtn.classList.remove("active");
      micBtn.textContent = "🎙️ 开启麦克风实时口型";
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const audioCtx = new AudioContext();
      const src = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      state.micAnalyser = analyser;
      state.micData = new Uint8Array(analyser.frequencyBinCount);
      state.micActive = true;
      micBtn.classList.add("active");
      micBtn.textContent = "🟢 麦克风口型同步中 (点击关闭)";
    } catch {
      micBtn.textContent = "⚠️ 无法访问麦克风";
      setTimeout(() => {
        micBtn.textContent = "🎙️ 开启麦克风实时口型";
      }, 2000);
    }
  });

  // Pointer tracking & click hit-testing
  let lastPointerX = 0;
  function toRigCoords(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const scale = Math.min(rect.width / rig.canvas.width, rect.height / rig.canvas.height) * 0.92;
    const drawW = rig.canvas.width * scale;
    const drawH = rig.canvas.height * scale;
    const originX = rect.left + (rect.width - drawW) / 2;
    const originY = rect.top + (rect.height - drawH) / 2;
    return {
      rx: (clientX - originX) / scale,
      ry: (clientY - originY) / scale,
      nx: clamp(((clientX - rect.left) / rect.width - 0.5) * 2, -1, 1),
      ny: clamp(((clientY - rect.top) / rect.height - 0.35) * 2, -1, 1),
    };
  }

  canvas.addEventListener("pointermove", (e) => {
    const { nx, ny } = toRigCoords(e.clientX, e.clientY);
    if (state.trackEnabled) {
      state.targetLookX = nx;
      state.targetLookY = ny;
    }
    const dx = clamp((e.clientX - lastPointerX) * 0.0025, -0.18, 0.18);
    lastPointerX = e.clientX;
    if (state.physicsEnabled) {
      state.twintailLeft.velocity += dx * 6.5;
      state.twintailRight.velocity += dx * 6.5;
    }
  });

  canvas.addEventListener("pointerleave", () => {
    state.targetLookX = 0;
    state.targetLookY = 0;
  });

  canvas.addEventListener("pointerdown", (e) => {
    const { rx, ry } = toRigCoords(e.clientX, e.clientY);
    if (rx < 0 || rx > rig.canvas.width || ry < 0 || ry > rig.canvas.height) return;

    if (ry < 215 && rx > 155 && rx < 330) {
      // Head pat!
      state.bounceY.velocity += 130;
      state.patBoost = 1.0;
      state.prevExpression = state.expression;
      state.expression = "wink";
      state.autoExpressionUntil = performance.now() + 900;
      for (let i = 0; i < 6; i++) {
        state.particles.push({
          x: rx + (Math.random() - 0.5) * 70,
          y: ry - 15 + (Math.random() - 0.5) * 25,
          vy: -38 - Math.random() * 28,
          vx: (Math.random() - 0.5) * 24,
          life: 1.0,
          text: i % 2 === 0 ? "♥" : "✨",
        });
      }
    } else {
      // Poke twin-tails or outfit!
      const side = rx < rig.canvas.width / 2 ? -1 : 1;
      state.twintailLeft.velocity += side * 2.4;
      state.twintailRight.velocity += side * 2.4;
      state.bounceY.velocity -= 80;
      state.prevExpression = state.expression;
      state.expression = "surprised";
      state.autoExpressionUntil = performance.now() + 850;
    }
  });

  // Draw a twin-tail with segmented wave deformation so tips sway fluidly
  function drawSegmentedTwintail(img, x0, y0, pivotX, pivotY, baseAngle, wavePhase) {
    const strips = 10;
    const sh = img.height / strips;
    for (let i = 0; i < strips; i++) {
      const sy = i * sh;
      const t = i / (strips - 1);
      const wave = Math.sin(wavePhase - i * 0.42) * 0.035 * t;
      const angle = baseAngle * (0.45 + 0.85 * t) + wave;
      const offsetX = Math.sin(angle) * (sy * 0.14);

      ctx.save();
      ctx.translate(pivotX + offsetX, pivotY);
      ctx.rotate(angle);
      ctx.drawImage(
        img,
        0,
        sy,
        img.width,
        sh + 0.8,
        x0 - pivotX,
        y0 - pivotY + sy,
        img.width,
        sh + 0.8
      );
      ctx.restore();
    }
  }

  function drawBlush(cx, cy, alpha) {
    if (alpha <= 0.02) return;
    ctx.save();
    for (const dx of [-37, 37]) {
      const grad = ctx.createRadialGradient(cx + dx, cy, 2, cx + dx, cy, 18);
      grad.addColorStop(0, `rgba(255, 105, 135, ${alpha * 0.65})`);
      grad.addColorStop(1, "rgba(255, 105, 135, 0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(cx + dx, cy, 18, 10, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function resizeCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
  }
  window.addEventListener("resize", resizeCanvas);
  resizeCanvas();

  let lastTime = performance.now();
  function frame(now) {
    const dt = (now - lastTime) / 1000;
    lastTime = now;
    const tSec = now / 1000;

    if (state.autoExpressionUntil > 0 && now > state.autoExpressionUntil) {
      state.expression = state.prevExpression;
      state.autoExpressionUntil = 0;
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
    let targetLip = 0;
    if (state.micActive && state.micAnalyser) {
      state.micAnalyser.getByteFrequencyData(state.micData);
      targetLip = computeLipLevelFromSpectrum(state.micData);
    } else if (state.voicePlaying && state.voiceAnalyser) {
      state.voiceAnalyser.getByteFrequencyData(state.voiceData);
      targetLip = computeLipLevelFromSpectrum(state.voiceData);
    } else if (now < state.synthSpeechUntil) {
      targetLip = clamp(
        0.45 + 0.4 * Math.sin(tSec * 22) + 0.2 * Math.cos(tSec * 35),
        0.08,
        0.95
      );
    }
    state.lipLevel = lerp(state.lipLevel, targetLip, 0.35);
    lipMeter.style.width = `${Math.round(state.lipLevel * 100)}%`;

    // Physics step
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

    // Render
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const scale =
      Math.min(canvas.width / rig.canvas.width, canvas.height / rig.canvas.height) * 0.92;
    const originX = (canvas.width - rig.canvas.width * scale) / 2;
    const originY = (canvas.height - rig.canvas.height * scale) / 2;

    ctx.save();
    ctx.translate(originX, originY);
    ctx.scale(scale, scale);

    // Subtle ground shadow
    ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
    ctx.beginPath();
    ctx.ellipse(243, 725, 115, 14, 0, 0, Math.PI * 2);
    ctx.fill();

    // 1. Body + Breathing + Head sway
    const bodyPivot = rig.pivots.body;
    ctx.save();
    ctx.translate(bodyPivot.x + xform.body.offsetX, bodyPivot.y + xform.body.offsetY);
    ctx.rotate(xform.body.rotate);
    ctx.scale(xform.body.scaleX, xform.body.scaleY);
    ctx.translate(-bodyPivot.x, -bodyPivot.y);

    // 1a. Back twin-tails (with segmented physics wave)
    const lt = rig.pivots.twintail_left;
    drawSegmentedTwintail(
      images.twintail_left,
      lt.x0,
      lt.y0,
      lt.x + xform.head.offsetX * 0.5,
      lt.y + xform.head.offsetY * 0.5,
      xform.twintailLeft.baseRotate,
      xform.twintailLeft.wavePhase
    );
    const rt = rig.pivots.twintail_right;
    drawSegmentedTwintail(
      images.twintail_right,
      rt.x0,
      rt.y0,
      rt.x + xform.head.offsetX * 0.5,
      rt.y + xform.head.offsetY * 0.5,
      xform.twintailRight.baseRotate,
      xform.twintailRight.wavePhase
    );

    // 1b. Character base
    ctx.drawImage(images.body_base, 0, 0);

    // 2. Face layers (2.5D parallax)
    const headPivot = rig.pivots.head;
    ctx.save();
    ctx.translate(headPivot.x + xform.head.offsetX * 0.35, headPivot.y + xform.head.offsetY * 0.35);
    ctx.rotate(xform.head.rotate * 0.45);
    ctx.scale(xform.head.scaleX, 1);
    ctx.translate(-headPivot.x, -headPivot.y);

    // Blush
    drawBlush(
      rig.pivots.eyes.cx + xform.eyes.offsetX * 0.7,
      rig.pivots.eyes.cy + 20 + xform.eyes.offsetY * 0.7,
      expr.blushAlpha
    );

    // Eyes
    const eyeImg = images[expr.eyeKey] || images.eye_open;
    const ex = rig.pivots.eyes.cx - eyeImg.width / 2 + xform.eyes.offsetX;
    const ey = rig.pivots.eyes.cy - eyeImg.height / 2 + xform.eyes.offsetY + expr.browOffsetY;
    ctx.drawImage(eyeImg, ex, ey);

    // Mouth
    const mouthImg = images[expr.mouthKey] || images.mouth_smile;
    const mx = rig.pivots.mouth.cx - mouthImg.width / 2 + xform.mouth.offsetX;
    const my = rig.pivots.mouth.cy - mouthImg.height / 2 + xform.mouth.offsetY;
    ctx.drawImage(mouthImg, mx, my);

    // Front hair (2.5D foreground parallax over eyes/face)
    const fhImg = images.front_hair;
    const fhPivot = rig.pivots.front_hair;
    if (fhImg && fhPivot) {
      const fhx = fhPivot.cx - fhImg.width / 2 + xform.frontHair.offsetX;
      const fhy = fhPivot.cy - fhImg.height / 2 + xform.frontHair.offsetY;
      ctx.drawImage(fhImg, fhx, fhy);
    }

    ctx.restore();
    ctx.restore();

    // 3. Particles (hearts/sparkles on head pat)
    state.particles = state.particles.filter((p) => p.life > 0);
    for (const p of state.particles) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.life -= dt * 1.1;
      ctx.save();
      ctx.globalAlpha = clamp(p.life, 0, 1);
      ctx.font = "20px sans-serif";
      ctx.fillStyle = p.text === "♥" ? "#ff6b8b" : "#ffd166";
      ctx.fillText(p.text, p.x, p.y);
      ctx.restore();
    }

    // 4. Optional Rig / Bone Debug Overlay
    if (state.rigOverlay) {
      ctx.save();
      ctx.strokeStyle = "rgba(80, 230, 190, 0.85)";
      ctx.fillStyle = "#50e6be";
      ctx.lineWidth = 1.6;
      const pts = [
        ["BODY", bodyPivot.x, bodyPivot.y],
        ["HEAD", headPivot.x + xform.head.offsetX, headPivot.y + xform.head.offsetY],
        ["EYES", rig.pivots.eyes.cx + xform.eyes.offsetX, rig.pivots.eyes.cy + xform.eyes.offsetY],
        ["MOUTH", rig.pivots.mouth.cx + xform.mouth.offsetX, rig.pivots.mouth.cy + xform.mouth.offsetY],
        ...(rig.pivots.front_hair
          ? [
              [
                "F_HAIR",
                rig.pivots.front_hair.cx + xform.frontHair.offsetX,
                rig.pivots.front_hair.cy + xform.frontHair.offsetY,
              ],
            ]
          : []),
        ["L_TAIL", lt.x, lt.y],
        ["R_TAIL", rt.x, rt.y],
      ];
      for (const [label, px, py] of pts) {
        ctx.beginPath();
        ctx.arc(px, py, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = "11px monospace";
        ctx.fillText(label, px + 8, py + 4);
      }
      ctx.restore();
    }

    ctx.restore();
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

main().catch((err) => {
  console.error("Failed to initialize 2.5D Live2D stage:", err);
});
