# Evidence: N-P3-1227-SCREENMEMORYSETTINGS-PLA-F0C1CB-SYSTEMIC

- **Ticket**: `N-P3-1227-SCREENMEMORYSETTINGS-PLA-F0C1CB-SYSTEMIC`
- **Branch**: `mq/p3-1227-screenmemorysettings-pla-f0c1cb-systemic`
- **Acceptance baseline (`origin/main`)**: `5e93f362183445a24df849e563716443e7aee5f2`
- **Changed code file**: `tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx` (443 lines; `+15 / -2`; `< 1,000` lines)
- **Environment**: Linux cloud sandbox (`node v24.15.0`, `npm 11.12.1`, headless Playwright Chromium)

## Clause Evidence Summary

- **`228a226a1be949ae` [①] runtime** | "合并的反馈：FB-4143, FB-5592；逐条对照现状，已不复现的写明，仍在的在共用处一次修掉"
  - **Entry point**: `tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx:408-443` (`describe('④ Installed but start fails: locale sentence, raw host text stays out of the DOM')`, `it.each(['zh', 'en'])`) exercising `src/renderer/components/features/settings/tabs/ScreenMemorySettings.tsx:375` -> `src/renderer/components/features/settings/tabs/OpenchronicleSettings.tsx:91-93,124-143` -> `src/renderer/utils/logger.ts:31-57`.
  - **Input**: Installed (`installed: true`), stopped (`state: 'stopped'`), off (`enabled: false`), `setEnabledResult: { ok: false, error: 'openchronicle CLI not found' }`, `statusAfterSetEnabled: { installed: true, state: 'error', mcpHealthy: false, bufferFiles: 0, memoryEntries: 0, lastError: 'openchronicle CLI not found' }`, single click on `启用屏幕记忆` / `Enable screen memory`.
  - **Expected**: Localized `runError` rendered, single `setEnabled({ enabled: true })` IPC call, raw host detail absent from DOM, and fresh post-click `console.warn` from `[OpenchronicleSettings]` containing exact `{ detail: 'openchronicle CLI not found' }` reliably awaited without flaking when React's passive `useEffect` flushes after DOM commit.
  - **Observed**:
    - **FB-4143 (EN)** & **FB-5592 (ZH)** on baseline `5e93f362183445a24df849e563716443e7aee5f2`: Neither reproduces naturally in isolated/5-file runs (`18/18` and `76/76` passed on first attempt). Diagnostic instrumentation confirmed spy identity is preserved (`spyIdBefore=true`, `spyIdAfter=true`, `sameAsOrig=false`, `warnCallsBeforeClick=0`, `warnCallsAfter=1`). The remaining shared structural flaw was the synchronous `warn.mock.calls.some(...)` check immediately after `await screen.findByText(COPY[lang].runError, ...)` in `tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx:428`, which races against React's passive `useEffect` (`OpenchronicleSettings.tsx:91-93`) under load.
    - **Fix**: Wrapped the warning assertion in `await waitFor(..., { timeout: WAIT_MS })` at `tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx:425-436`, requiring a fresh post-click (`warn.mock.calls.slice(warnCallsBeforeClick)`) call from `[OpenchronicleSettings]` with exact `detail === HOST_TEXT.cliMissing`, and retained `screen.getByText(COPY[lang].runError)`, single `setEnabled` payload, and `pageStrings(container).join('\n')` exclusion checks after settlement (`lines 437-441`).
- **`d59ef50aef7594f0` [②] measure** | "Expected gain: 同一屏幕/工具/代码路径的 P3 一次修完，不再逐条立单"
  - **Before vs After (comparable window & denominator)**:
    - Single-file baseline (`5e93f362183445a24df849e563716443e7aee5f2`): `18/18` passed (1 file, 10.16s).
    - Single-file final (fixed): `18/18` passed (1 file, 5.29s).
    - 5-file group baseline (`5e93f362183445a24df849e563716443e7aee5f2`): `76/76` passed (5 files, 22.53s).
    - 5-file group final (3 consecutive runs): Run 1 `76/76` (21.08s), Run 2 `76/76` (19.28s), Run 3 `76/76` (21.17s) — `228/228` test executions passed, `0` failures.
    - Controlled passive-effect delay (Probe 5A vs 5B, 2 locales): Reverted sync check `0/2` passed (`2/2` failed with `expected false to be true`); fixed `waitFor` check `2/2` passed (`18/18` file total).
    - Withheld warning negative control (Probe 5C, 2 locales): `0/2` passed (`2/2` failed on `waitFor.timeout` despite unrelated warnings), proving lost diagnostics still fail the suite.

---

## 验收条件对照

| 项 | 原验收条件（逐字引用） | 结果 | 命令 / 产物与实测证据 |
|---|---|---|---|
| ① | Compare FB-4143 and FB-5592 individually against current code. State what no longer reproduces, fix any remaining common flaw once and cite results by locale, invocation and first attempt. Preserve all failures. | **PASS** | Baseline `5e93f362183445a24df849e563716443e7aee5f2`: neither FB-4143 (`en`) nor FB-5592 (`zh`) reproduced naturally on first attempt (`zh` 107ms PASS, `en` 100ms PASS in `18/18`; `76/76` in 5-file group). Diagnostic trace showed spy identity intact (`spyIdBefore=true`, `spyIdAfter=true`, `sameAsOrig=false`) and `warnCallsBeforeClick=0 -> warnCallsAfter=1`. Fixed shared flaw (synchronous read after `findByText` racing passive `useEffect` in `OpenchronicleSettings.tsx:91-93`) once in `tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx:420-441`. Controlled delay (⑤) reproduced exact `expected false to be true` on both `zh` and `en` without the fix and passed both with the fix. |
| ② | Expected gain: One stable check protects both languages so users see recovery steps without raw host errors and lost diagnostics still fail the suite — proven by ③–⑥ with real component output, paired browser screenshots, warning arguments and test totals. | **PASS** | Proven by ③ (`18/18`), ④ (`3 × 76/76`), ⑤ (5A `18/18` green, 5B `2/18` red, 5C `2/18` red), and ⑥ (headless Playwright ZH + EN component screenshots with exact IPC call, localized `runError`, absent raw detail, and exact `OpenchronicleSettings` warning args). |
| ③ | EN and ZH baseline and final. Run `npx vitest run --maxWorkers=2 --reporter=verbose tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx`. ... Record both locale assertions and a matching warning with the original detail. | **PASS** | Baseline (`5e93f362183445a24df849e563716443e7aee5f2`): `1 passed (1)`, `18 passed (18)`, 10.16s (`④ Installed but start fails ... > zh` 107ms, `> en` 100ms). Final (post-fix & post-restore): `1 passed (1)`, `18 passed (18)`, 5.29s (`zh` 106ms, `en` 102ms). Both locales assert `cliMissing` (`openchronicle CLI not found`) absent from `pageStrings(container).join('\n')`, single `[IPC_DOMAINS.OPENCHRONICLE, 'setEnabled', { enabled: true }]`, localized `COPY[lang].runError`, and fresh post-click warning `["... WARN [OpenchronicleSettings] OpenChronicle reported a problem", {"detail":"openchronicle CLI not found"}]`. |
| ④ | Run `npx vitest run --maxWorkers=2 --reporter=verbose tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx tests/renderer/components/settings/screenMemorySettings.activityContext.test.ts tests/renderer/components/openchronicleSettings.switch.test.ts tests/renderer/components/settingsModal.screenMemory.test.ts tests/renderer/components/settingsRenderedJargon.test.tsx` before and after. Run the final group exactly three times regardless of results. Record every denominator, both case names and first-run failures separately. Include controls for unavailable status, absent installation, refresh and the web-only explanation. | **PASS** | **Baseline** (`5e93f362183445a24df849e563716443e7aee5f2`): `5 passed (5)`, `76 passed (76)`, 22.53s, 0 first-run failures. **Final Run 1**: `5 passed (5)`, `76 passed (76)`, 21.08s, 0 failures (`④ Installed but start fails: locale sentence, raw host text stays out of the DOM > zh` 114ms, `> en` 124ms). **Final Run 2**: `5 passed (5)`, `76 passed (76)`, 19.28s, 0 failures (`zh` 126ms, `en` 125ms). **Final Run 3**: `5 passed (5)`, `76 passed (76)`, 21.17s, 0 failures (`zh` 139ms, `en` 135ms). Controls verified green in every run: `statusReadFails = true` (`③ status cannot be read` zh/en), `notInstalledStatus` (`③ OpenChronicle not installed` zh/en), Refresh (`③ after installing, Refresh unlocks` zh), web-only explanation (`① web-mode branch` zh/en), and `showScreenMemoryTab: true` in `settingsRenderedJargon.test.tsx`. |
| ⑤ | Reverse mutation. ... Check that the bounded observation passes both locales. Revert only the synchronization fix under that identical ordering. ... Separately withhold the matching call entirely and require failure despite unrelated warnings. ... Restore from backup by copying, remove the probe, rerun unmodified tests green. | **PASS** | See `## 反向变异` below: Probe 5A (microtask-delayed warning + `waitFor` fix) `18/18` PASS; Probe 5B (identical microtask delay + reverted `waitFor`) `2 failed \| 16 passed (18)` on both `zh` and `en` at warning assertion (`expected false to be true`); Probe 5C (withheld matching warning + 2 unrelated warnings + `waitFor` fix) `2 failed \| 16 passed (18)` on `waitFor.timeout`; Probe 5D (restored from backup outside tree) `18/18` PASS. |
| ⑥ | Headless component screenshot proof, ZH and EN. In the test web build mount ScreenMemorySettings directly with the state from ③. In each fresh browser context confirm the switch name, click it once, quote the recorded enable request, localized runError DOM and console warning detail from OpenchronicleSettings.tsx handleToggle and its effect. Capture the visible recovery sentence after verifying the raw detail is absent. No chat input. | **PASS** | See `## 真实运行` below: Fresh Playwright ZH and EN contexts against temporary Vite build outside repo served on `127.0.0.1`; both verified switch name, single `setEnabled({ enabled: true })`, localized `runError`, absent raw detail, exact `OpenchronicleSettings` warning args, and nonempty PNGs (`127,624` bytes ZH, `116,787` bytes EN). |

### Passed / Failed / Unrun Separation

- **Passed**:
  - `npm run typecheck` (exit 0)
  - `npx eslint tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx` (exit 0, 0 errors/warnings)
  - `node scripts/host-chinese-error-ratchet.mjs` (exit 0; current=138 <= baseline=146; sync bridge inline zh=0/0)
  - `node scripts/attention-budget-ratchet.mjs` (exit 0; static=86/86, live voice=103/103)
  - `node scripts/check-copy.mjs` (exit 0; 1797 files, pressure-word=0, ellipsis=0, jargon=0/4, tool-schema-cjk=159 schemas)
  - `node scripts/check-design-system.mjs` (exit 0; all contrast/token/ratchet checks passed)
  - Baseline & Final ③ (`18/18` each), Baseline & Final ④ (`76/76` baseline + `3 × 76/76` final)
  - Reverse mutations ⑤ (5A green `18/18`, 5B expected red `2/18`, 5C expected red `2/18`, 5D restored green `18/18`)
  - Headless component screenshot proof ⑥ (ZH + EN fresh contexts, `0` console errors)
- **Failed (unexpected)**: None (`0`). (Expected negative-control failures in ⑤ Probe 5B and Probe 5C are documented in `## 反向变异`.)
- **Unrun (cloud sandbox environment limits — NOT claimed as covered by CI)**:
  - `NOT_RUN gates:fast / private-inputs / mini` — Private input probe `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` returned `MISSING`. Requires downstream verification on delivered HEAD where private inputs are mounted.
  - `NOT_RUN mq-focus.py / mini-only` — `~/work/fleet-console/mini/bin/mq-focus.py` is absent in this Linux cloud container (`MQ_FOCUS: MISSING`).
  - `NOT_RUN npm run verify:browser-runtime && npm run test:swarm:e2e` — Production renderer/UI code was not modified (write path limited to `tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx`); component-level headless Playwright verification was executed in ⑥.
  - Full PR CI (`swarm-ci.yml`) — Pending on GitHub Actions for the pushed draft PR HEAD.

---

## 反向变异

Backup created outside repository before probes:
- Original pre-fix backup: `~/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/2796fbde-5256-4ae5-9386-50a8d45c3b87/scratch/plainWords.test.tsx.orig`
- Fixed backup: `~/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/2796fbde-5256-4ae5-9386-50a8d45c3b87/scratch/plainWords.test.tsx.fixed`

### Probe 5A — Delayed microtask forwarding WITH `waitFor` fix (Expected: GREEN)
- Wrapped `console.warn` outside the existing `vi.spyOn(console, 'warn')` spy, buffered only `[OpenchronicleSettings]` calls with `detail === HOST_TEXT.cliMissing` until `await screen.findByText(COPY[lang].runError, ...)` resolved, forwarded unrelated calls normally, scheduled `queueMicrotask(() => { for (const args of buffered.splice(0)) spyWarn(...args); })` immediately before the warning assertion without another `await`, and restored `console.warn = spyWarn` in `finally`.
- Command: `npx vitest run --maxWorkers=2 --reporter=verbose tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx`
- Result: **PASS** (`1 passed (1)`, `18 passed (18)`, 5.91s; `④ Installed but start fails ... > zh` 157ms, `> en` 151ms).

### Probe 5B — Identical delayed microtask forwarding with synchronization fix REVERTED (Expected: RED on warning assertion)
- Reverted ONLY the `await waitFor(..., { timeout: WAIT_MS })` wrapper around the warning assertion under the identical microtask buffering probe.
- Command: `npx vitest run --maxWorkers=2 --reporter=verbose tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx`
- Raw failing output:
```text
  × tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx > ④ Installed but start fails: locale sentence, raw host text stays out of the DOM > zh 171ms
   → expected false to be true // Object.is equality
  × tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx > ④ Installed but start fails: locale sentence, raw host text stays out of the DOM > en 181ms
   → expected false to be true // Object.is equality

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx > ④ Installed but start fails: locale sentence, raw host text stays out of the DOM > zh
 FAIL  tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx > ④ Installed but start fails: locale sentence, raw host text stays out of the DOM > en
AssertionError: expected false to be true // Object.is equality

- Expected
+ Received

- true
+ false

  ❯ tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx:455:9
    453|             (args[1] as { detail?: unknown }).detail === HOST_TEXT.cli…
    454|         ),
    455|       ).toBe(true);
       |          ^
    456|       expect(screen.getByText(COPY[lang].runError)).toBeTruthy();

 Test Files  1 failed (1)
      Tests  2 failed | 16 passed (18)
   Duration  7.23s
```

### Probe 5C — Matching component warning WITHHELD + unrelated warnings emitted WITH `waitFor` fix (Expected: RED on warning assertion)
- Restored `await waitFor(..., { timeout: WAIT_MS })`, dropped the buffered matching component warning completely (`buffered.length = 0`, never fabricated), and emitted two unrelated warnings (`console.warn('unrelated warning', { detail: 'other' })` and `console.warn('2026-12-30T00:00:00.000Z WARN [OtherComponent] unrelated', { detail: HOST_TEXT.cliMissing })`).
- Command: `npx vitest run --maxWorkers=2 --testTimeout=30000 --reporter=verbose tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx`
- Raw failing output:
```text
- Expected
+ Received

- true
+ false

  ❯ waitFor.timeout tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx:455:11
    453|               (args[1] as { detail?: unknown }).detail === HOST_TEXT.c…
    454|           ),
    455|         ).toBe(true);
       |            ^
    456|       }, { timeout: WAIT_MS });
    457|       expect(screen.getByText(COPY[lang].runError)).toBeTruthy();
  ❯ runWithExpensiveErrorDiagnosticsDisabled node_modules/@testing-library/dom/dist/config.js:47:12
  ❯ checkCallback node_modules/@testing-library/dom/dist/wait-for.js:124:77
  ❯ Timeout.checkRealTimersCallback node_modules/@testing-library/dom/dist/wait-for.js:118:16

 Test Files  1 failed (1)
      Tests  2 failed | 16 passed (18)
   Duration  25.68s
```

### Probe 5D — Restored unmodified fixed test from backup (Expected: GREEN)
- Command: `cp ~/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/2796fbde-5256-4ae5-9386-50a8d45c3b87/scratch/plainWords.test.tsx.fixed tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx && npx vitest run --maxWorkers=2 --reporter=verbose tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx`
- Result: **PASS** (`1 passed (1)`, `18 passed (18)`, 5.29s; `zh` 106ms, `en` 102ms).

