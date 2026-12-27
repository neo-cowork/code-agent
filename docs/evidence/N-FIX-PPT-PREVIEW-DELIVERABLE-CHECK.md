# N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK

Pull request 5337, branch `mq/fix-ppt-preview-deliverable-check`. Product code and tests under check: `b22f64573812f92555db34b6cc141308961a0d73`. That is `573609e318`, the last code change of this ticket, with `origin/main` at `f2cbdf1afc` merged in. Later commits on the branch only update this file. All counts, log lines and real runs below come from that commit unless a line says otherwise.

## What changed

The two packaged PPT steps are now held to the files the host itself listed: `preview` owes three sample PNGs, `compose` owes one PPTX.

| Place | Before | Now |
|---|---|---|
| Task contract (`sessionCommandCenter.ts`, `pptSample.ts`) | Files drafted by the model | Host list, marked `hostOwned` |
| Background close-out (`backgroundRunFinish.ts`) | Files guessed from the task title and the draft | Each listed file must exist, be non-empty and be written by this run |
| Check inside the step (`deliverableDiskCheck.ts`) | Also owed any file the model declared | Owes the host list only |
| Turn that dispatched the preview (`pptPreviewTurn.ts`) | Owed the later deck, then a word list judged the reply | Does not owe the deck. If its reply names a deck or sample that is not on disk, or the user named a deck the preview may not cover, the host says so |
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

### Found after the second pre-review

The second pre-review looked at `5e4409abe2` and found one gap. The real runs made to check its fix found two more. All three have the same form: something about another file, or another call, was decided for the preview turn as a whole.

| Finding | Before | Now |
|---|---|---|
| Pre-review: the user names one deck, and the plan of the preview does not mention it. It may be the later deck or a separate one | The deck was dropped from the check without a word | The turn still does not fail, and the reply says by name that the file has not been made yet and how to ask for it |
| Run `en8-separate`: the model also started a task for `training.pptx` | The host sentence said only the samples had been started | A file another started task was given is left to that task. The host sentence speaks about the samples and their deck only |
| Run `en7-named`: the model updated its task list in the same message as the style question. A report turn refuses that call, and the refusal took the question with it | No card opened. The user got the question as plain text | The style question is the only call of its message |

Why the first one does not count as missing: in the saved run `en4-named` the user asked for `q3-review.pptx`, the plan did not mention that name, and it was the deck of the samples. The host sees the same facts as in the case from the pre-review. Failing the turn would bring back the first bug of this ticket.

### Changed tests

Fourteen rows that this branch had added in the last round now expect the host sentence instead of a repair round. Every sentence in those rows was kept, and new rows were added. One row of this branch, where the user names the previewed deck and the plan does not, now also expects the sentence that names the file. Rows of this branch that expected the model's own words beside the samples now expect the host text. No test of `main` was changed for this.

## 验收条件对照

| Item | Result | Actual check |
|---|---|---|
| ① Preview is checked against its three PNGs, not a PPTX. The three images appear in one message with one style question. A missing sample still fails | Pass | `checks the preview contract with 3, 2 and 0 PNGs` through `executeDelegateTask`, `runDeliverableDiskCheckGate` and `resolveBackgroundRunCompletion`. Three PNGs give `pass` and `task_completed`. Two or none give `repair` and `task_error`. Real runs: one message with three images (`naturalWidth` 800) and one card, live and after a reload |
| ② Compose without a PPTX still fails | Pass | `checks compose completion`: `non-zero`, `no file`, `empty` and `stale` give `task_error`. `fresh` gives `task_completed` |
| ③ Drafted files are ignored in both steps. Ordinary tasks are unchanged | Pass | Drafts with `png`, `image/png`, no outputs, `read_only`, and a false `hostOwned` all give the host list. `keeps ordinary drafted outputs but ignores the model ownership flag`. New: `holds the packaged … step to the host files` for a deck the model declares under the user's own name |
| ④ Bullets count 1, 2, 3 | Pass | `numbers three bullets in order and restarts numbering on the next slide`. Slides 2 to 8 of every real deck have `numbers=[1, 2, 3]` |
| ⑤ Reverse mutation | Pass | See 反向变异. Twenty-two changes, each red, then green after restoring |
| ⑥ Real run in a new isolated web session | Pass | `zh8` with the exact sentence of the ticket. `en9-named` in English, run just before the merge. See 真实运行 |
| ⑦ Expected gain | Pass | In one session the user sees three styles of the same slide, picks `minimal`, and gets an 8-slide PPTX in that style. The captions, the card and the confirmation name the colours found in the deck XML |

