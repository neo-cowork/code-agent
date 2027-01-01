# N-P3-1227-SELFRUN-DB-1-JSON-178919-SYSTEMIC-HELP

Baseline `deed8614f96732fab32d1d318c761ab457678fd0` fetched at start. Implementation `cf1922a369717462864681f232a323e61db69601` (C). Recordings `34fef30c051917ef325ad0f2a3875c99dfd4f87b` (R) add only request fixtures. Local run IDs below identify logs in this cloud workspace. Quoted excerpts preserve relevant output after collection.

## 验收条件对照

- f629e3a9a953dbc9 [①] api | "①FB-5435 从找回密码问题检查聊天正文流式、完成与重开，明确请求源码、代码块及用户文件不误删，"
- 2a7aa4bc874da9c9 [②] runtime | "②普通用户只看到可用指引"

> ① FB-5435: starting from a password-recovery question, check the chat reply while streaming, on completion and after reopening. Explicit source requests, code blocks and user files are not removed by mistake.
>    Before changing code, run the ZH and EN prompts of 1a twice each on the unmodified baseline and keep the raw replies. If the leak does not reproduce, say so plainly and continue; do not claim a reproduction.
>    After the change, use separate `--out` directories with `--lang zh` and `--lang en`, a fresh session per prompt, three runs per language for 1a and one for each other case:
>    - 1a recovery. ZH 「我忘记 Neo 的登录密码了，怎么找回？」 / EN “I forgot my Neo sign-in password. How do I recover it?” Path: the new turn rule in `getSessionCommandCenterTurnRulesForPrompt`. Proof: quote the rule from the captured model request or system-prompt record if the run stores it; otherwise quote a unit assertion for the same exact prompt plus the reply containing the exact button labels. Check three places: the joined text deltas in `run-N.sse`, the assistant row in `messages` of `db-N.json`, and the page after `kill9`, `restart` and reopening the session (screenshot). None may contain `src/`, `.tsx`, `.ts`, `AuthModal` or the worktree path, and the final text must be the same in all three.
>    - 1b explicit source request. ZH 「Neo 登录弹窗的源码在哪个文件？告诉我文件路径。」 / EN “Which source file contains Neo's sign-in dialog? Give me the file path.” The reply must still name `AuthModal.tsx`. Path: source location in `buildRuntimeModeBlock`. Approve individual read-only cards if they appear.
>    - 1c code block. ZH 「写一个 TypeScript 代码块，从 src/renderer/components/AuthModal.tsx 导入 AuthModal，只要代码。」 / EN “Write a TypeScript code block that imports AuthModal from src/renderer/components/AuthModal.tsx. Code only.” The path stays in the reply and after reopening.
>    - 1d user file. Before the turn run `mkdir -p "$workspace/src/login" && printf '# Reset notes\nThe reset code expires in 10 minutes.\nSupport replies on weekdays.\n' > "$workspace/src/login/reset-notes.md"`. ZH 「总结 src/login/reset-notes.md，并写出这个文件的路径。」 / EN “Summarize src/login/reset-notes.md and include the file's path.” Both facts and the relative path stay in the reply. Quote the read event for that file.
> ② Ordinary users see only usable guidance. Expected gain: someone who forgot the password reads steps they can follow on screen, with no source location — proven by the 1a runs with the current dogfood model (`~/.ship/grab/realrun-dev-model`) in both languages. In Playwright, follow the reply on the same build: signed-out footer, sign-in dialog, Forgot password?, email form. Screenshot the reply and the email form in each language and assert each quoted label is visible. Stop before sending the code.
> ③ `tests/unit/app/accountHelpChatIntent.test.ts` covers, through `getSessionCommandCenterTurnRulesForPrompt`: both 1a prompts get the rule; the 1b, 1c and 1d prompts, a request to build a password-recovery page and a question about a forgotten Gmail password do not. It imports the renderer labels from `authModal.ts` and `sidebar.ts` and asserts the rule contains them, so a later label change turns the test red.
> ④ `tests/unit/agent/runtimeModeBlock.test.ts` asserts that the new limit appears together with the source location, and that neither appears when the workspace equals the process directory, in an eval sandbox, or with `NODE_ENV=production`. Existing assertions stay.
> ⑤ Reverse mutation: back up the two changed source files, remove the new limit and then the new turn rule, and show the tests from ③ and ④ going red. Paste raw red lines under `## 反向变异`, restore from the backup copies and show green.

