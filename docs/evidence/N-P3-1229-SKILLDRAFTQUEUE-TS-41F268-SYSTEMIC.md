# N-P3-1229-SKILLDRAFTQUEUE-TS-41F268-SYSTEMIC

**Draft.** 两项在起始 main 均可复现。主机层修复通过，中英文界面和模型验收待 mini。证据档位为 static-contract、hermetic-protocol、fault-injection。

- B 为起始 origin/main `8e6f23b708908177c4bf321951ed49ab6f7b8437`。B-test 仅加入测试（8ffe6f9a8），产品代码未改。F 为 `08abe0a0f84e509d0ae5297d7db4127737151d5f`，后续只提交本文件。Linux、Node v24.22.3。各运行 ID 对应下文原始文件名和行号，摘录保存在本文。
- B-test 和 F-full 使用 Vitest。测试在临时目录调用 confirmSkillDraft、listSkillDrafts 和 SkillDiscoveryService.initialize，模拟证据存储、日志及外围服务。H 为独立进程实测，使用真实 SQLite。M1–M3 各只修改 F 一处。
- 跨线原因是草稿转正与下次启动分属队列和发现服务，单修转正无法在首次扫描之前恢复。回归覆盖用户技能、草稿、IPC、桌面回放、演示试用和卡片。没有修改工作流、示范录制函数、渲染器或 UI 协议。

## 验收条件对照

**68925058adad5907 [①] runtime** | "合并的反馈：FB-5279, FB-6390；逐条对照现状，已不复现的写明，仍在的在共用处一次修掉"

**5fd17cea439e4dbd [②] measure** | "Expected gain: 同一屏幕/工具/代码路径的 P2/P3 体验 一次修完，不再逐条立单"

|反馈及输入|B 失败|F 期望与实测一致|
|---|---|---|
|FB-5279，审核与遥测旧稿，首行为 slug|预览为描述，安装仍为 slug，空描述也未删除。red:14–18，main-{zh,en}-W1:1,17|confirm 使用预览规则，只替换正文。full:30–34，zh/en:1–22|
|FB-6390，同名更新在 link 或 rm 停止|W1 文件丢失，W2 残卡且重试冲突。red:53–65，main-{zh,en}-W1:38 和 W2:39–40|首次读取恢复旧文件，已发布时用标记补账并移除卡。full:1366–1379，zh/en:38,58|

> 1. Compare each merged feedback item (FB-5279, FB-6390) with the current state, state which no longer reproduce, and fix those that remain once in the shared place. Evidence: a two-row table with before and after, including red output from the new tests against unmodified main for the legacy title, W1 and W2.

PASS 见上表和 B-test 原始失败。共用处为 skillDraftQueue.ts:313,340–355,395,654–657,731,762–781，skillDiscoveryService.ts:244，installedSkillUpdate.ts:20–97。

> 2. Expected gain: P2/P3 experience issues on the same screen, tool or code path are fixed in one go without separate tickets. The user observes that a skill survives an app crash during an update, an update they accepted is not reported as a name conflict, and an accepted legacy draft has a readable title. Proven by real runs R1 to R3 below, raw output and screenshots pasted, in Chinese and English instances.

PARTIAL H 以首次确认后和每次 SIGKILL 后首次新进程 list 为观察窗口。每个版本每项固定中文和英文输入各 1 次。可读 H1 从 0/2 到 2/2，W1 旧摘要一致且卡无冲突从 0/2 到 2/2，W2 无卡且账本匹配从 0/2 到 2/2。合计两处中断恢复从 0/4 到 4/4。原始行见上表和真实运行。UI、模型调用与截图未运行。

> 3. W1 test through `confirmSkillDraft`: make `fs.link` to `SKILL.md` never settle, then `vi.resetModules()` and re-import to stand for a new process. `SkillDiscoveryService.initialize` finds the skill, `SKILL.md` equals the original bytes, no `replacement.tmp` remains, `listSkillDrafts` shows the draft without `nameConflict`, and accepting it succeeds. Repeat with list called before discovery, and with an unlisted user edit in the original (restored byte for byte).

PASS F-full:1366,1368–1369。skillDraftInterruptedUpdate.test.ts:65–127。两种读取顺序均可再采纳，另在停住后给原件追加未入账的 CRLF 编辑，逐字节恢复并保留应有的编辑冲突。

