# N-FIX-TOAST-POSITION-AND-DENIED-NOTICE-REPEAT

3143c2bd061ca811 [①] visual,flow,storage,test,measure

> 1. 全局 ToastContainer（src/renderer/components/Toast.tsx）与同类浮层通知（含会议提醒回落通知、SaaSConnectorFeedback 等）统一迁移到合理的视口/内容区安全角落，不再用 fixed bottom-32 left-1/2 悬在自动化等非聊天页的主内容区中下方，也不遮挡聊天输入框、底部决策卡或列表操作。2. 「系统通知已被关闭，任务提醒不会弹出」（src/renderer/utils/osNotification.ts deniedNotice）改为持久化静默：用户关闭或点击「去开启」后跨重载/重启不再反复弹出，仅在权限先恢复为 granted 后再次被关闭时才重新提示一次；不长期用 duration:0 常驻红框堵在页面中下方。3. 当系统通知提示与会议相关通知同时存在时，组件布局与堆叠顺序合理，不出现会议通知尴尬挂在红框下方且悬停在页面中下部的情况。4. 补齐单测与真浏览器截图证据（含自动化页与聊天页 before/after 对比，以及关闭 deniedNotice 后重载不再复弹的实证）。

## 验收条件对照

All before runs use fetched origin/main `3f98fd847bf85fc9322f2981497d9b4b4e4277b3` (baseline-build:366). Initial cloud runs used `161541591e7c` / `92e7b57b2`; subsequent mini integration and rework commits added `Toast.tsx` / `toastReserve.ts` / `osNotification.ts` layout, clipped-recovery, and macOS native-focus guards with fresh local unit suites (6 files, 194 passed), reverse mutation, and bilingual real-browser verification recorded in `~/work/evidence/N-FIX-TOAST-POSITION-AND-DENIED-NOTICE-REPEAT.md`. Each log stem is the run ID. All local results are separated from CI.

> 1. Move global, meeting and connector overlays into a safe corner. In both languages open 自动化 / Automations → 运行记录 / Run history and 新任务 / New task. Through Toast.tsx ToastContainer capture active alerts, bounds and unforced hit tests at 1440×900 and 1000×670. Exercise scrolling, list actions, composer, expanded decision and focused preview. Assert no overlap, blocked actions or jump. Render connector success and progress with another toast and retain inline errors.

Passed in the measured states. Each row compares the same screen after the second meeting. Rectangles are DOM order [x,y,width,height] in CSS px. Original PNGs are `shots/<run>/<state>.png`. Each cited log line contains visible copy, active controls, center hit results, footer reserve and original PNG byte count.

|Before log|After log|State|Window|Before|After|Intersecting controls|
|---|---|---|---|---|---|---|
|before-zh-close.log:7|after-zh-close.log:7|runs-next|[1440,900]|[[528,638,384,44],[528,690,384,82]]|[[907,59,384,82],[907,149,384,44]]|0 → 0|
|before-zh-close.log:8|after-zh-close.log:8|runs-small|[1000,670]|[[308,408,384,44],[308,460,384,82]]|[[467,107,384,82],[467,197,384,44]]|0 → 0|
|before-zh-close.log:11|after-zh-close.log:13|chat|[1440,900]|[[528,638,384,44],[528,690,384,82]]|[[1040,56,384,82],[1040,146,384,44]]|0 → 0|
|before-zh-close.log:10|after-zh-close.log:12|chat-small|[1000,670]|[[308,408,384,44],[308,460,384,82]]|[[600,56,384,82],[600,146,384,44]]|2 → 0|
|before-en-close.log:7|after-en-close.log:7|runs-next|[1440,900]|[[528,600,384,62],[528,670,384,102]]|[[917,59,384,102],[917,169,384,62]]|0 → 0|
|before-en-close.log:8|after-en-close.log:8|runs-small|[1000,670]|[[308,370,384,62],[308,440,384,102]]|[[477,107,384,102],[477,217,384,62]]|0 → 0|
|before-en-close.log:11|after-en-close.log:13|chat|[1440,900]|[[528,600,384,62],[528,670,384,102]]|[[1040,56,384,102],[1040,166,384,62]]|2 → 0|
|before-en-close.log:10|after-en-close.log:12|chat-small|[1000,670]|[[308,370,384,62],[308,440,384,102]]|[[600,56,384,102],[600,166,384,62]]|2 → 0|