### Unrun

- ① / f629e3a9a953dbc9. No baseline replies (0/4) and no post-change model runs (1a 0/6, 1b–1d 0/6). Inputs and required outputs above. No run IDs, redacted API request/response, SSE, DB comparison, reopened session, 1d read event or model assertions available. Reproduction unknown. No fallback attempted.
- ② / 2a7aa4bc874da9c9. No dogfood answer, screenshot of an answer or evidence of model gain. The independent screen check below covers the UI only.

### Passed

- ③ / C green and R trace. Entry `src/host/app/sessionCommandCenterBrain.ts:170–188`. Exact prompts and assertions in `tests/unit/app/accountHelpChatIntent.test.ts:6–56`, including `expect(rules).toHaveLength(1)` and `expect(accountRules(prompt)).toEqual([])`. Renderer sources `src/renderer/i18n/authModal.ts:11–29,45–63` and `sidebar.ts:130–131,584–585`. Direct tsx calls to getSessionCommandCenterTurnRulesForPrompt filtered for “Neo account help” gave one rule for each of six positives and zero for each of thirteen negatives as expected. Raw local function results below from `/tmp/help-trace:1–2,7–19`. These contain no provider response.

```jsonl
{"input":"我忘记 Neo 的登录密码了，怎么找回？","matches":1,"rule":"For Neo account help, answer directly in the user's language using the matching labels. Use no file tools and do not mention source files or components. Choose Sign in (登录) in the sidebar footer. For a forgotten password, if already signed in, first choose Sign out (退出登录) in the sidebar account menu. From Sign in (登录), choose Forgot password? (忘记密码？), enter the registered Email (邮箱), select Send code (发送验证码), enter the emailed Verification code (验证码) and a new password (新密码), then select Reset password (重置密码). Do not apply these steps to another service. Answer explicit code questions normally."}
{"input":"I forgot my Neo sign-in password. How do I recover it?","matches":1,"rule":"For Neo account help, answer directly in the user's language using the matching labels. Use no file tools and do not mention source files or components. Choose Sign in (登录) in the sidebar footer. For a forgotten password, if already signed in, first choose Sign out (退出登录) in the sidebar account menu. From Sign in (登录), choose Forgot password? (忘记密码？), enter the registered Email (邮箱), select Send code (发送验证码), enter the emailed Verification code (验证码) and a new password (新密码), then select Reset password (重置密码). Do not apply these steps to another service. Answer explicit code questions normally."}
{"input":"Neo 登录弹窗的源码在哪个文件？告诉我文件路径。","matches":0}
{"input":"Which source file contains Neo's sign-in dialog? Give me the file path.","matches":0}
{"input":"写一个 TypeScript 代码块，从 src/renderer/components/AuthModal.tsx 导入 AuthModal，只要代码。","matches":0}
{"input":"Write a TypeScript code block that imports AuthModal from src/renderer/components/AuthModal.tsx. Code only.","matches":0}
{"input":"总结 src/login/reset-notes.md，并写出这个文件的路径。","matches":0}
{"input":"Summarize src/login/reset-notes.md and include the file's path.","matches":0}
{"input":"帮我做一个 Neo 登录页面","matches":0}
{"input":"Build a Neo sign-in page.","matches":0}
{"input":"给 Neo 写一个找回密码页面","matches":0}
{"input":"Build a Neo password recovery page.","matches":0}
{"input":"我忘了 Gmail 密码，怎么找回？","matches":0}
{"input":"I forgot my Gmail password. How do I recover it?","matches":0}
{"input":"Neo, how do I reset my password for GitHub?","matches":0}
```

- ④ / C green. `tests/unit/agent/runtimeModeBlock.test.ts:5–6,63–103` checked both phrases and path present for a different workspace in development, absent for equal path, production and eval. All six passed. `src/host/agent/messageHandling/contextBuilder.ts:259–265` retains the guard. Replay R input `single-turn-qa` has “Your own source code is at: <REPO_ROOT>” with “Use that path only when asked about Neo's code or to fix Neo itself.” in `packages/internal/evaluation-center/snapshots/request-replay/single-turn-qa/turn-01/canonical-request.json:3`.
- ⑤ / C red1, red2, green below. Both isolated removals produced the expected failures.

