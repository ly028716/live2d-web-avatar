export const CORE_REQUIRED_PARTS = Object.freeze([
  "body_base",
  "eye_open",
  "mouth_smile",
]);

export const OPTIONAL_PARTS = Object.freeze([
  "twintail_left",
  "twintail_right",
  "front_hair",
  "eye_half",
  "eye_wink",
  "eye_closed",
  "mouth_neutral",
  "mouth_happy",
  "mouth_surprised",
  // Fine-grained face parts (optional): pupils track the look-at direction,
  // brows follow the expression's browOffsetY.
  "pupil_left",
  "pupil_right",
  "brow_left",
  "brow_right",
]);

const ALL_KNOWN_PARTS = [...CORE_REQUIRED_PARTS, ...OPTIONAL_PARTS];

const DEFAULT_THEME = {
  accent: "#ff6b8b",
  bgGradient: ["#131622", "#1e1b2e"],
};

const DEFAULT_WORLD360 = {
  panorama: null,
  fallbackPreset: "crimson-parlor",
  hotspots: [],
};

function normalizeBaseUrl(baseUrl) {
  if (!baseUrl) return "";
  return baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
}

function isExternalOrRootUrl(path) {
  return /^(https?:|blob:|data:|\/)/i.test(path);
}

function cleanRelativePath(relPath) {
  return String(relPath || "")
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+|\/+$/g, "");
}

function joinBasePath(baseUrl, relPath) {
  if (!relPath) return normalizeBaseUrl(baseUrl);
  const raw = String(relPath);
  if (isExternalOrRootUrl(raw)) return raw;
  const base = normalizeBaseUrl(baseUrl);
  const cleaned = raw.replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/^\/+/, "");
  return `${base}${cleaned}`;
}

function dirOfUrl(fileUrl) {
  const normalized = String(fileUrl || "").replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(0, idx + 1) : "";
}

/**
 * 规范化角色包清单并解析相对资源路径（不依赖 DOM / fetch / URL）。
 * @param {object} manifest
 * @param {string} [baseUrl="./assets/packs/maid-gothic/"]
 */
export function normalizePackManifest(manifest, baseUrl = "./assets/packs/maid-gothic/") {
  const raw = manifest && typeof manifest === "object" ? manifest : {};
  const normalizedBase = normalizeBaseUrl(baseUrl);

  const rawTheme = raw.theme && typeof raw.theme === "object" ? raw.theme : {};
  const theme = {
    accent: rawTheme.accent || DEFAULT_THEME.accent,
    bgGradient:
      Array.isArray(rawTheme.bgGradient) && rawTheme.bgGradient.length >= 2
        ? [...rawTheme.bgGradient]
        : [...DEFAULT_THEME.bgGradient],
  };

  const card = raw.card && typeof raw.card === "object" ? { ...raw.card } : {};

  const rawWorld = raw.world360 && typeof raw.world360 === "object" ? raw.world360 : {};
  const world360 = {
    panorama: rawWorld.panorama ?? DEFAULT_WORLD360.panorama,
    fallbackPreset: rawWorld.fallbackPreset || DEFAULT_WORLD360.fallbackPreset,
    hotspots: Array.isArray(rawWorld.hotspots)
      ? rawWorld.hotspots.map((spot) => ({ ...spot }))
      : [],
  };

  const partsBasePath =
    raw.partsBasePath !== undefined && raw.partsBasePath !== null
      ? String(raw.partsBasePath)
      : "parts";
  const rig = raw.rig || "rig.json";

  const rigUrl = joinBasePath(normalizedBase, rig);
  const partsBaseJoined =
    partsBasePath === ""
      ? normalizedBase
      : joinBasePath(normalizedBase, partsBasePath);
  const partsBaseUrl = partsBaseJoined ? normalizeBaseUrl(partsBaseJoined) : "";

  const voices = (Array.isArray(raw.voices) ? raw.voices : []).map((voice) => {
    const item = voice && typeof voice === "object" ? { ...voice } : {};
    item.audioUrl = item.file
      ? joinBasePath(normalizedBase, item.file)
      : item.audioUrl ?? null;
    return item;
  });

  // 仅保留 comic 可选路径字符串，不在加载角色包时强制读取 comic.json
  const comic = typeof raw.comic === "string" && raw.comic.length > 0 ? raw.comic : null;

  const normalized = {
    id: raw.id || "custom-pack",
    name: raw.name || raw.id || "未命名角色",
    version: raw.version || "1.0.0",
    baseUrl: normalizedBase,
    theme,
    voices,
    card,
    world360,
    partsBasePath,
    partsBaseUrl,
    rig,
    rigUrl,
    comic,
  };

  if (raw.parts && typeof raw.parts === "object") {
    normalized.parts = { ...raw.parts };
  }

  return normalized;
}

/**
 * 仅提供旧版 rig.json 时构造标准内存级 CharacterPack。
 * @param {object} rigData
 * @param {string} [assetsBaseUrl="./assets/"]
 */
export function buildLegacyPack(rigData, assetsBaseUrl = "./assets/") {
  const base = normalizeBaseUrl(assetsBaseUrl);
  const parts = {};
  for (const part of ALL_KNOWN_PARTS) {
    parts[part] = joinBasePath(base, `${part}.png`);
  }

  const manifest = normalizePackManifest(
    {
      id: "legacy-default",
      name: "默认角色",
      version: "1.0.0",
      rig: "rig.json",
      partsBasePath: "",
      parts,
    },
    base
  );

  return {
    ...manifest,
    rigData: rigData ?? null,
    isLegacy: true,
  };
}

/**
 * 校验核心必需部件是否存在，并统计可用部件与跳过的可选部件。
 * @param {object} rig
 * @param {Record<string, unknown>} loadedImages
 */
export function resolveOptionalParts(rig, loadedImages) {
  const images = loadedImages && typeof loadedImages === "object" ? loadedImages : {};
  const hasPart = (part) => Boolean(images[part]);

  const missingRequired = CORE_REQUIRED_PARTS.filter((part) => !hasPart(part));
  const skippedOptional = OPTIONAL_PARTS.filter((part) => !hasPart(part));
  const availableParts = ALL_KNOWN_PARTS.filter((part) => hasPart(part));

  return {
    ok: missingRequired.length === 0,
    missingRequired,
    availableParts,
    skippedOptional,
  };
}

/**
 * 索引本地文件夹导入的 FileList 或类文件数组，剥离共同顶层目录前缀并校验基础文件。
 * @param {FileList | Array<{ webkitRelativePath?: string, name?: string }>} fileList
 */
export function indexLocalPackFiles(fileList) {
  const entries = [];
  for (const file of Array.from(fileList || [])) {
    if (!file) continue;
    const rawPath = file.webkitRelativePath || file.name || "";
    const cleaned = cleanRelativePath(rawPath);
    if (cleaned) {
      entries.push({ path: cleaned, file });
    }
  }

  let rootName = "";
  if (entries.length > 0 && entries.every((entry) => entry.path.includes("/"))) {
    const firstPrefix = entries[0].path.slice(0, entries[0].path.indexOf("/"));
    if (
      firstPrefix &&
      entries.every((entry) => entry.path.startsWith(`${firstPrefix}/`))
    ) {
      rootName = firstPrefix;
    }
  }

  const filesByPath = {};
  for (const entry of entries) {
    const relPath = rootName ? entry.path.slice(rootName.length + 1) : entry.path;
    if (relPath) {
      filesByPath[relPath] = entry.file;
    }
  }

  const hasPackJson = Boolean(filesByPath["pack.json"]);
  const hasRigJson = Boolean(filesByPath["rig.json"]);

  if (!hasPackJson && !hasRigJson) {
    throw new Error("本地角色包无效：缺少 pack.json 和 rig.json（至少需要其中之一）。");
  }

  const hasBodyBase = Boolean(
    filesByPath["parts/body_base.png"] || filesByPath["body_base.png"]
  );
  if (!hasBodyBase) {
    throw new Error(
      "本地角色包无效：缺少核心部件 body_base.png（需位于 parts/body_base.png 或根目录 body_base.png）。"
    );
  }

  return {
    rootName,
    filesByPath,
    hasPackJson,
    hasRigJson,
  };
}

