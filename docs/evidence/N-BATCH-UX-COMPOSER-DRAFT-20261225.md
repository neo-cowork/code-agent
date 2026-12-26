# N-BATCH-UX-COMPOSER-DRAFT-20261225

The Cloud checkout lacks the fleet-console real-run harness, its recipes and fixture, and the dogfood model selection file. The numbered acceptance criteria below remain the requirements for that environment. The local Chromium runs use the repository's test server and fixtures.

## Acceptance

> ① A, real run: send "清晨读书会，请给三个主题。只在聊天里回答。" and wait. Copy the input with `cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"`, attach that copy, type "请把第二个主题缩成六个字。" and do not send. Hover the first message, go back to that prompt, choose conversation only, wait 5 s, then undo. Two passes: without a refresh, and with a refresh between rewind and undo. Text and file are still in the box or return with "Put it back in the input". Path proof: the `rewindConversation` response with its empty draft, and the stored draft value after each step.

Cloud real run blocked by missing harness. The fixture-backed Chromium case passed conversation-only rewind and undo with an unsent file and text. It reads the stored draft before and after the operation. The requested refresh pass and raw dogfood receipt remain open.

> ② B, real run: in one chat choose another chat through `@` and type "请沿用上次复盘时间。"; switch away and back, and put it back. Repeat with an output reference, and with a reference and no text. The reference chip returns each time; then send one and quote `context.sessionReferences` or `context.artifactReferences` from the request body.

Cloud real run blocked by missing harness. The draft writer test covers reference-only entries, older entries, and old entries without reference fields.

> ③ C, browser test with real key events: focus in the message box, Ctrl+F, wait 50 ms, type abc. The find box holds abc and the message box is unchanged. Also with no wait, and with Cmd+F. Red before the fix.

All three real keyboard cases passed in Chromium. The zero-wait cases pause browser timers around the key sequence to distinguish an immediate focus change from a timer that fires while Playwright is between keyboard commands.

> ④ D, real run with two `browser.newContext()`: A types "请给秋日登山活动想个名字" without sending; B clicks "New quick chat" and sends "帮我想一个冬季滑雪节标题，只回一个标题，不用工具。". A stays in its own blank chat with its draft; Enter in A sends only there. Quote both chat ids and the `messages` rows of both chats.

Cloud real run blocked by missing harness.

> ⑤ D, the other ways in, each with A holding a blank chat: B's first load; B on the welcome page clicking "New task"; B in an old chat clicking "New task". None lands in A's chat. Repeat the first one with two pages of the same context. Path proof: the refused claim and the following `create` request.

The boot test passed a refused claim with a stored draft. The Chromium case passed with a second page in the same browser context and a second browser context. Each observed a claim response with `data: false` before a successful create response. The fixture case also checks refresh and the first composer text. The welcome-page and old-chat New task paths remain open as dogfood runs.

> ⑥ D, no pile-up: in one window, refresh five times and click "New task" five times. Quote the number of blank `sessions` rows before and after; it does not grow after the first. After A's window is closed and its claim has expired, B may reuse that chat.

The domain route test covers renewal and reassignment after expiry. Chromium passed five refreshes and five New task clicks with zero additional create requests. The database was fresh, the first chat established one blank row, and the final read-only query returned one blank row with zero messages.

```text
('session_1798258821144_9327c02f', '新对话', 0)
```

> ⑦ E, real `ChatInput` tests with delayed uploads, plus one browser run that delays `/api/upload/temp`: an empty box while uploading ignores Enter; switching chats sends nothing there and the file is offered in the original chat; two batches in a queued edit are both saved after one Enter; moving to another queued message keeps the file out of it; a file added while the save is running stays in the box. Quote the `update` request and the `queued_inputs` row for the two-batch case.

The Chromium delayed-upload case passed. Empty Enter left the send indicator idle, the second chat received no file or send, and the original chat offered the attachment. The queued-edit suite passed delayed two-batch save, editing another message while a file uploads, and retaining a file added during save. The suite asserts the update payload and the resulting in-memory test row. A live `queued_inputs` row receipt remains open.

> ⑧ Tests for A to E through the production entries (`ChatView`, `ChatInput`, `openInitialSession`, `createSession`, the session domain route), including two claims at the same moment and drafts stored in the old format. Existing assertions stay as strict; list any changed one with its reason.

The strict session action count changed from 53 to 54 to include `claimBlankSession`. The route and shared schema changes expose that action through the existing session domain on web and desktop. The regression range is `0730d1f82..HEAD`. It covers route/schema parity, create and boot reuse, and ordinary session domain operations.

> ⑨ Reverse mutation, one per sub-item, from a backup copy: write the empty draft again; drop references from storage; restore the 50 ms delay; skip the claim; restore the single upload flag. Each turns a named test red. Paste the raw red lines, restore, show green.

Used a detached backup worktree and restored the source after testing. The browser fixture failed with the empty rewind draft write restored and with delayed Find focus restored. The focused Vitest run failed with reference storage removed, the boot claim skipped, and the single upload flag restored.

```text
Expected: "Keep the unsent revision"
Received: ""
Expected: "abc"
Received: ""
AssertionError: expected [ { text: 'older text', …(2) } ] to deeply equal [ { text: '', …(3) }, …(2) ]
AssertionError: expected "vi.fn()" to be called with arguments: [ 'domain:session', …(2) ]
AssertionError: expected "vi.fn()" to not be called at all, but actually been called 1 times
```

