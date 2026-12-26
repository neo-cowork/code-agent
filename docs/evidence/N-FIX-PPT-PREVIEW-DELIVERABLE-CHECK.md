# N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK

Pull request 5337, branch `mq/fix-ppt-preview-deliverable-check`. Product code and tests under check: `ef5e16b4a04b6deafd6db65342db453aee9d1c4c`, on top of `origin/main` at `c28f957913`. Later commits on the branch only correct two code comments, add a missing field to one test (`d6faf71e0b`) and update this file. All counts, log lines and real runs below come from that commit unless a line says otherwise.

## What changed

The two packaged PPT steps are now held to the files the host itself listed: `preview` owes three sample PNGs, `compose` owes one PPTX.

| Place | Before | Now |
|---|---|---|
| Task contract (`sessionCommandCenter.ts`, `pptSample.ts`) | Files drafted by the model | Host list, marked `hostOwned` |
| Background close-out (`backgroundRunFinish.ts`) | Files guessed from the task title and the draft | Each listed file must exist, be non-empty and be written by this run |
| Check inside the step (`deliverableDiskCheck.ts`) | Also owed any file the model declared | Owes the host list only |
| Turn that dispatched the preview (`pptPreviewTurn.ts`) | Owed the later deck, then a word list judged the reply | Does not owe the deck. If its reply names a deck or sample that is not on disk, the host adds one sentence that says what was really started |
| What the three styles look like (`pptSample.ts`, `messageProcessor.ts`, `sessionCommandCenter.ts`) | The model described pictures it cannot see, once as gold, teal and hot pink | Host text, from the colours the packaged script uses: task report, captions, style card, confirmation |
| Bullet numbers (`merge-to-pptx-hybrid.mjs` and its bundle) | Every bullet was `1.` | `1.`, `2.`, `3.`, restarting on each slide |

### Why the last round was replaced

The host knows which packaged step runs and which files it writes. Each earlier fix still let one reader work this out from text again: the task title, the drafted outputs, a filename list from the request, the text of a report, and last a growing word list that decided whether a reply calls the deck finished.

- The word list was wrong. Five plain sentences that call the deck finished went through the production check unnoticed.
- The word list was never needed. In 46 saved real turns that dispatched a preview, no reply named a `.pptx` file.
- The new sentence does not depend on wording. It is true after "the deck is done" and after "the deck comes later".

### Style descriptions

A review of the previous commit found that the English run `en3-named` told the user "teal accent" for a style that is white with a dark bar. The cause is the same as above: the host knows the colours, and the model wrote them again. The first wrong text was the report of the background task, and the next model turn repeated it although its instructions named the right colours.

The host now writes the task report, the caption over each sample, the whole style card and the sentence after the choice, in the language of the interface. It takes two things from the model: which style is recommended, and whether the card offers to go ahead with that one.

### Changed tests

Fourteen rows that this branch had added in the last round now expect the host sentence instead of a repair round. Every sentence in those rows was kept, and nine rows were added. Rows of this branch that expected the model's own words beside the samples now expect the host text. No test of `main` was changed for this.

## 验收条件对照