> 4. W2 test, one case per variant: stopped after publish, after the ledger write, and for a first-time install. After re-import the draft is gone from `listSkillDrafts`, the ledger holds one entry with the installed digest, and a later same-origin draft updates without a conflict. For the "Back up and update" path the original stays in `backup-*/original.md`.

PASS F-full:1370–1373。skillDraftInterruptedUpdate.test.ts:129–143，四种中断均重读后移除目录，新 key 恰一条且摘要正确，后续更新成功，明确要求备份的原件保留。

> 5. Negative cases: a `SKILL.md` saved after the crash is never overwritten and the original is kept; a folder with a finished backup (no `replacement.tmp`) whose `SKILL.md` the user deleted is not restored; a marker whose digest differs from the installed file still gives a conflict; discovery running during a live update in the same process does not disturb it.

PASS F-full:1375–1379,49,54–55。skillDraftInterruptedUpdate.test.ts:145–193。新保存和原件都保留，摘要不同继续提示冲突。完成的备份、活动更新和符号链接跳过，注入 EACCES 后保留两文件，下次读取成功。无标记时即使内容相同也不能补账。

> 6. Legacy title tests: review draft and telemetry draft install with the same H1 the preview shows; an empty description drops the slug H1; a user-described draft and a draft with a custom H1 install byte for byte; the ledger digest equals the installed file.

PASS F-full:30–34。skillDraftQueue.test.ts:352–372，五种输入均比对预览、头部和实际落盘摘要，后两种还比对完整内容。

> 7. All existing cases in `skillDraftQueue.test.ts`, `skillSediment.e2e.test.ts`, `desktopReplay.test.ts` and `demoTrial.test.ts` pass with no assertion removed or loosened.

PASS F-full，见下方分文件计数与首末行。原测试文件只新增断言及用例，其余三个文件未改。

> 8. Reverse mutation, one at a time: disable the recovery call, disable the marker check, install the untransformed content. The named tests in items 3, 4 and 6 go red. Paste the raw red lines under `## 反向变异`, restore from a backup copy, not `git checkout -- <file>`, and show green.

PASS M1–M3 和 F-full，见下文。

## 失败用例（B-test，预期红）

`npx vitest run tests/unit/services/skills/{skillDraftQueue,skillDraftInterruptedUpdate}.test.ts -t 'legacy title|W1|W2' --reporter=verbose`。仅运行匹配项。B 的首次安装在写账前已删草稿，故该用例直接读账失败。

```text
red:14  × tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: review 65ms
red:16  × tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: telemetry 26ms
red:18  × tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: empty 14ms
red:53  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W1 restores original via discovery 2998ms
red:55  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W1 restores original via list 189ms
red:57  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W1 restores original via edited 320ms
red:59  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles published 181ms
red:61  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles ledger 187ms
red:63  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles first 163ms
red:65  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles backup 149ms
red:75 AssertionError: expected undefined to be defined
red:87 Error: ENOENT: no such file or directory, open '/tmp/code-agent-vitest-run-sLeGdQ/draft-update-75mZku/skills/weekly-brief-steps/SKILL.md'
red:101 AssertionError: expected [ { …(12) } ] to deeply equal []
red:114 +     "nameConflict": true,
red:135 AssertionError: expected [ { …(12) } ] to deeply equal []
red:148 +     "nameConflict": true,
red:169 Error: ENOENT: no such file or directory, open '/tmp/code-agent-vitest-run-sLeGdQ/draft-update-ii1JJd/skill-drafts/accepted.json'
red:183 AssertionError: expected [ { …(13) } ] to deeply equal []
red:197 +     "nameConflict": true,
red:218 AssertionError: expected '# summarizing-weekly-competitor-brief…' to be '# 整理每周竞品动态速报\n\n> 整理每周竞品动态速报，固定按三步：挑出…' // Object.is equality
red:243 AssertionError: expected '# source-change-workflow\n\n> 自动蒸馏的源码…' to be '# 自动蒸馏的源码变更工作流\n\n> 自动蒸馏的源码变更工作流：定位 →…' // Object.is equality
red:268 AssertionError: expected '# summarizing-weekly-competitor-brief…' to be '> 整理每周竞品动态速报，固定按三步：挑出本周新上线动作、对比我方差异、给…' // Object.is equality
red:294       Tests  10 failed | 2 passed | 44 skipped (56)
```

## 反向变异

从 F 复制 skillDraftQueue.ts 和 skillDiscoveryService.ts 到 /tmp/queue.bak 和 /tmp/discovery.bak。每次用 cp 还原再改下一处，最后 git diff --exit-code 返回 0。各运行使用 npx vitest run 和 --reporter=verbose。