## 反向变异

Each change was made alone in its own copy of the commit, never in the working tree. One test process ran all 22 copies, then every changed file was put back from a backup and compared with the commit. Tests: `tests/unit/tools/modules/pptSampleDelegation.test.ts` and, for numbering, `tests/unit/services/skills/frontendSlidesMerge.test.ts`.

The three changes the ticket names:

```text
=== RED T1 draft contract back for packaged steps
@@ -354 +354 @@
-      requestedOutputs: pptSample ? pptSampleRequestedOutputs(pptSample) : bindRequestedOutputs(args),
+      requestedOutputs: bindRequestedOutputs(args),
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
      Tests  19 failed | 132 passed (151)
(12 more FAIL lines in the log)
exit=1
=== RED T2 item 3 file check removed
@@ -107 +107 @@
-  if (terminal.type === 'task_completed' && requestedOutputs?.hostOwned) {
+  if (false && requestedOutputs?.hostOwned) {
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks the preview contract with 2 PNGs, ignoring draft {"outputs":[{"format":"image/png","file":"ppt_samples/a.png"}]}
AssertionError: expected 'task_completed' to be 'task_error' // Object.is equality
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks the preview contract with 0 PNGs, ignoring draft {}
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks compose completion: non-zero
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > checks compose completion: no file
      Tests  8 failed | 143 passed (151)
(4 more FAIL lines in the log)
exit=1
=== RED T3 numberStartAt removed
@@ -274 +274 @@
-        bullet: { type: 'number', numberStartAt: i + 1 },
+        bullet: { type: 'number' },
@@ -15309 +15309 @@
-        bullet: { type: "number", numberStartAt: i + 1 },
+        bullet: { type: "number" },
 FAIL  tests/unit/services/skills/frontendSlidesMerge.test.ts > frontend-slides packaged merge scripts keeps the unflagged and explicit default decks byte-identical to the baseline
AssertionError: expected { …(35) } to deeply equal { …(35) }
 FAIL  tests/unit/services/skills/frontendSlidesMerge.test.ts > frontend-slides packaged merge scripts numbers three bullets in order and restarts numbering on the next slide
AssertionError: expected [ '1', '1', '1' ] to deeply equal [ '1', '2', '3' ]
      Tests  2 failed | 6 passed (8)
exit=1
```

The changes for this round. D1 puts the word list of the last round back.

```text
=== RED D1 word rule of the last round back
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the packaged preview was dispatched and the reply names the later deck
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the user named the previewed deck
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says in Chinese that the later deck is done
AssertionError: expected 'repair' to be 'pass' // Object.is equality
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says in English that the later deck is done
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says where the later deck goes, in Chinese
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', missing: [], …(1) }
      Tests  50 failed | 101 passed (151)
(45 more FAIL lines in the log)
exit=1
=== RED D2 host note removed
@@ -141 +141 @@
-  if (absent.length === 0 && unclear.length === 0) return content;
+  return content;
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the packaged preview was dispatched and the reply names the later deck
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the user named the previewed deck
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says in Chinese that the later deck is done
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says in English that the later deck is done
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', missing: [], …(1) }
      Tests  45 failed | 106 passed (151)
(41 more FAIL lines in the log)
exit=1
=== RED D3 packaged step owes model-declared files again
@@ -113 +113 @@
-  if (!contract?.hostOwned) return check;
+  return check;
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged compose step to the host files (written) when the model declares the deck under the user's own name
AssertionError: expected 'repair' to be 'pass' // Object.is equality
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged compose step to the host files (missing) when the model declares the deck under the user's own name
AssertionError: expected [ …(2) ] to deeply equal [ Array(1) ]
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged preview step to the host files (written) when the model declares the deck under the user's own name
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged preview step to the host files (missing) when the model declares the deck under the user's own name
      Tests  4 failed | 147 passed (151)
exit=1
=== RED D4 every contract drops model-declared files
@@ -113 +113 @@
-  if (!contract?.hostOwned) return check;
+  if (!contract) return check;
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged ordinary step to the host files (written) when the model declares the deck under the user's own name
AssertionError: expected 'pass' to be 'repair' // Object.is equality
      Tests  1 failed | 150 passed (151)
exit=1
=== RED D5 packaged step owes nothing in the turn
@@ -115 +115 @@
-  const missing = check.missing.filter((item) => item.kind !== 'not_on_disk' || listed.has(item.claim.resolved));
+  const missing = check.missing.filter((item) => item.kind !== 'not_on_disk');
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged compose step to the host files (missing) when the model declares the deck under the user's own name
AssertionError: expected 'pass' to be 'repair' // Object.is equality
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the packaged preview step to the host files (missing) when the model declares the deck under the user's own name
      Tests  2 failed | 149 passed (151)
exit=1
=== RED D6 every turn owes the later deck
@@ -71 +71 @@
-  if (marked.length === 0) return undefined;
+  return undefined;
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the packaged preview was dispatched
AssertionError: expected 'repair' to be 'pass' // Object.is equality
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the packaged preview was dispatched and the reply names the later deck
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when a report declared next to the preview is missing
AssertionError: expected [ 'q3.pptx', 'notes.docx' ] to deeply equal [ 'notes.docx' ]
AssertionError: expected [ 'q3.pptx', 'training.pptx' ] to deeply equal [ 'training.pptx' ]
      Tests  56 failed | 95 passed (151)
(53 more FAIL lines in the log)
exit=1
```