> ⑩ Expected gain: what the user has written, referenced or attached is never lost or sent to another chat, and find text stays out of the message; all six feedback items close in one delivery — proven by ①, ②, ④ and ⑦ on the web build with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw rows and screenshots pasted.

The requested dogfood evidence remains open. Feedback closure is unverified.

## Cloud checks

- Final renderer build: `✓ built in 29.98s`
- Design system: `✓ 设计系统门通过`
- Copy: `[check-copy] ✓ 文案门通过`
- Host copy: `[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）`
- Fast gate: `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=3a4120e5-57e5-47ae-949d-fa710f28aa00`
- Browser download: `Error: Download failed: server returned code 403 body 'Domain forbidden'.` The focused browser test uses the installed Cloud Chromium.

Additional check summaries:

- `npm run -s typecheck` exited 0 after the route and create-session type fixes.
- Changed-file ESLint exited 0.
- Focused Vitest: `Test Files  5 passed (5)`, `Tests  281 passed (281)`.
- Final lease wiring and reuse: `Test Files  7 passed (7)`, `Tests  65 passed (65)`.
- Queued-edit and cold-start rerun: `Test Files  2 passed (2)`, `Tests  58 passed (58)`.
- `tests/unit/ipc`: `Test Files  146 passed (146)`, `Tests  1565 passed | 6 skipped (1571)`.
- Initial `tests/renderer/stores`: `Test Files  1 failed | 104 passed (105)`, `Tests  1 failed | 797 passed (798)`. The failed no-duplicate fixture lacked a claim response. Its full file passed in the focused rerun.
- Final `tests/unit/host/ipc`: `Test Files  5 passed (5)`, `Tests  40 passed (40)`. The existing workspace-owner case timed out at 30 seconds under concurrent checks in the first run.
- The full components command recorded the following test failures. Aggregate counts were still pending at evidence capture. Its log is available in the local checkout at `.git/composer-draft-checks/components.log`. After waiting for deferred file reading in the queued-edit test, the queued-edit and cold-start rerun passed all 58 tests.
  ```text
  ❯ tests/renderer/components/voiceModelSettings.test.tsx (32 tests | 1 failed)
  ❯ tests/renderer/components/chatInput.queuedEditRetract.test.tsx (50 tests | 1 failed)
  ```
- Voice settings suite reruns: 32 passed on the feature branch and 32 passed on `origin/main`. The required components run had flagged one case in that suite.
- Chromium with the repository fixture server: 3 Find cases, 1 conversation rewind case, 1 delayed upload case, 1 two-window claim case, and 1 repeated-refresh and New task case passed.

## Implementation decisions

The host lease lasts 120 seconds, and the renderer renews it every 20 seconds while an open chat is blank. Session storage keeps the window identifier across a refresh, using the existing renderer ID generator for the initial value. Automatic reuse requires the host's positive response. Direct sidebar navigation remains available.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime (Cloud Chromium with fixtures)

## Rework r1 (2026-12-26)

I1 accepted. The starting PR tip was ecffc171bcc46d9620b061f4b17475597df73aeb. The fresh Cloud checkout had no additional edits. Commit db021cc34 changes the resume path in useComposerDraftPersistence. A queued edit suspends writes and clears the in-memory older list. On exit the previous composer key now supplies the unclaimed entries even if a reference, file or new text remains. The existing scheduling and switch paths retain those entries behind new content. I checked the mount, adoption, unmount, send and session-switch paths for the same omission. No changes to IPC, shared contracts, strings or queued edit entry in r1.

## 反向变异

The five original controls and raw failures are under ⑨ above. For I1 I saved the original hook as a backup, added the ChatInput test, ran against the unmodified hook, then copied the backup back before applying the fix. Command was `npx vitest run tests/renderer/components/chatInput.queuedEditRetract.test.tsx -t 'keeps the idle draft'`.

```text
 FAIL  tests/renderer/components/chatInput.queuedEditRetract.test.tsx > ChatInput queued edits > keeps the idle draft behind a reference left after a queued save
AssertionError: expected [ '' ] to deeply equal [ '', 'Continue planning' ]

- Expected
+ Received

  [
    "",
-   "Continue planning",
  ]

 Test Files  1 failed (1)
      Tests  1 failed | 50 skipped (51)
```

After the fix, `npx vitest run tests/renderer/components/chatInput.queuedEditRetract.test.tsx tests/renderer/components/chatInput.composerDraft.test.tsx` exercised the debounced write, remount and selection of the older entry. It restored both “Continue planning” and “Planning chat”. The existing late-file test also verifies the saved draft list contains the newly added file and the idle message. All prior expectations remain.

```text
 Test Files  2 passed (2)
      Tests  147 passed (147)
```

## 验收条件对照

The original verbatim criteria and receipts above still apply. For r1, the browser command below ran against the web build with installed Chromium 156 via temporary Playwright executable links and video disabled.

```sh
npm run verify:browser-runtime
npm run test:e2e:new-session -- tests/e2e/composer-shift-enter.spec.ts --grep 'routes immediate|conversation-only|delayed upload|blank chat claims|five refreshes'
```

| Item | Result and evidence |
| --- | --- |
| ① | Chromium rewind and undo with unsent text and file passed. Refresh and bilingual dogfood receipts pending. |
| ② | Composer draft tests passed for both reference kinds. I1 restored a referenced entry after queued save. Live output creation and request receipt pending. |
| ③ | Three real-key Chromium cases passed, including zero delay. |
| ④ | Two-context isolation passed with fixtures. Live sends and both database rows pending. |
| ⑤ | Separate context and same-context page passed. Store suite passed. Welcome and old-chat live paths pending. |
| ⑥ | Repeated refresh and New task passed on Playwright retry. First attempt lost a response body during navigation. Original row and expiry coverage above. |
| ⑦ | Delayed-upload Chromium case and all 51 queued-edit tests passed. See I1 for new storage assertions. Live queued row still pending. |
| ⑧ | Focused suites, store and IPC checks below. No weakened assertions. |
| ⑨ | Original five controls above plus I1 red and green here. |
| ⑩ | No dogfood closure claim. The Cloud runs use fixture data. |

## Acceptance self-check

- `npm run typecheck` exited 0. `npx eslint` on the two changed TypeScript files exited 0.
- `node scripts/check-design-system.mjs` printed `✓ 设计系统门通过`.
- `node scripts/check-copy.mjs` printed `[check-copy] ✓ 文案门通过`.
- `node scripts/host-chinese-error-ratchet.mjs` printed `[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）`.
- `npx vitest run tests/renderer/stores` printed `Test Files  105 passed (105)` and `Tests  798 passed (798)`.
- `npx vitest run tests/unit/ipc` printed `Test Files  146 passed (146)` and `Tests  1565 passed | 6 skipped (1571)`.
- Browser diagnostics exited 0. After `npm rebuild node-pty` resolved a missing native binary, `npm run test:swarm:e2e` reported `3 failed` and `11 passed (18.4m)`. Both wheel timing variants passed on the fresh run. Approval screenshot comparisons remained different by 5578 light and 5096 dark pixels. No baselines changed. An additional new-session smoke case timed out with the initialization dialog intercepting its click.
- The focused command above exited 0 with `1 flaky` and `6 passed (4.8m)`. The repeated-reload case reported `Error: page.waitForResponse: response.json: Protocol error (Network.getResponseBody): No resource with given identifier found` before passing on retry.
- `npm run gates:fast` on db021cc34 stopped at the private input check. `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=3b5819ab-ec19-49c7-8b39-1146c1063915`
- `npx vitest run tests/renderer/components --reporter=default` reported `Test Files  4 failed | 1181 passed (1185)` and `Tests  3 failed | 13886 passed | 7 skipped (13896)`. The failures were a sidebar setup timeout, a missing sales.csv button, two scroll calls instead of three, and an empty model read list. The two focused files passed here too.
- `npx vitest run tests/renderer/components/{sidebarSessionItem.cronRunStatusLine,chatInput.attachmentDedupe,chatSearchJumpLanding,teamRecordPanel}.test.tsx --maxWorkers=1` then reported `Test Files  4 passed (4)` and `Tests  71 passed (71)`.

## 任务书缺什么、我假设了什么

The rework request limits code changes to I1. I used the permitted task-specific Playwright script for the affected interaction checks. The broader screenshot comparisons and setup-dialog smoke case remain open for CI. The Cloud exception applies to the missing sibling code-agent-private-archive/eval inputs. The existing PR stays in draft. The Cloud instructions supersede mini delivery commands. Fleet-console, its recipes, fixture and the dogfood selector were unavailable. There were no live approval cards, decisions or receipts to report. No new live screenshots or database rows were obtained. Browser results apply to fixtures only.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime (fixture-backed Chromium)

## Rework r2 (2026-12-26)

Started from ed842480e7fe48062bd27c490b28711dd41dc414 on the existing PR. The numbered quotes above remain the acceptance criteria.

## 验收条件对照

### ① G1 退回、刷新与反悔

Built with npm run build:renderer and npm run build:web. Used installed Chromium with the repository web server and local E2E model. Sent 清晨读书会，请给三个主题。只在聊天里回答。 and waited for the response. Attached the workspace file 会议纪要.md and entered 请把第二个主题缩成六个字。 without sending. Hovered the prompt, selected conversation only, waited five seconds, optionally reloaded, clicked undo and used the restore action when offered. Checked both the file chip and editor text. Below are the session domain request, HTTP status and response draft, plus each raw neo.composerDraft.v1 value. False and true identify the reload option.


```text
false before {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295018467-b1d2a670","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/efa77b3b-670e-49bb-b98d-6eecf6c429df/会议纪要.md"}]}
rewindConversation {"sessionId":"session_1798295004995_1fd4b9bf","anchorUserMessageId":"00833c91-6cdd-43a5-956a-ad1345bf8439","idempotencyKey":"rewind:session_1798295004995_1fd4b9bf:00833c91-6cdd-43a5-956a-ad1345bf8439:64b1d438-7cab-4d7a-8f19-311fe60f3252"} 200 {"content":""}
false rewind {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295018467-b1d2a670","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/efa77b3b-670e-49bb-b98d-6eecf6c429df/会议纪要.md"}]}
false undo {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295018467-b1d2a670","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/efa77b3b-670e-49bb-b98d-6eecf6c429df/会议纪要.md"}]}
false restored {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295018467-b1d2a670","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/efa77b3b-670e-49bb-b98d-6eecf6c429df/会议纪要.md"}]}
true before {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295046657-0df9b631","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/ceb3008d-4022-48fa-9942-6b85a8f99f1d/会议纪要.md"}]}
rewindConversation {"sessionId":"session_1798295031969_09455aba","anchorUserMessageId":"3bf51a2f-220b-4b7d-af02-ca077dd5afbc","idempotencyKey":"rewind:session_1798295031969_09455aba:3bf51a2f-220b-4b7d-af02-ca077dd5afbc:f28747cb-f691-4120-b92e-6a347e651548"} 200 {"content":""}
true rewind {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295046657-0df9b631","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/ceb3008d-4022-48fa-9942-6b85a8f99f1d/会议纪要.md"}]}
true reload {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295046657-0df9b631","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/ceb3008d-4022-48fa-9942-6b85a8f99f1d/会议纪要.md"}]}
true undo {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295046657-0df9b631","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/ceb3008d-4022-48fa-9942-6b85a8f99f1d/会议纪要.md"}]}
true restored {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295046657-0df9b631","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/ceb3008d-4022-48fa-9942-6b85a8f99f1d/会议纪要.md"}]}
```

![rewind-false](composer-r2/rewind-false.png)

![rewind-true](composer-r2/rewind-true.png)

### ② G2 切换会话与引用恢复

POST /api/sessions bound the conversation to the isolated workspace. The local model called Write to create 复盘安排.md. The default workspace_write rule permitted this single write. No approval card appeared for it. Auto-approval settings were left unchanged. The next three conversations used the same workspace. In each I opened @, chose the history or output tab, clicked the row, switched to the source chat via the sidebar, returned and clicked 放回输入框. The run line projects sessionId and context.sessionReferences from POST /api/run. The stored lines are localStorage reads.

```text
created session_1798295111684_a2752297 proj_1e08dfbbcfd7
run {"session":"session_1798295111684_a2752297"}
receipt [{"id":"58a06eae-aa79-4716-b533-2e35d47beee0","session_id":"session_1798295111684_a2752297","role":"user","content":"请创建一份简短的复盘安排.md，写明周五下午三点复盘。"},{"id":"15eea9bb-84d4-41c1-9ced-c67c4d434cea","session_id":"session_1798295111684_a2752297","role":"assistant","content":"正在写入复盘安排。"},{"id":"028ba30a-c1c2-4ddc-bbe0-22326be5a68e","session_id":"session_1798295111684_a2752297","role":"tool","content":"[{\"toolCallId\":\"e2e-snapshot-replay-write\",\"success\":true,\"output\":\"Created file: /tmp/run8327/workspace/复盘安排.md (14 chars)\",\"duration\":1090,\"metadata\":{\"artifact\":{\"artifactId\":\"artifact_8838e00caf064045\",\"kind\":\"text\",\"role\":\"deliverable\",\"sourceTool\":\"Write\",\"createdAt\":\"2026-12-26T14:25:30.643Z\",\"sessionId\":\"session_1798295111684_a2752297\",\"name\":\"复盘安排.md\",\"path\":\"/tmp/run8327/workspace/复盘安排.md\",\"mimeType\":\"text/markdown\",\"sizeBytes\":36,\"sha256\":\"ef322fdc342fc2119152e3300f0e8e6531bb8b78014958b82a07189a98e31d9c\",\"preview\":\"# 复盘安排：周五下午三点\\n\",\"metadata\":{\"action\":\"created\",\"contentLength\":14,\"largeSingleWriteArtifact\":false}},\"outputPath\":\"/tmp/run8327/workspace/复盘安排.md\",\"largeSingleWriteArtifact\":false,\"contentLength\":14,\"digest\":\"ef322fdc342fc211\",\"writeIsolation\":{\"kind\":\"file\",\"targetPath\":\"/tmp/run8327/workspace/复盘安排.md\",\"lockKey\":\"file:/tmp/run8327/workspace/复盘安排.md\",\"waitMs\":0},\"executionStarted\":true,\"fromCache\":false,\"documentOrigin\":{\"path\":\"/tmp/run8327/workspace/复盘安排.md\",\"digest\":\"ef322fdc342fc2119152e3300f0e8e6531bb8b78014958b82a07189a98e31d9c\",\"kind\":\"derived\",\"roots\":[]}}}]"},{"id":"5a4c5569-a737-4081-9d53-5f99f9500033","session_id":"session_1798295111684_a2752297","role":"assistant","content":"好的，沿用周五下午三点。"}]
created session_1798295136657_9634183a proj_1e08dfbbcfd7
stored {"v":2,"text":"请沿用上次复盘时间。","references":{"sessions":[{"id":"session_1798295111684_a2752297","title":"读书会复盘时间"}],"artifacts":[]}}
上次输入框里还有一段内容：「请沿用上次复盘时间。」 草稿包含引用。
restored 读书会复盘时间 请沿用上次复盘时间。
run {"session":"session_1798295136657_9634183a","sessionReferences":[{"id":"session_1798295111684_a2752297","title":"读书会复盘时间"}]}
sent [{"id":"f498cf3d-b222-4817-8b08-4be0c77ffa76","session_id":"session_1798295136657_9634183a","role":"user","content":"请沿用上次复盘时间。"},{"id":"de72248b-1715-4129-ac67-c2d88fc7a3ae","session_id":"session_1798295136657_9634183a","role":"assistant","content":"好的，沿用周五下午三点。"}]
created session_1798295159734_a6ea2245 proj_1e08dfbbcfd7
stored {"v":2,"text":"请把复盘安排发给读书会。","references":{"sessions":[],"artifacts":[{"id":"file:/tmp/run8327/workspace/复盘安排.md","name":"复盘安排.md","sessionId":"session_1798295111684_a2752297","sessionTitle":"读书会复盘时间","path":"/tmp/run8327/workspace/复盘安排.md"}]}}
上次输入框里还有一段内容：「请把复盘安排发给读书会。」 草稿包含引用。
restored 复盘安排.md 请把复盘安排发给读书会。
created session_1798295174540_37eaad0c proj_1e08dfbbcfd7
stored {"v":2,"text":"","references":{"sessions":[{"id":"session_1798295111684_a2752297","title":"读书会复盘时间"}],"artifacts":[]}}
草稿包含引用。
restored 读书会复盘时间
```

![text](composer-r2/text.png)

![output](composer-r2/output.png)

![only](composer-r2/only.png)

### ④ G3 两个窗口

Two browser.newContext() calls on one web server. A held its unsent text. B used 新建快速对话 and sent first. Before Enter in A the messages query for A was empty. The test asserted one user row per chat with exactly its own prompt. Query on the read-only test database for each id was SELECT id,session_id,role,content FROM messages WHERE session_id=? ORDER BY timestamp.

```text
claimBlankSession {"sessionId":"session_1798295002003_188f7477","windowId":"3687e71e-9e93-4ff2-bdd9-5dddfce842d3","pageId":"3687e71e-9e93-4ff2-bdd9-5dddfce842d3"} 200 {"success":true,"data":false}
create {"title":"新对话","windowId":"3687e71e-9e93-4ff2-bdd9-5dddfce842d3","pageId":"3687e71e-9e93-4ff2-bdd9-5dddfce842d3","workingDirectory":null,"engine":null} 200 "session_1798295102041_fd45b11e"
  a: 'session_1798295002003_188f7477',
  b: 'session_1798295102041_fd45b11e'
run {"session":"session_1798295102041_fd45b11e"}
run {"session":"session_1798295002003_188f7477"}
[{"id":"cb160dcf-87d3-4a1a-b9d2-3d7f1b6f5a5f","session_id":"session_1798295002003_188f7477","role":"user","content":"请给秋日登山活动想个名字"},{"id":"b206f52c-8f7f-473e-94dd-dc3d8e9da34f","session_id":"session_1798295002003_188f7477","role":"assistant","content":"雪舞冬日"}]
[{"id":"2238e538-185b-4619-bef0-3d3c1a4b4b27","session_id":"session_1798295102041_fd45b11e","role":"user","content":"帮我想一个冬季滑雪节标题，只回一个标题，不用工具。"},{"id":"3670d8d3-661d-4865-bb3f-7c3326f1f83c","session_id":"session_1798295102041_fd45b11e","role":"assistant","content":"雪舞冬日"}]
```

![A-before](composer-r2/A-before.png)

![B-before](composer-r2/B-before.png)

![A-after](composer-r2/A-after.png)

![B-after](composer-r2/B-after.png)

### ⑤ G4 首次打开、欢迎页和旧对话

A held 请帮我列出秋游要带的物品。 throughout. B opened a new context, sent a message, then selected a named, message-free session to show the welcome page. A named session prevents the current untitled draft from winning the shortlist. After New task, B sent a message in the newly allocated chat, opened its earlier conversation, then clicked New task again. Below are POST /api/domain/session/claimBlankSession and create payloads followed by status and response data or id.

```text
claimBlankSession {"sessionId":"session_1798294697081_65a79f13","windowId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b","pageId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b"} 200 {"success":true,"data":false}
create {"title":"新对话","windowId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b","pageId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b","workingDirectory":null,"engine":null} 200 "session_1798294774258_3a806dab"
first session_1798294697081_65a79f13 session_1798294774258_3a806dab
run {"session":"session_1798294774258_3a806dab"}
welcome session_1798294796091_98690539 Neo
claimBlankSession {"sessionId":"session_1798294697081_65a79f13","windowId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b","pageId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b"} 200 {"success":true,"data":false}
create {"title":"新对话","windowId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b","pageId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b","workingDirectory":null,"engine":null} 200 "session_1798294801697_46625c07"
welcome session_1798294801697_46625c07
run {"session":"session_1798294801697_46625c07"}
old session_1798294774258_3a806dab Neo
claimBlankSession {"sessionId":"session_1798294697081_65a79f13","windowId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b","pageId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b"} 200 {"success":true,"data":false}
create {"title":"新对话","windowId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b","pageId":"51d3dd5c-fd6e-4081-ad13-c4c6d7e0a34b","workingDirectory":null,"engine":null} 200 "session_1798294816400_dc930ed2"
old session_1798294816400_dc930ed2
```

### ⑥ G5 关闭再开

Read-only count on a fresh server used SELECT count(*) AS blanks FROM sessions s WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.session_id=s.id). Closed the page and immediately opened another in its context five times. Each new page had a different owner ID, the same chat ID and a notice offering the original text. Finally restored 请给秋日登山活动想个名字 and checked the editor.

```text
before session_1798294593689_6c93205f [ [Object: null prototype] { blanks: 1 } ]
0 session_1798294593689_6c93205f [ [Object: null prototype] { blanks: 1 } ]
1 session_1798294593689_6c93205f [ [Object: null prototype] { blanks: 1 } ]
2 session_1798294593689_6c93205f [ [Object: null prototype] { blanks: 1 } ]
3 session_1798294593689_6c93205f [ [Object: null prototype] { blanks: 1 } ]
4 session_1798294593689_6c93205f [ [Object: null prototype] { blanks: 1 } ]
```


### ③ ⑦ ⑧ ⑨ ⑩ G6 回归范围与结果

③ and ⑦ remain as accepted in r1. Find, uploads and I1 were left unchanged. No new queued_inputs row was collected in r2. ⑧ adds the actual executeCreateSession refusal, the web route release test and the browser tests above. ⑨ adds the negative control below. ⑩ The Chinese browser runs cover writing, restoring and sending. They prove chat selection and persistence for the tested actions. The model is a fixture. Both title replies in ④ were 雪舞冬日. The fixture selects a canned reply from model context and does not reliably answer the hiking question. The user rows, their separate IDs and the before/after screenshots establish routing.

### ① ② English UI

Selected English in Appearance using Ctrl+, then repeated both rewind passes and all three reference cases. The English reference cases switched to another recent chat and back. They used the existing output from the same workspace. No additional file write was requested.


```text
lang en
false before {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295179278-b7861e75","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/efe22d03-b4bc-4b5e-bacc-1c09a715706f/会议纪要.md"}]}
rewindConversation {"sessionId":"session_1798295168106_15994a0d","anchorUserMessageId":"e302648c-0ab1-48b6-81a2-9ce779bd088e","idempotencyKey":"rewind:session_1798295168106_15994a0d:e302648c-0ab1-48b6-81a2-9ce779bd088e:52197772-826e-4e55-9cbf-a6839e50adae"} 200 {"content":""}
false rewind {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295179278-b7861e75","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/efe22d03-b4bc-4b5e-bacc-1c09a715706f/会议纪要.md"}]}
false undo {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295179278-b7861e75","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/efe22d03-b4bc-4b5e-bacc-1c09a715706f/会议纪要.md"}]}
false restored {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295179278-b7861e75","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/efe22d03-b4bc-4b5e-bacc-1c09a715706f/会议纪要.md"}]}
true before {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295202406-2667fd32","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/71ae1d4e-5d7a-4ec1-a868-314e7bbe0d3e/会议纪要.md"}]}
rewindConversation {"sessionId":"session_1798295193696_c544e43b","anchorUserMessageId":"f9136b7a-a7ee-4a74-be46-b1801901b4bc","idempotencyKey":"rewind:session_1798295193696_c544e43b:f9136b7a-a7ee-4a74-be46-b1801901b4bc:12255ad4-f2d9-43b3-9c09-3260fae92394"} 200 {"content":""}
true rewind {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295202406-2667fd32","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/71ae1d4e-5d7a-4ec1-a868-314e7bbe0d3e/会议纪要.md"}]}
true reload {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295202406-2667fd32","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/71ae1d4e-5d7a-4ec1-a868-314e7bbe0d3e/会议纪要.md"}]}
true undo {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295202406-2667fd32","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/71ae1d4e-5d7a-4ec1-a868-314e7bbe0d3e/会议纪要.md"}]}
true restored {"v":2,"text":"请把第二个主题缩成六个字。","attachments":[{"id":"att-1798295202406-2667fd32","type":"file","category":"text","name":"会议纪要.md","size":43,"mimeType":"text/markdown","data":"读书会讨论了主题和复盘时间。\n","language":"markdown","path":"/tmp/run8326/data/uploads/71ae1d4e-5d7a-4ec1-a868-314e7bbe0d3e/会议纪要.md"}]}
```


```text
lang en
stored {"v":2,"text":"请沿用上次复盘时间。","references":{"sessions":[{"id":"session_1798295111684_a2752297","title":"读书会复盘时间"}],"artifacts":[]}}
restored 读书会复盘时间 请沿用上次复盘时间。
run {"session":"session_1798295354536_eb19e495","sessionReferences":[{"id":"session_1798295111684_a2752297","title":"读书会复盘时间"}]}
sent [{"id":"d3305618-760b-4c5c-a49d-813c7c9e9bc5","session_id":"session_1798295354536_eb19e495","role":"user","content":"请沿用上次复盘时间。"},{"id":"9ba84a4a-a47f-47af-bf4c-aad9f822a5e0","session_id":"session_1798295354536_eb19e495","role":"assistant","content":"好的，沿用周五下午三点。"}]
stored {"v":2,"text":"请把复盘安排发给读书会。","references":{"sessions":[],"artifacts":[{"id":"file:/tmp/run8327/workspace/复盘安排.md","name":"复盘安排.md","sessionId":"session_1798295111684_a2752297","sessionTitle":"读书会复盘时间","path":"/tmp/run8327/workspace/复盘安排.md"}]}}
restored 复盘安排.md 请把复盘安排发给读书会。
```


```text
lang en
stored {"v":2,"text":"","references":{"sessions":[{"id":"session_1798295111684_a2752297","title":"读书会复盘时间"}],"artifacts":[]}}
restored 读书会复盘时间
```


## 同类位置 / Siblings

| Automatic entry | Claim check |
| --- | --- |
| First load, untouched blank | openInitialSession calls tryClaimBlankSession before switchSession. |
| Remembered blank, including reload | The same check precedes restore. sessionStorage retains windowId across reload. |
| Blank with stored draft | The draft candidate goes through the restore check. Refusal leaves its key alone. |
| New task on welcome, in history or on another page | executeCreateSession checks host messages then findVerifiedDraft requires a grant before reuse. |
| New quick chat | handleNewChat uses the same create path. |
| Fresh allocation after refusal, unavailable check or no candidate | The session create route claims under the same host serializer before returning the ID. |

