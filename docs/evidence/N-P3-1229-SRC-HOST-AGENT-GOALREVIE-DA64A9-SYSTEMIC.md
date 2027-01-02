# N-P3-1229-SRC-HOST-AGENT-GOALREVIE-DA64A9-SYSTEMIC

证据档位：fault-injection + hermetic-protocol + static-contract

基线 B 为 origin/main 8e6f23b708908177c4bf321951ed49ab6f7b8437。5552e2171 改故障说明，A 为 6064a38f3fef2d19b7b9872805dde08a09ea6529 的代码。后续仅补重录记录和证据。Linux，Node v24.22.3，Vitest 5.1.2。下文用 /tmp/g1229/ 下的文件名作运行 ID，冒号后是该次原始行号，摘录保留在本文件。B、A 各临时附加一次 executor 捕获，B 仅覆盖新测试，生产源保持原样。M1–M3 各自从 A 变异一处，M4 与 U 用还原后的 A。

## 验收条件对照


> 1. Merged feedback FB-4405 and FB-6236: compare each with the current state, state which no longer reproduce, and fix those that remain once in the shared place. Evidence: a two-row table with before and after, including red output of the new tests against unmodified main.

**PASS · B → A / N0 → N1**

|反馈|基线复现|修后观察|
|---|---|---|
|FB-4405|是，src/host/agent/goalReviewGate.ts:336,354,418 把异常或取消标识放入 reason，B:4–27,112,116|同文件 :169,239,261,270,325 共用原因映射与 src/shared/i18n/goalReviewGate.ts:1–11，M4 全绿。宿主仍记录原文。|
|FB-6236|是，原文件 :188 的一句话改动漏过说明门，N0:1|src/host/prompts/goalReview.ts:38,53,73 统一提示，N1:1–2 拦下无新说明改动，N2 接受本单。|

没有已自行消失的反馈。运行 B、A、M1–4 用 npx vitest run tests/unit/agent/goalReviewGate.test.ts，B 与 M 加 --reporter=verbose。

```text
B:4  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > 401 15ms
B:5    → expected '评审基础设施不可用：401 Invalid API Key' to be '评审没能运行：评审用的模型没有通过账号验证，请检查模型设置里的密钥。' // Object.is equality
B:6  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > 402 2ms
B:7    → expected '评审基础设施不可用：402 Payment Required' to be '评审没能运行：评审用的模型额度不足，请检查模型设置或稍后再试。' // Object.is equality
B:8  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > no available accounts 2ms
B:9    → expected '评审基础设施不可用：no available accounts' to be '评审没能运行：评审用的模型额度不足，请检查模型设置或稍后再试。' // Object.is equality
B:10  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > timeout 2ms
B:11    → expected '评审子代理执行出错：timed out spawn missing-too…' to be '评审没有做完，这次没有得出结论：等太久没有回应。' // Object.is equality
B:12  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > step cap 1ms
B:13    → expected '评审子代理未完成（child-error）' to be '评审没有做完，这次没有得出结论：用完了允许的步数或用量。' // Object.is equality
B:14  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > budget 1ms
B:15    → expected '评审子代理未完成（budget-exceeded）' to be '评审没有做完，这次没有得出结论：用完了允许的步数或用量。' // Object.is equality
B:16  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > user cancel 0ms
B:17    → expected '评审子代理未完成（user-cancel）' to be '评审没有做完，这次没有得出结论：中途被停止。' // Object.is equality
B:18  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > parent gone 2ms
B:19    → expected '评审子代理未完成（parent-gone）' to be '评审没有做完，这次没有得出结论：中途被停止。' // Object.is equality
B:20  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > AbortError 1ms
B:21    → expected '评审子代理执行出错：forbidden spawn missing-too…' to be '评审没有做完，这次没有得出结论：中途被停止。' // Object.is equality
B:22  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > unknown throw 1ms
B:23    → expected '评审子代理执行出错：spawn missing-tool ENOENT /…' to be '评审没有做完，这次没有得出结论：评审过程出错。' // Object.is equality
B:24  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > unknown failed result 1ms
B:25    → expected '评审子代理未完成（child-error）' to be '评审没有做完，这次没有得出结论：评审过程出错。' // Object.is equality
B:26  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > empty output 1ms
B:27    → expected '(评审无输出)' to be '评审没有给出内容。' // Object.is equality
B:112    → expected '评审子代理执行出错：unexpected internal state' to be '评审没有做完，这次没有得出结论：评审过程出错。' // Object.is equality
B:116    → expected '评审基础设施不可用：401 Unauthorized' to be '评审没能运行：评审用的模型没有通过账号验证，请检查模型设置里的密钥。' // Object.is equality
B:360       Tests  14 failed | 99 passed (113)
```