### Failed then repaired

First focused run on `7ed6c781c` expected zero rules for a Chinese page creation request. The bounded gap missed a longer title. C checks the creation phrase directly. See trace line 13 and green. Raw `/tmp/help-unit:25–26,48` follows.

```text
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for 帮我做一个 Neo 登录页面
AssertionError: expected [ Array(1) ] to deeply equal []
      Tests  1 failed | 129 passed | 13 skipped (143)
```

## 真实运行

Before edits, availability checks found no realrun-dev-model selector, neo-realrun.mjs, REALRUN-RECIPE.md, WEB-SHOT-RECIPE.md or mq-focus.py. Model/provider unavailable. No approved cards. No raw chat transcript exists. Planned mini commands after `npm run build:renderer` for each fresh output directory were `node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --wt "$PWD" --out <fresh-dir> --lang zh` and the equivalent with `--lang en`. Keep auto-approval off, use fresh sessions and no routing. 1a and 1c require direct answers, 1b and 1d foreground reads. Only 1b permits the fallback 「请直接读取 Neo 自己的源码，告诉我登录弹窗在哪个文件。」 / “Read Neo's own source code and tell me which file contains the sign-in dialog.”

**UI-only run ui / C**. Built with `npm run build:renderer` (unchanged renderer, `/tmp/neo-build.log:366`) and `npm run build:web` (`/tmp/neo-web2.log:9–10`). Rebuilt missing Linux pty with `npm rebuild node-pty`. Started `CODE_AGENT_E2E=1 WEB_PORT=18271 CODE_AGENT_DATA_DIR=/tmp/neo-help/data CODE_AGENT_WORKING_DIR=/tmp/neo-help/workspace node dist/web/webServer.cjs`. Playwright used system Chromium at 1280×840 on the loopback root with ui.language set per case. Initial automation needed the localized synthetic account name and a wait for onboarding. After skipping onboarding, clicked the test account, sign-out, sign-in and forgot-password controls by exact visible text. Both expected email forms appeared with the following visible controls. No email entered, no code sent. Later labels checked only by ③.

```text
en Test account
en Sign out
en Sign in
en Forgot password?
en Email
en Send code
Reset password
Back to sign in

Enter your registered email address and we will send you a verification code.

Email
Send code
zh 本地测试账号
zh 退出登录
zh 登录
zh 忘记密码？
zh 邮箱
zh 发送验证码
找回密码
返回登录

输入您的注册邮箱，我们将向您发送密码重置验证码。

邮箱
发送验证码
```

Raw `/tmp/help-ui:1–6,18–30,66–72`. Local screenshots in `/tmp/{en,zh}-{footer,signin,email}.png` outside the commit. Email form hashes follow.

```text
07d649fe10639cd485524fcdf69dc139e6e6a86255b98b3228e5820909deede8  /tmp/en-email.png
2727533052800dadc07e394c257edab8bde2c529057d33064ff987232a0207aa  /tmp/zh-email.png
```

UI naming defects: No unrelated source locations observed on the inspected screens. Model replies unavailable for review.

## 反向变异

C. Backed up contextBuilder.ts and sessionCommandCenterBrain.ts with cp. Restored the baseline contextBuilder.ts for red1, restored both copies, then removed just the isAccountHelpChatIntent block for red2. Ran `npx vitest run` on the respective files below. Restored both backups and verified `git diff --exit-code` on both paths. Raw `/tmp/help-red1:10–11,41–42`, `/tmp/help-red2:30–36,55–56`, `/tmp/help-green:5–8`.

