# N-QA26-06-TWO-TABS

- 调研快照 `2fb79fd2906472d925b18849926333b365353f0d`。开工时实际获取的 `origin/main` 为 `c28f9579136dc4ca913b4befc68a37386861d0bf`。
- 被测代码提交 `b274c046ecaf62781f7ee0183c3a4b15c80b39ba`。
- 目标 `tests/e2e/cross-tab-same-session-live-turn.spec.ts`。同类 `foreign-run-card-mirror.spec.ts` 是裸 `POST /api/run` 与一个浏览页的用例，本单范围是两个正常 UI 标签页。社区链接用于定义回归场景，运行不依赖该链接。
- 已观测证据档位：`static-contract`、`hermetic-protocol`、`real-runtime`、`fault-injection`。

## 执行命令

正向基线和修订版都通过仓库 E2E 配置启动 Web Host 并构建 renderer。每次运行分配独立 HOME、数据、写入目标和测试输出。以下为目标命令，其中 `run` 是各次独立的临时目录。

```sh
export CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false
export CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1 E2E_DISABLE_VIDEO=1
export CODE_AGENT_E2E_HOME="$run/home" CODE_AGENT_E2E_DATA_DIR="$run/data"
export CODE_AGENT_E2E_AGENT_MODEL_WRITE_FILE="$run/write/e2e-snapshot-replay-note.txt"
export PLAYWRIGHT_BROWSERS_PATH="$run/browser"
npm run verify:browser-runtime -- --config tests/e2e/playwright.e2e.config.ts
HOME="$run/home" npx playwright test --config tests/e2e/playwright.e2e.config.ts \
  tests/e2e/cross-tab-same-session-live-turn.spec.ts --retries=0 --reporter=list --output="$run/results"
```

Playwright 1.60.0。预检退出 0，检测到 `/usr/bin/chromium`，版本 156.0.8078.79。在任务内浏览器缓存中把 Playwright 预期的 Chromium 和 headless-shell 可执行入口链接到该二进制。预检将链接目录报告为 partial、ffmpeg 报为 missing，实跑使用无头模式并关闭录屏。Web Host 的 HOME 与数据目录均隔离，外部连接器为空，模型密钥是占位符。修订版将附带的 quick-model 请求指向本地回环。基线附带的 quick-model fetch 也只带占位符，日志为 `Quick task failed: fetch failed`。两轮主模型均由本地测试模型提供结果。

常规 `npm ci --replace-registry-host=always` 在 onnxruntime-node 安装脚本报 `getaddrinfo EAI_AGAIN api.nuget.org`。按仓库云端安装配置改用 `npm ci --ignore-scripts --replace-registry-host=always` 和 `npm run rebuild-native:system`，再用 `npm_config_nodedir="$HOME/.cache/node-gyp/24.22.3" npm rebuild node-pty` 重建 Web Host 启动所需绑定。

## 验收条件对照

| 条件 | 命令与预期 | 观察 |
| --- | --- | --- |
| AC-1 | 上述 Playwright 命令。A 通过输入框发起，A/B 分别收到同一请求，A 点击允许，B 原地完成。 | 正向 1 通过。批准前 A/B 各 1 个可用的允许按钮和同一个非空请求 ID；批准后两页允许卡各 0，B 主框架导航 0。 |
| AC-2 | 同一 Playwright 命令。两页的新回合各有一个待确认 Write 条目与目标文件、等待提示和可用的对应审批。旧回合由持续观察器保护。另运行下文两份单测。 | 基线 A/B 各有 2 张回合卡、1 个 Write 行和 1 张权限卡。浏览器 trace 中英文原句 A 为 1、B 为 0，原例把 B 当成必须显示英文句而超时。修订版在两页均确认 1 个目标 Write 行和 1 张有相同文件名的审批。单测为 2 文件、39 通过、0 失败。 |
| AC-3 | 同一浏览器目标，错文件从本地模型环境变量注入，其余场景通过临时浏览器用例副本注入。 | 5 项各 1 失败，分别命中目标文件、请求 ID、B 导航、终答计数和旧轮观察断言。 |
| AC-4 | 同一 Playwright 命令以 `CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1` 运行。B 旧轮持续保持终态，主框架导航与会话快照读取均为 0，两页旧答和终答各 1 条。比对实际写入的固定载荷。 | 正向 1 通过。A/B 各 2 卡，旧答与新答各 1，Stop 与权限卡各 0；B 旧回合违规 0、主框架导航 0、会话快照读取 0。磁盘文件字节等于固定载荷。 |

