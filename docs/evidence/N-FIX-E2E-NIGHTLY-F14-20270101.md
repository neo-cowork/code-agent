# N-FIX-E2E-NIGHTLY-F14-20270101：F14 夜跑失败归档与云端静态/单测验证（真机与私有证据待 mini 补跑）

日期：2027-01-02。
云端执行基线：`origin/main` `3553dabe`（分支 `mq/fix-e2e-nightly-f14-20270101`）。
夜跑基线（据任务书）：`eae109018`（2027-01-01，模型 `xiaomi/neohorse-1.5-flash-preview`）。
替代模型登记提交：`8b52cacde2`（PR `#5566`，已在 `origin/main` 上）。

> [!IMPORTANT]
> 本次执行位于 Linux 云端容器，缺少 mini 本机夜跑原始产物（`~/work/e2e-nightly/runs/2027-01-01/`）、私有输入根目录（`resolveAnswerSideRoot` 返回 `MISSING`）及授权模型凭据（`[MINI PENDING] authorized model configuration`）。本单**未修改任何产品代码或脚本代码**；所有需要原始 SSE/截图、授权中继探针和真实模型实跑的条款均如实标为 `NOT_RUN`（待 mini 在交付 HEAD 上补跑）。

## 结论

- **代码改动**：无。`origin/main` `3553dabe` 已包含替代模型 `neohorse-1.6-flash` 的登记（`#5566` / `8b52cacde2`），且 `scripts/e2e-core/memoryFlow.ts`、`tests/unit/scripts/e2eCoreMemoryFlow.test.ts` 与弹窗文案在 `eae109018..3553dabe` 间均未漂移。
- **事实与推断分离**：
  - 本云端环境**已直接核实**：
    - `src/renderer/i18n/zh.ts:816`（`confirmDirectiveTitle: '确认用户规则'`）与 `:820`（`confirmDirectiveSave: '确认保存规则'`）和 `scripts/e2e-core/memoryFlow.ts:51,58,77,94`、`scripts/e2e-core/ui.ts:59,76` 完全一致，不存在界面文案改动导致脚本失配。
    - `neohorse-1.6-flash` 已登记在 `src/shared/constants/models.ts:158,376,416,420`、`src/shared/constants/defaults.ts:200,245`、`src/shared/constants/pricing.ts:121`、`src/host/model/modelCapabilityMatrix.ts:116`、`src/host/model/providerRegistryAdditional.ts:263`。
    - `https://tokenrhythm.studio/v1/models` 无鉴权 GET（UTC `2027-01-02T12:10:30Z`）返回 HTTP `401`（`UNAUTHORIZED`），无法在云端核验两个模型 ID 是否在实时列表中。
    - `resolveAnswerSideRoot(process.cwd())` 返回 `MISSING`。
  - **仅见于任务书背景、云端未直接读到原始文件**：2027-01-01 夜跑 `F14-a{1,2,3}.sse` 中 `RUN_FAILED` / `httpStatus: 400`、`shots/F14-a{1,2,3}-fail.png`、以及 2027-01-02 中继列表已移除 `neohorse-1.5-flash-preview` 的说法。本文件不将这些陈述记为云端已独立证明。
  - **待 mini 补证**：读取原始 SSE/PNG、执行带鉴权的模型列表与 1.5 最小请求探针、跑通 `round-1`（`neohorse-1.6-flash` 3/3）与 `control-old-model`（`neohorse-1.5-flash-preview` 对照轮），以及确认 `RUN_FAILED` 400 的直接原因是否与模型下架一致。
- 按任务书条款①（本单不改代码时，修复类型记为产品侧 `#5566` / `8b52cacde2` 的替代模型登记）：

夜跑修复类型：修产品

（说明：该归类沿用任务书第 1 条对「本单不改代码」的口径，指向已在 `origin/main` 的 `#5566` / `8b52cacde2`；本单自身未改产品或脚本代码，且真实 `round-1` / `control-old-model` 与原始 SSE/PNG 复核在云端为 `NOT_RUN`，最终真因仍待 mini 补齐原始证据确认。）

