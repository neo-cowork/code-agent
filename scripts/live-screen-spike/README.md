# Live screen spike

Run from the repo root with Node 24 and npm. The script defaults to a zero
budget and denies input. The following command is for the **later** approved
experiment, on a dedicated test desktop with only test content visible.
It sends primary-display frames, spoken prompts and possibly AX labels and
window screenshots to the selected services. Clear unrelated windows first.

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
  short silence. A frame needs an explicit acknowledgement or image usage.
- Use `--audio-replay FILE` for audio-only input to both ears. Use
  `--calls 8 --max-call-s 90 --recordings FILE` for the first four recorded
  clips with video for each ear. Both take the turn-taking manifest shape:
  top-level `format` plus an `interrupts` array. PCM paths are relative to
  the manifest's `audio/` directory unless absolute. playedMs is the pre-roll
  delay. Neither mode performs desktop actions.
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
