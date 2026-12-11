import {
  clamp,
  computeLayerTransforms,
  resolveExpressionState,
  resolveRigGeometry,
} from "../rig.js";

const DEFAULT_RIG_WIDTH = 482;
const DEFAULT_RIG_HEIGHT = 736;
const DEFAULT_EYES_CX = 243;
const DEFAULT_EYES_CY = 134;

const PUPIL_PARTS = Object.freeze(["pupil_left", "pupil_right"]);
const BROW_PARTS = Object.freeze([
  { key: "brow_left", side: "left" },
  { key: "brow_right", side: "right" },
]);

/**
 * Compute uniform scale and centered origin to fit a rig inside a canvas.
 */
export function computeCanvasFitTransform(
  canvasWidth,
  canvasHeight,
  rigWidth,
  rigHeight,
  paddingRatio = 0.92
) {
  const safePadding =
    Number.isFinite(paddingRatio) && paddingRatio > 0 ? paddingRatio : 0.92;

  if (
    !Number.isFinite(canvasWidth) ||
    !Number.isFinite(canvasHeight) ||
    !Number.isFinite(rigWidth) ||
    !Number.isFinite(rigHeight) ||
    canvasWidth <= 0 ||
    canvasHeight <= 0 ||
    rigWidth <= 0 ||
    rigHeight <= 0
  ) {
    const safeW = Number.isFinite(canvasWidth) && canvasWidth > 0 ? canvasWidth : 0;
    const safeH = Number.isFinite(canvasHeight) && canvasHeight > 0 ? canvasHeight : 0;
    return { scale: 0, originX: safeW / 2, originY: safeH / 2 };
  }

  const scale = Math.min(canvasWidth / rigWidth, canvasHeight / rigHeight) * safePadding;
  const originX = (canvasWidth - rigWidth * scale) / 2;
  const originY = (canvasHeight - rigHeight * scale) / 2;
  return { scale, originX, originY };
}

/**
 * Convert DOM client coordinates to rig-space coordinates and normalized [-1, 1] look-at.
 */
export function clientToRigCoords(
  clientX,
  clientY,
  rect,
  rigSize,
  paddingRatio = 0.92
) {
  const rectWidth = rect?.width ?? 0;
  const rectHeight = rect?.height ?? 0;
  const rectLeft = rect?.left ?? 0;
  const rectTop = rect?.top ?? 0;
  const rigWidth = rigSize?.width ?? 0;
  const rigHeight = rigSize?.height ?? 0;

  const { scale, originX, originY } = computeCanvasFitTransform(
    rectWidth,
    rectHeight,
    rigWidth,
    rigHeight,
    paddingRatio
  );

  if (scale <= 0 || rectWidth <= 0 || rectHeight <= 0) {
    return { rx: 0, ry: 0, nx: 0, ny: 0 };
  }

  const localX = clientX - rectLeft;
  const localY = clientY - rectTop;
  return {
    rx: (localX - originX) / scale,
    ry: (localY - originY) / scale,
    nx: clamp((localX / rectWidth - 0.5) * 2, -1, 1),
    ny: clamp((localY / rectHeight - 0.35) * 2, -1, 1),
  };
}

function resolveEyesAnchor(rig) {
  const eyes = rig?.pivots?.eyes;
  if (Number.isFinite(eyes?.cx) && Number.isFinite(eyes?.cy)) {
    return { cx: eyes.cx, cy: eyes.cy };
  }

  const head = rig?.pivots?.head;
  if (head) {
    const hx = Number.isFinite(head.x) ? head.x : head.cx;
    const hy = Number.isFinite(head.y) ? head.y : head.cy;
    if (Number.isFinite(hx) && Number.isFinite(hy)) {
      return { cx: hx, cy: hy - 61 };
    }
  }

  const cw =
    Number.isFinite(rig?.canvas?.width) && rig.canvas.width > 0
      ? rig.canvas.width
      : DEFAULT_RIG_WIDTH;
  const ch =
    Number.isFinite(rig?.canvas?.height) && rig.canvas.height > 0
      ? rig.canvas.height
      : DEFAULT_RIG_HEIGHT;

  return {
    cx: Math.round(cw * (DEFAULT_EYES_CX / DEFAULT_RIG_WIDTH)),
    cy: Math.round(ch * (DEFAULT_EYES_CY / DEFAULT_RIG_HEIGHT)),
  };
}

/**
 * Resolve vector overlay sticker coordinates for expression effects.
 */
