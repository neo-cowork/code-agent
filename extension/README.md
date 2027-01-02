# Legacy Agent Neo Clipper (`extension/`)

> **Status: Superseded by `resources/browser-relay-extension/`.**

The standalone Clipper functionality in this directory has been unified into the primary MV3 Chrome extension at [`resources/browser-relay-extension/`](../resources/browser-relay-extension/), alongside Browser Relay v2, Chrome Side Panel chat, context menu integration, and the active-tab takeover glow border.

## Feature Migration

| Legacy `extension/` capability | Unified `resources/browser-relay-extension/` location |
| --- | --- |
| Readable page extraction (`content.js`) | `clipper-extractor.js` + on-demand `chrome.scripting.executeScript` (no `<all_urls>` host permission) |
| Metadata extraction (author, date, description, keywords) | `clipper-extractor.js` (`getMetadata`) |
| URL skip list (`chrome://`, `about:`, etc.) | `clipper-extractor.js` (`shouldSkipUrl`) |
| Knowledge Base upload (`POST /api/capture`) | `background.js` (`clipCurrentTab`) + Side Panel (`sidepanel.js`) & Popup (`popup.js`) |
| Capture count badge & deduplication | `background.js` (`capturedUrls`, `getStats`) + Side Panel status bar |
| Extension icons (`icons/icon{16,48,128}.png`) | Copied to `resources/browser-relay-extension/icons/` |

## Security Improvement

The legacy Clipper declared `host_permissions: ["<all_urls>"]` and auto-captured every page load by default. The unified extension removes `<all_urls>` and triggers clipping **explicitly** from user actions (Side Panel button, Popup button, or right-click context menu).

This directory is kept intact for backward compatibility with existing documentation and verification checks (`extension/.claude/skills/verify/SKILL.md`). Do not add new features here; make all extension changes in `resources/browser-relay-extension/`.
