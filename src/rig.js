/**
 * Pure 2.5D Live2D rigging math, spring physics, blink state machine,
 * and expression/lip-sync resolvers.
 */

export const EXPRESSIONS = {
  default: {
    label: "默认微笑",
    eyeKey: "eye_open",
    mouthKey: "mouth_smile",
    blushAlpha: 0.15,
    browOffsetY: 0,
  },
  happy: {
    label: "开心",
    eyeKey: "eye_open",
    mouthKey: "mouth_happy",
    blushAlpha: 0.45,
    browOffsetY: -2.0,
  },
  wink: {
    label: "眨眼",
    eyeKey: "eye_wink",
    mouthKey: "mouth_smile",
    blushAlpha: 0.35,
    browOffsetY: -1.0,
  },
  surprised: {
    label: "惊讶",
    eyeKey: "eye_open",
    mouthKey: "mouth_surprised",
    blushAlpha: 0.1,
    browOffsetY: -3.5,
  },
  shy: {
    label: "害羞",
    eyeKey: "eye_half",
    mouthKey: "mouth_neutral",
    blushAlpha: 0.72,
    browOffsetY: 1.2,
  },
};

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a, b, t) {
  return a + (b - a) * clamp(t, 0, 1);
}

/**
 * Advance a 1D damped spring toward `target`.
 */
export function stepSpring(state, target, dt, stiffness = 140, damping = 16) {
  const safeDt = clamp(dt, 0, 0.05);
  const force = (target - state.value) * stiffness;
  const accel = force - state.velocity * damping;
  const velocity = state.velocity + accel * safeDt;
  const value = state.value + velocity * safeDt;
  return { value, velocity };
}

/**
 * Determine which eye sprite to display during an auto-blink cycle.
 * `blinkPhase` in [0, 1) where 0..0.16 is the blink window.
 */
export function computeBlinkEyeKey(baseEyeKey, blinkProgress, autoBlinkEnabled = true) {
  if (!autoBlinkEnabled || baseEyeKey === "eye_wink" || baseEyeKey === "eye_closed") {
    return baseEyeKey;
  }
  if (blinkProgress < 0 || blinkProgress >= 1) {
    return baseEyeKey;
  }
  // 0.0 -> 0.25: half, 0.25 -> 0.65: closed, 0.65 -> 1.0: half
  if (blinkProgress < 0.25) return "eye_half";
  if (blinkProgress < 0.65) return "eye_closed";
  return "eye_half";
}

/**
 * Resolve the active eye/mouth sprites and blush intensity given expression + lip-sync.
 */
export function resolveExpressionState({
  expression = "default",
  lipLevel = 0,
  blinkProgress = -1,
  autoBlink = true,
  patBoost = 0,
}) {
  const preset = EXPRESSIONS[expression] || EXPRESSIONS.default;
  const eyeKey = computeBlinkEyeKey(preset.eyeKey, blinkProgress, autoBlink);

  let mouthKey = preset.mouthKey;
  if (lipLevel > 0.55) {
    mouthKey = "mouth_happy";
  } else if (lipLevel > 0.22) {
    mouthKey = "mouth_surprised";
  } else if (lipLevel > 0.06) {
    mouthKey = "mouth_smile";
  }

  const blushAlpha = clamp(preset.blushAlpha + patBoost * 0.45, 0, 0.9);
  return {
    eyeKey,
    mouthKey,
    blushAlpha,
    browOffsetY: preset.browOffsetY,
  };
}

/**
 * Compute 2.5D layer transforms for breathing, head look-at, and twin-tail sway.
 */
export function computeLayerTransforms({
  time = 0,
  lookX = 0, // -1..1
  lookY = 0, // -1..1
  twintailLeftAngle = 0,
  twintailRightAngle = 0,
  bounceY = 0,
  breathingEnabled = true,
}) {
  const breath = breathingEnabled ? Math.sin(time * 2.1) : 0;
  const idleSway = breathingEnabled ? Math.sin(time * 1.15) * 0.015 : 0;

  const nx = clamp(lookX, -1, 1);
  const ny = clamp(lookY, -1, 1);

  return {
    body: {
      offsetX: nx * 3.5,
      offsetY: breath * 2.2 + bounceY * 0.45,
      scaleX: 1 - breath * 0.004,
      scaleY: 1 + breath * 0.008,
      rotate: nx * 0.018 + idleSway * 0.6,
    },
    head: {
      offsetX: nx * 7.5,
      offsetY: ny * 4.5 + breath * 2.8 + bounceY,
      rotate: nx * 0.055 + idleSway,
      scaleX: 1 - Math.abs(nx) * 0.018,
    },
    eyes: {
      offsetX: nx * 4.2,
      offsetY: ny * 3.2,
    },
    mouth: {
      offsetX: nx * 2.6,
      offsetY: ny * 1.8,
    },
    frontHair: {
      offsetX: nx * 5.2,
      offsetY: ny * 2.8,
    },
    twintailLeft: {
      baseRotate: twintailLeftAngle + idleSway * 1.4,
      wavePhase: time * 2.6,
    },
    twintailRight: {
      baseRotate: twintailRightAngle - idleSway * 1.4,
      wavePhase: time * 2.6 + 0.7,
    },
  };
}

/**
 * Convert FFT frequency-bin magnitudes into a normalized [0, 1] lip-sync level.
 */
export function computeLipLevelFromSpectrum(data, startBin = 2, endBin = 28) {
  if (!data || data.length === 0) return 0;
  const from = clamp(startBin, 0, data.length);
  const to = clamp(endBin, from, data.length);
  const count = to - from;
  if (count <= 0) return 0;
  let sum = 0;
  for (let i = from; i < to; i++) {
    sum += data[i];
  }
  return clamp((sum / count - 18) / 110, 0, 1);
}

const FEMALE_VOICE_PRIORITIES = [
  /xiaoyi/i,
  /xiaoxiao/i,
  /natural/i,
  /neural/i,
  /online/i,
  /tingting|meijia|sinji|huihui|yaoyao|female|女/i,
];
const MALE_VOICE_PATTERN = /kangkang|yunxi|yunjian|yunyang|yunze|male|男/i;

/**
 * Pick the most natural, cute female voice matching `langPrefix` for fallback TTS.
 */
export function pickPreferredVoice(voices, langPrefix = "zh") {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const prefix = langPrefix.toLowerCase();
  const candidates = voices.filter(
    (v) => typeof v?.lang === "string" && v.lang.toLowerCase().startsWith(prefix)
  );
  if (candidates.length === 0) return null;

  let best = candidates[0];
  let bestScore = -Infinity;
  for (const voice of candidates) {
    const name = voice.name || "";
    let score = 0;
    if (MALE_VOICE_PATTERN.test(name)) score -= 50;
    FEMALE_VOICE_PRIORITIES.forEach((pattern, idx) => {
      if (pattern.test(name)) {
        score += (FEMALE_VOICE_PRIORITIES.length - idx) * 10;
      }
    });
    if (score > bestScore) {
      bestScore = score;
      best = voice;
    }
  }
  return best;
}