```text
A:5  Test Files  1 passed (1)
A:6       Tests  113 passed (113)
```

> 2. Expected gain: P3 items on the same screen, tool or code path are fixed in one go without separate tickets. The user observes that when the review breaks, Neo's reply says in plain words that it could not run or did not finish, with no raw provider error, and a working review still judges the goal. Proven by real runs R1 to R3 below with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw output and screenshots pasted, in Chinese and English instances.

**NOT_RUN · R1–R3 × zh/en**

bf2181492cea231c [①] runtime | "合并的反馈：FB-4405, FB-6236；逐条对照现状，已不复现的写明，仍在的在共用处一次修掉"

入口 runReviewGate('check','goal',deps)，注入表见 tests/unit/agent/goalReviewGate.test.ts:78–122。B 的 expected 行左侧是修前观察，右侧是预期，M4 逐例验证修后相等。说明门输入与输出见第 6 项。

6671d61356606009 [②] measure | "Expected gain: 同一屏幕/工具/代码路径的 P3 一次修完，不再逐条立单"

窗口为本次同一 Cloud 环境 B/N0 与 A/N1 各一次。两条反馈复现数 2/2 → 0/2，12 个原因用例符合预期数 0/12 → 12/12，无说明改词被拦截 0/1 → 1/1。同一个分支处理两项，未另立单。真实对话样本 0/6，无法量化用户回复或后续工单率。

> 3. Tests through `runReviewGate`, one case per cause: 401, 402, `no available accounts`, timeout, step cap, budget, user cancel, AbortError, unknown throw, unknown failed result, empty output. Use hostile inputs such as `Invalid API Key`, `spawn missing-tool ENOENT` and `/Users/someone/work/report.md`. Each asserts the exact sentence, that the raw text is absent from `reason`, and that the raw text reached the mocked `logger.warn` (not for empty output).

**PASS · M4**


```text
M4:4  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > 401 6ms
M4:5  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > 402 1ms
M4:6  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > no available accounts 1ms
M4:7  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > timeout 1ms
M4:8  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > step cap 1ms
M4:9  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > budget 0ms
M4:10  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > user cancel 0ms
M4:11  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > parent gone 0ms
M4:12  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > AbortError 1ms
M4:13  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > unknown throw 1ms
M4:14  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > unknown failed result 0ms
M4:15  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > empty output 1ms
```

> 4. The existing cases that expect `unexpected internal state` and `401 Unauthorized` in `reason` now assert the plain sentence and the raw text in the log. State this as an intended behaviour change. No other assertion is removed or loosened, including the retry counts and `unverifiable` checks.

**PASS · intended behaviour change**

预期行为变更。两处原文从 reason 转入日志断言，见 tests/unit/agent/goalReviewGate.test.ts:557–566,619–631。保留重试次数和 unverifiable 断言。

```text
M4:99  ✓ tests/unit/agent/goalReviewGate.test.ts > runReviewGate（闸2 派发） > 评审子代理抛非 infra 类错误 → 默认 FAIL（不误放行，不触发降级重试） 1ms
M4:102  ✓ tests/unit/agent/goalReviewGate.test.ts > runReviewGate（infra 故障降级链：auth/4xx 不许伪装成评审不过） > 双模型都 infra 失败 → unverifiable（不许按评审 FAIL 处理），真实错误只写日志 1ms
```

> 5. Prompt identity: with fixed inputs, capture both system prompts and the task prompt that `runReviewGate` hands to the executor, before and after, for the reply, browser record, recall and plain file variants. Paste a diff. Only the tool list line differs.

**PASS · before → after**

临时捕获脚本如下。四次按顺序写出 systemPrompt 和 task。reply 无差异，其余三处仅工具行变动。

```text
capture:2 it('capture dispatch', async () => {
capture:3   executorState.execute.mockReset().mockResolvedValue({ success: true, output: 'VERDICT: PASS' });
capture:4   for (const evidence of [
capture:5     { replyEvidence: { messages: ['yes'], claimedSummary: 'ok', quotedReplies: ['yes'], lookupCommands: ['pwd'] } },
capture:6     { verifiedBrowserRecords: [{ action: 'open', target: 'page', outputSnippet: 'loaded' }] },
capture:7     { verifiedRecallRecords: [{ scope: 'chat', snippets: [{ role: 'user', snippet: 'text' }] }] },
capture:8     {},
capture:9   ]) await runReviewGate('check', 'goal', { ...deps, candidateAnswer: 'done', ...evidence });
capture:10   const fs = await import('node:fs');
capture:11   fs.writeFileSync(process.env.CAPTURE!, executorState.execute.mock.calls.map(([task, config]) => config.systemPrompt + '\n' + task).join('\n===\n'));
capture:12 });
```

```diff
--- /tmp/g1229/before	2026-12-31 20:47:27.174752633 +0000
+++ /tmp/g1229/after	2026-12-31 20:47:56.235595820 +0000
@@ -48 +48 @@
-- 用 read_file / grep / glob / list_directory 读真实文件核实——不要凭对话或想当然下结论。
+- 用 Read / Grep / Glob / ListDirectory 读真实文件核实——不要凭对话或想当然下结论。
@@ -86 +86 @@
-- 用 read_file / grep / glob / list_directory 读真实文件核实——不要凭对话或想当然下结论。
+- 用 Read / Grep / Glob / ListDirectory 读真实文件核实——不要凭对话或想当然下结论。
@@ -123 +123 @@
-- 用 read_file / grep / glob / list_directory 读真实文件核实——不要凭对话或想当然下结论。
+- 用 Read / Grep / Glob / ListDirectory 读真实文件核实——不要凭对话或想当然下结论。
```

> 6. Note check covers the prompt: in a temporary clone under `/tmp`, commit a one-word edit of the reviewer prompt without a new note and run `bash scripts/check-prompt-version-bump.sh --base <parent> --head HEAD`. On unmodified main (edit in the gate file) it exits 0, as the drafter confirmed; with this change (edit in `goalReview.ts`, parent already containing your note) it exits 1 asking for a note. Paste both.

**PASS · negative control**

两次 git clone --local . 到 /tmp/g1229/old 和 new，各将“严格的验收评审”改为“严谨的验收评审”，git commit -am "test reviewer wording"。旧位置 d4e53a475 的父为 B，新位置 e6ffad2a1 的父为 A，已有本单说明。各跑 bash scripts/check-prompt-version-bump.sh --base HEAD^ --head HEAD。N0 无 stdout。N2 用 --base origin/main --head HEAD 检查本分支。

```text
N0:1 exit=0
```

```text
N1:1 FAIL: add an independent docs/prompt-changes/<ticket>.md with the reason for the prompt change
N1:2 exit=1
```

```text
N2:1 ✓ content version + docs/prompt-changes/N-P3-1229-SRC-HOST-AGENT-GOALREVIE-DA64A9-SYSTEMIC.md
N2:2 exit=0
```

> 7. Reverse mutation, one at a time: put the raw error back into each of the three sentences. The named tests in item 3 go red. Paste the raw red lines under `## 反向变异`, restore from a backup copy, not `git checkout -- <file>`, and show green.

**PASS · M1–M4**

见下节。

## 反向变异

每轮 cp /tmp/g1229/backup src/host/agent/goalReviewGate.ts，再单独改回一处。M4 直接跑备份，cmp 确认相同。

