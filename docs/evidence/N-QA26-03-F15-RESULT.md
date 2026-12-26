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
