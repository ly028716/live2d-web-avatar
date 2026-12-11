# Phase 1：核心架构重构与高频玩法（VTuber 舞台 / 表情包 / 配音工坊）实现计划

> **面向 AI 代理的工作者：** 必需子技能：使用 `subagent-driven-development`（推荐）或 `executing-plans` 逐任务实现此计划。步骤使用复选框（`- [ ]`）语法来跟踪进度。

**目标：** 将当前单页女仆舞台重构为支持 `CharacterPack` 资产契约与本地包导入的纯静态多玩法工作台，并交付 **Phase 1 三大玩法**（1/ 增强版 Live2D VTuber 舞台、7/ 表情包与透明贴纸生成器、8/ 角色配音工坊）以及兼容角色包输出的离线脚本升级。

**架构：** 在 `src/core/` 下抽离角色包加载器（兼容旧 `rig.json` 与本地 `FileList` 导入）、可复用 2.5D Canvas 渲染器（支持省略双马尾/前发等可选图层与 Canvas 矢量表情特效）、统一音频口型播放器与导出器；`src/main.js` 负责顶栏模式路由与角色包生命周期管理，`src/modes/` 承载各独立可挂载/卸载的玩法模块。

**技术栈：** 原生 HTML5 / CSS3 / ES Modules、Canvas 2D、Web Audio API（`AnalyserNode`）、`MediaRecorder`、`node:test`（Node.js 18+）、Python 3（`Pillow`、`numpy`、`scipy`、`edge-tts`）。

**规格：** [2026-12-10-nine-modes-architecture-design.md](../specs/2026-12-10-nine-modes-architecture-design.md)

---

## 全局约束

- **纯静态零构建运行**：前端代码禁止引入任何需要 Webpack/Vite/Rollup 编译的语法或第三方 npm 运行时依赖，必须可直接通过 `python -m http.server` 或 GitHub Pages 静态打开。
- **不留冗余二进制媒体**：现有 `assets/` 根目录下的 PNG、MP3 与 `rig.json` 必须彻底迁移至 `assets/packs/maid-gothic/` 并删除旧文件，禁止在仓库内保存双份二进制资源。
- **独立可测纯逻辑**：物理、几何回退、命中测试、包清单规范化、表情包文字排版等纯函数不得依赖浏览器 DOM/Canvas 全局对象，必须使用 `node --test` 验证。
- **可选部件容错**：允许 `rig.json` 省略 `twintail_left`、`twintail_right`、`front_hair` 图层，也允许省略 `hitboxes`、`blush`、`shadow` 扩展字段。
- **向后兼容**：`pack-loader.js` 在代码层保留对旧版 `assets/rig.json` 格式的自动规范化兼容；所有现有 `tests/rig.test.mjs` 断言必须持续通过。

## 审查重点（Review Focus）

1. **旧版 `rig.json` 与缺省几何锚点**：传入不含 `hitboxes`、`blush`、`shadow` 的旧版 `rig.json` 时，`normalizeRigData` 必须填充默认值而不抛出 `TypeError`（覆盖于任务 2）。
2. **省略可选部件的短发角色**：当 `parts` 中缺少 `twintail_left`、`twintail_right` 或 `front_hair` 时，渲染器与物理状态不得因读取 `null.width` 或 `undefined.x0` 崩溃（覆盖于任务 2、任务 4）。
3. **本地文件夹导入（`FileList`）前缀与残缺包校验**：不同浏览器 `webkitRelativePath` 可能带或不带顶层文件夹名，且用户可能漏选 `body_base.png` 或上传损坏 JSON；`parseLocalPackFiles` 必须正确归一化路径并对缺失必需资产返回明确错误（覆盖于任务 3）。
4. **表情包长文案折行与透明底导出**：超长上下配文在 `512x512` 画幅下必须自动换行且不被裁切；选择透明底模式时导出 PNG 必须保留 Alpha 透明通道（覆盖于任务 6）。
5. **模式切换生命周期清理**：在 VTuber / 表情包 / 配音工坊间反复切换时，前一个模式的 `requestAnimationFrame` 与音频播放必须被 `unmount()` 中止，不得残留后台循环或重音（覆盖于任务 7）。

