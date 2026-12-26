---
name: verify
description: "Check changes to the Agent Neo Clipper browser extension (extension/) by validating manifest/JS syntax and exercising popup, content script, and offline edge cases. Use before shipping any change to extension/, but not for docs or icon-only edits."
user-invocable: true
---

Run from the repository root.

1. Static validation:
   - `node -e "JSON.parse(require('fs').readFileSync('extension/manifest.json','utf8'))"` (confirm MV3 `manifest_version: 3`, referenced icons/scripts exist);
   - `node --check extension/background.js && node --check extension/content.js && node --check extension/popup.js`.
2. Try to break your changes (via Chrome extension reload or targeted test harness):
   - Non-injectable tabs (`chrome://`, `about:blank`, restricted pages) must fail gracefully without uncaught rejections;
   - Local Agent Neo `webServer` offline or returning 4xx/5xx must show a clear user-facing error;
   - Clicking clip twice rapidly, huge page DOM, or special characters in page title/URL must not duplicate or corrupt payloads.
3. Report exact commands/checks run and what each showed; note explicitly if live Chrome reload was not run in this environment.