Eight paired observations, one per language × screen × viewport. Overlap with at least one measured control fell from 3/8 to 0/8. Meeting first rose from 0/8 to 8/8. All 32/32 alert buttons hit on the after samples. The gap was 8 px in 8/8 pairs. Reserve dropped from 262 px (zh) or 300 px (en) to 0. These counts concern controls, not all underlying text. Cards can temporarily cover summary text.

For each language, `after-{zh,en}-close.log:1–15` records tab clicks, resize, New task, composer focus and acknowledgement. `after-{zh,en}-decision.log:2–7` shows an expanded file decision via a permission event and `after-{zh,en}-preview.log:2–7` shows the focused preview via an artifact event, thumbnail click and focus button. Both widths had zero measured control intersections. The Chinese focus locator returned 0 because it omitted 返回对话. The screenshot and visible copy on lines 5–6 show 返回对话（Esc） and the full-width panel. `after-{zh,en}-scroll.log:2–8` shows wheel −430, scrollTop 1298 → 868 and then 868 before, during and after dismissal with scrollHeight 2020 and clientHeight 722. No input submitted. No approval.

Connector info and success each share a parent with a meeting, spinner only for info, error outside the stack and status removed on unmount (final-unit:304–307, toastPlacement.test.tsx). Additional 63 connector cases passed. This part uses mounted React, without a native connector account.

> 2. In osNotification.ts postOsNotification trigger the meeting below. On separate fresh profiles use 关闭 / Close and 去开启 / Turn on. Record the latter's settings call once. After each, reload then relaunch Chromium with the same profile and origin. Re-send distinct denied meetings at each stage. Quote each post-dismissal reportClientDelivery with granted=false, dispatched=false and fallbackToast=true plus visible meeting, zero new warning insertions.
>    Verify finite expiry, repeated denial, timeout, unknown, success without confirmed grant and denied focus checks stay quiet. Return a granted snapshot on focus, then deny twice. Count precisely one new warning. Also check denied storage access, stale reads, non-authorization errors and chat suppression.

Passed for the storage and delivery assertions. One fresh persistent context directory per action and language. Same origin, profile and server within each run across reload and browser process restart. All four `after-{zh,en}-{close,turn}.log:15` record `["write","neo.notifications.deniedMuted","1"]` before any settings invocation. Each turn run records exactly one `["desktop_open_system_settings",{"request":{"kind":"notifications"}},true]`. Close records none. Lines 18 and 21 read back `"1"` on startup. Each row below quotes the raw report for the preceding notification:show ID, and checks one visible meeting, including the denied focus result. The insertion counter uses distinct alert nodes since document start. For after-expiry the pre-existing count stays at one.

|Run log and line|Native event ID|reportClientDelivery|Meetings / new warnings|
|---|---|---|---|
|after-zh-close.log:18|after-zh-close-reload|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-zh-close.log:21|after-zh-close-restart|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-zh-close.log:23|after-zh-close-still-denied|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-zh-turn.log:18|after-zh-turn-reload|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-zh-turn.log:21|after-zh-turn-restart|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-zh-turn.log:23|after-zh-turn-still-denied|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-zh-turn.log:30|after-zh-turn-after-expiry|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-zh-list.log:13|after-zh-list-list-reload|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-zh-list.log:16|after-zh-list-list-restart|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-en-close.log:18|after-en-close-reload|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-en-close.log:21|after-en-close-restart|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-en-close.log:23|after-en-close-still-denied|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-en-turn.log:18|after-en-turn-reload|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-en-turn.log:21|after-en-turn-restart|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-en-turn.log:23|after-en-turn-still-denied|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-en-turn.log:30|after-en-turn-after-expiry|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-en-list.log:13|after-en-list-list-reload|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|
|after-en-list.log:16|after-en-list-list-restart|`{"mode":"tauri","backend":"unc","error":"UNUserNotificationCenter authorization denied","granted":false,"dispatched":false,"fallbackToast":true}`|1 / 0|

Lines 22–27 of the four primary action logs show a denied focus read, then a granted focus read and key removal, two new denials and insertion counts 1 → 1. Both turn logs:28–31 show 10.2 s elapsed, warning removed, mute saved and a fresh denied meeting. The native stub is enabled at dispatch. Startup in these web profiles exercises restoration with native desktop unavailable. Startup grant, timeout, stale response, blocked storage and unknown are independently tested in final-unit:199,212–217. No live macOS permissions changed.