---

## 文件结构规划

| 文件 | 职责 |
| :--- | :--- |
| `assets/packs/index.json` | 已发布内置角色包索引清单 |
| `assets/packs/maid-gothic/pack.json` | 女仆角色包元数据（语音、闪卡、360°、漫画占位入口） |
| `assets/packs/maid-gothic/rig.json` | 女仆骨骼、可选 `hitboxes` / `blush` / `shadow` 锚点配置 |
| `assets/packs/maid-gothic/parts/*.png` | 从 `assets/*.png` 迁移过来的透明部件图层 |
| `assets/packs/maid-gothic/voices/*.mp3` | 从 `assets/voices/*.mp3` 迁移过来的少女配音 |
| `src/rig.js` | 扩展纯函数：扩展表情定义、`resolveRigGeometry`、`hitTestAvatar`、`computeMemeLayout` |
| `src/core/pack-loader.js` | 规范化并加载内置 `CharacterPack`、兼容旧 `rig.json`、支持本地文件夹导入与 ObjectURL 释放 |
| `src/core/avatar-renderer.js` | 可复用的 2.5D Live2D 帧渲染器（支持跳过可选部件、绘制矢量贴纸特效、绘制骨骼叠加层） |
| `src/core/voice-player.js` | 统一 MP3 + `AnalyserNode` 频谱口型驱动 + `speechSynthesis` 优选女声回退与语速调节 |
| `src/core/exporter.js` | Canvas 导出透明 PNG 与 `MediaRecorder` WebM 录制工具 |
| `src/modes/vtuber.js` | 玩法 1：增强版 Live2D 交互舞台（扩展表情特效、连击摸头、快捷键 `1~8`） |
| `src/modes/meme.js` | 玩法 7：512×512 表情包与透明贴纸生成器（含 PNG 与 2 秒 WebM 导出） |
| `src/modes/voice-studio.js` | 玩法 8：角色配音试听、语速调节、自定义文本试听与麦克风测试台 |
| `src/main.js` | Mode Shell 顶栏导航、角色包切换与本地导入、模式挂载/卸载生命周期调度 |
| `index.html` & `styles.css` | 升级为多模式 Shell 布局，适配三大玩法面板与响应式显示 |
| `scripts/extract_parts.py` & `scripts/generate_voices.py` | 支持 `--pack-dir` 与可配置 `layout.json` / `pack.json` 输出到标准角色包结构 |
| `tests/rig.test.mjs`, `tests/pack-loader.test.mjs`, `tests/modes-phase1.test.mjs` | 覆盖全部纯逻辑与回归测试 |

---

### 任务 1：迁移内置资产至 `assets/packs/maid-gothic/` 并建立 `pack.json` 清单

**文件：**
- 创建：`assets/packs/index.json`
- 创建：`assets/packs/maid-gothic/pack.json`
- 移动：`assets/*.png` -> `assets/packs/maid-gothic/parts/*.png`
- 移动：`assets/rig.json` -> `assets/packs/maid-gothic/rig.json`
- 移动：`assets/voices/*.mp3` -> `assets/packs/maid-gothic/voices/*.mp3`

- [ ] **步骤 1：创建目录并迁移现有二进制资产与 `rig.json`**

将现有 `assets/` 根目录的 12 张部件 PNG、3 个 MP3 与 `rig.json` 移动到 `assets/packs/maid-gothic/` 对应子目录（`parts/`、`voices/`、`rig.json`），确保原 `assets/*.png`、`assets/rig.json`、`assets/voices/` 已删除，不留双份二进制。

- [ ] **步骤 2：在 `assets/packs/maid-gothic/rig.json` 中补充可选几何扩展字段**

