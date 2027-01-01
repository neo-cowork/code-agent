# N-P3-1231-UX-APPROVAL-PERM-B1-A07467-SYSTEMIC

基线为开工 fetch 的 origin/main `3ebb299f0bf6044cf6f9550d723f0e2618df8f5e`。Linux x64，Node v24.22.3。以下运行 ID 为本地标签，原始日志位于本机 `.reports/p3/<ID>`，摘录随文保留。源码与测试行号相对仓库根目录。

- B = `b4f20beeba8b3c2964188b93185ed495e9c354ac`，静态门、focus、浏览器构建。C = `6aacdcff0cc4307a8b17df57f72a9cacaab67b97`，只增加测试等待，应用与 B 字节一致。park、red、green、full 均用 C，red 仅临时改回 120 秒。
- d00863680b049ccd [①] runtime | "合并的反馈：FB-2179, FB-2239, FB-2361, FB-2364, FB-2380, FB-2381, FB-2458, FB-2601；逐条对照现状，已不复现的写明，仍在的在共用处一次修掉"
- fec5ccb5485759cf [②] measure | "Expected gain: 同一屏幕/工具/代码路径的 P3 一次修完，不再逐条立单"

## PR #5564 中文模板返修（2027-01-01 UTC）

上一版 `4b253eac7410d4715b6f00e618f43e9be4104dc2` 的 [Swarm smoke 53105397297 / 164447426547](https://github.com/neo-cowork/code-agent/actions/runs/53105397297/job/164447426547) 第 26 步 Renderer CJK expanded ratchet 失败。GitHub API 同版检查快照（本节运行 ID 均在 `.reports/p3/cjk/`）ci-old:1–26 共 21 项成功、4 项跳过、1 项失败。六个 Vitest 分片和 Swarm full 成功。smoke-old:25–43 显示普通 CJK 门通过，扩展门后续检查跳过。日志下载返回 403，以下红行来自同一提交本地执行。

修复提交 `d16cb43d7b1d518e69c6c97cada6c784fc0b3a7b`。仅在 `src/renderer/i18n/envAssist.ts:42,106` 增加中英文模板，`src/renderer/components/PermissionDialog/WritebackFields.tsx:84–94,240` 使用现有 interpolate。日期计算、编辑态、测试、基线和容差均未改动。

|输入与预期|实测和原始行号|
|---|---|
|原组件含全角括号，基线允许新增 0 条|旧版 red:3 命中 1 条，退出 1。移入词典后 green:17,20 两门均退出 0|
|纽约 2026-03-07 23:30，3 月 6–10 日每天 15:00 / 16:00 两行，横跨夏令时|unit:4–5，中文两行依次无后缀、（今天）、（明天）、（后天）、无后缀。英文两行依次无后缀、` (today)`、` (tomorrow)`、` (in 2 days)`、无后缀。20 个字段全部精确匹配，断言见 tests/renderer/components/permissionCard.writebackEdit.test.tsx:187–213|
|真实组件、审批编辑和提醒更新回归|unit:109–110,326–327 三文件 95 通过、0 失败、0 跳过|
|类型、静态规则及文案门|types:5、eslint:1、check-copy:7、check-design-system:65、host-chinese-error-ratchet:4、attention-budget-ratchet:4 均通过|
|重建 web 和 renderer，日历审批中英文、亮暗快照与完整浏览器套件|swarm:2405,2533,2767,2785,2831 全部 34 项首轮通过，0 失败、0 跳过。2835 的 axe 记录单列，39 次扫描有 5 类、503 个节点命中|

```sh
node scripts/ci/renderer-cjk-expanded-ratchet.mjs
npm run lint:renderer-cjk-literal-ratchet
TZ=America/New_York npx vitest run tests/renderer/components/permissionCard.writebackEdit.test.tsx tests/renderer/components/permissionCard.reminderUpdate.test.tsx tests/renderer/components/envAssistCard.test.tsx --reporter=verbose
GOMAXPROCS=2 npm run typecheck
npx eslint src/renderer/components/PermissionDialog/WritebackFields.tsx src/renderer/i18n/envAssist.ts
# 使用下节已验证的 Chromium 148 与 Liberation Sans 2.1.5 环境
npm run verify:browser-runtime && npm run test:swarm:e2e
```

```text
[renderer-cjk-expanded-ratchet] ✗ src/renderer/components/PermissionDialog/WritebackFields.tsx:93:32 [formattedDatetime] `${absolute}（${relative}）` current=1 > baseline=0 请移入 src/renderer/i18n/
[renderer-cjk-literal-ratchet] ✓ 等于基线，通过（未新增）
[renderer-cjk-expanded-ratchet] ✓ 30 条与基线一致
 ✓ tests/renderer/components/permissionCard.writebackEdit.test.tsx > PermissionCard · mail_send 改一改再发 > labels both local calendar rows across spring DST (zh) 255ms
 ✓ tests/renderer/components/permissionCard.writebackEdit.test.tsx > PermissionCard · mail_send 改一改再发 > labels both local calendar rows across spring DST (en) 271ms
 Test Files  3 passed (3)
      Tests  95 passed (95)
  ✓  17 [chromium] › tests/e2e/permission-allowlist.spec.ts:264:3 › 日历审批预览双语本地化且有 title 时隐藏 UID + 多行 delegate_session 不丢行 · zh (11.8s)
  ✓  19 [chromium] › tests/e2e/permission-allowlist.spec.ts:264:3 › 日历审批预览双语本地化且有 title 时隐藏 UID + 多行 delegate_session 不丢行 · en (16.9s)
  ✓  30 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (39.1s)
  ✓  31 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (41.5s)
  34 passed (18.4m)
Scans: 39; rules with violations: 5; violating nodes: 503.
```

本轮不重复启动 mini。私有 gates:fast 和②③④由 mini 办理，结果须绑定最新交付版本。上版 CI 仅用于失败归因，新 HEAD 以新运行的各 job 为准。

## 首次返修复验（2027-01-01 UTC）

复验提交 `6a213678adca57e1001b47a9291f3f6e38d86997`。本轮仅更新本文。复验运行 ID 对应本机 `.reports/p3/rework/<ID>`。下文的初次失败保留作对照。

### 亮暗两项的根因与对照

判定为云端浏览器与字体环境差异。固定同一份 dist、同一审批场景、1440×900、同一组 expected，替换运行环境后两主题均通过。未修改产品、测试、遮罩、阈值、截图或基线。用 `git diff --exit-code 3ebb299f0 HEAD -- tests/e2e/visual-shotbase.spec.ts tests/e2e/visual-shotbase.spec.ts-snapshots` 核对与开工基线相同。

|运行 ID 与原始行号|浏览器与字体输入|亮色差异像素|暗色差异像素|观测|
|---|---|---:|---:|---|
|原 e2e2:3059,3130|系统 Chromium 156.0.8078.79 和默认字体|5578|5096|侧栏、页头、卡片、输入区都出现字形差异|
|原 visual:633,696|156，独立字体目录含 Liberation Sans 1.07.4|1097|831|卡片区域分别还差 305、223|
|本轮 visual:616,679|仅换 Chromium Headless Shell 148.0.7778.0|27|2|两个主题审批卡区域均为零，剩余均在成员条|
|本轮 verified:583,606,608|148，同一组字体中改用系统 Liberation Sans 2.1.5|通过|通过|两项原始断言均通过，禁用重试|

每项分母为 1,296,000 像素。comparison:1–8 用 pngjs 解码各组 expected、actual、diff。expected 与仓库 PNG 像素全同。使用 Playwright 默认的 pixelmatch 0.2 独立复算，逐点核对 diff 红点，六张失败图的掩码不一致数全为零。统计分区先取 x < 240 侧栏，再取 y < 100 页头和 600 ≤ y < 760 卡片带，其余归入其他。bounds:1–2 最后两张失败图的红点仅在亮色 x=536–546、y=766–775 和暗色 x=539–541、y=766–774。对应 `src/renderer/components/features/expert/SessionMemberBar.tsx:381–389` 的「1 个代理 · 完成」。rowlog:1,12 在 148 独立渲染同一 11px 文本，CDP 报告两版均为 Liberation Sans 与文泉驿各 5 个字符，行宽从 73.34375 变成 73.953125 CSS px。

```text
light 6de66ae008fc5c0d4ee09a9d5af0a860152beb3e4a3c5c99c9d08af7a9bcded4
test-results 1440 900 baseline identical true pixelmatch 5578 diff red 5578 mask discrepancies 0 sidebar/header/card/other [ 1675, 1126, 1642, 1135 ]
.reports/p3/visual-out 1440 900 baseline identical true pixelmatch 1097 diff red 1097 mask discrepancies 0 sidebar/header/card/other [ 281, 197, 305, 314 ]
.reports/p3/rework/out 1440 900 baseline identical true pixelmatch 27 diff red 27 mask discrepancies 0 sidebar/header/card/other [ 0, 0, 0, 27 ]
dark 435eb16dd0c645ba3616d41d9b924a177d2f7a0cb421f926eb077e2b4157fcba
test-results 1440 900 baseline identical true pixelmatch 5096 diff red 5096 mask discrepancies 0 sidebar/header/card/other [ 1844, 1115, 1527, 610 ]
.reports/p3/visual-out 1440 900 baseline identical true pixelmatch 831 diff red 831 mask discrepancies 0 sidebar/header/card/other [ 401, 175, 223, 32 ]
.reports/p3/rework/out 1440 900 baseline identical true pixelmatch 2 diff red 2 mask discrepancies 0 sidebar/header/card/other [ 0, 0, 0, 2 ]
rework/out/visual-shotbase-危险命令审批卡-·-light-chromium/dangerous-command-approval-light-diff.png 27 x 536 546 y 766 775
rework/out/visual-shotbase-危险命令审批卡-·-dark-chromium/dangerous-command-approval-dark-diff.png 2 x 539 541 y 766 774
      27 pixels (ratio 0.01 of all image pixels) are different.
      2 pixels (ratio 0.01 of all image pixels) are different.
  ✓  1 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (47.3s)
  ✓  2 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (49.2s)
  2 passed (1.8m)
```

### 复验环境与命令

Playwright 1.60.0 的 chromium-headless-shell revision 1223 对应 148.0.7778.96。官方 CDN 返回 HTTP 403，本次通过 npm 包 `@sparticuz/chromium@148.0.0` 取得同一主版本的 Linux x64 无头二进制 148.0.7778.0。仅解压 chromium.br，不使用该包提供的启动参数。versions:11–13 记录字体、版本和二进制 SHA-256 `19d04ecc759247c060f0d581afd3b535bcf36570425f32ac7742d9b0be29afd5`。browser 诊断能执行，仍提示官方缓存不全。未伪造安装完成标记。

沿用初次运行的隔离 Fontconfig 配置，在 `lib2.conf` 仅列出系统 `/usr/share/fonts/truetype/liberation` 与临时字体目录的 `truetype/wqy`、`truetype/freefont`、`opentype`，排除旧版 Liberation。其余字体为 fonts-wqy-zenhei 0.9.45-8、fonts-freefont-ttf 20211204+svn4273-2、fonts-ipafont-gothic 00303-21、fonts-unifont 15.1.01-1。使用 RGB 子像素配置与文泉驿 25、64 规则，不加载工作机的 52-orbit-os 替换规则。配置仅用于子进程，未改系统设置或仓库依赖。

```sh
d=.reports/p3/rework
export CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 NO_COLOR=1
export PLAYWRIGHT_BROWSERS_PATH="$PWD/$d/pw" FONTCONFIG_FILE="$PWD/$d/lib2.conf" E2E_DISABLE_VIDEO=1
# 在 PLAYWRIGHT_BROWSERS_PATH 下将 chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell 指向上述二进制。
E2E_SKIP_BUILD=1 npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/visual-shotbase.spec.ts --output="$d/verified-out" --reporter=list --retries=0
npm run verify:browser-runtime && npm run test:swarm:e2e
TZ=America/New_York npx vitest run tests/unit/host/runtime/envResumePark.test.ts tests/unit/host/runtime/envResumeCalendarAsk.test.ts tests/unit/host/permissions/envAssist/loginExpiredRecovery.test.ts tests/renderer/components/envAssistCard.test.tsx tests/renderer/components/permissionCard.writebackEdit.test.tsx tests/renderer/components/permissionCard.reminderUpdate.test.tsx tests/renderer/components/sessionMemberBar.test.tsx tests/renderer/hooks/useSessionAgentRows.retryReplaced.test.tsx tests/renderer/components/permissionCard.feishuReadAcceptance.test.tsx tests/unit/agent/nativeConnectorPreload.test.ts tests/unit/task/taskManagerBackgroundCompletion.test.ts tests/unit/task/taskManagerApprovalNotification.test.ts --reporter=verbose --maxWorkers=2
GOMAXPROCS=2 npm run typecheck
```

regression:248,327,1041–1042,1092,1278–1279,1538–1539 对应五分钟恢复、157 秒只审批一次、夏令时双语起止行、独立登录时限、双语到期提示和总数。35 项为 macOS 专属连接器套件，原 platform 模拟结果单列。swarm 重新构建 web 与 renderer，swarm:2730,2857 中英文日历审批通过，3081,3099 亮暗首轮通过。swarm:1732,3151–3158 长会话滚轮场景首轮预期骨架屏不可见，实际可见，2000 自动重试通过。3179–3185 显示全套退出 0，33 通过、1 flaky、0 失败。axe 报告单列，未声称无违规。types:2–5 类型检查退出 0。

```text
 Test Files  11 passed | 1 skipped (12)
      Tests  226 passed | 35 skipped (261)

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit=0
  ✓  31 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (39.5s)
  ✓  32 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (44.8s)
  1 flaky
    [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏未显示）
  33 passed (18.7m)
Scans: 39; rules with violations: 5; violating nodes: 503.
```

本轮按原单在根目录重新执行一次私有输入探针，输出 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。未加载私有数据，待队列在交付 HEAD 补跑。②③④、原生 macOS、队列提示词门与 CI 均单列待验。


## 验收条件对照

> ① Merged feedback FB-2179, FB-2239, FB-2361, FB-2364, FB-2380, FB-2381, FB-2458, FB-2601: compare each with current behaviour, state which no longer reproduce, and fix the remaining ones once in the shared place. Evidence: an eight-row table with verdict, the anchor re-run on your tree, and the passing test name or item number. If a "fixed" verdict turns out wrong, say so and report it instead of widening the change.

① 源码锚点用 `rg -n -F '<标识符>' <路径>` 复核，下表结果限于自动化覆盖。

|报告|结论，输入、预期与实测|重查的源码锚点（仓库相对路径）|验证|
|---|---|---|---|
|FB-2179|未复现。混合结果保留失败原因，同名重试成功后旧失败行消失，符合预期|src/renderer/components/features/expert/SessionMemberBar.tsx:215 mixedOutcomeSummary|sessionMemberBar / uses the panel label in mixed counts，useSessionAgentRows.retryReplaced / measured shape|
|FB-2239|未复现。后台补报无耗时，审批横幅显示任务标题，命令仍留在同意卡|src/host/task/backgroundTaskTerminal.ts:64 isBackgroundCompletionWake(sessionId)，src/host/services/infra/approvalNotification.ts:46 readApprovalTaskName|taskManagerBackgroundCompletion / sends one late sub-task completion banner without a duration line，taskManagerApprovalNotification / names the spreadsheet action|
|FB-2361|未复现。157 秒后授权，同一 Calendar 读仍只申请一次，参数改变或过期重新询问|src/host/permissions/parkedCallApproval.ts:81 PARKED_CALL_APPROVAL_TTL_MS|envResumeCalendarAsk / delayed grant after 157s，含 act 操作，不能证明②|
|FB-2364|复现旧窗口失效，共用等待器与卡片已改，300 秒授权恢复一次|src/shared/constants/envResume.ts:7 ENV_RESUME_TIMEOUT_MS，src/host/runtime/envResumeWaiter.ts:100 armDeadline，src/renderer/components/features/chat/EnvAssistCard.tsx:184 autoResumeSuffix|⑤⑥，②待验|
|FB-2380|原缺提示。停车且允许按钮可见时显示，拒绝、完成、非停车均隐藏|src/renderer/components/features/chat/EnvAssistCard.tsx:191 helperScreenRestartHint，202–203、238 showWindowHint|⑤，③待验|
|FB-2381|原只有绝对时间。审批开始和结束行均追加本地相对日期，回复时区留给 FB-2611|src/renderer/components/PermissionDialog/WritebackFields.tsx:83 formattedDatetime|⑤，④待验|
|FB-2458|原入口已移除。读取卡展示范围，允许后保存为 allow_standing|src/renderer/components/PermissionDialog/PermissionCard.tsx:548 connectorReadScope|permissionCard.feishuReadAcceptance / allowing the read card remembers it，点击前范围依据源码|
|FB-2601|模拟平台下未复现。Mail、Reminders 返回 -1743 后下轮仍可读取|src/host/connectors/nativeConnectorIntent.ts:156–166 supportsPermissionRetry|nativeConnectorPreload / keeps the Reminders read，keeps the Mail read tool on the next turn|

> ② Expected gain: P3 issues on the same screen/tool/code path are fixed in one pass instead of one ticket each. The user observes that allowing Calendar well after 2 minutes still finishes the task with no further click in Neo — proven by a real run with the current dogfood model (`~/.ship/grab/realrun-dev-model`). Prompts: ZH「明天日历上有什么安排？」 / EN "What's on my calendar tomorrow?" Approve only the calendar read card. Keep the bridge at status 0 until at least 150 s after the "armed" log line, then set 3. Must exercise `armEnvResumeOnPark` in `src/host/runtime/envResumeWaiter.ts`. Quote `Environment auto-continue armed` and `Environment auto-continue continuing` with timestamps, no `Environment auto-continue stopped` between them, one `pending_approvals`/`permission_request` for the read, and the reply naming the seeded event.

② **NOT_RUN mini**。对照指标为授权后 5 秒内无需再操作而恢复的停车次数 / 同条件停车总数。C 的相同 harness、相同输入（env-run，Mail 测试工具，先红，300000 ms 后放行），观察至 305000 ms。旧时限 red 为 0/1，新时限 green 为 1/1，另推进 600000 ms 仍为一次。见反向变异与 tests/unit/host/runtime/envResumePark.test.ts:54–73。此对照只隔离等待时限。真实 Calendar 前后样本均为 0，无法计算完成率、实际延迟或后续立单率。

> ③ While ② is parked, a screenshot in each language shows the sentence, the auto-continue promise, the hidden-window line and the allow button, with the UI language visible. Path: `PermissionEnvAssistCard`. DB proof: `messages` row whose metadata has `envAssist` with `parkedToolCallId`.

③ **NOT_RUN mini**。无真实截图或数据库行。B focus:132–137 和 tests/renderer/components/envAssistCard.test.tsx:255–303 仅覆盖真实组件配合模拟 IPC 的双语显示与隐藏条件。

> ④ Same instances, status 3: ZH「帮我在日历上建一个日程：明天下午三点到四点，和设计组对稿。」 / EN "Add a calendar event for tomorrow from 3 to 4 pm: design review with the design team." The card's start and end rows end with the relative day; screenshot both languages. Path: `WritebackFieldsView`; proof: the `calendar_create_event` permission request. Approve that one card only and show the stub received a single create.

④ **NOT_RUN mini**。无建日程批准、截图或单次写入凭据。B focus:4–5 的组件输入为纽约 2026 年 3 月 7 日 23:30，3 月 6–10 日 15:00 / 16:00。两行均按预期仅对 7–9 日加后缀，包括跨 3 月 8 日夏令时。英语 +2 遵循 Intl 输出 ` (in 2 days)`。

> ⑤ Automated tests through the existing harness and real components: a grant at 300_000 ms (literal) resumes once; after the fast phase the probe runs at most 13 times per minute; the 10-minute deadline still stops with `timeout` and manual Continue works; the offline and sign-in windows are unchanged; the card flips copy at the deadline in both languages and hides the window line on denied, resolved and non-parked cards; relative day for today, +1, +2, +3, yesterday and across a daylight-saving change. Keep the 157 s approval-reuse test's single-approval assertions; update only its stale window comments. In `loginExpiredRecovery.test.ts`, the case named `login_expired waiter window covers OAUTH_FLOW_TIMEOUT_MS (300s), not 120s default` advances by `ENV_RESUME_TIMEOUT_MS + 10_000`, which would now pass the 300 s sign-in window: use the literal 130_000 its own comment describes and keep every assertion.

⑤ 见下方测试明细。等待器入口 `armEnvResumeOnPark`，tests/unit/host/runtime/envResumePark.test.ts:54–115 校验前两分钟 120 次，之后逐分钟 11–13 次（最后一段至 599999 ms），600000 ms 报 timeout，手动继续完成。离线从 5000 ms 起至原截止点前 119 次。登录用 tests/unit/host/permissions/envAssist/loginExpiredRecovery.test.ts:614–644，130000 ms 仍可恢复，独立 300 秒超时。tests/unit/host/runtime/envResumeCalendarAsk.test.ts:398–472 保留 157 秒用例所有断言，仅更新过时的描述与注释。

> ⑥ Reverse mutation: restore `ENV_RESUME_TIMEOUT_MS` to 120_000 → the 300_000 ms test goes red. Paste the raw red lines under `## 反向变异`, restore from a backup copy (not `git checkout -- <file>`), show green again.

⑥ **PASS**。同一用例先红后绿，见下。

## 反向变异

```sh
file=src/shared/constants/envResume.ts
d=.reports/p3
cp "$file" "$d/backup"
sed -i 's/ENV_RESUME_TIMEOUT_MS = 600_000/ENV_RESUME_TIMEOUT_MS = 120_000/' "$file"
npx vitest run tests/unit/host/runtime/envResumePark.test.ts -t 'grant at 300_000' --reporter=verbose --fsModuleCache
cp "$d/backup" "$file"
cmp "$d/backup" "$file"
npx vitest run tests/unit/host/runtime/envResumePark.test.ts -t 'grant at 300_000' --reporter=verbose --fsModuleCache
```

red:13–15,32–46,53 退出 1，green:14,30 退出 0。14 项为 -t 未选，park 全文件另跑。

```text
WARN ["Environment auto-continue stopped",{"runId":"env-run","sessionId":"env-session","reason":"timeout"}]
 × tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > resumes once for a grant at 300_000 ms without a second action 1451ms
   → expected +0 to be 1 // Object.is equality
 FAIL  tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > resumes once for a grant at 300_000 ms without a second action
AssertionError: expected +0 to be 1 // Object.is equality

- Expected
+ Received

- 1
+ 0

 ❯ tests/unit/host/runtime/envResumePark.test.ts:68:55
     66|     f.green();
     67|     await vi.advanceTimersByTimeAsync(5_000);
     68|     await vi.waitFor(() => expect(f.counts().resumes).toBe(1));
       |                                                       ^
     69|     await f.resumeIdle();
      Tests  1 failed | 14 skipped (15)
 ✓ tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > resumes once for a grant at 300_000 ms without a second action 428ms
      Tests  1 passed | 14 skipped (15)
```

## 真实运行

**未运行**。云端不加载 mini 的模型选择、凭据或脚本。未启动 neo-realrun，未通过 /api/settings 启用并回读 Calendar。没有模型名、实例、原始对话、桥调用、授权请求 ID、决策、收据或 UI 缺陷观察。没有点击原生授权或系统设置。下游需以同一交付版本在 mini 运行两种语言，只有 macOS 应答由回环桥模拟，Neo 和模型应使用真实运行。预定入口如下，尚无实际执行记录。

```sh
node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --out "$OUT_ZH" --lang zh
node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --out "$OUT_EN" --lang en
```

每个实例使用独立桥和输出目录，按②至④限定的目标与审批范围取证。现有证据档位为 static-contract、hermetic-protocol、fault-injection，未计 real-runtime。

## 本地检查与原始记录

### 已通过

- C，full:548–549、4893 对应 FB-2179，3080、5524–5525 对应 FB-2239，1652、1759 对应 FB-2361，5028 对应 FB-2458。FB-2601 在 full:2465–2467 受 tests/unit/agent/nativeConnectorPreload.test.ts:79–81 的 darwin 限制跳过，另用 platform:30–32,44 补测。仅在单独 Vitest worker 的 setup 中模拟 process.platform，使用原测试自带的 AppleScript、桥与设置替身，35/35 通过。未验证 Mac 原生连接器。
- C，full:4–5、434–437、568、3566、3569、3584 分别为日期、卡片、登录、晚授权、降频与离线测试。组件安装 full:283–294，提醒更新 full:5432–5433、5463–5464。park:23,26,30,82–83 为等待器文件复跑。B 的 focus 用 `TZ=America/New_York` 运行，full 用默认时区。
- C，reap:19,37 进程持有者退出后恢复，kill:2597,2876 重启与回退。两次补跑仅调整 Linux 进程回收和测试打包时间，不改断言或产品截止时间。full 合并两个重跑去重后 874 通过、0 失败、47 跳过。platform 单列，不重复计入 Linux 结果。
- B，types:2–3、host-chinese-error-ratchet:4、attention-budget-ratchet:4、check-copy:7、check-design-system:65 均退出 0。C，lintC:1 退出 0。设计系统未超 scripts/design-system-baseline.json。

```sh
export CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 NO_COLOR=1
npm run typecheck
npx eslint $(git diff --name-only origin/main -- '*.ts' '*.tsx')
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
node scripts/check-copy.mjs
node scripts/check-design-system.mjs
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
TZ=America/New_York npx vitest run tests/unit/host/runtime/envResumePark.test.ts tests/renderer/components/envAssistCard.test.tsx tests/renderer/components/permissionCard.writebackEdit.test.tsx --maxWorkers=2 --reporter=verbose
npx vitest run tests/unit/host/runtime/envResumePark.test.ts --reporter=verbose --fsModuleCache
npx vitest run tests/unit/host/runtime tests/unit/host/permissions/envAssist tests/renderer/components/envAssistCard.test.tsx tests/renderer/components/permissionCard.writebackEdit.test.tsx tests/renderer/components/permissionCard.reminderUpdate.test.tsx tests/renderer/components/sessionMemberBar.test.tsx tests/renderer/hooks/useSessionAgentRows.retryReplaced.test.tsx tests/renderer/components/permissionCard.feishuReadAcceptance.test.tsx tests/unit/agent/nativeConnectorPreload.test.ts tests/unit/task/taskManagerBackgroundCompletion.test.ts tests/unit/task/taskManagerApprovalNotification.test.ts --reporter=verbose --fsModuleCache
# reap 和 kill 的运行包装器
python3 -c '
import ctypes, os, sys
assert ctypes.CDLL(None).prctl(36,1,0,0,0) == 0
pid = os.spawnvp(os.P_NOWAIT,sys.argv[1],sys.argv[1:])
while True:
    child, status = os.wait()
    if child == pid:
        sys.exit(os.waitstatus_to_exitcode(status))
' npx vitest run tests/unit/host/runtime/durableRunKernel.test.ts --reporter=verbose
# 同一包装器执行
npx vitest run tests/unit/host/runtime/envResumeKill.test.ts --hookTimeout=120000 --reporter=verbose
# platform 的测试专用 setup 文件只含下行 JS
# Object.defineProperty(process, 'platform', {value:'darwin'});
node --input-type=module -e "import {startVitest} from 'vitest/node'; const ctx=await startVitest('test',['tests/unit/agent/nativeConnectorPreload.test.ts'],{run:true,watch:false,reporters:['verbose'],setupFiles:['./tests/setup.ts','./.reports/p3/mock-platform.mjs']});await ctx.close();"
```

```text
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

eslint exit=0
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
[check-copy] ✓ 文案门通过
✓ 设计系统门通过
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
      Tests  15 passed (15)
      Tests  31 passed (31)
      Tests  26 passed (26)
 ✓ tests/unit/agent/nativeConnectorPreload.test.ts > native connector preload from enabledNative > keeps the Reminders read on the next turn after -1743 from probe_access 25ms
 ✓ tests/unit/agent/nativeConnectorPreload.test.ts > native connector preload from enabledNative > keeps the Reminders read on the next turn after -1743 from list_reminders 12ms
 ✓ tests/unit/agent/nativeConnectorPreload.test.ts > native connector preload from enabledNative > keeps the Mail read tool on the next turn after -1743 so get_status can refresh post-grant readiness 27ms
      Tests  35 passed (35)
 ✓ tests/renderer/components/permissionCard.writebackEdit.test.tsx > PermissionCard · mail_send 改一改再发 > labels both local calendar rows across spring DST (zh) 762ms
 ✓ tests/renderer/components/permissionCard.writebackEdit.test.tsx > PermissionCard · mail_send 改一改再发 > labels both local calendar rows across spring DST (en) 244ms
 ✓ tests/renderer/components/envAssistCard.test.tsx > EnvAssistCard > replaces the parked promise at the notice deadline (zh) 23ms
 ✓ tests/renderer/components/envAssistCard.test.tsx > EnvAssistCard > replaces the parked promise at the notice deadline (en) 7ms
 ✓ tests/renderer/components/envAssistCard.test.tsx > EnvAssistCard > says the task picks back up by itself only for the parked run (zh) 33ms
 ✓ tests/renderer/components/envAssistCard.test.tsx > EnvAssistCard > says the task picks back up by itself only for the parked run (en) 72ms
 ✓ tests/renderer/components/sessionMemberBar.test.tsx > SessionMemberBar（折叠 chip） > uses the panel label in mixed counts and keeps the failed name and step limit in the tooltip 9ms
 ✓ tests/unit/host/permissions/envAssist/loginExpiredRecovery.test.ts > N-ENV-ASSIST-S7-RELOGIN layered recovery (ToolExecutionEngine -> toolResolver -> envAssist.ipc -> envResumeWaiter -> continueParkedDurableRun) > login_expired waiter window covers OAUTH_FLOW_TIMEOUT_MS (300s), not 120s default 96ms
CALENDAR_ASK_157S {"elapsedMs":160050,"permissionRequestCount":1,"connectorCalls":2,"resumes":1,"replayedToolResult":{"toolCallId":"cal-ask-call-1","success":true,"output":"现在：2027-01-01 周五 03:29 (UTC+0)；时区：UTC。以下时间均按该时区显示。\n日历事件 (1)：\n- [Work] Tomorrow design review\n  2026-12-15 周二 10:00 (UTC+0) -> 2026-12-15 周二 11:00 (UTC+0)"},"calendarDecisions":["user","parked_call_approval"]}
 ✓ tests/unit/host/runtime/envResumeCalendarAsk.test.ts > calendar perm_calendars park reuses the user approval once on continueEnvBlockedRun replay > delayed grant after 157s (past fast polling, within 600s TTL): production grant handler re-arms auto-resume ~1s later with 1 total approval 1583ms
 ✓ tests/unit/task/taskManagerBackgroundCompletion.test.ts > task_complete 的后台收口（完成通知/面板状态） > sends one late sub-task completion banner without a duration line 27ms
 ✓ tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > resumes once for a grant at 300_000 ms without a second action 572ms
 ✓ tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > slows after two minutes and times out at ten with manual Continue intact 1045ms
 ✓ tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > keeps offline probes five seconds apart until the original ten-minute deadline 746ms
 ✓ tests/renderer/hooks/useSessionAgentRows.retryReplaced.test.tsx > useSessionAgentRows drops failed tasks replaced by a later success > (i) measured shape: failed X + later completed Y with same shortName -> X row gone, collapsed bar has no failed text 674ms
 ✓ tests/renderer/components/permissionCard.feishuReadAcceptance.test.tsx > PermissionCard Feishu read acceptance (N-PERM-CONNECTOR-RW-FU1) > ④ allowing the read card remembers it (allow_standing) 1019ms
 ✓ tests/unit/task/taskManagerApprovalNotification.test.ts > desktop approval banner through taskManagerEventPersistence > ui.language=en names the spreadsheet action 445ms
 ✓ tests/unit/task/taskManagerApprovalNotification.test.ts > desktop approval banner through taskManagerEventPersistence > ui.language=zh names the spreadsheet action 590ms
```

### 首次失败与修复

- B，focus:197–201,299 的新用例在异步恢复完成前读计数，过早关闭数据库干扰下一例。C 等待同一恢复完成，park:83 全绿。
- C，full:5628–5630,5644–5645,5664–5665。PID 1 留下僵尸进程，ESRCH 断言未触发。另一文件的 esbuild 在 beforeAll 超过默认 10 秒。分别按上述方式补跑通过。
- B，e2e:73,91 的 WebServer 缺 Linux pty.node。最初 npm ci 因锁文件镜像不可达而中止，按仓库配置以 `npm ci --ignore-scripts --replace-registry-host=always && npm run rebuild-native:system` 安装后还需 `npm rebuild node-pty`。pty:2 确认成功。

```text
× tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > resumes once for a grant at 300_000 ms without a second action 400ms
   → expected +0 to be 1 // Object.is equality
WARN ["Environment auto-continue stopped",{"runId":"env-run","sessionId":"env-session","reason":"continuer_failed","error":"The database connection is not open"}]
 × tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > slows after two minutes and times out at ten with manual Continue intact 321ms
   → expected +0 to be 120 // Object.is equality
      Tests  2 failed | 104 passed (106)
 FAIL  tests/unit/host/runtime/envResumeKill.test.ts [ tests/unit/host/runtime/envResumeKill.test.ts ]
HookTimeoutError: Hook timed out in 10000ms.
If this is a long-running hook, pass a timeout value as the last argument or configure it globally with "hookTimeout".
 FAIL  tests/unit/host/runtime/durableRunKernel.test.ts > DurableRunKernel > recovers a Native run after the owning process is killed
AssertionError: expected [Function] to throw an error
 Test Files  2 failed | 84 passed | 4 skipped (90)
      Tests  1 failed | 847 passed | 73 skipped (921)
[WebServer] Error: Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64: Error: Cannot find module './prebuilds/linux-x64//pty.node'
Error: Process from config.webServer was not able to start. Exit code: 1
```

### 首轮浏览器失败记录（返修已通过）

B 的本地 web/renderer 构建，系统 Chromium 156。browser、browser2 诊断成功，Playwright 使用临时目录指向系统 Chromium 和 ffmpeg。第一次启动见上。重建 node-pty 后复用同一份构建，e2e2:2426,2557 日历审批预览两例通过。e2e2:3269,3295–3300 工作台预览首轮超时后自动重试通过，31 passed / 1 flaky / 2 failed。39 次 axe 扫描报告 5 类、514 个节点。未将这些扫描视作零违规。

```sh
npm run verify:browser-runtime && npm run test:swarm:e2e
# e2e2 使用 E2E_SKIP_BUILD=1，随后仅对失败截图用独立字体配置复核
FONTCONFIG_FILE="$PWD/.reports/p3/fonts.conf" E2E_SKIP_BUILD=1 E2E_DISABLE_VIDEO=1 npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/visual-shotbase.spec.ts --output=.reports/p3/visual-out --reporter=list --retries=0
```

两主题危险命令审批卡要求匹配仓库截图。e2e2:3059,3130 浅色差 5578 像素，深色差 5096。差异集中在整页文字。拉取 CI 容器 mcr.microsoft.com/playwright:v1.60.0-noble 返回 Forbidden（pull:23），Playwright 148 下载也返回 HTTP 403。临时使用 Playwright 依赖里的文泉驿、IPA、Liberation、FreeFont、Unifont 字体后差异缩小，仍无法通过。未确认所有差异原因。未改快照、阈值或测试。初次交付因此停止在本地提交，后续复验见本文开头。

原始失败摘录（visual:628–635,691–698,754，去除 ANSI 颜色）。

```text
1) [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light ────────────────────────

    Error: expect(locator).toHaveScreenshot(expected) failed

    Locator: locator('.h-screen')
      1097 pixels (ratio 0.01 of all image pixels) are different.

      Snapshot: dangerous-command-approval-light.png
  2) [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark ─────────────────────────

    Error: expect(locator).toHaveScreenshot(expected) failed

    Locator: locator('.h-screen')
      831 pixels (ratio 0.01 of all image pixels) are different.

      Snapshot: dangerous-command-approval-dark.png
  2 failed
```

### 未运行或待验

- 私有输入探针在仓库根目录只执行一次，输出第一行为 `MISSING`。NOT_RUN gates:fast / private-inputs / mini
- `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`
- mini 的 mq-focus.py 由云端直接跑同范围 Vitest 代替。47 个原生/平台跳过包括连接器 35、三组 shell bridge 10、路径别名 2。②③④、完整 gates:fast、交付 HEAD 的 CI 和队列提示词门均待验证。CI 只证明具体运行的 job。receipt:1 是解析结果，未手改回执或执行 eval:prompt-gate。

## Acceptance self-check

- [x] 最新本地公开检查已通过，浏览器 34 项首轮通过。私有输入与真机验收待补。

- [x] ① 八项逐条核对，FB-2601 仅模拟覆盖。原生限制见上。
- [ ] ② 迟授权真实回复与增益。
- [ ] ③ 双语停车截图、messages 记录。
- [ ] ④ 双语新建截图、审批与单次写入。
- [x] ⑤ 自动化覆盖，保留原单次审批与登录断言。
- [x] ⑥ 反向变异、备份恢复与同用例复绿。

## 任务书缺什么、我假设了什么

- 跨稳定性通道修改共享常量、卡片、双语文案和 ADR-090 §8，因为等待器与用户可见的承诺必须同步。回归范围含权限、离线、登录、安装、取消、超时手动继续、重启、审批复用、编辑/只读日期和既有反馈路径。未改两处在途续做实现、审批 TTL、提示时机、权限默认值、拒绝正文、回复时区或协议。
- 允许按钮按 request_grant 与实际可见条件识别。历史设置按钮不展示允许提示。已有半窗测试现在落在慢段，因此等待一个慢轮询间隔再断言。2027-01-01 取云端 UTC 日期。
- 所有改动文件少于 1000 行。无仅测试导出。模型可见影响说明见 docs/prompt-changes/N-P3-1231-UX-APPROVAL-PERM-B1-A07467-SYSTEMIC.md。

## PR #5564 返修补证 cb4a6686-b80d-4b9f-81fb-95e3d4a57abc

运行 ID R5564-a0ce3f0，Linux Node v24.22.3。从指定 1fcad119db10e34cac11c664033ee93ca8c5e7e5 续做，测试提交 a0ce3f0a6b732040c3e5607484ea3855af3c71de。抓取 origin/main b680df65f82239e9b0f1f491e816e5ff0b735e58，PR 可合并，未合入主干。下列 perm-* 为本轮临时原始日志名，行号从 1 起，摘录随本文保存。

### 验收条件对照与 Acceptance self-check 增量

- [x] ① d00863680b049ccd 的 FB-2364、⑤⑥。新增 tests/unit/host/runtime/envResumePark.test.ts:27–58 直接调用 src/host/runtime/envResumeWaiter.ts:71–107 的 armEnvResumeOnPark，使用 src/shared/constants/envResume.ts:4–7 的真实配置。假时钟加模拟 Calendar 探测与继续回调，无外部服务。预期并观察到 119、120、125 秒探测，300 秒探测后放行，304999 ms 尚未恢复，305000 ms 同一 run/session 恢复一次，之后无新探测和超时。原八项判定与跨线理由见上，返修只增加测试及证据。
- [x] ② fec5ccb5485759cf 的协议对照。相同 0–305 秒窗口，各一条授权输入，原 120 秒时限恢复 0/1，恢复生产配置后 1/1（perm-timeout:57–58，perm-green:15，测试源码:87–106）。这项读数只覆盖自动恢复，未测工单数变化。
- [ ] ②③④ 真实运行仍待 mini。未调用 dogfood 模型，未做原生点击、双语截图、DB 或创建回执。本轮无 UI 或交互代码变更，未重跑 Playwright，上轮 34 项仅归属原构建。探针仅一次，perm-probe:1 为 MISSING。NOT_RUN gates:fast / private-inputs / mini。最终 HEAD 的 CI 和队列 prompt gate 待验，各 job 只证明自身要求。已有 prompt 说明适用，未改模型输入。npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path 输出如下（perm-path:1）。
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json

## 反向变异（R5564-a0ce3f0）

两次独立注入，分别退出 1。每次从 cp 备份还原后再开始下一次，git diff --exit-code 确认源码无差异。-t 未选项由后续整文件运行覆盖。

```sh
set -eu
export NO_COLOR=1 CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1
c=src/shared/constants/envResume.ts
w=src/host/runtime/envResumeWaiter.ts
cp "$c" /tmp/perm-c.bak
cp "$w" /tmp/perm-w.bak
restore_sources(){ cp /tmp/perm-c.bak "$c"; cp /tmp/perm-w.bak "$w"; }
trap restore_sources EXIT
run_case(){ npx vitest run tests/unit/host/runtime/envResumePark.test.ts -t "$2" --reporter=verbose > /tmp/perm-"$1" 2>&1; }
sed -i 's/ENV_RESUME_TIMEOUT_MS = 600_000/ENV_RESUME_TIMEOUT_MS = 120_000/' "$c"
if run_case timeout '300_000 ms'; then exit 2; fi
restore_sources
sed -i 's/Date.now() >= slowAfter/Date.now() > slowAfter/' "$w"
if run_case cadence 'polls Calendar'; then exit 3; fi
restore_sources
git diff --exit-code -- "$c" "$w"
trap - EXIT
run_case green '300_000 ms'
tail -6 /tmp/perm-green
```

失败原文依次取 perm-timeout:10,35–36,47,57–58,66,78 与 perm-cadence:30–31,43,55。恢复后通过取 perm-green:10,15,30–31。

```text
WARN ["Environment auto-continue stopped",{"runId":"calendar-run","sessionId":"calendar-session","reason":"timeout"}]
 FAIL  tests/unit/host/runtime/envResumePark.test.ts > polls Calendar at 120s then 125s and resumes on the first slow tick after a 300_000 ms grant
AssertionError: expected [ 119000 ] to deeply equal [ 119000, 120000, 125000 ]
 ❯ tests/unit/host/runtime/envResumePark.test.ts:44:36
 FAIL  tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > resumes once for a grant at 300_000 ms without a second action
AssertionError: expected +0 to be 1 // Object.is equality
 ❯ tests/unit/host/runtime/envResumePark.test.ts:101:55
      Tests  2 failed | 14 skipped (16)
 FAIL  tests/unit/host/runtime/envResumePark.test.ts > polls Calendar at 120s then 125s and resumes on the first slow tick after a 300_000 ms grant
AssertionError: expected [ 119000, 120000, 121000 ] to deeply equal [ 119000, 120000, 125000 ]
 ❯ tests/unit/host/runtime/envResumePark.test.ts:44:36
      Tests  1 failed | 15 skipped (16)
 ✓ tests/unit/host/runtime/envResumePark.test.ts > polls Calendar at 120s then 125s and resumes on the first slow tick after a 300_000 ms grant 12ms
 ✓ tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > resumes once for a grant at 300_000 ms without a second action 224ms
 Test Files  1 passed (1)
      Tests  2 passed | 14 skipped (16)
```

### 公开检查

首次安装失败，perm-ci.log:17 为 `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org`。依赖缺失导致 ESLint 无法加载 @eslint/js，host、attention、copy 无法加载 typescript（perm-lint:7、perm-host-chinese-error-ratchet:5、perm-attention-budget-ratchet:5、perm-check-copy:5）。按 .agents/environment.json 使用 npm ci --ignore-scripts --replace-registry-host=always 和 npm run rebuild-native:system，perm-bootstrap:17 原生 SQLite 冒烟通过。恢复后下列命令均退出 0。

```sh
GOMAXPROCS=2 npm run typecheck
npx eslint tests/unit/host/runtime/envResumePark.test.ts
for s in host-chinese-error-ratchet attention-budget-ratchet check-copy check-design-system; do node scripts/$s.mjs; done
TZ=America/New_York npx vitest run tests/unit/host/runtime/envResumePark.test.ts tests/unit/host/runtime/envResumeCalendarAsk.test.ts tests/unit/host/permissions/envAssist/loginExpiredRecovery.test.ts --reporter=verbose --maxWorkers=2
```

perm-types:2–5、perm-eslint:1、perm-final-{host-chinese-error-ratchet,attention-budget-ratchet,check-copy,check-design-system} 各第 4、4、7、65 行。perm-suite:354,967,977,991,994,998,1050–1051 覆盖 157 秒单次审批、登录窗口、两条晚授权、超时手动继续和离线窗口。31 通过，0 失败，0 跳过。

```text
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit=0
eslint exit=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
✓ 设计系统门通过
 ✓ tests/unit/host/runtime/envResumeCalendarAsk.test.ts > calendar perm_calendars park reuses the user approval once on continueEnvBlockedRun replay > delayed grant after 157s (past fast polling, within 600s TTL): production grant handler re-arms auto-resume ~1s later with 1 total approval 1165ms
 ✓ tests/unit/host/permissions/envAssist/loginExpiredRecovery.test.ts > N-ENV-ASSIST-S7-RELOGIN layered recovery (ToolExecutionEngine -> toolResolver -> envAssist.ipc -> envResumeWaiter -> continueParkedDurableRun) > login_expired waiter window covers OAUTH_FLOW_TIMEOUT_MS (300s), not 120s default 25ms
 ✓ tests/unit/host/runtime/envResumePark.test.ts > polls Calendar at 120s then 125s and resumes on the first slow tick after a 300_000 ms grant 33ms
 ✓ tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > resumes once for a grant at 300_000 ms without a second action 265ms
 ✓ tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > slows after two minutes and times out at ten with manual Continue intact 285ms
 ✓ tests/unit/host/runtime/envResumePark.test.ts > environment parks through production engine, finalizer, registry and continuation > keeps offline probes five seconds apart until the original ten-minute deadline 160ms
 Test Files  3 passed (3)
      Tests  31 passed (31)
```
