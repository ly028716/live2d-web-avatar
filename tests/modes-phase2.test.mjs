import test from "node:test";
import assert from "node:assert/strict";
import {
  RARITY_THEMES,
  normalizeCardConfig,
  computeCardTilt,
  createCardMode,
} from "../src/modes/card.js";
import {
  buildParallaxChapters,
  computeParallaxOffsets,
  createParallaxMode,
} from "../src/modes/parallax.js";
import {
  MODE_CATALOG,
  resolveTargetMode,
  switchMode,
} from "../src/main.js";

test("normalizeCardConfig fills defaults for missing card metadata and clamps stats", () => {
  const emptyPack = { manifest: { name: "测试角色" } };
  const normalized = normalizeCardConfig(emptyPack);

  assert.equal(normalized.characterName, "测试角色");
  assert.equal(normalized.title, "测试角色");
  assert.equal(normalized.rarity, "SSR");
  assert.equal(normalized.serial, "#001");
  assert.equal(normalized.stats.charm, 90);
  assert.equal(normalized.stats.elegance, 88);
  assert.equal(normalized.stats.wit, 85);

  const customPack = {
    manifest: {
      name: "哥特女仆",
      card: {
        title: "Crimson Tea Maid",
        rarity: "sr",
        serial: "#007",
        quote: "请慢用红茶。",
        stats: { charm: 150, elegance: -10, wit: "bad" },
      },
    },
  };
  const custom = normalizeCardConfig(customPack);
  assert.equal(custom.rarity, "SR");
  assert.equal(custom.serial, "#007");
  assert.equal(custom.stats.charm, 100);
  assert.equal(custom.stats.elegance, 0);
  assert.equal(custom.stats.wit, 85);
  assert.ok(RARITY_THEMES.R && RARITY_THEMES.SR && RARITY_THEMES.SSR);
});

test("computeCardTilt computes clamped 3D tilt, glare percentage, and inner avatar look-at", () => {
  const rect = { left: 100, top: 50, width: 360, height: 520 };

  const center = computeCardTilt({
    pointerX: 280,
    pointerY: 310,
    rect,
    maxDeg: 14,
  });
  assert.equal(center.rotateX, 0);
  assert.equal(center.rotateY, 0);
  assert.equal(center.glareX, 50);
  assert.equal(center.glareY, 50);
  assert.equal(center.lookX, 0);
  assert.equal(center.lookY, 0);

  const topRight = computeCardTilt({
    pointerX: 1000,
    pointerY: -200,
    rect,
    maxDeg: 14,
  });
  assert.equal(topRight.rotateX, 14);
  assert.equal(topRight.rotateY, 14);
  assert.equal(topRight.glareX, 100);
  assert.equal(topRight.glareY, 0);
  assert.ok(topRight.lookX > 0 && topRight.lookX <= 1);
  assert.ok(topRight.lookY < 0 && topRight.lookY >= -1);

  const invalid = computeCardTilt({ pointerX: 10, pointerY: 10, rect: { width: 0, height: 0 } });
  assert.deepEqual(invalid, {
    rotateX: 0,
    rotateY: 0,
    glareX: 50,
    glareY: 50,
    lookX: 0,
    lookY: 0,
  });
});

test("buildParallaxChapters builds 3 chapters from pack metadata and parts", () => {
  const chapters = buildParallaxChapters({
    manifest: {
      name: "哥特双马尾女仆",
      card: { title: "Crimson Tea Maid", rarity: "SSR", serial: "#001", stats: { charm: 96 } },
      voices: [
        { id: "welcome", text: "欢迎回来！", expression: "happy" },
        { id: "shy", text: "别盯着看啦。", expression: "shy" },
      ],
    },
    rig: { canvas: { width: 482, height: 736 } },
    parts: { body_base: {}, eye_open: {}, mouth_smile: {} },
  });

  assert.equal(chapters.length, 3);
  assert.equal(chapters[0].id, "profile");
  assert.equal(chapters[1].id, "rigging");
  assert.equal(chapters[2].id, "quotes");
  assert.equal(chapters[0].voiceId, "welcome");
  assert.equal(chapters[1].metrics[0].value, "3 层");
  assert.equal(chapters[1].metrics[2].value, "自适应");
});

test("computeParallaxOffsets maps scrollProgress and mouse offsets to clamped 2.5D transforms", () => {
  const start = computeParallaxOffsets({ scrollProgress: 0, mouseX: 0, mouseY: 0, chapterCount: 3 });
  assert.equal(start.activeChapterIndex, 0);
  assert.equal(start.avatarScale, 1);

  const mid = computeParallaxOffsets({ scrollProgress: 0.5, mouseX: 1, mouseY: -1, chapterCount: 3 });
  assert.equal(mid.activeChapterIndex, 1);
  assert.ok(mid.avatarScale > 1);
  assert.ok(mid.bgOffsetX < 0);
  assert.ok(mid.fgOffsetX > 0);

  const end = computeParallaxOffsets({ scrollProgress: 1.5, mouseX: 2, mouseY: -2, chapterCount: 3 });
  assert.equal(end.scrollProgress, 1);
  assert.equal(end.activeChapterIndex, 2);
  assert.ok(end.avatarLookX <= 1 && end.avatarLookX >= -1);
  assert.ok(end.avatarLookY <= 1 && end.avatarLookY >= -1);
});

test("createCardMode and createParallaxMode expose lifecycle controllers and unmount safely", () => {
  const cardMode = createCardMode();
  assert.equal(typeof cardMode.mount, "function");
  assert.equal(typeof cardMode.unmount, "function");
  assert.doesNotThrow(() => cardMode.unmount());

  const parallaxMode = createParallaxMode();
  assert.equal(typeof parallaxMode.mount, "function");
  assert.equal(typeof parallaxMode.unmount, "function");
  assert.doesNotThrow(() => parallaxMode.unmount());
});

test("switchMode can transition to card and parallax modes", () => {
  assert.equal(resolveTargetMode("card", "vtuber")?.id, "card");
  assert.equal(resolveTargetMode("parallax", "card")?.id, "parallax");

  const calls = [];
  const res = switchMode({
    modeId: "card",
    currentModeId: "vtuber",
    currentController: { unmount: () => calls.push("unmount:vtuber") },
    container: { innerHTML: "" },
    context: {},
    modeFactories: {
      card: () => ({
        mount: () => calls.push("mount:card"),
        unmount: () => calls.push("unmount:card"),
      }),
    },
    catalog: MODE_CATALOG,
  });

  assert.equal(res.switched, true);
  assert.equal(res.modeId, "card");
  assert.deepEqual(calls, ["unmount:vtuber", "mount:card"]);
});