在原有 `canvas`、`pivots`、`eyes`、`mouths` 基础上补充：
```json
  "hitboxes": {
    "head": { "x0": 155, "y0": 20, "x1": 330, "y1": 215 }
  },
  "blush": { "offsetY": 20, "spreadX": 37 },
  "shadow": { "cx": 243, "cy": 725, "rx": 115, "ry": 14 }
```

- [ ] **步骤 3：创建 `assets/packs/maid-gothic/pack.json` 与 `assets/packs/index.json`**

`assets/packs/index.json` 包含：
```json
{
  "defaultPackId": "maid-gothic",
  "packs": [
    { "id": "maid-gothic", "name": "哥特双马尾女仆", "path": "./assets/packs/maid-gothic/pack.json" }
  ]
}
```
`assets/packs/maid-gothic/pack.json` 按规格第 6 节定义 `id`、`name`、`version`、`theme`、`rig`、`partsBasePath`、`voices`（映射 `welcome`、`shy`、`tea` 三句台词及对应文件与表情）。

- [ ] **步骤 4：验证目录干净无冗余二进制**

运行：`node -e "const fs=require('fs'); console.log('root png:', fs.readdirSync('assets').filter(f=>f.endsWith('.png')).length, 'pack parts:', fs.readdirSync('assets/packs/maid-gothic/parts').length, 'voices:', fs.readdirSync('assets/packs/maid-gothic/voices').length);"`
预期：输出 `root png: 0 pack parts: 12 voices: 3`。

- [ ] **步骤 5：Commit**

```bash
git add assets
git commit -m "chore: migrate default character assets into CharacterPack layout"
```

---

### 任务 2：扩展 `src/rig.js` 几何解析、交互命中、扩展表情与表情包排版纯函数

**文件：**
- 修改：`src/rig.js`
- 测试：`tests/rig.test.mjs`

- [ ] **步骤 1：在 `tests/rig.test.mjs` 编写失败测试**

添加以下测试用例（覆盖审查重点 1、2、4）：
- `EXPRESSIONS` 包含新增扩展表情 `sparkle`、`annoyed`、`sweat`，且各自携带 `overlayEffect` 字段（`"sparkle"`、`"anger"`、`"sweat"`），`resolveExpressionState` 透传 `overlayEffect`。
- `resolveRigGeometry(rig)`：传入缺少 `hitboxes`/`blush`/`shadow` 的旧版 `rig` 时，返回完整默认坐标 `{ headHitbox: { x0: 155, y0: 20, x1: 330, y1: 215 }, blush: { offsetY: 20, spreadX: 37 }, shadow: { cx: 243, cy: 725, rx: 115, ry: 14 } }`；传入自定义值时覆盖对应字段。
- `hitTestAvatar(rig, rx, ry)`：画布外返回 `"none"`；头部命中盒内返回 `"head"`；其余画布内区域返回 `"body"`。
- `computeMemeLayout({ topText, bottomText, size })`：将超长文本按行拆分为不超过 `maxLines = 2` 的行数组，并将字号随文本长度在 `[22, 42]` 区间自动缩放，保证不溢出 `512` 画幅。

- [ ] **步骤 2：运行测试确认失败**

运行：`node --test tests/rig.test.mjs`
预期：FAIL，报错 `resolveRigGeometry` / `hitTestAvatar` / `computeMemeLayout` 未导出。

- [ ] **步骤 3：在 `src/rig.js` 实现扩展表情与上述纯函数**

- 在 `EXPRESSIONS` 增加：
  - `sparkle`: `{ label: "星星眼", eyeKey: "eye_open", mouthKey: "mouth_happy", blushAlpha: 0.4, browOffsetY: -2.5, overlayEffect: "sparkle" }`
  - `annoyed`: `{ label: "鼓腮生气", eyeKey: "eye_half", mouthKey: "mouth_neutral", blushAlpha: 0.25, browOffsetY: 2.2, overlayEffect: "anger" }`
  - `sweat`: `{ label: "慌张流汗", eyeKey: "eye_open", mouthKey: "mouth_surprised", blushAlpha: 0.2, browOffsetY: -2.0, overlayEffect: "sweat" }`