英文原句由 `snapshotToolUseResponse` 的 `content` 产生。它的 `contentParts` 只有 `tool_call`，模型回调发出工具起始和结束。已有 `useTurnProjection` 契约按有序分片投影，工具专用分片不会追加残留正文；显式 `text` 分片仍显示。原例在 B 等待的是这个工具专用消息的文本。A 可以显示发起页本地正文；两页共同可见的进度是新回合的 Write 步骤和审批等待提示。修复限定在回归用例和已有契约单测。

## 反向变异

原始用例未改动时，退出 1，1 失败：

```text
Locator: getByText('Writing the snapshot note through the real Write tool.').first()
Expected: visible
Timeout: 30000ms
Error: element(s) not found
1 failed
```

错文件以 `CODE_AGENT_E2E_AGENT_MODEL_WRITE_FILE="$run/write/wrong-approval-target.txt"` 运行同一浏览器目标。用例在点击批准前失败，退出 1：

```text
Error: tab 1 pending Write target
Expected pattern: /(?:^|[/\s])e2e-snapshot-replay-note[.]txt$/
1 failed
```

实际可访问名称为「在右栏预览」加临时目录下的 `wrong-approval-target.txt`。负例使用同一 E2E 配置参数和避开重复构建的临时配置，复用刚构建的 Web Host 和 renderer。

陈旧审批卡：在临时用例副本中，把 B 的 `data-permission-request-id` 改为 `stale-approval`，保留可见文件和按钮。退出 1，实时请求 ID 已脱敏：

```text
Error: expect(locator).toHaveAttribute(expected) failed
Expected: "<live-request-id>"
Received: "stale-approval"
1 failed
```

旧轮 Stop：在 B 仅有基线回合且观察器已安装时，短暂插入 Stop，经过一次微任务后移除。实际审批、文件落盘与两页终答都已通过，最后由旧轮观察器拦截。退出 1：

```text
Error: tab B old turn stayed settled throughout
- Array []
+ Array [
+   "stop_shown_with_only_old_turn",
+   ]
1 failed
```

B 刷新：两页终态已检查完后，在 B 调用 `pageB.reload()`，验证实际导航事件仍会导致失败。退出 1：

```text
Error: tab B main-frame navigations
- Array []
+ Array [
+   "http://127.0.0.1:26694/",
+ ]
1 failed
```

终答重复：在 B 终答计数断言前克隆可见终答段落。退出 1：

```text
Error: expect(locator).toHaveCount(expected) failed
Locator: getByText('E2E snapshot replay write completed.')
Expected: 1
Received: 2
1 failed
```

原配置下修订版实跑摘要为 `1 passed (2.2m)`。移除所有变异后，在复用同一构建的临时配置下，用原目标复跑，退出 0，摘要为 `1 passed (55.4s)`。

## Acceptance self-check

- `npm run typecheck` 退出 0。
- `npx vitest run tests/unit/model/e2eLocalAgentModel.test.ts tests/renderer/hooks/useTurnProjection.test.ts` 为 2 个文件、39 个测试通过、0 失败。
- `PROMPT_RECEIPTS=1 npm run gates:fast` 退出 1，停在输入阶段。原始输出为 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=bee282f2-ce94-4440-9cc4-09d7f71dd53a`。缺少 `code-agent-private-archive/eval` 私有评测输入根目录，且未配置 `NEO_EVAL_ANSWERS_DIR`。后续快门未运行。按 Cloud 私有输入例外保留改动。
- `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 解析到已跟踪的 `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`。
- 结束后 `ss -H -lntp` 对本单端口匹配 0，`ps -eo stat,comm,args` 对本单活动浏览器、Playwright worker 和 Web Host 匹配 0。临时用例副本均已移除。
- 仅执行本票 Playwright 目标和对应单测。全量套件及队列的提示词评测未执行。

## 任务书缺什么、我假设了什么

以本地模型默认目标文件名作为回归契约，并通过测试进程环境把实际 Write 指向独立临时目录中同名文件。两页待批准时机由真实外部路径审批提供。通过既有决策槽请求 ID 判断 A/B 是否镜像同一审批；用新回合中的 Write 步骤、目标文件以及批准后实际写入内容和终答检验用户看到的行为。

