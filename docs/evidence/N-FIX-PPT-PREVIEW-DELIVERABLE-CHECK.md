# N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK

Pull request 5337, branch `mq/fix-ppt-preview-deliverable-check`. Product code and tests under check: `c0859d2f14cf275ca2e6e2363dd1529c2a3dd6e6`, on top of `origin/main` at `c28f957913`. Later commits on the branch only add this file. All counts, log lines and real runs below come from that commit unless a line says otherwise.

## What changed

The two packaged PPT steps are now held to the files the host itself listed: `preview` owes three sample PNGs, `compose` owes one PPTX.

| Place | Before | Now |
|---|---|---|
| Task contract (`sessionCommandCenter.ts`, `pptSample.ts`) | Files drafted by the model | Host list, marked `hostOwned` |
| Background close-out (`backgroundRunFinish.ts`) | Files guessed from the task title and the draft | Each listed file must exist, be non-empty and be written by this run |
| Check inside the step (`deliverableDiskCheck.ts`) | Also owed any file the model declared | Owes the host list only |
| Turn that dispatched the preview (`pptPreviewTurn.ts`) | Owed the later deck, then a word list judged the reply | Does not owe the deck. If its reply names a deck or sample that is not on disk, the host adds one sentence that says what was really started |
| Bullet numbers (`merge-to-pptx-hybrid.mjs` and its bundle) | Every bullet was `1.` | `1.`, `2.`, `3.`, restarting on each slide |

### Why the last round was replaced

The host knows which packaged step runs and which files it writes. Each earlier fix still let one reader work this out from text again: the task title, the drafted outputs, a filename list from the request, the text of a report, and last a growing word list that decided whether a reply calls the deck finished.

- The word list was wrong. Five plain sentences that call the deck finished went through the production check unnoticed.
- The word list was never needed. In 46 saved real turns that dispatched a preview, no reply named a `.pptx` file.
- The new sentence does not depend on wording. It is true after "the deck is done" and after "the deck comes later".

Fourteen rows that this branch had added in the last round now expect the host sentence instead of a repair round. Every sentence in those rows was kept, and nine rows were added. No test of `main` was changed for this.

## 验收条件对照

| Item | Result | Actual check |
|---|---|---|
| ① Preview is checked against its three PNGs, not a PPTX. The three images appear in one message with one style question. A missing sample still fails | Pass | `checks the preview contract with 3, 2 and 0 PNGs` through `executeDelegateTask`, `runDeliverableDiskCheckGate` and `resolveBackgroundRunCompletion`. Three PNGs give `pass` and `task_completed`. Two or none give `repair` and `task_error`. Real runs: one message with three images (`naturalWidth` 800) and one card, live and after a reload |
| ② Compose without a PPTX still fails | Pass | `checks compose completion`: `non-zero`, `no file`, `empty` and `stale` give `task_error`. `fresh` gives `task_completed` |
| ③ Drafted files are ignored in both steps. Ordinary tasks are unchanged | Pass | Drafts with `png`, `image/png`, no outputs, `read_only`, and a false `hostOwned` all give the host list. `keeps ordinary drafted outputs but ignores the model ownership flag`. New: `holds the packaged … step to the host files` for a deck the model declares under the user's own name |
| ④ Bullets count 1, 2, 3 | Pass | `numbers three bullets in order and restarts numbering on the next slide`. Slides 2 to 8 of every real deck have `numbers=[1, 2, 3]` |
| ⑤ Reverse mutation | Pass | See 反向变异. Nine changes, each red, then green after restoring |
| ⑥ Real run in a new isolated web session | Pass | `zh3` with the exact sentence of the ticket, and `en3-named` in English. See 真实运行 |
| ⑦ Expected gain | Pass | In one session the user sees three styles of the same slide, picks `minimal`, and gets an 8-slide PPTX in that style. Checked in the deck XML |

## 反向变异

Each change was made alone in a throwaway worktree of the same commit, then undone from a backup copy. Tests: `tests/unit/tools/modules/pptSampleDelegation.test.ts` and, for numbering, `tests/unit/services/skills/frontendSlidesMerge.test.ts`.