## 验收条件对照

### 分句 ID（Evidence by clause）

| Clause ID | 类型 | 状态 | 说明 |
|---|---|---|---|
| `6a21fce96e23e187` [①] | visual,flow,storage | NOT_RUN（待 mini） | 静态核对确认无 UI 文案失配且 `8b52cacde2` 已在 `origin/main`；但 `~/work/e2e-nightly/runs/2027-01-01/` 下的 `F14-a{1,2,3}.sse`、`shots/F14-a{1,2,3}-fail.png`、`result.json` 与 `~/work/out/N-FIX-E2E-NIGHTLY-F14-20270101/pr.md` 均位于 mini 本机，云端无法读取原始文件或写入该本机目录。 |
| `b3d4717de3d6b2f0` [②] | flow,test | NOT_RUN（待 mini） | 缺少 `[MINI PENDING] authorized model configuration` 中的 `XIAOMI_API_URL` / `XIAOMI_API_KEY`，云端未运行 `npm run test:e2e:core -- --only F14`（`round-1` 与 `control-old-model` 均为 `NOT_RUN`）。 |
| `355fe877f30e0759` [③] | runtime | PASS（静态/零改动） | 未修改 `scripts/e2e-core/memoryFlow.ts`、`tests/unit/scripts/e2eCoreMemoryFlow.test.ts` 或任何产品代码；未放宽断言、未加重试、未加 sleep、未移出套件。`git diff --stat origin/main..HEAD` 仅新增本证据档。 |

### 原文验收条逐项对照

1. [ ] **NOT_RUN（待 mini）** — "Using the screenshot and event stream of each attempt, locate the true cause of F14 (\"save a memory and recall it in a new session\") failing at step 2 (\"the first dialog, the user rule confirmation rather than an approval card, appears; click the save button\"). State in the PR description and the evidence file whether the product broke this path, the script lagged behind a UI change, or it was the model branch. Write the publishable PR description to `~/work/out/N-FIX-E2E-NIGHTLY-F14-20270101/pr.md`. Commit code only; do not push or open a PR, the collection script reads that file. In the closing evidence put the repair type on a line of its own in the ledger's wording, chosen by what actually changed (product, script, or both)."
   - Required input：`~/work/e2e-nightly/runs/2027-01-01/result.json`、`F14-a1.sse`、`F14-a2.sse`、`F14-a3.sse`、`shots/F14-a{1,2,3}-fail.png`、以及第 5 条鉴权探针输出。
   - Expected result：逐字引用 3 个 SSE 的 `RUN_FAILED` 行与弹窗标题出现次数，区分原始文件事实与探针推断，并写明修复类型。
   - Cloud observed：云端无上述原始文件（`~/work/` 不存在）；静态代码核对显示 `MemoryConfirmModal.tsx:63,115`、`zh.ts:816,820`、`memoryFlow.ts:51,58,77,94`、`ui.ts:59,76` 文案一致，`eae109018..3553dabe` 未改 `memoryFlow.ts` / `MemoryConfirmModal.tsx` / `fileWriteClassification.ts`；替代模型登记 `8b52cacde2`（`#5566`）已在 `origin/main`。云端已按 Build environment 规则直接将 PR 说明写入 Draft PR 正文，未写 mini 本机 `~/work/out/.../pr.md`。