- 在 `resolveExpressionState` 返回对象中加入 `overlayEffect: preset.overlayEffect || null`。
- 实现 `resolveRigGeometry(rig)`、`hitTestAvatar(rig, rx, ry)` 与 `computeMemeLayout({ topText = "", bottomText = "", size = 512 })`。

- [ ] **步骤 4：运行测试确认通过**

运行：`node --test tests/rig.test.mjs`
预期：全部用例 PASS。

- [ ] **步骤 5：Commit**

```bash
git add src/rig.js tests/rig.test.mjs
git commit -m "feat: add geometry fallback, hit testing, extended expressions, and meme layout helpers"
```

---

### 任务 3：实现 `src/core/pack-loader.js`（标准包解析、旧版兼容与本地文件夹导入）

**文件：**
- 创建：`src/core/pack-loader.js`
- 测试：`tests/pack-loader.test.mjs`

- [ ] **步骤 1：编写失败测试 `tests/pack-loader.test.mjs`**

编写以下纯函数测试（不依赖网络或 DOM）：
- `normalizePackManifest(manifest, baseUrl)`：补全缺失的可选字段（`theme`、`voices`、`card`、`world360`），解析相对资源路径。
- `buildLegacyPack(rigData, assetsBaseUrl)`：仅提供旧版 `rig.json` 数据时构造标准内存级 `CharacterPack`，默认包含 `maid-gothic` 的 12 个部件路径映射且 `id === "legacy-default"`。
- `resolveOptionalParts(rig, loadedImages)`：当省略 `twintail_left`、`twintail_right`、`front_hair` 时仅标记 `body_base`、`eye_open`、`mouth_smile` 为核心必需部件，缺失可选部件不报错。
- `indexLocalPackFiles(fileList)`（覆盖审查重点 3）：
  - 接收模拟 `{ webkitRelativePath, name }` 数组，无论路径是 `"my-char/pack.json"` 还是 `"pack.json"`，都能剥离顶层目录前缀并构建 `{ relativePath -> file }` 索引；
  - 当缺少 `pack.json` 与 `rig.json`，或缺失 `body_base.png` 时抛出包含明确中文原因的 `Error`。

- [ ] **步骤 2：运行测试确认失败**

运行：`node --test tests/pack-loader.test.mjs`
预期：FAIL，模块 `../src/core/pack-loader.js` 不存在。

- [ ] **步骤 3：实现 `src/core/pack-loader.js`**

导出：
- 纯解析函数：`normalizePackManifest`、`buildLegacyPack`、`resolveOptionalParts`、`indexLocalPackFiles`
- 浏览器异步加载器：`loadPackRegistry()`、`loadCharacterPack(packPathOrEntry)`、`loadLocalCharacterPack(fileList)`、`disposePackResources(loadedPack)`（负责对本地导入产生的 `blob:` Object URL 统一调用 `URL.revokeObjectURL`）。

- [ ] **步骤 4：运行测试确认通过**

运行：`node --test tests/pack-loader.test.mjs`
预期：全部用例 PASS。

- [ ] **步骤 5：Commit**

```bash
git add src/core/pack-loader.js tests/pack-loader.test.mjs
git commit -m "feat: implement CharacterPack loader with legacy fallback and local folder import"
```

---

### 任务 4：抽离 `src/core/avatar-renderer.js`、 `src/core/voice-player.js` 与 `src/core/exporter.js`

**文件：**
- 创建：`src/core/avatar-renderer.js`
- 创建：`src/core/voice-player.js`
- 创建：`src/core/exporter.js`
- 测试：`tests/modes-phase1.test.mjs`

- [ ] **步骤 1：在 `tests/modes-phase1.test.mjs` 编写纯辅助函数测试**