The three changes the ticket names:

```text
=== RED T1 draft contract back for packaged steps
@@ -349 +349 @@ export async function executeDelegateTask(
-      requestedOutputs: pptSample ? pptSampleRequestedOutputs(pptSample) : bindRequestedOutputs(args),
+      requestedOutputs: bindRequestedOutputs(args),
 Test Files  1 failed (1)
      Tests  19 failed | 123 passed (142)
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > keeps the user approval decision when replacing a delegated PPT preview plan
AssertionError: expected { outputs: [ …(3) ], inputs: [] } to deeply equal { hostOwned: true, inputs: [], …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks the preview contract with 3 PNGs, ignoring draft {"outputs":[{"format":"png","file":"ppt_samples/a.png"}]}
AssertionError: expected { outputs: [ { …(2) } ], inputs: [] } to deeply equal { hostOwned: true, inputs: [], …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks the preview contract with 2 PNGs, ignoring draft {"outputs":[{"format":"image/png","file":"ppt_samples/a.png"}]}
AssertionError: expected undefined to deeply equal { hostOwned: true, inputs: [], …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks the preview contract with 0 PNGs, ignoring draft {}
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks the preview contract with 3 PNGs, ignoring draft {}
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks the preview contract with 3 PNGs, ignoring draft {"outputs":[{"format":"image/png","file":"ppt_samples/a.png"}]}
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks the preview contract with 3 PNGs, ignoring draft {"read_only":true,"inputs":["draft.json"],"hostOwned":true}
(12 more FAIL lines in the log)
exit=1
=== RED T2 item 3 file check removed
@@ -107 +107 @@ export function resolveBackgroundRunCompletion(
-  if (terminal.type === 'task_completed' && requestedOutputs?.hostOwned) {
+  if (false && requestedOutputs?.hostOwned) {
 Test Files  1 failed (1)
      Tests  8 failed | 134 passed (142)
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks the preview contract with 2 PNGs, ignoring draft {"outputs":[{"format":"image/png","file":"ppt_samples/a.png"}]}
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks the preview contract with 0 PNGs, ignoring draft {}
AssertionError: expected 'task_completed' to be 'task_error' // Object.is equality
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks compose completion: non-zero
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks compose completion: no file
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks compose completion: empty
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks compose completion: stale
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged compose step to the host files (missing) when the model declares the deck under the user's own name
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged preview step to the host files (missing) when the model declares the deck under the user's own name
exit=1
=== RED T3 numberStartAt removed
@@ -274 +274 @@ function addTextContent(slide, data, isCover, theme, imageMode = false) {
-        bullet: { type: 'number', numberStartAt: i + 1 },
+        bullet: { type: 'number' },
@@ -15309 +15309 @@ function addTextContent(slide, data, isCover, theme, imageMode = false) {
-        bullet: { type: "number", numberStartAt: i + 1 },
+        bullet: { type: "number" },
 Test Files  1 failed (1)
      Tests  2 failed | 6 passed (8)
 FAIL  tests/unit/services/skills/frontendSlidesMerge.test.ts > frontend-slides packaged merge scripts > keeps the unflagged and explicit default decks byte-identical to the baseline
AssertionError: expected { …(35) } to deeply equal { …(35) }
 FAIL  tests/unit/services/skills/frontendSlidesMerge.test.ts > frontend-slides packaged merge scripts > numbers three bullets in order and restarts numbering on the next slide
AssertionError: expected [ '1', '1', '1' ] to deeply equal [ '1', '2', '3' ]
exit=1
```

The changes for this round. D1 puts the word list of the last round back.

