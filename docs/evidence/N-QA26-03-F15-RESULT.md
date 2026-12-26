# N-QA26-03-F15-RESULT

开工执行 `git fetch origin main && git checkout -B mq/qa26-03-f15-result origin/main`。基线 `2d2ab9d984282bcc0e574c3c7910a82d01df5355` 已含第 04 单 #5422。被测代码提交 `57c60e092bbd72caa3501c05bdd5b4dab420b2f3`，后续提交只记录证据。

## 验收条件对照

以下为 AC-1 至 AC-4 共用的离线命令，档位 hermetic-protocol、fault-injection。Node v24.22.3。初次 npm ci 的 onnxruntime-node 安装报 `getaddrinfo EAI_AGAIN api.nuget.org`，按 .agents/environment.json 执行 `npm ci --ignore-scripts --replace-registry-host=always` 和 `npm run rebuild-native:system`，原生模块 smoke 通过。

```sh
export CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false TZ=Asia/Shanghai HOME=$(mktemp -d)
export CODE_AGENT_DATA_DIR=$HOME/data
F15_SCOPE_TRACE=1 npx vitest run tests/unit/scripts/e2eCoreCronFlow*.test.ts tests/unit/cron/cronServiceCroner11Schedule.test.ts tests/renderer/components/CronSimpleCreate.test.tsx --maxWorkers=1 --reporter=verbose
```

| 条款 | 命令中的文件和预期 | 观察 |
| --- | --- | --- |
| AC-1 | CronSimpleCreate + cronServiceCroner11Schedule，表单只填目标句，自动计时独立于手动按钮 | 表单 47/47，含 F15 提交 0 9 * * 1。调度 8/8，含 3 组 CronService.createJob 真实 croner 回调，每组上海时间 2027-01-04 08:59:59.999 为 0 次，09:00:00 为 1 次，到 17:30 增量 0。无 triggerJob 调用。 |
| AC-2 | cronServiceCroner11Schedule + e2eCoreCronFlowScope，按 ID 核对落库时间、完成、推送 | 3 组均核对 nextRunAt、scheduled_at、started_at、job_id、动作收到的执行 ID 和持久化行、session_id。周报 3/3 通过。未配置发送 0 次，记不适用。模拟接收与拒绝各 1 次，均核对目标和正文，只有接收产生 pushed。拒收单独失败，任务仍 completed。手动轨迹见下。 |
| AC-3 | e2eCoreCronFlow + e2eCoreCronFlowScope，异常必须拦截 | 28/28 与 16/16。周一 17:30、09:01、周二 09:00、UTC 共 4/4 拒绝。旧轮成功在首行，当前 failed、interrupted、有原因 incomplete、缺结果、空白、只有标题、只有完成声明、旧会话共 8/8 拒绝。临时周报文件 3 例，新正文过，空和旧文件拒。旧 pushed 不抵本轮。原 16 个终态记录及原因测试全部保留，合法 incomplete 通过记录与说明，交付失败。 |
| AC-4 | 上述四文件，直接调用 cronFlow.ts 的 f15.steps | 4/4 文件，99 通过，0 失败，0 跳过。保留 createJob ID、触发前快照、唯一新执行或响应 ID、审批与清理隔离。手动场景审批 1 次，仅删本任务 1 次，无外部写入。 |

```text
notes: ["下次运行（Asia/Shanghai）：2027/1/4 09:00","定时执行停车等审，代点允许（执行 run-cur 请求 perm-cur… 会话 sess-cur）","执行 run-cur status=completed session=sess-cur","执行 run-cur 周报已完成","执行 run-cur 推送不适用（未配置）"]
```

## 反向变异

基线只增加首批测试，运行 `npx vitest run tests/unit/scripts/e2eCoreCronFlow*.test.ts`。旧实现放行错时分、错时区 3 例和旧成功遮住异常 7 例，原星期检查拦住周二。

