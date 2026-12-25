---
name: verify
description: "Check changes to the standalone companion relay service (packages/relay) by building the bundle and testing proxy, auth, and disconnect edge cases. Use before shipping any change to packages/relay/, but not for docs or test-only edits."
user-invocable: true
---

Run from the repository root.

1. Build: `npm run build:relay` (outputs `dist/relay/neo-companion-relay.cjs`).
2. Run affected relay tests (`npx vitest run <matching relay tests>`) and try to break the built bundle:
   - Start `node dist/relay/neo-companion-relay.cjs` with required env (`NEO_RELAY_PORT` in `1..65535` — port `0` is rejected — and `NEO_RELAY_CREDENTIAL` or `NEO_RELAY_CREDENTIAL_FILE`) and confirm `GET /healthz` + clean SIGTERM exit;
   - Invalid/missing auth credentials, oversized frames, and malformed upgrade headers must be rejected cleanly;
   - Duplicate peer connection, abrupt socket drop mid-stream, and reconnect must not leak sessions or crash the relay.
3. Report exact commands run, observed responses/exit codes, and raw errors if any step failed.
