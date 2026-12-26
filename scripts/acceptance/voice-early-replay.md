# Early voice replay

Run from the repository root with Node 24 and the workspace dependencies.
This controller replaces the Mini run8.sh and run8b.sh batch loops.
Each invocation has its own CNY 20 cap across both arms. The call that
crosses the limit is charged in full. The forecast assumes a fixed context
and short voice exchange per call. It is a planning estimate, not a reservation.
The controller flushes report.txt before dialing and after each settlement.
Completion and budget stops exit 0. Errors exit 1. Always use a new output
directory under an existing parent. Check unresolved costs before starting another batch.

## Offline proof

The JSON array determines the order. Use each manifest clip ID and arm pair
at most once. Supply all seven nonnegative integer counts. The controller
writes dials.jsonl before pricing each simulated result. No credentials,
running instances or audio devices are needed. Run this Bash block for
19.10, 20 and 21 CNY, then a missing result and a negative count.

```bash
set -eu
root=$(mktemp -d "${1:-${TMPDIR:-/tmp}}/replay.XXXXXXXX")
echo "$root"
for second in 450000 500000 550000 missing invalid; do
  node - "$second" > "$root/$second.json" <<'JS'
const n = process.argv[2]
const usage = t => ({ inputAudioTokens: 0, inputTextTokens: 0, inputTokens: 0,
  outputAudioTokens: 0, outputTextTokens: t, outputTokens: t, totalTokens: t })
console.log(JSON.stringify([
  {arm:'off', clipId:'early-app', usage:usage(500000)},
  {arm:'on', clipId:'early-app', usage:n==='missing'?undefined:usage(n==='invalid'?-1:Number(n))},
  {arm:'off', clipId:'early-page', usage:usage(5000)}
]))
JS
  statusCode=0
  node --import tsx scripts/acceptance/voice-early-replay.ts --offline-usage "$root/$second.json" --out "$root/$second" > "$root/$second.stdout" || statusCode=$?
  cmp "$root/$second.stdout" "$root/$second/report.txt"
  cat "$root/$second/report.txt" "$root/$second/dials.jsonl"
  echo "exit $statusCode"
done
```

## Mini with separate authorization for paid calls

Prepare two running instances with early actions disabled and enabled
respectively and the model printed by preflight. Use the existing Mini
adapter environment and ensure its voice-run checkout matches the committed
manifest and audio. Set OFF_INSTANCE and ON_INSTANCE to the directories
containing state.json. Set NEW_OUTPUT to an unused location. For example,

```bash
node --import tsx scripts/acceptance/voice-early-replay.ts --live --round 8 \
  --adapter ~/work/spike-run-tools/calls.mjs \
  --off "$OFF_INSTANCE" --on "$ON_INSTANCE" --out "$NEW_OUTPUT"
```

Round 8 alternates off/on then on/off in manifest order. Round 8b reverses
each pair. Each child gets one instance, arm and ID. Its CALLS_DIR points
to the batch's private calls directory. Only the matching fresh summary's
displayed CNY decimal string counts. Keep these artifacts private as they
can contain screenshots and transcripts. The controller does not start
instances, load secrets or control spending outside this invocation.