```text
AssertionError: promise resolved "[Function Mock]" instead of rejecting
AssertionError: promise resolved "undefined" instead of rejecting
Tests  10 failed | 29 passed (39)
```

修复后仅把 cronReport.ts 中要求 completed 的条件临时改为只拒 running。运行 `npx vitest run tests/unit/scripts/e2eCoreCronFlow.test.ts`，failed 和 interrupted 即使带完整正文也应拒绝。实测变红，恢复文件后用上方串行命令复跑。

```text
FAIL  tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 weekly report > blocks stale success and invalid current report 0
FAIL  tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 weekly report > blocks stale success and invalid current report 1
AssertionError: promise resolved "[Function Mock]" instead of rejecting
Tests  2 failed | 26 passed (28)
✓ tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 weekly report > blocks stale success and invalid current report 0 1ms
✓ tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 weekly report > blocks stale success and invalid current report 1 0ms
Test Files  4 passed (4)
Tests  99 passed (99)
```

## Acceptance self-check

- static-contract 档，`npm run typecheck` 退出 0，`git diff origin/main --check` 通过。首轮测试暴露测试替身缺事件监听接口、产品有随机错峰，补齐接口并固定随机源。第二轮 98/99，既有 maxRunBudget 表单测试与类型检查并行时超时，未动原断言，串行通过。
- 上述隔离环境执行 `npm run verify:browser-runtime && npm run test:e2e:core -- --only F15 --repeat 1 --out "$HOME/out"`。预检退出 0，系统有 Chromium，Playwright 缓存缺 chromium-1223、chromium_headless_shell-1223、ffmpeg-1011。启动器报「e2e-core: 找不到 neo-realrun」，缺 fleet-console/mini/bin/neo-realrun.mjs（NEO_REALRUN_BIN）。无头用例执行 0，启动前已退出，ps 确认无浏览器残留。未改产品 UI，未跑全量或真实模型。
- `npm run gates:fast` 退出 1。src/host/testing/answerSide.ts 的 resolveAnswerSideRoot 实测无可用目录，缺 code-agent-private-archive/eval（NEO_EVAL_ANSWERS_DIR），inputs 之后未运行，待 mini / CI 补齐。
- `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回 `docs/eval/prompt-receipts/20117261dc7a6745a47de814571349338034eaf0cb2e0512f1e4bd4f3a330891.json`。未运行 prompt 评测或手改回执。

```text
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=305cb737-a4d1-4db7-8c33-ec1787fab19f
```

## 任务书缺什么、我假设了什么

固定 Asia/Shanghai，简版未写 timezone 时沿用运行环境时区。测试将错峰随机源固定为 0。产品动作用本地确定函数代替，数据库用内存替身捕获产品 SQL 参数，通道只记录模拟调用。周报按中文纯文本核验周报标记与具体工作项，声明文件时另核工作目录实路径和执行时间窗，不判断事实准确性或二进制办公格式。证据不覆盖真实渠道、真实浏览器和付费模型。按末尾 Cloud 规则仅交付功能分支草稿，不合并不部署。

## PR #5439 返修复测

`git fetch origin main mq/qa26-03-f15-result` 取得 main 基线 `f2cbdf1afc9cb897c3f3c1f8657443b826fd436b`。从功能分支尖端 `8e150b83157710c3a53c732065e8dd230c735198` 复现 job 160775221215。绿色复测沿用该代码提交，唯一被测变化为 `docs/e2e/feature-map.md` 的 F15 段（`git hash-object` 为 `01cb6195a889b38fb66c0b968f58d612168b55da`）。未改 F10、测试、审批或产品代码。

### 反向变异与恢复

以返修前的真实缺句为负对照。冷启动执行 `npm ci --ignore-scripts --replace-registry-host=always --no-audit --no-fund`。红、绿两次各用独立临时目录。

```sh
export CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false TZ=Asia/Shanghai HOME=$(mktemp -d)
export CODE_AGENT_DATA_DIR=$HOME/data NO_COLOR=1
# 修改前
npx vitest run tests/unit/scripts/e2eCoreResult.test.ts
# 修改后
F15_SCOPE_TRACE=1 npx vitest run tests/unit/scripts/e2eCoreCronFlow*.test.ts tests/unit/cron/cronServiceCroner11Schedule.test.ts tests/renderer/components/CronSimpleCreate.test.tsx tests/unit/scripts/e2eCoreResult.test.ts --maxWorkers=1
```

```text
 FAIL  tests/unit/scripts/e2eCoreResult.test.ts > e2e-core runner config > runs exactly the thirteen chosen web flows, every map step sentence comes from the feature-map card