---

## 真实运行

- **Evidence label**: **Component evidence** (isolated renderer component build outside repo on loopback `127.0.0.1`; no production menu, host service, account, chat input, or model run; no cards approved).
- **Test mode**: Temporary Vite build outside repository (`~/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/2796fbde-5256-4ae5-9386-50a8d45c3b87/scratch/screen-memory-fixture/`) using repo aliases (`@`, `@renderer`, `@shared`), repo stylesheet (`src/renderer/styles/global.css`), and repo PostCSS/Tailwind config; platform flags verified in-page as `{ web: false, tauri: false, desktopShell: true }`; store locale initialized via `useAppStore.setState({ language: lang, cloudUIStrings: null })`; only `ipcService.invokeDomain` stubbed with the exact `providerList` and `HOST_ACTIVITY_CONTEXT` shapes and ③ failure state; real `console.warn` logging preserved.
- **Build + capture command**:
  `node ~/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/2796fbde-5256-4ae5-9386-50a8d45c3b87/scratch/screen-memory-fixture/run-capture.mjs`
  (runs Vite programmatic `build(...)` to `.../screen-memory-fixture/dist`, serves static assets on `127.0.0.1:<ephemeral-port>`, opens separate fresh Playwright Chromium contexts for `lang=zh` and `lang=en`, performs pre-capture assertions, and writes full-page PNGs).

### ZH Fresh Context
- **Switch name confirmed**: `启用屏幕记忆` (enabled before click, clicked once)
- **Recorded enable request**: `[["domain:openchronicle","setEnabled",{"enabled":true}]]`
- **Localized `runError` DOM**: `屏幕记忆没有正常运行。请点「刷新」重新检查，还不行就把开关关掉再打开。`
- **Raw detail (`openchronicle CLI not found`) absent from DOM/attrs**: `true`
- **Console warning excerpt**:
  `2026-12-30T20:32:11.409Z WARN [OpenchronicleSettings] OpenChronicle reported a problem {detail: openchronicle CLI not found}`
  Args: `["2026-12-30T20:32:11.409Z WARN [OpenchronicleSettings] OpenChronicle reported a problem", {"detail": "openchronicle CLI not found"}]`
- **Console errors**: `[]`
- **Screenshot**: `~/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/2796fbde-5256-4ae5-9386-50a8d45c3b87/scratch/screen-memory-zh.png` (`127,624` bytes, nonempty)

### EN Fresh Context
- **Switch name confirmed**: `Enable screen memory` (enabled before click, clicked once)
- **Recorded enable request**: `[["domain:openchronicle","setEnabled",{"enabled":true}]]`
- **Localized `runError` DOM**: `Screen memory is not running properly. Press Refresh to check again; if that does not help, turn the switch off and on.`
- **Raw detail (`openchronicle CLI not found`) absent from DOM/attrs**: `true`
- **Console warning excerpt**:
  `2026-12-30T20:32:12.387Z WARN [OpenchronicleSettings] OpenChronicle reported a problem {detail: openchronicle CLI not found}`
  Args: `["2026-12-30T20:32:12.387Z WARN [OpenchronicleSettings] OpenChronicle reported a problem", {"detail": "openchronicle CLI not found"}]`
- **Console errors**: `[]`
- **Screenshot**: `~/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/2796fbde-5256-4ae5-9386-50a8d45c3b87/scratch/screen-memory-en.png` (`116,787` bytes, nonempty)

### Visual & Text Audit (ZH & EN Screenshots)
- **In-scope check**: Both screenshots render the localized recovery sentence inside the red alert banner, show status `出了问题` / `Something went wrong`, keep `openchronicle CLI not found` completely out of all visible text/attributes, and contain no raw absolute paths, CLI commands, or banned internal terms (`daemon`, `MCP`, `pid`, `provider`).
- **Out-of-scope observations noted during audit**:
  1. Top summary tile (`自动屏幕记忆: 已停止` / `Automatic screen memory: Stopped`) and section header pill (`● 已停止` / `● Stopped`) remain `已停止` / `Stopped` after `handleToggle` fails because `ScreenMemorySettings` only refreshes `providers` on `onInstalledChange` (`ScreenMemorySettings.tsx:375`), not on `stopped -> error` state transitions.
  2. Tilde-relative directory `~/.openchronicle/memory/` is shown next to `刷新` / `Refresh` (`OpenchronicleSettings.tsx:251`, intentional tilde path, not an absolute home path).
  3. Default editable blacklist textarea in EN includes `微信` from `DEFAULT_OPENCHRONICLE_SETTINGS` (user-editable list default, explicitly excluded from UI copy checks in `screenMemorySettings.plainWords.test.tsx:301`).

---

## Required local checks

- `npx eslint tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx` → exit `0` (clean)
- `npm run typecheck` (`node node_modules/typescript7/bin/tsc --noEmit`) → exit `0` (clean)
- `node scripts/host-chinese-error-ratchet.mjs` → `[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146` / `✓ 低于基线 8 个`
- `node scripts/attention-budget-ratchet.mjs` → `[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86` / `实时语音条件路径 current=103 baseline=103` / `✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`
- `node scripts/check-copy.mjs` → `[check-copy] 扫描 1797 个文件` / `[check-copy] ✓ 文案门通过`
- `node scripts/check-design-system.mjs` → `✓ 设计系统门通过`
- `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py ...` → `NOT_RUN` (`MQ_FOCUS: MISSING` in Linux cloud sandbox; Mac mini local tool)
- `npm run gates:fast` → `NOT_RUN gates:fast / private-inputs / mini` (probe `resolveAnswerSideRoot(process.cwd())` returned `MISSING`)
- `git diff --check` → exit `0`; `git diff --stat`: `tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx | 17 +++++++++++++++--` (`443` total lines).

---

## Acceptance self-check

- [x] ① FB-4143 (EN) and FB-5592 (ZH) compared against current code; non-reproduction in isolated runs documented; shared passive-effect race fixed once in `screenMemorySettings.plainWords.test.tsx`.
- [x] ② Expected gain proven across ③–⑥ with real component output, paired ZH/EN screenshots, warning arguments, and test totals.
- [x] ③ Baseline (`18/18`) and final (`18/18`) single-file runs passed for both ZH and EN with exact IPC payload, localized `runError`, raw-detail exclusion, and fresh post-click component warning check.
- [x] ④ Baseline (`76/76`) and 3 consecutive final 5-file group runs (`76/76`, `76/76`, `76/76`) passed with all controls intact.
- [x] ⑤ Reverse mutation probes passed (5A green, 5B red on warning assertion, 5C red when warning withheld despite unrelated warnings, 5D restored green).
- [x] ⑥ Headless Playwright ZH and EN fresh-context component screenshots captured, verified, and audited.
- [ ] Mini-only / private-input checks (`mq-focus.py`, `npm run gates:fast` with private inputs) — pending downstream verification on mini/collector where private inputs are mounted.

---

## 任务书缺什么、我假设了什么

1. **云端沙箱缺少 Mac mini 本地脚本与私有输入挂载**：任务书引用了 `~/work/fleet-console/mini/bin/mq-focus.py`，且 `gates:fast` 需要私有输入（探针 `resolveAnswerSideRoot(process.cwd())` 返回 `MISSING`）。按施工环境约束，未伪造输入，如实记录为 `NOT_RUN`，并以 `--draft` 形式创建 PR 等待下游补跑。
2. **组件警告匹配判据假设**：`OpenchronicleSettings.tsx:25,92` 经由 `src/renderer/utils/logger.ts:53` 输出 `console.warn("${timestamp} WARN [OpenchronicleSettings] OpenChronicle reported a problem", { detail: rawError })`。测试据此要求本次点击之后（`warn.mock.calls.slice(warnCallsBeforeClick)`）出现 `args[0]` 含 `[OpenchronicleSettings]` 且 `args[1].detail === HOST_TEXT.cliMissing` 的告警，确保无关组件或点击前残留日志不会误放行。
3. **生产代码零改动边界**：视觉审计中发现顶部状态卡在启动失败后仍停留在「已停止 / Stopped」，但任务书明确 `Write paths: tests/renderer/components/settings/screenMemorySettings.plainWords.test.tsx` 且 `Not in scope: Product changes`，因此仅如实记录为范围外观察，不越界改动产品代码。
