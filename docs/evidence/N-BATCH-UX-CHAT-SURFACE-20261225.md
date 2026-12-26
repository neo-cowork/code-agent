# N-BATCH-UX-CHAT-SURFACE-20261225

Branch `mq/batch-ux-chat-surface-20261225`, based on `0730d1f82`. The fast gate stopped at input resolution. The Cloud checkout lacks the configured or sibling private evaluation archive. The requested fleet-console runner, its two recipes, the fixture, and the dogfood model setting are also absent. No live approvals were requested or issued. Evidence below distinguishes static analysis, hermetic verification and live verification.

## Acceptance

> ① A, light theme: copy the input with `cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"` and send "请用 Read 读取 会议纪要.md，列出三条待办。". Expand the successful step. Screenshots before and after the change, with text and background colours measured in the page and a ratio of at least 4.5:1. Path proof: the `Read` call in `messages.tool_calls` and the result body rendered by `ToolDetails`.

Blocked on the fleet-console fixture, runner and model setting. No persisted `messages.tool_calls` record or live before/after screenshots were collected. In the component harness, `ToolDetails` rendered the fixture as a successful Read result. Replaying its prior classes over the light page produced RGB (82, 82, 91) on composited RGB (133, 137, 145), or **2.20:1**. The revised box measures **16.12:1**. [Prior class replay](N-BATCH-UX-CHAT-SURFACE-20261225/light-prior-class-replay.png) · [Revised light theme](N-BATCH-UX-CHAT-SURFACE-20261225/tool-surfaces-light.png)

> ② A, all four boxes (two parameter boxes, the result body, live output) in light and dark: a table of measured colours and ratios, plus screenshots, with no visible regression in dark. If live output cannot be caught in a run, render the real `LiveToolOutput` with the built theme CSS and say so.

System Chromium measured visible markup from the real `ToolDetails` and `LiveToolOutput` components with built renderer CSS. The failure row measures the actual result body of a failed browser text-entry fixture. The four boxes use the theme's surface and border tokens. Failure output uses the danger foreground and border tokens. In `ToolResultMediaDisplays.tsx`, the image and video footers both retain a fixed tinted background. The video poster area also has a fixed background. These three elements are outside the four result boxes. A browser fixture using the actual footer classes measured 1.48:1 for the image label, 1.63:1 for the video label and 1.33:1 for video information in light mode. In dark mode the measurements were 12.00:1, 10.52:1 and 3.63:1 respectively. The fixed footer tint remains an accessibility defect for those low-contrast labels.

| Box | Light foreground / background | Ratio | Dark foreground / background | Ratio |
| --- | --- | ---: | --- | ---: |
| Edit parameters | #18181B / #F4F4F5 | 16.12:1 | #F4F4F5 / #18181B | 16.12:1 |
| Read parameters | #18181B / #F4F4F5 | 16.12:1 | #F4F4F5 / #18181B | 16.12:1 |
| Result body | #18181B / #F4F4F5 | 16.12:1 | #F4F4F5 / #18181B | 16.12:1 |
| Live output | #18181B / #F4F4F5 | 16.12:1 | #F4F4F5 / #18181B | 16.12:1 |
| Failed result body | #B91C1C / #F4F4F5 | 5.89:1 | #FCA5A5 / #18181B | 9.33:1 |

The four standard borders resolve to `rgba(0, 0, 0, 0.04)` in light mode and `rgba(255, 255, 255, 0.04)` in dark mode. [Light capture](N-BATCH-UX-CHAT-SURFACE-20261225/tool-surfaces-light.png) · [Dark capture](N-BATCH-UX-CHAT-SURFACE-20261225/tool-surfaces-dark.png) · [Raw measurements](../../.reports/batch-chat/contrast-final.log)

The component fixture shows the user-provided filename. The failed browser action shows the internal selector `#sample-field` and the English state `failed` in Chinese. These are existing result-copy defects outside the contrast change. No raw command or absolute internal path was visible in the tool fixture. The surrounding real chat still needs a separate visible-text audit.

> ③ A, the automatic check: put `bg-gray-900/50` back in one box from a backup copy → red; restore → green. Paste the raw red lines.

The source regression checks all four boxes and retains the raw-error surface in its count. In a temporary checkout, restoring the fixed class in `LiveToolOutput` produced the following output.

```text
     × LiveToolOutput uses the theme surface for output boxes 52ms
AssertionError: expected 'import type { ToolCall } from \'@shar…' not to contain 'bg-gray-900/50'
```

Restoring the fix passed all 30 tests across the four mutation suites.

> ④ B: a before/after table for every changed entry in both languages, with a column stating that the promise is unchanged. Screenshots of all three groups in Chinese and English.

The table summarizes the changes by card. The English and Chinese edits retain the listed data, storage, transfer and handling policies. Browser screenshots use markup rendered by the real settings component with built renderer CSS. Visible section text was asserted before capturing. [Chinese cards](N-BATCH-UX-CHAT-SURFACE-20261225/privacy-zh.png) · [English cards](N-BATCH-UX-CHAT-SURFACE-20261225/privacy-en.png)

| Card | 中文（修改前 → 修改后） | English (before → after) | Promise unchanged |
| --- | --- | --- | --- |
| Desktop | 四条不同边界 → 各有独立权限 | four separate boundaries → handled separately | Local screenshots or chat attachments, with cloud access conditional on cloud-model participation |
| Voice | 本地/云端和日志策略 → 传送方式和记录规则 | declare local/cloud path → rules for where audio goes | Temporary audio and the same destinations for transcripts |
| Voiceprint | 特征向量、时间戳 → 192 个数字表示的声音特征、登记和识别时间 | feature vector and timestamps → voice characteristics and recognition dates | Local only, no raw audio, in-call comparisons in memory, 90-day removal, no authorization |
| Call recording | 三重上限和台账 → 三项保存上限和清理记录 | Existing plain-language terms retained | Opt-in, local only, 7 days/500 MB/10 calls, separate export opt-in |
| Channel | local-redact → 本机遮盖敏感信息 | secure storage and local redaction → protected location and sensitive details hidden on the device | Protected settings and on-device masking before chat by default |
| MCP and plugins | hook、manifest、openWorld → 自动操作、插件说明、开放网络 | hook context and open-world → information used by automatic actions and open internet | Local configuration, listed credentials and default high-risk labeling |
| Model service | configured → 是否已保存密钥 | secure storage → protected location such as Keychain | Secret storage and setting status, with cloud sending as before |
| Memory | 本地持久化、模型上下文 → 保存在本机、发送给模型 | enters model context → sent to the model | Local storage unless selected for the cloud model |
| Diagnostics | scrub 后的 raw payload → 遮盖敏感信息后的诊断详情 | scrubbed raw payload → troubleshooting details with sensitive information hidden | Local generation, masking before upload, explicit upload |
| Chat voice | size、mimeType、duration → 文件大小、音频格式、时长 | mimeType → audio format | Same logging fields, no transcript, external audio and temporary deletion |
| Voice Paste | 回落、后处理 → 本机无法转写时使用、整理文字 | post-processing → tidying up text | Local-first, Groq fallback, optional external text cleanup, no text fragments in logs |
| Desktop audio | ASR engine → 转写服务 | Native Desktop ASR engine → desktop assistant transcription service | Local-engine processing stays on device, only temporary clips, no transcript in logs |
| Channel audio | adapter、channel、duration → 外部连接的转写服务、消息来源、耗时 | ASR provider configured in the adapter → selected transcription service | Channel-specific transfer rules, temporary attachments and no transcript in logs |
| Provider keys | apiKeyConfigured → 是否已保存密钥 | apiKeyConfigured → whether a key is saved | Protected storage, Keychain or encrypted backup, full keys hidden |
| Channel credentials | password/masked、raw payload → 默认隐藏、消息详情 | password/masked and raw payloads → forms hide credentials and message details | Protected configuration, explicit copying and default masking |
| MCP startup credentials | configured/masked → 默认隐藏、只显示是否已设置 | configured/masked → hidden with status only | Local storage and masking of nested log details |
| MCP request credentials | Header value、JSON 原文 → 随请求发送的凭证、完整配置 | raw JSON → full configuration | Local storage, default masking and editing warning |
| MCP sign-in | connected、expired、reauthorize、revoke → 已连接、已过期、重新授权、撤销授权 | OAuth token store → protected area for sign-in credentials | Status and actions only, no readable tokens in ordinary settings, logs or diagnostics |
| Browser relay | token hint、脱敏 → 密钥提示、隐藏敏感信息 | redacted → hide | Local storage, hint/status only, full token managed through controlled actions |
| Crash reports | 现有文案保留 | scrubbed before upload → sensitive details removed before upload | No code, prompts or secrets in crash reports |

> ⑤ B, the word check: put one listed word back → red; restore → green. Existing privacy copy tests pass, and zh/en ids match one to one.

The check reads rendered text from `PrivacySettings` in both locales, including examples. The first run caught pre-existing English copy in the crash report description. After fixing that phrase, reintroducing `mimeType` in the English chat voice card failed the expected test. Restoring the copy passed all 30 tests across the mutation suites. The final privacy file run passed 14 tests in three files. Typed locale maps and the utility tests cover the same contract IDs in both languages.

```text
     × keeps internal terms out of rendered privacy copy (en) 102ms
AssertionError: expected 'Privacy guardOverview of permissions …' not to match /…/\s*masked|mimeType|raw payload|raw JSON|local-redact|openWorld|scrub|\bhooks?\b|auth inventory|secure storage|OAuth token store
```

> ⑥ C: open Logs without pinning it, then send two text follow-ups ("把第一条待办改写得更具体。", "再给每条待办加一个建议负责人。"). After each reply the panel is still open on Logs and shows the new turn. Path proof: record tabs, active tab and collapsed state before and after the reload that follows each reply.

Blocked on the requested dogfood environment. The reload path is exercised with the session store and a mocked load response.

> ⑦ C, unit tests through `switchSession(current, { force: true })`: an unpinned logs tab, its active state and the panel state are unchanged (red before the fix, paste it); moving to another chat drops an unpinned logs tab and carries a pinned one; a panel collapsed by the user stays collapsed.

The force-reload test exercises open and user-collapsed states. The workbench action tests exercise switching with unpinned and pinned Logs. Removing the same-chat guard produced the following failures. Restoring the guard passed all 30 tests across the mutation suites.

```text
     × keeps Logs selected on force reload (collapsed: false) 197ms
     × keeps Logs selected on force reload (collapsed: true) 54ms
AssertionError: expected { showSettings: false, …(204) } to match object { workbenchTabs: [ 'logs' ], …(3) }
```

> ⑧ D, tests: a chat with a stored owner, switch expert, run a chat sync → the box still shows the chosen expert; after an accepted send it shows the owner; after a failed send it keeps the choice. Cover each way of choosing, and a card click. Reverse mutation: restore the unconditional overwrite → red; restore the fix → green.

The explicit selection is stored separately from the owner cache. The composer routes through its shared selection action. The store test covers reload, switching away and back, and consuming the matching choice. The welcome test covers clicking a guest's wake proposal and filling the composer without consuming it. Hermetic tests cover /agent search, @ selection, the add menu, the slash-command picker and a failed inline /agent send. Each test uses the real per-chat store and checks the selected guest after sync. The ChatView tests exercise a mocked host accepting and rejecting the requested guest in the actual delivery handler. The welcome tests cover changing experts while an owner proposal is being accepted. A real host acceptance and reply signature still need end-to-end evidence. Restoring the owner overwrite of the displayed choice produced the following failure. Restoring the fix passed all 30 tests across the mutation suites.

```text
     × keeps an explicit guest across sync and chat switches until the matching send is accepted 37ms
AssertionError: expected 'owner' to be 'guest' // Object.is equality
```

> ⑨ D, real run in both directions. In 万卷's empty chat pick 持衡 from the /agent search and send "帮我看看这句合同条款有什么风险：乙方逾期一天按合同总额的 5% 支付违约金。"; in 持衡's empty chat pick 万卷 and send "写文献综述时，怎样归纳几篇论文的共识和分歧？". Before sending: box, note, title and cards agree. After: the reply signature is the chosen expert and the box shows the owner. Path proof: the request body carries `preferredAgentId` for the chosen expert, and the stored reply names the same one. Repeat once with a starter card. Capture the note in English too.

Blocked on the dogfood runner and model setting. No request or reply signature was captured. The actual note component was rendered with the bundled role names and the built theme CSS in both languages. [Chinese note](N-BATCH-UX-CHAT-SURFACE-20261225/expert-note-zh.png) · [English note](N-BATCH-UX-CHAT-SURFACE-20261225/expert-note-en.png) The guest wake-proposal action fills the draft so it does not consume the guest's proposal from the owner's chat. Quick prompts retain their regular direct-send behavior when the composer is empty.

> ⑩ Expected gain: light-theme users can read tool results, the privacy page is understandable, logs stay open during follow-ups, and users know which expert answers next; all four feedback items close in one delivery — proven by ①, ④, ⑥ and ⑨ on the web build with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw output and screenshots pasted.

Closure evidence is incomplete. The Cloud checkout cannot run the specified dogfood recipe. No branch push or PR was made because the hard gate requires a successful run.

## Visible copy outside the three privacy card groups

The lower Privacy sections still show engineering language including `Bad-case reflow`, `PII`, `Python 3.12`, and the path `~/.code-agent/.env`. The static view also shows the internal-build default in the scoring selector. These are defects in the surrounding page outside the three requested card groups. The browser relay and sign-in card labels and group introductions were simplified after visual review.

## Changed directories outside the lane

- `src/shared/i18n/` supplies the Chinese strings through the existing contracts. Regressions are checked in the renderer privacy copy utility and rendered privacy tests. Shared contract IDs and behavior are unmodified.
- `src/renderer/stores/` owns workbench tab state and per-chat expert selection. Regressions cover the store reload path, cross-chat pin behavior, guest selection and the stale owner-cache case.

## Cloud command results

```text
$ npm run build:renderer
✓ built in 51.77s

$ npm run build:renderer -- --outDir <isolated renderer output>
✓ built in 42.36s

$ npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
(exit 0)

$ npx eslint <changed TS/TSX files>
✖ 2 problems (0 errors, 2 warnings)

$ node scripts/check-design-system.mjs
✓ 设计系统门通过

$ node scripts/check-copy.mjs
[check-copy] ✓ 文案门通过

$ npx vitest run <affected files>
Test Files  9 passed (9)
     Tests  71 passed (71)

$ npx vitest run <privacy boundary and copy files after localizing examples>
Test Files  3 passed (3)
     Tests  14 passed (14)

$ npx vitest run tests/renderer/components/{useChatInputAgentCommand.test.tsx,chatInput.pendingCommand.test.ts}
Test Files  2 passed (2)
     Tests  26 passed (26)

$ npx vitest run tests/renderer/components/{inputAddMenu.capabilities,useChatInputSlashCommands}.test.tsx
Test Files  2 passed (2)
     Tests  22 passed (22)

$ npx vitest run tests/renderer/stores
Test Files  105 passed (105)
     Tests  802 passed (802)

$ npx vitest run tests/unit/security --reporter=dot
Test Files  3 failed | 44 passed (47)
     Tests  7 failed | 1144 passed | 1 skipped (1152)

$ npx vitest run <three failed security files on unchanged origin/main>
Test Files  1 failed | 2 passed (3)
     Tests  1 failed | 30 passed (31)

$ npx vitest run <same three security files on the feature branch>
Test Files  1 failed | 2 passed (3)
     Tests  1 failed | 30 passed (31)

$ npx vitest run tests/renderer/components/chatView.sessionWorkspace.test.ts
Test Files  1 passed (1)
     Tests  29 passed (29)

$ npx vitest run tests/renderer/components/newSessionWelcomeExpertRole.test.tsx
Test Files  1 passed (1)
     Tests  19 passed (19)

$ npx vitest run <mutation files> (restored)
Test Files  4 passed (4)
     Tests  30 passed (30)
```

The single typecheck and the 71-test run preceded the final copy edits and welcome proposal race guard. Focused checks were rerun after those changes. The two ESLint warnings point to existing lines in `ToolDetails.tsx`.

The first browser attempt stopped at web server startup. Rebuilding `node-pty` restored the native module. The browser retry used the installed system Chromium because the Playwright browser download was forbidden.

```text
$ npm run verify:browser-runtime && npm run test:swarm:e2e
[WebServer] Error: Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64: Error: Cannot find module './prebuilds/linux-x64//pty.node'
Error: Process from config.webServer was not able to start. Exit code: 1
```


```text
$ npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=b0ae27a4-6d3e-46e4-a27a-b211fb9cb640

$ npx playwright install chromium
Error: Download failed: server returned code 403 body 'Domain forbidden'.
Failed to install browsers
```

The security failures reported the following errors.

```text
auditLogger.test.ts
AssertionError: expected "vi.fn()" to not be called at all, but actually been called 2 times
"Audit write stream error"

commandSafety.approvalDecisionGaps.test.ts
AssertionError: expected true to be false // Object.is equality

folderTrustService.eventLoopStall.test.ts
HookTimeoutError: Hook timed out in 10000ms.
```

The same command safety assertion reproduced on unchanged `origin/main` and on the focused feature-branch retry. Audit logging and folder trust passed in both focused runs. The batch changes renderer code and shared display copy.

The system Chromium retry ran the affected long-chat and workbench specs. Both workbench tests passed. Two long-chat variants failed.

```text
Test timeout of 120000ms exceeded.
Error: expect(received).toBe(expected) // Object.is equality
Expected: true
Received: false
- Timeout 15000ms exceeded while waiting on the predicate
```

```text
Error: expect(received).toBeNull()
Received: "DIV"

2 failed
5 passed (15.9m)
```

The renderer utils directory run had one browser-runtime failure. The isolated retry used a workspace-local launcher link to the installed system Chromium and passed the failing test. The downloaded Playwright Chromium cache remained unavailable.

```text
$ npx vitest run tests/renderer/utils --reporter=dot
Test Files  1 failed | 160 passed (161)
     Tests  1 failed | 1932 passed (1933)
Error: browserType.launch: Executable doesn't exist at ~/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell

$ PLAYWRIGHT_BROWSERS_PATH=<workspace Chromium launcher> npx vitest run tests/renderer/utils/offlineReload.browser.test.ts
Test Files  1 passed (1)
     Tests  1 passed (1)
```

The two failed long-chat cases passed when run alone on unchanged `origin/main` with the same system Chromium. Both also passed in the focused feature-branch retry. The components directory run finished with eight browser files blocked by the missing Playwright executable and two assertions run against earlier source while the branch was being edited. A first system Chromium retry for eight browser-dependent component files recorded four hook timeouts and three test timeouts; one file passed. The timed-out files were then rerun with one worker and identical timeout limits. The security failure and missing private inputs already block a PR under the mandatory gate.

```text
$ npx vitest run tests/renderer/components --reporter=dot
Test Files  10 failed | 1176 passed (1186)
     Tests  3 failed | 13878 passed | 21 skipped (13902)
Error: browserType.launch: Executable doesn't exist at ~/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell

newSessionWelcomeExpertRole.test.tsx
AssertionError: expected "vi.fn()" to be called with arguments: [ 'Accepted owner prompt' ]
Number of calls: 0

privacySettings.boundaryCopy.test.tsx
AssertionError: expected '<div class="space-y-6"><header><h3 cl…' to contain 'MCP 服务的登录授权'
```

Both feature assertions passed on the final tree along with the composer chip assertions.

```text
$ npx vitest run tests/renderer/components/{newSessionWelcomeExpertRole.test.tsx,privacySettings.boundaryCopy.test.tsx,agentChip.test.tsx}
Test Files  3 passed (3)
     Tests  35 passed (35)
```



```text
$ PLAYWRIGHT_BROWSERS_PATH=<workspace Chromium launcher> npx vitest run <eight browser component files>
HookTimeoutError: Hook timed out in 30000ms.
TestTimeoutError: Test timed out in 30000ms.
TimeoutError: page.goto: Timeout 30000ms exceeded.
Test Files  7 failed | 1 passed (8)
     Tests  3 failed | 12 passed | 13 skipped (28)
```

```text
$ PLAYWRIGHT_BROWSERS_PATH=<workspace Chromium launcher> npx vitest run --maxWorkers=1 <seven timed-out browser component files>
sidebarTrailingAxis.alignment.test.tsx
HookTimeoutError: Hook timed out in 30000ms.

mediaAssetLightbox.browser.test.ts
TestTimeoutError: Test timed out in 30000ms.

messageContent.orderedListMarkerWidth.test.tsx
TestTimeoutError: Test timed out in 30000ms.

Test Files  3 failed | 4 passed (7)
     Tests  2 failed | 18 passed | 2 skipped (22)
```


```text
$ npx playwright test <two failed long-chat cases on unchanged origin/main>
2 passed (4.8m)

$ npx playwright test <same two cases on the feature branch with system Chromium>
2 passed (3.6m)

$ npx vitest run tests/renderer/components/{newSessionWelcomeExpertRole.test.tsx,toolResultSurface.test.ts}
Test Files  2 passed (2)
     Tests  21 passed (21)

$ npx vitest run tests/renderer/components/agentChip.test.tsx
Test Files  1 passed (1)
     Tests  10 passed (10)
```

证据档位：static-contract + hermetic-protocol + fault-injection. System Chromium also ran component captures and focused web checks outside the requested dogfood run.

## Rework r1 (2026-12-26)

PR #5402 started at `3570b0413151ea2d51224866ff1cbadf8e98d023`. I reproduced and accepted I1, I2 and I3. The earlier delivery status above describes the initial run. The existing PR was already a draft when r1 started.

- I1 (`b0bf3bc20`). Composer hydration and the no-selection handoff both sync without options. For the same session that call now keeps the host-synced owner and guest. Switching sessions, resetting to null and applying host metadata still take the full sync path.
- I2 (`f1e177838`). Entering a draft or space resets the owner in the same update as the session key and slot selection.
- I3 (`e4cc3c721`). When a guest is pending, conditional routing cleanup uses the existing matching-guest action. It leaves the owner cache, another chat and a newer selection intact. Unconditional session deletion still clears both maps.

## 验收条件对照

The verbatim criteria, original commands, measurements and screenshot links remain in [Acceptance](#acceptance) and [Cloud command results](#cloud-command-results). This round changed only the renderer stores and their regression tests.

| Item | Evidence and outcome |
| --- | --- |
| ① | Prior component contrast measurement only. Live Read trace and before/after run unavailable. |
| ② | Prior built CSS measurements and screenshots of the four boxes in both themes. |
| ③ | Prior fixed-background mutation failed and restored check passed. |
| ④ | Prior bilingual copy table and group screenshots. |
| ⑤ | Prior forbidden-word mutation and copy checks. |
| ⑥ | Live follow-ups unavailable. Browser workbench coverage does not establish the live reload trace. |
| ⑦ | Store suite below includes forced reload and pinned/unpinned switch coverage. |
| ⑧ | Prior selection and send tests plus the r1 store regressions below. |
| ⑨ | Prior bilingual note captures only. No live request, signature or card run. |
| ⑩ | Live acceptance remains incomplete. No dogfood permission cards or decisions in r1. |

## 反向变异

Each regression ran against the preceding implementation before its fix. The same command ran again after each change.

```text
$ npx vitest run tests/renderer/stores/appStore.activeAgent.test.ts
I1
 FAIL  tests/renderer/stores/appStore.activeAgent.test.ts > appStore activeAgentId per-session > retains the owner and guest when the composer hydrates after session sync
AssertionError: expected { showSettings: false, …(204) } to match object { activeAgentOwnerId: 'owner', …(1) }
-   "activeAgentId": "guest",
-   "activeAgentOwnerId": "owner",
+   "activeAgentId": "owner",
+   "activeAgentOwnerId": null,
      Tests  1 failed | 13 passed (14)
      Tests  14 passed (14)
I2
 FAIL  tests/renderer/stores/appStore.activeAgent.test.ts > appStore activeAgentId per-session > drops the chat owner on entering draft
 FAIL  tests/renderer/stores/appStore.activeAgent.test.ts > appStore activeAgentId per-session > drops the chat owner on entering space:project
AssertionError: expected { showSettings: false, …(204) } to match object { activeAgentSessionKey: null, …(2) }
-   "activeAgentOwnerId": null,
+   "activeAgentOwnerId": "owner",
      Tests  2 failed | 14 passed (16)
      Tests  16 passed (16)
I3
 FAIL  tests/renderer/stores/appStore.activeAgent.test.ts > appStore activeAgentId per-session > clears only the matching background guest on routing degradation
AssertionError: expected 'guest' to be 'owner' // Object.is equality
Expected: "owner"
Received: "guest"
      Tests  1 failed | 16 passed (17)
      Tests  17 passed (17)
```

For a combined negative control I copied both pre-fix store backups over the implementations, repeated the same test command, restored the fixed backups and checked for a clean source diff.

```text
      Tests  4 failed | 13 passed (17)
      Tests  17 passed (17)
```

## Acceptance self-check

```text
$ npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
(exit 0)
$ npx eslint src/renderer/stores/{activeAgentActions,composerStore}.ts tests/renderer/stores/appStore.activeAgent.test.ts
(exit 0, no diagnostics)
$ node scripts/check-design-system.mjs
✓ 设计系统门通过
$ node scripts/check-copy.mjs
[check-copy] ✓ 文案门通过
$ npx vitest run tests/renderer/stores/appStore.activeAgent.test.ts tests/renderer/stores/composerStore.test.ts tests/renderer/utils/routingDegradation.test.ts
 Test Files  3 passed (3)
      Tests  38 passed (38)
$ npx vitest run tests/renderer/stores --maxWorkers=2
 Test Files  105 passed (105)
      Tests  806 passed (806)
$ npm run verify:browser-runtime && npm run test:swarm:e2e
      5578 pixels (ratio 0.01 of all image pixels) are different.
      5096 pixels (ratio 0.01 of all image pixels) are different.
  2 failed
  1 flaky
  11 passed (9.7m)
$ npm run test:e2e:new-session -- --output=<isolated-output>
    Locator: locator('[data-slash-command-popover]').locator('[data-slash-command-id="new"]')
    Error: element(s) not found
  1 failed
  4 passed (2.3m)
$ npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/composer-popover-short-viewport.spec.ts:173 --output=<isolated-output>
{"step":"agent-command-popover","popover":{"x":64,"y":143.375,"width":766,"height":240},"boundaryTop":89}
{"step":"agent-mention-popover","popover":{"x":64,"y":345.375,"width":766,"height":38},"boundaryTop":89}
  1 passed (1.5m)
$ npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=a597c303-f9b9-4ae2-a761-cad5c7f46931
```

The focused expert test opened both popovers and hit-tested the first option. The full Swarm command returned nonzero. The workbench empty-state test passed on its configured retry. Both approval screenshots differed from their checked-in CI images. The accessibility report counted 303 violating nodes across 14 scans. No baseline was changed.

I unpacked `git archive 3570b0413` in an isolated directory and repeated `npm run test:e2e:new-session -- --retries=0`. Both builds opened the picker but failed the same missing `new` locator at `tests/e2e/new-session.e2e.spec.ts:95` (4 passed, 1 failed each). The empty picker exposed command names such as `/create-role` and English category labels such as `automation`. I recorded these as existing copy defects outside the three store fixes. The synthetic approval card shows a raw command by design in `tests/e2e/visual-shotbase.spec.ts:226`. No command was approved or executed through the card.

For the screenshot comparison I ran `npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/visual-shotbase.spec.ts --retries=0` on the original tip. The first dark control timed out waiting for the app shell, so I repeated it alone with `-g dark`.

Both pairs of actual PNGs were byte-identical (`cmp` exit 0). These are the SHA-256 values on both builds.

```text
9bba8349e553d869461d1a7cdcc276091215ff96cb3795dc695934c4778200b3  dangerous-command-approval-light-actual.png
20955681adf4ef4083a966ffa0c6b76e1814d6643f5f9bc30ea0959de7a50748  dangerous-command-approval-dark-actual.png
```

The dedicated workbench rerun passed without retries.

```text
$ npm run test:e2e:workbench-overview -- --output=<isolated-output>
  2 passed (1.1m)
```

The affected expert and workbench browser cases passed. I classified the approval screenshots and empty-picker assertion as pre-existing based on the controls above. The full browser suites still need downstream review.

证据档位：static-contract + hermetic-protocol + fault-injection. Browser tests used the built Web app and local fixtures.

## 任务书缺什么、我假设了什么

- I treated a same-session sync without options as composer hydration. The session store and creation paths pass an options object, even when the host has no metadata. A new host response still takes precedence over cached identity.
- The renderer stores own the affected state. Regression scope covers the composer, active expert cache, routing cleanup and store directory. No shared contract, host routing, translation, baseline or permission changes in r1. Earlier full utils, components and security results above remain historical, including their failures.
- The first install stopped at `getaddrinfo EAI_AGAIN api.nuget.org` in the ONNX installer. Used the Cloud bootstrap `npm ci --ignore-scripts --replace-registry-host=always`, `npm run rebuild-native:system` and `npm rebuild node-pty` with cached Node headers. Playwright used temporary launcher links to system Chromium 156 with video disabled. The diagnostic reported a partial bundled cache and missing bundled ffmpeg.
- The private evaluation archive was unavailable via `NEO_EVAL_ANSWERS_DIR` or the sibling archive paths checked by `src/host/testing/answerSide.ts`. The fast gate stopped at input resolution. Its later checks remain unverified. The Cloud delivery instructions replace mini-only commands. No live model, private fixture, or mini runner was used. The PR stays in draft for downstream checks.