export function resolveOverlayStickerSpec(effectName, rig) {
  if (!effectName || typeof effectName !== "string") return null;

  const { cx, cy } = resolveEyesAnchor(rig);
  switch (effectName) {
    case "sparkle":
      return {
        type: "sparkle",
        points: [
          { x: cx - 38, y: cy - 4, size: 11, phase: 0 },
          { x: cx + 38, y: cy - 4, size: 11, phase: 0.8 },
          { x: cx - 58, y: cy - 42, size: 14, phase: 1.6 },
          { x: cx + 56, y: cy - 46, size: 10, phase: 2.4 },
        ],
      };
    case "anger":
      return {
        type: "anger",
        x: cx + 54,
        y: cy - 54,
        size: 18,
      };
    case "sweat":
      return {
        type: "sweat",
        x: cx + 62,
        y: cy - 26,
        size: 18,
      };
    default:
      return null;
  }
}

function drawSegmentedTwintail(ctx, img, pivot, headOffsetX, headOffsetY, twintailXform) {
  if (!img || !img.width || !img.height) return;
  const strips = 10;
  const sh = img.height / strips;
  const x0 = Number.isFinite(pivot.x0) ? pivot.x0 : pivot.x - img.width / 2;
  const y0 = Number.isFinite(pivot.y0) ? pivot.y0 : pivot.y;
  const pivotX = pivot.x + headOffsetX * 0.5;
  const pivotY = pivot.y + headOffsetY * 0.5;
  const baseAngle = twintailXform?.baseRotate ?? 0;
  const wavePhase = twintailXform?.wavePhase ?? 0;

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

function drawBlush(ctx, cx, cy, alpha, spreadX) {
  if (!Number.isFinite(alpha) || alpha <= 0.02) return;
  ctx.save();
  for (const dx of [-spreadX, spreadX]) {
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

function drawFourPointStar(ctx, x, y, size) {
  const inner = size * 0.28;
  ctx.beginPath();
  ctx.moveTo(x, y - size);
  ctx.quadraticCurveTo(x + inner, y - inner, x + size, y);
  ctx.quadraticCurveTo(x + inner, y + inner, x, y + size);
  ctx.quadraticCurveTo(x - inner, y + inner, x - size, y);
  ctx.quadraticCurveTo(x - inner, y - inner, x, y - size);
  ctx.closePath();
  ctx.fill();
}

function drawOverlaySticker(ctx, spec) {
  if (!spec) return;
  ctx.save();

  if (spec.type === "sparkle") {
    ctx.fillStyle = "rgba(255, 238, 117, 0.92)";
    for (const pt of spec.points || []) {
      drawFourPointStar(ctx, pt.x, pt.y, pt.size);
    }
  } else if (spec.type === "anger") {
    const { x, y, size } = spec;
    const arm = size * 0.45;
    const gap = size * 0.16;
    ctx.strokeStyle = "#ff4d6d";
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    for (const [sx, sy] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      ctx.beginPath();
      ctx.moveTo(x + sx * (gap + arm), y + sy * gap);
      ctx.quadraticCurveTo(
        x + sx * gap,
        y + sy * gap,
        x + sx * gap,
        y + sy * (gap + arm)
      );
      ctx.stroke();
    }
  } else if (spec.type === "sweat") {
    const { x, y, size } = spec;
    const w = size * 0.55;
    const h = size;
    ctx.fillStyle = "rgba(125, 211, 252, 0.88)";
    ctx.strokeStyle = "rgba(2, 132, 199, 0.9)";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(x, y - h * 0.6);
    ctx.quadraticCurveTo(x + w, y + h * 0.1, x + w * 0.72, y + h * 0.45);
    ctx.arc(x, y + h * 0.3, w * 0.72, 0.25, Math.PI - 0.25, false);
    ctx.quadraticCurveTo(x - w, y + h * 0.1, x, y - h * 0.6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = "rgba(240, 249, 255, 0.85)";
    ctx.beginPath();
    ctx.ellipse(x - w * 0.2, y + h * 0.18, w * 0.18, h * 0.16, -0.3, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

function drawRigOverlay(ctx, { images, rig, xform, bodyPivot, headPivot, eyesPivot, mouthPivot }) {
  const pts = [];
  if (rig?.pivots?.body) {
    pts.push(["BODY", bodyPivot.x, bodyPivot.y]);
  }
  if (rig?.pivots?.head) {
    pts.push([
      "HEAD",
      headPivot.x + xform.head.offsetX,
      headPivot.y + xform.head.offsetY,
    ]);
  }
  if (rig?.pivots?.eyes) {
    pts.push([
      "EYES",
      eyesPivot.cx + xform.eyes.offsetX,
      eyesPivot.cy + xform.eyes.offsetY,
    ]);
  }
  if (rig?.pivots?.mouth) {
    pts.push([
      "MOUTH",
      mouthPivot.cx + xform.mouth.offsetX,
      mouthPivot.cy + xform.mouth.offsetY,
    ]);
  }
  if (images?.front_hair && rig?.pivots?.front_hair) {
    pts.push([
      "F_HAIR",
      rig.pivots.front_hair.cx + xform.frontHair.offsetX,
      rig.pivots.front_hair.cy + xform.frontHair.offsetY,
    ]);
  }
  if (images?.twintail_left && rig?.pivots?.twintail_left) {
    pts.push(["L_TAIL", rig.pivots.twintail_left.x, rig.pivots.twintail_left.y]);
  }
  if (images?.twintail_right && rig?.pivots?.twintail_right) {
    pts.push(["R_TAIL", rig.pivots.twintail_right.x, rig.pivots.twintail_right.y]);
  }

  if (pts.length === 0) return;

  ctx.save();
  ctx.strokeStyle = "rgba(80, 230, 190, 0.85)";
  ctx.fillStyle = "#50e6be";
  ctx.lineWidth = 1.6;
  ctx.font = "11px monospace";
  for (const [label, px, py] of pts) {
    ctx.beginPath();
    ctx.arc(px, py, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillText(label, px + 8, py + 4);
  }
  ctx.restore();
}

/**
 * Render one 2.5D avatar frame onto a Canvas 2D context.
 */
export function renderAvatarFrame(
  ctx,
  {
    images = {},
    rig = {},
    state = {},
    xform,
    expr,
    dt = 0,
    showShadow = true,
    showRigOverlay = false,
    paddingRatio = 0.92,
  } = {}
) {
  if (!ctx || !ctx.canvas) return;

  const rigW =
    Number.isFinite(rig?.canvas?.width) && rig.canvas.width > 0
      ? rig.canvas.width
      : DEFAULT_RIG_WIDTH;
  const rigH =
    Number.isFinite(rig?.canvas?.height) && rig.canvas.height > 0
      ? rig.canvas.height
      : DEFAULT_RIG_HEIGHT;

  const { scale, originX, originY } = computeCanvasFitTransform(
    ctx.canvas.width,
    ctx.canvas.height,
    rigW,
    rigH,
    paddingRatio
  );
  if (scale <= 0) return;

  const geometry = resolveRigGeometry(rig);
  const safeXform = xform || computeLayerTransforms({});
  const safeExpr = expr || resolveExpressionState({});

  const bodyPivot = rig?.pivots?.body || {
    x: Math.round(rigW * (245 / DEFAULT_RIG_WIDTH)),
    y: Math.round(rigH * (540 / DEFAULT_RIG_HEIGHT)),
  };
  const headPivot = rig?.pivots?.head || {
    x: Math.round(rigW * (243 / DEFAULT_RIG_WIDTH)),
    y: Math.round(rigH * (195 / DEFAULT_RIG_HEIGHT)),
  };
  const eyesPivot = rig?.pivots?.eyes || resolveEyesAnchor(rig);
  const mouthPivot = rig?.pivots?.mouth || {
    cx: Math.round(rigW * (245 / DEFAULT_RIG_WIDTH)),
    cy: Math.round(rigH * (173 / DEFAULT_RIG_HEIGHT)),
  };

  ctx.save();
  ctx.translate(originX, originY);
  ctx.scale(scale, scale);

  // 1. Optional ground shadow
  if (showShadow) {
    const { cx, cy, rx, ry } = geometry.shadow;
    ctx.fillStyle = "rgba(0, 0, 0, 0.28)";
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // 2. Body + Breathing + Head parallax
  ctx.save();
  ctx.translate(
    bodyPivot.x + safeXform.body.offsetX,
    bodyPivot.y + safeXform.body.offsetY
  );
  ctx.rotate(safeXform.body.rotate);
  ctx.scale(safeXform.body.scaleX, safeXform.body.scaleY);
  ctx.translate(-bodyPivot.x, -bodyPivot.y);

  // 2a. Optional back twin-tails
  if (images.twintail_left && rig?.pivots?.twintail_left) {
    drawSegmentedTwintail(
      ctx,
      images.twintail_left,
      rig.pivots.twintail_left,
      safeXform.head.offsetX,
      safeXform.head.offsetY,
      safeXform.twintailLeft
    );
  }
  if (images.twintail_right && rig?.pivots?.twintail_right) {
    drawSegmentedTwintail(
      ctx,
      images.twintail_right,
      rig.pivots.twintail_right,
      safeXform.head.offsetX,
      safeXform.head.offsetY,
      safeXform.twintailRight
    );
  }

  // 2b. Character base
  if (images.body_base) {
    ctx.drawImage(images.body_base, 0, 0);
  }

  // 2c. Head parallax layer
  ctx.save();
  ctx.translate(
    headPivot.x + safeXform.head.offsetX * 0.35,
    headPivot.y + safeXform.head.offsetY * 0.35
  );
  ctx.rotate(safeXform.head.rotate * 0.45);
  ctx.scale(safeXform.head.scaleX, 1);
  ctx.translate(-headPivot.x, -headPivot.y);

  drawBlush(
    ctx,
    eyesPivot.cx + safeXform.eyes.offsetX * 0.7,
    eyesPivot.cy + geometry.blush.offsetY + safeXform.eyes.offsetY * 0.7,
    safeExpr.blushAlpha,
    geometry.blush.spreadX
  );

  const eyeImg = images[safeExpr.eyeKey] || images.eye_open;
  const browSides = BROW_PARTS.filter(
    (part) => images[part.key] && rig?.pivots?.[part.key]
  );
  const hasBrows = browSides.length > 0;
  // Without separate brow layers, the legacy behavior shifts the eye sprite.
  const eyeBrowShift = hasBrows ? 0 : safeExpr.browOffsetY ?? 0;

  if (eyeImg) {
    const ex = eyesPivot.cx - eyeImg.width / 2 + safeXform.eyes.offsetX;
    const ey =
      eyesPivot.cy -
      eyeImg.height / 2 +
      safeXform.eyes.offsetY +
      eyeBrowShift;

    // Pupils sit under the eye sprite (lids/lashes) and are clipped to its bounds.
    const pupilParts = PUPIL_PARTS.filter(
      (part) => images[part] && rig?.pivots?.[part]
    );
    if (pupilParts.length > 0 && safeExpr.eyeKey !== "eye_closed") {
      const pupilXform = safeXform.pupils || { offsetX: 0, offsetY: 0 };
      ctx.save();
      ctx.beginPath();
      ctx.rect(ex, ey, eyeImg.width, eyeImg.height);
      ctx.clip();
      for (const part of pupilParts) {
        const img = images[part];
        const pivot = rig.pivots[part];
        ctx.drawImage(
          img,
          pivot.cx - img.width / 2 + safeXform.eyes.offsetX + pupilXform.offsetX,
          pivot.cy - img.height / 2 + safeXform.eyes.offsetY + pupilXform.offsetY + eyeBrowShift
        );
      }
      ctx.restore();
    }

    ctx.drawImage(eyeImg, ex, ey);
  }

  const browTilt = Number.isFinite(safeExpr.browTilt) ? safeExpr.browTilt : 0;
  for (const { key, side } of browSides) {
    const img = images[key];
    const pivot = rig.pivots[key];
    const bx = pivot.cx + safeXform.eyes.offsetX;
    const by = pivot.cy + safeXform.eyes.offsetY + (safeExpr.browOffsetY ?? 0);
    // Mirror the tilt so both inner ends move together (clockwise = inner end of left brow down).
    const angle = side === "left" ? browTilt : -browTilt;
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(angle);
    ctx.drawImage(img, -img.width / 2, -img.height / 2);
    ctx.restore();
  }

  const mouthImg = images[safeExpr.mouthKey] || images.mouth_smile;
  if (mouthImg) {
    const mx = mouthPivot.cx - mouthImg.width / 2 + safeXform.mouth.offsetX;
    const my = mouthPivot.cy - mouthImg.height / 2 + safeXform.mouth.offsetY;
    ctx.drawImage(mouthImg, mx, my);
  }

  if (images.front_hair && rig?.pivots?.front_hair) {
    const fhPivot = rig.pivots.front_hair;
    const fhImg = images.front_hair;
    const fhx = fhPivot.cx - fhImg.width / 2 + safeXform.frontHair.offsetX;
    const fhy = fhPivot.cy - fhImg.height / 2 + safeXform.frontHair.offsetY;
    ctx.drawImage(fhImg, fhx, fhy);
  }

  if (safeExpr.overlayEffect) {
    drawOverlaySticker(ctx, resolveOverlayStickerSpec(safeExpr.overlayEffect, rig));
  }

  ctx.restore();
  ctx.restore();

  // 3. Particles (floating hearts/sparkles)
  if (Array.isArray(state.particles)) {
    state.particles = state.particles.filter((p) => p && p.life > 0);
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
  }

  // 4. Optional rig debug overlay
  if (showRigOverlay) {
    drawRigOverlay(ctx, {
      images,
      rig,
      xform: safeXform,
      bodyPivot,
      headPivot,
      eyesPivot,
      mouthPivot,
    });
  }

  ctx.restore();
}
