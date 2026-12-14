import {
  loadPackRegistry,
  loadCharacterPack,
  loadLocalCharacterPack,
  disposePackResources,
} from "./core/pack-loader.js";
import { createVoicePlayer } from "./core/voice-player.js";
import { createVtuberMode } from "./modes/vtuber.js";
import { createCardMode } from "./modes/card.js";
import { createWorld360Mode } from "./modes/world360.js";
import { createComicMode } from "./modes/comic.js";
import { createMinigameMode } from "./modes/minigame.js";
import { createParallaxMode } from "./modes/parallax.js";
import { createMemeMode } from "./modes/meme.js";
import { createVoiceStudioMode } from "./modes/voice-studio.js";
import { createVideoMakerMode } from "./modes/video-maker.js";

export const MODE_CATALOG = Object.freeze([
  Object.freeze({ id: "vtuber", label: "1/ Live2D 舞台", enabled: true }),
  Object.freeze({ id: "card", label: "2/ 收藏闪卡", enabled: true }),
  Object.freeze({ id: "world360", label: "3/ 360° 世界", enabled: true }),
  Object.freeze({ id: "comic", label: "4/ 动态漫画", enabled: true }),
  Object.freeze({ id: "minigame", label: "5/ 2D 茶会游戏", enabled: true }),
  Object.freeze({ id: "parallax", label: "6/ 2.5D 视差网页", enabled: true }),
  Object.freeze({ id: "meme", label: "7/ 表情包生成", enabled: true }),
  Object.freeze({ id: "voice", label: "8/ 角色配音", enabled: true }),
  Object.freeze({ id: "video", label: "9/ 影片生成", enabled: true }),
]);

const DEFAULT_MODE_ID = "vtuber";

const MODE_FACTORIES = {
  vtuber: createVtuberMode,
  card: createCardMode,
  world360: createWorld360Mode,
  comic: createComicMode,
  minigame: createMinigameMode,
  parallax: createParallaxMode,
  meme: createMemeMode,
  voice: createVoiceStudioMode,
  video: createVideoMakerMode,
};

/**
 * Resolve whether `modeId` is a valid enabled transition from `currentModeId`.
 * Returns null if unknown, disabled, or identical to `currentModeId`.
 */
export function resolveTargetMode(modeId, currentModeId, catalog = MODE_CATALOG) {
  if (typeof modeId !== "string" || !modeId || !Array.isArray(catalog)) {
    return null;
  }
  const target = catalog.find((item) => item && item.id === modeId);
  if (!target || !target.enabled || target.id === currentModeId) {
    return null;
  }
  return target;
}

/**
 * Switch active mode controller strictly unmounting the current controller before mounting the next.
 */
export function switchMode({
  modeId,
  currentModeId,
  currentController = null,
  container,
  context,
  modeFactories = MODE_FACTORIES,
  catalog = MODE_CATALOG,
}) {
  const target = resolveTargetMode(modeId, currentModeId, catalog);
  if (!target) {
    return {
      switched: false,
      modeId: currentModeId,
      controller: currentController,
    };
  }

  const factory = modeFactories?.[target.id];
  if (typeof factory !== "function") {
    return {
      switched: false,
      modeId: currentModeId,
      controller: currentController,
    };
  }

  currentController?.unmount?.();
  const nextController = factory();
  nextController.mount(container, context);

  return {
    switched: true,
    modeId: target.id,
    target,
    controller: nextController,
  };
}

function hexToSoftRgba(hex, alpha = 0.18) {
  if (typeof hex !== "string") return null;
  const cleaned = hex.trim().replace(/^#/, "");
  let r;
  let g;
  let b;
  if (/^[0-9a-f]{3}$/i.test(cleaned)) {
    r = parseInt(cleaned[0] + cleaned[0], 16);
    g = parseInt(cleaned[1] + cleaned[1], 16);
    b = parseInt(cleaned[2] + cleaned[2], 16);
  } else if (/^[0-9a-f]{6}$/i.test(cleaned)) {
    r = parseInt(cleaned.slice(0, 2), 16);
    g = parseInt(cleaned.slice(2, 4), 16);
    b = parseInt(cleaned.slice(4, 6), 16);
  } else {
    return null;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Apply character pack theme accent variables or reset to stylesheet defaults.
 */
export function applyPackTheme(pack, rootEl) {
  if (!rootEl?.style) return;
  const rawAccent = pack?.manifest?.theme?.accent;
  const trimmed = typeof rawAccent === "string" ? rawAccent.trim() : "";
  const soft = trimmed ? hexToSoftRgba(trimmed, 0.18) : null;
  if (soft) {
    const normalizedAccent = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
    rootEl.style.setProperty("--accent", normalizedAccent);
    rootEl.style.setProperty("--accent-soft", soft);
  } else {
    rootEl.style.removeProperty("--accent");
    rootEl.style.removeProperty("--accent-soft");
  }
}

/**
 * Mount the top-bar Mode Shell, load default CharacterPack, and wire pack/mode switching.
 */
export async function bootstrapApp() {
  if (typeof document === "undefined") {
    return null;
  }

  const doc = document;
  const win = typeof window !== "undefined" ? window : null;

  const modeNav = doc.getElementById("modeNav");
  const packSelect = doc.getElementById("packSelect");
  const importPackBtn = doc.getElementById("importPackBtn");
  const localPackInput = doc.getElementById("localPackInput");
  const globalStatus = doc.getElementById("globalStatus");
  const modeRoot = doc.getElementById("modeRoot");

  if (!modeRoot) {
    throw new Error("页面缺少 #modeRoot 挂载容器。");
  }

  const voicePlayer = createVoicePlayer();
  let currentModeId = null;
  let currentController = null;
  let currentPack = null;
  let currentPackUid = null;
  let localImportSeq = 0;
  let packEntries = [];

  function setGlobalStatus(message, isError = false) {
    if (!globalStatus) return;
    globalStatus.textContent = message || "";
    globalStatus.classList.toggle("is-error", Boolean(isError));
    globalStatus.title = message || "";
  }

  const modeButtons = new Map();
  function syncModeButtons() {
    for (const [id, btn] of modeButtons.entries()) {
      btn.classList.toggle("active", id === currentModeId);
      btn.setAttribute("aria-pressed", id === currentModeId ? "true" : "false");
    }
  }

  function remountActiveMode() {
    const targetMode =
      MODE_CATALOG.find((m) => m.id === currentModeId && m.enabled) ||
      MODE_CATALOG.find((m) => m.id === DEFAULT_MODE_ID);
    if (!targetMode) return;
    const factory = MODE_FACTORIES[targetMode.id];
    if (typeof factory !== "function") return;
    currentController?.unmount?.();
    currentModeId = targetMode.id;
    currentController = factory();
    currentController.mount(modeRoot, { pack: currentPack, voicePlayer });
    syncModeButtons();
  }

  function renderPackOptions(selectedUid) {
    if (!packSelect) return;
    packSelect.innerHTML = "";
    for (const entry of packEntries) {
      const opt = doc.createElement("option");
      opt.value = entry.uid;
      opt.textContent = entry.label;
      packSelect.appendChild(opt);
    }
    if (selectedUid) {
      packSelect.value = selectedUid;
    }
  }

  function commitNewPack(nextPack, nextUid) {
    const prevPack = currentPack;
    currentController?.unmount?.();
    currentController = null;
    disposePackResources(prevPack);

    currentPack = nextPack;
    currentPackUid = nextUid;
    applyPackTheme(currentPack, doc.documentElement);
    remountActiveMode();
  }

  function setPackControlsBusy(busy) {
    if (packSelect) packSelect.disabled = busy;
    if (importPackBtn) importPackBtn.disabled = busy;
  }

  // Render 9 gameplay mode tabs in the top bar
  if (modeNav) {
    modeNav.innerHTML = "";
    for (const mode of MODE_CATALOG) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.dataset.modeId = mode.id;
      btn.className = mode.enabled ? "mode-tab" : "mode-tab disabled";

      if (mode.enabled) {
        btn.textContent = mode.label;
        btn.addEventListener("click", () => {
          if (!currentPack) return;
          const res = switchMode({
            modeId: mode.id,
            currentModeId,
            currentController,
            container: modeRoot,
            context: { pack: currentPack, voicePlayer },
          });
          if (res.switched) {
            currentModeId = res.modeId;
            currentController = res.controller;
            syncModeButtons();
            setGlobalStatus(
              `${res.target.label} · ${currentPack.manifest?.name || "默认角色"}`,
              false
            );
          }
        });
      } else {
        btn.disabled = true;
        btn.title = `${mode.label}（${mode.statusText || "规划中"}）`;
        const labelSpan = doc.createElement("span");
        labelSpan.textContent = mode.label;
        const badgeSpan = doc.createElement("span");
        badgeSpan.className = "mode-soon";
        badgeSpan.textContent = mode.statusText || "规划中";
        btn.appendChild(labelSpan);
        btn.appendChild(badgeSpan);
      }

      modeNav.appendChild(btn);
      modeButtons.set(mode.id, btn);
    }
  }

  // Wire character pack selector
  packSelect?.addEventListener("change", async () => {
    const targetUid = packSelect.value;
    if (!targetUid || targetUid === currentPackUid) return;

    const targetEntry = packEntries.find((item) => item.uid === targetUid);
    if (!targetEntry) return;

    setPackControlsBusy(true);
    setGlobalStatus(`正在切换角色包：${targetEntry.label}...`, false);

    try {
      const nextPack = targetEntry.localFiles
        ? await loadLocalCharacterPack(targetEntry.localFiles)
        : await loadCharacterPack(targetEntry.rawEntry);

      commitNewPack(nextPack, targetEntry.uid);
      setGlobalStatus(
        `已切换角色：${nextPack.manifest?.name || targetEntry.label}`,
        false
      );
    } catch (err) {
      renderPackOptions(currentPackUid);
      setGlobalStatus(
        `切换角色包失败（已保留原角色）：${err?.message || "未知错误"}`,
        true
      );
    } finally {
      setPackControlsBusy(false);
    }
  });

  // Wire local CharacterPack directory importer
  importPackBtn?.addEventListener("click", () => {
    localPackInput?.click();
  });

  localPackInput?.addEventListener("change", async () => {
    const files = Array.from(localPackInput.files || []);
    localPackInput.value = "";
    if (files.length === 0) return;

    setPackControlsBusy(true);
    setGlobalStatus("正在导入本地角色包...", false);

    try {
      const nextPack = await loadLocalCharacterPack(files);
      const nextUid = `local-${++localImportSeq}`;
      const displayName = nextPack.manifest?.name || `本地角色 #${localImportSeq}`;
      const newEntry = {
        uid: nextUid,
        label: `[本地] ${displayName}`,
        localFiles: files,
      };
      packEntries.push(newEntry);
      renderPackOptions(nextUid);
      commitNewPack(nextPack, nextUid);
      setGlobalStatus(`已导入本地角色：${displayName}`, false);
    } catch (err) {
      renderPackOptions(currentPackUid);
      setGlobalStatus(
        `导入本地角色包失败（已保留原角色）：${err?.message || "请检查目录结构"}`,
        true
      );
    } finally {
      setPackControlsBusy(false);
    }
  });

  // Cleanup resources on page unload
  win?.addEventListener("beforeunload", () => {
    currentController?.unmount?.();
    currentController = null;
    voicePlayer.dispose?.();
    disposePackResources(currentPack);
    currentPack = null;
  });

  // Initial load of default pack registry & mount VTuber mode
  setGlobalStatus("正在加载角色包...", false);
  setPackControlsBusy(true);
  try {
    const registry = await loadPackRegistry();
    packEntries = (registry.packs || []).map((entry, idx) => ({
      uid: entry.id ? `builtin-${entry.id}` : `builtin-${idx}`,
      label: entry.name || entry.id || `角色 #${idx + 1}`,
      rawEntry: entry,
    }));

    const defaultEntry =
      packEntries.find((item) => item.rawEntry?.id === registry.defaultPackId) ||
      packEntries[0];

    if (!defaultEntry) {
      throw new Error("角色包列表为空。");
    }

    renderPackOptions(defaultEntry.uid);
    const initialPack = await loadCharacterPack(defaultEntry.rawEntry);
    currentPack = initialPack;
    currentPackUid = defaultEntry.uid;
    applyPackTheme(currentPack, doc.documentElement);

    const initRes = switchMode({
      modeId: DEFAULT_MODE_ID,
      currentModeId: null,
      currentController: null,
      container: modeRoot,
      context: { pack: currentPack, voicePlayer },
    });

    if (initRes.switched) {
      currentModeId = initRes.modeId;
      currentController = initRes.controller;
      syncModeButtons();
    }

    setGlobalStatus(
      `已就绪 · 当前角色：${currentPack.manifest?.name || defaultEntry.label}`,
      false
    );
  } catch (err) {
    setGlobalStatus(
      `初始化角色包失败：${err?.message || "请通过本地服务器访问或导入本地角色包"}`,
      true
    );
  } finally {
    setPackControlsBusy(false);
  }

  return {
    getCurrentModeId: () => currentModeId,
    getCurrentPack: () => currentPack,
  };
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        bootstrapApp().catch((err) => {
          console.error("Failed to bootstrap Live2D Mode Studio:", err);
        });
      },
      { once: true }
    );
  } else {
    bootstrapApp().catch((err) => {
      console.error("Failed to bootstrap Live2D Mode Studio:", err);
    });
  }
}
