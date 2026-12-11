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
    browTilt: 0,
  },
  happy: {
    label: "开心",
    eyeKey: "eye_open",
    mouthKey: "mouth_happy",
    blushAlpha: 0.45,
    browOffsetY: -2.0,
    browTilt: -0.08,
  },
  wink: {
    label: "眨眼",
    eyeKey: "eye_wink",
    mouthKey: "mouth_smile",
    blushAlpha: 0.35,
    browOffsetY: -1.0,
    browTilt: 0,
  },
  surprised: {
    label: "惊讶",
    eyeKey: "eye_open",
    mouthKey: "mouth_surprised",
    blushAlpha: 0.1,
    browOffsetY: -3.5,
    browTilt: -0.06,
  },
  shy: {
    label: "害羞",
    eyeKey: "eye_half",
    mouthKey: "mouth_neutral",
    blushAlpha: 0.72,
    browOffsetY: 1.2,
    browTilt: -0.14,
  },
  sparkle: {
    label: "星星眼",
    eyeKey: "eye_open",
    mouthKey: "mouth_happy",
    blushAlpha: 0.4,
    browOffsetY: -2.5,
    browTilt: -0.06,
    overlayEffect: "sparkle",
  },
  annoyed: {
    label: "鼓腮生气",
    eyeKey: "eye_half",
    mouthKey: "mouth_neutral",
    blushAlpha: 0.25,
    browOffsetY: 2.2,
    browTilt: 0.3,
    overlayEffect: "anger",
  },
  sweat: {
    label: "慌张流汗",
    eyeKey: "eye_open",
    mouthKey: "mouth_surprised",
    blushAlpha: 0.2,
    browOffsetY: -2.0,
    browTilt: -0.2,
    overlayEffect: "sweat",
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
    // Radians; positive = inner ends down (angry), negative = inner ends up (worried/happy).
    browTilt: preset.browTilt ?? 0,
    overlayEffect: preset.overlayEffect || null,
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
    // Extra travel for separate pupil layers, applied on top of `eyes` offset.
    pupils: {
      offsetX: nx * 2.4,
      offsetY: ny * 1.6,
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

const DEFAULT_CANVAS_SIZE = { width: 482, height: 736 };
const DEFAULT_RIG_GEOMETRY = {
  headHitbox: { x0: 155, y0: 20, x1: 330, y1: 215 },
  blush: { offsetY: 20, spreadX: 37 },
  shadow: { cx: 243, cy: 725, rx: 115, ry: 14 },
};

function mergeNumericGroup(defaults, source) {
  const result = {};
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = source?.[key];
    result[key] = Number.isFinite(value) ? value : fallback;
  }
  return result;
}

/**
 * Resolve hitbox, blush, and ground-shadow geometry with safe fallbacks for legacy rigs.
 */
export function resolveRigGeometry(rig = {}) {
  return {
    headHitbox: mergeNumericGroup(DEFAULT_RIG_GEOMETRY.headHitbox, rig?.hitboxes?.head),
    blush: mergeNumericGroup(DEFAULT_RIG_GEOMETRY.blush, rig?.blush),
    shadow: mergeNumericGroup(DEFAULT_RIG_GEOMETRY.shadow, rig?.shadow),
  };
}

/**
 * Classify a rig-space point into "none", "head", or "body".
 */
export function hitTestAvatar(rig, rx, ry) {
  if (!Number.isFinite(rx) || !Number.isFinite(ry)) return "none";
  const width = Number.isFinite(rig?.canvas?.width) ? rig.canvas.width : DEFAULT_CANVAS_SIZE.width;
  const height = Number.isFinite(rig?.canvas?.height) ? rig.canvas.height : DEFAULT_CANVAS_SIZE.height;
  if (rx < 0 || rx > width || ry < 0 || ry > height) {
    return "none";
  }

  const { headHitbox } = resolveRigGeometry(rig);
  if (
    rx >= headHitbox.x0 &&
    rx <= headHitbox.x1 &&
    ry >= headHitbox.y0 &&
    ry <= headHitbox.y1
  ) {
    return "head";
  }
  return "body";
}

function charEmWidth(ch) {
  return ch.charCodeAt(0) > 255 ? 1 : 0.6;
}

function estimateEmWidth(text) {
  let width = 0;
  for (const ch of text) {
    width += charEmWidth(ch);
  }
  return width;
}

function truncateLineWithEllipsis(line, maxEm) {
  const chars = [...line.trimEnd()];
  while (chars.length > 0 && estimateEmWidth(chars.join("") + "…") > maxEm) {
    chars.pop();
  }
  return chars.join("").trimEnd() + "…";
}

function wrapMemeText(text, maxEm, maxLines = 2) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return [];

  const tokens = [];
  for (const part of trimmed.split(/(\r?\n)/)) {
    if (part === "\n" || part === "\r\n") {
      tokens.push("\n");
    } else if (part) {
      const matched = part.match(/[A-Za-z0-9_'-]+|\s+|./gu);
      if (matched) tokens.push(...matched);
    }
  }

  const lines = [];
  let current = "";
  let pendingSpace = false;
  let truncated = false;

  const pushLine = (line) => {
    lines.push(line.trimEnd());
    current = "";
    pendingSpace = false;
  };

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === "\n") {
      if (current) {
        if (lines.length + 1 >= maxLines) {
          truncated = i < tokens.length - 1;
          break;
        }
        pushLine(current);
      }
      continue;
    }

    if (/^\s+$/.test(token)) {
      if (current) pendingSpace = true;
      continue;
    }

    const prefix = pendingSpace && current ? " " : "";
    const candidate = current + prefix + token;

    if (estimateEmWidth(candidate) <= maxEm) {
      current = candidate;
      pendingSpace = false;
      continue;
    }

    if (current) {
      if (lines.length + 1 >= maxLines) {
        truncated = true;
        break;
      }
      pushLine(current);
      i--; // retry this token on the new empty line
      continue;
    }

    // Single token wider than maxEm: split character by character.
    for (const ch of token) {
      const next = current + ch;
      if (estimateEmWidth(next) <= maxEm) {
        current = next;
      } else {
        if (lines.length + 1 >= maxLines) {
          truncated = true;
          break;
        }
        pushLine(current);
        current = ch;
      }
    }
    if (truncated) break;
  }

  if (current) {
    lines.push(truncated ? truncateLineWithEllipsis(current, maxEm) : current.trimEnd());
  } else if (truncated && lines.length > 0) {
    lines[lines.length - 1] = truncateLineWithEllipsis(lines[lines.length - 1], maxEm);
  }

  return lines.slice(0, maxLines);
}

/**
 * Compute bilingual top/bottom line wrapping and auto-scaled font size for square meme export.
 */
export function computeMemeLayout({ topText = "", bottomText = "", size = 512 } = {}) {
  const safeSize = Number.isFinite(size) && size > 0 ? size : 512;
  const padding = Math.max(16, Math.round(safeSize * 0.05));
  const maxWidth = Math.max(40, safeSize - padding * 2);

  const topNormalized = String(topText ?? "").trim();
  const bottomNormalized = String(bottomText ?? "").trim();
  const maxEm = Math.max(estimateEmWidth(topNormalized), estimateEmWidth(bottomNormalized));

  let fontSize = 42;
  if (maxEm > 9) {
    const lengthScaled = 42 - (maxEm - 9) * 0.9;
    const fitTwoLines = (maxWidth * 2) / (maxEm * 1.08);
    fontSize = Math.round(clamp(Math.min(lengthScaled, fitTwoLines), 22, 42));
  }

  const maxLineEm = maxWidth / fontSize;
  return {
    topLines: wrapMemeText(topNormalized, maxLineEm, 2),
    bottomLines: wrapMemeText(bottomNormalized, maxLineEm, 2),
    fontSize,
    padding,
    maxWidth,
  };
}