> 3. In useCronOsNotification.ts feed NOTIFICATION_SHOW twice while focused and visible with distinct IDs, urgent true, empty session, no failure or chat flag, title/body from getMeetingReminderNotificationText for 项目周会 / Weekly team meeting. Capture both cards together before expiry, first and replacement order, active buttons, one latest meeting and one warning. Separately prove away then focus flushes once in hook tests.

Passed. For each primary run see lines 4–7, PNGs runs-first and runs-next. Before order meeting → denial becomes denial → meeting. After order stays meeting → denial, warning inserts 1 → 1. Events use the exact shared helper output. The mounted hook checks both languages, actual native arguments, a new meeting node, the same warning node and action names (final-unit:235,242). Two focus events return one missed reminder (final-unit:246). The store still replaces the latest fallback. Only rendering order changes.

> 4. Keep real-browser before/after pairs for both screens and locales plus before close, after reload and after restart with fresh denial proof. Include unit and mounted-hook results. Replace only contradictory center, zero-duration and send-only reset expectations with equally strong placement, expiry, grant and regression assertions.

Paired captures above. On baseline `before-{zh,en}-close.log:11–18` the warning returns on both reload and restart. Compare after logs:13–21 and PNGs chat, ack, reload, restart. The mounted suite covers real timer removal with a simulated clock, including 60 s away followed by 9999 ms visible and 1 ms to expire (final-unit:265). Footer delta and unmount regressions remain covered.

> 5. Expected gain: people keep working and still see their meeting without repeated permission warnings — proven by 1–4 with raw browser traces and screenshots.

Observed 4/4 baseline post-close reload/restart warnings versus 0/4 after Close and 0/4 after Turn on. All 8/8 after reload/restart meetings appeared. This measures the observed browser sessions only.

> 6. Back up the change, disable only persisted mute restoration, run the new reload case in tests/renderer/utils/osNotification.test.ts and paste raw red lines under ## 反向变异. Restore from the backup, rerun green and reference both here. Never restore by checkout.

Passed. See mutation:1–13, mut.diff:6–10, red:70–95 and green:63,71–74.

## 反向变异

```text
 try {
-  muted = window.localStorage.getItem(MUTE_KEY) === '1';
+  muted = false;
 FAIL  tests/renderer/utils/osNotification.test.ts > osNotification > finite deniedNotice recovery on permission grant > restores mute on reload, keeps fallback and rearms once after a fresh focus grant
AssertionError: expected [ 'info', 'error' ] to deeply equal [ 'info' ]

- Expected
+ Received

  [
    "info",
+   "error",
  ]

 ❯ tests/renderer/utils/osNotification.test.ts:699:52
    697|       const next = await load();
    698|       await next.post();
    699|       expect(next.store().toasts.map(t => t.type)).toEqual(['info']);
       |                                                    ^
 Test Files  1 failed (1)
      Tests  1 failed | 55 skipped (56)
   Start at  09:05:48
 ✓ tests/renderer/utils/osNotification.test.ts > osNotification > finite deniedNotice recovery on permission grant > restores mute on reload, keeps fallback and rearms once after a fresh focus grant 3834ms
 Test Files  1 passed (1)
      Tests  1 passed | 55 skipped (56)
   Start at  09:05:55
```

Used cp to back up and restore, then cmp before green. The 55 skips in each filtered run are the other tests in that file. The full targeted run includes them.

## 真实运行

Cloud Linux, Node v24.22.3, Playwright driving preinstalled Chromium. The mini runner is absent. Commands below are the cloud equivalents. The browser scripts, logs and original PNGs are in the workspace archive `N-FIX-TOAST-POSITION-AND-DENIED-NOTICE-REPEAT.zip` and ignored `.reports/N-FIX-TOAST-POSITION-AND-DENIED-NOTICE-REPEAT/`. They are not embedded in Git. Paths in traces use the runtime output root /tmp/toasts, mapped to the archive root. See manifest.tsv for raw log lines, dimensions, SHA-256 and sizes.

```sh
npm ci --ignore-scripts --replace-registry-host=always
npm run rebuild-native:system
npm rebuild node-pty
npm run build:web
npm run build:renderer
bash /tmp/toasts/serve
node /tmp/toasts/run.cjs before zh close
node /tmp/toasts/run.cjs before en close
# after implementation
npm run build:renderer
bash /tmp/toasts/matrix
bash /tmp/toasts/english
bash /tmp/toasts/extras
bash /tmp/toasts/lists
```