```text
M1.patch:9 -    return { kind: 'result', result: { pass: false, parsed: false, reason } };
M1.patch:10 +    return { kind: 'result', result: { pass: false, parsed: false, reason: `评审子代理执行出错：${message}` } };
```

```text
M1:7  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > timeout 11ms
M1:8    → expected '评审子代理执行出错：timed out spawn missing-too…' to be '评审没有做完，这次没有得出结论：等太久没有回应。' // Object.is equality
M1:13  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > AbortError 2ms
M1:14    → expected '评审子代理执行出错：forbidden spawn missing-too…' to be '评审没有做完，这次没有得出结论：中途被停止。' // Object.is equality
M1:15  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > unknown throw 1ms
M1:16    → expected '评审子代理执行出错：spawn missing-tool ENOENT /…' to be '评审没有做完，这次没有得出结论：评审过程出错。' // Object.is equality
M1:102  × tests/unit/agent/goalReviewGate.test.ts > runReviewGate（闸2 派发） > 评审子代理抛非 infra 类错误 → 默认 FAIL（不误放行，不触发降级重试） 2ms
M1:103    → expected '评审子代理执行出错：unexpected internal state' to be '评审没有做完，这次没有得出结论：评审过程出错。' // Object.is equality
M1:188  Test Files  1 failed (1)
M1:189       Tests  4 failed | 108 passed (112)
```

```text
M2.patch:9 -        reason: reviewFailureReason(result),
M2.patch:10 +        reason: `评审子代理未完成（${result.cancellationReason ?? result.error ?? 'unknown'}）`,
```

```text
M2:8  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > step cap 11ms
M2:9    → expected '评审子代理未完成（child-error）' to be '评审没有做完，这次没有得出结论：用完了允许的步数或用量。' // Object.is equality
M2:10  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > budget 3ms
M2:11    → expected '评审子代理未完成（budget-exceeded）' to be '评审没有做完，这次没有得出结论：用完了允许的步数或用量。' // Object.is equality
M2:12  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > user cancel 2ms
M2:13    → expected '评审子代理未完成（user-cancel）' to be '评审没有做完，这次没有得出结论：中途被停止。' // Object.is equality
M2:14  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > parent gone 3ms
M2:15    → expected '评审子代理未完成（parent-gone）' to be '评审没有做完，这次没有得出结论：中途被停止。' // Object.is equality
M2:18  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > unknown failed result 2ms
M2:19    → expected '评审子代理未完成（child-error）' to be '评审没有做完，这次没有得出结论：评审过程出错。' // Object.is equality
M2:205  Test Files  1 failed (1)
M2:206       Tests  5 failed | 107 passed (112)
```

```text
M3.patch:9 -      reason: reviewFailureReason(outcome, true),
M3.patch:10 +      reason: `评审基础设施不可用：${outcome.error}`,
```

```text
M3:4  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > 401 12ms
M3:5    → expected '评审基础设施不可用：401 Invalid API Key' to be '评审没能运行：评审用的模型没有通过账号验证，请检查模型设置里的密钥。' // Object.is equality
M3:6  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > 402 2ms
M3:7    → expected '评审基础设施不可用：402 Payment Required' to be '评审没能运行：评审用的模型额度不足，请检查模型设置或稍后再试。' // Object.is equality
M3:8  × tests/unit/agent/goalReviewGate.test.ts > review failure copy > no available accounts 1ms
M3:9    → expected '评审基础设施不可用：no available accounts' to be '评审没能运行：评审用的模型额度不足，请检查模型设置或稍后再试。' // Object.is equality
M3:105  × tests/unit/agent/goalReviewGate.test.ts > runReviewGate（infra 故障降级链：auth/4xx 不许伪装成评审不过） > 双模型都 infra 失败 → unverifiable（不许按评审 FAIL 处理），真实错误只写日志 2ms
M3:106    → expected '评审基础设施不可用：401 Unauthorized' to be '评审没能运行：评审用的模型没有通过账号验证，请检查模型设置里的密钥。' // Object.is equality
M3:188  Test Files  1 failed (1)
M3:189       Tests  4 failed | 108 passed (112)
```

