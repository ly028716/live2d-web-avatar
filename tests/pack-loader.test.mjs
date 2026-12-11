import test from "node:test";
import assert from "node:assert/strict";
import {
  CORE_REQUIRED_PARTS,
  OPTIONAL_PARTS,
  normalizePackManifest,
  buildLegacyPack,
  resolveOptionalParts,
  indexLocalPackFiles,
  loadPackRegistry,
  loadCharacterPack,
  loadLocalCharacterPack,
  disposePackResources,
} from "../src/core/pack-loader.js";

test("exports expected CORE_REQUIRED_PARTS and OPTIONAL_PARTS", () => {
  assert.deepEqual(CORE_REQUIRED_PARTS, ["body_base", "eye_open", "mouth_smile"]);
  assert.deepEqual(OPTIONAL_PARTS, [
    "twintail_left",
    "twintail_right",
    "front_hair",
    "eye_half",
    "eye_wink",
    "eye_closed",
    "mouth_neutral",
    "mouth_happy",
    "mouth_surprised",
    "pupil_left",
    "pupil_right",
    "brow_left",
    "brow_right",
  ]);
});

test("normalizePackManifest fills optional defaults and resolves relative paths", () => {
  const normalized = normalizePackManifest(
    {
      id: "cyber-cat",
      name: "赛博猫娘",
      voices: [
        { id: "hi", text: "你好", file: "voices/hi.mp3", expression: "happy" },
      ],
      comic: "comic.json",
    },
    "./assets/packs/cyber-cat"
  );

  assert.equal(normalized.id, "cyber-cat");
  assert.equal(normalized.name, "赛博猫娘");
  assert.deepEqual(normalized.theme, {
    accent: "#ff6b8b",
    bgGradient: ["#131622", "#1e1b2e"],
  });
  assert.deepEqual(normalized.card, {});
  assert.deepEqual(normalized.world360, {
    panorama: null,
    fallbackPreset: "crimson-parlor",
    hotspots: [],
  });
  assert.equal(normalized.partsBasePath, "parts");
  assert.equal(normalized.rig, "rig.json");
  assert.equal(normalized.rigUrl, "./assets/packs/cyber-cat/rig.json");
  assert.equal(normalized.partsBaseUrl, "./assets/packs/cyber-cat/parts/");
  assert.equal(normalized.voices.length, 1);
  assert.equal(normalized.voices[0].audioUrl, "./assets/packs/cyber-cat/voices/hi.mp3");
  assert.equal(normalized.comic, "comic.json");
});

test("normalizePackManifest defaults baseUrl and preserves partial theme/world360 overrides", () => {
  const normalized = normalizePackManifest({
    id: "custom",
    theme: { accent: "#38bdf8" },
    world360: { fallbackPreset: "neon-alley" },
  });

  assert.equal(normalized.rigUrl, "./assets/packs/maid-gothic/rig.json");
  assert.equal(normalized.partsBaseUrl, "./assets/packs/maid-gothic/parts/");
  assert.deepEqual(normalized.theme, {
    accent: "#38bdf8",
    bgGradient: ["#131622", "#1e1b2e"],
  });
  assert.deepEqual(normalized.world360, {
    panorama: null,
    fallbackPreset: "neon-alley",
    hotspots: [],
  });
  assert.deepEqual(normalized.voices, []);
});

test("buildLegacyPack constructs standard in-memory pack from legacy rig.json", () => {
  const rigData = { canvas: { width: 482, height: 736 }, pivots: {} };
  const pack = buildLegacyPack(rigData, "./assets/");

  assert.equal(pack.id, "legacy-default");
  assert.equal(pack.name, "默认角色");
  assert.equal(pack.rigData, rigData);
  assert.equal(pack.rigUrl, "./assets/rig.json");
  assert.equal(pack.partsBaseUrl, "./assets/");
  assert.equal(pack.parts.body_base, "./assets/body_base.png");
  assert.equal(pack.parts.eye_open, "./assets/eye_open.png");
  assert.equal(pack.parts.mouth_smile, "./assets/mouth_smile.png");
  assert.equal(pack.parts.twintail_left, "./assets/twintail_left.png");
  assert.equal(Object.keys(pack.parts).length, CORE_REQUIRED_PARTS.length + OPTIONAL_PARTS.length);
});