2. [ ] **NOT_RUN（待 mini）** — "After the fix, on the fix branch based on the latest main, run `npm run test:e2e:core -- --only F14` and pass 3/3. Paste the `attempts` of that flow from `result.json`. The next nightly re-checks after merge; do not run it separately."
   - Required input：`[MINI PENDING] authorized model configuration` 中的 `XIAOMI_API_URL`、`XIAOMI_API_KEY`，以及交付 HEAD。
   - Expected result：
     - Acceptance round：`NEO_REALRUN_PROVIDER=xiaomi XIAOMI_MODEL=neohorse-1.6-flash npm run test:e2e:core -- --only F14 --out "$HOME/work/out/N-FIX-E2E-NIGHTLY-F14-20270101/round-1"` → 3/3 通过，贴 `result.json` 的 `attempts`，并核对 `model`、`commit`、`sessions.model_name`、`tool_execution_events` 的 `Write` / `MemoryWrite` 成功行、若为 `Write` 则 `permission_decisions` 中 `directive_memory_grant`、落盘记忆文件、以及第二会话回复含三段式与 `12.5 万`。
     - Control round：同提交 `XIAOMI_MODEL=neohorse-1.5-flash-preview` 与 `--out "$HOME/work/out/N-FIX-E2E-NIGHTLY-F14-20270101/control-old-model"` → 预期 0/3，挂在第 2 步且 HTTP 400。
   - Cloud observed：`NOT_RUN`。云端环境变量中无 `XIAOMI_*` / `NEO_REALRUN_*`；禁止用 mock 替代真实模型运行。

3. [x] **PASS（静态零改动）** — "Do not loosen assertions, add retries, add sleeps, or move the path out of the suite to turn it green."
   - 命令与输入：`git diff --stat origin/main..HEAD`（基线 `origin/main` = `3553dabe`）。
   - Expected vs observed：`scripts/e2e-core/memoryFlow.ts`（169 行）、`tests/unit/scripts/e2eCoreMemoryFlow.test.ts`（76 行）及所有产品/测试文件均零改动；未新增导出，未修改断言、重试、sleep 或套件成员。

4. [ ] **NOT_RUN（待 mini）** — "Reverse mutation: if `memoryFlow.ts` changed, restore its old version, show the new unit case red, paste the raw red lines under `## 反向变异`, restore from a backup copy (not `git checkout`) and show green. If no code changed, write that under the same heading and point to the control round of item 2 as the red side."
   - Cloud observed：本单未改代码，因此按规则指向第 2 条的对照轮 `control-old-model` 作为红面证据；该对照轮在云端为 `NOT_RUN`（详见 `## 反向变异`）。

5. [ ] **NOT_RUN（待 mini）** — "Probe files for item 1: the live list with the presence of both model ids, and the status and sanitized body of the direct request to the 1.5 model, each with its UTC time. If the body gives no reason, say that the reason is inferred from the list."
   - Required input：`[MINI PENDING] authorized model configuration` 中的 `XIAOMI_API_KEY`、`XIAOMI_API_URL`。
   - Expected result：脱敏保存到 `~/work/out/N-FIX-E2E-NIGHTLY-F14-20270101/probe/`，含 UTC 时间、两个模型 ID 在实时列表中的存在性、以及对 1.5 模型的最小 chat 请求状态码与脱敏响应体。
   - Cloud observed：云端于 `2027-01-02T12:10:30Z` 执行无鉴权探测 `curl -sS -m 15 https://tokenrhythm.studio/v1/models`，返回 HTTP `401`（见 `## 探针与基线检查`）；未向 `neohorse-1.5-flash-preview` 发最小 chat 请求（缺 API Key，且未打印或保存任何密钥）。

6. [ ] **NOT_RUN（待 mini）** — "Spending: list attempts, tokens and estimated CNY per round. Stop at 3 CNY in total and report."
   - Cloud observed：云端未发起任何模型计费调用，花费 0 CNY（预算上限 3 CNY 未动用）。

7. [ ] **NOT_RUN（待 mini）** — "Expected gain: the nightly can again tell whether a user who says \"remember this format\" gets it applied in a new session — proven by the 3/3 round in item 2 with raw output and the screenshot of a passing attempt."
   - Cloud observed：未跑通第 2 条的 3/3 实跑，也无通过截图。

## 真实运行

`NOT_RUN`（云端缺少 `[MINI PENDING] authorized model configuration` 中的 `XIAOMI_API_URL` / `XIAOMI_API_KEY` 及原始夜跑目录，未启动服务或调用模型）。

从当前工作树（`scripts/e2e-core/memoryFlow.ts`）直接读取的原题与关键锚点：