测试以下可脱离浏览器 DOM 运行的逻辑：
- `computeCanvasFitTransform(canvasWidth, canvasHeight, rigWidth, rigHeight, paddingRatio = 0.92)`：返回 `{ scale, originX, originY }` 与 `clientToRigCoords(clientX, clientY, rect, rigSize, paddingRatio)` 的双向一致映射。
- `resolveOverlayStickerSpec(effectName, rig)`：为 `"sparkle"`、`"anger"`、`"sweat"` 返回相对眼部/头部锚点的位置与绘图参数；未知特效返回 `null`。
- `computeAudioPlayConfig(speedRate = 1.0)`：将语速钳位在 `[0.75, 1.35]` 并返回一致的 `playbackRate` 与 fallback TTS 参数。

- [ ] **步骤 2：运行测试确认失败**

运行：`node --test tests/modes-phase1.test.mjs`
预期：FAIL，找不到 `avatar-renderer.js` / `voice-player.js`。

- [ ] **步骤 3：实现三个核心模块**

- `src/core/avatar-renderer.js`：
  - 导出纯函数 `computeCanvasFitTransform`、`clientToRigCoords`、`resolveOverlayStickerSpec`。
  - 导出 `renderAvatarFrame(ctx, { images, rig, state, xform, expr, dt })`：依次绘制地面阴影（使用 `resolveRigGeometry`）、可选左右双马尾（仅当 `images.twintail_left && rig.pivots.twintail_left` 存在时绘制）、`body_base`、腮红、眼、口、可选 `front_hair`（存在时绘制）、矢量表情贴纸特效（星星高光/怒气符号/汗滴）、摸头粒子、可选骨骼调试点。
- `src/core/voice-player.js`：
  - 导出纯函数 `computeAudioPlayConfig` 和工厂函数 `createVoicePlayer()`，内部管理单个 `Audio` + `AudioContext` + `AnalyserNode`，支持 `playLine({ text, audioSrc, speedRate })`、`startMic()`、`stopMic()`、`stopAll()`、`sampleLipLevel(now)` 与 `dispose()`。
- `src/core/exporter.js`：
  - 导出 `exportCanvasPng(canvas, filename)`（`canvas.toBlob` 触发下载）与 `recordCanvasLoop({ canvas, durationMs, fps = 30, filename })`（基于 `canvas.captureStream` + `MediaRecorder` 录制 `.webm` 并检测浏览器兼容性）。

- [ ] **步骤 4：运行测试与语法检查确认通过**

运行：`node --test tests/modes-phase1.test.mjs; node --check src/core/avatar-renderer.js; node --check src/core/voice-player.js; node --check src/core/exporter.js`
预期：全部 PASS 且无语法错误。

- [ ] **步骤 5：Commit**

```bash
git add src/core/avatar-renderer.js src/core/voice-player.js src/core/exporter.js tests/modes-phase1.test.mjs
git commit -m "feat: extract reusable avatar renderer, voice player, and media exporter"
```

---

### 任务 5：实现玩法 1（增强版 VTuber 舞台 `src/modes/vtuber.js`）

**文件：**
- 创建：`src/modes/vtuber.js`

- [ ] **步骤 1：实现 `createVtuberMode()` 工厂函数**

导出标准模式接口 `{ mount(container, context), unmount() }`：
- 渲染左侧舞台画布 + 对话气泡 + 底部提示，右侧控制面板（8 种表情按钮含 `1~8` 键盘快捷键提示、角色台词列表、麦克风实时口型开关、追踪/眨眼/物理/骨骼调试开关、背景切换、部件缩略图条）。
- 交互行为：
  - 使用 `hitTestAvatar` 区分头部摸头与身体/双马尾点击；连续摸头在 1.8 秒内累计 `patCombo >= 3` 时触发额外粒子爆发并切到 `sparkle` 表情。
  - 鼠标/指针移动驱动视线与双马尾弹簧物理；键盘 `1~8` 切换对应表情（输入框聚焦时不触发）。
- `unmount()` 中移除 `window` resize/keydown 监听、取消 `requestAnimationFrame` 并调用 `voicePlayer.stopAll()`。

- [ ] **步骤 2：语法检查与回归测试**