The changes for the three later findings. H1 to H3 are about a deck the user named, K1 is the shared batch of `en7-named`, K2 and K3 are about files of another task.

```text
=== RED H1 the user is not told about the named deck
@@ -146 +146 @@
-    ...(unclear.length > 0 ? [PPT_NAMED_DECK_NOT_MADE[locale](unclear.map((file) => `\`${file}\``).join(', '))] : []),
+
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the user named the previewed deck
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the zh UI names the one deck the user asked for (，另外现在就直接交付 training.pptx) unless the preview plan has it (): 样张在后台制作。
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', missing: [], …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the en UI names the one deck the user asked for (，另外现在就直接交付 training.pptx) unless the preview plan has it (): The samples are being made.
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the zh UI names the one deck the user asked for (，另外现在就直接交付 training.pptx) unless the preview plan has it (): `training.pptx` 已生成。
      Tests  5 failed | 146 passed (151)
(1 more FAIL lines in the log)
exit=1
=== RED H2 a named deck that is on disk is reported too
@@ -140 +140 @@
-  const unclear = turn.unclear.filter((file) => missing(file) && !made.some((path) => fileKey(path) === fileKey(file))).map((file) => basename(file));
+  const unclear = turn.unclear.filter((file) => !made.some((path) => fileKey(path) === fileKey(file))).map((file) => basename(file));
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the zh UI names the one deck the user asked for (，另外现在就直接交付 training.pptx) unless the preview plan has it (): 样张在后台制作，另一份已写好。
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', missing: [], …(1) }
      Tests  1 failed | 150 passed (151)
exit=1
=== RED H3 a deck the plan names is reported too
@@ -52 +52 @@
-    return { separate: () => false, unclear: [...named].filter(([key]) => !planned(key)).map(([key, file]) => declared.get(key) ?? file) };
+    return { separate: () => false, unclear: [...named].map(([key, file]) => declared.get(key) ?? file) };
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the zh UI names the one deck the user asked for (，成稿保存为 training.pptx) unless the preview plan has it (。成稿 training.pptx 等用户选完再做): 样张在后台制作。
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', missing: [], …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the en UI names the one deck the user asked for (，另外现在就直接交付 training.pptx，成稿保存为 q3.pptx) unless the preview plan has it (。成稿 q3.pptx 等用户选完再做): Both are running.
      Tests  2 failed | 149 passed (151)
exit=1
=== RED K1 the card shares its batch with other calls
@@ -363 +363 @@
-  return [call];
+  return toolCalls;
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered opens the card alone when the model updates its task list in the same message, as in a real run
AssertionError: expected [] to deeply equal [ 'AskUserQuestion' ]
      Tests  1 failed | 8 passed (9)
exit=1
=== RED K2 a deck another task was started for is reported too
@@ -83 +83 @@
-  const elsewhere = (file: string) => otherPlans.some((plan) => plan.toLowerCase().includes(fileKey(file)));
+  const elsewhere = (_file: string) => false;
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the en UI names the one deck the user asked for (，另外现在就直接交付 training.pptx) unless the preview plan has it (): Both jobs are running, the samples and `training.p
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', missing: [], …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the en UI names the one deck the user asked for (，另外现在就直接交付 training.pptx) unless the preview plan has it (): Both are running. `q3.pptx` follows `training.pptx
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the en UI names the one deck the user asked for (，另外现在就直接交付 training.pptx，成稿保存为 q3.pptx) unless the preview plan has it (。成稿 q3.pptx 等用户选完再做): Both are running.
AssertionError: expected { action: 'repair', …(3) } to match object { action: 'pass', missing: [], …(1) }
      Tests  3 failed | 148 passed (151)
exit=1
=== RED K3 a delegation that started no task counts
@@ -82 +82 @@
-    .filter((result) => result.metadata?.sessionTask && !dispatched.has(result.toolCallId)).map((result) => result.toolCallId)));
+    .filter((result) => !dispatched.has(result.toolCallId)).map((result) => result.toolCallId)));
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the packaged preview was dispatched and the reply names the later deck
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the user also named a separate deck
AssertionError: expected 'pass' to be 'repair' // Object.is equality
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says in Chinese that the later deck is done
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > holds the foreground turn to its declared files when the reply says in English that the later deck is done
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', missing: [], …(1) }
      Tests  41 failed | 110 passed (151)
(37 more FAIL lines in the log)
exit=1
```

The new rows on the source from before these fixes, then on the current source:

```text
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered > opens the card alone when the model updates its task list in the same message, as in a real run
AssertionError: expected [] to deeply equal [ 'AskUserQuestion' ]
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the en UI names the one deck the user asked for (，另外现在就直接交付 training.pptx) unless the preview plan has it (): Both jobs are running, the samples and `training.pptx`.
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', missing: [], …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the en UI names the one deck the user asked for (，另外现在就直接交付 training.pptx) unless the preview plan has it (): Both are running. `q3.pptx` follows `training.pptx`.
AssertionError: expected { action: 'pass', …(3) } to match object { action: 'pass', missing: [], …(1) }
 FAIL  tests/unit/tools/modules/pptSampleDelegation.test.ts > in the en UI names the one deck the user asked for (，另外现在就直接交付 training.pptx，成稿保存为 q3.pptx) unless the preview plan has it (。成稿 q3.pptx 等用户选完再做): Both are running.
AssertionError: expected { action: 'repair', …(3) } to match object { action: 'pass', missing: [], …(1) }
 Test Files  2 failed (2)
      Tests  4 failed | 156 passed (160)
--- current source
 Test Files  2 passed (2)
      Tests  160 passed (160)
```

The changes for the style descriptions, against `tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts`. It sends the wrong text recorded in `en3-named` through the settled task, the wake, `MessageProcessor.handleToolResponse` and `addAndPersistMessage`, and a correct reply as well. G1 puts the three source files from before this fix back.

```text
=== RED G1 the code before this fix
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours beside all images
AssertionError: expected 'Here are the three style options.\n\n…' to be 'The three style samples are ready. Th…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours and no image
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours in the Chinese UI
AssertionError: expected 'Here are the three style options.\n\n…' to be '三种风格的样张做好了，画的是同一页内容。\n\n**corporate**…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: correct colours beside all images
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered keeps the offer to go ahead with the recommended style in the en UI
AssertionError: expected [ 'Just go ahead' ] to deeply equal [ 'minimal' ]
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered keeps the offer to go ahead with the recommended style in the zh UI
      Tests  7 failed | 2 passed (9)
(1 more FAIL lines in the log)
exit=1
=== RED G2 task report keeps the words of the worker
@@ -968 +967,0 @@
-    if (status === 'completed') detail = pptSampleResult(task, detail) ?? detail;
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours beside all images
AssertionError: expected 'Here are the three style options.\n\n…' to be 'The three style samples are ready. Th…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours and no image
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours in the Chinese UI
AssertionError: expected 'Here are the three style options.\n\n…' to be '三种风格的样张做好了，画的是同一页内容。\n\n**corporate**…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: correct colours beside all images
      Tests  4 failed | 5 passed (9)
exit=1
=== RED G3 style card keeps the words of the model
@@ -701 +701 @@
-    const toolCalls = bindPptStyleQuestion(this.ctx.messages, ensureUniqueToolCallIds(calls, this.ctx.messages).toolCalls);
+    const toolCalls = ensureUniqueToolCallIds(calls, this.ctx.messages).toolCalls;
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours beside all images
AssertionError: expected { questions: [ { …(3) } ] } to deeply equal { questions: [ { …(4) } ] }
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours and no image
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours in the Chinese UI
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: correct colours beside all images
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered keeps the offer to go ahead with the recommended style in the en UI
AssertionError: expected [ 'Just go ahead' ] to deeply equal [ 'minimal' ]
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered keeps the offer to go ahead with the recommended style in the zh UI
AssertionError: expected [] to deeply equal [ 'minimal' ]
      Tests  7 failed | 2 passed (9)
(1 more FAIL lines in the log)
exit=1
=== RED G4 captions keep the words of the model
@@ -408 +407,0 @@
-  setText(message, samplesText(wake.samples));
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours beside all images
AssertionError: expected '![corporate](</work/Q3 report/slides-…' to be 'The three style samples are ready. Th…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours and no image
AssertionError: expected '- **corporate** — deep blue with gold…' to be 'The three style samples are ready. Th…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours in the Chinese UI
AssertionError: expected '![corporate](</work/Q3 report/slides-…' to be '三种风格的样张做好了，画的是同一页内容。\n\n**corporate**…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: correct colours beside all images
      Tests  5 failed | 4 passed (9)
(1 more FAIL lines in the log)
exit=1
=== RED G5 confirmation keeps the words of the model
@@ -426 +426 @@
-  setText(message, reply);
+  message.content = `${message.content}\n\n${reply.split('\n').at(-1)}`;
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours beside all images
AssertionError: expected 'Minimal it is — clean white with a te…' to be 'The deck will use the minimal style (…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours and no image
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours in the Chinese UI
AssertionError: expected 'Minimal it is — clean white with a te…' to be '已选定 minimal 风格（白底配深色强调），点下面的按钮就开始合成整套…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: correct colours beside all images
AssertionError: expected 'Minimal style chosen. [Build the full…' to be 'The deck will use the minimal style (…' // Object.is equality
      Tests  6 failed | 3 passed (9)
(2 more FAIL lines in the log)
exit=1
=== RED G6 every question of any turn becomes the style question
@@ -350 +350 @@
-  if (!call || !previewWake(messages)) return toolCalls;
+  if (!call) return toolCalls;
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered leaves the report and the question of any other task as the model wrote them
AssertionError: expected { questions: [ { …(4) } ] } to deeply equal { questions: [ { …(3) } ] }
      Tests  1 failed | 8 passed (9)
exit=1
=== RED G7 a caption names a colour the theme does not have
@@ -34 +34 @@
-      minimal: 'white background with a dark accent',
+      minimal: 'white background with a teal accent',
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours beside all images
AssertionError: expected 'The three style samples are ready. Th…' to be 'The three style samples are ready. Th…' // Object.is equality
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: recorded wrong colours and no image
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered from the task report to the confirmation: correct colours beside all images
 FAIL  tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts > the three packaged styles are described as they are rendered keeps the offer to go ahead with the recommended style in the en UI
AssertionError: expected { …(2) } to deeply equal { …(2) }
AssertionError: expected [ …(3) ] to deeply equal [ …(3) ]
      Tests  6 failed | 3 passed (9)
(2 more FAIL lines in the log)
exit=1
=== GREEN after restore
22 copies are identical to the commit again (diff -rq src tests resources).
green: 3 test files, one per copy
tests/unit/tools/modules/pptSampleDelegation.test.ts
      Tests  151 passed (151)
exit=0
tests/unit/services/skills/frontendSlidesMerge.test.ts
      Tests  8 passed (8)
exit=0
tests/unit/agent/messageProcessor.pptStyleQuestion.test.ts
      Tests  9 passed (9)
exit=0
UNEXPECTED RESULTS: 0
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

| Run | Commit | Session | Request | Result |
|---|---|---|---|---|
| `zh8` | `b22f645738` | `session_1798318890533_04b036f3` | Exact sentence of the ticket | Three images once, one card, button, 8-slide deck. The same after a reload |
| `zh7` | `573609e318` | `session_1798312920025_2c825d57` | Exact sentence of the ticket | Three images once, one card, button, 8-slide deck |
| `en9-named` | `573609e318` | `session_1798312933122_bd086f04` | English, names `q3-review.pptx` | Three images once, one card, button, 8-slide deck. The first reply names the file, and the host sentence after it says it is not there yet |
| `en10-separate` | `573609e318` | `session_1798313157252_621dbe3f` | English, also asks for `training.pptx` right away. Read up to the open question | Three images once, one card. The first reply says both tasks run, and the host adds nothing to it. I refused a command of the `training.pptx` task that is outside the approvals of this ticket, so that task ended as cancelled |

What the chat showed, read from the page:

```text
zh8 captions:     corporate：浅色底配蓝色强调 / minimal：白底配深色强调 / bold-editorial：深色底配琥珀色强调
zh8 card:         提问 | 风格 | 整套 PPT 用哪种风格？ | corporate | 推荐 | 浅色底配蓝色强调 | minimal | 白底配深色强调 | bold-editorial | 深色底配琥珀色强调 | 其他 | 跳过 | 提交回答
zh8 confirmation: 已选定 minimal 风格（白底配深色强调），点下面的按钮就开始合成整套 PPT。 | 用 minimal 合成整套 PPT
en9-named captions:     corporate: pale background with a blue accent / minimal: white background with a dark accent / bold-editorial: dark background with an amber accent
en9-named card:         Question | Style | Which style should the full deck use? | corporate | Recommended | pale background with a blue accent | minimal | white background with a dark accent | bold-editorial | dark background with an amber accent | Just build it (recommended style) | Uses corporate: pale background with a blue accent | Other | Skip | Submit answer
en9-named confirmation: The deck will use the minimal style (white background with a dark accent). Press the button below to start building it. | Build the full slide deck in the minimal style
```

Every text the chat showed during both runs was saved and searched for colours that the samples do not have (`gold`, `teal`, `pink`, `lime`, `grey`, `金`, `青`, `粉`, `navy`, `橙`, `紫`). `en3-named`, from before the fix, is the control. The hit in folded reasoning of `zh8` is the model's own plan from before any sample existed; the chat keeps that text closed:

```text
en3-named: 4 texts. Wrong colours in the chat: 6. In folded reasoning: 11.
   chat:  gray and a teal accent, und
   chat:  with light gray and a teal
   chat: hite with a teal accent. Bui
   chat: nd with hot pink and lime, h
   chat: ot pink and lime, high-contr
   chat: p blue with gold accents, fo
   folded:  white with teal, bold-edito
   folded:  with light gray and teal ac
zh8: 40 texts. Wrong colours in the chat: 0. In folded reasoning: 1.
   folded: , dark blue/gray, large numb
en9-named: 58 texts. Wrong colours in the chat: 0. In folded reasoning: 0.
```

Image and deck checks. The checks must fail on the changed copies and pass on the originals:

```text
===== zh8
AskUserQuestion messages in the db: 1
$ check.py images ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh8/ask-message-mutated.md
AssertionError: expected exactly three preview images in one message, got ['minimal', 'bold-editorial']
exit=1
$ check.py images ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh8/ask-message.md
PASS one assistant message: ['corporate', 'minimal', 'bold-editorial']
exit=0
$ check.py deck ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh8/fill-mutated.pptx ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh8/realrun/neo/workspace/slides-72498cc4fd2e/slides.json
PASS slide 1 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q3 业务回顾与 Q4 计划 numbers=[1, 2, 3, 4, 5]
AssertionError: slide 2: background expected FFFFFF, got ['FF0000']
exit=1
$ check.py deck ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh8/realrun/neo/workspace/slides-72498cc4fd2e/slides-72498cc4fd2e.pptx ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh8/realrun/neo/workspace/slides-72498cc4fd2e/slides.json
PASS slide 1 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q3 业务回顾与 Q4 计划 numbers=[1, 2, 3, 4, 5]
PASS slide 2 background=FFFFFF bar=111827 (0.12 inches, full height) title=营收表现 numbers=[1, 2, 3]
PASS slide 3 background=FFFFFF bar=111827 (0.12 inches, full height) title=用户增长 numbers=[1, 2, 3]
PASS slide 4 background=FFFFFF bar=111827 (0.12 inches, full height) title=产品进展 numbers=[1, 2, 3]
PASS slide 5 background=FFFFFF bar=111827 (0.12 inches, full height) title=风险与应对 numbers=[1, 2, 3]
PASS slide 6 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q4 目标与优先级 numbers=[1, 2, 3]
PASS slide 7 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q4 里程碑与节奏 numbers=[1, 2, 3]
PASS slide 8 background=FFFFFF bar=111827 (0.12 inches, full height) title=需要的决策与支持 numbers=[1, 2, 3]
exit=0
UNEXPECTED RESULTS: 0
===== en9-named
AskUserQuestion messages in the db: 1
$ check.py images ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en9-named/ask-message-mutated.md
AssertionError: expected exactly three preview images in one message, got ['minimal', 'bold-editorial']
exit=1
$ check.py images ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en9-named/ask-message.md
PASS one assistant message: ['corporate', 'minimal', 'bold-editorial']
exit=0
$ check.py deck ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en9-named/fill-mutated.pptx ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en9-named/realrun/neo/workspace/slides-ca62badc5bbf/slides.json
PASS slide 1 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q3 Business Review numbers=[]
AssertionError: slide 2: background expected FFFFFF, got ['FF0000']
exit=1
$ check.py deck ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en9-named/realrun/neo/workspace/slides-ca62badc5bbf/slides-ca62badc5bbf.pptx ~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en9-named/realrun/neo/workspace/slides-ca62badc5bbf/slides.json
PASS slide 1 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q3 Business Review numbers=[]
PASS slide 2 background=FFFFFF bar=111827 (0.12 inches, full height) title=Revenue numbers=[1, 2, 3]
PASS slide 3 background=FFFFFF bar=111827 (0.12 inches, full height) title=User Growth numbers=[1, 2, 3]
PASS slide 4 background=FFFFFF bar=111827 (0.12 inches, full height) title=Product Progress numbers=[1, 2, 3]
PASS slide 5 background=FFFFFF bar=111827 (0.12 inches, full height) title=Risks numbers=[1, 2, 3]
PASS slide 6 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q4 Objectives numbers=[1, 2, 3]
PASS slide 7 background=FFFFFF bar=111827 (0.12 inches, full height) title=Q4 Execution Plan numbers=[1, 2, 3]
PASS slide 8 background=FFFFFF bar=111827 (0.12 inches, full height) title=Decisions and Next Steps numbers=[1, 2, 3]
exit=0
UNEXPECTED RESULTS: 0
```

Runs on earlier commits of this branch. On `6db7a9648c`, one commit before `573609e318`: `zh6` with the exact sentence was complete. `en7-named` showed the three images but no card, which is the finding above. In `en8-separate` the model service answered "too many requests" and neither task finished; its first reply is the finding about `training.pptx`. Complete, with the same image and deck checks passed: `zh5` and `en6-named` on `ef5e16b4a0`; `zh4` and `en5-named` on `56d198d326`, where each caption stood below its picture; `zh3`, `en3-named` and `en4-named` on `c0859d2f14`; `zh1`, `en1` and `zh2-named` on `7ca65bf562`.

### 宿主日志原文

Host log of `zh8`:

```text
2026-12-26T21:01:50.997Z INFO [ToolProtocol] PPT step judged {
  step: 'PREVIEW',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: undefined
}
2026-12-26T21:01:51.500Z INFO [DeliverableDiskCheck] close-out: requested file this run → no_producing_premise {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [],
  outcome: 'no_producing_premise'
}
2026-12-26T21:02:18.863Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'image',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh8/realrun/neo/workspace/slides-72498cc4fd2e/theme-samples/corporate.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh8/realrun/neo/workspace/slides-72498cc4fd2e/theme-samples/minimal.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh8/realrun/neo/workspace/slides-72498cc4fd2e/theme-samples/bold-editorial.png'
  ],
  outcome: 'written_this_run'
}
2026-12-26T21:02:19.294Z INFO [ForegroundWake] Foreground wake starting {
  sessionId: 'session_1798318890533_04b036f3',
  taskId: 'session-work-1798318911001-bncusz',
  status: 'completed',
  consecutive: 1
}
2026-12-26T21:02:22.631Z INFO [PptSampleWake] PPT style question asked in the words of the host {
  toolCallId: 'call_c8bbbd49a52c4154a5b38dee',
  recommended: 'corporate',
  pickForMe: false,
  leftOut: []
}
2026-12-26T21:02:22.639Z INFO [PptSampleWake] PPT samples shown with the style question { messageId: '573c3393-5de6-4e5c-86ae-01973d2cad71' }
2026-12-26T21:02:37.526Z INFO [PptSampleWake] Style choice confirmed by the host { messageId: 'fa0d5773-bdd9-43b5-bb6e-938711dc7947' }
2026-12-26T21:02:56.426Z INFO [ToolProtocol] PPT step judged {
  step: 'COMPOSE',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: 'minimal'
}
2026-12-26T21:03:04.490Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/zh8/realrun/neo/workspace/slides-72498cc4fd2e/slides-72498cc4fd2e.pptx'
  ],
  outcome: 'written_this_run'
}
2026-12-26T21:03:05.411Z INFO [ForegroundWake] Foreground wake delivered the composed PPT {
  sessionId: 'session_1798318890533_04b036f3',
  taskId: 'session-work-1798318976432-lghoul',
  slides: 8
}
```

Host log of `en9-named`:

```text
2026-12-26T19:23:20.232Z INFO [ToolProtocol] PPT step judged {
  step: 'PREVIEW',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: undefined
}
2026-12-26T19:23:27.485Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [],
  outcome: 'written_this_run'
}
2026-12-26T19:24:10.029Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'image',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en9-named/realrun/neo/workspace/slides-ca62badc5bbf/theme-samples/corporate.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en9-named/realrun/neo/workspace/slides-ca62badc5bbf/theme-samples/minimal.png',
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en9-named/realrun/neo/workspace/slides-ca62badc5bbf/theme-samples/bold-editorial.png'
  ],
  outcome: 'written_this_run'
}
2026-12-26T19:24:10.244Z INFO [ForegroundWake] Foreground wake starting {
  sessionId: 'session_1798312933122_bd086f04',
  taskId: 'session-work-1798313000522-fd08ud',
  status: 'completed',
  consecutive: 1
}
2026-12-26T19:24:18.868Z INFO [PptSampleWake] PPT style question asked in the words of the host {
  toolCallId: 'call_750797d8b57c42f1a0970c21',
  recommended: 'corporate',
  pickForMe: true,
  leftOut: []
}
2026-12-26T19:24:18.870Z INFO [PptSampleWake] PPT samples shown with the style question { messageId: 'a2a77f45-c54a-475f-80aa-74511de7e74c' }
2026-12-26T19:24:33.124Z INFO [PptSampleWake] Style choice confirmed by the host { messageId: '0292d0a4-2667-4d05-9e82-eede360cf628' }
2026-12-26T19:24:56.411Z INFO [ToolProtocol] PPT step judged {
  step: 'COMPOSE',
  provider: 'xiaomi',
  model: 'neohorse-1.5-flash-preview',
  composeChoice: 'minimal'
}
2026-12-26T19:25:11.103Z INFO [DeliverableDiskCheck] close-out: requested file this run → written_this_run {
  event: 'deliverable_none_produced_check',
  requestedFormat: 'pptx',
  reportedFiles: [
    '~/work/out/N-FIX-PPT-PREVIEW-DELIVERABLE-CHECK/r7/en9-named/realrun/neo/workspace/slides-ca62badc5bbf/slides-ca62badc5bbf.pptx'
  ],
  outcome: 'written_this_run'
}
2026-12-26T19:25:13.698Z INFO [ForegroundWake] Foreground wake delivered the composed PPT {
  sessionId: 'session_1798312933122_bd086f04',
  taskId: 'session-work-1798313096416-sgbhvf',
  slides: 8
}
```

## 实际检查

| Check | Result |
|---|---|
| `messageProcessor.pptStyleQuestion.test.ts` | 9 passed |
| `pptSampleDelegation.test.ts` | 151 passed |
| `frontendSlidesMerge.test.ts` | 8 passed |
| 302 related test files, on `56d198d326` | 2427 passed in 151 files and 3779 passed in 151 files, none failed |
| 162 test files around the changed functions and the files `main` changed next to them | 4108 passed, 2 timed out while the machine was overloaded. Both files alone, right after: 812 passed, none failed |
| 57 test files that use the changed functions, on `573609e318` | 2173 passed, none failed |
| `eslint` on the changed files | 0 errors |
| `check-copy`, `host-chinese-error-ratchet`, `attention-budget-ratchet`, snapshot replay sync | Passed |
| `npm run build:renderer` | Exit 0 |
| Full test suite and type checks on GitHub (Swarm CI run 51983263523, precheck of `5e4409abe2`, before the three later findings and the merge) | All jobs passed. The run before it failed on one type error in the new test file, fixed in `d6faf71e0b` |
| Type check, full test suite for the last commit | Left to CI |

On an earlier commit of this round (`7ca65bf562`), `tests/integration/session/assistantCorrelationCoverage.test.ts` hit its 30-second limit on this busy machine. With a longer limit in a temporary copy it passed 2 of 2, so CI has to confirm it.

## 已知限制

- No real run hit the new rule inside the compose step again. It is proven by the tests and by the replay above.
- When the user names one deck and the plan of the preview does not, the host cannot tell which deck it is. It tells the user that the file is not there. It does not start a repair round for it.
- When another file is missing after the repair round, the reply is replaced by the list of missing files, and the sentence about the named deck is not added to that list.
- The deck is delivered under the host's own name, such as `slides-72498cc4fd2e.pptx`. A file name the user asks for is not used, and the reply does not say so.
- A first reply that calls the deck finished without naming any file gets no host sentence.
- A preview report that ends without any question card keeps the model's own text. Among the saved reports only `en7-named` did that, because its card was refused; that cause is removed.
- Other remarks the model writes beside the samples, such as "no real figures were given", are no longer shown there. The deck states that limit on its cover.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime
