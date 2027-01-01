# N-BATCH-UX-CRON-SCHEDULE-20261225

C changes the host agent's shared prompt assembly because the Calendar connector interprets local arguments in the host timezone. The regression range covers interactive and scheduled prompt assembly, host-zone rollover, month and year boundaries, both Los Angeles DST transition days, same-day prefix stability, and request replay. The explanation for the live model's original error remains a hypothesis until the dogfood run.

The Linux workspace lacks the fleet-console recipes and the dogfood model selector. The web checks used a local renderer build, system Chromium and fresh test data. The dogfood sessions and live calendar arguments remain pending. No calendar events were read, created or modified. No calendar permission card appeared in the web checks.

> ① A, web build in zh and en: create two projects and an agent task archived to the first. The detail page shows the project's name and not its id; a task without a project has no such row. Edit it to the second project, save, reopen: detail and edit agree. Edit to "不归档", save, reopen: the row is gone. Path proof: the task's stored action in the database after each save.

The Linux web build passed the Chinese and English walkthroughs. Database rows and screenshots appear below.

> ② A: change only the name, then only the time, through the edit form; the stored `libraryProjectId` is unchanged each time.

The third browser run checked each edit through the public editor. Both SQLite saves kept the original project identifier.

> ③ A: archive the project, then (separately) use a task whose project is deleted. Both pages show understandable text, the value is still stored, and saving the name alone does not clear it. Also test loading and a failed project list.

The third browser run verified archived and deleted project labels on both screens, then saved only the task names and checked SQLite. A held and failed list request kept the detail's temporary-name copy. Component tests cover retention for both list states in the editor.

> ④ A, component tests through `CronJobDetail` and `CronJobEditor`: detail display, no row, changing the project, clearing it, unavailable project. All copy comes from `src/renderer/i18n/` with matching zh and en keys.

The archive tests exercise both public components. The unavailable and archived messages use matching keys in the shared cron copy.

> ⑤ B, unit tests: "每周五 10点半" → weekly, Friday, 10:30; "工作日 10点半" → weekdays, 10:30; "每周五 10:30" → 10:30; "每周五下午3点" → 15:00; "每周五上午10点" → 10:00.

Covered by `schedulePeriodWords.test.ts`.

> ⑥ B, counter-examples: "总结 3点 建议" gives no schedule; "每周五整理 3点建议" gives Friday and no time; "每周五整理3点建议，10点半发我" gives 10:30.

Covered by `schedulePeriodWords.test.ts`, including an explicit minute case.

> ⑦ B: the template frequency "每周五 10点半" produces cron `30 10 * * 5`, tested through a template's `generate`.

Covered through three public template generators in `cronTemplatesScheduleEnglish.test.ts`.

> ⑧ B, web build: Automations → add, type "每周五 10点半提醒我检查纸艺展物料" and leave the time alone. The form and the confirm card both show Friday 10:30, and the auto-fill hint is visible. Screenshots of both, plus the stored cron expression after confirming.

The built web UI showed Friday 10:30 in the form and confirmation. The hint named the parsed phrase and the SQLite schedule stored `30 10 * * 5`.

> ⑨ C, unit tests with a fixed clock: 2026-12-24 in America/Los_Angeles gives 后天 2026-12-26 and 大后天 2026-12-27 (Sunday); also a month end, a year end and both daylight-saving change days. Same-day bytes are identical from 00:01 to 23:58, the block rebuilds once after local midnight, and with a scheduled clock in another zone the line agrees with "Today's date".

Fixed-clock cases extend `contextBuilder.test.ts` alongside the existing midnight and byte-stability tests.

> ⑩ C, real run: with the current dogfood model (neohorse-1.5-flash-preview at drafting; confirm `resolvedModel`), send exactly "大后天我有什么安排？" in three new sessions. The reply, any background task title and the `calendar` `list_events` arguments all name today plus 3 days. Path proof per run: the `<env>` line from the model request and the `list_events` arguments from `run-N.sse` or the assistant row's `tool_calls` in `db-N.json`. Do not copy real calendar entries into the evidence; keep only dates and arguments. If a run never calls the calendar, keep its trace and run another session.

Pending. Linux does not provide the macOS native Calendar connector, and the requested dogfood model and fleet-console setup are unavailable.

> ⑪ Reverse mutation, one per part, from a backup copy: remove the detail row; drop the select value on save; restore the old `allowBare`; remove the date line. Each turns a named test red. Paste the raw red lines, restore, show green.

See verification below.

> ⑫ Expected gain: users can check and change where a task's output goes, spoken clock times no longer become 09:00, and "大后天" is no longer a day off; FB-6153, FB-6181 and FB-6158 close in one delivery — proven by ①, ⑧ and ⑩ on the web build with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw rows and screenshots pasted.

The Linux web build supplies the UI and SQLite evidence for ① and ⑧. The live model proof in ⑩ remains pending.

## Cloud verification

The first dependency install failed with `Error: getaddrinfo EAI_AGAIN api.nuget.org`. The Cloud bootstrap flags let npm install the locked dependencies. Snapshot recording initially hit `Cannot find module './prebuilds/linux-x64//pty.node'`; `npm rebuild node-pty` supplied the Linux binary. Re-recording also captured the Cloud host platform, timezone, and runtime tool catalog.

The Playwright Chromium CDN returned HTTP 403. The browser check used the Cloud system Chromium with the repository's E2E configuration and a temporary executable override. The combined web and renderer build timed out after 180 seconds, so the rerun started the independently built web and renderer artifacts.

```text
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0

npx eslint $(git diff --name-only origin/main -- '*.ts' '*.tsx')
exit 0

npx vitest run <five affected test files>
 Test Files  5 passed (5)
      Tests  195 passed (195)
✓ 设计系统门通过
[check-copy] ✓ 文案门通过
[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=0730d1f829，敏感变更 1 个，快照变更 42 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
snapshot replay passed: 8 条会话 17 轮逐字节一致，无 degraded 轮
✓ built in 50.70s
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=0c84cc83-a22b-4e05-b430-78b3751a08e6
```

The fast gate requires the private case-bank inputs. The Cloud checkout had no answer directory. Git returned `Repository not found.` for the archive and the GitHub CLI could not resolve it. The feature branch remains local under the hard gate.

### Reverse mutations

Each mutation changed a single behavior in a detached worktree. Each source file was restored byte-for-byte before rerunning its named test.

```text
 FAIL  tests/renderer/components/CronJobDetail.test.tsx > CronJobDetail > shows the archive project without exposing its identifier (active)
TestingLibraryElementError: Unable to find an element with the text: Paper Exhibition. This could be because the text is broken up by multiple elements. In this case, you can provide a function for your text matcher to make your matcher more flexible.
 Test Files  1 failed (1)
      Tests  1 failed | 72 skipped (73)
 Test Files  1 passed (1)
      Tests  1 passed | 72 skipped (73)
```

```text
 FAIL  tests/renderer/components/CronJobEditorAgentActionFields.test.tsx > manual cron agent action fields > round trips the archive selection through editor save (change)
AssertionError: expected { type: 'agent', …(6) } to match object { libraryProjectId: 'second' }
 Test Files  1 failed (1)
      Tests  1 failed | 14 skipped (15)
 Test Files  1 passed (1)
      Tests  1 passed | 14 skipped (15)
```

```text
 FAIL  tests/unit/cron/schedulePeriodWords.test.ts > spoken Chinese schedule times > reads 每周五 10点半
AssertionError: expected undefined to be '10:30' // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 9 skipped (10)
 Test Files  1 passed (1)
      Tests  1 passed | 9 skipped (10)
```

```text
 FAIL  tests/unit/agent/contextBuilder.test.ts > env local date agrees with the system today anchor > anchors local relative dates at 2026-12-24T23:58:00Z including in a scheduled clock
AssertionError: the given combination of arguments (undefined and string) is invalid for this assertion. You can use an array, a map, an object, a set, a string, or a weakset instead of a string
 Test Files  1 failed (1)
      Tests  1 failed | 21 skipped (22)
 Test Files  1 passed (1)
      Tests  1 passed | 21 skipped (22)
```

### Chinese web walkthrough

The form and confirmation show Friday at 10:30, with the autofill explanation on the form. The detail shows the archive project's display name. The browser also checked the selected second project after reopening and the missing row and empty selection after clearing. A read-only SQLite connection inspected `cron_jobs` after each save. The fixture was disabled after capture.

![Weekly form with Friday and 10:30 selected](N-BATCH-UX-CRON-SCHEDULE-20261225/zh-weekly-form.png)

![Confirmation with Friday at 10:30 and the archive project](N-BATCH-UX-CRON-SCHEDULE-20261225/zh-weekly-confirm.png)

![Task detail with the archive project display name](N-BATCH-UX-CRON-SCHEDULE-20261225/zh-archive-detail.png)

```text
DATABASE after create {"id":"ddc1976f-2522-4b0c-9dfe-ef4094d6ea67","name":"zh Paper checklist","action":{"type":"agent","agentType":"default","prompt":"每周五 10点半提醒我检查纸艺展物料","context":{},"libraryProjectId":"proj_0ba21d13823e"},"schedule":{"type":"cron","expression":"30 10 * * 5"},"enabled":1}
DATABASE after switch {"id":"ddc1976f-2522-4b0c-9dfe-ef4094d6ea67","name":"zh Paper checklist","action":{"type":"agent","agentType":"default","prompt":"每周五 10点半提醒我检查纸艺展物料","context":{},"libraryProjectId":"proj_78165823a94e"},"schedule":{"type":"cron","expression":"30 10 * * 5"},"enabled":1}
DATABASE after clear {"id":"ddc1976f-2522-4b0c-9dfe-ef4094d6ea67","name":"zh Paper checklist","action":{"type":"agent","agentType":"default","prompt":"每周五 10点半提醒我检查纸艺展物料","context":{}},"schedule":{"type":"cron","expression":"30 10 * * 5"},"enabled":1}
```

Visible copy observation outside the three changes. The weekly confirmation also shows the existing `有事发生时运行：群监听` entry point above the card. The schedule row itself reads `每周五 10:30`. The captured Chinese screens contain no raw command, internal path, tool name or English internal state. The English text in the project and task names was supplied as fixture data.

证据档位：static-contract + hermetic-protocol + real-environment（Linux Web UI 与 SQLite）

### English web walkthrough and archive retention

The first English attempt and its automatic retry timed out on the first-run overlay. The fresh English instance passed after dismissing the localized setup dialog. It confirmed the English labels, Friday at 10:30, the preselected archive project after each edit, and the empty row after clearing. The English confirmation has the same existing `Run when something happens: Group listen` entry point above the weekly card. No raw command, internal path, tool name or English internal state was visible in the captured screens. The Chinese task instruction was deliberately typed into both locales.

![English task detail with the archive project display name](N-BATCH-UX-CRON-SCHEDULE-20261225/en-archive-detail.png)

A third isolated browser run checked name-only and time-only saves, separately archived one project and deleted another, and exercised loading and failed list responses. The deleted and archived selections remained set after the name saves.

```text
DATABASE after create {"id":"1640ff7e-b3a8-4087-83ec-88dfa3517abc","name":"en Paper checklist","action":{"type":"agent","agentType":"default","prompt":"每周五 10点半提醒我检查纸艺展物料","context":{},"libraryProjectId":"proj_a0c53c39f73c"},"schedule":{"type":"cron","expression":"30 10 * * 5"},"enabled":1}
DATABASE after switch {"id":"1640ff7e-b3a8-4087-83ec-88dfa3517abc","name":"en Paper checklist","action":{"type":"agent","agentType":"default","prompt":"每周五 10点半提醒我检查纸艺展物料","context":{},"libraryProjectId":"proj_4e78578cdfb7"},"schedule":{"type":"cron","expression":"30 10 * * 5"},"enabled":1}
DATABASE after clear {"id":"1640ff7e-b3a8-4087-83ec-88dfa3517abc","name":"en Paper checklist","action":{"type":"agent","agentType":"default","prompt":"每周五 10点半提醒我检查纸艺展物料","context":{}},"schedule":{"type":"cron","expression":"30 10 * * 5"},"enabled":1}
  1 passed (1.9m)
DATABASE after name only {"id":"c86c878f-de67-4d98-8f74-1807171e0ecf","name":"纸艺展归档检查新版","action":{"type":"agent","agentType":"default","prompt":"检查纸艺展物料","context":{},"libraryProjectId":"proj_24ab6e42a0cc"},"schedule":{"type":"cron","expression":"30 10 * * 5"},"enabled":0}
DATABASE after time only {"id":"c86c878f-de67-4d98-8f74-1807171e0ecf","name":"纸艺展归档检查新版","action":{"type":"agent","agentType":"default","prompt":"检查纸艺展物料","context":{},"libraryProjectId":"proj_24ab6e42a0cc"},"schedule":{"type":"cron","expression":"45 10 * * 5"},"enabled":0}
DATABASE after unavailable project name save {"id":"c86c878f-de67-4d98-8f74-1807171e0ecf","name":"纸艺展归档检查新版保留","action":{"type":"agent","agentType":"default","prompt":"检查纸艺展物料","context":{},"libraryProjectId":"proj_24ab6e42a0cc"},"schedule":{"type":"cron","expression":"45 10 * * 5"},"enabled":0}
DATABASE after unavailable project name save {"id":"ea0258c8-c7a5-4d76-9ea8-44a3e9c39315","name":"纸艺展删除检查保留","action":{"type":"agent","agentType":"default","prompt":"检查纸艺展物料","context":{},"libraryProjectId":"proj_8318ff54ae35"},"schedule":{"type":"cron","expression":"30 10 * * 5"},"enabled":0}
  1 passed (2.8m)
[{"name":"zh Paper checklist","enabled":0}]
[{"name":"en Paper checklist","enabled":0}]
[{"name":"纸艺展归档检查新版保留","enabled":0},{"name":"纸艺展删除检查保留","enabled":0}]
 Test Files  1 passed (1)
      Tests  22 passed (22)
```

The final four fixture rows show `enabled=0`. The browser used synthetic projects and tasks. The recorded model snapshots use the repository's fake model and carry no dogfood model result.

### Broader Cloud checks

The full suite commands were started for `tests/unit/cron`, `tests/unit/agent` and `tests/renderer/components`. The cron connector assertion and the Chinese Team Record assertion also fail on unmodified `origin/main`. The system Chromium retry for a game-artifact test reached the browser, where Cloud blocked the local fixture navigation.

```text
FAIL  tests/unit/cron/cronWriteEnforcement.test.ts > connector write tool with an in-folder path still parks under a folder grant
AssertionError: expected [] to have a length of 1 but got +0

FAIL  tests/renderer/components/teamRecordPanel.test.tsx > uses the same localized task label across progress, returns and filters in zh
TestingLibraryElementError: Unable to find role="button" and name "退回修改 · 任务 5 · 9"

FAIL  tests/unit/agent/gameArtifactValidator.test.ts > validateGameArtifact > fails platformers that declare mechanics without runtime coverage evidence
page.goto: net::ERR_BLOCKED_BY_ADMINISTRATOR
AssertionError: expected false to be true // Object.is equality
```

The affected Playwright run covers `cronBudgetEditorFields.spec.ts`, `cronDetailHeaderScroll.spec.ts`, and `cronEditorFooterVisible.spec.ts` with system Chromium. The connected-channel simple case failed on both attempts. The first attempt could not see the Automations panel. Its retry reached confirmation and observed only the account name in the result destination.

```text
Error: expect(locator).toBeVisible() failed
Locator: getByTestId('cron-center-panel')
Expected: visible
Timeout: 5000ms
Error: element(s) not found

Error: expect(locator).toContainText(expected) failed
Locator: getByTestId('cron-pending-routine-restate').locator('[data-pending-routine-value="result"]')
Expected substring: "工作飞书 · 产品更新与竞品动态周报同步群（华东与华北产研市场协同）"
Received string:    "工作飞书"
Timeout: 5000ms
```

```text
npx vitest run tests/unit/cron --maxWorkers=2
 Test Files  1 failed | 112 passed (113)
      Tests  1 failed | 1666 passed (1667)

npx playwright test --config .reports/cron-schedule/playwright.affected.config.ts tests/e2e/cronDetailHeaderScroll.spec.ts tests/e2e/cronBudgetEditorFields.spec.ts tests/e2e/cronEditorFooterVisible.spec.ts
Test timeout of 120000ms exceeded.
  3 failed
  7 passed (26.3m)
```

The three Playwright failures were the connected-channel variants for simple, template and manual creation. The standalone archive and weekly-clock walkthroughs across both languages and the archive-retention run passed. All three synthetic scheduled tasks left by the existing E2E specs were also disabled in their stopped test database.

The remaining two full-directory runs were stopped after the Playwright retries and the fast-gate blocker. Neither produced a final aggregate. These are their observed failed-file lines.

```text
npx vitest run tests/unit/agent --maxWorkers=2
 ❯ tests/unit/agent/gameArtifactValidator.test.ts (65 tests | 26 failed) 136195ms
 ❯ tests/unit/agent/toolExecutionEngine.hooks.test.ts (65 tests | 1 failed) 82074ms
 ❯ tests/unit/agent/runtime/replyOnlyGoal.test.ts (295 tests | 1 failed) 84939ms
 ❯ tests/unit/agent/goalNoticePersistence.test.ts (20 tests | 1 failed) 170084ms
 ❯ tests/unit/agent/computerUseScreenshotRuns.test.ts (174 tests | 5 failed) 675325ms
 ❯ tests/unit/agent/parentGoneDisplayChain.test.tsx (25 tests | 1 failed) 34401ms

npx vitest run tests/renderer/components --maxWorkers=2
 ❯ tests/renderer/components/teamRecordPanel.test.tsx (39 tests | 2 failed) 40071ms
 ❯ tests/renderer/components/ExpertPanel.test.tsx (48 tests | 1 failed) 29688ms
 ❯ tests/renderer/components/chatInput.queuedEditRetract.test.tsx (47 tests | 1 failed) 38221ms
```
