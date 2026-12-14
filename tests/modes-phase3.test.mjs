import test from "node:test";
import assert from "node:assert/strict";
import {
  MINIGAME_ITEMS,
  createMinigameState,
  spawnMinigameItem,
  stepMinigameFrame,
  createMinigameMode,
} from "../src/modes/minigame.js";
import {
  buildDefaultComicScript,
  computeComicPanelTransform,
  stepComicPlayback,
  createComicMode,
} from "../src/modes/comic.js";
import { MODE_CATALOG, resolveTargetMode, switchMode } from "../src/main.js";

test("createMinigameState and spawnMinigameItem produce valid initial state and bounded items", () => {
  const st = createMinigameState({ width: 560, height: 620 });
  assert.equal(st.status, "idle");
  assert.equal(st.lives, 3);
  assert.equal(st.score, 0);
  assert.ok(MINIGAME_ITEMS.length >= 4);

  const chili = spawnMinigameItem(st, () => 0.1);
  assert.equal(chili.id, "chili");
  assert.equal(chili.good, false);
  assert.ok(chili.x >= 36 && chili.x <= 524);

  const cake = spawnMinigameItem(st, () => 0.92);
  assert.equal(cake.id, "cake");
  assert.equal(cake.good, true);
});

test("stepMinigameFrame scores good catches, deducts lives on bad catches, and handles timeout", () => {
  const st = createMinigameState({ width: 560, height: 620, durationSec: 10, lives: 2 });
  st.status = "playing";
  st.items = [
    { ...MINIGAME_ITEMS[0], uid: 1, x: st.trayX, y: st.trayY - 4 },
    { ...MINIGAME_ITEMS[3], uid: 2, x: st.trayX, y: st.trayY - 4 },
  ];

  const afterCatch = stepMinigameFrame(st, 0.016, { targetTrayX: st.trayX });
  assert.equal(afterCatch.state.score, 10);
  assert.equal(afterCatch.state.lives, 1);
  assert.equal(afterCatch.state.combo, 0);
  assert.equal(afterCatch.events.some((e) => e.type === "catch_good"), true);
  assert.equal(afterCatch.events.some((e) => e.type === "catch_bad"), true);

  // Timeout transitions to gameover
  const nearEnd = { ...afterCatch.state, timeLeft: 0.01 };
  const afterTimeout = stepMinigameFrame(nearEnd, 0.05);
  assert.equal(afterTimeout.state.status, "gameover");
  assert.equal(afterTimeout.events.some((e) => e.type === "gameover"), true);
});

test("buildDefaultComicScript builds 4 panels and computeComicPanelTransform interpolates smoothly", () => {
  const panels = buildDefaultComicScript({
    manifest: {
      name: "哥特女仆",
      voices: [{ id: "v1", text: "欢迎回来！", expression: "happy" }],
    },
  });
  assert.equal(panels.length, 4);
  assert.equal(panels[0].speaker, "哥特女仆");
  assert.equal(panels[0].text, "欢迎回来！");

  const start = computeComicPanelTransform({ zoomStart: 1.0, zoomEnd: 1.2, panX: 20, panY: -10 }, 0);
  assert.equal(start.scale, 1);
  assert.equal(start.offsetX, 0);

  const end = computeComicPanelTransform({ zoomStart: 1.0, zoomEnd: 1.2, panX: 20, panY: -10 }, 1);
  assert.equal(end.scale, 1.2);
  assert.equal(end.offsetX, 20);
  assert.equal(end.offsetY, -10);
});

test("stepComicPlayback advances panels, loops when enabled, and stops when loop is false", () => {
  const panels = [
    { id: "p1", durationMs: 1000 },
    { id: "p2", durationMs: 1000 },
  ];

  const step1 = stepComicPlayback({ panelIndex: 0, elapsedMs: 900, playing: true, loop: false }, 200, panels);
  assert.equal(step1.changedPanel, true);
  assert.equal(step1.state.panelIndex, 1);
  assert.equal(step1.finished, false);

  const step2 = stepComicPlayback(step1.state, 1200, panels);
  assert.equal(step2.finished, true);
  assert.equal(step2.state.playing, false);

  const loopStep = stepComicPlayback({ panelIndex: 1, elapsedMs: 900, playing: true, loop: true }, 200, panels);
  assert.equal(loopStep.changedPanel, true);
  assert.equal(loopStep.state.panelIndex, 0);
  assert.equal(loopStep.state.playing, true);
});

test("createMinigameMode and createComicMode expose lifecycle controllers and switchMode supports them", () => {
  const gameMode = createMinigameMode();
  assert.equal(typeof gameMode.mount, "function");
  assert.equal(typeof gameMode.unmount, "function");
  assert.doesNotThrow(() => gameMode.unmount());

  const comicMode = createComicMode();
  assert.equal(typeof comicMode.mount, "function");
  assert.equal(typeof comicMode.unmount, "function");
  assert.doesNotThrow(() => comicMode.unmount());

  assert.equal(resolveTargetMode("minigame", "vtuber")?.id, "minigame");
  assert.equal(resolveTargetMode("comic", "minigame")?.id, "comic");

  const calls = [];
  const res = switchMode({
    modeId: "comic",
    currentModeId: "minigame",
    currentController: { unmount: () => calls.push("unmount:minigame") },
    container: { innerHTML: "" },
    context: {},
    modeFactories: {
      comic: () => ({
        mount: () => calls.push("mount:comic"),
        unmount: () => {},
      }),
    },
    catalog: MODE_CATALOG,
  });
  assert.equal(res.switched, true);
  assert.deepEqual(calls, ["unmount:minigame", "mount:comic"]);
});