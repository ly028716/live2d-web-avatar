import {
  clamp,
  lerp,
  stepSpring,
  computeLayerTransforms,
  resolveExpressionState,
} from "../rig.js";
import { renderAvatarFrame } from "../core/avatar-renderer.js";

const TWO_PI = Math.PI * 2;

export const WORLD360_PRESETS = Object.freeze([
  Object.freeze({ id: "crimson-parlor", label: "绯红哥特茶室" }),
  Object.freeze({ id: "starry-observatory", label: "星夜天文台" }),
  Object.freeze({ id: "sakura-courtyard", label: "暮樱庭院" }),
]);

const DEFAULT_FALLBACK_HOTSPOTS = Object.freeze([
  Object.freeze({
    id: "tea-table",
    yaw: 0.0,
    pitch: -0.24,
    label: "红茶桌",
    icon: "🍵",
    voiceId: "tea",
    expression: "happy",
    text: "要来一杯红茶吗？刚泡好的大吉岭，温度刚刚好哦！",
  }),
  Object.freeze({
    id: "gothic-window",
    yaw: 1.88,
    pitch: 0.14,
    label: "星夜拱窗",
    icon: "🌙",
    voiceId: "welcome",
    expression: "sparkle",
    text: "今晚窗外的月光真温柔，要不要一起再多坐一会儿？",
  }),
  Object.freeze({
    id: "dessert-stand",
    yaw: -2.26,
    pitch: -0.2,
    label: "三层甜点架",
    icon: "🍰",
    voiceId: null,
    expression: "happy",
    text: "这一层是草莓马卡龙和金箔蛋糕，全都是为你留的呢！",
  }),
  Object.freeze({
    id: "gramophone",
    yaw: -0.97,
    pitch: 0.0,
    label: "复古留声机",
    icon: "🎵",
    voiceId: "shy",
    expression: "shy",
    text: "放一首轻柔的圆舞曲吧……那个，要邀请我跳一支舞吗？",
  }),
]);

/**
 * Wrap any radian angle into [-PI, PI).
 */