The baseline used one server with separate profiles and settings per language. The final primary runs use isolated server data per language. Extra events use the E2E server's emit-agent-events route. No synthetic card markup, prompt, model call, approval, toast store manipulation or click routing override in the ticket scenarios. The official E2E suite is independent. Platform simulation installs __TAURI_INTERNALS__ with a native invoke stub. The on wrapper captures the actual notification:show subscriber. The domain observer records reports and forwards them. The unforced hit probe uses document.elementFromPoint and real Playwright clicks. Marker IDs, DOM, language, native request/result and PNG byte size are in each log. The archived driver reflects the last revision. Baseline had no extra tab round trip, composer assertion or animation wait. English Turn on and supplemental list runs wait on actual animation completion.

### Passed local checks

```text

npm run typecheck
typecheck exit=0
npx vitest run tests/renderer/{components/{toastPlacement,saasConnectorsSection}.test.tsx,guiFixerRegressions.test.tsx,utils/osNotification.test.ts,hooks/useCronOsNotification.uncFallback.test.tsx} --reporter=verbose >/tmp/toasts/final-unit 2>&1
 Test Files  5 passed (5)
      Tests  164 passed (164)
   Start at  09:08:58
   Duration  39.99s (tests 42%, transform 24%, import 20%, environment 14%, setup 1%)
npx eslint src/renderer/components/Toast.tsx src/renderer/components/features/settings/sections/SaaSConnectorFeedback.tsx src/renderer/components/toastReserve.ts src/renderer/utils/osNotification.ts tests/renderer/components/toastPlacement.test.tsx tests/renderer/guiFixerRegressions.test.tsx tests/renderer/hooks/useCronOsNotification.uncFallback.test.tsx tests/renderer/utils/osNotification.test.ts

/workspace/code-agent/src/renderer/components/Toast.tsx
  147:17  warning  Forbidden non-null assertion  @typescript-eslint/no-non-null-assertion

✖ 1 problem (0 errors, 1 warning)

exit=0
node scripts/check-design-system.mjs
✓ 设计系统门通过
exit=0
node scripts/check-copy.mjs
[check-copy] [tool-schema-cjk] scanned 159 schemas
[check-copy] 扫描 1789 个文件
[check-copy] ✓ 文案门通过
exit=0
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 602 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit=0
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit=0
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json
```

Run IDs final-types:2–4, result:1–2, final-static:1–96, final-unit:1–394. ESLint flagged the retained action non-null assertion, no errors. No ratchet changed. The prompt gate and receipt generation belong to the queue. Evidence classes are static-contract, hermetic-protocol, fault-injection and real-runtime (Chromium rendering with a simulated native boundary).

|Suite|Passed|Failed|Skipped|
|---|---:|---:|---:|
|tests/renderer/utils/osNotification.test.ts|56|0|0|
|tests/renderer/components/saasConnectorsSection.test.tsx|63|0|0|
|tests/renderer/hooks/useCronOsNotification.uncFallback.test.tsx|17|0|0|
|tests/renderer/components/toastPlacement.test.tsx|9|0|0|
|tests/renderer/guiFixerRegressions.test.tsx|19|0|0|

Selected individual results. The verbose log includes every case. Tests in the same file at the listed source lines supply the full assertion bodies.

