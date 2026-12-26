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