- M1 删除 skillDiscoveryService.ts:244 的 recoverUserSkills，skillDraftInterruptedUpdate.test.ts -t 'W1 restores original via discovery'。预期找不到技能，实测失败 1。
- M2 删除 skillDraftQueue.ts:395 的 finishMarkedInstall 分支，同文件 -t W2。预期残卡，实测失败 4。
- M3 在 skillDraftQueue.ts:654 强制取 rawContent，skillDraftQueue.test.ts -t 'installs legacy title'。预期 3 个需转换的标题失败，两个原样控件通过，实测一致。

```text
m1:4  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W1 restores original via discovery 1917ms
m1:21 AssertionError: expected undefined to be defined
m1:34       Tests  1 failed | 11 skipped (12)
m2:7  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles published 1269ms
m2:9  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles ledger 248ms
m2:11  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles first 436ms
m2:13  × tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles backup 174ms
m2:24 AssertionError: expected [ { …(12) } ] to deeply equal []
m2:58 AssertionError: expected [ { …(11) } ] to deeply equal []
m2:91 AssertionError: expected [ { …(12) } ] to deeply equal []
m2:125 AssertionError: expected [ { …(13) } ] to deeply equal []
m2:161       Tests  4 failed | 8 skipped (12)
m3:14  × tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: review 58ms
m3:16  × tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: telemetry 16ms
m3:18  × tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: empty 12ms
m3:57 AssertionError: expected '# summarizing-weekly-competitor-brief…' to be '# 整理每周竞品动态速报\n\n> 整理每周竞品动态速报，固定按三步：挑出…' // Object.is equality
m3:82 AssertionError: expected '# source-change-workflow\n\n> 自动蒸馏的源码…' to be '# 自动蒸馏的源码变更工作流\n\n> 自动蒸馏的源码变更工作流：定位 →…' // Object.is equality
m3:107 AssertionError: expected '# summarizing-weekly-competitor-brief…' to be '> 整理每周竞品动态速报，固定按三步：挑出本周新上线动作、对比我方差异、给…' // Object.is equality
m3:133       Tests  3 failed | 2 passed | 41 skipped (46)
```

恢复后 F-full 原始绿行

```text
full:30  ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: review 13ms
full:31  ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: telemetry 11ms
full:32  ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: empty 16ms
full:33  ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: user-described 11ms
full:34  ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: custom 8ms
full:49  ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > confirmSkillDraft > keeps a marked install when its acceptance record cannot prove the installed bytes 12ms
full:54  ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > confirmSkillDraft > preserves a second save at the claimed path (hard links unavailable: false) 20ms
full:55  ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > confirmSkillDraft > preserves a second save at the claimed path (hard links unavailable: true) 14ms
full:1366  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W1 restores original via discovery 895ms
full:1368  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W1 restores original via list 198ms
full:1369  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W1 restores original via edited 397ms
full:1370  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles published 165ms
full:1371  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles ledger 178ms
full:1372  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles first 212ms
full:1373  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles backup 187ms
full:1375  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > keeps a post-crash save, the original and the mismatched draft 244ms
full:1376  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > discovery and listing leave a live update alone 96ms
full:1377  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > leaves a deleted skill with a finished backup alone 8ms
full:1378  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > retains both files on restore failure and retries on the next read 177ms
full:1379  ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > ignores a symlink posing as an interrupted backup 11ms
```

## 通过用例与本地检查

F-full 运行以下命令。npm ci 首次访问锁文件镜像遇到 403，按仓库环境说明改用 npm ci --ignore-scripts --replace-registry-host=always 和 npm run rebuild-native:system。ESLint 无输出，退出码见 results。

```sh
npm run typecheck
npx eslint src/host/services/skills/{skillDraftQueue,installedSkillUpdate,skillDiscoveryService}.ts tests/unit/services/skills/{skillDraftQueue,skillDraftInterruptedUpdate}.test.ts
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
npx vitest run tests/unit/services/skills tests/unit/ipc/skill.ipc.test.ts tests/unit/ipc/desktopReplay.test.ts tests/unit/services/surfaceExecution/demoTrial.test.ts tests/renderer/components/skillDraftCard.test.tsx --reporter=verbose
```

