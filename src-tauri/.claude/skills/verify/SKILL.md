---
name: verify
description: "Check changes to the Agent Neo desktop Tauri shell by compiling Rust, running Tauri tests, and verifying startup via Dev slot without direct binary exec. Use before shipping any change to src-tauri/, but not for docs or comment-only edits."
user-invocable: true
---

Run from the repository root (or pass `--manifest-path src-tauri/Cargo.toml`).

1. Build & unit check:
   - `cargo check --manifest-path src-tauri/Cargo.toml`
   - `cargo test --manifest-path src-tauri/Cargo.toml`
2. If runtime shell behavior changed (tray, single-instance, window lifecycle, SIGTERM cleanup, permissions, native desktop capture):
   - Never exec `*.app/Contents/MacOS/code-agent-tauri` directly (aborts under sandbox without WindowServer).
   - Verify via `bash scripts/run-dev-slot.sh <slot>` (see `docs/dev/local-dev-reference.md`) or note explicitly if real-device WindowServer is unavailable in headless/sandbox environments.
   - Try to break your change: duplicate launch (single-instance), graceful quit / SIGTERM leaving no orphan `webServer`, missing permissions or offline sidecar, and cold start vs warm start.
3. Report exact commands run, pass/fail counts, and raw error output if build or start failed.
