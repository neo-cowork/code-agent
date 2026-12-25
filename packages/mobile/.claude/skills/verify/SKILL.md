---
name: verify
description: "Check changes to the Agent Neo mobile app (packages/mobile) by running typecheck, unit tests, and Vite production build, then exercising edge cases. Use before shipping any change to packages/mobile/, but not for docs or test-only edits."
user-invocable: true
---

Run everything from `packages/mobile` (or with `npm --prefix packages/mobile`).
Note: `pretypecheck` / `pretest` / `prebuild` run `scripts/remote-only.mjs`, which requires an SSH session (`SSH_CONNECTION`) or `CI=true` (otherwise exits with `REMOTE_BUILD_REQUIRED`).

1. Build & test:
   - `npm --prefix packages/mobile run typecheck`
   - `npm --prefix packages/mobile run test`
   - `npm --prefix packages/mobile run build`
2. Try to break your changes on affected flows:
   - Missing/expired relay token or malformed pairing QR payload;
   - Network drop and reconnect mid-session (Noise handshake / WebSocket recovery);
   - Empty state, long message wrapping, keyboard open/close, and duplicate tap on submit/action buttons.
   - If native Capacitor shell or iOS/Android glue changed, also run `ios:verify` / `android:verify` where the platform toolchain is available, or state explicitly that native simulator verification was not run.
3. Report exact commands run, test counts, and raw output/errors if any step failed.