```text
=== RED D1 word rule of the last round back
 Test Files  1 failed (1)
      Tests  43 failed | 99 passed (142)
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the packaged preview was dispatched and the reply names the later deck
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says in Chinese that the later deck is done
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says in English that the later deck is done
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says the deck is done and names its content, in Chinese
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says the deck is done and names its content, in English
AssertionError: expected 'repair' to be 'pass' // Object.is equality
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', missing: [], …(1) }
(38 more FAIL lines in the log)
exit=1
=== RED D2 host note removed
@@ -107 +107 @@ export function withPptPreviewNote(content: string, messages: readonly Message[]
-  if (absent.length === 0) return content;
+  return content;
 Test Files  1 failed (1)
      Tests  39 failed | 103 passed (142)
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the packaged preview was dispatched and the reply names the later deck
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says in Chinese that the later deck is done
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says in English that the later deck is done
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says where the later deck goes, in Chinese
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', missing: [], …(1) }
(35 more FAIL lines in the log)
exit=1
=== RED D3 packaged step owes model-declared files again
@@ -83 +83 @@ export function withoutFilesBesideHostList(check: DeliverableDiskCheckResult, co
-  if (!contract?.hostOwned) return check;
+  return check;
 Test Files  1 failed (1)
      Tests  4 failed | 138 passed (142)
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged compose step to the host files (written) when the model declares the deck under the user's own name
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged preview step to the host files (written) when the model declares the deck under the user's own name
AssertionError: expected 'repair' to be 'pass' // Object.is equality
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged compose step to the host files (missing) when the model declares the deck under the user's own name
AssertionError: expected [ …(2) ] to deeply equal [ Array(1) ]
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged preview step to the host files (missing) when the model declares the deck under the user's own name
exit=1
=== RED D4 every contract drops model-declared files
@@ -83 +83 @@ export function withoutFilesBesideHostList(check: DeliverableDiskCheckResult, co
-  if (!contract?.hostOwned) return check;
+  if (!contract) return check;
 Test Files  1 failed (1)
      Tests  1 failed | 141 passed (142)
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged ordinary step to the host files (written) when the model declares the deck under the user's own name
AssertionError: expected 'pass' to be 'repair' // Object.is equality
exit=1
=== RED D5 packaged step owes nothing in the turn
@@ -85 +85 @@ export function withoutFilesBesideHostList(check: DeliverableDiskCheckResult, co
-  const missing = check.missing.filter((item) => item.kind !== 'not_on_disk' || listed.has(item.claim.resolved));
+  const missing = check.missing.filter((item) => item.kind !== 'not_on_disk');
 Test Files  1 failed (1)
      Tests  2 failed | 140 passed (142)
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged compose step to the host files (missing) when the model declares the deck under the user's own name
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged preview step to the host files (missing) when the model declares the deck under the user's own name
AssertionError: expected 'pass' to be 'repair' // Object.is equality
exit=1
=== RED D6 every turn owes the later deck
@@ -50 +50 @@ export function filesLeftToPptPreview(messages: readonly Message[]): ((file: str
-  if (marked.length === 0) return undefined;
+  return undefined;
 Test Files  1 failed (1)
      Tests  47 failed | 95 passed (142)
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the packaged preview was dispatched
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the packaged preview was dispatched and the reply names the later deck
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the user named the previewed deck
AssertionError: expected 'repair' to be 'pass' // Object.is equality
AssertionError: expected [ 'q3.pptx', 'notes.docx' ] to deeply equal [ 'notes.docx' ]
AssertionError: expected [ 'q3.pptx', 'training.pptx' ] to deeply equal [ 'training.pptx' ]
(44 more FAIL lines in the log)
exit=1
=== GREEN after restore from the backup copies
 Test Files  1 passed (1)
      Tests  142 passed (142)
exit=0
 Test Files  1 passed (1)
      Tests  8 passed (8)
exit=0
 Test Files  1 passed (1)
      Tests  142 passed (142)
exit=0
 Test Files  1 passed (1)
      Tests  8 passed (8)
exit=0
```

### A saved real failure, replayed

Run `en2-named`, one commit earlier, asked for the file name `q3-review.pptx`. The packaged command wrote the 8-slide deck, but the model had also declared `q3-review.pptx`, and the check inside the step failed the task:

```text
2026-12-26T15:12:44.024Z WARN [MessageProcessor] [DeliverableDiskCheck] deliverables not on disk, bounded repair round fed back {
  sessionId: 'session_1798297707411_b7006c8f',
  missing: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en2-named/realrun/neo/workspace/q3-review.pptx'
  ],
  items: [
    {
      kind: 'not_on_disk',
      path: '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en2-named/realrun/neo/workspace/q3-review.pptx'
    }
  ]
}
```