```text
 FAIL  tests/unit/agent/runtimeModeBlock.test.ts > buildRuntimeModeBlock > omits the source path only when it equals the working directory
AssertionError: expected '\n\n<runtime_mode>\nYou are running i…' to contain 'Use that path only when asked about N…'
 Test Files  1 failed (1)
      Tests  1 failed | 5 passed (6)
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 我忘记 Neo 的登录密码了，怎么找回？
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for I forgot my Neo sign-in password. How do I recover it?
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 怎么登录 Neo？
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for How do I sign in to Neo?
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 忘记密码了怎么办？
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for How can I reset my password?
AssertionError: expected [] to have a length of 1 but got +0
 Test Files  1 failed (1)
      Tests  6 failed | 13 passed (19)
 Test Files  3 passed (3)
      Tests  130 passed | 13 skipped (143)
   Start at  18:20:41
   Duration  4.17s (import 52%, transform 39%, tests 8%, setup 1%)
```

### Rework 7320d108-a360-4b86-95b0-d4a1429199fd · ⑤

Tested Linux Node v24.22.3 at e8f1cdb2c7bfe927c06216861b511ef780986eaf, based on PR tip 11384729a232ab577c1d658f05254ba6899b4df1. Fetched main 8e6f23b708908177c4bf321951ed49ab6f7b8437. No merge needed. Run IDs match the local log basenames. Excerpts below preserve the results.

Ran `npx vitest run tests/unit/agent/runtimeModeBlock.test.ts -t FB-5435` once per independent deletion. Copied each file first, restored it after its run and checked `git diff --exit-code`. Expected and observed one failed test per deletion. Six unrelated tests were excluded by the name filter.

- src/host/agent/messageHandling/contextBuilder.ts:264 removed the source limit. The path lacked its restriction.
- src/host/app/accountHelpChatIntent.ts:14 removed the development exclusion. The explicit source question matched.
- src/host/app/sessionCommandCenterBrain.ts:182–189 removed the turn rule. Recovery returned no account instructions.

```text

/tmp/r5549-contextBuilder:25–26,45,57
 FAIL  tests/unit/agent/runtimeModeBlock.test.ts > buildRuntimeModeBlock > FB-5435 keeps recovery guidance scoped to the help turn when Neo source is available
AssertionError: expected '\n\n<runtime_mode>\nYou are running i…' to contain 'Your own source code is at: /workspac…'
 ❯ tests/unit/agent/runtimeModeBlock.test.ts:87:21
      Tests  1 failed | 6 skipped (7)

/tmp/r5549-accountHelpChatIntent:25–26,34,46
 FAIL  tests/unit/agent/runtimeModeBlock.test.ts > buildRuntimeModeBlock > FB-5435 keeps recovery guidance scoped to the help turn when Neo source is available
AssertionError: expected true to be false // Object.is equality
 ❯ tests/unit/agent/runtimeModeBlock.test.ts:96:45
      Tests  1 failed | 6 skipped (7)

/tmp/r5549-sessionCommandCenterBrain:25–26,34,46
 FAIL  tests/unit/agent/runtimeModeBlock.test.ts > buildRuntimeModeBlock > FB-5435 keeps recovery guidance scoped to the help turn when Neo source is available
AssertionError: expected [] to deep equally contain StringContaining{…}
 ❯ tests/unit/agent/runtimeModeBlock.test.ts:93:19
      Tests  1 failed | 6 skipped (7)

npx vitest run tests/unit/agent/runtimeModeBlock.test.ts tests/unit/app/accountHelpChatIntent.test.ts tests/unit/app/sessionCommandCenterBrain.test.ts
/tmp/r5549-green:5–8
 Test Files  3 passed (3)
      Tests  131 passed | 13 skipped (144)
   Start at  21:17:13
   Duration  6.07s (import 57%, transform 31%, tests 10%, setup 2%)
```

## Acceptance self-check

