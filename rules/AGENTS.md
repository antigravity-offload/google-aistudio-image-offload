# AI Studio Image Offload Rules

## 1. When to Use `generate_image_aistudio`

- Whenever the user asks to generate or edit images using **Google AI Studio**, **Nano Banana 3**, or specifically wants web-quota image generation with explicit Run settings (`outputFormat`, `aspectRatio`, `resolution`, `background: "Transparent" | "Opaque" | "Auto"`, `thinkingLevel`, `groundingSearch`, `imageSearch`), call `generate_image_aistudio` from the `aistudio-image-offload-bridge` MCP server.
- If `generate_image_aistudio` is not enabled in the current session's MCP tool list (`0 tools enabled`), automatically fall back to running the plugin's local bridge CLI:
  - Windows PowerShell: `node "$env:USERPROFILE\.gemini\config\plugins\aistudio-image-offload\scripts\gen.mjs" --prompt "..." --outputPath "..." --aspectRatio "..." --resolution "..." --background "..." --thinkingLevel "..."`
  - macOS / Linux: `node "$HOME/.gemini/config/plugins/aistudio-image-offload/scripts/gen.mjs" --prompt "..." --outputPath "..." --aspectRatio "..." --resolution "..." --background "..." --thinkingLevel "..."`
  (or pass `--status --probeDom` to inspect connectivity/DOM).
- Always pass an absolute `outputPath` so the bridge writes the full-resolution image directly to disk without wasting Antigravity image tokens.
- Use `newChat: true` for independent assets and `newChat: false` when iterating/refining on the previous generated image in the same AI Studio session.

## 2. Onboarding & Diagnostics

- If `generate_image_aistudio` or `get_aistudio_status` reports `extensionConnected: false`, guide the user to load `%USERPROFILE%\.gemini\config\plugins\aistudio-image-offload\extension` (Windows) or `~/.gemini/config/plugins/aistudio-image-offload/extension` (macOS/Linux) in `chrome://extensions` (or `edge://extensions`) with Developer mode enabled, open `https://aistudio.google.com/prompts/new_chat`, and confirm the green **`AI Studio 生图外脑 · 就绪`** island appears at the bottom-left corner.
- If any Run setting reports a warning in `warnings` (for example after a Google AI Studio UI update), call `get_aistudio_status({ probeDom: true })` to inspect the live DOM controls and patch `extension/content.js`.
- Never attempt to bypass login or CAPTCHA; if Google AI Studio asks for manual sign-in or verification, pause and let the user complete it directly in their browser tab.