The saved messages of that step and the saved deck were put through the same production functions, first with the new filter removed, then with the current code:

```text
REPLAY {"messages":5,"declared":["q3-review.pptx"],"gate":"repair","missing":["q3-review.pptx"],"completion":"task_completed"}
 FAIL  tests/unit/tools/modules/replayNamed.test.ts > replays the saved compose step that failed
AssertionError: expected { gate: 'repair', …(2) } to deeply equal { gate: 'pass', missing: [], …(1) }
 Test Files  1 failed (1)
      Tests  1 failed (1)
exit=1
--- current code
 Test Files  1 passed (1)
      Tests  1 passed (1)
exit=0
```

## 真实运行

New isolated web sessions, model `xiaomi/neohorse-1.5-flash-preview`, automatic approval off. The style was picked on the card and the deck was started with the button in the reply. Nothing was typed after the first sentence.

| Run | Session | Request | Result |
|---|---|---|---|
| `zh3` | `session_1798298895753_037fb176` | Exact sentence of the ticket | Three images once, one card, button, 8-slide deck |
| `en3-named` | `session_1798298895753_1dfed196` | English, names `q3-review.pptx` | Same, and the host sentence is shown under the first reply |
| `en4-named` | `session_1798299493052_d4e0d002` | Same sentence as `en3-named` | Same result. The first turn had declared `q3-review.pptx` and was not held to it. The host sentence was not needed |

Host log of `zh3`:

```text
2026-12-26T15:28:28.357Z INFO [ToolProtocol] PPT step judged {
  step: 'PREVIEW',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: undefined
}
2026-12-26T15:28:28.699Z INFO [DeliverableDiskCheck] close-out: requested file this run → no_producing_premise {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [],
  outcome: 'no_producing_premise'
}
2026-12-26T15:29:21.694Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'image',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh3/realrun/neo/workspace/slides-531e1b9413c1/theme-samples/corporate.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh3/realrun/neo/workspace/slides-531e1b9413c1/theme-samples/minimal.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh3/realrun/neo/workspace/slides-531e1b9413c1/theme-samples/bold-editorial.png'
  ],
  outcome: 'written_this_run'
}
2026-12-26T15:29:22.763Z INFO [ForegroundWake] Foreground wake starting {
  sessionId: 'session_1798298895753_037fb176',
  taskId: 'session-work-1798298908363-swmyrg',
  status: 'completed',
  consecutive: 1
}
2026-12-26T15:30:49.348Z INFO [ToolProtocol] PPT step judged {
  step: 'COMPOSE',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: 'minimal'
}
2026-12-26T15:34:40.653Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh3/realrun/neo/workspace/slides-531e1b9413c1/slides-531e1b9413c1.pptx'
  ],
  outcome: 'written_this_run'
}
2026-12-26T15:34:41.411Z INFO [ForegroundWake] Foreground wake delivered the composed PPT {
  sessionId: 'session_1798298895753_037fb176',
  taskId: 'session-work-1798299050416-22ugpt',
  slides: 8
}
```

Host log of `en3-named`. The first reply named `q3-review.pptx` before any deck existed:

```text
2026-12-26T15:29:25.098Z INFO [ToolProtocol] PPT step judged {
  step: 'PREVIEW',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: undefined
}
2026-12-26T15:29:38.724Z INFO [DeliverableDiskCheck] close-out: requested file this run → no_producing_premise {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [],
  outcome: 'no_producing_premise'
}
2026-12-26T15:29:38.744Z INFO [PptPreviewTurn] close-out: reply names files left to the PPT preview, host note added { event: 'ppt_preview_note', files: [ 'q3-review.pptx' ] }
2026-12-26T15:34:34.370Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'image',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en3-named/realrun/neo/workspace/slides-360204c99243/theme-samples/corporate.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en3-named/realrun/neo/workspace/slides-360204c99243/theme-samples/minimal.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en3-named/realrun/neo/workspace/slides-360204c99243/theme-samples/bold-editorial.png'
  ],
  outcome: 'written_this_run'
}
2026-12-26T15:34:34.534Z INFO [ForegroundWake] Foreground wake starting {
  sessionId: 'session_1798298895753_1dfed196',
  taskId: 'session-work-1798298965133-z91smn',
  status: 'completed',
  consecutive: 1
}
2026-12-26T15:36:29.779Z INFO [ToolProtocol] PPT step judged {
  step: 'COMPOSE',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: 'minimal'
}
2026-12-26T15:36:43.580Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en3-named/realrun/neo/workspace/slides-360204c99243/slides-360204c99243.pptx'
  ],
  outcome: 'written_this_run'
}
2026-12-26T15:36:43.807Z INFO [ForegroundWake] Foreground wake delivered the composed PPT {
  sessionId: 'session_1798298895753_1dfed196',
  taskId: 'session-work-1798299389784-u3zgi9',
  slides: 8
}
```

