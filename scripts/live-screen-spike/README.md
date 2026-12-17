# Live screen spike

Run from the repo root with Node 24 and npm. The script defaults to a zero
budget and denies input. The following command is for the **later** approved
experiment, on a dedicated test desktop with only test content visible.
It sends primary-display frames, spoken prompts and possibly AX labels and
window screenshots to the selected services. Clear unrelated windows first,
or list the test windows as `App=title part`, for example
`LIVE_SPIKE_WINDOWS='Safari=Test form,TextEdit=test-,Calculator'`.

One `capture.swift` process serves every frame of a cell. If macOS asks whether
this terminal may record the screen, the batch stops and that cell stays
unscored. Answer the prompt, then rerun. LIVE_SPIKE_CAPTURE can name another
executable: it reads one output path per stdin line and replies `ok` or
`approval`.

```sh
npx tsx scripts/live-screen-spike/index.ts --init-ledger --cap-cny 50 --approve allow-listed
```

Use an isolated Neo service with the normal approval flow and a model outside
the paid experiment budget. Set NEO_API_TOKEN if required. The GUI and AX
modes require Neo's installed Computer Use capability. Prepare the Applications
window, a local form and a page containing Privacy, a blank note, and two
TextEdit windows. Edit a local copy of tasks.json and pass it with
`--tasks FILE` to match local app names, prompts and test setup. Each row may
supply a relative mono 16 kHz s16le `pcm` file. Otherwise macOS say renders
the text to speech in the private run directory. No resets are performed.

- Use `--cell qwen:resolve:form:1` for one cell or filter by `--ear` and
  `--executor`. Repetition numbers are 1 and 2.
- Use `--self-check seed` or `--self-check qwen` for a synthetic frame and
  short spoken clip. A frame needs an explicit acknowledgement or image usage.
- Use `--audio-replay FILE` for audio-only input to both ears. The assistant
  reads a greeting, the recording starts once it has been audible for
  `playedMs`, and the run records whether playback stopped and whether a new
  answer followed. Use `--calls 8 --max-call-s 90 --recordings FILE` for four
  calls with video for each ear, each playing a nod, a bystander and two
  interruptions. Both accept either the legacy `interrupts` manifest shape
  (top-level `format` plus `interrupts`, PCM paths relative to `audio/`) or the
  92-row `rows` manifest shape (top-level `format`, `sets`, `rows`, PCM paths
  relative to the manifest folder). Neither mode performs desktop actions.
  The `turns` lines count only recordings that met a speaking assistant.
- Set DASHSCOPE_API_KEY, VOLC_SPEECH_API_KEY and ARK_API_KEY in the environment.
  Override complete endpoints with `--qwen-url`, `--seed-url`, `--ark-url`
  and `--judge-url`. A custom judge uses JUDGE_API_KEY and must serve Seed
  lite at the same rates. The default judge uses Ark. `--neo-url` is a base URL.
  Only use trusted endpoints. Never supply credentials in flags.

Pass `--offline` for zero-cost runs against local stand-in servers (for example
with `--cap-cny 0`). Offline mode requires every endpoint that the selected
cells can dial (`--qwen-url`, `--seed-url`, `--neo-url`, `--ark-url` and
`--judge-url`), plus any other endpoint flag passed, to be given explicitly with
a loopback hostname (`127.0.0.0/8`, `[::1]` or `localhost`), or it stops before
opening the ledger with `offline endpoint not loopback`. `--init-ledger --offline`
writes `{"version":1,"offline":true}` and records `0` CNY on reserve and call
rows while keeping usage fields; offline and paid ledgers cannot share `--out`.

To audit offline two-ear replay parity across all 92 turn-taking recordings
(received SHA-256, byte length and start-time skew against `playedMs`), run the
loopback stand-in, replay at zero cap, and check the recorded receipts:

```sh
OUT=~/work/out/replay-arms-verify-$(date +%m%d%H%M)
export DASHSCOPE_API_KEY=offline-dummy VOLC_SPEECH_API_KEY=offline-dummy
npx tsx scripts/live-screen-spike/standin.ts --port 18765 --receipts "$OUT/receipts.jsonl" --manifest tests/eval/voice/fixtures/audio/turnTakingReplay.json &
STANDIN_PID=$!
npx tsx scripts/live-screen-spike/index.ts --offline --init-ledger --cap-cny 0 --out "$OUT/run" --audio-replay tests/eval/voice/fixtures/audio/turnTakingReplay.json --qwen-url ws://127.0.0.1:18765/qwen --seed-url ws://127.0.0.1:18765/seed
npx tsx scripts/live-screen-spike/replayCheck.ts --manifest tests/eval/voice/fixtures/audio/turnTakingReplay.json --receipts "$OUT/receipts.jsonl" > "$OUT/check.txt"
kill "$STANDIN_PID"
```

Use the same `--out` directory for the whole budget (default
`~/work/out/live-screen-spike`). The cap covers the ledger in that directory.
Repeat the command to resume. Completed attempts including failures count
toward the success denominator. Do not change task definitions between attempts.
A killed process leaves the unspent portion of its reservation held. Missing
usage is charged conservatively. Stop and reconcile discrepancies against
vendor billing before increasing the budget. Estimates are admission checks,
not provider-side billing controls.

Each ear requests one descriptive goal. Resolve supports AX clicks and hands
other goals to Neo. GUI requests one click or targeted type at a time and
stops at DONE. Success means an accepted function event for controls or
successful executor completion for the matrix. Review the local frames to
score actual task correctness. Times are milliseconds. Settlement uses the
first post-action pair with a mean absolute grayscale change below 2/255.
Shares use summed durations across steps. Unobserved settlements are omitted.

For the first action, think time ends when the ear dispatches the goal.
AX lookup, judge and Ark planning between dispatch and input are excluded
from think and act. Subsequent GUI steps use their own observation and
parsed action timestamps.