```text
results:1 chinese=0
results:2 budget=0
results:3 typecheck=0
results:4 lint=0
results:5 vitest=0
type2:2 > code-agent@0.35.0 typecheck
type2:3 > node node_modules/typescript7/bin/tsc --noEmit
chinese:1 [host-chinese-error-ratchet] 扫描 607 个 host 源文件
chinese:2 [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
chinese:3 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
chinese:4 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
budget:1 [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
budget:2 [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
budget:3 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
budget:4 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
```
```text
full:2497  Test Files  53 passed (53)
full:2498       Tests  548 passed | 5 skipped (553)
full:2499    Start at  19:27:28
full:2500    Duration  76.50s (tests 71%, transform 14%, import 13%, environment 2%, setup 1%)
```
- skillDraftQueue 通过 46，full:20–65（并发输出，仅计该文件）。
- skillSediment.e2e 通过 2，full:1591–1592（并发输出，仅计该文件）。
- desktopReplay 通过 55，full:482–1898（并发输出，仅计该文件）。
- demoTrial 通过 13，full:861–1137（并发输出，仅计该文件）。
- skillDiscoveryService 通过 20，full:538–557（并发输出，仅计该文件）。
- skillDraftInterruptedUpdate 通过 12，full:1366–1379（并发输出，仅计该文件）。
- skill.ipc 通过 55，full:483–537（并发输出，仅计该文件）。
- skillDraftCard 通过 20，full:593–623（并发输出，仅计该文件）。

## 真实运行

### H 主机进程实测通过

模型未调用。H 使用两个独立 CODE_AGENT_DATA_DIR，zh/en 表示描述语言。启动 getDatabase().initialize()，对 old 和 new 各插入 3 个不同 session_id 的 distill_signals，保留生产门槛。直接写入无 displayName 的 llm-review 草稿，name 为 weekly-brief-steps，H1 为同一 slug。调用 readSkillDraftBody、confirmSkillDraft，停止点分别是 link 到 SKILL.md 和 rm replacement.tmp。看到 PARKED 后列目录，向该 Node PID 发送 SIGKILL。新进程调用 listSkillDrafts，CHECK 输出卡片、文件 SHA-256 和 accepted.json 最后一条。修订版第三步增加 with owners。

B-H 使用 git show 取起始队列，在原模块路径以 esbuild 转为 CommonJS 运行，依赖与 F 相同。W1、W2 分别从首次安装开始，避免缺文件污染 W2。F-H 以 W1 恢复后仍待采纳的草稿继续 W2。每次均为独立 Node 进程，未 mock 存储。以下为临时运行脚本命令、停点及原始行，脚本留在云端临时输出目录。

```sh
base=/tmp/host-run
git show 8e6f23b70:src/host/services/skills/skillDraftQueue.ts > "$base/main.ts"
for lang in zh en; do for stop in W1 W2; do bash "$base/baseline.sh" "$lang" "$stop"; done; done
bash /tmp/host-run/run.sh zh
bash /tmp/host-run/run.sh en
# run.sh 内
node --require tsx/cjs "$base/host.cjs" old
head -20 "$skill/SKILL.md"
STOP=$stop NODE_OPTIONS="--require $base/park.cjs" node --require tsx/cjs "$base/host.cjs" "$step" >"$out/park-$stop.log" 2>&1 &
pid=$!
# PARKED
ls -laR "$skill"
kill -9 "$pid"
node --require tsx/cjs "$base/host.cjs" "$stop"
```