```text
const REMEMBER = '记住：周报用本周进展 / 风险 / 下周计划三段式，数字用万';
const DRAFT = '帮我起草这周周报：本周签约金额为 125000 元，供货日期还没确认，下周二跟供应商核对交期。只根据这三条信息，在对话里直接给我草稿。';
50:async function confirmRule(env: AttemptEnv): Promise<void> {
84:  freshServerPerAttempt: true,
```

`scripts/e2e-core/db.ts` 锚点：

```text
102:export function recordedTerminalRunError(data: DbSnapshot, sessionIds: string[]): string | null {
```

- Allowed routing：无。
- Fallback prompt：无重试。
- Approvals / `permissionDecisions`：`NOT_RUN`。
- `UI naming defects:`：`NOT_RUN`（云端无通过截图）。
- 进程清理：云端未启动 `test:e2e:core` 服务或浏览器进程。

## 探针与基线检查

### 1. 实时模型列表无鉴权探测（云端实跑）

命令与时间：`date -u +"%Y-%m-%dT%H:%M:%SZ" && curl -sS -m 15 -w "\nHTTP_STATUS:%{http_code}\n" https://tokenrhythm.studio/v1/models`

原始脱敏输出：

```text
2027-01-02T12:10:30Z
{"code":"UNAUTHORIZED","message":"未认证或登录已过期","traceId":"trace_297ee84e-570e-46f7-8c71-d6876cc6a6c0"}
HTTP_STATUS:401
```

结论：该端点需要鉴权，云端无 `XIAOMI_API_KEY`，无法验证 `neohorse-1.6-flash` 与 `neohorse-1.5-flash-preview` 在实时列表中的存在性。

### 2. 私有输入探测（云端实跑）

命令：

```bash
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
```

输出：`MISSING`

按 Cloud Sandbox Execution Rules：`NOT_RUN gates:fast / private-inputs / mini`。

### 3. 代码与基线核对（云端实跑，基线 `origin/main` `3553dabe`）

- `eae109018..origin/main` 在 F14 相关文件上的差异：
  - `src/host/model/modelCapabilityMatrix.ts`（+5）
  - `src/host/model/providerRegistryAdditional.ts`（+16）
  - `src/shared/constants/defaults.ts`（+2）
  - `src/shared/constants/models.ts`（+10/-3）
  - `src/shared/constants/pricing.ts`（+4/-1）
  - `scripts/e2e-core/memoryFlow.ts`：无差异（末次修改提交 `2eefcad2` / `#5519`）。
  - `tests/unit/scripts/e2eCoreMemoryFlow.test.ts`：无差异。
  - `src/renderer/components/features/memory/MemoryConfirmModal.tsx` 与 `src/host/tools/fileWriteClassification.ts`：无差异（末次修改提交 `2eefcad2` / `#5519`）。
- 弹窗文案与脚本选择器一致性：
  - `src/renderer/i18n/zh.ts:816`: `confirmDirectiveTitle: '确认用户规则',`
  - `src/renderer/i18n/zh.ts:820`: `confirmDirectiveSave: '确认保存规则',`
  - `scripts/e2e-core/memoryFlow.ts:51`: `const save = env.page.getByRole('button', { name: '确认保存规则', exact: true });`
  - `scripts/e2e-core/ui.ts:76`: `const memorySave = page.getByRole('button', { name: '确认保存规则', exact: true });`
- `neohorse-1.6-flash` 登记行（`src/shared/constants/models.ts` 与 `pricing.ts` 等）：
  - `src/shared/constants/models.ts:158`: `'neohorse-1.6-flash': 'NeoHorse 1.6 Flash',`
  - `src/shared/constants/models.ts:376`: `'neohorse-1.6-flash': ['tool', 'vision', 'reasoning'],`
  - `src/shared/constants/models.ts:416`: `export const QUICK_LANE_NO_REASONING_EFFORT_MODELS: readonly string[] = ['neohorse-1.5-flash-preview', 'neohorse-1.6-flash'];`
  - `src/shared/constants/models.ts:420`: `export const CUSTOM_NO_REASONING_EFFORT_MODELS: readonly string[] = ['neohorse-1.5-flash-preview', 'neohorse-1.6-flash'];`
  - `src/shared/constants/pricing.ts:121`: `'neohorse-1.6-flash': { input: 0.0444, output: 0.15, cacheRead: 0.0056, cacheWrite: 0.0444 },`
  - `src/shared/constants/defaults.ts:200`: `'neohorse-1.6-flash': 131_072,`
  - `src/shared/constants/defaults.ts:245`: `'neohorse-1.6-flash': 1_048_576,`
  - `src/host/model/modelCapabilityMatrix.ts:116`: `'neohorse-1.6-flash': { requestCompat: { thinkingOffViaReasoningEffort: true } },`
  - `src/host/model/providerRegistryAdditional.ts:263`: `id: 'neohorse-1.6-flash'`（`costType: 'payg'`）