|Run and line|Case|Assertion|Outcome|
|---|---|---|---|
|final-unit:199|restores mute on reload, keeps fallback and rearms once after a fresh focus grant|storage 1, then only info on reload, new grant unlocks one error|PASS|
|final-unit:212|clears a restored mute at startup only when the snapshot grants permission|startup grant removes key and listeners|PASS|
|final-unit:213|keeps in-memory mute on blocked storage, stale grant, timeout and unconfirmed success|stale read cannot rearm, only info remains|PASS|
|final-unit:214|dismisses the finite deniedNotice toast on window focus once permission becomes granted, coalesces simultaneous events, unbinds listeners, and allows re-raising on a subsequent denial|one check, listeners removed, fresh warning ID|PASS|
|final-unit:215|dismisses the finite deniedNotice toast on document visibilitychange to visible (ignoring hidden), unbinds listeners, and allows a subsequent denial to raise it again|hidden ignored, visible grant recovers|PASS|
|final-unit:216|dismisses the finite deniedNotice toast and unbinds listeners when getOsNotificationPermissionSnapshot reads granted directly|direct grant removes live notice|PASS|
|final-unit:217|keeps the finite toast while permission stays denied or unknown and preserves anti-nag after manual close or Turn on click|manual dismissal suppresses later denial|PASS|
|final-unit:224|(a) shows a sticky info toast for an unfocused task completion|sticky completion plus finite warning|PASS|
|final-unit:228|(b) shows a sticky info toast for a focused, visible meeting reminder|sticky info plus one warning|PASS|
|final-unit:235|keeps the latest meeting above the same actionable denial in zh|meeting node replaced, same warning node, two close buttons|PASS|
|final-unit:242|keeps the latest meeting above the same actionable denial in en|English labels and identical node checks|PASS|
|final-unit:246|(c) shows a warning for an unfocused meeting reminder only on return|one missed reminder after two focus events|PASS|
|final-unit:247|(d) shows a ten-second error toast immediately for a focused, visible task failure|one immediate failure and notice|PASS|
|final-unit:257|(d) shows a ten-second error toast for an unfocused task failure only on return|one return failure and notice|PASS|
|final-unit:264|(e) replaces the previous fallback toast with the latest one|only latest fallback ID changes|PASS|
|final-unit:265|(f) keeps the fallback toast after 60 seconds until closed|away timeout unmuted, visible expiry muted|PASS|
|final-unit:278|(g) repeated denials keep exactly one denial notice while it is open|one error with unchanged ID|PASS|
|final-unit:285|(h) does not re-show the notice the user already closed|one updated info card|PASS|
|final-unit:286|(i) shows the notice again only after a successful send with confirmed grant|unconfirmed success retains warning|PASS|
|final-unit:293|(j) shows no notice for a non-authorization failure reason|ordinary failure no warning|PASS|
|final-unit:300|(k) notice action opens Notifications settings and removes the notice|notification settings argument and removal|PASS|
|final-unit:301|keeps native denials and missed failures out of the chat toast stack|empty toast store|PASS|
|final-unit:302|only shows successful results from other conversations in the composer|other-session completion only|PASS|
|final-unit:303|suppresses completed chatNotice banner and TaskNotice while the session has a running background task|no native post for active background task|PASS|
|final-unit:304|anchors the global stack below headers and lets clicks pass through gaps|corner, gap and undo|PASS|
|final-unit:305|anchors connector info feedback in the same position|shared status with spinner and separate error|PASS|
|final-unit:306|anchors connector success feedback in the same position|shared success without spinner|PASS|
|final-unit:368|stays in top safe area when a bottom decision card is expanded|top, no bottom anchor|PASS|
|final-unit:369|stays in top safe area when workbench is in fullscreen focus mode|top anchor in focus|PASS|

Supplemental `after-{zh,en}-list.log:3–10` records a real wheel, an 8 px gap hitting an underlying DIV, an unforced Jump to bottom button click from 868 to 1298 and closing the warning. Lines 11–21 extend that check through reload, relaunch, focus grant, new denial and replacement.

### Failed and diagnostic observations

- Baseline reversal, overlap and repetition are the failing controls above. The first narrow navigation probe hit the header over the collapsed sidebar (sidebar.log:9–21). Navigation was performed at full width with both viewport captures retained. Setup also saw an unavailable server and a 401 during renderer rebuilding (setup-refused:1, setup401:1–5). Neither reached a meeting. The registry mirror rejected npm ci, so bootstrap used the documented registry substitution.
- `after-en-close.log:27–40` recorded a 4 px gap during replacement against an exact 8 px assertion. That run did not pass as a whole. The first and replacement buttons still hit, cards were separated and the warning insertion count stayed one. The entry animation translates 4 px for 140 ms (global.css:327–335,954). Independent settled English samples `after-en-turn.log:25–27` and `after-en-list.log:18–21` wait for animation completion and pass at 8 px. This failure is retained separately.
- Copy review found localized meeting, permission, settings and close controls, no internal command or file path in alerts. The focused preview renders the supplied Mermaid source as text (both preview logs:5–6). The decision names the sample file. The chat examples and status counters can be partly behind a toast. No changes to these unrelated surfaces.

### Public Playwright results