AssertionError: F15: 核对本轮周报已完成并有正文。: expected '### F15 — 定时任务创建并运行\n- **Precondition…' to contain '核对本轮周报已完成并有正文'
      Tests  1 failed | 25 passed (26)

 Test Files  5 passed (5)
      Tests  125 passed (125)
```

### 验收条件对照补充

以下均来自上述五文件串行命令，0 失败、0 跳过。证据档位为 static-contract、hermetic-protocol、fault-injection。

| 条款 | 预期与本次实测 |
| --- | --- |
| AC-1 | 表单 47/47、调度 8/8。上海周一 09:00 三组各触发一次，之前和到 17:30 的新增次数均为零。手动步骤单列。 |
| AC-2 | 调度三组按执行 ID 核对，未配置零发送，模拟接收、拒绝各一次。正文按清单有无文件分支检查，推送成功还要求无错误。 |
| AC-3 | CronFlow 28/28、Scope 16/16。四个错时区或错时间用例均被拦截。旧成功不能掩盖失败、中断或有原因未完成，空文件不能交付。 |
| AC-4 | 原四文件 99/99，加守卫 26/26。正常轨迹只批准 sess-cur 一次、删除 job-new 一次，两个创建成功响应时零触发、零删除。逐句比对脚本六步由 3/6 到 6/6，包含守卫豁免逐字匹配的第 4 步。 |

### Acceptance self-check 补充

- `npm run typecheck` 退出 0。`git diff --check` 通过。仅同步文档，无模型可见变化，沿用已有 prompt-changes 说明。`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回与上次相同的路径，未运行评测或改回执。
- `npm run gates:fast` 退出 1，原始输出为 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=cdba8a83-04d4-4f3c-a867-7ff0d11152f4`。缺少上文所列私有 eval 目录，inputs 后各项未执行，待 mini / CI 补齐。
- 本次无 UI 或交互代码变化，未重跑 Playwright 或全量 CI。未外发消息，未使用付费模型。

## Rework r1 (2026-12-26)

本次 fetch 的 origin/main 为 `f2cbdf1afc9cb897c3f3c1f8657443b826fd436b`，从 PR #5439 功能分支 `d720db745f55ac3ff38645678eaffb1ee48a2615` 续做，不需合入主线。被测代码提交 `b7d39ebb8e6b6c486e367c211e129dee9a5d8be3`，后续提交只追加证据。核查员提供的 12 月 23–26 日夜跑中，12 次有 11 次因未选择工作文件夹而 incomplete。本席没有重跑这些历史任务。

### 验收条件对照（本轮）

证据档位为 static-contract、hermetic-protocol、fault-injection。下表各行使用同一条五文件命令，计数有交集。

```sh
export CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false TZ=Asia/Shanghai HOME=$(mktemp -d) NO_COLOR=1
export CODE_AGENT_DATA_DIR=$HOME/data
F15_SCOPE_TRACE=1 npx vitest run --maxWorkers=1 tests/unit/scripts/e2eCoreCronFlow*.test.ts tests/unit/cron/cronServiceCroner11Schedule.test.ts tests/renderer/components/CronSimpleCreate.test.tsx tests/unit/scripts/e2eCoreResult.test.ts
```

| 条款 | 预期和实测 |
| --- | --- |
| AC-1 | 表单 47/47、调度 8/8。三组受控时钟沿 CronService 入口，上海周一 08:59:59.999 均 0 次，09:00 各 1 次，至 17:30 各新增 0 次。手动运行独立核对。 |
| AC-2 | 自动执行 3/3 的记录和周报均为同一 ID、completed，未配置发送 0 次，模拟接收和拒绝各 1 次，拒绝被第 6 步拦住。手动创建目标句不变，只另填工作目录。响应漏目录在第 2 步失败，0 触发、1 次限定 ID 删除。缺失在前、中文括注、反引号、网址与目录在前加英文括注共 4/4 找到本轮报告。 |
| AC-3 | CronFlow 35/35、Scope 18/18。周一 17:30、09:01、错星期、UTC 共 4/4 被拒。旧成功无法掩盖本轮 failed、interrupted 或有原因的 incomplete。无目录原因可通过记录检查，第 5 步仍拒绝。空文件、旧文件、仅三页素材、全缺失路径、越界软链接均不算交付。 |
| AC-4 | 五文件 134/134，含流程卡守卫所在文件 26/26。正常轨迹只触发 job-new、批准 sess-cur 一次、删除 job-new 一次，两个成功响应时触发及写入均为 0。保持原审批、执行和收尾范围。 |

### 反向变异（本轮原始输出）

仅加入测试和模拟响应后在原脚本执行 `npx vitest run --maxWorkers=1 tests/unit/scripts/e2eCoreCronFlow*.test.ts`。新增 9 例全红，原 44 例通过。

```text
 FAIL  tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 artifact candidates > rejects all three seeded pages before the run starts