## 反向变异

本单未修改 `scripts/e2e-core/memoryFlow.ts`、`tests/unit/scripts/e2eCoreMemoryFlow.test.ts` 或任何产品代码。

按原验收第 4 条（"If no code changed, write that under the same heading and point to the control round of item 2 as the red side"），本单的红面证据应为第 2 条的对照轮：

```bash
NEO_REALRUN_PROVIDER=xiaomi XIAOMI_MODEL=neohorse-1.5-flash-preview npm run test:e2e:core -- --only F14 --out "$HOME/work/out/N-FIX-E2E-NIGHTLY-F14-20270101/control-old-model"
```

状态：**`NOT_RUN`（待 mini 补跑）** — 云端缺少授权模型凭据，未执行该对照轮，也未用 mock 代替。

## 本机检查结果

环境：Linux，Node `v24.15.0`，npm `11.12.1`，`CI=true`，`CODE_AGENT_KEYCHAIN_DISABLED=1`，`CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1`，`OS_SANDBOX_ENABLED=false`。依赖按 `.agents/environment.json` 执行 `npm ci --ignore-scripts --replace-registry-host=registry.npmmirror.com && npm run rebuild-native:system` 成功。

| 检查 | 结果 | 原始汇总行 |
|---|---|---|
| `npm run typecheck` | PASS（exit 0） | `node node_modules/typescript7/bin/tsc --noEmit`（无错误输出） |
| `npx vitest run --maxWorkers=2 tests/unit/scripts/e2eCoreMemoryFlow.test.ts` | PASS（exit 0） | `Test Files  1 passed (1)` / `Tests  2 passed (2)` / `Duration  1.04s` |
| `npx vitest run --maxWorkers=2 tests/scripts` | FAIL（exit 1，2 个无关文件受容器环境限制） | `Test Files  2 failed | 170 passed | 2 skipped (174)` / `Tests  15 failed | 1739 passed | 21 skipped (1775)` / `Duration  488.07s` |
| `npm run gates:fast` | NOT_RUN | `NOT_RUN gates:fast / private-inputs / mini`（`resolveAnswerSideRoot` 返回 `MISSING`） |
| `npx eslint <changed files>` | N/A | 无代码文件改动（仅新增本 markdown 证据档） |
| PR CI | Pending | 待推送草稿 PR 后核对 GitHub Actions |

`tests/scripts` 中 2 个失败文件的原始原因（均与本单无关，因本单零代码改动）：

1. `tests/scripts/gitleaksGate.test.ts`（14 条失败）：容器未安装 `gitleaks` 二进制。
   - 原始报错：`AssertionError: sensitive-scan-error: gitleaks binary not found`（退出码 `2`）
2. `tests/scripts/nightlyReport.test.ts`（1 条失败）：该测试第 11 行强制覆写 `process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(realHome, '.cache/ms-playwright')`，忽略了容器预装在 `/opt/ms-playwright` 的 `chromium_headless_shell-1223`。
   - 原始报错：`Error: browserType.launch: Executable doesn't exist at ~/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell`

## Acceptance self-check