Initial run on 161541591, port 24290, using system Chromium 156 and ffmpeg exposed via temporary Playwright cache paths. The runtime diagnostic reported partial cache directories. Renderer built from the working tree. Test and screenshot baselines untouched. The two failures below are separate from the ticket-specific Chromium scenarios.

```text
npm run verify:browser-runtime && npm run test:swarm:e2e
e2e:16   - Chrome executable: /usr/bin/chromium
e2e:50   - Chrome executable: /usr/bin/chromium
e2e:611 Running 17 tests using 1 worker
e2e:919   ✓   1 tests/e2e/chat-long-session-entry-wheel.spec.ts:113:1 › 长会话打开过程中往上滚：滚轮落在还隐藏的列表上，显示后停在上翻处，不被拽回底部 (53.0s)
e2e:1188   ✓   2 tests/e2e/chat-long-session-entry-wheel.spec.ts:192:3 › 长会话换入更多卡片后，隐藏期和显示后的滚轮位移不漂移（标准回复） (46.9s)
e2e:1446   ✓   3 tests/e2e/chat-long-session-entry-wheel.spec.ts:192:3 › 长会话换入更多卡片后，隐藏期和显示后的滚轮位移不漂移（短回复） (51.6s)
e2e:1713   ✓   4 tests/e2e/chat-long-session-entry-wheel.spec.ts:231:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏未显示） (55.6s)
e2e:1968   ✓   5 tests/e2e/chat-long-session-entry-wheel.spec.ts:231:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏已显示） (50.3s)
e2e:1980   ✓   6 tests/e2e/design-canvas-conversational.e2e.spec.ts:91:1 › 从聊天点设计画布入口 → design-canvas tab 激活 + konva 画布非零尺寸渲染 (20.4s)
e2e:1991   ✓   7 tests/e2e/design-canvas-conversational.e2e.spec.ts:144:1 › 右栏能整栏收起，再从标题栏展开回原来的面板 (17.5s)
e2e:1996   ✓   8 tests/e2e/swarm-chain.spec.ts:75:1 › swarm event 从 EventBus 一路传到 DOM (8.1s)
e2e:2001   ✓   9 tests/e2e/swarm-chain.spec.ts:197:1 › dev route 拒绝格式非法的 body (6.4s)
e2e:2010   ✓  10 tests/e2e/swarm-chain.spec.ts:208:1 › pending launch request 会以内联卡片出现在聊天区 (9.7s)
e2e:2046   ✓  11 tests/e2e/swarm-chain.spec.ts:275:3 › delegated image pixels are visible in the parent timeline after reloading (1 images) (30.4s)
e2e:2084   ✓  12 tests/e2e/swarm-chain.spec.ts:275:3 › delegated image pixels are visible in the parent timeline after reloading (3 images) (39.4s)
e2e:2103   ✘  13 tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (47.9s)
e2e:2122   ✘  14 tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (retry #1) (43.2s)
e2e:2141   ✘  15 tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (38.7s)
e2e:2161   ✘  16 tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (retry #1) (47.8s)
e2e:2169   ✓  17 tests/e2e/workbench-overview-preview-first.spec.ts:143:1 › 右栏概览空态保持轻量，旧的清单外壳已移除 (20.5s)
e2e:2181   ✓  18 tests/e2e/workbench-overview-preview-first.spec.ts:166:1 › 右栏概览有产物时：四模块分区稳定，点击后一步进入原生 preview tab (25.2s)
e2e:2207   ✓  19 tests/e2e/workbench-overview-preview-first.spec.ts:233:1 › HTML preview persists a script-rendered checklist across reopen and standing refresh (1.5m)
e2e:2212     Error: expect(locator).toHaveScreenshot(expected) failed
e2e:2214     Locator: locator('.h-screen')
e2e:2215       5578 pixels (ratio 0.01 of all image pixels) are different.
e2e:2283     Error: expect(locator).toHaveScreenshot(expected) failed
e2e:2285     Locator: locator('.h-screen')
e2e:2286       5578 pixels (ratio 0.01 of all image pixels) are different.
e2e:2354     Error: expect(locator).toHaveScreenshot(expected) failed
e2e:2356     Locator: locator('.h-screen')
e2e:2357       5096 pixels (ratio 0.01 of all image pixels) are different.
e2e:2425     Error: expect(locator).toHaveScreenshot(expected) failed
e2e:2427     Locator: locator('.h-screen')
e2e:2428       5096 pixels (ratio 0.01 of all image pixels) are different.
e2e:2494   2 failed
e2e:2497   15 passed (13.4m)
e2e:2501 Scans: 17; rules with violations: 5; violating nodes: 343.
```