| Item | Result | Actual check |
|---|---|---|
| ① Preview is checked against its three PNGs, not a PPTX. The three images appear in one message with one style question. A missing sample still fails | Pass | `checks the preview contract with 3, 2 and 0 PNGs` through `executeDelegateTask`, `runDeliverableDiskCheckGate` and `resolveBackgroundRunCompletion`. Three PNGs give `pass` and `task_completed`. Two or none give `repair` and `task_error`. Real runs: one message with three images (`naturalWidth` 800) and one card, live and after a reload |
| ② Compose without a PPTX still fails | Pass | `checks compose completion`: `non-zero`, `no file`, `empty` and `stale` give `task_error`. `fresh` gives `task_completed` |
| ③ Drafted files are ignored in both steps. Ordinary tasks are unchanged | Pass | Drafts with `png`, `image/png`, no outputs, `read_only`, and a false `hostOwned` all give the host list. `keeps ordinary drafted outputs but ignores the model ownership flag`. New: `holds the packaged … step to the host files` for a deck the model declares under the user's own name |
| ④ Bullets count 1, 2, 3 | Pass | `numbers three bullets in order and restarts numbering on the next slide`. Slides 2 to 8 of every real deck have `numbers=[1, 2, 3]` |
| ⑤ Reverse mutation | Pass | See 反向变异. Sixteen changes, each red, then green after restoring |
| ⑥ Real run in a new isolated web session | Pass | `zh5` with the exact sentence of the ticket, and `en6-named` in English. See 真实运行 |
| ⑦ Expected gain | Pass | In one session the user sees three styles of the same slide, picks `minimal`, and gets an 8-slide PPTX in that style. The captions, the card and the confirmation name the colours found in the deck XML |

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
(4 more FAIL lines in the log)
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
```

The changes for the style descriptions, against `tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts`. It sends the wrong text recorded in `en3-named` through the settled task, the wake, `MessageProcessor.handleToolResponse` and `addAndPersistMessage`, and a correct reply as well. G1 puts the three source files from before this fix back.

```text
=== RED G1 the code before this fix
 Test Files  1 failed (1)
      Tests  6 failed | 2 passed (8)
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours beside all images
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours and no image
AssertionError: expected 'Here are the three style options.\n\n…' to be 'The three style samples are ready. Th…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours in the Chinese UI
AssertionError: expected 'Here are the three style options.\n\n…' to be '三种风格的样张做好了，画的是同一页内容。\n\n**corporate**…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: correct colours beside all images
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > keeps the offer to go ahead with the recommended style in the en UI
AssertionError: expected [ 'Just go ahead' ] to deeply equal [ 'minimal' ]
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > keeps the offer to go ahead with the recommended style in the zh UI
exit=1
=== RED G2 task report keeps the words of the worker
@@ -968 +967,0 @@ export class SessionCommandCenter {
-    if (status === 'completed') detail = pptSampleResult(task, detail) ?? detail;
 Test Files  1 failed (1)
      Tests  4 failed | 4 passed (8)
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours beside all images
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours and no image
AssertionError: expected 'Here are the three style options.\n\n…' to be 'The three style samples are ready. Th…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours in the Chinese UI
AssertionError: expected 'Here are the three style options.\n\n…' to be '三种风格的样张做好了，画的是同一页内容。\n\n**corporate**…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: correct colours beside all images
exit=1
=== RED G3 style card keeps the words of the model
@@ -796 +795,0 @@ export class MessageProcessor {
-    bindPptStyleQuestion(this.ctx.messages, toolCalls);
 Test Files  1 failed (1)
      Tests  6 failed | 2 passed (8)
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours beside all images
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours and no image
AssertionError: expected { questions: [ { …(3) } ] } to deeply equal { questions: [ { …(4) } ] }
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours in the Chinese UI
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: correct colours beside all images
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > keeps the offer to go ahead with the recommended style in the en UI
AssertionError: expected [ 'Just go ahead' ] to deeply equal [ 'minimal' ]
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > keeps the offer to go ahead with the recommended style in the zh UI
AssertionError: expected [] to deeply equal [ 'minimal' ]
exit=1
=== RED G4 captions keep the words of the model
@@ -404 +403,0 @@ export function showPptSamples(messages: readonly Message[], message: Message):
-  setText(message, samplesText(wake.samples));
 Test Files  1 failed (1)
      Tests  4 failed | 4 passed (8)
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours beside all images
AssertionError: expected '![corporate](</work/Q3 report/slides-…' to be 'The three style samples are ready. Th…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours and no image
AssertionError: expected '- **corporate** — deep blue with gold…' to be 'The three style samples are ready. Th…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours in the Chinese UI
AssertionError: expected '![corporate](</work/Q3 report/slides-…' to be '三种风格的样张做好了，画的是同一页内容。\n\n**corporate**…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: correct colours beside all images
exit=1
=== RED G5 confirmation keeps the words of the model
@@ -422 +422 @@ export function offerPptCompose(messages: readonly Message[], message: Message):
-  setText(message, reply);
+  message.content = `${message.content}\n\n${reply.split('\n').at(-1)}`;
 Test Files  1 failed (1)
      Tests  6 failed | 2 passed (8)
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours beside all images
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours and no image
AssertionError: expected 'Minimal it is — clean white with a te…' to be 'The deck will use the minimal style (…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours in the Chinese UI
AssertionError: expected 'Minimal it is — clean white with a te…' to be '已选定 minimal 风格（白底配深色强调），点下面的按钮就开始合成整套…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: correct colours beside all images
AssertionError: expected 'Minimal style chosen. [Build the full…' to be 'The deck will use the minimal style (…' // Object.is equality
(2 more FAIL lines in the log)
exit=1
=== RED G6 every question of any turn becomes the style question
@@ -347 +346,0 @@ export function bindPptStyleQuestion(messages: readonly Message[], toolCalls: re
-  if (!previewWake(messages)) return;
 Test Files  1 failed (1)
      Tests  1 failed | 7 passed (8)
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > leaves the report and the question of any other task as the model wrote them
AssertionError: expected { questions: [ { …(4) } ] } to deeply equal { questions: [ { …(3) } ] }
exit=1
=== RED G7 a caption names a colour the theme does not have
@@ -27 +27 @@ export const PPT_STYLE_COPY = {
-      minimal: 'white background with a dark accent',
+      minimal: 'white background with a teal accent',
 Test Files  1 failed (1)
      Tests  5 failed | 3 passed (8)
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours beside all images
AssertionError: expected 'The three style samples are ready. Th…' to be 'The three style samples are ready. Th…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: recorded wrong colours and no image
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > from the task report to the confirmation: correct colours beside all images
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > keeps the offer to go ahead with the recommended style in the en UI
AssertionError: expected { …(2) } to deeply equal { …(2) }
AssertionError: expected [ …(3) ] to deeply equal [ …(3) ]
(1 more FAIL lines in the log)
exit=1
=== GREEN after restore from the backup copies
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

The saved messages of that step and the saved deck were put through the same production functions, first with the new filter removed, then with the filter in place. This was done on `c0859d2f14`, and the files involved have not changed since:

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
| `zh5` | `session_1798304300136_488462da` | Exact sentence of the ticket | Three images once, one card, button, 8-slide deck |
| `en6-named` | `session_1798304319990_611a57e1` | English, names `q3-review.pptx` | Three images once, one card, button, 8-slide deck. After the click the model tried a command, so the host passed the deck to the background itself |

What the chat showed, read from the page:

```text
zh5 captions:     corporate：浅色底配蓝色强调 / minimal：白底配深色强调 / bold-editorial：深色底配琥珀色强调
zh5 card:         提问 | 风格 | 整套 PPT 用哪种风格？ | corporate | 推荐 | 浅色底配蓝色强调 | minimal | 白底配深色强调 | bold-editorial | 深色底配琥珀色强调 | 其他 | 跳过 | 提交回答
zh5 confirmation: 已选定 minimal 风格（白底配深色强调），点下面的按钮就开始合成整套 PPT。 | 用 minimal 合成整套 PPT
en6-named captions:     corporate: pale background with a blue accent / minimal: white background with a dark accent / bold-editorial: dark background with an amber accent
en6-named card:         Question | Style | Which style should the full deck use? | corporate | Recommended | pale background with a blue accent | minimal | white background with a dark accent | bold-editorial | dark background with an amber accent | Other | Skip | Submit answer
en6-named confirmation: The deck will use the minimal style (white background with a dark accent). Press the button below to start building it. | Build the full slide deck in the minimal style
```

Every text the chat showed during both runs was saved and searched for colours that the samples do not have (`gold`, `teal`, `pink`, `lime`, `grey`, `金`, `青`, `粉`, `navy`, `橙`, `紫`). `en3-named`, from before the fix, is the control. The two hits in folded reasoning of `zh5` are the model's own plan from before any sample existed; the chat keeps that text closed:

```text
zh4: 44 texts. Wrong colours in the chat: 0. In folded reasoning: 0.
en5-named: 29 texts. Wrong colours in the chat: 0. In folded reasoning: 0.
zh5: 40 texts. Wrong colours in the chat: 0. In folded reasoning: 2.
   folded:  (dark navy/gold), Minimal W
   folded:  Dark (dark navy/gold), Mini
en6-named: 56 texts. Wrong colours in the chat: 0. In folded reasoning: 0.
en3-named: 4 texts. Wrong colours in the chat: 6. In folded reasoning: 11.
   chat:  gray and a teal accent, und
   chat:  with light gray and a teal
   chat: hite with a teal accent. Bui
   chat: nd with hot pink and lime, h
   chat: ot pink and lime, high-contr
   chat: p blue with gold accents, fo
   folded:  white with teal, bold-edito
   folded:  with light gray and teal ac
```

Image and deck checks. The checks must fail on the changed copies and pass on the originals:

```text
===== zh5
AskUserQuestion messages in the db: 1
$ check.py images ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh5/ask-message-mutated.md
AssertionError: expected exactly three preview images in one message, got ['minimal', 'bold-editorial']
exit=1
$ check.py images ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh5/ask-message.md
PASS one assistant message: ['corporate', 'minimal', 'bold-editorial']
exit=0
$ check.py deck ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh5/fill-mutated.pptx ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh5/realrun/neo/workspace/slides-4eb7046b684d/slides.json
PASS slide 1 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q3 业务回顾与 Q4 计划 numbers=[]
AssertionError: slide 2: background expected FFFFFF, got ['FF0000']
exit=1
$ check.py deck ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh5/realrun/neo/workspace/slides-4eb7046b684d/slides-4eb7046b684d.pptx ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh5/realrun/neo/workspace/slides-4eb7046b684d/slides.json
PASS slide 1 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q3 业务回顾与 Q4 计划 numbers=[]
PASS slide 2 background=FFFFFF bar=111827 (0.12 inches, full height) title=营收表现复盘 numbers=[1, 2, 3]
PASS slide 3 background=FFFFFF bar=111827 (0.12 inches, full height) title=用户增长与留存 numbers=[1, 2, 3]
PASS slide 4 background=FFFFFF bar=111827 (0.12 inches, full height) title=产品进展回顾 numbers=[1, 2, 3]
PASS slide 5 background=FFFFFF bar=111827 (0.12 inches, full height) title=风险与应对 numbers=[1, 2, 3]
PASS slide 6 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q4 目标与优先级 numbers=[1, 2, 3]
PASS slide 7 background=FFFFFF bar=111827 (0.12 inches, full height) title=关键举措与里程碑 numbers=[1, 2, 3]
PASS slide 8 background=FFFFFF bar=111827 (0.12 inches, full height) title=资源需求与协同事项 numbers=[1, 2, 3]
exit=0
UNEXPECTED RESULTS: 0
===== en6-named
AskUserQuestion messages in the db: 1
$ check.py images ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en6-named/ask-message-mutated.md
AssertionError: expected exactly three preview images in one message, got ['minimal', 'bold-editorial']
exit=1
$ check.py images ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en6-named/ask-message.md
PASS one assistant message: ['corporate', 'minimal', 'bold-editorial']
exit=0
$ check.py deck ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en6-named/fill-mutated.pptx ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en6-named/realrun/neo/workspace/slides-15a150e0bb49/slides.json
PASS slide 1 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q3 Business Review numbers=[]
AssertionError: slide 2: background expected FFFFFF, got ['FF0000']
exit=1
$ check.py deck ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en6-named/realrun/neo/workspace/slides-15a150e0bb49/slides-15a150e0bb49.pptx ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en6-named/realrun/neo/workspace/slides-15a150e0bb49/slides.json
PASS slide 1 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q3 Business Review numbers=[]
PASS slide 2 background=FFFFFF bar=111827 (0.12 inches, full height) title=Revenue numbers=[1, 2, 3]
PASS slide 3 background=FFFFFF bar=111827 (0.12 inches, full height) title=User Growth numbers=[1, 2, 3]
PASS slide 4 background=FFFFFF bar=111827 (0.12 inches, full height) title=Product Progress numbers=[1, 2, 3]
PASS slide 5 background=FFFFFF bar=111827 (0.12 inches, full height) title=Risks numbers=[1, 2, 3]
PASS slide 6 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q3 Takeaways numbers=[1, 2, 3]
PASS slide 7 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q4 Plan numbers=[1, 2, 3]
PASS slide 8 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q4 Execution numbers=[1, 2, 3]
exit=0
UNEXPECTED RESULTS: 0
```

Runs on earlier commits of this branch, same image and deck checks passed: `zh4` and `en5-named` on `56d198d326`, where each caption stood below its picture; `zh3`, `en3-named` and `en4-named` on `c0859d2f14`; `zh1`, `en1` and `zh2-named` on `7ca65bf562`.

### 宿主日志原文

Host log of `zh5`:

```text
2026-12-26T16:58:36.189Z INFO [ToolProtocol] PPT step judged {
  step: 'PREVIEW',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: undefined
}
2026-12-26T16:58:37.462Z INFO [DeliverableDiskCheck] close-out: requested file this run → no_producing_premise {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [],
  outcome: 'no_producing_premise'
}
2026-12-26T16:59:11.962Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'image',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh5/realrun/neo/workspace/slides-4eb7046b684d/theme-samples/corporate.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh5/realrun/neo/workspace/slides-4eb7046b684d/theme-samples/minimal.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh5/realrun/neo/workspace/slides-4eb7046b684d/theme-samples/bold-editorial.png'
  ],
  outcome: 'written_this_run'
}
2026-12-26T16:59:12.841Z INFO [ForegroundWake] Foreground wake starting {
  sessionId: 'session_1798304300136_488462da',
  taskId: 'session-work-1798304316349-iuxd6q',
  status: 'completed',
  consecutive: 1
}
2026-12-26T16:59:18.180Z INFO [PptSampleWake] PPT style question asked in the words of the host {
  toolCallId: 'call_37718aa4bf064600bdafcbaf',
  recommended: 'corporate',
  pickForMe: false
}
2026-12-26T16:59:18.184Z INFO [PptSampleWake] PPT samples shown with the style question { messageId: '7968447e-df52-478a-9bf5-b06efb7141c2' }
2026-12-26T16:59:29.345Z INFO [PptSampleWake] Style choice confirmed by the host { messageId: '58399446-3bee-408c-b817-46f0e50ac47d' }
2026-12-26T16:59:46.130Z INFO [ToolProtocol] PPT step judged {
  step: 'COMPOSE',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: 'minimal'
}
2026-12-26T16:59:53.507Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh5/realrun/neo/workspace/slides-4eb7046b684d/slides-4eb7046b684d.pptx'
  ],
  outcome: 'written_this_run'
}
2026-12-26T16:59:54.189Z INFO [ForegroundWake] Foreground wake delivered the composed PPT {
  sessionId: 'session_1798304300136_488462da',
  taskId: 'session-work-1798304386137-av6a56',
  slides: 8
}
```

Host log of `en6-named`:

```text
2026-12-26T16:58:50.271Z INFO [ToolProtocol] PPT step judged {
  step: 'PREVIEW',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: undefined
}
2026-12-26T16:58:51.220Z INFO [DeliverableDiskCheck] close-out: requested file this run → no_producing_premise {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [],
  outcome: 'no_producing_premise'
}
2026-12-26T16:59:38.923Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'image',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en6-named/realrun/neo/workspace/slides-15a150e0bb49/theme-samples/corporate.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en6-named/realrun/neo/workspace/slides-15a150e0bb49/theme-samples/minimal.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en6-named/realrun/neo/workspace/slides-15a150e0bb49/theme-samples/bold-editorial.png'
  ],
  outcome: 'written_this_run'
}
2026-12-26T16:59:40.848Z INFO [ForegroundWake] Foreground wake starting {
  sessionId: 'session_1798304319990_611a57e1',
  taskId: 'session-work-1798304330277-6a14ak',
  status: 'completed',
  consecutive: 1
}
2026-12-26T16:59:45.621Z INFO [PptSampleWake] PPT style question asked in the words of the host {
  toolCallId: 'call_7f912f9628f54f18aa2d51f9',
  recommended: 'corporate',
  pickForMe: false
}
2026-12-26T16:59:45.626Z INFO [PptSampleWake] PPT samples shown with the style question { messageId: 'f764116e-502c-48b9-9220-f5de28bdf1d0' }
2026-12-26T17:00:58.614Z INFO [PptSampleWake] Style choice confirmed by the host { messageId: 'b2b8ef35-1052-4128-ac80-61e3f1d34f10' }
2026-12-26T17:01:25.321Z INFO [ForegroundDenialHandoff] PPT step judged {
  step: 'COMPOSE',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: 'minimal'
}
2026-12-26T17:01:44.449Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en6-named/realrun/neo/workspace/slides-15a150e0bb49/slides-15a150e0bb49.pptx'
  ],
  outcome: 'written_this_run'
}
2026-12-26T17:01:53.231Z INFO [ForegroundWake] Foreground wake delivered the composed PPT {
  sessionId: 'session_1798304319990_611a57e1',
  taskId: 'session-work-1798304485326-vvcmih',
  slides: 8
}
```

## 实际检查

| Check | Result |
|---|---|
| `messageProcessor.pptStyleQuestion.test.ts` | 8 passed |
| `pptSampleDelegation.test.ts` | 142 passed |
| `frontendSlidesMerge.test.ts` | 8 passed |
| 302 related test files, on `56d198d326` | 2427 passed in 151 files and 3779 passed in 151 files, none failed |
| The four test files that read the style texts, again after the last change (caption order) | 209 passed |
| `eslint` on the changed files | 0 errors |
| `check-copy`, `host-chinese-error-ratchet`, `attention-budget-ratchet`, snapshot replay sync | Passed |
| `npm run build:renderer` | Exit 0 |
| Full test suite on GitHub (Swarm CI, precheck of `6f5c635a49`) | All six test shards, the end-to-end job and the sandbox job passed. The smoke job failed on one type error in the new test file, fixed in `d6faf71e0b` |
| Type check, full test suite for the last commit | Left to CI |

On an earlier commit of this round (`7ca65bf562`), `tests/integration/session/assistantCorrelationCoverage.test.ts` hit its 30-second limit on this busy machine. With a longer limit in a temporary copy it passed 2 of 2, so CI has to confirm it.

## 已知限制

- No real run hit the new rule inside the compose step again. It is proven by the tests and by the replay above.
- The deck is delivered under the host's own name, such as `slides-531e1b9413c1.pptx`. A file name the user asks for is not used, and the reply does not say so.
- A first reply that calls the deck finished without naming any file gets no host sentence.
- A preview report that ends without any question card keeps the model's own text. None of the 56 finished preview reports saved so far did that.
- Other remarks the model writes beside the samples, such as "no real figures were given", are no longer shown there. The deck states that limit on its cover.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime
