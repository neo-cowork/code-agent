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