## PR #5430 返修记录

本轮 `git fetch origin main mq/qa26-06-two-tabs` 获取的 main 仍为 `c28f9579136dc4ca913b4befc68a37386861d0bf`。核对 FETCH_HEAD 和 PR 分支头均为 `98994f557ae7d81a96c64e54ede60555f41e62b3`，在该提交上续做。被测代码为 `aba834725b151fae1ac244ee74a20640bd4431d4`。以下增量保留上轮全部证据。

### 原配置复现与验收

沿用上文「执行命令」的环境变量、预检和目标命令。每轮先按下面步骤准备目录，导出上文环境变量后再链接浏览器。预检均退出 0，系统 Chromium 156.0.8078.79 无头运行，缓存 partial 和无 ffmpeg 情况同上。首次 npm ci 在 onnxruntime-node 访问 api.nuget.org 时报错，按上文 ignore-scripts 和原生模块重建命令恢复。

```sh
run=$(mktemp -d /tmp/two-tabs-XXXXXXXX)
export HOME="$run/home" PLAYWRIGHT_BROWSERS_PATH="$run/browser"
mkdir -p "$HOME" "$run/data" "$run/write" "$run/browser/chromium-1223/chrome-linux64" \
  "$run/browser/chromium_headless_shell-1223/chrome-headless-shell-linux64"
ln -s /usr/bin/chromium "$run/browser/chromium-1223/chrome-linux64/chrome"
ln -s /usr/bin/chromium "$run/browser/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell"
export CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false
export CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1 E2E_DISABLE_VIDEO=1
export CODE_AGENT_E2E_HOME="$HOME" CODE_AGENT_E2E_DATA_DIR="$run/data"
export CODE_AGENT_E2E_AGENT_MODEL_WRITE_FILE="$run/write/e2e-snapshot-replay-note.txt"
npm run verify:browser-runtime -- --config tests/e2e/playwright.e2e.config.ts
npx playwright test --config tests/e2e/playwright.e2e.config.ts \
  tests/e2e/cross-tab-same-session-live-turn.spec.ts --retries=0 --reporter=list --output="$run/results"
```

| 条件 | 本轮命令和预期 | 观察及档位 |
| --- | --- | --- |
| AC-1 | 上述原配置，外部目标与 HOME 平级。两页同请求，A 单次允许，B 不刷新。 | A/B 同一个非空 ID，各 1 个可用的「允许」，A 点击 1 次，B 导航和快照重读各 0。real-runtime |
| AC-2 | 同上及下文 Vitest。检查本轮文件、待确认步骤、审批、英文来源及投影。 | A/B 各 2 卡，当前轮各 1 个对应 Write、1 张审批，B 英文原句 0。模型原句和有序分片契约通过。提取 previewName 在 Node 中对中英文各测正确名、错误前缀、追加 .bak、点换成 x，共 2 正 6 反均符合预期。real-runtime、hermetic-protocol、static-contract |
| AC-3 | 同一目标换错文件名，另注入重复写。 | 两项各 1 失败。上轮陈旧 ID、B 刷新、终答重复、旧轮 Stop 的断言和实测红线均保留，本轮未重跑这四种注入。fault-injection |
| AC-4 | 同上原配置，批准前文件不存在，批准后只落盘一次，旧轮持续稳定，双页各一条终答。 | 批准前 0 事件，批准后目标 rename 1 次，Host 的 Atomic write completed 对应路径 1 条，载荷 34 字节。A/B 旧答各 1、新答各 1、Stop 和审批各 0。B 连续观察违规 0。real-runtime |

### 返修反向变异

原分支在 Linux /tmp 实测与编排报告的 /private/tmp 同样失败。普通外部文件夹只有永久授权的现象来自编排，本轮用 folderGrant 单测核实普通目录与临时目录差异。src/host/permissions/folderGrant.ts 的 saveFolder 排除工作区外系统临时目录。测试要求启动前指定独立系统临时子目录中的绝对路径，拒绝已有文件和普通外部目录，只点原有精确匹配的单次按钮。

```text
Error: tab 1 pending Write target
Expected pattern: /(?:^|[/\s])e2e-snapshot-replay-note[.]txt$/
Received string:  "在右栏预览 临时文件（e2e-snapshot-replay-note.txt）"
1 failed
```

