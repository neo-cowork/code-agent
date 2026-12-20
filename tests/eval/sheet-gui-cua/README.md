# Native spreadsheet pilot

Use Node 24 from the repository root. The checked-in XLSX is the reference.
Regenerate it with `node tests/eval/sheet-gui-cua/fixture.mjs` only when replacing both fixtures. First-launch agreements need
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
Use only the Dev slot the queue leases to this ticket (`<slot>` below). Hold the
desktop lock for the whole series. Build and install from this worktree with
`bash scripts/run-dev-slot.sh <slot> --background --fresh-user` so the
installed build-info names this worktree and commit (the reaper keeps it), and
record the fresh data directory from the running webServer environment. Pin
that isolated profile to the approved route through the app settings
interface and turn paid fallback off. Do not touch shared profiles, slot
metadata, the reaper or permissions. A fresh profile keeps the product default
of read-level auto-approval, which only an admin setting can change. Record it
and keep write, execute, network and dev auto-approval off. If the slot is
reclaimed, preserve the exit and queue records and report the conflict.

Start the browser once. Run the first copy as a disposable preflight under
a separate root. Before creating a fresh measured series, require evidence
of delegated input on that window and inspect the outcome. A chat response
or a window listing alone cannot qualify the setup.

```sh
D=tests/eval/sheet-gui-cua
root=$(mktemp -d)
drive() { node scripts/neo-drive/neo-drive.mjs "$@"; }
drive browser start --dev=<slot>
workspace=$(node "$D/prepare.mjs" "$root" "WPS Office" insert 1)
drive new-session
```

Repeat from workspace creation for each key in tasks.json, repetitions 1–3,
for WPS Office and Numbers. Use a new root for a new series. Retry suffixes
such as 1-retry1 preserve the original evidence. Keep raw receipts outside
the repository. Before sending, verify the current chat ID, selected route,
exact file, app PID and window. Use the fresh chat default. After new-session
settles, verify the active session ID against the read-only sessions row.
Require model_provider xiaomi and model_name neohorse-1.5-flash-preview.
The installed picker omits that model. Stop if the default differs. Check that
the grid is visible and unchanged. For this baseline WPS starts on Sales and
Numbers starts on Summary. Keep the original views for comparability and
report the extra sheet selection when comparing results. A matched-start
experiment should open Sales in both before timing and use a separate series.
Start the clock just before send. A fresh profile starts with a blank draft
chat, and New task reuses a blank draft, so the first chat keeps the ID and
row label it had before the pin. Prove its model from the run's model decision
log. Every later chat must get an unused ID whose row shows the pinned model.

Decide each approval card on its own. Allow only cua-driver input or
observation calls from the delegated child (receipt task ID) on the trial
app's bundle, PID and window, launching that app on the exact copy, and
read-only helpers that inspect the child's own window screenshots. Deny
off-route scripting input and other apps. A denial can cancel the child, so a
trial without native input does not count as an attempt and gets a retry
suffix. Stop the child 900 seconds after send through the task stop path and
deny any card that arrives after that point. The product also stops a child
at 50 steps.

WPS can ignore background events, and its document title switches between the
full path and the file name. Close the WPS copy with File > Close via an AX
press and answer Don't Save. Cancel leftover WPS dialogs first. Close the
Numbers copy with AppleScript `close … saving no`. Numbers can show a small
second window with the same title, so always capture the recorded window ID.
Numbers autosaves edits into the copy.

```sh
drive send "$(cat "$workspace.prompt")"
drive wait-idle
```

Follow the child to its terminal event even after parent idle. Record elapsed
milliseconds from submission. Approve only individual scoped app or trial-copy
requests. Keep each decision and receipt. Save raw parent delegation, child
link, terminal record, original prompt, screen evidence and read-only DB export.
For example, substitute the actual chat ID in this read-only query.

```sql
SELECT id, recorded_at, execution_id, session_id, tool_call_id,
       tool_name, params_json, phase, status
FROM tool_execution_events
WHERE execution_id IN (
  SELECT execution_id FROM tool_execution_events
  WHERE session_id = 'parent-id'
)
ORDER BY id;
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
Both lanes share the chat. Set parent, delegate.session and each call.session
to the actual chat session_id. Set child and delegate.child to the delegated
task ID linked by the delegate_task receipt. For each call, independently
verify its taskId using nativeRunId on the approval or the delegated
relayedInput.taskId and correlated child trace. Never assign calls by shared
session alone. A model turn runId can differ from the task ID. Require the
matching background_task_terminal_tasks.id and the exact prompt. Pair begin and complete strictly
by execution_id, even when completions arrive out of order. Use the begin
row for session, tool, parameters and tool_call_id. Use that call ID as id
or the execution_id when absent. Only a unique matching complete with
status success and a successful driver receipt permits ok=true. Retain
failed calls. Missing or ambiguous pairs require unverified unless resolved
by raw host records. Never infer success from adjacent rows. Check that
the final observation started after the last input completed. In chronological order include
all child desktop calls and any alternative editing calls. This pilot counts
explicit pointer movement as desktop input even when permission checks treat
it as metadata. Count list_windows as discovery with 0 for omitted PID or window.
It can never confirm a mutation. Record launch_app as a separate setup
event in the raw trace. If the child calls it, include it in calls as well.
This strict scorer marks the trial unverified because app launch has no
verified target window. Other unscoped tools (including list_apps,
get_accessibility_tree and get_desktop_state)
cannot verify a window. Record these separately in the raw trace and classify
such attempts as unverified under this strict app-window protocol. Use correlated host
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
observations and route gaps visible. Use only attempted=true for the native
denominator. This requires a linked input receipt on the target window,
including a failed input. Keep preflights, retries and blocked submissions
separate. Report zero attempts as unavailable, with the unrun count. Report each app/task with elapsed
time, inputs, observations, handoffs and takeovers. Require three independently
confirmed autonomous passes out of three to recommend on-screen use.