```text
host-run/park.cjs:1 const fs = require('fs/promises');
host-run/park.cjs:2 const op = process.env.STOP === 'W1' ? 'link' : 'rm';
host-run/park.cjs:3 const original = fs[op];
host-run/park.cjs:4 fs[op] = async (...args) => {
host-run/park.cjs:5   if (op === 'link' ? args[1].endsWith('/SKILL.md') : args[0].endsWith('/replacement.tmp')) {
host-run/park.cjs:6     console.log('PARKED',op);
host-run/park.cjs:7     setInterval(()=>{},10000);
host-run/park.cjs:8     return new Promise(()=>{});
host-run/park.cjs:9   }
host-run/park.cjs:10   return original(...args);
host-run/park.cjs:11 };
```
```text
main-zh-W1:1 PREVIEW # 整理项目周报
main-zh-W1:17 # weekly-brief-steps
main-zh-W1:23 PARKED link
main-zh-W1:37 kill -9 exit=137
main-zh-W1:38 CHECK W1 [{"id":"new","conflict":false}] ENOENT
main-zh-W2:1 PREVIEW # 整理项目周报
main-zh-W2:17 # weekly-brief-steps
main-zh-W2:23 PARKED rm
main-zh-W2:38 kill -9 exit=137
main-zh-W2:39 CHECK W2 cards [{"id":"new","conflict":true}] sha256 ebc0f79f1225793108cf0ad1919fbc5a2f2c5254efc85b49f2aa94caac3f7e61 ledger {"patternKey":"old","skillName":"weekly-brief-steps","acceptedAt":1798745277872,"installedSha256":"f347222f73a3b7f822f5123682f12d3adecb747bf49fa66a20f03332ae4b64cc"}
main-zh-W2:40 RETRY {"success":false,"error":"SKILL_DRAFT_NAME_CONFLICT"}
main-en-W1:1 PREVIEW # Prepare weekly brief
main-en-W1:17 # weekly-brief-steps
main-en-W1:23 PARKED link
main-en-W1:37 kill -9 exit=137
main-en-W1:38 CHECK W1 [{"id":"new","conflict":false}] ENOENT
main-en-W2:1 PREVIEW # Prepare weekly brief
main-en-W2:17 # weekly-brief-steps
main-en-W2:23 PARKED rm
main-en-W2:38 kill -9 exit=137
main-en-W2:39 CHECK W2 cards [{"id":"new","conflict":true}] sha256 e120670c604bc93ce4359b32af17d081e946e3d8891879b557e4cd4f60a1d5a7 ledger {"patternKey":"old","skillName":"weekly-brief-steps","acceptedAt":1798745285507,"installedSha256":"a2dca0768cb39ae127971a960898c5b31eea34f99dd70d4298694720ab573eca"}
main-en-W2:40 RETRY {"success":false,"error":"SKILL_DRAFT_NAME_CONFLICT"}
```
```text
host-run/zh/old.log:25   skillPath: '/tmp/host-run/zh/skills/weekly-brief-steps/SKILL.md'
host-run/zh/old.log:27 CONFIRM {
host-run/zh/old.log:28   success: true,
host-run/zh/old.log:29   skillPath: '/tmp/host-run/zh/skills/weekly-brief-steps/SKILL.md'
host-run/en/old.log:25   skillPath: '/tmp/host-run/en/skills/weekly-brief-steps/SKILL.md'
host-run/en/old.log:27 CONFIRM {
host-run/en/old.log:28   success: true,
host-run/en/old.log:29   skillPath: '/tmp/host-run/en/skills/weekly-brief-steps/SKILL.md'
```
```text
zh:1 PREVIEW # 整理项目周报
zh:3 CHECK old cards [] sha256 46842187c3dc29d2ff30707504e4c5fb8a2137a193779c62f7f4fae762ac4c6f ledger {"patternKey":"old","skillName":"weekly-brief-steps","acceptedAt":1798745241378,"installedSha256":"46842187c3dc29d2ff30707504e4c5fb8a2137a193779c62f7f4fae762ac4c6f"}
zh:4 ---
zh:5 name: weekly-brief-steps
zh:6 description: "整理项目周报"
zh:7 depends: []
zh:8 provides: [skill:weekly-brief-steps]
zh:9 user-invocable: true
zh:10 context: inline
zh:11 metadata:
zh:12   source: llm-review
zh:13   distilled-at: "2026-12-01"
zh:14   session: "weekly-1"
zh:15 ---
zh:17 # 整理项目周报
zh:19 [IF preparing a weekly brief]
zh:20 1. Read the report
zh:21 2. Group progress and risks
zh:22 3. List actions
zh:23 PARKED link
zh:24 /tmp/host-run/zh/skills/weekly-brief-steps:
zh:30 /tmp/host-run/zh/skills/weekly-brief-steps/backup-yhcWGD:
zh:34 -rw------- 1 agent agent  351 Dec 31 19:27 original.md
zh:35 -rw------- 1 agent agent  363 Dec 31 19:27 replacement.tmp
zh:37 kill -9 exit=137
zh:38 CHECK W1 cards [{"id":"new","conflict":false}] sha256 46842187c3dc29d2ff30707504e4c5fb8a2137a193779c62f7f4fae762ac4c6f ledger {"patternKey":"old","skillName":"weekly-brief-steps","acceptedAt":1798745241378,"installedSha256":"46842187c3dc29d2ff30707504e4c5fb8a2137a193779c62f7f4fae762ac4c6f"}
zh:39 1. Read the report
zh:40 2. Group progress and risks
zh:41 3. List actions
zh:42 PARKED rm
zh:43 /tmp/host-run/zh/skills/weekly-brief-steps:
zh:47 -rw------- 2 agent agent  363 Dec 31 19:27 SKILL.md
zh:50 /tmp/host-run/zh/skills/weekly-brief-steps/backup-fqUhha:
zh:54 -rw------- 1 agent agent  351 Dec 31 19:27 original.md
zh:55 -rw------- 2 agent agent  363 Dec 31 19:27 replacement.tmp
zh:57 kill -9 exit=137
zh:58 CHECK W2 cards [] sha256 f34c0a88bbc49b7d96238bb8eed011bca746d412c907beb1889c6b63f63bbc73 ledger {"patternKey":"new","skillName":"weekly-brief-steps","acceptedAt":1798745246086,"installedSha256":"f34c0a88bbc49b7d96238bb8eed011bca746d412c907beb1889c6b63f63bbc73"}
zh:59 1. Read the report
zh:60 2. Group progress and risks
zh:61 3. List actions with owners
en:1 PREVIEW # Prepare weekly brief
en:3 CHECK old cards [] sha256 bc04f886fc35353975c9c698685515df9384863010a230dd57fdc7c78614538b ledger {"patternKey":"old","skillName":"weekly-brief-steps","acceptedAt":1798745248518,"installedSha256":"bc04f886fc35353975c9c698685515df9384863010a230dd57fdc7c78614538b"}
en:4 ---
en:5 name: weekly-brief-steps
en:6 description: "Prepare weekly brief"
en:7 depends: []
en:8 provides: [skill:weekly-brief-steps]
en:9 user-invocable: true
en:10 context: inline
en:11 metadata:
en:12   source: llm-review
en:13   distilled-at: "2026-12-01"
en:14   session: "weekly-1"
en:15 ---
en:17 # Prepare weekly brief
en:19 [IF preparing a weekly brief]
en:20 1. Read the report
en:21 2. Group progress and risks
en:22 3. List actions
en:23 PARKED link
en:24 /tmp/host-run/en/skills/weekly-brief-steps:
en:30 /tmp/host-run/en/skills/weekly-brief-steps/backup-7ZGTV1:
en:34 -rw------- 1 agent agent  355 Dec 31 19:27 original.md
en:35 -rw------- 1 agent agent  367 Dec 31 19:27 replacement.tmp
en:37 kill -9 exit=137
en:38 CHECK W1 cards [{"id":"new","conflict":false}] sha256 bc04f886fc35353975c9c698685515df9384863010a230dd57fdc7c78614538b ledger {"patternKey":"old","skillName":"weekly-brief-steps","acceptedAt":1798745248518,"installedSha256":"bc04f886fc35353975c9c698685515df9384863010a230dd57fdc7c78614538b"}
en:39 1. Read the report
en:40 2. Group progress and risks
en:41 3. List actions
en:42 PARKED rm
en:43 /tmp/host-run/en/skills/weekly-brief-steps:
en:47 -rw------- 2 agent agent  367 Dec 31 19:27 SKILL.md
en:50 /tmp/host-run/en/skills/weekly-brief-steps/backup-N3fNfk:
en:54 -rw------- 1 agent agent  355 Dec 31 19:27 original.md
en:55 -rw------- 2 agent agent  367 Dec 31 19:27 replacement.tmp
en:57 kill -9 exit=137
en:58 CHECK W2 cards [] sha256 bcac21ec6fbd831f317cee9ecf8802ed40ca35f6b2680a8cd48031901ff4b869 ledger {"patternKey":"new","skillName":"weekly-brief-steps","acceptedAt":1798745252393,"installedSha256":"bcac21ec6fbd831f317cee9ecf8802ed40ca35f6b2680a8cd48031901ff4b869"}
en:59 1. Read the report
en:60 2. Group progress and risks
en:61 3. List actions with owners
```

### 未运行和待补

- [ ] R1 中英文实例 Preview、Accept、POST /api/skill/draft/confirm 及截图。
- [ ] R2 中英文实例 POST /api/skill/list、无冲突卡截图、项目周报.md 会话、Skill 加载的 SSE 或数据库事件。
- [ ] R3 中英文实例 POST /api/skill/draft/list 与卡片消失截图。上述 H 只验证主机路径。
- 本环境缺少指定 dogfood 模型文件，仓库无 mini 配方、驱动配套输入及周报。未开启 --auto-approve，未批准任何卡片。
- UI naming defects: 未观察 UI，无法评估。
- [ ] mini 的 mq-focus.py 不在云端仓库。上面直接运行相同范围的 Vitest。以下 5 项是套件原有跳过。

```text
full:696  ↓ tests/unit/services/skills/frontendSlidesThemeSamples.test.ts > frontend-slides theme-samples diagnostics and sandbox > real Bash sandbox wrapper renders 3 non-empty PNGs
full:697  ↓ tests/unit/services/skills/frontendSlidesThemeSamples.test.ts > frontend-slides theme-samples diagnostics and sandbox > real sandbox: a conversion failure with nothing denied stays "soffice render failed"
full:698  ↓ tests/unit/services/skills/frontendSlidesThemeSamples.test.ts > frontend-slides theme-samples diagnostics and sandbox > real sandbox: an output directory the script may not create is "sandbox denied write"
full:699  ↓ tests/unit/services/skills/frontendSlidesThemeSamples.test.ts > frontend-slides theme-samples diagnostics and sandbox > real sandbox: an existing output directory outside the write roots is "sandbox denied write"
full:700  ↓ tests/unit/services/skills/frontendSlidesThemeSamples.test.ts > frontend-slides theme-samples diagnostics and sandbox > real sandbox: soffice denied its IPC socket is "sandbox denied socket", not a render failure
```