async function fetchJson(url, label) {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`加载 ${label} 失败（HTTP ${res.status}）：${url}`);
  }
  try {
    return await res.json();
  } catch (err) {
    throw new Error(`${label} JSON 格式损坏：${err.message}`);
  }
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`图片加载失败：${src}`));
    img.src = src;
  });
}

async function readJsonFile(file, label) {
  const text = await file.text();
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${label} JSON 格式损坏，无法解析：${err.message}`);
  }
}

/**
 * 加载角色包索引；若 index.json 不可用则回退检测 ./assets/rig.json。
 * @param {string} [indexUrl="./assets/packs/index.json"]
 */
export async function loadPackRegistry(indexUrl = "./assets/packs/index.json") {
  try {
    const data = await fetchJson(indexUrl, "index.json");
    if (data && Array.isArray(data.packs) && data.packs.length > 0) {
      return {
        defaultPackId: data.defaultPackId || data.packs[0].id,
        packs: data.packs,
        isLegacyFallback: false,
      };
    }
  } catch {
    // 索引不可用时尝试旧版 rig.json 回退
  }

  try {
    const rigData = await fetchJson("./assets/rig.json", "rig.json");
    const legacyPack = buildLegacyPack(rigData, "./assets/");
    return {
      defaultPackId: legacyPack.id,
      packs: [
        {
          id: legacyPack.id,
          name: legacyPack.name,
          path: "./assets/rig.json",
          isLegacy: true,
          legacyPack,
        },
      ],
      isLegacyFallback: true,
    };
  } catch {
    throw new Error("无法加载角色包索引 index.json，且回退加载 ./assets/rig.json 失败。");
  }
}

async function loadPartImagesFromUrls(manifest, rig) {
  const images = {};
  const partUrl = (part) =>
    manifest.parts?.[part] || joinBasePath(manifest.partsBaseUrl, `${part}.png`);

  await Promise.all([
    ...CORE_REQUIRED_PARTS.map(async (part) => {
      try {
        images[part] = await loadImageElement(partUrl(part));
      } catch (err) {
        throw new Error(`角色包缺少核心部件图片 ${part}.png：${err.message}`);
      }
    }),
    ...OPTIONAL_PARTS.map(async (part) => {
      try {
        images[part] = await loadImageElement(partUrl(part));
      } catch {
        // 可选部件 404 或加载失败时跳过
      }
    }),
  ]);

  const check = resolveOptionalParts(rig, images);
  if (!check.ok) {
    throw new Error(`角色包缺少核心部件：${check.missingRequired.join("、")}`);
  }

  return images;
}

/**
 * 加载远程/静态目录角色包（或旧版配置），跳过缺失可选部件。
 * @param {string | object} packPathOrEntry
 */
export async function loadCharacterPack(packPathOrEntry) {
  if (!packPathOrEntry) {
    throw new Error("无效的角色包路径或配置对象。");
  }

  let manifest;
  if (typeof packPathOrEntry === "string") {
    if (/rig\.json$/i.test(packPathOrEntry)) {
      const rigData = await fetchJson(packPathOrEntry, "rig.json");
      manifest = buildLegacyPack(rigData, dirOfUrl(packPathOrEntry) || "./assets/");
    } else {
      const packUrl = /\.json$/i.test(packPathOrEntry)
        ? packPathOrEntry
        : joinBasePath(packPathOrEntry, "pack.json");
      const raw = await fetchJson(packUrl, "pack.json");
      manifest = normalizePackManifest(raw, dirOfUrl(packUrl));
    }
  } else if (typeof packPathOrEntry === "object") {
    if (packPathOrEntry.legacyPack) {
      manifest = packPathOrEntry.legacyPack;
    } else if (packPathOrEntry.rigData) {
      manifest = packPathOrEntry;
    } else if (packPathOrEntry.path) {
      const loaded = await loadCharacterPack(packPathOrEntry.path);
      if (packPathOrEntry.name && loaded.manifest.name === "未命名角色") {
        loaded.manifest.name = packPathOrEntry.name;
      }
      return loaded;
    } else {
      manifest = normalizePackManifest(
        packPathOrEntry,
        packPathOrEntry.baseUrl || "./assets/packs/maid-gothic/"
      );
    }
  } else {
    throw new Error("不支持的角色包参数类型。");
  }

  const rig = manifest.rigData || (await fetchJson(manifest.rigUrl, "rig.json"));
  const images = await loadPartImagesFromUrls(manifest, rig);

  return {
    manifest,
    rig,
    images,
    objectUrls: [],
  };
}

function findLocalPartFile(filesByPath, partsBasePath, partName) {
  const prefix = cleanRelativePath(partsBasePath);
  if (prefix) {
    const inSubdir = filesByPath[`${prefix}/${partName}.png`];
    if (inSubdir) return inSubdir;
  }
  return filesByPath[`${partName}.png`] || filesByPath[`parts/${partName}.png`] || null;
}

/**
 * 从本地文件夹 FileList 加载角色包，追踪 Object URL 并支持异常时自动回收。
 * @param {FileList | Array} fileList
 */
export async function loadLocalCharacterPack(fileList) {
  const indexed = indexLocalPackFiles(fileList);
  const objectUrls = [];

  try {
    let manifest;
    let rig;

    if (indexed.hasPackJson) {
      const rawManifest = await readJsonFile(indexed.filesByPath["pack.json"], "pack.json");
      manifest = normalizePackManifest(rawManifest, "");
      const rigPath = cleanRelativePath(manifest.rig) || "rig.json";
      const rigFile = indexed.filesByPath[rigPath] || indexed.filesByPath["rig.json"];
      if (!rigFile) {
        throw new Error(`本地角色包缺少配置文件：${rigPath}`);
      }
      rig = await readJsonFile(rigFile, rigPath);
    } else {
      rig = await readJsonFile(indexed.filesByPath["rig.json"], "rig.json");
      manifest = buildLegacyPack(rig, "");
      if (indexed.rootName) {
        manifest.name = indexed.rootName;
      }
    }

    for (const voice of manifest.voices) {
      if (!voice.file) continue;
      const audioFile = indexed.filesByPath[cleanRelativePath(voice.file)];
      if (audioFile) {
        const url = URL.createObjectURL(audioFile);
        objectUrls.push(url);
        voice.audioUrl = url;
      } else {
        voice.audioUrl = null;
      }
    }

    if (manifest.world360?.panorama) {
      const panoFile = indexed.filesByPath[cleanRelativePath(manifest.world360.panorama)];
      if (panoFile) {
        const panoUrl = URL.createObjectURL(panoFile);
        objectUrls.push(panoUrl);
        manifest.world360.panorama = panoUrl;
      }
    }

    const images = {};
    for (const part of CORE_REQUIRED_PARTS) {
      const file = findLocalPartFile(indexed.filesByPath, manifest.partsBasePath, part);
      if (!file) {
        throw new Error(`本地角色包缺少核心部件图片：${part}.png`);
      }
      const url = URL.createObjectURL(file);
      objectUrls.push(url);
      try {
        images[part] = await loadImageElement(url);
      } catch (err) {
        throw new Error(`本地角色包核心部件图片 ${part}.png 加载失败：${err.message}`);
      }
    }

    for (const part of OPTIONAL_PARTS) {
      const file = findLocalPartFile(indexed.filesByPath, manifest.partsBasePath, part);
      if (!file) continue;
      const url = URL.createObjectURL(file);
      objectUrls.push(url);
      try {
        images[part] = await loadImageElement(url);
      } catch {
        // 可选部件图片解码失败时跳过
      }
    }

    const check = resolveOptionalParts(rig, images);
    if (!check.ok) {
      throw new Error(`本地角色包缺少核心部件：${check.missingRequired.join("、")}`);
    }

    return {
      manifest,
      rig,
      images,
      objectUrls,
    };
  } catch (err) {
    disposePackResources({ objectUrls });
    throw err;
  }
}

/**
 * 释放角色包关联的所有 Object URL 资源。
 * @param {{ objectUrls?: string[] } | null | undefined} loadedPack
 */
export function disposePackResources(loadedPack) {
  if (!loadedPack || !Array.isArray(loadedPack.objectUrls)) return;
  for (const url of loadedPack.objectUrls) {
    if (
      typeof url === "string" &&
      url.length > 0 &&
      typeof URL !== "undefined" &&
      typeof URL.revokeObjectURL === "function"
    ) {
      URL.revokeObjectURL(url);
    }
  }
  loadedPack.objectUrls.length = 0;
}
