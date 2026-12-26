---
name: verify
description: "Check changes to the Agent Neo CLI (src/cli/) by building dist/cli/index.cjs and trying to break it with real CLI invocations. Use before shipping any change to what the CLI does, but not for docs or test-only edits."
user-invocable: true
---

Run from the repository root.

1. Build: `npm run build:cli` (outputs `dist/cli/index.cjs`).
2. Run affected CLI tests (`npx vitest run <matching cli tests>`) and try to break the built CLI (`node dist/cli/index.cjs`):
   - `--help`, `--version`, unknown flag/subcommand (non-zero exit, clean message without raw stack trace);
   - Non-interactive `run` subcommand (e.g. `node dist/cli/index.cjs run "..." --output-format json`), empty or oversized input, interrupted execution (SIGINT), and running the same command twice;
   - Missing config/API key or invalid `-p`/`--project` path must fail cleanly without leaving orphan processes.
3. Report exact commands run and raw observed output; if build or launch failed, paste the exact error.
