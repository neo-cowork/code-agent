---
name: verify
description: "Check changes to the local bridge service (packages/bridge) by building the bundle and exercising startup, auth, and disconnect edge cases. Use before shipping any change to packages/bridge/, but not for docs or test-only edits."
user-invocable: true
---

Run from the repository root.

1. Build: `npm run build:bridge` (outputs `dist/bridge/code-agent-bridge.cjs`).
2. Run related bridge tests if touched (note: `packages/bridge/` has no standalone `*.test.*` suite; related tests live under `tests/`, e.g. `tests/unit/host/permissions/envAssist/bridgeReachability.test.ts`), and focus on breaking the built bundle:
   - Start `node dist/bridge/code-agent-bridge.cjs` on an isolated test port and verify clean startup + clean shutdown on SIGINT/SIGTERM;
   - Missing or invalid auth token / disallowed origin must fail closed;
   - Port already in use, malformed WebSocket payload, and abrupt client disconnect/reconnect must not crash the process.
3. Report exact commands run, observed HTTP/WS status or exit codes, and raw errors if build or startup failed.