export function normalizeYaw(yaw) {
  if (!Number.isFinite(yaw)) return 0;
  let a = ((yaw + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
  if (a === Math.PI) a = -Math.PI;
  return a;
}

/**
 * Shortest signed angular delta from `fromYaw` to `toYaw` in [-PI, PI).
 */
export function shortestYawDelta(fromYaw, toYaw) {
  return normalizeYaw((Number.isFinite(toYaw) ? toYaw : 0) - (Number.isFinite(fromYaw) ? fromYaw : 0));
}

function resolvePanoramaUrl(panorama, baseUrl) {
  if (!panorama || typeof panorama !== "string") return null;
  if (/^(https?:|blob:|data:|\/|\.\.?\/)/i.test(panorama)) return panorama;
  if (!baseUrl) return panorama;
  return `${baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`}${panorama}`;
}

/**
 * Build interactive 360 hotspots by merging pack.manifest.world360.hotspots with sensible defaults.
 */
export function buildWorld360Hotspots(pack) {
  const manifest = pack?.manifest && typeof pack.manifest === "object" ? pack.manifest : {};
  const voices = Array.isArray(manifest.voices) ? manifest.voices : [];
  const rawSpots = Array.isArray(manifest.world360?.hotspots) ? manifest.world360.hotspots : [];

  const resolved = rawSpots.map((spot, idx) => {
    const matchedVoice = spot.voiceId ? voices.find((v) => v.id === spot.voiceId) : null;
    return {
      id: spot.id || `pack-spot-${idx + 1}`,
      yaw: normalizeYaw(Number(spot.yaw) || 0),
      pitch: clamp(Number(spot.pitch) || 0, -0.55, 0.55),
      label: spot.label || `导览点 ${idx + 1}`,
      icon: spot.icon || "✨",
      voiceId: spot.voiceId || null,
      expression: spot.expression || matchedVoice?.expression || "happy",
      text: spot.text || matchedVoice?.text || `这里是「${spot.label || "秘境角落"}」，请慢慢欣赏吧！`,
    };
  });

  // Ensure at least 4 richly spaced hotspots around the 360 panorama
  for (const fallback of DEFAULT_FALLBACK_HOTSPOTS) {
    if (resolved.length >= 4) break;
    const duplicate = resolved.some(
      (s) =>
        s.label === fallback.label ||
        (Math.abs(shortestYawDelta(s.yaw, fallback.yaw)) < 0.35 && Math.abs(s.pitch - fallback.pitch) < 0.2)
    );
    if (!duplicate) {
      const matchedVoice = fallback.voiceId ? voices.find((v) => v.id === fallback.voiceId) : null;
      resolved.push({
        ...fallback,
        expression: matchedVoice?.expression || fallback.expression,
        text: matchedVoice?.text || fallback.text,
      });
    }
  }

  return resolved;
}

/**
 * Smoothly advance 360 camera state toward target yaw/pitch/fov with optional auto-orbit.
 */
export function stepWorld360Camera(camera, target, dt, { autoOrbit = false, dragging = false } = {}) {
  const safeDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
  const alpha = 1 - Math.exp(-10 * safeDt);

  let targetYaw = normalizeYaw(target?.yaw ?? camera?.yaw ?? 0);
  if (autoOrbit && !dragging) {
    targetYaw = normalizeYaw(targetYaw + 0.12 * safeDt);
  }
  const targetPitch = clamp(Number.isFinite(target?.pitch) ? target.pitch : 0, -0.52, 0.52);
  const targetFov = clamp(Number.isFinite(target?.fov) ? target.fov : 78, 52, 105);

  const curYaw = normalizeYaw(camera?.yaw ?? 0);
  const curPitch = clamp(Number.isFinite(camera?.pitch) ? camera.pitch : 0, -0.52, 0.52);
  const curFov = clamp(Number.isFinite(camera?.fov) ? camera.fov : 78, 52, 105);

  const nextYaw = normalizeYaw(curYaw + shortestYawDelta(curYaw, targetYaw) * alpha);
  const nextPitch = lerp(curPitch, targetPitch, alpha);
  const nextFov = lerp(curFov, targetFov, alpha);

  return {
    camera: { yaw: nextYaw, pitch: nextPitch, fov: nextFov },
    target: { yaw: targetYaw, pitch: targetPitch, fov: targetFov },
  };
}

/**
 * Project a spherical hotspot (yaw, pitch) onto the 2D canvas viewport using true pinhole perspective
 * matching the WebGL spherical panorama shader.
 */
export function projectHotspotToScreen(spot, camera, viewport) {
  const width = Number.isFinite(viewport?.width) && viewport.width > 0 ? viewport.width : 800;
  const height = Number.isFinite(viewport?.height) && viewport.height > 0 ? viewport.height : 500;
  const fovDeg = clamp(Number.isFinite(camera?.fov) ? camera.fov : 78, 52, 105);
  const hFovRad = (fovDeg * Math.PI) / 180;
  const tanHalfH = Math.tan(hFovRad / 2);
  const tanHalfV = tanHalfH * (height / width);

  const sy = spot?.yaw ?? 0;
  const sp = spot?.pitch ?? 0;
  const sx = Math.cos(sp) * Math.sin(sy);
  const sY = Math.sin(sp);
  const sz = Math.cos(sp) * Math.cos(sy);

  const cy = camera?.yaw ?? 0;
  const cp = camera?.pitch ?? 0;

  const fx = Math.cos(cp) * Math.sin(cy);
  const fy = Math.sin(cp);
  const fz = Math.cos(cp) * Math.cos(cy);

  const rx = Math.cos(cy);
  const ry = 0;
  const rz = -Math.sin(cy);

  const ux = -Math.sin(cp) * Math.sin(cy);
  const uy = Math.cos(cp);
  const uz = -Math.sin(cp) * Math.cos(cy);

  const zCam = sx * fx + sY * fy + sz * fz;
  const xCam = sx * rx + sY * ry + sz * rz;
  const yCam = sx * ux + sY * uy + sz * uz;

  const dYaw = shortestYawDelta(cy, sy);
  const dPitch = sp - cp;

  if (zCam <= 0.1) {
    return { x: -999, y: -999, visible: false, dYaw, dPitch };
  }

  const ndcX = xCam / (zCam * tanHalfH);
  const ndcY = yCam / (zCam * tanHalfV);
  const visible = Math.abs(ndcX) <= 1.04 && Math.abs(ndcY) <= 1.04;

  const x = (0.5 + 0.5 * ndcX) * width;
  const y = (0.5 - 0.5 * ndcY) * height;

  return {
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
    visible,
    dYaw,
    dPitch,
  };
}

function nowMs() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/**
 * True WebGL spherical 360° equirectangular panorama renderer.
 * Falls back cleanly to null if WebGL is unavailable (e.g. headless tests).
 */
function createWebGLPanoramaRenderer(canvas) {
  if (!canvas || typeof canvas.getContext !== "function") return null;
  const gl = canvas.getContext("webgl", { antialias: true, preserveDrawingBuffer: false });
  if (!gl) return null;

  const vsSource = `
    attribute vec2 aPos;
    varying vec2 vNdc;
    void main() {
      vNdc = aPos;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  const fsSource = `
    precision mediump float;
    varying vec2 vNdc;
    uniform sampler2D uTex;
    uniform float uYaw;
    uniform float uPitch;
    uniform float uTanHalfH;
    uniform float uTanHalfV;

    const float PI = 3.14159265359;
    const float TWO_PI = 6.28318530718;

    void main() {
      float cy = cos(uYaw);
      float sy = sin(uYaw);
      float cp = cos(uPitch);
      float sp = sin(uPitch);

      vec3 forward = vec3(cp * sy, sp, cp * cy);
      vec3 right = vec3(cy, 0.0, -sy);
      vec3 up = vec3(-sp * sy, cp, -sp * cy);

      vec3 dir = normalize(forward + vNdc.x * uTanHalfH * right + vNdc.y * uTanHalfV * up);

      float u = 0.5 + atan(dir.x, dir.z) / TWO_PI;
      float v = 0.5 - asin(clamp(dir.y, -1.0, 1.0)) / PI;

      vec4 col = texture2D(uTex, vec2(fract(u), clamp(v, 0.002, 0.998)));
      float vig = 1.0 - dot(vNdc, vNdc) * 0.14;
      gl_FragColor = vec4(col.rgb * vig, 1.0);
    }
  `;

  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  };

  const vs = compile(gl.VERTEX_SHADER, vsSource);
  const fs = compile(gl.FRAGMENT_SHADER, fsSource);
  if (!vs || !fs) return null;

  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const aPos = gl.getAttribLocation(prog, "aPos");
  const uYaw = gl.getUniformLocation(prog, "uYaw");
  const uPitch = gl.getUniformLocation(prog, "uPitch");
  const uTanHalfH = gl.getUniformLocation(prog, "uTanHalfH");
  const uTanHalfV = gl.getUniformLocation(prog, "uTanHalfV");
  const uTex = gl.getUniformLocation(prog, "uTex");

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

  let hasTexture = false;

  return {
    setSource(source) {
      if (!source) return;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      hasTexture = true;
    },
    render(camera) {
      if (!hasTexture) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(aPos);
      gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

      const hFovRad = (clamp(camera.fov, 52, 105) * Math.PI) / 180;
      const tanHalfH = Math.tan(hFovRad / 2);
      const tanHalfV = tanHalfH * (canvas.height / Math.max(1, canvas.width));

      gl.uniform1f(uYaw, normalizeYaw(camera.yaw));
      gl.uniform1f(uPitch, clamp(camera.pitch, -0.52, 0.52));
      gl.uniform1f(uTanHalfH, tanHalfH);
      gl.uniform1f(uTanHalfV, tanHalfV);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(uTex, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
    dispose() {
      gl.deleteTexture(tex);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    },
  };
}

/**
 * Procedurally paint a seamless 2:1 equirectangular panorama canvas as zero-asset fallback.
 */
function createProceduralPanorama(presetId = "crimson-parlor") {
  if (typeof document === "undefined") return null;
  const pano = document.createElement("canvas");
  pano.width = 2048;
  pano.height = 1024;
  const ctx = pano.getContext("2d");
  if (!ctx) return null;

  const W = pano.width;
  const H = pano.height;

  if (presetId === "starry-observatory") {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#070b1a");
    sky.addColorStop(0.42, "#121b3d");
    sky.addColorStop(0.62, "#1f254f");
    sky.addColorStop(0.68, "#101324");
    sky.addColorStop(1, "#090a14");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    for (let i = 0; i < 6; i++) {
      const cx = (i / 6) * W + 160;
      const cy = H * 0.28 + Math.sin((i / 6) * TWO_PI) * 90;
      const neb = ctx.createRadialGradient(cx, cy, 10, cx, cy, 240);
      neb.addColorStop(0, "rgba(110, 231, 255, 0.16)");
      neb.addColorStop(0.5, "rgba(155, 93, 229, 0.12)");
      neb.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = neb;
      ctx.fillRect(0, 0, W, H * 0.7);
    }
    ctx.restore();

    for (let i = 0; i < 420; i++) {
      const sx = (i * 197 + (i % 7) * 53) % W;
      const sy = (i * 89 + (i % 11) * 29) % Math.floor(H * 0.62);
      const r = i % 9 === 0 ? 2.4 : i % 3 === 0 ? 1.5 : 0.9;
      ctx.fillStyle = i % 13 === 0 ? "rgba(255, 220, 140, 0.9)" : "rgba(235, 244, 255, 0.75)";
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, TWO_PI);
      ctx.fill();
    }

    ctx.strokeStyle = "rgba(255, 209, 102, 0.25)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, H * 0.34);
    ctx.lineTo(W, H * 0.34);
    ctx.stroke();

    for (let i = 0; i < 8; i++) {
      const px = i * (W / 8);
      ctx.fillStyle = "rgba(18, 22, 42, 0.86)";
      ctx.fillRect(px - 18, H * 0.18, 36, H * 0.54);
      ctx.strokeStyle = "rgba(255, 209, 102, 0.28)";
      ctx.strokeRect(px - 18, H * 0.18, 36, H * 0.54);
    }

    ctx.fillStyle = "#16192c";
    ctx.fillRect(0, H * 0.66, W, H * 0.34);
    ctx.fillStyle = "rgba(255, 209, 102, 0.35)";
    ctx.fillRect(0, H * 0.66, W, 6);
    return pano;
  }

  if (presetId === "sakura-courtyard") {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, "#1d1433");
    sky.addColorStop(0.32, "#4a254d");
    sky.addColorStop(0.56, "#9c4767");
    sky.addColorStop(0.64, "#e68a7c");
    sky.addColorStop(0.66, "#221826");
    sky.addColorStop(1, "#120d17");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    ctx.fillStyle = "#2b1933";
    ctx.beginPath();
    ctx.moveTo(0, H * 0.66);
    for (let x = 0; x <= W; x += 32) {
      const ang = (x / W) * TWO_PI;
      const y = H * 0.56 - Math.sin(ang * 2) * 34 - Math.cos(ang * 3) * 22;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(W, H * 0.66);
    ctx.closePath();
    ctx.fill();

    for (let i = 0; i < 16; i++) {
      const cx = (i / 16) * W + 64;
      const cy = H * 0.38 + (i % 3) * 26;
      const bloom = ctx.createRadialGradient(cx, cy, 10, cx, cy, 110);
      bloom.addColorStop(0, "rgba(255, 196, 214, 0.55)");
      bloom.addColorStop(0.6, "rgba(235, 122, 160, 0.28)");
      bloom.addColorStop(1, "rgba(235, 122, 160, 0)");
      ctx.fillStyle = bloom;
      ctx.beginPath();
      ctx.arc(cx, cy, 110, 0, TWO_PI);
      ctx.fill();
    }

    for (let i = 0; i < 180; i++) {
      const px = (i * 131) % W;
      const py = (i * 71) % Math.floor(H * 0.8);
      ctx.fillStyle = "rgba(255, 210, 226, 0.72)";
      ctx.beginPath();
      ctx.ellipse(px, py, 5, 2.5, (i % 6) * 0.5, 0, TWO_PI);
      ctx.fill();
    }

    ctx.fillStyle = "#1b121c";
    ctx.fillRect(0, H * 0.66, W, H * 0.34);
    ctx.strokeStyle = "rgba(255, 180, 196, 0.2)";
    ctx.lineWidth = 2;
    for (let y = H * 0.7; y < H; y += 28) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    return pano;
  }

  // Default fallback: crimson-parlor
  const wallGrad = ctx.createLinearGradient(0, 0, 0, H * 0.68);
  wallGrad.addColorStop(0, "#170b16");
  wallGrad.addColorStop(0.28, "#331223");
  wallGrad.addColorStop(0.65, "#260d1b");
  wallGrad.addColorStop(1, "#180912");
  ctx.fillStyle = wallGrad;
  ctx.fillRect(0, 0, W, H * 0.68);

  ctx.fillStyle = "rgba(255, 110, 148, 0.045)";
  for (let x = 0; x < W; x += 48) {
    ctx.fillRect(x, H * 0.14, 18, H * 0.54);
  }

  const winCount = 4;
  for (let i = 0; i < winCount; i++) {
    const cx = (i + 0.5) * (W / winCount);
    const winW = 190;
    const winH = 310;
    const topY = H * 0.21;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(cx - winW / 2, topY, winW, winH, [95, 95, 8, 8]);
    ctx.clip();

    const night = ctx.createLinearGradient(0, topY, 0, topY + winH);
    night.addColorStop(0, "#0b1128");
    night.addColorStop(1, "#251c3d");
    ctx.fillStyle = night;
    ctx.fillRect(cx - winW / 2, topY, winW, winH);

    if (i === 1) {
      ctx.fillStyle = "#fff1c1";
      ctx.beginPath();
      ctx.arc(cx + 24, topY + 86, 30, 0, TWO_PI);
      ctx.fill();
    }

    for (let s = 0; s < 24; s++) {
      const sx = cx - winW / 2 + ((s * 43 + i * 29) % winW);
      const sy = topY + ((s * 31 + i * 17) % (winH - 30));
      ctx.fillStyle = "rgba(255, 240, 220, 0.72)";
      ctx.fillRect(sx, sy, 2, 2);
    }

    ctx.strokeStyle = "#190c14";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cx, topY);
    ctx.lineTo(cx, topY + winH);
    ctx.moveTo(cx - winW / 2, topY + winH * 0.5);
    ctx.lineTo(cx + winW / 2, topY + winH * 0.5);
    ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = "rgba(255, 209, 102, 0.45)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(cx - winW / 2, topY, winW, winH, [95, 95, 8, 8]);
    ctx.stroke();
  }

  ctx.fillStyle = "#1c0e18";
  ctx.fillRect(0, H * 0.58, W, H * 0.1);
  ctx.fillStyle = "rgba(255, 209, 102, 0.35)";
  ctx.fillRect(0, H * 0.58, W, 4);
  ctx.fillRect(0, H * 0.675, W, 4);

  const floorGrad = ctx.createLinearGradient(0, H * 0.68, 0, H);
  floorGrad.addColorStop(0, "#1c101b");
  floorGrad.addColorStop(1, "#0b070e");
  ctx.fillStyle = floorGrad;
  ctx.fillRect(0, H * 0.68, W, H * 0.32);

  return pano;
}

/**
 * 2D fallback renderer when WebGL is unavailable.
 */
function drawPanoramaViewport2D(ctx, source, camera) {
  const dstW = ctx.canvas.width;
  const dstH = ctx.canvas.height;
  ctx.clearRect(0, 0, dstW, dstH);

  if (!source || !source.width || !source.height) {
    ctx.fillStyle = "#12101c";
    ctx.fillRect(0, 0, dstW, dstH);
    return;
  }

  const srcW = source.width;
  const srcH = source.height;
  const hFovRad = (clamp(camera.fov, 52, 105) * Math.PI) / 180;
  const vFovRad = hFovRad * (dstH / dstW);

  const sampleW = srcW * (hFovRad / TWO_PI);
  const sampleH = Math.min(srcH, srcH * (vFovRad / Math.PI));

  const uCenter = (((0.5 + normalizeYaw(camera.yaw) / TWO_PI) % 1) + 1) % 1;
  const vCenter = clamp(0.5 - camera.pitch / Math.PI, sampleH / (2 * srcH), 1 - sampleH / (2 * srcH));

  let sx = uCenter * srcW - sampleW / 2;
  sx = ((sx % srcW) + srcW) % srcW;
  const sy = clamp(vCenter * srcH - sampleH / 2, 0, Math.max(0, srcH - sampleH));

  if (sx + sampleW <= srcW) {
    ctx.drawImage(source, sx, sy, sampleW, sampleH, 0, 0, dstW, dstH);
  } else {
    const firstW = srcW - sx;
    const secondW = sampleW - firstW;
    const firstDstW = (firstW / sampleW) * dstW;
    ctx.drawImage(source, sx, sy, firstW, sampleH, 0, 0, firstDstW, dstH);
    ctx.drawImage(source, 0, sy, secondW, sampleH, firstDstW, 0, dstW - firstDstW, dstH);
  }
}

function buildWorld360Markup() {
  return `
    <div class="app-shell world360-shell">
      <main class="stage-panel world360-stage" data-bg="studio">
        <header class="stage-header">
          <div class="brand">
            <span class="badge">360° WORLD</span>
            <h1 id="worldTitle"></h1>
          </div>
          <div class="world-compass" id="worldCompass">方位 0° · FOV 78°</div>
        </header>

        <div class="world360-viewport" id="worldViewport">
          <canvas id="worldCanvas" width="960" height="580"></canvas>
          <div class="world-hotspots-layer" id="worldHotspotsLayer"></div>
          <div class="world-guide-avatar" id="worldGuideAvatar">
            <canvas id="worldAvatarCanvas" width="320" height="380"></canvas>
            <div class="speech-bubble" id="worldSpeechBubble"></div>
          </div>
          <div class="world-hint">🖱️ 拖拽画面 360° 球面环视 · 滚轮缩放视角 · 点击光点触发角色导览</div>
        </div>
      </main>

      <aside class="control-panel">
        <section class="panel-section">
          <h2>全景场景</h2>
          <div class="chip-grid" id="worldPresetGrid"></div>
          <label class="action-btn" style="margin-top: 8px;">
            📷 上传自定义 360° 全景图
            <input type="file" id="worldPanoInput" accept="image/*" hidden />
          </label>
        </section>

        <section class="panel-section">
          <h2>空间导览热点</h2>
          <div class="world-hotspot-list" id="worldHotspotList"></div>
        </section>

        <section class="panel-section">
          <h2>视角控制</h2>
          <label class="toggle-row">
            <span>自动慢速环视</span>
            <input type="checkbox" id="worldAutoOrbitToggle" checked />
          </label>
          <label class="toggle-row">
            <span>显示前景导览角色</span>
            <input type="checkbox" id="worldShowGuideToggle" checked />
          </label>
          <button type="button" class="action-btn" id="worldResetViewBtn" style="margin-top: 8px;">
            🧭 重置视角
          </button>
        </section>
      </aside>
    </div>
  `;
}

export function createWorld360Mode() {
  let mounted = false;
  let rafId = null;
  let lastTime = 0;
  let cleanups = [];
  let hostContainer = null;
  let activeVoicePlayer = null;
  let bubbleTimer = null;
  let uploadedPanoUrl = null;
  let glRenderer = null;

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

      container.innerHTML = buildWorld360Markup();

      const titleEl = container.querySelector("#worldTitle");
      const compassEl = container.querySelector("#worldCompass");
      const viewportEl = container.querySelector("#worldViewport");
      const worldCanvas = container.querySelector("#worldCanvas");
      const hotspotsLayer = container.querySelector("#worldHotspotsLayer");
      const guideAvatarBox = container.querySelector("#worldGuideAvatar");
      const avatarCanvas = container.querySelector("#worldAvatarCanvas");
      const avatarCtx = avatarCanvas?.getContext?.("2d");
      const bubbleEl = container.querySelector("#worldSpeechBubble");

      const presetGrid = container.querySelector("#worldPresetGrid");
      const panoInput = container.querySelector("#worldPanoInput");
      const hotspotListEl = container.querySelector("#worldHotspotList");
      const autoOrbitToggle = container.querySelector("#worldAutoOrbitToggle");
      const showGuideToggle = container.querySelector("#worldShowGuideToggle");
      const resetViewBtn = container.querySelector("#worldResetViewBtn");

      const charName = pack?.manifest?.name || "Live2D 角色";
      if (titleEl) titleEl.textContent = `${charName} · 360° 全景世界`;

      glRenderer = createWebGLPanoramaRenderer(worldCanvas);
      const worldCtx2D = glRenderer ? null : worldCanvas?.getContext?.("2d");

      const hotspots = buildWorld360Hotspots(pack);
      let activePresetId = pack?.manifest?.world360?.fallbackPreset || "crimson-parlor";
      let panoSource = createProceduralPanorama(activePresetId);
      let packPanoImage = null;

      const applyPanoSource = (src) => {
        panoSource = src;
        if (glRenderer && src) glRenderer.setSource(src);
      };
      applyPanoSource(panoSource);

      let autoOrbit = true;
      let showGuide = true;
      let activeExpr = "default";
      let exprTimer = 0;
      let activeSpotId = null;

      let camera = { yaw: 0, pitch: 0, fov: 78 };
      let targetCam = { yaw: 0, pitch: 0, fov: 78 };
      let dragging = false;
      let dragStartX = 0;
      let dragStartY = 0;
      let dragStartYaw = 0;
      let dragStartPitch = 0;

      const configuredPanoUrl = resolvePanoramaUrl(
        pack?.manifest?.world360?.panorama,
        pack?.manifest?.baseUrl
      );

      const syncPresetActive = (id) => {
        if (!presetGrid) return;
        for (const b of presetGrid.querySelectorAll(".chip")) {
          b.classList.toggle("active", b.dataset.presetId === id);
        }
      };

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

      const showBubble = (text, durationMs = 3400) => {
        if (!bubbleEl || !text) return;
        bubbleEl.textContent = text;
        bubbleEl.classList.add("visible");
        if (bubbleTimer !== null) clearTimeout(bubbleTimer);
        bubbleTimer = setTimeout(() => {
          bubbleEl?.classList?.remove?.("visible");
          bubbleTimer = null;
        }, durationMs);
      };

      const focusHotspot = (spot) => {
        if (!spot) return;
        activeSpotId = spot.id;
        autoOrbit = false;
        if (autoOrbitToggle) autoOrbitToggle.checked = false;
        targetCam.yaw = spot.yaw;
        targetCam.pitch = spot.pitch;
        activeExpr = spot.expression || "happy";
        exprTimer = 3.2;

        showBubble(spot.text);
        const matchedVoice = spot.voiceId
          ? (pack.manifest?.voices || []).find((v) => v.id === spot.voiceId)
          : null;
        activeVoicePlayer?.playLine?.({
          text: spot.text,
          audioSrc: matchedVoice?.audioUrl || undefined,
          speedRate: 1.0,
        });

        if (hotspotListEl) {
          for (const btn of hotspotListEl.querySelectorAll(".world-spot-item")) {
            btn.classList.toggle("active", btn.dataset.spotId === spot.id);
          }
        }
      };

      if (presetGrid) {
        if (configuredPanoUrl) {
          const packBtn = document.createElement("button");
          packBtn.type = "button";
          packBtn.className = "chip";
          packBtn.textContent = "✨ 角色专属全景";
          packBtn.dataset.presetId = "__pack__";
          addListener(packBtn, "click", () => {
            if (packPanoImage) {
              activePresetId = "__pack__";
              applyPanoSource(packPanoImage);
              syncPresetActive("__pack__");
            }
          });
          presetGrid.appendChild(packBtn);
        }

        for (const preset of WORLD360_PRESETS) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `chip${preset.id === activePresetId ? " active" : ""}`;
          btn.textContent = preset.label;
          btn.dataset.presetId = preset.id;
          addListener(btn, "click", () => {
            activePresetId = preset.id;
            applyPanoSource(createProceduralPanorama(preset.id));
            syncPresetActive(preset.id);
          });
          presetGrid.appendChild(btn);
        }
      }

      if (configuredPanoUrl && typeof Image !== "undefined") {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => {
          if (!mounted) return;
          packPanoImage = img;
          activePresetId = "__pack__";
          applyPanoSource(img);
          syncPresetActive("__pack__");
        };
        img.src = configuredPanoUrl;
      }

      const spotButtonMap = new Map();
      if (hotspotsLayer && hotspotListEl) {
        for (const spot of hotspots) {
          const marker = document.createElement("button");
          marker.type = "button";
          marker.className = "world-hotspot-marker";
          marker.innerHTML = `<span class="spot-dot">${spot.icon}</span><span class="spot-label">${spot.label}</span>`;
          addListener(marker, "click", (e) => {
            e.stopPropagation();
            focusHotspot(spot);
          });
          hotspotsLayer.appendChild(marker);
          spotButtonMap.set(spot.id, marker);

          const itemBtn = document.createElement("button");
          itemBtn.type = "button";
          itemBtn.className = "chip world-spot-item";
          itemBtn.dataset.spotId = spot.id;
          itemBtn.textContent = `${spot.icon} ${spot.label}`;
          addListener(itemBtn, "click", () => focusHotspot(spot));
          hotspotListEl.appendChild(itemBtn);
        }
      }

      addListener(panoInput, "change", () => {
        const file = panoInput?.files?.[0];
        if (!file || typeof URL === "undefined" || typeof Image === "undefined") return;
        if (uploadedPanoUrl) URL.revokeObjectURL(uploadedPanoUrl);
        uploadedPanoUrl = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
          if (!mounted) return;
          applyPanoSource(img);
          syncPresetActive("");
        };
        img.src = uploadedPanoUrl;
      });

      addListener(autoOrbitToggle, "change", () => {
        autoOrbit = Boolean(autoOrbitToggle.checked);
      });

      addListener(showGuideToggle, "change", () => {
        showGuide = Boolean(showGuideToggle.checked);
        if (guideAvatarBox) guideAvatarBox.style.display = showGuide ? "" : "none";
      });

      addListener(resetViewBtn, "click", () => {
        targetCam = { yaw: 0, pitch: 0, fov: 78 };
        activeSpotId = null;
      });

      addListener(viewportEl, "pointerdown", (e) => {
        if (e.target?.closest?.(".world-hotspot-marker")) return;
        dragging = true;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        dragStartYaw = targetCam.yaw;
        dragStartPitch = targetCam.pitch;
        viewportEl?.classList?.add?.("is-dragging");
      });

      if (typeof globalThis.window !== "undefined") {
        addListener(globalThis.window, "pointermove", (e) => {
          if (!dragging) return;
          const dx = e.clientX - dragStartX;
          const dy = e.clientY - dragStartY;
          targetCam.yaw = normalizeYaw(dragStartYaw - dx * 0.0052);
          targetCam.pitch = clamp(dragStartPitch + dy * 0.0038, -0.52, 0.52);
        });
        addListener(globalThis.window, "pointerup", () => {
          dragging = false;
          viewportEl?.classList?.remove?.("is-dragging");
        });
      }

      addListener(
        viewportEl,
        "wheel",
        (e) => {
          e.preventDefault();
          targetCam.fov = clamp(targetCam.fov + e.deltaY * 0.04, 52, 105);
        },
        { passive: false }
      );

      addListener(guideAvatarBox, "click", (e) => {
        e.stopPropagation();
        activeExpr = "happy";
        exprTimer = 2.4;
        showBubble("试着拖拽画面 360° 环顾茶室，或点击发光热点让我为你导览吧 ✨");
      });

      lastTime = nowMs();

      const tick = (now) => {
        if (!mounted) return;
        const dt = clamp((now - lastTime) / 1000, 0.001, 0.05);
        lastTime = now;
        const timeSec = now / 1000;

        const stepped = stepWorld360Camera(camera, targetCam, dt, { autoOrbit, dragging });
        camera = stepped.camera;
        targetCam = stepped.target;

        if (exprTimer > 0) {
          exprTimer = Math.max(0, exprTimer - dt);
          if (exprTimer === 0) activeExpr = "default";
        }

        if (glRenderer) {
          glRenderer.render(camera);
        } else if (worldCtx2D) {
          drawPanoramaViewport2D(worldCtx2D, panoSource, camera);
        }

        if (compassEl) {
          const deg = Math.round((((camera.yaw * 180) / Math.PI) % 360 + 360) % 360);
          compassEl.textContent = `方位 ${deg}° · FOV ${Math.round(camera.fov)}°`;
        }

        if (viewportEl && spotButtonMap.size > 0) {
          const rect = viewportEl.getBoundingClientRect();
          const vw = rect.width || worldCanvas?.width || 960;
          const vh = rect.height || worldCanvas?.height || 580;
          for (const spot of hotspots) {
            const btn = spotButtonMap.get(spot.id);
            if (!btn) continue;
            const proj = projectHotspotToScreen(spot, camera, { width: vw, height: vh });
            if (proj.visible) {
              btn.style.display = "inline-flex";
              btn.style.left = `${proj.x}px`;
              btn.style.top = `${proj.y}px`;
              btn.classList.toggle("active", spot.id === activeSpotId);
            } else {
              btn.style.display = "none";
            }
          }
        }

        if (showGuide && avatarCtx && avatarCanvas) {
          const yawVel = shortestYawDelta(camera.yaw, targetCam.yaw);
          const lookTargetX = clamp(yawVel * 1.4, -0.85, 0.85);
          const lookTargetY = clamp(-camera.pitch * 1.1, -0.6, 0.6);

          avatarState.lookX = stepSpring(avatarState.lookX, lookTargetX, dt, 100, 14);
          avatarState.lookY = stepSpring(avatarState.lookY, lookTargetY, dt, 100, 14);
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

          avatarCtx.clearRect(0, 0, avatarCanvas.width, avatarCanvas.height);
          const expr = resolveExpressionState({
            expression: activeExpr,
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
          renderAvatarFrame(avatarCtx, {
            images,
            rig: pack.rig,
            state: avatarState,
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
      if (bubbleTimer !== null) {
        clearTimeout(bubbleTimer);
        bubbleTimer = null;
      }
      if (uploadedPanoUrl && typeof URL !== "undefined") {
        URL.revokeObjectURL(uploadedPanoUrl);
        uploadedPanoUrl = null;
      }
      if (glRenderer) {
        glRenderer.dispose();
        glRenderer = null;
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