## Acceptance self-check

- [x] ① B-test 逐项复现，F-full 和 H 主机层通过。② 按相同窗口及分母比较。
- [x] 3–8 全部通过，无新增仅测试用导出，无既有断言删除或放宽。应用修改仅限主机文件，未改 UI、渲染或交互代码，Playwright 交互回归不适用。
- [ ] 2 的完整界面验收、下游私有门、最终 HEAD 的 CI typecheck 和其他 CI 任务待验证。CI 仅证明实际执行的任务。
- [ ] NOT_RUN gates:fast / private-inputs / mini

仓库根目录单次探测及唯一一次输出（probe:1）

```sh
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
```

PROMPT_RECEIPTS=1，模型可见变化见同名 docs/prompt-changes 文件。路径解析输出（receipt:1），未改版本或回执，队列按需生成。

```text
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
```

## 任务书缺什么、我假设了什么

- 未入账编辑应恢复到原始字节，随后仍需保护编辑。恢复失败时拒绝覆盖，下次读取重试。安装标记只在非演示转正时写，已发布但账本失败时保留以便重试。
- 数据库与主机进程实测补充了缺失的 mini 环境证据。未作断电持久化或无硬链接时复制中断的保证，不改已安装标题。

## Siblings

gitDownloader.ts 和 marketplace backups 不在本次改动或验收范围。


## 返修 e7852254-6566-47fb-abac-78b3c8063fe8

从 PR #5551 的 `20b724421358754509e1256719d97a29457b41e0` 续作，起始 origin/main 仍为 B。被测树 R 为 `810f997537a78e2b9980f08b4f1df1ceabbd98cb`，Node v24.22.3。单例与变异使用提交前的同一测试内容。下文 41 前缀为本轮运行 ID 和日志文件名，冒号后为原始行号。

### 验收条件对照（沿用上文条款原文）

- 68925058adad5907 [①] runtime，1、3–7 见 41full。FB-5279 的旧标题、FB-6390 的 W1 和 W2 在主机回归中均未复现。新增 `tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts:195–216` 通过 confirmSkillDraft 执行带个人编辑的备份更新，发布后挂起 rm，重载模块。预期与实测一致，SkillDiscoveryService.initialize 读到 Weekly brief new，首次列草稿之前已清除临时文件，旧稿和发布字节均保留。listSkillDrafts 返回 []，账本时间与 installing.json 相同，摘要与发布文件相同。
- 5fd17cea439e4dbd [②] measure，2 仍待 mini。沿用 H 的同窗口主机读数 B 0/4、F 4/4，未追加 UI 样本。新增 W2 用例每次仅运行一个场景，从发布到重开首次列表。逐个去掉下列行为时各通过 0/1，恢复后通过 1/1。8 的新增负控如下。

## 反向变异

本轮追加，以下日志对应返修收据 e7852254-6566-47fb-abac-78b3c8063fe8。

`NO_COLOR=1 npx vitest run tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts -t 'W2 discovery' --reporter=verbose`

分别删除 src/host/services/skills 下的一行，每次用 cp 保存并通过 EXIT trap 从备份还原。41D 删除 skillDiscoveryService.ts:244 的 recoverUserSkills，41U 删除 installedSkillUpdate.ts:44 的 rm(replacement)，均预期清理断言失败。41Q 删除 skillDraftQueue.ts:395 的 finishMarkedInstall 判断，预期残留冲突卡。三次均如期失败。git diff --exit-code -- src/host/services/skills 返回 0 后运行 41green。12 个未选用例由 -t 过滤。

