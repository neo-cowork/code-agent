# Native spreadsheet pilot

Use Node 24 from the repository root. The checked-in XLSX is the reference.
Regenerate it only when replacing both fixtures. First-launch agreements need
the owner's decision before either app can be used. Never dismiss them in a runner.

## Prepare once

After native setup, create the Numbers import on a temporary copy. Inspect both
sheets in Numbers before committing the result. There must be one table per
sheet named after the sheet, at least A1:D8, with the same values and blanks
as the XLSX. The import script is for fixture creation only.

```sh
D=tests/eval/sheet-gui-cua
root=$(mktemp -d)
cp "$D/fixtures/sales-start.xlsx" "$root/sales-start.xlsx"
osascript "$D/import.applescript" "$root/sales-start.xlsx" "$root/sales-start.numbers"
cp "$root/sales-start.numbers" "$D/fixtures/"
npx vitest run tests/scripts/sheet-gui-cua
```

## Run serially

Reserve the desktop. Record bundle versions, installed commit, renderer hash,
driver version, provider, model, endpoint and current plan prices. Estimate
all calls before sending anything. Use only the approved zero-cost route for
all helpers and disable paid fallback. Stop on baseline drift. This series uses
raw cua-driver only. Confirm plugin activation and exposed tools before starting.
Use the assigned installed Dev 2 with auto-approval off. Start the browser once.

```sh
drive() { node scripts/neo-drive/neo-drive.mjs "$@"; }
drive browser start --dev=2
workspace=$(node "$D/prepare.mjs" "$root" "WPS Office" insert 1)
drive new-session
drive select-model neohorse-1.5-flash-preview
```

Repeat from workspace creation for each key in tasks.json, repetitions 1–3,
for WPS Office and Numbers. Use a new root for a new series. Retry suffixes
such as 1-retry1 preserve the original evidence. Keep raw receipts outside
the repository. Before sending, verify the current chat ID, selected route,
exact file, app PID and window. Stop if the selection fails. Check that
the grid is visible and unchanged. Start the clock just before send.

```sh
drive send "$(cat "$workspace.prompt")"
drive wait-idle
```

Follow the child to its terminal event even after parent idle. Record elapsed
milliseconds from submission. Approve only individual scoped app or trial-copy
requests. Keep each decision and receipt. Save raw parent delegation, child
link, terminal record, original prompt, screen evidence and read-only DB export.
For example, substitute actual linked IDs in this read-only query.

```sql
SELECT id, recorded_at, session_id, tool_call_id, tool_name, params_json, phase, status
FROM tool_execution_events WHERE session_id IN ('parent-id','child-id') ORDER BY id;
```

Review visible names, cards, approvals, statuses and errors for leaked internals.
Capture only the app window. Compare independently to the full expected text in
tasks.json. Check formula expressions and displayed values, numeric types and
precision, merge span, row integrity and source preservation as applicable.
For filter, capture the filtered rows first, then clear for verification and
capture all four. For save, close without further saving and reopen the exact
path. Never fix a result. Close the disposable document before the next copy.

## Score reviewed evidence

Use the typed input in score.ts and the example in
tests/scripts/sheet-gui-cua/score.test.ts. Save a reviewed JSON file per attempt.
Match the delegate receipt to both sessions and the exact prompt. Combine DB
phases by tool call ID, retaining failed calls. In chronological order include
all child desktop calls and any alternative editing calls. Use correlated host
records for target IDs. Mark mutation only for observed changes by Dev.
Receipts must point to original evidence. Set matched only after reviewing all
task-specific checks. The scorer checks annotations and call ordering, it
does not interpret pixels or authenticate the receipt files.

```sh
node --input-type=module -e '
  import {readFileSync} from "node:fs";
  import {score} from "./tests/eval/sheet-gui-cua/score.ts";
  console.log(JSON.stringify(score(JSON.parse(readFileSync(process.argv[1], "utf8")))));
' "$workspace.review.json"
```

Log failure as element not found, wrong click, input method, unverified or over
budget. Record handoff requests separately from actual takeovers. Keep missing
observations and route gaps visible. Exclude unrun slots from the attempted
denominator and show their count separately. Report each app/task with elapsed
time, inputs, observations, handoffs and takeovers. Require three independently
confirmed autonomous passes out of three to recommend on-screen use.
