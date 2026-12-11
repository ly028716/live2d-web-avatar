# 2.5D Live2D Interactive Web Avatar

一个零前端构建依赖的 **2.5D / Live2D 网页交互角色工作台**。将角色拆件立绘（正面立绘 + 眼部状态 + 口型 + 头发部件）自动拆分为独立透明图层，并通过 HTML5 Canvas 实现 2.5D 视差追踪、弹簧阻尼物理、自动眨眼、语音口型同步与骨骼调试视图。

## ✨ 核心功能

- **2.5D 分层视差追踪**：鼠标/触控移动时，身体、头部、眼睛、腮红与口型按不同权重平滑跟随。
- **分段双马尾物理**：基于弹簧阻尼系统（Spring-Damper）与 10 段条带波形变形，实现自然的发丝滞后摆动与呼吸起伏。
- **自动眨眼 & 表情切换**：支持 `默认微笑`、`开心`、`眨眼`、`惊讶`、`害羞` 5 种表情，以及自动眨眼状态机。
- **点击交互**：
  - 点击头部：触发摸头互动（眨眼、脸红、回弹与粒子特效）；
  - 点击双马尾/裙摆：触发惊讶表情与物理晃动。
- **语音与实时口型（Lip-Sync）**：支持内置台词语音合成口型同步，以及浏览器麦克风实时音量驱动口型。
- **骨骼 / 部件调试层**：可一键开启 `BODY`、`HEAD`、`EYES`、`MOUTH`、`L_TAIL`、`R_TAIL` 锚点叠加显示，并预览所有拆解后的部件缩略图。

## 📁 项目结构

```text
live2d-web-avatar/
├── index.html               # 主页面与控制面板
├── styles.css               # 暗夜工作室/绯红茶会/透明棋盘格主题样式
├── package.json             # npm 脚本 (test / serve)
├── assets/
│   ├── rig.json             # 角色画布尺寸与各部件骨骼锚点配置
│   ├── body_base.png        # 人物主体（已做眼/口肤色修复）
│   ├── twintail_left.png    # 左双马尾独立图层
│   ├── twintail_right.png   # 右双马尾独立图层
│   ├── front_hair.png       # 前发部件
│   ├── eye_*.png            # 眼部状态 (open / half / wink / closed)
│   └── mouth_*.png          # 口型状态 (neutral / smile / happy / surprised)
├── src/
│   ├── rig.js               # 纯函数 2.5D 物理、眨眼状态机与表情/视差解算
│   └── app.js               # Canvas 2D 渲染循环、交互命中与麦克风 Lip-Sync
├── scripts/
│   └── extract_parts.py     # 立绘拆件、肤色修复与 rig.json 生成脚本
└── tests/
    └── rig.test.mjs         # Node 原生单元测试
```

## 🚀 本地运行

需要通过本地静态服务器打开（浏览器 ES Module 不支持直接 `file://` 加载）：

```bash
# 方式 1：使用 Python
python -m http.server 4173

# 方式 2：使用 Node
npx serve . -p 4173
```

然后在浏览器访问：`http://localhost:4173`

## 🧪 运行测试

需要 Node.js 18+（使用内置 `node:test`，无需安装第三方依赖）：

```bash
npm test
# 或
node --test tests/rig.test.mjs
```

## 🛠️ 重新拆件（可选）

如果需要从原始角色设定图重新提取部件与 `assets/rig.json`（需 Python 3 + `pillow`、`numpy`、`scipy`）：

```bash
python scripts/extract_parts.py --input path/to/character_sheet.png
```

## 🧩 导入已拆好的透明图层（如 Nano Banana 3 分层输出）

如果你已有一组**画布对齐**（尺寸一致、位置保持原位）的透明 PNG 图层，可直接生成角色包，无需手工配置裁切坐标：

```bash
python scripts/import_layers.py --input path/to/layers --pack-id my-char --name "我的角色" --register
```

- 必需图层：`body_base`、`eye_open`、`mouth_smile`；
- 可选图层：`twintail_left`、`twintail_right`、`front_hair`、`eye_half`、`eye_wink`、`eye_closed`、`mouth_neutral`、`mouth_happy`、`mouth_surprised`；
- 文件名支持常见别名（如 `bangs` → `front_hair`、`eyes_closed` → `eye_closed`），无法识别的文件会被跳过；
- 脚本会自动裁切透明边、按包围盒推算 `rig.json` 锚点/点击区域，输出到 `assets/packs/<pack-id>/`；`--register` 会写入 `assets/packs/index.json`。
- 锚点为通用估算值，如需精调可直接编辑生成的 `rig.json`。

## 📄 开源协议

[MIT](./LICENSE)