test("resolveOptionalParts allows omitting twintails and front_hair but rejects missing core parts", () => {
  const coreOnly = resolveOptionalParts(
    { canvas: { width: 400, height: 600 } },
    {
      body_base: { width: 400 },
      eye_open: { width: 100 },
      mouth_smile: { width: 40 },
    }
  );

  assert.equal(coreOnly.ok, true);
  assert.deepEqual(coreOnly.missingRequired, []);
  assert.deepEqual(coreOnly.availableParts, ["body_base", "eye_open", "mouth_smile"]);
  assert.ok(coreOnly.skippedOptional.includes("twintail_left"));
  assert.ok(coreOnly.skippedOptional.includes("twintail_right"));
  assert.ok(coreOnly.skippedOptional.includes("front_hair"));
  assert.equal(coreOnly.skippedOptional.length, OPTIONAL_PARTS.length);

  const missingCore = resolveOptionalParts(
    {},
    {
      body_base: { width: 400 },
      twintail_left: { width: 120 },
    }
  );

  assert.equal(missingCore.ok, false);
  assert.deepEqual(missingCore.missingRequired, ["eye_open", "mouth_smile"]);
});

test("indexLocalPackFiles strips shared top-level directory prefix", () => {
  const f1 = { webkitRelativePath: "my-char/pack.json", name: "pack.json" };
  const f2 = { webkitRelativePath: "my-char/rig.json", name: "rig.json" };
  const f3 = { webkitRelativePath: "my-char/parts/body_base.png", name: "body_base.png" };

  const indexed = indexLocalPackFiles([f1, f2, f3]);

  assert.equal(indexed.rootName, "my-char");
  assert.equal(indexed.hasPackJson, true);
  assert.equal(indexed.hasRigJson, true);
  assert.equal(indexed.filesByPath["pack.json"], f1);
  assert.equal(indexed.filesByPath["rig.json"], f2);
  assert.equal(indexed.filesByPath["parts/body_base.png"], f3);
});

test("indexLocalPackFiles handles files without prefix, Windows backslashes, and legacy root body_base.png", () => {
  const f1 = { webkitRelativePath: "", name: "rig.json" };
  const f2 = { webkitRelativePath: "\\body_base.png\\", name: "body_base.png" };
  const f3 = { webkitRelativePath: "parts\\eye_open.png", name: "eye_open.png" };

  const indexed = indexLocalPackFiles([f1, f2, f3]);

  assert.equal(indexed.rootName, "");
  assert.equal(indexed.hasPackJson, false);
  assert.equal(indexed.hasRigJson, true);
  assert.equal(indexed.filesByPath["rig.json"], f1);
  assert.equal(indexed.filesByPath["body_base.png"], f2);
  assert.equal(indexed.filesByPath["parts/eye_open.png"], f3);
});

test("indexLocalPackFiles throws readable Chinese errors when pack.json+rig.json or body_base.png are missing", () => {
  assert.throws(
    () =>
      indexLocalPackFiles([
        { webkitRelativePath: "bad/parts/body_base.png", name: "body_base.png" },
      ]),
    (err) => err instanceof Error && /pack\.json/.test(err.message) && /rig\.json/.test(err.message)
  );

  assert.throws(
    () =>
      indexLocalPackFiles([
        { webkitRelativePath: "bad/pack.json", name: "pack.json" },
        { webkitRelativePath: "bad/rig.json", name: "rig.json" },
        { webkitRelativePath: "bad/parts/eye_open.png", name: "eye_open.png" },
      ]),
    (err) => err instanceof Error && /body_base\.png/.test(err.message)
  );
});

test("disposePackResources revokes all objectUrls and empties array", () => {
  const revoked = [];
  const originalRevoke = globalThis.URL?.revokeObjectURL;
  if (globalThis.URL) {
    globalThis.URL.revokeObjectURL = (u) => revoked.push(u);
  }
  try {
    const pack = { objectUrls: ["blob:1", "blob:2"] };
    disposePackResources(pack);
    assert.deepEqual(revoked, ["blob:1", "blob:2"]);
    assert.deepEqual(pack.objectUrls, []);
    assert.doesNotThrow(() => disposePackResources(null));
  } finally {
    if (globalThis.URL && originalRevoke) {
      globalThis.URL.revokeObjectURL = originalRevoke;
    }
  }
});