The full run reported 343 axe nodes in five rule categories across 17 scans. This is a suite-level diagnostic. No assertion about accessibility of unrelated screens. The CI image pull returned Forbidden. Automatic approval review rejected downloading Playwright Chromium under the cloud browser rule. Both repair rounds used the preinstalled browser. Only the failing spec was rerun against the same product tree at 4cbd2204f. No screenshot tolerance, snapshot, test or dependency edits.

```text
source /tmp/toasts/env
export FONTCONFIG_FILE=/tmp/ci-fonts/fonts.conf
npm run verify:browser-runtime && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/visual-shotbase.spec.ts --output=/tmp/visual-repair --reporter=list --retries=0
repair1:16   - Chrome executable: /usr/bin/chromium
repair1:567 Running 2 tests using 1 worker
repair1:631   ✘  1 tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (47.1s)
repair1:652   ✘  2 tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (54.2s)
repair1:657     Error: expect(locator).toHaveScreenshot(expected) failed
repair1:659     Locator: locator('.h-screen')
repair1:660       1362 pixels (ratio 0.01 of all image pixels) are different.
repair1:728     Error: expect(locator).toHaveScreenshot(expected) failed
repair1:730     Locator: locator('.h-screen')
repair1:731       1075 pixels (ratio 0.01 of all image pixels) are different.
repair1:797   2 failed
source /tmp/toasts/env
export FONTCONFIG_FILE=/tmp/ci-fonts/latin.conf
npm run verify:browser-runtime && npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/visual-shotbase.spec.ts --output=/tmp/visual-second --reporter=list --retries=0
repair2:16   - Chrome executable: /usr/bin/chromium
repair2:567 Running 2 tests using 1 worker
repair2:629   ✓  1 tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (37.5s)
repair2:646   ✓  2 tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (36.6s)
repair2:648   2 passed (1.8m)
```

The first environment repair used isolated Linux fonts including WenQuanYi, IPAGothic and Unifont. The second used RGB subpixel rendering and full hinting with slight hinting for Liberation. The font probe measured the unchanged sidebar and found all three sampled areas pixel-identical to the baseline (suite-fonts.txt:3–5). The first two run summaries are suite-e2e.txt and suite-repair1.txt. The final results are suite-repair2.txt. Each line includes the original raw file and line. Both failing cases passed in round two. Combined coverage is 17 distinct passed, no outstanding failures, zero skipped. The full suite was not rerun as a single green job.

### Unrun and pending

- probe:1 was MISSING. NOT_RUN gates:fast / private-inputs / mini
- The mini-only neo-realrun, mq-focus.py, private screenshot and macOS native checks are unavailable here. No full renderer directory run, real OS settings mutation, CI result or downstream gate claim. No CI job proves anything outside its explicit checks.
- Downstream mini and CI remain pending, including the private gate on delivered HEAD. This evidence does not imply human approval.

## Acceptance self-check

- [x] 3143c2bd061ca811 ①.1 — real corner, hit, scroll, list, composer, preview and decision measurements plus mounted connector coverage.
- [x] ①.2 — fresh profile Close and Turn on, key read-back, finite expiry, grant-only recovery and negative controls.
- [x] ①.3 — two focused events and separate away flush, including the animation observation above.
- [x] ①.4 — browser pairs, new mounted and unit cases, red/restore control.
- [x] 5–6 — measured gain and mutation references.
- [ ] Mini-only and downstream verification.

## 任务书缺什么、我假设了什么

I used the existing ten-second foreground notification interval for the actionable warning. A timeout while away leaves a pending reminder that gets a fresh interval on return. Blocked profile storage preserves in-memory suppression only. The latest meeting retains its existing lifetime. A shared body portal avoids transformed settings ancestors. Layout measures the header and controls and clips long stacks to a scrollable region in the upper half. The existing footer contract stays at zero. The local runs use Linux system Chromium with isolated server data and zh/en settings because the mini runner is unavailable. No approval, host, routing, model input, baseline or prompt version changes.

Archive inventory: manifest.tsv:2–89 (88 original PNGs).
