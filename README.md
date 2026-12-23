# AI Studio Image Offload (v1.0.0)

零外部依赖（0 npm packages）的 **Google Antigravity 原生插件 + Chrome / Edge MV3 扩展 + 本地 MCP 服务**：通过你主浏览器已登录的 **Google AI Studio**（`aistudio.google.com`）自动操作 **Nano Banana 3** 调参生图，直接复用网页版每日免费/交互额度，并将高清原图直接落盘到项目目录（零 Antigravity 图片 Token 消耗）。

---

## 支持自动控制的 Run Settings 参数

- **Model**：默认 `Nano Banana 3`（`gemini-nano-banana-3`）
- **Output format**：`Images only` / `Images & text`
- **Aspect ratio**：`Auto` / `1:1` / `16:9` / `9:16` / `4:3` / `3:4` 等
- **Resolution**：`1K` / `2K` / `4K`
- **Background**：`Auto` / `Opaque` / `Transparent`（原生透明背景 PNG）
- **Thinking level**：`Minimal` / `Medium` / `High`（`Low` 自动映射为 `Minimal`）
- **System instructions**：可选系统提示词
- **Tools**：`Grounding with Google Search`、`Image search`
- **Reference Images**：支持自动注入本地参考图做图生图 / 改图

---

## 快速安装（30 秒）

### 环境要求
- **Node.js 22.4+**（使用内置 `fetch` 与全局 `WebSocket`）
- **Edge / Chrome / Brave**（支持 MV3 扩展）
- **Google Antigravity**（桌面 App / IDE / `agy` CLI）

### 第 1 步：安装插件到 Antigravity

- **Windows**：下载或 `git clone` 本仓库后，直接双击 **`一键安装.bat`**（或在终端运行 `powershell -ExecutionPolicy Bypass -File .\install.ps1`）。脚本会自动复制到 `%USERPROFILE%\.gemini\config\plugins\aistudio-image-offload`、运行自检，并将 `extension` 路径自动复制到剪贴板。
- **macOS / Linux**：在仓库目录运行 `bash install.sh`。
- **Antigravity CLI（公开仓库）**：`agy plugin install https://github.com/Ar4shi/google-aistudio-image-offload`

安装完成后，**重启一次 Antigravity**（或在 Plugins 中启用 **AI Studio Image Offload**）。

### 第 2 步：在主浏览器加载 MV3 扩展

1. 打开 `edge://extensions`（Chrome 用 `chrome://extensions`）→ 开启 **开发者模式（Developer mode）**。
2. 点击 **加载已解压的扩展程序（Load unpacked）** → 选择插件内的 `extension` 目录（Windows 直接 `Ctrl+V` 粘贴即可）：
   - Windows：`%USERPROFILE%\.gemini\config\plugins\aistudio-image-offload\extension`
   - macOS / Linux：`~/.gemini/config/plugins/aistudio-image-offload/extension`
3. 打开或刷新 `https://aistudio.google.com/prompts/new_chat?model=gemini-nano-banana-3`，看到左下角出现绿色 **`● AI Studio 生图外脑 [Nano Banana 3] 就绪`** 浮岛即连接成功！

---

## 本地 CLI 兜底与自检

如果某些会话中 MCP 工具列表未自动刷新，插件自带零依赖本地调用脚本 `scripts/gen.mjs`（常驻规则已配置自动兜底）：

```bash
# 查看扩展连接状态与页面 DOM 探测
node scripts/gen.mjs --status --probeDom

# 生成 2K 透明背景 PNG 并直接落盘
node scripts/gen.mjs --prompt "A stylized glowing emerald crystal potion bottle" --outputPath "./potion.png" --aspectRatio "1:1" --resolution "2K" --background "Transparent" --thinkingLevel "Minimal"

# 运行端到端自检
node scripts/check.mjs
```

---

## 端口与安全说明

- 本地桥接默认仅监听 `127.0.0.1:19224`（可通过环境变量 `AISTUDIO_BRIDGE_PORT` 修改，与 `gemini-web-offload` 的 `19223` 互不冲突）。
- 本地 RPC 鉴权 Token 在运行期自动生成并存放于 `~/.aistudio-image-offload/bridge-token`（`0600` 权限），**不会被提交到仓库**。

## Compliance & Disclaimer（合规与免责声明）

- 本项目为独立开源工具，与 Google LLC 无任何隶属、赞助或背书关系。
- 仅在用户本机通过浏览器扩展辅助操作用户自己已登录的真实浏览器会话，**不逆向私有接口、不收集或上传账号凭据、不尝试绕过任何身份验证或人机验证（CAPTCHA）**。
- 用户可随时通过页面左下角浮岛一键点击 **「暂停」** 停止接管。请合理控制调用频率并遵守相关平台服务条款。按 [MIT License](LICENSE) 提供。