test("loadPackRegistry falls back to ./assets/rig.json when index.json fails", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(url);
    if (url === "./assets/packs/index.json") {
      return { ok: false, status: 404 };
    }
    if (url === "./assets/rig.json") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ canvas: { width: 482, height: 736 }, pivots: {} }),
      };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const registry = await loadPackRegistry("./assets/packs/index.json");
    assert.equal(registry.isLegacyFallback, true);
    assert.equal(registry.defaultPackId, "legacy-default");
    assert.equal(registry.packs.length, 1);
    assert.deepEqual(requested, ["./assets/packs/index.json", "./assets/rig.json"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("loadCharacterPack skips missing optional parts and does not fetch comic.json", async () => {
  const originalFetch = globalThis.fetch;
  const originalImage = globalThis.Image;
  const fetchedUrls = [];

  globalThis.fetch = async (url) => {
    fetchedUrls.push(url);
    if (url.endsWith("pack.json")) {
      return {
        ok: true,
        json: async () => ({ id: "simple-char", name: "Simple", comic: "comic.json" }),
      };
    }
    if (url.endsWith("rig.json")) {
      return {
        ok: true,
        json: async () => ({ canvas: { width: 400, height: 600 }, pivots: {} }),
      };
    }
    return { ok: false, status: 404 };
  };

  globalThis.Image = class MockImage {
    set src(val) {
      queueMicrotask(() => {
        if (
          val.endsWith("body_base.png") ||
          val.endsWith("eye_open.png") ||
          val.endsWith("mouth_smile.png")
        ) {
          this.onload?.();
        } else {
          this.onerror?.(new Error("404"));
        }
      });
    }
  };

  try {
    const loaded = await loadCharacterPack("./assets/packs/simple-char/pack.json");
    assert.equal(loaded.manifest.id, "simple-char");
    assert.equal(loaded.manifest.comic, "comic.json");
    assert.ok(!fetchedUrls.some((u) => u.includes("comic.json")));
    assert.deepEqual(Object.keys(loaded.images).sort(), [
      "body_base",
      "eye_open",
      "mouth_smile",
    ]);
    assert.deepEqual(loaded.objectUrls, []);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.Image = originalImage;
  }
});

test("loadLocalCharacterPack cleans up created objectUrls when JSON is corrupt or required part fails", async () => {
  const originalCreate = globalThis.URL.createObjectURL;
  const originalRevoke = globalThis.URL.revokeObjectURL;
  const originalImage = globalThis.Image;
  let seq = 0;
  const created = [];
  const revoked = [];

  globalThis.URL.createObjectURL = () => {
    const url = `blob:local-${++seq}`;
    created.push(url);
    return url;
  };
  globalThis.URL.revokeObjectURL = (url) => {
    revoked.push(url);
  };
  globalThis.Image = class MockImage {
    set src(val) {
      queueMicrotask(() => this.onload?.());
    }
  };

  try {
    // 1. Corrupt pack.json
    await assert.rejects(
      () =>
        loadLocalCharacterPack([
          {
            webkitRelativePath: "char/pack.json",
            name: "pack.json",
            text: async () => "{broken json",
          },
          {
            webkitRelativePath: "char/parts/body_base.png",
            name: "body_base.png",
          },
        ]),
      /pack\.json JSON 格式损坏/
    );

    // 2. Valid pack.json + rig.json + voice + body_base.png, missing eye_open.png -> revokes created voice/body_base URLs
    await assert.rejects(
      () =>
        loadLocalCharacterPack([
          {
            webkitRelativePath: "char/pack.json",
            name: "pack.json",
            text: async () =>
              JSON.stringify({
                id: "local-char",
                voices: [{ id: "v1", file: "voices/v1.mp3" }],
              }),
          },
          {
            webkitRelativePath: "char/rig.json",
            name: "rig.json",
            text: async () => JSON.stringify({ canvas: { width: 400, height: 600 } }),
          },
          { webkitRelativePath: "char/voices/v1.mp3", name: "v1.mp3" },
          { webkitRelativePath: "char/parts/body_base.png", name: "body_base.png" },
        ]),
      /eye_open\.png/
    );

    assert.equal(created.length, 2);
    assert.deepEqual(revoked, created);
  } finally {
    globalThis.URL.createObjectURL = originalCreate;
    globalThis.URL.revokeObjectURL = originalRevoke;
    globalThis.Image = originalImage;
  }
});