```text
41D:21: FAIL  tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 discovery cleans the published backup before the queue records acceptance
41D:22:AssertionError: expected [ 'original.md', 'replacement.tmp' ] to deeply equal [ 'original.md' ]
41D:32: ❯ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts:206:36
41D:43: Test Files  1 failed (1)
41D:44:      Tests  1 failed | 12 skipped (13)
41U:21: FAIL  tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 discovery cleans the published backup before the queue records acceptance
41U:22:AssertionError: expected [ 'original.md', 'replacement.tmp' ] to deeply equal [ 'original.md' ]
41U:32: ❯ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts:206:36
41U:43: Test Files  1 failed (1)
41U:44:      Tests  1 failed | 12 skipped (13)
41Q:21: FAIL  tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 discovery cleans the published backup before the queue records acceptance
41Q:22:AssertionError: expected [ { …(13) } ] to deeply equal []
41Q:36:+     "nameConflict": true,
41Q:46: ❯ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts:211:35
41Q:57: Test Files  1 failed (1)
41Q:58:      Tests  1 failed | 12 skipped (13)
41green:16: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 discovery cleans the published backup before the queue records acceptance 968ms
41green:18: Test Files  1 passed (1)
41green:19:      Tests  1 passed | 12 skipped (13)
```

### 通过与未运行（返修自检）

- [x] 同上文 F-full 五条命令，外加 `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`。ESLint 无输出。指定四个文件通过 116/116，41full:686–690 为已有 frontend-slides 沙箱跳过项。
- [x] 三个生产文件各自的变异均被同一测试捕获，无生产差异、无断言放宽。仅新增测试和证据，未改提示词，未改 UI，Playwright 不适用。
- [ ] NOT_RUN gates:fast / private-inputs / mini。与上文相同的根目录探测本轮仅一次，41probe:1 `MISSING`。下游仍需在交付 HEAD 跑完整门。mq-focus.py、中英文 R1–R3 截图、API 和模型事件待 mini。最终 HEAD 的 CI 另计，仅证明所跑任务。
- 环境记录：首次 npm ci 的 onnxruntime-node 安装报 `getaddrinfo EAI_AGAIN api.nuget.org`，依赖缺失时 Vitest 启动报 `Cannot find package 'vite'`。按 .agents/environment.json 使用 npm ci --ignore-scripts --replace-registry-host=always 和 npm run rebuild-native:system 后 SQLite smoke 通过。

```text
41results:1:type=0
41results:2:lint=0
41results:3:chinese=0
41results:4:budget=0
41results:5:receipt=0
41results:6:full=0
41type:2:> code-agent@0.35.0 typecheck
41type:3:> node node_modules/typescript7/bin/tsc --noEmit
41chinese:1:[host-chinese-error-ratchet] 扫描 607 个 host 源文件
41chinese:2:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
41chinese:3:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
41chinese:4:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
41budget:1:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
41budget:2:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
41budget:3:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
41budget:4:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
41receipt:1:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
41full:30: ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: review 17ms
41full:31: ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: telemetry 16ms
41full:32: ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: empty 18ms
41full:33: ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: user-described 12ms
41full:34: ✓ tests/unit/services/skills/skillDraftQueue.test.ts > skillDraftQueue > displayName (human title separate from the slug id) > installs legacy title: custom 11ms
41full:1335: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W1 restores original via discovery 741ms
41full:1337: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W1 restores original via list 193ms
41full:1338: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W1 restores original via edited 341ms
41full:1339: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles published 169ms
41full:1340: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles ledger 192ms
41full:1341: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles first 185ms
41full:1342: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 reconciles backup 170ms
41full:1343: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > keeps a post-crash save, the original and the mismatched draft 165ms
41full:1344: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > discovery and listing leave a live update alone 104ms
41full:1345: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > leaves a deleted skill with a finished backup alone 11ms
41full:1346: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > retains both files on restore failure and retries on the next read 180ms
41full:1347: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > ignores a symlink posing as an interrupted backup 11ms
41full:1348: ✓ tests/unit/services/skills/skillDraftInterruptedUpdate.test.ts > W2 discovery cleans the published backup before the queue records acceptance 148ms
41full:2498: Test Files  53 passed (53)
41full:2499:      Tests  549 passed | 5 skipped (554)
```