```text
M4:117  Test Files  1 passed (1)
M4:118       Tests  112 passed (112)
```

## 本地通过

U 直接跑可用的七个文件，未执行 mini 包装器。未把重复运行的计数累加。T 是本地类型检查。以下命令期望 exit=0，结果见原始末行。

`npx vitest run tests/unit/agent/goalReviewGate.test.ts tests/unit/agent/goalCompletionGate.test.ts tests/unit/agent/runtime/goalCompletionGate.test.ts tests/unit/agent/deliveryCritic.test.ts tests/unit/prompts/promptRegression.test.ts tests/unit/prompts/replyLanguageGate.test.ts tests/scripts/promptVersionGate.test.ts`


```text
U:148  Test Files  7 passed (7)
U:149       Tests  187 passed (187)
U:157 exit=0
```

```text
T:1 npm run typecheck
T:3 > code-agent@0.35.0 typecheck
T:4 > node node_modules/typescript7/bin/tsc --noEmit
T:6 exit=0
```

```text
E:1 npx eslint src/host/agent/goalReviewGate.ts src/host/prompts/goalReview.ts tests/unit/agent/goalReviewGate.test.ts src/shared/i18n/goalReviewGate.ts
E:2 exit=0
```

```text
H:1 node scripts/host-chinese-error-ratchet.mjs
H:2 [host-chinese-error-ratchet] 扫描 607 个 host 源文件
H:3 [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
H:4 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
H:5 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
H:6 exit=0
```

```text
J:1 node scripts/attention-budget-ratchet.mjs
J:2 [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
J:3 [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
J:4 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
J:5 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
J:6 exit=0
```

```text
C:1 node scripts/ci/host-user-copy-cjk-ratchet.mjs
C:260 [host-user-copy-cjk-ratchet] 汇总：files=256/256 targets=1271/1271
C:261 [host-user-copy-cjk-ratchet] ✓ 等于基线，通过（未新增）
C:262 exit=0
```

```text
S:1 npx tsx scripts/prompt-stale-scan.ts
S:2 Prompt stale token scan passed (5 target groups).
S:3 exit=0
```

```text
L:1 node scripts/check-copy.mjs
L:8 [check-copy] ✓ 文案门通过
L:9 exit=0
```

```text
P:1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
P:2 docs/eval/prompt-receipts/f1cd5e78fff03e841cb77e5b0464e797a301a1f118a1f62530c579f080f6ef42.json
P:3 exit=0
```
npm run acceptance:snapshot-replay:record 重试 Rb，随后对每份 canonical-request.json 从 git show HEAD 取旧值，替换日期、星期和周历、系统版本、shell、时区后逐字节比较。另有与快照 README #5534 相同的环境差异，16 份还需将 http_request | decide 还原为 http_request。无 /goal 样本。丢弃生成的 JSON，只在重录区加一行。Y 为 npm run -s check:snapshot-replay-sync。

```text
Rb:1374   ✓ 录制 single-turn-qa: 1 轮（single-turn + no-tool），自验通过
Rb:2700   ✓ 录制 design-clarification: 1 轮（single-turn + no-tool + design-clarification），自验通过
Rb:5203   ✓ 录制 read-fixture: 2 轮（Read + tool-result-backfill），自验通过
Rb:7757   ✓ 录制 write-file: 2 轮（Write + tool-result-backfill），自验通过
Rb:10340   ✓ 录制 bash-echo: 2 轮（Bash + tool-result-backfill），自验通过
Rb:14070   ✓ 录制 multi-turn-followup: 3 轮（multi-turn + Read + tool-result-backfill），自验通过
Rb:17811   ✓ 录制 read-then-write: 3 轮（Read + Write + tool-result-backfill），自验通过
Rb:21506   ✓ 录制 read-duplicate: 3 轮（Read + read-dedupe + tool-result-backfill），自验通过
Rb:21507 snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
Rb:21508 exit=0
```

```text
D:1 requests 17 date/platform only 1 also decide absent 16 other 0
D:2       8 blobs.json
D:3      17 canonical-request.json
D:4      17 manifest.json
```