返修后两项注入沿用同一预检及参数，临时配置副本仅去掉重复构建命令，重启独立 Host。错误目标设为 `$run/write/wrong-e2e-snapshot-replay-note.txt`，保留了正确文件名后缀，未批准，目录内 0 文件。

```text
Error: tab 1 pending Write target
Received string:  "在右栏预览 临时文件（wrong-e2e-snapshot-replay-note.txt）"
1 failed
```

src/host/tools/modules/file/write.ts 对新文件和普通文件调用 atomicWriteFile，src/host/tools/utils/atomicWrite.ts 用同目录临时文件 rename 提交。监听父目录并精确过滤目标名，覆盖 inode 替换，忽略暂存文件。独立 Linux 探针同载荷单写、双写各 50 轮，分别 50/50 得到 1、2 个 rename。观察范围是本次 Linux 本地文件系统从测试开始到双页终态读回，未验证其他平台文件系统事件语义。

在临时 spec 副本的最终 readFile 断言前插入以下操作，双页终答已各 1 次。内容断言通过，cmp 对照正例文件完全相同，新增次数断言失败。

```ts
const { rename, writeFile } = await import('node:fs/promises');
const copy = note.target + '.duplicate.tmp';
await writeFile(copy, await readFile(note.target));
await rename(copy, note.target);
```

```text
Error: exactly one atomic Write to the approved note
- Expected  - 0
+ Received  + 1
  Array [
    "rename",
+   "rename",
  ]
1 failed
```

原配置修复后和移除注入后分别为下列结果，两轮均 1 通过、0 失败、0 跳过。

```text
1 passed (1.3m)
1 passed (1.4m)
```

### 返修自检和限制

- `npm run typecheck` 退出 0。
- `CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 npx vitest run tests/unit/model/e2eLocalAgentModel.test.ts tests/renderer/hooks/useTurnProjection.test.ts tests/renderer/components/toolHeader.uploadTempPathTitle.test.tsx tests/unit/permissions/folderGrant.test.ts` 为 4 文件、180 通过、0 失败、0 跳过。首次附加浏览器环境 OS_SANDBOX_ENABLED=false 导致 folderGrant 的模拟沙箱命令 18 失败、162 通过（expected ... to have a length of +0 but got 1）。取消该单测环境覆盖后全绿，dispatchTool 使用既有模拟。浏览器仍保留该变量。
- `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回上文同一已跟踪路径。无模型可见改动，未跑提示词评测或改回执。
- `PROMPT_RECEIPTS=1 npm run gates:fast` 退出 1，原文 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=472c043f-9f7f-461f-842f-500c238446f7`。Cloud 缺 code-agent-private-archive/eval，NEO_EVAL_ANSWERS_DIR 未设置。后续门和全量 CI 未执行，保留草稿。
- 五轮预检退出 0。结束后 ss -H -lntp 匹配本单 5 个端口共 0，ps 检查无本单活动浏览器、Playwright 或 Host。变异副本已移出仓库。

## Rework

本轮从 PR #5430 的 `e8e61c9a166495ab88b6a642dc4e4bd32d366b82` 续做。快门 inputs 要求基线是 HEAD 的祖先，故在修复提交 `90639e72b` 后合入本次 fetch 的 `origin/main`（`2d2ab9d984282bcc0e574c3c7910a82d01df5355`）。以下被测提交为 `f46ed6f1b600b6492dc7127b22c55955de44c190`。与主线相比本票无产品代码、提示词、回执或 ESLint 配置变更。

### G1 与 G2

三文件命令在返修起点退出 1，原始输出如下。

```text
/workspace/code-agent/tests/e2e/cross-tab-same-session-live-turn.spec.ts
  23:16  error  Unexpected empty object pattern  no-empty-pattern

✖ 1 problem (1 error, 0 warnings)
```

普通函数 watchNote 沿用绝对临时路径检查、缺参错误及父目录监听。测试用 finally 关闭监听，B 从 A 的浏览器上下文创建。保留原有断言、超时和本地模型开关。

```sh
export PROMPT_RECEIPTS=1 CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1
node node_modules/eslint/bin/eslint.js tests/e2e/cross-tab-same-session-live-turn.spec.ts tests/renderer/hooks/useTurnProjection.test.ts tests/unit/model/e2eLocalAgentModel.test.ts
npm run typecheck
GOMEMLIMIT=10GiB node scripts/tsc-tests-ratchet.mjs
npx vitest run --maxWorkers=2 tests/renderer/hooks/useTurnProjection.test.ts tests/unit/model/e2eLocalAgentModel.test.ts
npx vitest run --maxWorkers=2 tests/renderer/hooks/useTurnProjection.test.ts tests/unit/model/e2eLocalAgentModel.test.ts --reporter=verbose
```

ESLint 退出 0，无输出。两项类型检查均退出 0。以下依次为源码、测试类型检查和两次 Vitest 输出。主线新增 recovery matrix 一项，合入前 39 项，合入后 40 项，无失败或跳过。英文原句由 drives snapshot-replay Write then completion deterministically 校验，drops stale preamble content 校验仅工具分片投影。

```text

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0
[tsc-tests-ratchet] ✓ 等于基线，通过（未新增）

 RUN  v5.1.2 /workspace/code-agent


 Test Files  2 passed (2)
      Tests  40 passed (40)
   Start at  19:06:20
   Duration  3.42s (transform 58%, import 37%, tests 2%, setup 2%, worker 1%)


 RUN  v5.1.2 /workspace/code-agent

stderr | tests/unit/model/e2eLocalAgentModel.test.ts > recovery matrix empty final > emits a normal stop without text only when both local test switches are set
[E2E recovery] empty content; finishReason=stop

 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > requires both E2E env guards 3ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > allows the task panel smoke marker in E2E mode 0ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > drives foreground command-center dispatch and live status through real tools 3ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > pauses a real auxiliary model turn on AskUserQuestion until the background approval returns 1ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > continues after a skipped question without asking the same question again 1ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > drives both task-wake outcomes deterministically for the standalone web smoke 1ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > calls the real Read tool before producing the final eval response 1ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > drives the task panel smoke through TaskManager create and cancel calls 1ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > answers snapshot-replay QA in one deterministic text turn 0ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > drives snapshot-replay Write then completion deterministically 1ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > drives snapshot-replay Bash echo then completion deterministically 0ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > chains Read then Write for the snapshot read-then-write case 0ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > e2eLocalAgentModel > reads the same fixture range twice for the snapshot read-dedupe case 0ms
 ✓ tests/unit/model/e2eLocalAgentModel.test.ts > recovery matrix empty final > emits a normal stop without text only when both local test switches are set 2ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > projects persisted turn_diff metadata onto the owning turn 7ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > projects session launch requests including resolved history and pending 3ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > projects model decisions onto assistant text nodes 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > drops stale preamble content when contentParts are authoritative tool-only (no trailing text below tool) 2ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > renders thinking BEFORE the tool node for a tool-only message (思考先于工具) 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > still renders in-band text when contentParts include a text part 0ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > deduplicates identical model decisions but keeps changed strategy diagnostics 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > keeps model decisions when provider identity changes under the same route 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > projects model fallback notices as system nodes in the current turn 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > creates a standalone turn when only a pending launch request exists 6ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > keeps resolved launch requests as compact history in chat trace (C4) 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > keeps the previous assistant turn active when a direct-routed user message is appended 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > attaches a runtime supplement to the current active turn 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > keeps foreground runtime supplements in the active turn 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > keeps skill status inside the current turn instead of creating a new user turn 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > keeps automation meta feedback visible without exposing other meta messages 2ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > keeps goal lifecycle notices inside the current turn 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > marks a newly submitted normal user turn active while waiting for the assistant response 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > keeps a reasoning-only assistant node visible during streaming flushes 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > ignores pending launch requests from another session 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > preserves structured tool artifact metadata on tool call nodes 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > preserves pending tool live output on tool call nodes 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > marks only the final assistant text in a completed turn as feedback eligible 1ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > does not mark process text before tool calls as feedback eligible 0ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > marks final text after ordered tool calls as feedback eligible 0ms
 ✓ tests/renderer/hooks/useTurnProjection.test.ts > projectTurns > marks a recovered web-search failure but leaves an unrelated edit failure visible 1ms

 Test Files  2 passed (2)
      Tests  40 passed (40)
   Start at  19:06:24
   Duration  2.55s (transform 57%, import 38%, tests 2%, setup 2%, worker 1%)
```

快门的 selectTests 对 `git diff --name-only origin/main...HEAD` 返回 `packages: []`、`testsTypecheck: true`，独立包类型检查不适用。另按快门选择实跑 6 文件。以下命令均退出 0，模型名称检查逐文件均通过。

```sh
bash scripts/check-prompt-version-bump.sh --base "$(git rev-parse origin/main)" --head "$(git rev-parse HEAD)"
for file in tests/e2e/cross-tab-same-session-live-turn.spec.ts tests/renderer/hooks/useTurnProjection.test.ts tests/unit/model/e2eLocalAgentModel.test.ts; do bash scripts/check-hardcoded-models.sh --file "$file"; done
npx vitest run --maxWorkers=2 tests/renderer/hooks/useTurnProjection.test.ts tests/unit/model/e2eLocalAgentModel.test.ts tests/renderer/stores/swarmStore.test.ts tests/scripts/a11yAxeRatchet.test.ts tests/unit/agentEventSchemas.test.ts tests/unit/security/commandSafety.relativeDelete.test.ts
```

```text
 Test Files  6 passed (6)
      Tests  114 passed (114)
```

### G3 浏览器复跑

云端依赖准备使用 `npm ci --ignore-scripts --replace-registry-host=always` 和 `npm run rebuild-native:system`。首次启动未进入用例，以下为原始错误。指定运行时目录作 nodedir 缺头文件，改用 `npm rebuild node-pty` 自动获取匹配头文件后 `require('node-pty')` 成功。

```text
[WebServer] Error: Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64: Error: Cannot find module './prebuilds/linux-x64//pty.node'
Error: Process from config.webServer was not able to start. Exit code: 1
```

每轮独立 HOME、数据目录和写入目录。以下为实际脚本及恢复后的命令。系统 Chromium 156.0.8078.79 无头、单 worker，预检显示缓存 partial 和 ffmpeg 缺失，视频关闭。

```sh
cat >/tmp/two5430/run.sh <<'EOF'
set -e
run=/tmp/two5430/$1
export HOME="$run/home" PLAYWRIGHT_BROWSERS_PATH="$run/browser"
mkdir -p "$HOME" "$run/data" "$run/write" "$run/browser/chromium-1223/chrome-linux64" "$run/browser/chromium_headless_shell-1223/chrome-headless-shell-linux64"
ln -s /usr/bin/chromium "$run/browser/chromium-1223/chrome-linux64/chrome"
ln -s /usr/bin/chromium "$run/browser/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell"
export CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false
export CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1 E2E_DISABLE_VIDEO=1
export CODE_AGENT_E2E_HOME="$HOME" CODE_AGENT_E2E_DATA_DIR="$run/data"
export CODE_AGENT_E2E_AGENT_MODEL_WRITE_FILE="$run/write/${2}e2e-snapshot-replay-note.txt"
npm run verify:browser-runtime -- --config tests/e2e/playwright.e2e.config.ts >"$run/preflight" 2>&1
npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/cross-tab-same-session-live-turn.spec.ts --retries=0 --reporter=list --trace on --output="$run/results" >"$run/pw" 2>&1
EOF
bash /tmp/two5430/run.sh green
```

Playwright 原始输出（去 ANSI 控制码，排除单独的 [WebServer] 服务日志）。

```text
  E2E web port: 23897 (explicit)

Running 1 test using 1 worker

  E2E web port: 23897 (explicit)
  ✓  1 tests/e2e/cross-tab-same-session-live-turn.spec.ts:139:1 › second tab on the same session shows the new user bubble and reply live without marking the finished old reply as generating (42.8s)

  1 passed (1.2m)
```

轨迹位于 `/tmp/two5430/green/results/cross-tab-same-session-liv-7dac0-hed-old-reply-as-generating/trace.zip`。仅保留在临时工作区，原始网络记录不上传。以下从 1-trace.trace 与 test.trace 摘出字段，按 pageId 前缀区分 A/B，同一请求 ID 缩写。列出的 expect 均有无错误的 after 记录。

```text
call@121/123 A page@78bf0 fill "Second tab live user bubble check E2E_SNAPSHOT_REPLAY_WRITE" / press Enter
call@133/155 A/B received "在右栏预览 临时文件（e2e-snapshot-replay-note.txt）" matches=true
call@141/163 A/B "允许写入 e2e-snapshot-replay-note.txt" visible
expect@114/125 A/B Expect "toBeEnabled"
call@173 A getAttribute data-permission-request-id = perm-cc785779…e2a4
call@175 B page@653f5 data-permission-request-id = perm-cc785779…e2a4 matches=true
expect@130 no write before approval expected=[]
call@177 A click internal:role=button[name=/^(允许|Allow)$/]
call@195/213 A/B "E2E snapshot replay write completed." to.have.count expectedNumber=1 received=1
expect@154 exactly one atomic Write to the approved note expected=[rename]
expect@155 tab B main-frame navigations expected=[]
expect@156 tab B session snapshot reads expected=[]
expect@158 tab B old turn stayed settled throughout expected=[]
```

### 验收条件对照与反向变异

| 条件 | 命令及预期 | 实测 | 证据档位 |
| --- | --- | --- | --- |
| AC-1 | `bash /tmp/two5430/run.sh green`，A 发起并单次允许，B 原页完成 | 两个不同 SSE 客户端，同一非空请求 ID，A 点击 1，B 后续导航 0、会话快照重读 0 | real-runtime |
| AC-2 | green + 上述 Vitest，核对进度、目标及英文投影 | A/B 各 2 卡，新轮 Write 待确认、目标名、审批卡和可用允许按钮各自匹配。B 英文原句为 0，产生与投影两项单测通过 | real-runtime、hermetic-protocol |
| AC-3 | 下列两项变异均应失败 | 各 1 失败。陈旧 ID、B 刷新、旧轮 Stop 和重复终答沿用本文件上轮实测，本轮未重复注入 | fault-injection |
| AC-4 | green，连续监测旧轮和最终计数 | B 旧轮违规 0。批准前文件不存在、事件 0，后续仅 1 次 rename，内容 34 字节。两页各旧答 1、新答 1、审批 0、Stop 隐藏 | real-runtime |

错文件名用 `bash /tmp/two5430/run.sh bad wrong-`，退出 1，写入目录内 0 文件。重复写沿用上次所列四行 rename 注入，位置在最终 readFile 前。`bash /tmp/two5430/dup.sh duplicate` 退出 1。dup.sh 仅替换配置路径指向临时副本，该副本移除重复构建命令，复用 bad 的构建，独立启动 Host 和预检。两轮均用 `cp /tmp/two5430/spec.bak tests/e2e/cross-tab-same-session-live-turn.spec.ts` 恢复，临时配置移出仓库，cmp 退出 0。以下为两次原始红线和恢复后绿线。

```text
    Error: tab 1 pending Write target
    Expected pattern: /^(?:在右栏预览 临时文件（e2e-snapshot-replay-note\.txt）|Open preview for temporary file \(e2e-snapshot-replay-note\.txt\))$/
    Received string:  "在右栏预览 临时文件（wrong-e2e-snapshot-replay-note.txt）"
  1 failed
    Error: exactly one atomic Write to the approved note

    expect(received).toEqual(expected) // deep equality

    - Expected  - 0
    + Received  + 1

      Array [
        "rename",
    +   "rename",
      ]
  1 failed
  1 passed (1.2m)
```

### Acceptance self-check 与限制

- 三轮浏览器预检均退出 0。原配置恢复后 1 通过、0 失败、0 跳过。`ss -H -lntp` 对 21290、22424、23473、23897 监听匹配 0，`ps -eo stat,comm,args` 对活动 Chromium、Playwright 和 Host 匹配 0。
- `PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回已跟踪的 `docs/eval/prompt-receipts/20117261dc7a6745a47de814571349338034eaf0cb2e0512f1e4bd4f3a330891.json`。未运行提示词评测。
- 被测提交运行 `PROMPT_RECEIPTS=1 npm run gates:fast` 退出 1。缺少 code-agent-private-archive/eval，NEO_EVAL_ANSWERS_DIR 未设置。快门在 inputs 停止，后续步骤未在快门内运行，单独检查结果见上。按云端规则保留原草稿 PR，未执行 mini 专用命令和全量 CI。

```text

> code-agent@0.35.0 gates:fast
> node scripts/gates-fast.mjs

▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=bd63e737-be45-4035-a024-eec62be14cb1
CI: pending (PR not created; authoritative CI evidence will be bound after creation).
Receipt: /workspace/code-agent/.reports/gates-fast/bd63e737-be45-4035-a024-eec62be14cb1.json
```