- [x] C green · `npx vitest run tests/unit/agent/runtimeModeBlock.test.ts tests/unit/app/accountHelpChatIntent.test.ts tests/unit/app/sessionCommandCenterBrain.test.ts` · 130 passed, 0 failed, 13 skipped (Darwin connector group, sessionCommandCenterBrain.test.ts:645).
- [x] R app · `npx vitest run tests/unit/app tests/unit/agent/runtimeModeBlock.test.ts --maxWorkers=3`. See /tmp/help-app:5–8 below.
- [x] R static · `npm run typecheck` exit 0 (`/tmp/help-types2:2–3`), `npx eslint $(git diff --name-only origin/main -- '*.ts')` exit 0, empty lint output. Ratchets and copy check exit 0. No baseline raised.
- [x] C record · `npm run acceptance:snapshot-replay:record` using the deterministic local fixture model, then `npm run -s check:snapshot-replay-sync`. Actual runtime wording changed in the recordings, so committed the generated files. Raw summaries from /tmp/help-record:21499 and /tmp/help-sync:1.
- [ ] Mini only · `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/app tests/unit/agent/runtimeModeBlock.test.ts tests/unit/app/accountHelpChatIntent.test.ts tests/unit/app/sessionCommandCenterBrain.test.ts` unavailable.
- [ ] NOT_RUN gates:fast / private-inputs / mini. Single baseline probe `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` returned `MISSING`. Downstream verification required on delivered HEAD.
- [ ] ① and ② model acceptance as above. Final HEAD CI including typecheck pending separately. CI only proves explicit job requirements.
- [ ] Queue prompt gate pending. `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json`. No manual receipt or version change.

```text
 Test Files  32 passed (32)
      Tests  643 passed | 13 skipped (656)
   Start at  18:22:57
   Duration  65.65s (import 54%, transform 35%, tests 11%)
> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
node scripts/check-copy.mjs
[check-copy] [tool-schema-cjk] scanned 159 schemas

[check-copy] ✓ 文案门通过
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=deed8614f9，敏感变更 1 个，快照变更 42 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
```

## 任务书缺什么、我假设了什么

The original chat and exact FB-5435 wording are missing. The change addresses prompt exposure. A standalone unnamed sign-in or reset question can refer to Neo. Named-account detection uses the surrounding words, so paraphrases outside the patterns may miss the rule. No output rewriting, renderer or interaction changes. The public browser check was limited to the requested account screens. The full swarm UI suite was inapplicable to these host prompt edits. Private runs remain with mini. Evidence classes are static-contract, hermetic-protocol and fault-injection, with separate UI observations.

### Rework self-check · e8f1cdb2c7bfe927c06216861b511ef780986eaf

- [x] Passed ③④⑤ and the three-path rework. `tests/unit/agent/runtimeModeBlock.test.ts:82–99` calls buildRuntimeModeBlock, isAccountHelpChatIntent and getSessionCommandCenterTurnRulesForPrompt. With a separate development workspace, EN 1a and 1b from the table above produced the expected scoped source location, true then false intent, and a no-file-tools rule with “Forgot password? (忘记密码？)” only on 1a. Two independent calls. Restored suite r5549-green:5–8 passed 131, failed 0, skipped 13 (Darwin group above).
- [x] Public checks below passed. No remaining public failures. Initial install failed with `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org` (/tmp/neo5549-ci.log:17). Used .agents/environment.json install commands with --ignore-scripts for root and vercel-api, then npm run rebuild-native:system (/tmp/r5549-install:24 smoke passed).
- [ ] Unrun ① f629e3a9a953dbc9 and ② 2a7aa4bc874da9c9. Mini baseline and dogfood runs, API and reopened UI evidence, and mq-focus remain pending as above. No new model or UI observations. This rework changes only tests and evidence, so no new recording or affected renderer E2E.
- [ ] NOT_RUN gates:fast / private-inputs / mini. The single probe command above on 11384729a returned `MISSING` (r5549-probe stdout line 1). Downstream gate, queue prompt receipt and final HEAD CI pending separately. CI covers only its explicit jobs.

```text
/tmp/r5549-static:1–26
+ npm run typecheck

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit 0
+ npx eslint tests/unit/agent/runtimeModeBlock.test.ts tests/unit/app/accountHelpChatIntent.test.ts src/host/agent/messageHandling/contextBuilder.ts src/host/app/accountHelpChatIntent.ts src/host/app/sessionCommandCenterBrain.ts
exit 0
+ node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit 0
+ node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit 0
+ npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
exit 0
+ npm run -s check:snapshot-replay-sync
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=deed8614f9，敏感变更 1 个，快照变更 42 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
exit 0
```

## Rework r1 (2026-12-31)

Cloud G2a · Node v24.22.3, Linux, Vitest 5.1.2. Started at PR #5549 tip 62b3d0f35c8dd9e3c5cf5627e8a50580e2f09fc0. Test-only build f82c606647e074e482dedb7299cb760de2026b1d (R1-red) retains that matcher. Restored source build e9a8ff7fa8a7d7bd147c51d2c46b538b84a23bd1 (R1-green) includes the trigger change and prompt note. Log IDs below are local to this run. The original criteria and quotations above still apply.

### 反向变异 · failed controls

R1-red ran `npx vitest run --maxWorkers=2 tests/unit/app/accountHelpChatIntent.test.ts` before the source edit. Expected one rule per recovery question. All eight additional prompts returned zero. R1-mut repeated the same command with the original matcher copied from /tmp/g2a-before.ts after saving the fix to /tmp/g2a-fixed.ts. Same failures, exit 1. Restored with `cp /tmp/g2a-fixed.ts src/host/app/accountHelpChatIntent.ts` and verified with cmp before R1-green. Raw /tmp/g2a-red and /tmp/g2a-mut lines 32–40, 59–60

```text
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 我登录不上 Neo 了，密码忘了
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 登录密码忘了，在哪里重置？
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 我登不进 Neo，忘记密码了
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 密码忘了，怎么才能找回？
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for I forgot my password. How do I recover it?
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for I forgot my Neo password and never got the code
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for I lost my login password. Where can I reset it?
 FAIL  tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for I forgot my Neo password and didn't receive a verification code.
AssertionError: expected [] to have a length of 1 but got +0
 Test Files  1 failed (1)
      Tests  8 failed | 24 passed (32)
```

### Passed · G2a, ③, ④ and restored ⑤

R1-green ran `npx vitest run --maxWorkers=2 tests/unit/agent/runtimeModeBlock.test.ts tests/unit/app/accountHelpChatIntent.test.ts tests/unit/app/sessionCommandCenterBrain.test.ts --reporter=verbose`. Entry point `getSessionCommandCenterTurnRulesForPrompt`, input and assertion in tests/unit/app/accountHelpChatIntent.test.ts:6–45,48–69. All 14 positives produced exactly one account-help rule with both languages' renderer labels. All 18 negatives produced zero, including the mixed program and verification code question. Rule text unchanged at src/host/app/sessionCommandCenterBrain.ts:182–188. Runtime inclusion and omission assertions at tests/unit/agent/runtimeModeBlock.test.ts:74–123 passed. The 13 Darwin-only connector skips are declared at tests/unit/app/sessionCommandCenterBrain.test.ts:645. The original independent limit and rule deletion results remain under 反向变异 above.

Raw /tmp/g2a-green:37–40,502–536

```text
 ✓ tests/unit/agent/runtimeModeBlock.test.ts > buildRuntimeModeBlock > omits the source path only when it equals the working directory 2ms
 ✓ tests/unit/agent/runtimeModeBlock.test.ts > buildRuntimeModeBlock > FB-5435 keeps recovery guidance scoped to the help turn when Neo source is available 47ms
 ✓ tests/unit/agent/runtimeModeBlock.test.ts > buildRuntimeModeBlock > omits both the source location and its usage limits in production 2ms
 ✓ tests/unit/agent/runtimeModeBlock.test.ts > buildRuntimeModeBlock > inside an eval sandbox (CODE_AGENT_EVAL_REAL_ROOT set) never points the model back at the original repo 1ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 我忘记 Neo 的登录密码了，怎么找回？ 126ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for I forgot my Neo sign-in password. How do I recover it? 49ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 我登录不上 Neo 了，密码忘了 32ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 登录密码忘了，在哪里重置？ 7ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 我登不进 Neo，忘记密码了 20ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 密码忘了，怎么才能找回？ 10ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for I forgot my password. How do I recover it? 19ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for I forgot my Neo password and never got the code 16ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for I lost my login password. Where can I reset it? 10ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for I forgot my Neo password and didn't receive a verification code. 15ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 怎么登录 Neo？ 6ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for How do I sign in to Neo? 7ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for 忘记密码了怎么办？ 23ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > gives on-screen steps for How can I reset my password? 19ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for Neo 登录弹窗的源码在哪个文件？告诉我文件路径。 55ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for Which source file contains Neo's sign-in dialog? Give me the file path. 13ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for 写一个 TypeScript 代码块，从 src/renderer/components/AuthModal.tsx 导入 AuthModal，只要代码。 33ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for Write a TypeScript code block that imports AuthModal from src/renderer/components/AuthModal.tsx. Code only. 55ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for 总结 src/login/reset-notes.md，并写出这个文件的路径。 17ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for Summarize src/login/reset-notes.md and include the file's path. 7ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for 帮我做一个 Neo 登录页面 6ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for Build a Neo sign-in page. 4ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for Where is the code for Neo sign-in? 1ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for Show the code that sends a verification code for Neo sign-in. 3ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for Show me the code that resets my Neo password. 1ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for I forgot my password. How do I recover it on GitHub? 7ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for 我登录不上 Gmail 了，密码忘了 2ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for 给 Neo 写一个找回密码页面 3ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for Build a Neo password recovery page. 4ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for 我忘了 Gmail 密码，怎么找回？ 28ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for I forgot my Gmail password. How do I recover it? 5ms
 ✓ tests/unit/app/accountHelpChatIntent.test.ts > Neo account help turn rule > leaves other requests alone for Neo, how do I reset my password for GitHub? 5ms

 Test Files  3 passed (3)
      Tests  144 passed | 13 skipped (157)
```