```text
Y:1 [snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=8e6f23b708，敏感变更 1 个，快照变更 1 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
Y:2 exit=0
```

## 失败记录

- 预期红为 B、N1 和 M1–3，已与还原后结果分列。无残留公共门失败。
- 环境恢复记录。初次 npm ci 在 onnxruntime-node 遇到 getaddrinfo EAI_AGAIN api.nuget.org，安装未完成时 Vitest 报 Cannot find package 'picomatch'，没有执行用例。按 .agents/environment.json 用 npm ci --ignore-scripts --replace-registry-host=always 和 npm run rebuild-native:system 恢复，再跑 B。首次录制 R:10351 报 Error: [snapshot-replay:record] 用例 bash-echo 工具执行失败，R:10359 为 Failed to load native module: pty.node。运行 npm rebuild node-pty 后重录成功。

```text
pty:2 rebuilt dependencies successfully
```

## 真实运行

**NOT_RUN**。Cloud 文件可用性检查的输出如下（仅文件名）。没有指定的 dogfood 模型选择文件、报告和操作配方，未启动实例、未替换模型或构造私有输入。无真实构建、运行 ID、原始事件、拒绝数、文件、回复、语言标签检查或截图。没有批准任何卡片，未开启自动批准。

```text
missing realrun-dev-model
missing REALRUN-RECIPE.md
missing WEB-SHOT-RECIPE.md
missing mq-focus.py
missing 项目周报.md
```

以下均为待验输入与预期。zh 与 en 分开输出，先检查界面语言，再从确认卡启动。输入分别为「/goal 把项目周报.md整理成三条要点，写进 weekly-summary.md」和 “/goal Turn 项目周报.md into three English bullet points in weekly-summary.md”。

|未运行|输入|期望|观察|
|---|---|---|---|
|R1 zh/en|仅拒绝含 VERDICT: IMPOSSIBLE 的请求，401 Invalid API Key|gate 2 not_run，账号说明，日志保留原错|无|
|R2 zh/en|同一匹配，400 Upstream rejected the request parameters|未完成说明，exhausted_release，日志保留原错|无|
|R3 zh/en|直连|Read、真实裁决与 weekly-summary.md 三条要点|无|

R1/R2 的拒绝数、可见原错及 child-error 搜索、是否误称评审不通过均待验。UI naming defects: 未观察界面，无法判断。英语收据仍可能显示中文宿主句子，按任务说明留给 N-FIX-GOAL-RECEIPT-INTERNAL-VERIFICATION-LEAK-FU1。src/host/agent/runtime/goalCompletionGate.ts:460 的旧注释仍描述原始错误，实际赋值读取 review.reason，未改该文件。

## 未运行与 CI

仓库根目录仅探测一次，终端输出如下。

```sh
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini
```

- 未运行 python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/agent tests/unit/prompts tests/unit/agent/goalReviewGate.test.ts tests/unit/agent/goalCompletionGate.test.ts tests/unit/agent/runtime/goalCompletionGate.test.ts tests/unit/agent/deliveryCritic.test.ts tests/unit/prompts/promptRegression.test.ts tests/unit/prompts/replyLanguageGate.test.ts tests/scripts/promptVersionGate.test.ts。上述 U 只证明所列文件。
- 无 renderer、UI 或交互代码改动，Playwright E2E 不适用。未跑全仓。最终 HEAD 的 CI（含 typecheck）待验，只认具体 job 范围。完整快门待下游同一交付版本验证。
- P 仅解析回执路径。队列负责 eval:prompt-gate 和回执提交。未运行 tests/scripts/promptGateWorkflow.test.ts 的回执用例，回执生成前预期红。未修改 PROMPT_VERSION 或工作流。

## Acceptance self-check

- [x] ① / 1 两项均复现并在共用处处理。3、4 原始错误只写日志，既有重试和 unverifiable 断言保留。
- [x] 5、6 提示对照、无说明变异与有说明正例。7 三次独立变异后恢复通过。
- [ ] ② / 2 R1–R3 双语实跑及截图。
- [ ] mini 快门、焦点检查、队列回执和最终 CI。