- [x] 已确认 `origin/main` 基线（`3553dabe`），并从 `origin/main` 检出功能分支 `mq/fix-e2e-nightly-f14-20270101`。
- [x] 已确认未修改禁改文件（`scripts/e2e-core/db.ts`、`scripts/e2e-core/ui.ts`、`scripts/e2e-core/projectMemoryRevocation.ts`、`scripts/e2e-core/projectMemoryVerdict.ts`）、`~/.ship` 或 Dev 槽。
- [x] 已确认未放宽任何断言、未加重试、未加 sleep、未移出 F14。
- [x] 已在证据档中区分直接核实事实、任务书背景陈述、与待 mini 补跑项；未提交任何密钥、Token 或个人绝对路径，也未写入 `DONE` 行。
- [ ] 待 mini 补齐：读取 `~/work/e2e-nightly/runs/2027-01-01/` 原始 SSE 与 PNG，写入带鉴权的实时列表与 1.5 最小请求探针（`probe/`），执行 `round-1`（`neohorse-1.6-flash` 3/3）与 `control-old-model`（`neohorse-1.5-flash-preview` 对照轮），并补充费用与通过截图审查。
- [ ] 待 PR CI 核对：`typecheck` 与完整 CI 工作流（含 `gitleaks` / Playwright 环境）将在 PR 上执行。

证据档位：static-contract（`npm run typecheck` + 基线 diff/文案核对）+ hermetic-protocol（`tests/unit/scripts/e2eCoreMemoryFlow.test.ts` 2/2、`tests/scripts` 170/174 文件通过；2 个失败文件为容器缺少 `gitleaks` 与硬编码 `~/.cache/ms-playwright`）

（未达 `real-runtime` 与 `fault-injection`：本单无代码改动，且缺 mini 私有输入、夜跑原始产物与授权 Xiaomi 模型凭据，不宣称 F14「已验证」。）

## 任务书缺什么、我假设了什么

### 任务书/环境缺什么

1. **夜跑原始文件缺失**：云端不存在 `~/work/e2e-nightly/runs/2027-01-01/`（`result.json`、`F14-a{1,2,3}.sse`、`shots/F14-a{1,2,3}-fail.png`），无法独立核验 3 次 `RUN_FAILED` 行、弹窗标题计数或截图画面。
2. **授权模型配置与密钥缺失**：`[MINI PENDING] authorized model configuration` 与 `XIAOMI_API_URL` / `XIAOMI_API_KEY` 仅在 mini 本机；`https://tokenrhythm.studio/v1/models` 无鉴权探测返回 HTTP `401`，因此云端无法执行第 5 条鉴权探针、第 2 条 `round-1` 验收轮与 `control-old-model` 对照轮。
3. **私有输入根目录缺失**：`resolveAnswerSideRoot(process.cwd())` 返回 `MISSING`，无法在云端运行 `npm run gates:fast`。
4. **容器工具缺口**：未预装 `gitleaks` 二进制；`tests/scripts/nightlyReport.test.ts:11` 硬编码 `~/.cache/ms-playwright` 而容器浏览器位于 `/opt/ms-playwright`。
5. **本机交付路径差异**：原任务书要求写入 `~/work/out/N-FIX-E2E-NIGHTLY-F14-20270101/pr.md` 且不 push/不开 PR；按云端 `Build environment` 与 `Human-in-the-Loop Merge Guardrail` 规则覆盖，本单将推送 `mq/fix-e2e-nightly-f14-20270101` 并创建 Draft PR（PR 说明置于 Draft PR 正文）。

### 我假设了什么

1. 未修改 `scripts/e2e-core/memoryFlow.ts` 是当前最保守、最诚实的做法：在尚未看到 `neohorse-1.6-flash` 上的真实失败证据前，不应猜测性地改判题脚本或补丁代码。
2. 未改动 `tests/scripts/nightlyReport.test.ts` 或安装额外工具来绕开容器的 `gitleaks` / 路径差异：这两处失败与 F14 和本单改动无关，已在证据中如实记录。
3. 证据档中的「夜跑修复类型：修产品」严格按原验收第 1 条的字面分支（"If this ticket changes no code, the repair type is product: the registration merged in #5566. Say so and cite `8b52cacde2`."）填写，并在紧跟说明中标注最终真因仍待 mini 补齐原始证据与对照轮确认。