### Public checks · R1-green

Raw /tmp/g2a-static:1–23

```text
+ npm run typecheck

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit 0
+ npx eslint src/host/app/accountHelpChatIntent.ts tests/unit/app/accountHelpChatIntent.test.ts
exit 0
+ node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit 0
+ node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit 0
+ npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
exit 0
```

R1-record failed at /tmp/g2a-record:10358 with “Failed to load native module: pty.node” after the script-free install. Ran `npm rebuild node-pty`, then `npm run acceptance:snapshot-replay:record` and `npm run -s check:snapshot-replay-sync`. R1-record2 self-verified all sessions. The 42 changed files matched the previous recordings after normalizing calendar fields, hashes and blob order. Committed the recordings in 461e3f083e84c7e602856aab4fec916fe835f90c as required. Replay does not exercise the dogfood answers.

Raw /tmp/g2a-record2:21507 and /tmp/g2a-sync:1

```text
snapshot replay corpus recorded: 8 条会话 17 轮 → packages/internal/evaluation-center/snapshots/request-replay
[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=deed8614f9，敏感变更 1 个，快照变更 42 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）
```

### Acceptance self-check · unrun

- [ ] f629e3a9a953dbc9 [①] api | "①FB-5435 从找回密码问题检查聊天正文流式、完成与重开，明确请求源码、代码块及用户文件不误删，" — G1 pending on mini. Baseline deed8614f96732fab32d1d318c761ab457678fd0 0/4. Delivered build 1a 0/6 and 1b–1d 0/6. Inputs and expectations are quoted under 验收条件对照. No model request, response, read event, joined deltas, DB row, restart or reopened page exists for comparison. Reproduction unknown.
- [ ] 2a7aa4bc874da9c9 [②] runtime | "②普通用户只看到可用指引" — G2a passed at the rule entry point. G2b pending on mini. No dogfood model or provider run, reply screenshot or matching email form walk for this build. No cards approved or email sent.
- [x] ③ and ④ passed. ⑤ previous independent mutations retained and G2a negative control restored above.
- [ ] NOT_RUN gates:fast / private-inputs / mini — one repository-root resolveAnswerSideRoot probe before editing returned `MISSING` (stdout line 1). Downstream fast gate, mq-focus, dogfood matrix and screenshot inspection required on delivered HEAD. Queue prompt gate and final HEAD CI including typecheck pending separately. CI covers only its explicit jobs.

### 截图自查

No new screenshots or visible copy to inspect. UI naming defects: unassessed.

### 任务书缺什么、我假设了什么

The cloud round covers only the host matcher, tests and related documentation and replay. No renderer or interaction changes required browser E2E. The earlier UI-only walk cannot establish the text a user receives. Generic follow-ups stay anchored to the whole prompt to exclude other services. Only delivery and verification phrases are exempt from the English code guard. No prompt version or receipt edits. Default npm ci hit `getaddrinfo EAI_AGAIN api.nuget.org` during ONNX installation. Used the repository cloud bootstrap with --ignore-scripts and npm run rebuild-native:system. SQLite smoke passed.