运行：`node --check src/modes/vtuber.js; node --test tests/*.test.mjs`
预期：退出码 0，现有所有测试 PASS。

- [ ] **步骤 3：Commit**

```bash
git add src/modes/vtuber.js
git commit -m "feat(mode): implement enhanced Live2D VTuber stage mode"
```

---

### 任务 6：实现玩法 7（表情包生成器）与玩法 8（角色配音工坊）

**文件：**
- 创建：`src/modes/meme.js`
- 创建：`src/modes/voice-studio.js`
- 测试：`tests/modes-phase1.test.mjs`

- [ ] **步骤 1：在 `tests/modes-phase1.test.mjs` 补充表情包背景与配音文本队列测试**

- `resolveMemeBackgroundSpec(bgType, customColor)`：对 `"transparent"` 返回 `{ clearOnly: true }`，对 `"radial"` 返回漫画放射线配置，对 `"solid"` 返回指定颜色。
- `sanitizeCustomSpeechText(text, maxLength = 120)`：去首尾空白并截断过长文本，空字符串返回 `""`。

- [ ] **步骤 2：运行测试确认失败**

运行：`node --test tests/modes-phase1.test.mjs`
预期：FAIL，缺少 `resolveMemeBackgroundSpec` 与 `sanitizeCustomSpeechText`。

- [ ] **步骤 3：实现 `src/modes/meme.js` 与 `src/modes/voice-studio.js`**

- `src/modes/meme.js`：
  - 导出 `resolveMemeBackgroundSpec` 与 `createMemeMode()`（实现 `{ mount, unmount }`）。
  - 固定 `512x512` 预览画布：支持选择任意表情 + 朝向滑块（`lookX` / `lookY`）+ 张嘴幅度滑块（`lipLevel`）+ 脸红强度滑块（`patBoost`）+ 贴纸特效覆盖 + 上/下双行配文输入框（使用 `computeMemeLayout` 绘制白底黑描边粗体字）+ 背景切换（透明棋盘预览/纯色/放射线）。
  - 支持“导出透明 PNG 贴纸”与“录制 2 秒动态表情 WebM”。
- `src/modes/voice-studio.js`：
  - 导出 `sanitizeCustomSpeechText` 与 `createVoiceStudioMode()`（实现 `{ mount, unmount }`）。
  - 左侧保留 Live2D 角色实时口型与波形显示区；右侧提供：角色包预设台词卡片试听、语速调节滑块（`0.75x ~ 1.35x`）、自定义文本输入框（使用优选女声 `speechSynthesis` 试听并驱动模拟口型）、麦克风实时口型联动与 `scripts/generate_voices.py` 二创命令行提示卡片。

- [ ] **步骤 4：运行测试与语法检查确认通过**

运行：`node --test tests/*.test.mjs; node --check src/modes/meme.js; node --check src/modes/voice-studio.js`
预期：全部 PASS 且无语法错误。

- [ ] **步骤 5：Commit**

```bash
git add src/modes/meme.js src/modes/voice-studio.js tests/modes-phase1.test.mjs
git commit -m "feat(modes): add meme sticker generator and voice studio modes"
```

---

### 任务 7：接入 `src/main.js` Mode Shell、升级 `index.html` 与 `styles.css` 并清理旧 `src/app.js`

**文件：**
- 创建：`src/main.js`
- 修改：`index.html`
- 修改：`styles.css`
- 删除：`src/app.js`

- [ ] **步骤 1：实现 `src/main.js`（Mode Shell 与角色包调度）**

- 初始化时通过 `loadPackRegistry()` 加载默认角色包；监听顶栏模式切换按钮（`1/ Live2D 舞台`、`7/ 表情包生成`、`8/ 角色配音`，并为后续 Phase 2~4 的其余 6 个模式预留灰色“敬请期待 / 规划中”标识或后续接入位）。
- 切换模式时严格调用当前模式的 `unmount()` 后再挂载目标模式（覆盖审查重点 5）。
- 提供顶栏角色包下拉选择器与“导入本地角色包”隐藏 `<input type="file" webkitdirectory>` 触发按钮；导入失败时在状态栏给出明确中文提示并保持原角色包正常运行；切换成功时释放上一个本地包的 Object URL。

