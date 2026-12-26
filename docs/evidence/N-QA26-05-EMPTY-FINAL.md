# N-QA26-05-EMPTY-FINAL

基线为开工实取的 `origin/main` `c28f9579136dc4ca913b4befc68a37386861d0bf`。调研快照为 `2fb79fd2906472d925b18849926333b365353f0d`。被测代码提交为 `b1cd17509665103b817c1eea06451fb99c9f64f7`。

## 验收条件对照

| 条件 | 验收证据 |
| --- | --- |
| AC-1 | F 的三个用例均由浏览器发送。宿主的本地模型日志确认返回了空正文、`finishReason=stop`。文件场景先调用真实 Write，取消场景等待浏览器发出停止后再返回空 stop。单测断言无文本流片段且只发正常完成事件，并分别验证少任一个本地测试开关都不会命中注入器。 |
| AC-2 | 无交付时刷新前后都有「重试」，刷新后的按钮可用，工作区为空。文件场景逐字节核对落盘文件，刷新后再从会话打开文件预览并读回正文。取消场景只返回一次空 stop，会话保持 `interrupted`，刷新后无活跃运行，消息 ID 顺序保持一致。 |
| AC-3 | 未观察到注入器时，F 的断言以 `NOT_RUN` 失败。只移除生产终结器的空终答恢复分支，保留原注入，浏览器无交付用例应因「重试」不可见失败，见下方反向变异原始输出。 |
| AC-4 | 使用真实 Web 宿主、确定性本地模型和无头系统 Chromium。每格分别使用临时 HOME、数据目录、工作区和回环端口。模型外呼地址设为未监听的本机端口。仅筛选 F，不启用其他设备、付费模型或真实消息通道。 |

## 执行命令

- `npm ci --ignore-scripts --replace-registry-host=always` 和 `npm run rebuild-native:system` 装依赖，随后用 `npm rebuild node-pty --foreground-scripts` 补建 Linux 原生模块。
- `npm run build:web && npm run build:renderer` 构建真实运行产物。
- `npm run typecheck` 退出 0。
- `CI=true npx vitest run tests/unit/model/e2eLocalAgentModel.test.ts tests/unit/agent/runtime/runFinalizer.failedModel.test.ts tests/unit/web/agentTurnTerminalFailure.test.ts` 共 3 个文件、46 项通过，0 失败、0 跳过。
- `npm run acceptance:snapshot-replay` 回放 8 条会话、17 轮，全部逐字节一致，无 degraded 轮。`node scripts/ci/snapshot-replay-sync-gate.mjs --base-ref origin/main` 通过。
- `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 解析到现存的 `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`。同脚本无参数校验输出 `Prompt gate evidence gate passed.`。评测执行由队列负责。
- `PROMPT_RECEIPTS=1 npm run gates:fast` 在私有输入检查退出 1，原文为 `✗ gates:fast FAILED: FAIL: private inputs missing.`。Cloud 未挂载 `code-agent-private-archive/eval`，也没有可用的 `NEO_EVAL_ANSWERS_DIR`。快门后续检查未执行。

浏览器预检与运行命令如下。Shell 为 Playwright 建立自己的 HOME 和临时目录。Web 宿主夹具再为每个用例单独建立 HOME、数据目录和工作区。

```bash
qa_root="$PWD/.reports/qa26"
mkdir -p "$qa_root/tmp" "$qa_root/home"
export HOME="$qa_root/home" TMPDIR="$qa_root/tmp" CI=true
export CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false
export CODE_AGENT_E2E_RECOVERY_MATRIX=1 CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1
export E2E_CHROMIUM_EXECUTABLE=/usr/bin/chromium
npm run verify:browser-runtime -- --config tests/e2e/playwright.recovery-matrix.config.ts --channel chrome
./node_modules/.bin/playwright test --config tests/e2e/playwright.recovery-matrix.config.ts --grep 'F (empty|cancelled)'
```

最终运行结果为 3 通过、0 失败、0 跳过，退出 0。每格的台账与截图保存在测试输出中。axe 报告列出 5 类规则、19 个节点，F 的测试进程按现有报告器规则退出 0。恢复后的原始行如下。

```text
✓ F empty final without delivery offers retry before and after reload
✓ F empty final after delivery retains the openable file
✓ F cancelled empty final does not resume
3 passed (3.4m)
F process check: no remaining task Chromium or Web host
```

证据档位：real-runtime、fault-injection、hermetic-protocol。

## 反向变异

开工版本的 F 只有 `publish(false, false)`，未触发模型也会通过。加注入后首轮有 3 格在启动时因 `Failed to load native module: pty.node` 未执行。补建原生模块后，旧设置桩在提交对话时阻塞发送，无交付格实测按以下错误失败，随后停止该次剩余用例。

```text
Error: NOT_RUN: local model did not emit the empty stop
```

使用完整的本地模型配置后，无交付、取消在浏览器各通过 1 项。文件已落盘，旧断言未找到名称为 `recovery-f.txt` 的按钮，实际可访问名称为 `打开文件预览: recovery-f.txt`。最终用例使用此入口并检查预览中的正文。

临时将 `RunFinalizer.finalizeRun` 的空终答恢复分支条件置为 false。用 `npm run build:web` 重建，再以 `--grep 'F empty final without delivery'` 运行单格。注入和 L3 续接均走到，失败点是恢复入口。

```text
[E2E recovery] empty content; finishReason=stop
[DoomLoopGuard] Empty output continuation limit reached; stopping
Error: expect(locator).toBeVisible() failed
Locator: getByRole('button', { name: '重试', exact: true })
Expected: visible
Error: element(s) not found
1 failed
F process check: no remaining task Chromium or Web host
```

变异退出 1，0 通过、0 跳过。与恢复后的 3 项通过形成红绿对照。恢复原文件后重新执行 `npm run build:web`，并确认 `git diff --exit-code -- src/host/agent/runtime/runFinalizer.ts` 退出 0。

## Acceptance self-check

保留现有前台终结器、审批模式与会话状态机。文件存在并能打开只证明可取回已写入的成果，现有界面仍按未完成任务标记草稿。取消仍采用既有 `interrupted` 状态。A–E、G 和全设备套件不在本次运行范围。检查仅使用临时测试数据。

## 任务书缺什么、我假设了什么

以当前产品契约定义三态，对无交付要求可用恢复入口，对已写文件要求刷新后可读，对主动取消要求不自动续跑。普通定时唤醒、工具持有的终态和无人值守空输出沿用既有例外。社区问题只用于对照故障条件，本次运行无需访问该数据。
