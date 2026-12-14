import test from "node:test";
import assert from "node:assert/strict";
import {
  WORLD360_PRESETS,
  normalizeYaw,
  shortestYawDelta,
  buildWorld360Hotspots,
  stepWorld360Camera,
  projectHotspotToScreen,
  createWorld360Mode,
} from "../src/modes/world360.js";

import {
  VIDEO_ASPECT_PRESETS,
  buildDefaultVideoTimeline,
  computeVideoTotalDuration,
  resolveVideoSceneAtTime,
  computeVideoCameraMotion,
  createVideoMakerMode,
} from "../src/modes/video-maker.js";

import { MODE_CATALOG, resolveTargetMode, switchMode } from "../src/main.js";

test("normalizeYaw and shortestYawDelta wrap angles across -PI/PI seam", () => {
  assert.ok(Math.abs(normalizeYaw(0)) < 1e-6);
  assert.ok(Math.abs(normalizeYaw(Math.PI * 2)) < 1e-6);
  assert.ok(Math.abs(normalizeYaw(-Math.PI * 3) + Math.PI) < 1e-6);

  const delta = shortestYawDelta(Math.PI - 0.1, -Math.PI + 0.1);
  assert.ok(Math.abs(delta - 0.2) < 1e-6);
});

test("buildWorld360Hotspots merges pack hotspots with defaults and links voices", () => {
  const spots = buildWorld360Hotspots({
    manifest: {
      voices: [{ id: "tea", text: "要喝红茶吗？", expression: "happy" }],
      world360: {
        hotspots: [{ yaw: 0.2, pitch: -0.05, label: "红茶桌", voiceId: "tea" }],
      },
    },
  });
  assert.ok(spots.length >= 4);
  assert.equal(spots[0].label, "红茶桌");
  assert.equal(spots[0].text, "要喝红茶吗？");
  assert.ok(WORLD360_PRESETS.length >= 3);
});

test("stepWorld360Camera smoothly approaches target, clamps pitch/fov, and supports autoOrbit", () => {
  const res = stepWorld360Camera(
    { yaw: 0, pitch: 0, fov: 78 },
    { yaw: 1.0, pitch: 2.0, fov: 30 },
    0.05,
    { autoOrbit: false, dragging: false }
  );
  assert.ok(res.camera.yaw > 0 && res.camera.yaw < 1.0);
  assert.equal(res.target.pitch, 0.52);
  assert.equal(res.target.fov, 52);

  const orbit = stepWorld360Camera(
    { yaw: 0, pitch: 0, fov: 78 },
    { yaw: 0, pitch: 0, fov: 78 },
    0.1,
    { autoOrbit: true, dragging: false }
  );
  assert.ok(orbit.target.yaw > 0);
});

test("projectHotspotToScreen projects visible center hotspot and hides behind-camera hotspot", () => {
  const front = projectHotspotToScreen(
    { yaw: 0, pitch: 0 },
    { yaw: 0, pitch: 0, fov: 80 },
    { width: 800, height: 500 }
  );
  assert.equal(front.visible, true);
  assert.equal(front.x, 400);
  assert.equal(front.y, 250);

  const behind = projectHotspotToScreen(
    { yaw: Math.PI, pitch: 0 },
    { yaw: 0, pitch: 0, fov: 80 },
    { width: 800, height: 500 }
  );
  assert.equal(behind.visible, false);
});

test("createWorld360Mode exposes lifecycle controller and switchMode supports world360", () => {
  const mode = createWorld360Mode();
  assert.equal(typeof mode.mount, "function");
  assert.equal(typeof mode.unmount, "function");
  assert.doesNotThrow(() => mode.unmount());

  assert.equal(resolveTargetMode("world360", "vtuber")?.id, "world360");

  const calls = [];
  const res = switchMode({
    modeId: "world360",
    currentModeId: "vtuber",
    currentController: { unmount: () => calls.push("unmount:vtuber") },
    container: { innerHTML: "" },
    context: {},
    modeFactories: {
      world360: () => ({
        mount: () => calls.push("mount:world360"),
        unmount: () => {},
      }),
    },
    catalog: MODE_CATALOG,
  });
  assert.equal(res.switched, true);
  assert.deepEqual(calls, ["unmount:vtuber", "mount:world360"]);
});

test("buildDefaultVideoTimeline and computeVideoTotalDuration create 3 valid scenes", () => {
  const scenes = buildDefaultVideoTimeline({
    manifest: {
      voices: [{ id: "welcome", text: "欢迎回来！", expression: "happy" }],
    },
  });
  assert.equal(scenes.length, 3);
  assert.equal(scenes[0].voiceId, "welcome");
  assert.equal(scenes[0].subtitle, "欢迎回来！");
  assert.equal(computeVideoTotalDuration(scenes), 9600);
  assert.equal(VIDEO_ASPECT_PRESETS.landscape.width, 1280);
  assert.equal(VIDEO_ASPECT_PRESETS.portrait.height, 1280);
});

test("resolveVideoSceneAtTime resolves scene index, progress, and crossfade alpha", () => {
  const scenes = [
    { id: "s1", durationMs: 2000 },
    { id: "s2", durationMs: 3000 },
  ];
  const start = resolveVideoSceneAtTime(scenes, 0);
  assert.equal(start.sceneIndex, 0);
  assert.equal(start.fadeAlpha, 0);

  const mid = resolveVideoSceneAtTime(scenes, 1000);
  assert.equal(mid.sceneIndex, 0);
  assert.equal(mid.fadeAlpha, 1);

  const second = resolveVideoSceneAtTime(scenes, 3500);
  assert.equal(second.sceneIndex, 1);
  assert.equal(second.progress, 0.5);
});

test("computeVideoCameraMotion interpolates zoom-in, zoom-out, pan-right, and static", () => {
  assert.equal(computeVideoCameraMotion("zoom-in", 0).scale, 1);
  assert.equal(computeVideoCameraMotion("zoom-in", 1).scale, 1.15);
  assert.equal(computeVideoCameraMotion("zoom-out", 0).scale, 1.16);
  assert.equal(computeVideoCameraMotion("zoom-out", 1).scale, 1);
  assert.equal(computeVideoCameraMotion("pan-right", 0).offsetX, -22);
  assert.equal(computeVideoCameraMotion("pan-right", 1).offsetX, 22);
  assert.equal(computeVideoCameraMotion("static", 0.5).scale, 1);
});

test("createVideoMakerMode exposes lifecycle controller and switchMode supports video", () => {
  const mode = createVideoMakerMode();
  assert.equal(typeof mode.mount, "function");
  assert.equal(typeof mode.unmount, "function");
  assert.doesNotThrow(() => mode.unmount());

  assert.equal(resolveTargetMode("video", "world360")?.id, "video");
});