Image and deck checks of `zh3`. The checks must fail on the changed copies and pass on the originals:

```text
===== zh3
AskUserQuestion messages in the db: 1
$ check.py images ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh3/ask-message-mutated.md
AssertionError: expected exactly three preview images in one message, got ['minimal', 'bold-editorial']
exit=1
$ check.py images ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh3/ask-message.md
PASS one assistant message: ['corporate', 'minimal', 'bold-editorial']
exit=0
$ check.py deck ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh3/fill-mutated.pptx ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh3/realrun/neo/workspace/slides-531e1b9413c1/slides.json
PASS slide 1 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q3 季度业务回顾 numbers=[]
AssertionError: slide 2: background expected FFFFFF, got ['FF0000']
exit=1
$ check.py deck ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh3/realrun/neo/workspace/slides-531e1b9413c1/slides-531e1b9413c1.pptx ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh3/realrun/neo/workspace/slides-531e1b9413c1/slides.json
PASS slide 1 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q3 季度业务回顾 numbers=[]
PASS slide 2 background=FFFFFF bar=111827 (0.12 inches, full height) title=营收回顾 numbers=[1, 2, 3]
PASS slide 3 background=FFFFFF bar=111827 (0.12 inches, full height) title=用户增长回顾 numbers=[1, 2, 3]
PASS slide 4 background=FFFFFF bar=111827 (0.12 inches, full height) title=产品进展回顾 numbers=[1, 2, 3]
PASS slide 5 background=FFFFFF bar=111827 (0.12 inches, full height) title=风险与挑战 numbers=[1, 2, 3]
PASS slide 6 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q4 计划总览 numbers=[1, 2, 3]
PASS slide 7 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q4 重点举措 numbers=[1, 2, 3]
PASS slide 8 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q4 里程碑与保障 numbers=[1, 2, 3]
exit=0
UNEXPECTED RESULTS: 0
```

`en3-named` and `en4-named` give the same result: both changed copies fail, the image message passes, and all eight slides pass with background `FFFFFF`, bar `111827` and bullets 1 to 3.

## 实际检查

| Check | Result |
|---|---|
| `pptSampleDelegation.test.ts` | 142 passed |
| `frontendSlidesMerge.test.ts` | 8 passed |
| 301 related test files | 2409 passed in 150 files and 3786 passed in 151 files, none failed |
| `eslint` on the changed files | 0 errors |
| `check-copy`, `host-chinese-error-ratchet`, `attention-budget-ratchet`, snapshot replay sync | Passed |
| `npm run build:renderer` | Exit 0 |
| Type check, full test suite | Not run here for this commit. Left to CI |

`tests/integration/session/assistantCorrelationCoverage.test.ts` hit its 30-second limit on this busy machine. With a longer limit in a temporary copy it passed 2 of 2, so CI has to confirm it.

## 已知限制

- No real run hit the new rule inside the compose step again. It is proven by the tests and by the replay above.
- The deck is delivered under the host's own name, such as `slides-531e1b9413c1.pptx`. A file name the user asks for is not used, and the reply does not say so.
- A first reply that calls the deck finished without naming any file gets no host sentence.
- In `en3-named` the model described the sample colours wrongly ("teal accent") although the host had given it the right ones. The images themselves are correct.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime
