# N-BATCH-UX-PROJECT-MEMORY-20261225

Cloud branch based on `origin/main` at `0730d1f82`. Renderer changes cover failed chat turns, sidebar session badges and project counts, project settings folder selection and saves, and memory add, list, and detail. The project service already validates canonical paths and identities, so the folder fix uses its existing save contract and expands project settings shorthand at the folder-trust IPC boundary. Regression range includes both browser and desktop picker call sites, project save, chat resend, outbox restoration, and memory use and editing. `MemoryTab.tsx` is outside this change.

The isolated dogfood launcher, recipes, attachment fixture, and current model marker are absent in this Linux Cloud checkout. The requested dogfood sessions could not be started. There were no approval cards in a dogfood run because no such run started.

## 验收条件对照

> ① A, web build: create a project on a test folder in the isolated workspace, delete the folder and create a new one with the same name, then send "把这周的进展整理成三条" and click "确认并重发". Reload and reopen the chat: the sentence 项目文件夹“<name>”已被替换，请重新选择并确认。 and "重新选择文件夹" are there without another click. The red dot and the count beside the project match those before the reload. Path proof: the confirm response with `identity_changed` and the outbox value before and after.

Dogfood run blocked.

> ② A: two failed messages in one chat, one plain and one with an attachment (`cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"`, attach that copy). After a reload both keep the reason and the button, and the attachment is still there.

Dogfood run blocked.

> ③ A: choose the folder again and confirm. The message goes out with its original `clientMessageId`, its outbox entry is gone, and another reload shows no old notice or dot. Quote the request body and the `messages` row. `source_missing` still sets no badge.

Dogfood run blocked. The focused trust tests checked original client ID reuse and confirmed that `source_missing` leaves the derived sidebar status idle in both languages.

> ④ A, regression test: confirmation returns `identity_changed`, the page state is loaded anew, and the card text, the button and the session's error state are present.

Regression added in `turnCard.projectTrustSendFailure.recovery.test.tsx`.

> ⑤ B, web build: with a replaced main folder, type the same path in "添加文件夹". One row, "已确认信任", still the main folder with its access. Save succeeds, reopening shows one row, and "确认并重发" in the old chat no longer says the folder was replaced. Repeat with a trailing slash, with `~`, and with a link to the folder.

Dogfood run blocked.

> ⑥ B: adding a healthy listed folder again adds no row and changes neither role nor access. Component test: a replaced main folder plus the same path gives one row, main role, trusted, and no repeated path in the save request.

The component regression covers adding an alias for the blocked main folder. The repaired draft retains the original source ID, role and access, so project save does not treat the repair as source removal.

> ⑦ C, tests on a real SQLite database with more than 1000 rows: importing a bundle with the unchanged oldest entry previews `same-content` and leaves the row count unchanged; a changed version previews `update` or `conflict` and changes the original row. Repeat with a `db:` id and a candidate.

Regression added in `proposeProjectMemory.realSqlite.test.ts` using 1,004 SQLite records.

> ⑧ C: edit and archive entries beyond 500 and beyond 1000, by entry id and by memory id; neither "Memory entry not found" nor "Memory record not found" appears.

The 1,004-row regression includes edits and archives by both forms of ID.

> ⑨ D, unit tests: a project entry without a path is not packed for a request without a folder nor for another project's request; the fallback block and a rebuilt `INDEX.md` leave it out; after binding, it is packed only for that project. Create and review both refuse a missing path.

Regression added in `memoryEntryRuntime.test.ts` for packing, index rebuild, create and update rejection, and binding. The SQLite suite also includes fallback exclusion, review rejection, and fallback recovery after binding.

> ⑩ D, web build: without a work folder, choose the "项目" type; saving needs a folder. Seed one old entry without a path (stop, write the file, restart): list, detail and counts agree. Then, with the memory "晨光项目的周报每周四交" bound to folder A, ask in a chat bound to folder B "晨光项目的周报哪天交？"; before binding, ask the same with the entry unbound. Quote the packed memory and index parts of the model request: the unbound entry is in neither.

Dogfood run blocked.

> ⑪ E: screenshots and visible text of the expanded diagnostics area, empty and with records, and of the import preview and the wrong-file message, in zh and en. No "Injection Trace". Restore the old title from a backup copy, paste the red test, undo it, show green.

The existing zh and en titles are `对话中用到的记忆` and `Memories used in conversations`. The title guard failed under the E mutation below and passed after restoration. The isolated Cloud web build displayed this empty diagnostics state in Chinese:

```text
对话中用到的记忆
0 条
暂无对话记忆使用记录。
```

![Chinese empty diagnostics](assets/N-BATCH-UX-PROJECT-MEMORY-20261225/zh-diagnostics-empty.png)

The preview showed `新增 · 周报格式 · 应用内记忆 · 本地还没有这条记忆`. The wrong-file message was `所选文件不是记忆备份文件`. No import was applied.

![Chinese import preview](assets/N-BATCH-UX-PROJECT-MEMORY-20261225/zh-import-preview.png)

![Chinese wrong-file message](assets/N-BATCH-UX-PROJECT-MEMORY-20261225/zh-import-wrong-file.png)

The populated panels used one controlled audit response in each isolated browser run. The row rendered as `已带上 · 记忆目录 · 对话提到相关内容 · 1 项 · 32 字符` in Chinese and `Included · Memory catalog · Mentioned in conversation · 1 item · 32 chars` in English. The empty English panel displayed `Memories used in conversations · 0 items` and `No memories used in conversations yet.`. The English preview row was `New · Weekly report format · In-app memory · New to this device` and the wrong-file message was `The selected file is not a memory backup file`. The inspected panels exposed no internal title, raw ID, command, path, or error text. Neither browser run presented an approval card. The wrong-file fixture was valid JSON with an unrelated schema. The import handler in the reserved `MemoryTab.tsx` file also forwards JSON parser errors for malformed JSON. That separate path was identified by reading the handler.

![Chinese populated diagnostics](assets/N-BATCH-UX-PROJECT-MEMORY-20261225/zh-diagnostics-fixture.png)

![English empty diagnostics](assets/N-BATCH-UX-PROJECT-MEMORY-20261225/en-diagnostics-empty.png)

![English populated diagnostics](assets/N-BATCH-UX-PROJECT-MEMORY-20261225/en-diagnostics-fixture.png)

![English import preview](assets/N-BATCH-UX-PROJECT-MEMORY-20261225/en-import-preview.png)

![English wrong-file message](assets/N-BATCH-UX-PROJECT-MEMORY-20261225/en-import-wrong-file.png)

> ⑫ Reverse mutation, one for each of A to D, from a backup copy: skip the write-back; append again; use the window lookup again; return true for an empty path. Each turns a named test red. Paste the raw red lines, restore, show green.

See the five failures and restored run under [反向变异](#反向变异).

> ⑬ Expected gain: after a reload the user still sees why a message was not sent and how to fix it, choosing a folder again never blocks saving, importing a backup adds no duplicates, and a project memory stays in its project; all six feedback items close in one delivery — proven by ①, ③, ⑤ and ⑩ on the web build with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw rows and screenshots pasted.

Dogfood proof pending.


## 反向变异

Each named test failed with the corresponding mutation in a temporary worktree. Restoring the backup copies made all five pass.

```text
 FAIL  tests/renderer/components/memoryImportCopy.test.ts > keeps internal injection/trace jargon out of Memory diagnostics copy in both languages
AssertionError: en.knowledgeMemory.injectionTraceTitle: expected 'Injection Trace' not to match /memory export|bundle|\bv2\b|mirror|m…/i
 FAIL  tests/renderer/components/projectSettingsDialog.test.tsx > ProjectSettingsDialog > repairs the blocked main folder when an alias resolves to the same path
AssertionError: expected [ <div …(2)>…(2)</div>, …(1) ] to have a length of 1 but got 2
 FAIL  tests/renderer/components/turnCard.projectTrustSendFailure.recovery.test.tsx > ProjectTrustConfirmCard rejection recovery > restores the confirmation failure and sidebar error from the outbox
AssertionError: expected '[{"sessionId":"session-a","user":{"id…' to contain 'identity_changed'
 FAIL  tests/unit/memory/memoryEntryRuntime.test.ts > memoryEntryRuntime > excludes unbound project memories from packing and the index until a folder is saved
AssertionError: expected [ Array(2) ] to not include 'unbound-project'
 FAIL  tests/unit/memory/proposeProjectMemory.realSqlite.test.ts > imports, edits, and archives SQLite memories outside the listing window
AssertionError: expected [ 'new-entry', 'new-entry', …(1) ] to deeply equal [ Array(3) ]
 Test Files  5 passed (5)
      Tests  5 passed | 72 skipped (77)
```

### Rework negative control

A local Python check read this UTF-8 document, required each requested heading once, compared the numbered quotes with ①–⑬ in order, checked eight PNG signatures and matched `^- \[x\] fault-injection$` in multiline mode. Clearing that checkbox in an in-memory copy and rereading the unchanged file produced the following output.

```text
AssertionError: missing checked fault-injection tier
PASS: 4 headings, 13 criteria, 8 PNGs, checked fault-injection tier
```

This checks the document structure locally. It does not exercise the external collector.

## Local checks

- `npx vitest run --maxWorkers=2 tests/unit/memory` → `Test Files  27 passed (27)`, `Tests  262 passed (262)`.
- `npx vitest run tests/unit/ipc` initially produced `Test Files  1 failed | 145 passed (146)` and `Tests  2 failed | 1563 passed | 6 skipped (1571)`. Both failures were in `memory.ipc.test.ts` fixtures without project bindings. Repaired the fixtures and reran that file with the two affected memory runtime files → `Test Files  3 passed (3)`, `Tests  35 passed (35)`.
- Final project settings component rerun → `Test Files  1 passed (1)`, `Tests  35 passed (35)`.
- Final trust-card, resend, and sidebar badge regression rerun → `Test Files  4 passed (4)`, `Tests  51 passed (51)`.
- Sidebar server-rendering and failed-turn restoration rerun → `Test Files  3 passed (3)`, `Tests  36 passed (36)`.
- Targeted rerun across seven files → `Test Files  7 passed (7)`, `Tests  88 passed (88)`.
- The first `npm run typecheck` found TS2322 and TS2345 in the lookup return and persisted reason types. After fixing them, the same compiler invoked directly with `node node_modules/typescript7/bin/tsc --noEmit` produced no diagnostics.
- `npm run build:renderer` → `✓ built in 48.85s`.
- `npx eslint <changed files>` → `✖ 7 problems (0 errors, 7 warnings)`. Warnings are non-null assertions in the existing agent IPC hook.
- `node scripts/check-design-system.mjs` → `✓ 设计系统门通过`.
- `node scripts/check-copy.mjs` → `[check-copy] ✓ 文案门通过`.
- `node scripts/host-chinese-error-ratchet.mjs` → `中文 error 字面量 current=146 baseline=146`.
- `node scripts/attention-budget-ratchet.mjs` → `✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`.
- `npm run acceptance:snapshot-replay:record` → `snapshot replay corpus recorded: 8 条会话 17 轮`. The recorded diffs carried the Cloud date, platform, shell, timezone and capability inventory. Restored the checked-in snapshots and ran `npm run -s check:snapshot-replay-sync` → `✓ 快照基线与模型可见行为面同步` with 0 changed snapshots.
- `npm run verify:browser-runtime && npm run test:swarm:e2e` → 14 failed. The Chromium download returned `403 body 'Domain forbidden'`, and Playwright reported `Error: browserType.launch: Executable doesn't exist` for the bundled headless shell. The installed-Chromium retry reached the app. It failed the scroll timing test twice and was stopped. The captured errors were `Test timeout of 120000ms exceeded.` and `Error: wheel must arrive while the list is still hidden for entry` (`Expected: true`, `Received: false`).
- `npm run gates:fast` → `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=56256ee5-163c-4df3-a1c1-cd78e83de183`. The private evaluation directory is absent. Push and PR are blocked by the mandatory verification gate.

- `npx vitest run --maxWorkers=2 tests/renderer/stores` → `Test Files  105 passed (105)`, `Tests  797 passed (797)`.
- `npx vitest run --maxWorkers=2 tests/renderer/components` → `Test Files  9 failed | 1176 passed (1185)`, `Tests  2 failed | 13867 passed | 21 skipped (13890)`. Eight files reported `Error: browserType.launch: Executable doesn't exist`. The ninth reported `AssertionError: expected 'idle' to be 'error'` in the sidebar assertion described below.
- The component run reported the old assertion that the task store itself must mark a trust failure as an error. The focused trust rerun now checks the derived sidebar state and passed all 51 tests.
- The ordered-list browser test also failed on untouched `origin/main` (`1 failed | 4 passed`) with `Error: browserType.launch: Executable doesn't exist` for the bundled Chromium headless shell.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime (Cloud diagnostics and import preview only)

## Acceptance self-check

PR #5394 rework from `6c495164d3994d1a9cb70900690289e517418616`. The original Markdown and eight screenshots were tracked at that tip. The results above describe the earlier implementation run.

- `npm ci` initially failed with `getaddrinfo EAI_AGAIN api.nuget.org`. The Cloud bootstrap `npm ci --ignore-scripts --replace-registry-host=always --prefer-offline` installed 1,346 packages. `npm run rebuild-native:system` printed `[rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3`.
- `npm run typecheck` exited 0 without diagnostics.
- `npx vitest run --maxWorkers=2 $(git diff --name-only 0730d1f82 HEAD -- tests) tests/renderer/components/memoryImportCopy.test.ts` covered the ten changed test files and the bilingual copy guard for ③–④, ⑥–⑨ and ⑪. The restored tests from ⑫ ran in full.

```text
 Test Files  11 passed (11)
      Tests  136 passed (136)
```

- `npm run gates:fast` stopped at input discovery. The private evaluation archive (`code-agent-private-archive/eval` or `NEO_EVAL_ANSWERS_DIR`) was unavailable. The existing PR remains a draft under the Cloud exception.

```text
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=0d1dd523-9bbd-4730-889d-c4f6896ac7d7
```

## 证据档位

- [x] static-contract
- [x] hermetic-protocol
- [x] fault-injection

The five restored mutations above cover A–E. The prior Cloud screenshots document only the diagnostics and import surfaces in ⑪. The populated diagnostics used controlled data.

## 任务书缺什么、我假设了什么

The collector reported missing or unreadable evidence without a parser trace. The tracked file lacked the four required headings and checkbox syntax. I used the tier names from `.github/PULL_REQUEST_TEMPLATE.md` and kept the prior evidence. The external collector must confirm ingestion after the push.

This revision changes only the evidence file. No UI, interaction, model inputs or test files changed, so the earlier browser and snapshot results stand with their recorded limits. The missing mini launcher, fixture and dogfood model still leave ①–③, ⑤, ⑩ and ⑬ without live proof. No new session or approval card was created.