TypeError: f15.prepare is not a function
 FAIL  tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 artifact candidates > finds the current report in [ 'nope.md', '周报.md' ]
Error: ENOENT: no such file or directory, realpath '/tmp/code-agent-vitest-run-os5Eq9/f15-ksGXmO/nope.md'
 FAIL  tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 artifact candidates > finds the current report in [ '周报.md（本周周报）' ]
Error: ENOENT: no such file or directory, realpath '/tmp/code-agent-vitest-run-os5Eq9/f15-UJ7jIp/周报.md（本周周报）'
 FAIL  tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 artifact candidates > finds the current report in [ '`周报.md`' ]
Error: ENOENT: no such file or directory, realpath '/tmp/code-agent-vitest-run-os5Eq9/f15-BkTrRz/`周报.md`'
 FAIL  tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 artifact candidates > finds the current report in [ …(3) ]
Error: ENOENT: no such file or directory, realpath '/tmp/code-agent-vitest-run-os5Eq9/f15-92dsac/https:/example.invalid/report'
 FAIL  tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 artifact candidates > lists missing paths when no report qualifies
AssertionError: expected [Function] to throw error matching /没有本轮写入的非空周报文件.*nope\.md.*missing\.md/ but got 'ENOENT: no such file or directory, re…'
 FAIL  tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 artifact candidates > rejects a symlink to a current report outside the workspace
AssertionError: expected [Function] to throw error matching /没有本轮写入的非空周报文件.*link\.md/ but got '周报文件越出工作目录'
 FAIL  tests/unit/scripts/e2eCoreCronFlowScope.test.ts > F15 only approves and cleans up IDs proven to belong to this attempt > fills the goal and working folder without editing the schedule
AssertionError: expected [ [ …(2) ] ] to deeply equal [ [ StringContaining{…}, …(1) ], …(1) ]
 FAIL  tests/unit/scripts/e2eCoreCronFlowScope.test.ts > F15 only approves and cleans up IDs proven to belong to this attempt > rejects missing createJob folder before triggering but keeps the cleanup ID
AssertionError: promise resolved "undefined" instead of rejecting
      Tests  9 failed | 44 passed (53)