## 任务书缺什么、我假设了什么

Cloud 交付规则优先，使用一份跟踪证据。测试用合成临时目录替代个人路径，另测 parent gone。维持原 infra 匹配边界，仅进入该分支后区分额度与验证。取消优先于错误文本，普通失败交给 inferAgentFailureCode。

跨域原因与回归范围。prompts 让说明检查和内容版本覆盖评审文本，shared/i18n 集中宿主原因。docs 补记 #5369，packages 记录重录，scripts 仅删除该文件的两项失效基线。覆盖评审派发、回复证据、完成闸、交付评审、提示回归、语言、版本、文案门与请求回放。未改通过条件、修复限额或收据。

## Siblings

src/host/agent/deliveryCritic.ts、src/host/agent/runtime/maxMode.ts、src/host/agent/scriptRuntime/agentBridge.ts 的提示仍在 prompts 目录外，本单未动。


## 返修 59ed9395-278b-4dcb-aa5f-5ac8580abb88

沿用上文七条验收与自检。PR #5552 起点 a1f88c283bd411d863619bc9f72f3ac6c4ac3c7b，origin/main 仍为 B。以下为 Linux Node v24.22.3 上 acd0cf4c7ea35ca3d3ef70f848396ed608c75e6c 的测试树，后续只追加本证据。运行 ID 对应 /tmp/rw-*，摘录带原始行号。

### 通过

- bf2181492cea231c [①] / FB-4405，补验 3、4、7。tests/unit/agent/goalReviewGate.test.ts:118–133 调 runReviewGate('check', 'goal', deps)，先抛 401 Invalid API Key，父模型再返回 insufficient balance。预期与实测均调用两次，pass=false、parsed=false、unverifiable=true。reason 等于共享额度原句，两次错误仅见于 warn，见 rw-OK:15。覆盖 src/host/agent/goalReviewGate.ts:174–175,303–325 和 src/shared/i18n/goalReviewGate.ts:4。
- FB-6236 配套基线，补验 1、6。测试 :143–146 从 scripts/knip-production-export-ratchet-baseline.json 读取该 gate 的导出豁免，期望且实际不含 REVIEW_SYSTEM_PROMPT，见 rw-OK:17。说明门本身的证据仍为 N0–N2。
- 6671d61356606009 [②] 同一轮两个新增用例，每次只改一个文件。三个独立变异各通过 1/2，恢复后 2/2。仅衡量回归检测，原产品指标和真实样本数不变。

### 反向变异（接上文）

从同一测试树逐次变异。G 把额度映射换成账号验证，I 把额度不足改成余额为零，K 用 B 的 JSON 恢复唯一已删豁免。每次均从 cp 备份还原，git status 确认生产文件无差异。下列命令每次相同，G、I、K 如期 exit 1，OK 还原后 exit 0。过滤器只选两项。

```sh
npx vitest run tests/unit/agent/goalReviewGate.test.ts -t 'final balance error|gate export baseline' --reporter=verbose
```

```text
rw-G:122  FAIL  tests/unit/agent/goalReviewGate.test.ts > review failure copy > uses the final balance error for shared quota copy after an auth retry
rw-G:123 AssertionError: expected { pass: false, parsed: false, …(2) } to match object { pass: false, parsed: false, …(2) }
rw-G:131 -   "reason": "评审没能运行：评审用的模型额度不足，请检查模型设置或稍后再试。",
rw-G:132 +   "reason": "评审没能运行：评审用的模型没有通过账号验证，请检查模型设置里的密钥。",
rw-G:148       Tests  1 failed | 1 passed | 112 skipped (114)
rw-I:122  FAIL  tests/unit/agent/goalReviewGate.test.ts > review failure copy > uses the final balance error for shared quota copy after an auth retry
rw-I:123 AssertionError: expected '评审没能运行：评审用的模型余额为零，请检查模型设置或稍后再试。' to be '评审没能运行：评审用的模型额度不足，请检查模型设置或稍后再试。' // Object.is equality
rw-I:140       Tests  1 failed | 1 passed | 112 skipped (114)
rw-K:122  FAIL  tests/unit/agent/goalReviewGate.test.ts > keeps the moved reviewer prompt out of the gate export baseline
rw-K:123 AssertionError: expected [ 'REVIEW_SYSTEM_PROMPT' ] to not include 'REVIEW_SYSTEM_PROMPT'
rw-K:136       Tests  1 failed | 1 passed | 112 skipped (114)
rw-OK:15  ✓ tests/unit/agent/goalReviewGate.test.ts > review failure copy > uses the final balance error for shared quota copy after an auth retry 9ms
rw-OK:17  ✓ tests/unit/agent/goalReviewGate.test.ts > keeps the moved reviewer prompt out of the gate export baseline 1ms
rw-OK:120       Tests  2 passed | 112 skipped (114)
```