- [ ] **步骤 2：更新 `index.html` 与 `styles.css`**

- 更新 `index.html` 引入 `./src/main.js`，建立简洁顶栏导航（Mode Tabs + 角色包选择/导入控件）与 `<div id="modeRoot" class="mode-root"></div>` 主容器。
- 更新 `styles.css` 添加顶栏、模式标签激活态、512×512 表情包工作台及配音工坊样式，保持暗夜工作室质感与小屏响应式折叠。
- 删除已由 `src/modes/vtuber.js` 与 `src/main.js` 完全替代的 `src/app.js`。

- [ ] **步骤 3：运行全量语法检查与单元测试**

运行：`node --check src/main.js; node --test tests/*.test.mjs`
预期：全部 PASS 且退出码 0。

- [ ] **步骤 4：Commit**

```bash
git add index.html styles.css src/main.js
git rm src/app.js
git commit -m "feat: wire Mode Shell router and character pack switcher"
```

---

### 任务 8：升级离线脚本 `scripts/extract_parts.py` 与 `scripts/generate_voices.py` 支持角色包路径

**文件：**
- 修改：`scripts/extract_parts.py`
- 修改：`scripts/generate_voices.py`
- 测试：Python CLI 参数与脚本逻辑验证

- [ ] **步骤 1：扩展 `scripts/extract_parts.py` 支持 `--pack-dir` 与 `--layout`**

- 新增可选 CLI 参数 `--pack-dir`（自动写入 `<pack-dir>/parts/*.png` 与 `<pack-dir>/rig.json`）和 `--layout`（可选 JSON 文件覆盖 `CHAR_BOX`、`expr_scale`、`eye_boxes`、`mouth_boxes`、`front_hair_box`、`seams`、`pivots`），缺省时保持当前女仆模板默认值向后兼容。

- [ ] **步骤 2：扩展 `scripts/generate_voices.py` 支持 `--pack-dir`**

- 新增可选 CLI 参数 `--pack-dir`（默认指向 `assets/packs/maid-gothic`）与 `--voice`、`--pitch`、`--rate`；当 `<pack-dir>/pack.json` 存在时直接读取其 `voices` 数组并生成对应 `.mp3` 文件。

- [ ] **步骤 3：验证脚本帮助输出与端到端检查**

运行：`python scripts/extract_parts.py --help; python scripts/generate_voices.py --help; node --test tests/*.test.mjs`
预期：两条 Python `--help` 均正常输出新参数且退出码为 0；Node 单元测试全部 PASS。

- [ ] **步骤 4：端到端浏览器实测（本地静态服务器）**

启动 `python -m http.server 4173`（或重启当前服务），访问 `http://localhost:4173` 验证：
1. Live2D 舞台正常加载 `maid-gothic` 包、支持 `1~8` 表情特效与摸头连击；
2. 切换至“表情包生成”可调整表情/文案并成功下载透明 PNG 与录制 WebM；
3. 切换至“角色配音”可试听 MP3、调节语速、输入文本试听并无控制台报错或动画循环泄漏。

- [ ] **步骤 5：Commit**

```bash
git add scripts/extract_parts.py scripts/generate_voices.py
git commit -m "feat(scripts): support CharacterPack directories and configurable layout templates"
```

---

## 后续阶段预告

Phase 1 验收通过后，将按相同方式依次拆分为独立子计划执行：
- **Phase 2 计划**：`2/ 收藏闪卡`（3D 倾斜 + 镭射 + PNG 导出）与 `6/ 2.5D 视差网页`
- **Phase 3 计划**：`5/ 2D 茶会小游戏` 与 `4/ 动态漫画分镜播放器`
- **Phase 4 计划**：`3/ 360° 世界`、`9/ 浏览器端影片生成（.webm）`、`scripts/build_pack.py` 与开源指南