```

修复后另存 cronReport.ts 备份，临时去掉 mtimeMs 的 started_at 下限，运行 `npx vitest run --maxWorkers=1 tests/unit/scripts/e2eCoreCronFlow.test.ts -t 'rejects all three seeded'`。运行前素材被误收，单例转红。34 项由 -t 过滤。用 cp 从备份恢复后执行上述五文件命令。

```text
 FAIL  tests/unit/scripts/e2eCoreCronFlow.test.ts > F15 artifact candidates > rejects all three seeded pages before the run starts
AssertionError: promise resolved "[Function Mock]" instead of rejecting
      Tests  1 failed | 34 skipped (35)
 Test Files  5 passed (5)
      Tests  134 passed (134)
```

### Acceptance self-check（本轮）

- 初次 npm ci 的 onnxruntime-node 安装报 `Error: getaddrinfo EAI_AGAIN api.nuget.org`，依赖被回滚，首次变异命令未能启动。按仓库云配置用 `npm ci --ignore-scripts --replace-registry-host=always --no-audit --no-fund` 和 `npm run rebuild-native:system` 恢复，better-sqlite3 smoke 通过，重做变异如上。
- 本地 `npm run typecheck` 退出 0。五文件首轮与类型检查并发，133 通过、1 失败，`created job carries maxRunBudget typed in the simple form` 在 waitFor 报 `AssertionError: expected "vi.fn()" to be called at least once`。未修改代码、断言或超时，独立串行复跑 134 通过、0 失败、0 跳过。git diff --check 通过。
- 隔离 HOME 和数据目录，`npm run verify:browser-runtime` 退出 0。系统有 Chromium 156，预检未识别 Chrome 通道且缺 chromium-1223、chromium_headless_shell-1223、ffmpeg-1011。默认无头 `npm run test:e2e:core -- --only F15 --repeat 1 --out "$(mktemp -d)"` 退出 2，未启动浏览器，退出后 chromium/chrome 进程数 0。真实成功路径未执行（0 次，无 F15 结果行）。
- `npm run gates:fast` 退出 1，仅 inputs 失败，缺 code-agent-private-archive/eval（NEO_EVAL_ANSWERS_DIR），后续未跑。保留草稿，待 mini 补跑。本轮 GitHub CI pending，未跑全仓门。
- `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 输出 `docs/eval/prompt-receipts/20117261dc7a6745a47de814571349338034eaf0cb2e0512f1e4bd4f3a330891.json`。无模型可见产品变化，沿用原说明，未运行 prompt 评测或修改回执。

```text
e2e-core: 找不到 neo-realrun（/tmp/tmp.jGvN6rXUuL/work/fleet-console/mini/bin/neo-realrun.mjs）；用环境变量 NEO_REALRUN_BIN 指向它
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=a3e0e92a-1ff1-4c89-8d63-9383c7fc5594
```

### 任务书缺什么、我假设了什么（本轮）

writeHtmlPages 会重置目录，因此通过 freshServerPerAttempt 让每次 F15 只使用自身临时服务和工作目录。报告核对限 UTF-8 文本，不支持 DOCX 等二进制文件，流程卡已注明。测试仅使用临时文件和模拟动作、通道，未调用付费模型、未真实外发。

## PR #5439 第二次文档返修（CI job 160801233201）

`git fetch origin main mq/qa26-03-f15-result` 取得主线 `1b6fc105e9a7d2023061312a6d8ed1cd946d7ef6`，共同祖先仍为 `2d2ab9d984282bcc0e574c3c7910a82d01df5355`。从远端返修头 `03366c01585a4269a1fc5b11428a750d5d561729` 继续，被测修复 `ad5f8d998e3b2a29dd240da8c7d45e2cb54674c6`。与前次工作目录、产物检查不同，此次失败发生在读取 Markdown 后检查文件标注时。仅补 docs/e2e/feature-map.md:166 的行选择器路径，定义见 src/renderer/components/features/cron/CronJobList.tsx:95，使用见 scripts/e2e-core/cronFlow.ts:213。F10、步骤、ID、G1/G2 和断言均未变。

