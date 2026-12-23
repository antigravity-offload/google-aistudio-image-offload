---
name: aistudio-image-offload
description: >-
  Generate or edit images using your logged-in Google AI Studio Web tab (Nano
  Banana 3) via the zero-dependency Chrome MV3 extension + MCP bridge, with full
  Run settings control (Output format, Aspect ratio, Resolution, Transparent
  background, Thinking level, Tools) and direct disk save.
---

# AI Studio Image Offload Playbook

## 1. First-Time Setup Checklist

1. Enable **AI Studio Image Offload** in Antigravity Customizations / Plugins (or restart Antigravity once after installing).
2. In your main Chrome / Edge browser (already logged into Google), open `chrome://extensions` (`edge://extensions`).
3. Enable **Developer mode** → click **Load unpacked** → select:
   - Windows: `%USERPROFILE%\.gemini\config\plugins\aistudio-image-offload\extension`
   - macOS / Linux: `~/.gemini/config/plugins/aistudio-image-offload/extension`
4. Open or refresh `https://aistudio.google.com/prompts/new_chat?model=gemini-nano-banana-3` and confirm the green **`AI Studio 生图外脑 [Nano Banana 3] 就绪`** island appears at the bottom-left corner.
5. Call `get_aistudio_status({ probeDom: true })` to verify connectivity and inspect live Run settings controls.

## 2. Generating Images (`generate_image_aistudio`)

Pass:
- `prompt`: clear generation or editing prompt
- `outputPath`: absolute path where the image should be saved on disk
- `model`: defaults to `"gemini-nano-banana-3"`
- `outputFormat`: `"Images only"` (default) or `"Images & text"`
- `aspectRatio`: `"Auto"`, `"1:1"`, `"16:9"`, `"9:16"`, `"4:3"`, `"3:4"`, etc.
- `resolution`: `"1K"`, `"2K"`, `"4K"`
- `background`: `"Auto"`, `"Opaque"`, or `"Transparent"` (for native alpha PNGs)
- `thinkingLevel`: `"Minimal"`, `"Medium"`, or `"High"`
- `referenceImagePaths`: optional array of local image paths for image-to-image editing
- `newChat`: `true` for a fresh generation, `false` to refine the current image in-thread