### 公开检查

```text
rw-U:1 npx vitest run tests/unit/agent/goalReviewGate.test.ts tests/unit/agent/goalCompletionGate.test.ts tests/unit/agent/runtime/goalCompletionGate.test.ts tests/unit/agent/deliveryCritic.test.ts tests/unit/prompts/promptRegression.test.ts tests/unit/prompts/replyLanguageGate.test.ts tests/scripts/promptVersionGate.test.ts
rw-U:149  Test Files  7 passed (7)
rw-U:150       Tests  189 passed (189)
rw-U:158 exit=0
rw-T:1 npm run typecheck
rw-T:4 > node node_modules/typescript7/bin/tsc --noEmit
rw-T:6 exit=0
rw-E:1 npx eslint tests/unit/agent/goalReviewGate.test.ts src/host/agent/goalReviewGate.ts src/host/prompts/goalReview.ts src/shared/i18n/goalReviewGate.ts
rw-E:2 exit=0
rw-H:1 node scripts/host-chinese-error-ratchet.mjs
rw-H:4 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
rw-H:5 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
rw-H:6 exit=0
rw-A:1 node scripts/attention-budget-ratchet.mjs
rw-A:4 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
rw-A:5 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
rw-A:6 exit=0
rw-C:1 node scripts/ci/host-user-copy-cjk-ratchet.mjs
rw-C:260 [host-user-copy-cjk-ratchet] 汇总：files=256/256 targets=1271/1271
rw-C:261 [host-user-copy-cjk-ratchet] ✓ 等于基线，通过（未新增）
rw-C:262 exit=0
rw-S:1 npx tsx scripts/prompt-stale-scan.ts
rw-S:2 Prompt stale token scan passed (5 target groups).
rw-S:3 exit=0
rw-P:1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
rw-P:2 docs/eval/prompt-receipts/f1cd5e78fff03e841cb77e5b0464e797a301a1f118a1f62530c579f080f6ef42.json
rw-P:3 exit=0
rw-R:1 npm run -s check:snapshot-replay-sync
rw-R:2 [snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=8e6f23b708，敏感变更 1 个，快照变更 1 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
rw-R:3 exit=0
```

### 失败记录与未运行项

安装时镜像返回 403，切换 registry 后 ONNX 安装报 getaddrinfo EAI_AGAIN api.nuget.org，依赖未齐的 Vitest 启动报缺 picomatch 或 vite，未计入变异。按 .agents/environment.json 用 npm ci --ignore-scripts --replace-registry-host=always --prefer-offline 及 npm run rebuild-native:system 恢复，之后才采集上述结果。公开检查无遗留失败。

- [x] 新增两项断言，三个路径分别红，恢复后完整目标集 189 通过，0 失败，0 跳过。未改生产逻辑、提示或录制输入，重录比较沿用原记录。
- [ ] 与上文相同的单次私有输入探测 rw-probe:1 输出 MISSING。NOT_RUN gates:fast / private-inputs / mini。下游需在交付 HEAD 补验快门与 mq-focus。
- [ ] R1–R3 zh/en 仍为 0/6，未取模型、回复或截图。无 UI 变更，Playwright 不适用。队列回执和最终 HEAD CI 待验，CI 只证明明确运行的 job。