Explicit sidebar selection stays available. Open blanks renew every 20 seconds. The authenticated pagehide POST uses the existing HTTP domain transport with keepalive. The host matches windowId and pageId together, so a late release from a refreshed document cannot release its successor's claim. Back-forward cache restoration restarts renewal. A crash or dropped exit request still relies on the 120-second expiry. Immediate reopen after such a failure can allocate another blank.

The new action requires src/shared/ipc/schemas/session.ts to accept releaseBlankSessions and src/host/ipc/domainRoutes/sessionRoutes.ts to serialize it with claim and create. Regression scope covers session schema and route parity on host and web, existing clients without a page ID, concurrent claim, expiry, stale release, and ordinary create/reuse. The exact route count changes from 54 to 55 for this action. No previous assertion was dropped. The refresh case now starts observing the claim after navigation commits so Chromium can read the new document's response body.

## 反向变异

Before production edits the new close/reopen test failed on the first reopen. Removed terminal colors from the captured Playwright lines.

```text
    Expected: "session_1798294462010_874eee01"
    Received: "session_1798294475641_974cff9a"
    tests/e2e/composer-shift-enter.spec.ts:361:1 › closing and reopening five times restores the same blank chat and draft
```

Backed up src/host/session/blankSessionClaims.ts with cp. Disabled only the matching delete, ran npx vitest run tests/unit/host/ipc/sessionRoutes.test.ts -t 'releases only claims', then restored with cp from the backup. The same assertion had failed before implementation.


```text
 FAIL  tests/unit/host/ipc/sessionRoutes.test.ts > defineSessionRoutes 表面差异 > releases only claims still owned by the exiting page
AssertionError: expected { success: true, data: false } to match object { data: true }
      Tests  1 failed | 14 skipped (15)
```

Restored full files with npx vitest run tests/unit/host/ipc/sessionRoutes.test.ts tests/renderer/stores/sessionCreate.memoryOff.test.ts tests/renderer/stores/sessionBootDraft.test.ts --testTimeout=120000

```text
 Test Files  3 passed (3)
      Tests  45 passed (45)
```


## 任务书缺什么、我假设了什么

The mini harness, dogfood selector, fixture and recipes were unavailable. Used the repository web build and isolated data directories. The meeting attachment was a local Markdown fixture. The tests read localStorage and sessionStorage without writing them. Each browser context used the server-injected token. Config showed write, execute and network auto-approval false. No external credentials were used. For the runs with model responses I used a local copy of the built server with the E2E model's replay marker selection adapted to the requested natural-language prompts. The model supplied deterministic Chinese answers and the existing replay Write call. No changes to the production model, transport, permissions, persistence or renderer were made for the fixture. The Playwright gate builds the unmodified test server.

In an earlier exploratory fixture, matching the entire model context triggered two unintended attempts against the same isolated test file. The first intended creation succeeded under workspace_write. The additional in-workspace attempt was blocked by overwrite protection. The one outside-workspace approval card asked 允许写入 复盘安排.md（工作区外）？ I denied it. The active request had timed out and the parked approval recorded the denial. There was no second successful write. The clean reference run above used a fresh server and restricted fixture Write selection to a missing output. It logged one workspace_write and no approval cards.

```text
perm-f0a2cdab-1835-426b-a530-f9335643d487 HTTP 200 {"success":true,"data":{"requestId":"perm-f0a2cdab-1835-426b-a530-f9335643d487","sessionId":"session_1798294737879_e21665b8","outcome":"unknown_request","resumed":"denied"}}
SELECT id,session_id,substr(content,1,155) FROM messages WHERE role='tool'
('8f6a167a-b7df-4db2-baf6-14f624c8f928', 'session_1798294737879_e21665b8', '[{"toolCallId":"e2e-snapshot-replay-write","success":true,"output":"Created file: /tmp/run8325/workspace/复盘安排.md (14 chars)","duration":375,"metadata":{"ar')
('486b6a0c-deb5-4c32-8d96-7342ca2eb34c:denied-tool-result:e2e-snapshot-replay-write', 'session_1798294780894_9743c7e4', '[{"toolCallId":"e2e-snapshot-replay-write","success":false,"error":"Permission denied by user. The user just declined this kind of action. Do not request a')
('f5a0dd47-fabc-448f-8884-cb78107b9b74', 'session_1798294874178_a0b29d9e', '[{"toolCallId":"e2e-snapshot-replay-write","success":false,"error":"Existing file must be read by this agent before overwrite. Use Read first to bind the l')
('16640014-c8c4-4110-8047-7b371f7eefb6', 'session_1798294780894_9743c7e4', '[{"toolCallId":"e2e-snapshot-replay-write","success":false,"error":"Tool execution timed out after 120000ms without progress","duration":121296,"metadata":')
```

## 截图自查 / Screenshot self-check

Reviewed the full windows and visible text. The fixture model identifier e2e-local-agent-model appearing in a user-facing message is a copy defect. No raw shell command, absolute path or tool invocation appears in the linked screenshots. The temporary folder name workspace is visible in the reference screens. The English text in the diagnostic badge appears on English screens only. Some Chinese screens show 系统诊断：1 项未通过. The meaning of that unrelated diagnostic was not established.

| Screenshots | Visible names and findings |
| --- | --- |
| rewind-false.png, rewind-true.png | Neo, LongCat 2.5, 会议纪要.md and e2e-local-agent-model. File and text both visible. The file appears after the text on restoration. |
| A-before.png | Neo, LongCat 2.5, Word, Excel, .docx and .xlsx in examples. Draft is visible. |
| B-before.png, A-after.png, B-after.png | Neo, LongCat 2.5 and e2e-local-agent-model. Different prompts, identical fixture answers. |
| text.png, output.png, only.png | Neo, LongCat 2.5 and workspace. Chinese notice mentions references, including when the text is empty. |
| en-rewind-false.png, en-rewind-true.png | English interface with Chinese user data, Neo, LongCat 2.5 and e2e-local-agent-model. Fixture replies reference hiking because earlier context matched its selector. |
| en-text.png, en-output.png, en-only.png | English interface, workspace and Chinese user data. Notice and restoration controls in English. |

During setup the Chinese onboarding picker displayed client names including Codex CLI and its raw version string, Claude Code, MiMo-Code, Kimi Code (ACP), WorkBuddy, Grok Build, DeepSeek Harness, Qoder Work, Comate / Zulu and Cursor CLI. The raw version is another internal detail. The denied file card displayed a temporary run folder name. No onboarding or copy changes were made in r2.

![en-rewind-false](composer-r2/en-rewind-false.png)

![en-rewind-true](composer-r2/en-rewind-true.png)

![en-text](composer-r2/en-text.png)

![en-output](composer-r2/en-output.png)

![en-only](composer-r2/en-only.png)


## Acceptance self-check

Local results are separate from CI. The first npm ci attempted a NuGet dependency and failed with EAI_AGAIN. The Cloud install recipe npm ci --ignore-scripts --replace-registry-host=always, npm run rebuild-native:system and npm rebuild node-pty succeeded. Browser diagnostics succeeded with system Chromium linked into a temporary Playwright cache. Video was disabled. The cache diagnostic reported partial Chromium bundles and missing ffmpeg.

- npm run typecheck exited 0. Changed-file npx eslint exited 0. Subsequent changes were confined to the browser test and documentation.
- node scripts/check-design-system.mjs printed ✓ 设计系统门通过
- node scripts/check-copy.mjs printed [check-copy] ✓ 文案门通过
- node scripts/host-chinese-error-ratchet.mjs printed [host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
- The initial four-file Vitest run including tests/scripts/domainRouteParity.test.ts had 183 passed and 2 failed. Parity passed. Corrected the exact route count and reran the three affected files with a longer timeout for the existing workspace lifecycle test. All 45 passed.
- The first Playwright pass reported 3 failed, 1 flaky and 1 passed. Concurrent builds caused 60s timeouts. The old refresh listener also hit Network.getResponseBody during navigation. The close test closed the fixture page needed by the geometry and axe teardown. The revised case reserves that page for the final reopen and waits for the editor before checking the session. No checks are skipped.
- npm run gates:fast stopped before running other stages. The required private answer directory code-agent-private-archive/eval is absent. CI and downstream private evaluation remain pending. No prompt version or receipt was edited. npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path resolved docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json.


```text
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=1324b502-8f9b-44fa-864c-a6669b70c069
```

The final affected browser run used installed Chromium with E2E_DISABLE_VIDEO=1 and temporary executable links. The earlier test run used the default trace settings. This run disabled trace recording and retries, and increased the CLI time budget. The automation retained all assertions, axe scans and geometry checks.

```sh
npm run verify:browser-runtime && npm run test:e2e:new-session -- tests/e2e/composer-shift-enter.spec.ts --grep 'closing and reopening|conversation-only|five refreshes|blank chat claims' --timeout=180000 --trace off --retries=0
```

```text
  ✓  1 tests/e2e/composer-shift-enter.spec.ts:253:1 › conversation-only rewind and undo leave the composer draft intact (17.2s)
  ✓  2 tests/e2e/composer-shift-enter.spec.ts:257:1 › conversation-only rewind survives reload before undo with text and file (17.7s)
  ✓  3 tests/e2e/composer-shift-enter.spec.ts:300:1 › blank chat claims isolate a second context and a second page across reload (24.0s)
  ✓  4 tests/e2e/composer-shift-enter.spec.ts:334:1 › five refreshes and five New task clicks keep one blank chat (19.6s)
  ✓  5 tests/e2e/composer-shift-enter.spec.ts:364:1 › closing and reopening five times restores the same blank chat and draft (24.3s)
  5 passed (2.7m)
Scans: 5; rules with violations: 3; violating nodes: 36.
| `button-name` | 2 |
| `color-contrast` | 29 |
| `document-title` | 5 |
```

The browser run exited 0. The three accessibility findings remain open for review. Final npx eslint tests/e2e/composer-shift-enter.spec.ts exited 0. Read-only comparison of captured JSON confirmed all 18 storage snapshots matched their respective initial value. All 14 linked screenshots exist. Configuration for the isolated output run had autoApprove.write, autoApprove.execute and autoApprove.network false. The first English attempt hit the collapsed sidebar, then the eight-row mention limit. The final reference-only selection used @ search and switched through a recent chat. Across the two English runs the text, output and reference-only chips were each restored.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime (fixture-backed Chromium)