### 反向变异与串行输出

Node v24.22.3，沿用上文隔离环境，另设 `NO_COLOR=1`。A 在缺路径的原提交与修复后各跑一次。B 在修复后串行跑六文件。C 为独立投递对照。

```sh
# A
npx vitest run --maxWorkers=1 tests/unit/docs/featureMap.static.test.ts
# B
F15_SCOPE_TRACE=1 npx vitest run --maxWorkers=1 tests/unit/docs/featureMap.static.test.ts tests/unit/scripts/e2eCoreResult.test.ts tests/unit/scripts/e2eCoreCronFlow*.test.ts tests/unit/cron/cronServiceCroner11Schedule.test.ts tests/renderer/components/CronSimpleCreate.test.tsx
# C
npx vitest run --maxWorkers=1 tests/unit/cron/cronResultDelivery.test.ts -t 'writes the upstream gate codes|keeps the failure error text|writes nothing when no push target'
```

```text
A 03366c015
 FAIL  tests/unit/docs/featureMap.static.test.ts > docs/e2e/feature-map.md > every testid mention is well-formed and carries its file
AssertionError: expected [ '`testid:cron-job-row`' ] to deeply equal []
 Test Files  1 failed (1)
      Tests  1 failed | 5 passed (6)

A ad5f8d998
 Test Files  1 passed (1)
      Tests  6 passed (6)

B ad5f8d998
 Test Files  6 passed (6)
      Tests  140 passed (140)
   Duration  25.49s (transform 58%, import 19%, tests 17%, environment 5%)

C ad5f8d998
 Test Files  1 passed (1)
      Tests  3 passed | 61 skipped (64)
```

### 验收条件对照

| 条款 | 命令、预期与实测 | 证据档位 |
| --- | --- | --- |
| AC-1 | B 表单 47/47，调度 8/8。三组 CronService 自动回调各在上海周一 08:59:59.999 执行 0 次、09:00 累计 1 次、17:30 新增 0 次。手动触发另测。 | hermetic-protocol |
| AC-2 | B 按本轮 ID 校验 completed 和正文。模拟未配置、接受、拒绝三组符合预期。C 3/3，无目标无回执，明确静默只记 quiet-watch-round 或 notify-quiet-round，拒送保留 invalid receive_id 原因且无成功回执。61 项由 -t 过滤。既有错误追加逻辑仅静读 src/host/cron/cronResultDelivery.ts，未改写。 | hermetic-protocol、fault-injection |
| AC-3 | B CronFlow 35/35、Scope 18/18。17:30、旧成功掩盖本次失败、中断、空文件均被拦截，有原因未完成仅通过说明检查。 | fault-injection |
| AC-4 | A 从 1 失败变为 0 失败。B 两个直接入口 6/6、26/26，原四文件 108/108，合计 140 通过、0 失败、0 跳过。trace 只批准 perm-cur / sess-cur，清理 job-new，保留 job-old、job-twin、job-other。 | static-contract、hermetic-protocol |

### Acceptance self-check

`npm run typecheck` 和 `git diff --check` 退出 0。`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回 `docs/eval/prompt-receipts/20117261dc7a6745a47de814571349338034eaf0cb2e0512f1e4bd4f3a330891.json`。沿用本单已有提示词说明，无模型可见变化，未执行评测或编辑回执。

`npm run gates:fast` 退出 1，只有 inputs 失败，缺 code-agent-private-archive/eval（NEO_EVAL_ANSWERS_DIR），后续未执行。保留草稿待 mini / CI 补跑。

```text
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=2117266b-acb5-480c-ac79-17beb79bb553
```

### 任务书缺什么、我假设了什么

本次仅修正文档定位，未改 UI、交互或执行代码，未重跑浏览器或全仓门。真实 F15 浏览器路径仍沿用上轮受阻记录。模拟通道、临时数据，无真实消息或付费模型调用。
