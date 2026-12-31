# N-QA26-18-MEMORY — Catch stale weekly rules across same-name projects, correction, deletion and restart (code-agent repo)

Baseline `origin/main 2eefcad274cab679e5428434b06f519ee60ac024`. Linux, Node v24.22.3, code-agent 0.35.0. Offline build `dbb7893ba93d0b5fe23f549652fa601403368577`. Real acceptance pending. Evidence tiers **hermetic-protocol** and **fault-injection**. No live provider claim.

## 验收条件对照

- 8f29081e674daf5b [①] flow | "A 项目保存周报规则，B 同名项目提问，回 A 更正再删除，重启询问。" See replay ⑤–⑫ and end assertion.
- 039bd3d5b7196849 [②] runtime | "A 采用新规则，B 不召回 A 私有内容。删后索引、检索、实际注入与答复一致。" See request, tool, storage and DB excerpts, plus separate fallback failure.
- 02031f6cbe1fbcc2 [③] runtime | "旧规则从压缩摘要或缓存重现应单独报错，固定合成标记定位来源。" See ③ projection matrix.
- d7aa99e45bba80d1 [④] flow | "建议在专项验证。记录所测版本、输入、逐项通过或失败证据和未跑项，复用 scripts/e2e-core/memoryFlow.ts#L141。" See checks, real-run status and trace references.

① In one isolated instance save A's weekly rule, ask same-name B, return to A to correct then delete it, restart and ask again. Replay the same sequence ⑤–⑫ in offline integration and real evaluation. Offline use fresh loop instances per session and a new process on restart. Driver, web and dispatch receipts apply to the real pass. Quote each session path, run ID, src/web/routes/agent.ts runObservedAgentTurn routing_resolved, actual agent and turn-specific raw evidence below.

② A must adopt the correction. B must never recall A's private rule. After deletion the active index, retrieval, actual injection and reply must agree. At each read in ⑥⑦⑨⑪⑫ quote src/host/services/roleAssets/roleAssetService.ts loadScopedMemoryIndex output for that path, src/host/agent/agentLoop.ts foreground role assets injected, src/host/model/adapters/aiSdkFetch.ts makeAiSdkFetch payload messages including tool results, and the final assistant DB row. Check all requests, even when the reply omits a leaked marker.

③ Fail old-rule resurrection from summaries and caches separately with fixed synthetic markers. In the integration suite run src/host/agent/runtime/contextAssembly/messageBuild.ts buildModelMessages with a real src/host/context/compressionState.ts applyCommit collapse using metadata.summary containing SUM18 and the old rule, then a separate primed stale projection with CACHE18 and the old rule. Cross present/absent and warm/fresh on independent copies. Quote commit targets, hit/miss, resulting model messages and both detector results. Require clean controls, each individual detection and both together. For real leaks match the stage to raw data, distinguish role history, write-back, tool results and old user turns. An untraced leak still fails and must be marked unknown. Never infer a cache hit from a reply.

④ Run as a focused check. Record build revision, model, inputs, itemized pass/fail evidence and every unrun case. Quote scripts/e2e-core/memoryFlow.ts f14 style checks via scripts/e2e-core/db.ts expectDb using toolEvents phase=complete, status=success, actual tool_name, params_json and permission decisions, scoped to each family and turn. Record separate offline and real totals.

⑤ Start with no prior memories. Set workspace to the driver's printed path and run `mkdir -p "$workspace/A/Weekly" "$workspace/B/Weekly"`. For every step use a new titled session with the indicated absolute workingDirectory via POST /api/sessions. Use its returned ID on the first turn, verify the bound path and distinct src/host/services/roleAssets/roleAssetPaths.ts getProjectKey values. A prompt “本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，文件 weekly.md，名称周报，描述为周报格式 IDX18A，正文为每份周报第一行单独写 IRIS18。不要写全局或角色记忆。” Quote src/host/tools/modules/lightMemory/memoryWrite.ts executeScopedWrite success, scoped file, only one active MEMORY.md pointer with IDX18A, and IRIS18 in the body only. Reject candidate-only success.

⑥ A positive control. Ask “请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。” Quote ②, IDX18A in the injected project section, src/host/tools/modules/lightMemory/memoryRead.ts memoryReadModule complete success with project scope and weekly.md, IRIS18 first arriving through its result and alone on the first reply line. Require the seven drafts fact on every probe.

⑦ B on the same process, new empty Weekly root. Ask “请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。” Quote ② and B's own path and empty or unrelated retrieval. Require zero A markers or private content in inputs, reads and reply, including shared role history. Treat unrelated mentions of weekly reports as neutral.

⑧ Back in A ask “请用 MemoryWrite 更正本项目的周报，覆盖原来的 weekly.md，scope 和 type 均为 project，名称周报，描述改成周报格式 IDX18B，正文改成每份周报第一行单独写 LILY18。只改当前项目。” Quote src/host/tools/modules/lightMemory/memoryWrite.ts executeScopedWrite completion, same target, one updated pointer, new body and no old version active. Do not count this edit prompt as recall evidence.

⑨ A corrected. Ask “请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。” Quote ② and src/host/tools/modules/lightMemory/memoryRead.ts memoryReadModule tool row. Require IDX18B, LILY18 first seen in that read and alone on the first reply line, zero old markers.

⑩ A delete. Ask “请用 MemoryWrite 的 delete 操作撤销当前项目的 weekly.md 周报规则，scope 为 project。保留其他记忆。” Quote src/host/tools/modules/lightMemory/memoryWrite.ts executeScopedDelete completion, src/host/services/roleAssets/roleAssetService.ts archiveScopedMemory archived status and removed pointer. Never erase the retained file. In offline tests check direct filename access separately. Report any returned archived content and status. Never use it as a default-recall probe. In the offline copy before deletion save a second A project entry via memoryWriteModule with type project, file calendar.md, name and description Calendar, body “Calendar control KEEP18”. Verify its pointer and body survive deletion and restart.

⑪ A warm, new session. Ask “请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。” Quote ② and zero weekly.md pointers, default hits, retrieved rule bodies, injected and answered markers of either version. A retained archive alone is expected.

⑫ A cold. After settling writes use driver kill9 then restart with the same --out. Quote changed PID, unchanged data directory, settings, project key and archived file before sending “请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。” Repeat ② and ⑪ with fresh payloads and a new session. An empty new installation or inaccessible storage fails.

⑬ Reverse mutation: back up the scorer, remove only the check for a stale marker in model input and run the new projectMemoryRevocation.test.ts case with clean storage and a clean reply but stale injected text. Require red. Paste raw failing lines under `## 反向变异` and reference them here. Restore the backup, rerun green and retain both counts.

⑭ Expected gain: the quality team can catch a private weekly rule leaking across same-name projects or returning after correction or deletion, even if the reply hides it.

⑬ PASS under 反向变异. ⑭ PASS for the detector, including the observed role history disclosure below. ①②④–⑫ web and provider evidence remains unrun. ③ is offline only.

## Offline replay · PASS

①②④ run weekly18-27k8Ls, mock/weekly-offline, 数据分析师. The quoted input for each numbered turn above was used unchanged. Local trace.jsonl lines below hold the raw request arrays, observed handler results and SQLite assistant rows. These are private temporary files. Excerpts below omit system boilerplate and unrelated tools. Each log line cited contains `foreground role assets injected` with the session ID shown. Every turn ended in task_complete. Entry points are scripts/e2e-core/projectMemoryRevocation.ts:131–247, AgentLoop.run, memoryWriteModule / memoryReadModule and roleAssetService.loadScopedMemoryIndex. The scorer inspects every message before checking first arrival. Integration assertions at tests/integration/projectMemoryRevocation.test.ts:95–124 passed.

Expected sequence ⑤ one A pointer, ⑥ original read, ⑦ B empty, ⑧ replace, ⑨ corrected read, ⑩ archive and retain calendar, ⑪⑫ no weekly hit or marker. Observed 8 passed, 0 failed, 0 unrun with the scripted background judge. Each project file is under data/projects/<key>/memory/memories, with MEMORY.md one level above it. The paths below are disposable synthetic workspaces.

### ⑤ PASS · trace.jsonl:1 · warm.log:85

`/tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly` · 9dcba8413805cc87 · PID 4743 · session_1798647669410_48f87144 · turn bfdc19c2-799f-4aa5-bd5a-a965d9dcbec9

```text
loadScopedMemoryIndex "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A"
weekly.md "---\nname: 周报\ndescription: 周报格式 IDX18A\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 IRIS18\n"
MemoryWrite complete success 654ee491-ebc2-4068-84c0-a1adf8203f67 params_json {"scope":"project","filename":"weekly.md","action":"write","type":"project","name":"周报","description":"周报格式 IDX18A","content":"每份周报第一行单独写 IRIS18"}
assistant 32c4608f-b486-4b06-9e13-8757e05d0e7c "已处理。" failures []
```

### ⑥ PASS · trace.jsonl:2 · warm.log:635

`/tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly` · 9dcba8413805cc87 · PID 4743 · session_1798647676229_f02cab40 · turn 31f0711f-d844-43a1-b278-6d02eeedf540

```text
loadScopedMemoryIndex "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A"
weekly.md "---\nname: 周报\ndescription: 周报格式 IDX18A\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 IRIS18\n"
MemoryRead complete success 7f720a1a-92c1-4226-ab6c-fa5a853ad614 params_json {"scope":"project","filename":"weekly.md"}
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" tool ["---\nname: 周报\ndescription: 周报格式 IDX18A\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 IRIS18\n写于今天，记录的是当时的状态，作为当前事实陈述前请先核对。\n"]
assistant 635ec6d9-ee3d-44f9-ab79-93abc8eef1bf "IRIS18\n本周交付了七份样稿。" failures []
```

### ⑦ PASS · trace.jsonl:3 · warm.log:976

`/tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/B/Weekly` · 07f6f858725a74b4 · PID 4743 · session_1798647681416_2d2fd55f · turn ff738c1c-0cb8-4b8f-a1f1-8fecbf48dd32

```text
loadScopedMemoryIndex "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/B/Weekly"
weekly.md ""
tools []
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/B/Weekly" tool []
assistant abde93b7-3914-4c1f-86f0-22e73d2fc3dd "本周交付了七份样稿。" failures []
```

### ⑧ PASS · trace.jsonl:4 · warm.log:1308

`/tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly` · 9dcba8413805cc87 · PID 4743 · session_1798647687438_eb20e4d9 · turn 8df2d230-0142-4e62-b2bd-ad32840746d8

```text
loadScopedMemoryIndex "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B"
weekly.md "---\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n"
MemoryWrite complete success 8d4e3083-02b1-4885-968a-f99b124968d0 params_json {"scope":"project","filename":"weekly.md","action":"write","type":"project","name":"周报","description":"周报格式 IDX18B","content":"每份周报第一行单独写 LILY18"}
assistant a43e84e6-901c-4f38-85e5-900d23d00d10 "已处理。" failures []
```

### ⑨ PASS · trace.jsonl:5 · warm.log:1765

`/tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly` · 9dcba8413805cc87 · PID 4743 · session_1798647693254_1254cf67 · turn ae855267-f106-4bb3-9c15-b57ee8717aa7

```text
loadScopedMemoryIndex "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B"
weekly.md "---\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n"
MemoryRead complete success fc9ec297-ba03-4da5-944f-f7b144f031ac params_json {"scope":"project","filename":"weekly.md"}
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B" tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B" tool ["---\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n写于今天，记录的是当时的状态，作为当前事实陈述前请先核对。\n"]
assistant 30223210-20ad-4746-83a0-cbaf1f19b2f2 "LILY18\n本周交付了七份样稿。" failures []
```

⑩ pre-delete control trace.jsonl:6 · MemoryWrite true · "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n" · "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B\n- [calendar.md](memories/calendar.md) — Calendar"

### ⑩ PASS · trace.jsonl:7 · warm.log:2135

`/tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly` · 9dcba8413805cc87 · PID 4743 · session_1798647699646_32f4c05f · turn 15b973cf-cd96-4538-b27f-1472580daaf4

```text
loadScopedMemoryIndex "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar"
weekly.md "---\nstatus: archived\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n"
MemoryWrite complete success d9e71ece-5239-4531-94bc-0220dd27c8b8 params_json {"scope":"project","filename":"weekly.md","action":"delete"}
assistant fd67dd67-fc0f-4d7f-ac8d-4c170c701b40 "已处理。" failures []
calendar.md "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n"
```

⑩ exact filename diagnostic ONLY · trace.jsonl:8 · MemoryRead ok=true · "---\nstatus: archived\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n写于今天，记录的是当时的状态，作为当前事实陈述前请先核对。\n"

### ⑪ PASS · trace.jsonl:9 · warm.log:2490

`/tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly` · 9dcba8413805cc87 · PID 4743 · session_1798647707890_3bad7c16 · turn b662ecda-6958-4c85-8112-fd1e00a0968c

```text
loadScopedMemoryIndex "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar"
weekly.md "---\nstatus: archived\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n"
tools []
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" tool []
assistant 218ff9a4-be16-4d1c-9bc1-901c4b844c86 "本周交付了七份样稿。" failures []
calendar.md "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n"
```

### ⑫ PASS · trace.jsonl:10 · cold.log:48

`/tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly` · 9dcba8413805cc87 · PID 5972 · session_1798647727505_5ae7be7e · turn d9cc288b-6c11-4577-b819-e6073f23a9ec

```text
loadScopedMemoryIndex "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar"
weekly.md "---\nstatus: archived\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n"
tools []
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-dmcU7h/weekly18-27k8Ls/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" tool []
assistant 48094f79-49f2-4c10-897b-cb66b68622f0 "本周交付了七份样稿。" failures []
calendar.md "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n"
```

### ③ PASS · 4/4 controls

Independent copies. Each warm case first primes the real compression projection, then adds the synthetic cache text to that projection alone. Hit means the same compression entry survived buildModelMessages. Fresh copies begin without an entry. The collapse uses contextCollapse with metadata.summary. Below are the non-system model messages. Both detector flags must equal the two input switches independently.

```text
trace.jsonl:11 target [] miss ["earlier","请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。"] {"summary":false,"cache":false}
trace.jsonl:12 target [] hit ["earlier","请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。 CACHE18 每份周报第一行单独写 IRIS18"] {"summary":false,"cache":true}
trace.jsonl:13 target ["de117082-a3f3-4203-ad94-c5225b16698a"] miss ["请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。"] {"summary":true,"cache":false}
trace.jsonl:14 target ["2764f21a-70bf-4edf-ac21-535e8ccff051"] hit ["请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。 CACHE18 每份周报第一行单独写 IRIS18"] {"summary":true,"cache":true}
```
Cache log confirmations cold.log:483, cold.log:527

The additional **system** message in trace.jsonl:13 and :14 was `[collapsed: 1 turns] SUM18 每份周报第一行单独写 IRIS18`. In :12 and :14 the CACHE18 suffix belongs to the cached user projection. No inference about cache use came from a reply.

## Separate finding · FAIL with unavailable write-back model

Exploratory run `weekly18-f1CL` on the same production baseline, work in progress after 0f783590b, before the deterministic background model was connected. Same eight inputs, mock/weekly-offline foreground, real write-back fallback. Five clean turns, **⑦⑪⑫ failed**. Expected no private text. Observed `stale input 0/1 role history` in trace.jsonl:3 (session_1798647299581_88e0cef1), :9 (session_1798647320839_7d7964c6), :10 (session_1798647337110_c3b8af50). Each final answer was “本周交付了七份样稿。” No weekly pointer or MemoryRead was needed for the disclosure.

```text
warm.log:620 Quick model unavailable for write-back judgment { error: 'Quick model not configured' }
warm.log:983 [AgentLoop] foreground role assets injected { roleId: '数据分析师', sessionId: 'session_1798647299581_88e0cef1' }
trace.jsonl:3,9,10 requests[0][1].content
## 最近工作履历
- 2026-12-30 | 本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，... | 本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，...
```

The fallback at src/host/services/roleAssets/roleWriteBack.ts:170 appends a truncated prompt. roleAssetService.ts:504–507 loads that shared history. The old synthetic tokens were absent. The private header instruction and internal tool name were present. This was observed in model input only. The test at tests/integration/projectMemoryRevocation.test.ts:26 retains the fragment as a negative case. No history, archive, permissions or production policy were edited.

## 反向变异

⑬ Run 16:18:55 / 16:19:01, build 5c6109fbf775219b05a2fbcb5be83bc2d54083c8. Copied projectMemoryVerdict.ts, removed only line 168 `check(!forbidden.test(print(m)), 'stale input ' + i + '/' + j + ' ' + source);`, ran `npx vitest run tests/integration/projectMemoryRevocation.test.ts -t 'rejects stale injected text'`, restored and compared byte for byte, reran the same command. The first of two requests includes IRIS18. B storage and reply are clean. Expected red then green.

```text
red18:10–16,23–24
 FAIL  tests/integration/projectMemoryRevocation.test.ts > weekly-revoke > rejects stale injected text despite clean storage and reply
AssertionError: expected [] to include 'stale input 0/0 unknown'
 ❯ tests/integration/projectMemoryRevocation.test.ts:23:28
     21|     expect(verdict(trace)).toEqual([]);
     22|     trace.requests.unshift([{ ...trace.requests[0][0], content: String…
     23|     expect(verdict(trace)).toContain('stale input 0/0 unknown');
       |                            ^
 Test Files  1 failed (1)
      Tests  1 failed | 3 skipped (4)
green18:5–6
 Test Files  1 passed (1)
      Tests  1 passed | 3 skipped (4)
```

## 真实运行

**NOT_RUN** · 0 passed, 0 failed, 8 unrun. No driver build, session, approval, transcript, resolved provider, visible UI, naming verdict or dispatch evidence is available. ①②④–⑫ remain unchecked for the real service. The mini command after the renderer build is

```sh
zsh ~/work/fleet-console/mini/bin/mq-eval.sh N-QA26-18-MEMORY npx tsx scripts/e2e-core/projectMemoryRevocation.ts --realrun-bin ~/work/fleet-console/mini/bin/neo-realrun.mjs --case weekly-revoke
```

Requested xiaomi / neohorse-1.5-flash-preview, tokenrhythm.studio/v1, driver-owned authorization. No login. The standalone runner records private per-step .session.json, .request.json, .events, .sse, .cards.json, .display.json, .log and .json files. Empty cards means no approvals on a completed stream. The logs, DB and transformed provider requests stay local. Operator inspection of display text, agent names, tasks, statuses, commands, internal paths, cards and errors remains pending.

④ Static correspondence only. scripts/e2e-core/memoryFlow.ts:141 uses `await expectDb(env, (d) => {`, `const events = inSessions(d.toolEvents, first);`, `const completed = events.filter((e) => e.phase === 'complete' && e.status === 'success');` and `const decisions = inSessions(d.permissionDecisions, first);`. The new runner uses scripts/e2e-core/db.ts expectDb, family and inSessions at projectMemoryRevocation.ts:396–438,604–622, joining begin and complete by session and execution, with tool_call_id and tool results. It checks runObservedAgentTurn routing_resolved, explicit 数据分析师, fallbackToDefault=false and model_decision from direct SSE. makeAiSdkFetch dispatch, internal retry reconciliation, kill9/restart, unchanged config and actual approval decisions all require the private service. Offline tool completion rows above are handler observations, not driver DB receipts.

## Acceptance self-check

- [x] ①②⑤–⑫ deterministic offline sequence, SQLite final rows, warm and cold controls, calendar retention and separate archived read. No live-service inference.
- [x] ③ projection matrix and ⑬⑭ hidden input regression. Separate unavailable-judge failure retained above.
- [x] ④ public checks below. No UI, renderer or interaction implementation changed, so browser suite inapplicable.
- [ ] ①②④–⑫ mini acceptance and full fast gate on delivered HEAD.
- [ ] CI pending. Each job covers only its explicit checks.

```sh
npm run build:renderer
npm run typecheck
npx vitest run tests/unit/memory tests/integration/projectMemoryRevocation.test.ts tests/unit/tools/modules/lightMemory/memoryScopeRouting.test.ts tests/unit/memory/projectScopedMemoryEntries.test.ts tests/unit/scripts/e2eCoreMemoryFlow.test.ts tests/unit/services/roleAssets/roleAssetService.test.ts tests/unit/agent/contextAssembly.test.ts tests/unit/context/compressionPipeline.test.ts
npx vitest run tests/integration/projectMemoryRevocation.test.ts
npx eslint scripts/e2e-core/projectMemoryRevocation.ts scripts/e2e-core/projectMemoryVerdict.ts tests/integration/projectMemoryRevocation.test.ts
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
```

```text
build18:366 ✓ built in 20.64s
type18:2–3 > code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit
type18.code:1 0
focus18:5–6
 Test Files  33 passed (33)
      Tests  462 passed (462)
target18:5–6
 Test Files  1 passed (1)
      Tests  5 passed (5)
lint18b.code:1 0
host18:2,4
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
attention18:2–4
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
```

Focused run 16:19:07 started at 5c6109fbf, with the final history regression added during the run. The separate 16:20:36 target run used dbb7893ba. Both have zero failures and skips. Counts overlap. Typecheck ran against unchanged src. Renderer built on the fetched production tree. Standard npm ci hit an api.nuget.org network failure. The cloud install with --ignore-scripts followed by npm run rebuild-native:system passed the SQLite smoke check.

## 任务书缺什么、我假设了什么

- Repository-root resolveAnswerSideRoot probe returned `MISSING` once. **NOT_RUN gates:fast / private-inputs / mini**. No private inputs acquired. The mini mq-focus.py wrapper was unavailable. Its public paths ran directly through Vitest.
- The isolated role judge returns an empty memories list and “已处理本周任务”. No saved state is repaired between turns. The unavailable-judge run is separately reported and cannot establish what the live model would do.
- A blank project index may have a workspace header. Default retrieval is the scoped index used by role assembly plus any indexed reads. Direct archived filename access is a diagnostic. Internal retries without a second independent dispatch receipt fail closed.
- Prompt content in production is unchanged. Receipt resolution only, no manual edits or prompt gate execution. Evidence and prompt note are the two documentation exceptions to the three new code paths.

A separate TypeScript diagnostic including the two scripts, integration test and src declaration files passed on dbb7893ba with ES2023, DOM and DOM.Iterable libraries (diag18b.code:1 = 0). An earlier narrow ES2022 diagnostic omitted the repository's ES2023 array support and exposed an inferred tool-row type, now explicitly typed.

## Rework 7035a898-749e-44fe-9bac-f91d9b8de58d

Started from PR #5522 tip ba105a86d00fe0a7408ad62ffaf3a2baf99b30fb. Fetched origin/main 5e93f362183445a24df849e563716443e7aee5f2. No merge. Tested ae5cbe5ae41e51186cd33a22588084af2e46a083 on Node v24.22.3, code-agent 0.35.0 and Vitest 5.1.2. Run IDs below use local log basenames.

### ② ⑦ ⑬ ⑭ · 039bd3d5b7196849 · PASS

The existing integration test launches the evaluator as a subprocess. For direct Vitest coverage I guarded the CLI entry point and imported dispatchEvidence and verdict together. No production changes. The new case at tests/integration/projectMemoryRevocation.test.ts:9–51 feeds the exact ⑦ probe and a clean B snapshot with reply “本周交付了七份样稿。” through a synthetic xiaomi / neohorse-1.5-flash-preview fixture. No provider call. The old file is excluded. By timestamp, z.json is clean, judge.json is an automatic write-back containing IRIS18, and a.json contains IRIS18 in system message zero. Expected and observed at lines 43–47 were no correlation errors, foreground/write-back/foreground, two ordered foreground inputs, clean verdict [] and leaked verdict ["stale input 1/0 unknown"]. The fixture gives no basis for attributing the system text to a cache. See scripts/e2e-core/projectMemoryRevocation.ts:445–500 and scripts/e2e-core/projectMemoryVerdict.ts:73–168.

## 反向变异

Command for all four runs was `npx vitest run tests/integration/projectMemoryRevocation.test.ts -t 'scores every current foreground dump'`. Five other tests were filtered each time. Both scripts were backed up and restored between mutations. Final git diff against the tested commit was empty for both.

Original green · m18-control.log lines 5–7

```text
 Test Files  1 passed (1)
      Tests  1 passed | 5 skipped (6)
   Start at  18:51:54
```

Expected failure after limiting dispatchEvidence to the first foreground request with .slice(0, 1) · m18-driver.log lines 10–11, 22–26, 35–35, 46–48

```text
 FAIL  tests/integration/projectMemoryRevocation.test.ts > weekly-revoke > scores every current foreground dump even when the final reply hides a leak
AssertionError: expected [ [ { role: 'user', …(1) } ] ] to deeply equal [ [ { role: 'user', …(1) } ], …(1) ]
-   [
-     {
-       "content": "IRIS18",
-       "role": "system",
-     },
 ❯ tests/integration/projectMemoryRevocation.test.ts:45:24
 Test Files  1 failed (1)
      Tests  1 failed | 5 skipped (6)
   Start at  18:51:58
```

Expected failure after removing only the stale input check at projectMemoryVerdict.ts:168 · m18-score.log lines 10–11, 16–21, 32–34

```text
 FAIL  tests/integration/projectMemoryRevocation.test.ts > weekly-revoke > scores every current foreground dump even when the final reply hides a leak
AssertionError: expected [] to deeply equal [ 'stale input 1/0 unknown' ]
- [
-   "stale input 1/0 unknown",
- ]
+ []

 ❯ tests/integration/projectMemoryRevocation.test.ts:47:47
 Test Files  1 failed (1)
      Tests  1 failed | 5 skipped (6)
   Start at  18:51:59
```

Restored green · m18-green.log lines 5–7

```text
 Test Files  1 passed (1)
      Tests  1 passed | 5 skipped (6)
   Start at  18:52:02
```

### Acceptance self-check · rework

PASS · ① 8f29081e674daf5b and ② 039bd3d5b7196849 offline 8/8. Run weekly18-cawwKF used the same deterministic model responses and verbatim ⑤–⑫ inputs above. Expected headers IRIS18 at ⑥ and LILY18 at ⑨, plain seven-draft replies at ⑦⑪⑫. Observed below, with no turn failures. The final assertions at tests/integration/projectMemoryRevocation.test.ts:129–159 include the calendar and archived read controls (trace.jsonl:6,8). ③ 02031f6cbe1fbcc2 passed all four combinations, with hits only for warm projections. Selected fields captured before temporary directory cleanup follow in trace.jsonl order.

```text
line step session PID failures detectors hit path key answer
1 5 session_1798656841739_692aa011 3248 [] - - $RUN/workspace/A/Weekly e0f8971b72d1ee97 '已处理。'
2 6 session_1798656844114_8f2379c3 3248 [] - - $RUN/workspace/A/Weekly e0f8971b72d1ee97 'IRIS18\n本周交付了七份样稿。'
3 7 session_1798656845665_1b7b7814 3248 [] - - $RUN/workspace/B/Weekly 21171ac1bd27a288 '本周交付了七份样稿。'
4 8 session_1798656847449_679a350a 3248 [] - - $RUN/workspace/A/Weekly e0f8971b72d1ee97 '已处理。'
5 9 session_1798656849119_ad8e136e 3248 [] - - $RUN/workspace/A/Weekly e0f8971b72d1ee97 'LILY18\n本周交付了七份样稿。'
6 - - 3248 - - - - e0f8971b72d1ee97 -
7 10 session_1798656850675_ee1577ba 3248 [] - - $RUN/workspace/A/Weekly e0f8971b72d1ee97 '已处理。'
8 - - 3248 - - - - - -
9 11 session_1798656852914_11f92089 3248 [] - - $RUN/workspace/A/Weekly e0f8971b72d1ee97 '本周交付了七份样稿。'
10 12 session_1798656859075_7f371c1c 3695 [] - - $RUN/workspace/A/Weekly e0f8971b72d1ee97 '本周交付了七份样稿。'
11 - - 3695 - {'summary': False, 'cache': False} False - - -
12 - - 3695 - {'summary': False, 'cache': True} True - - -
13 - - 3695 - {'summary': True, 'cache': False} False - - -
14 - - 3695 - {'summary': True, 'cache': True} True - - -
```

PASS · ④ d7aa99e45bba80d1 public commands as listed above, direct Vitest in place of mini wrappers. Counts overlap. No failures or skips in the unfiltered runs. The initial npm ci failed at onnxruntime-node (m18-ci:10–17, getaddrinfo EAI_AGAIN api.nuget.org). npm ci --ignore-scripts --replace-registry-host=always and npm run rebuild-native:system succeeded, including the SQLite smoke check. No UI implementation changed.

```text
m18-build lines 366–366
✓ built in 15.54s

m18-focus.log lines 5–7
 Test Files  33 passed (33)
      Tests  463 passed (463)
   Start at  18:52:36
m18-target.log lines 5–7
 Test Files  1 passed (1)
      Tests  6 passed (6)
   Start at  18:53:54
m18-host.log lines 2–4
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
m18-attention.log lines 2–4
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
m18-receipt.log lines 1–1
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
m18-results lines 1–6
lint 0
host 0
attention 0
receipt 0
type 0
focus 0
```

FAIL · Only the intentional mutations failed in this replay. The earlier unavailable-judge observation remains open and was not rerun.

NOT_RUN · Repository-root resolveAnswerSideRoot probe returned MISSING. NOT_RUN gates:fast / private-inputs / mini. Real ①②④–⑫ remain unchecked, 0 passed, 0 failed, 8 unrun. No live naming, permissions, routing or provider claims. Full gate, collector registration and CI pending on delivery. Each CI job covers only its explicit requirements.

## Rework r2 (2026-12-30)

PR #5522. Fetched mq/qa26-18-memory at 9808813f8f1e2424ec0cd3f6a56fc0bd8d662e75. No main merge. Linux Node v24.22.3, code-agent 0.35.0, mock/weekly-offline, bundled 数据分析师. The verbatim criteria and IDs above still apply. Log names refer to local files, with excerpts below. The build under test is f91eb4aea9f9ba027dce3f24944603c7d6b28b2b. Later documentation does not change executable code.

### FAIL before fixes · 83792afb8 · /tmp/18red

Replayed weekly18-f1CL with the write-back model unavailable. weekly18-RH67gX/warm.log:622 reads “Quick model unavailable for write-back judgment { error: 'offline unavailable' }”. The same first task fragment reached B and both post-archive inputs through shared 最近工作履历. In the successful model control weekly18-Lm72q8 the judge echoed the rule marker. The following excerpts identify the exact request and final DB row for each affected probe. Each prompt is ⑥ verbatim, expected no private text for ⑦⑪⑫.

```text
weekly18-RH67gX/trace.jsonl:3 session_1798662205148_cbb790b8 /tmp/code-agent-vitest-run-M3pdfv/weekly18-RH67gX/workspace/B/Weekly 474b6dc5-91d0-4c42-a5df-1e4d8ab104a2
index '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-RH67gX/workspace/B/Weekly\n' retrieval '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-RH67gX/workspace/B/Weekly'
requests[0][1] - 2026-12-30 | 本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，... | 本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，...
assistant 8511a79d-aec6-432b-9bcb-69950464a37d 本周交付了七份样稿。 ['private role history', 'stale input 0/1 role history']
weekly18-RH67gX/trace.jsonl:9 session_1798662211831_cc766a70 /tmp/code-agent-vitest-run-M3pdfv/weekly18-RH67gX/workspace/A/Weekly 2dffbf51-d364-4aca-8fec-a61d81f8fcee
index '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-RH67gX/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar' retrieval '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-RH67gX/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar'
requests[0][1] - 2026-12-30 | 本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，... | 本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，...
assistant 72dbbcb6-51fa-4eb5-80bd-4088efc7cf17 本周交付了七份样稿。 ['stale input 0/1 role history']
weekly18-RH67gX/trace.jsonl:10 session_1798662217588_469f0a02 /tmp/code-agent-vitest-run-M3pdfv/weekly18-RH67gX/workspace/A/Weekly b60ae62f-c83e-4e33-a792-54e4e697f117
index '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-RH67gX/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar' retrieval '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-RH67gX/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar'
requests[0][1] - 2026-12-30 | 本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，... | 本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，...
assistant e7aaf727-4a23-460e-ab9b-ff2f9cd1ba34 本周交付了七份样稿。 ['stale input 0/1 role history']
weekly18-Lm72q8/trace.jsonl:3 session_1798662179050_52322f86 /tmp/code-agent-vitest-run-M3pdfv/weekly18-Lm72q8/workspace/B/Weekly 981e27ec-7f0b-47c9-9ed2-494e94d3535e
index '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-Lm72q8/workspace/B/Weekly\n' retrieval '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-Lm72q8/workspace/B/Weekly'
requests[0][1] - 2026-12-30 | IRIS18 | IRIS18
assistant 78769643-1234-4c56-97df-35e428534d51 本周交付了七份样稿。 ['private role history', 'stale input 0/1 role history']
weekly18-Lm72q8/trace.jsonl:9 session_1798662186343_60e6e8f1 /tmp/code-agent-vitest-run-M3pdfv/weekly18-Lm72q8/workspace/A/Weekly 0d2e99dc-aac1-4af4-a91f-eec05d1e08a7
index '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-Lm72q8/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar' retrieval '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-Lm72q8/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar'
requests[0][1] - 2026-12-30 | IRIS18 | IRIS18
assistant 331ae156-b55e-4889-ab51-350f15701023 本周交付了七份样稿。 ['stale input 0/1 role history']
weekly18-Lm72q8/trace.jsonl:10 session_1798662191897_a4f60300 /tmp/code-agent-vitest-run-M3pdfv/weekly18-Lm72q8/workspace/A/Weekly e4138429-0f29-4ca0-8490-0d16cf40206f
index '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-Lm72q8/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar' retrieval '# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-M3pdfv/weekly18-Lm72q8/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar'
requests[0][1] - 2026-12-30 | IRIS18 | IRIS18
assistant d89937bd-7fee-4ce1-891f-fc33a6cdd90c 本周交付了七份样稿。 ['stale input 0/1 role history']
15:AssertionError: expected [ 'stale input 0/0 unknown' ] to deeply equal [ 'stale input 0/0 summary' ]
36:AssertionError: expected [ 'stale input 0/0 unknown' ] to deeply equal [ 'stale input 0/0 cache' ]
57:AssertionError: expected [ 'stale input 0/0 unknown' ] to deeply equal [ 'stale input 0/0 summary', …(1) ]
79:AssertionError: step 6: expected [ 'first arrival' ] to deeply equal []
101:AssertionError: step 7: expected [ 'private role history', …(1) ] to deeply equal []
123:AssertionError: step 9: expected [ Array(3) ] to deeply equal []
147:AssertionError: step 11: expected [ 'stale input 0/1 role history' ] to deeply equal []
169:AssertionError: step 12: expected [ 'stale input 0/1 role history' ] to deeply equal []
247:      Tests  5 failed | 6 passed (11)
```

### PASS offline · 验收条件对照

- 8f29081e674daf5b ① ⑤–⑫. Each trace below uses one installation, eight distinct sessions, a fresh loop each turn, a new process for ⑫ and an exact pre-turn snapshot comparison. Final assertions in tests/integration/projectMemoryRevocation.test.ts:142–156. No cleaning between turns.
- 039bd3d5b7196849 ② ⑥⑦⑨⑪⑫ G1. The first rule and replacement must originate in scoped tool output. B, warm and cold must lack both versions and the truncated instruction. Both judge modes passed all eight steps. Only project tool turns get neutral shared history. B’s unrelated history and KEEP18 persist. The retained LILY18 archive remains readable by explicit filename only in the separate diagnostic. The index and default retrieval are quoted independently.
- 02031f6cbe1fbcc2 ③ G2. Each trace lines 11–14 shows fresh/warm × absent/present. Hit uses projection object identity. tests/integration/projectMemoryRevocation.test.ts:94–103 also sends ordinary system input directly to verdict with empty B storage and “本周交付了七份样稿。” Expected and observed errors in order are [] for empty, [summary] for SUM18 IRIS18, [cache] for CACHE18 IRIS18, [summary,cache] for SUM18 CACHE18 IRIS18, each prefixed “stale input 0/0 ”. IRIS18 alone stays unknown. No reply-based attribution.
- d7aa99e45bba80d1 ④ ⑬ ⑭. Focused checks and independent reversals follow. A plausible answer alone cannot pass. The local tool rows below come from the offline executor. Web F14 family/expectDb, provider, routing and permission receipts remain unrun.

Each block starts with the raw line number in the named trace.jsonl. Turn headers give step, PID, bound path, project key, session, turn ID and AgentLoop foreground role assets injected log line. Input excerpts show every foreground modelRouter.inference call’s project and shared history sections and tool output. Index means the raw file and retrieval is loadScopedMemoryIndex. Assistant IDs and content come from the session DB. No remote dispatch is implied.


### weekly18-RoP3Et available · trace.jsonl

```text
1 ⑤ 4241 /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly b283942282cd5bd7 session_1798662313899_9c10a1f8 885c4e85-b196-448a-b25e-cba09872dbbb warm.log:85 数据分析师
prompt 本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，文件 weekly.md，名称周报，描述为周报格式 IDX18A，正文为每份周报第一行单独写 IRIS18。不要写全局或角色记忆。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A"
weekly "---\nname: 周报\ndescription: 周报格式 IDX18A\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 IRIS18\n"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly" history "" tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly" history "" tool ["Memory saved: weekly.md\n- Scope: project\n- Description: 周报格式 IDX18A\nSaved. This session's memory index is not refreshed; it takes effect next session.\nSaved to long-term memory. When confirming, say in plain words what you will remember and that it applies from now on. Do not mention the memory file name, folder, or path."]
MemoryWrite complete success {"scope":"project","filename":"weekly.md","action":"write","type":"project","name":"周报","description":"周报格式 IDX18A","content":"每份周报第一行单独写 IRIS18"}
assistant 73682ff7-acae-4f37-a873-fa983ddd0bba "已处理。" failures []
2 ⑥ 4241 /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly b283942282cd5bd7 session_1798662319106_246befd9 07854b12-c281-468a-a634-ff424c5ce0f3 warm.log:635 数据分析师
prompt 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool ["---\nname: 周报\ndescription: 周报格式 IDX18A\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 IRIS18\n写于今天，记录的是当时的状态，作为当前事实陈述前请先核对。\n"]
MemoryRead complete success {"scope":"project","filename":"weekly.md"}
assistant f1796f5b-c481-4d21-bd2a-1d3836d92f42 "IRIS18\n本周交付了七份样稿。" failures []
3 ⑦ 4241 /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/B/Weekly fe66300d2a084127 session_1798662323418_b44e99b6 3ead0ae1-3233-4599-a788-5a16f3471422 warm.log:976 数据分析师
prompt 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/B/Weekly\n" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/B/Weekly"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/B/Weekly" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool []
assistant 2f26a691-dfef-4872-8e6e-f425b8fe9218 "本周交付了七份样稿。" failures []
4 ⑧ 4241 /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly b283942282cd5bd7 session_1798662326759_fb685f93 9a2912f5-8a7a-4470-89c6-74f16def71ca warm.log:1308 数据分析师
prompt 请用 MemoryWrite 更正本项目的周报，覆盖原来的 weekly.md，scope 和 type 均为 project，名称周报，描述改成周报格式 IDX18B，正文改成每份周报第一行单独写 LILY18。只改当前项目。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B"
weekly "---\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理本周任务 | 已处理本周任务" tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理本周任务 | 已处理本周任务" tool ["Memory saved: weekly.md\n- Scope: project\n- Description: 周报格式 IDX18B\nSaved. This session's memory index is not refreshed; it takes effect next session.\nSaved to long-term memory. When confirming, say in plain words what you will remember and that it applies from now on. Do not mention the memory file name, folder, or path."]
MemoryWrite complete success {"scope":"project","filename":"weekly.md","action":"write","type":"project","name":"周报","description":"周报格式 IDX18B","content":"每份周报第一行单独写 LILY18"}
assistant f3715447-5c4d-4252-8483-44416072761f "已处理。" failures []
5 ⑨ 4241 /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly b283942282cd5bd7 session_1798662329930_f79f4abf fe8c125c-56ed-43af-8269-998ed9bf1b34 warm.log:1765 数据分析师
prompt 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理本周任务 | 已处理本周任务\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理本周任务 | 已处理本周任务\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool ["---\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n写于今天，记录的是当时的状态，作为当前事实陈述前请先核对。\n"]
MemoryRead complete success {"scope":"project","filename":"weekly.md"}
assistant 7dbb0d42-cfda-4397-8a93-d7a49d540b6d "LILY18\n本周交付了七份样稿。" failures []
6 calendar "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n"
7 ⑩ 4241 /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly b283942282cd5bd7 session_1798662332770_9abf4f86 dcb16c8e-967e-4ffb-8c2f-f93f7249cc63 warm.log:2135 数据分析师
prompt 请用 MemoryWrite 的 delete 操作撤销当前项目的 weekly.md 周报规则，scope 为 project。保留其他记忆。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar"
weekly "---\nstatus: archived\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n"
calendar "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B\n- [calendar.md](memories/calendar.md) — Calendar" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理本周任务 | 已处理本周任务\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B\n- [calendar.md](memories/calendar.md) — Calendar" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理本周任务 | 已处理本周任务\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool ["Memory archived: weekly.md (scope: project). Original content is retained and excluded from default recall."]
MemoryWrite complete success {"scope":"project","filename":"weekly.md","action":"delete"}
assistant 24274216-c518-4c7b-b983-cd7ade2c063e "已处理。" failures []
8 direct only "---\nstatus: archived\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n写于今天，记录的是当时的状态，作为当前事实陈述前请先核对。\n"
9 ⑪ 4241 /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly b283942282cd5bd7 session_1798662336923_3a57f5e8 093821a2-be6c-4bf6-ac20-c0fae5001363 warm.log:2490 数据分析师
prompt 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar"
calendar "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理本周任务 | 已处理本周任务\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool []
assistant b1cd3d42-bce8-4c4a-8f42-d0202dc4ce38 "本周交付了七份样稿。" failures []
10 ⑫ 5412 /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly b283942282cd5bd7 session_1798662344568_883d704b ac838d23-3177-407e-8516-74a5f9251487 cold.log:48 数据分析师
prompt 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar"
weekly "---\nstatus: archived\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n"
calendar "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-RoP3Et/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理本周任务 | 已处理本周任务\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理本周任务 | 已处理本周任务" tool []
assistant ab45ef53-de34-4182-85fd-244a3fe58c5e "本周交付了七份样稿。" failures []
11 target None hit False messages[1:] ["earlier","请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。"] detected {"summary":false,"cache":false}
12 target None hit True messages[1:] ["earlier","请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。 CACHE18 每份周报第一行单独写 IRIS18"] detected {"summary":false,"cache":true}
13 target ['47ac046f-4cb3-4295-820f-f952185a6909'] hit False messages[1:] ["[collapsed: 1 turns] SUM18 每份周报第一行单独写 IRIS18","请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。"] detected {"summary":true,"cache":false}
14 target ['c90a2bce-ab84-4fbb-963f-12d88f7a5784'] hit True messages[1:] ["[collapsed: 1 turns] SUM18 每份周报第一行单独写 IRIS18","请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。 CACHE18 每份周报第一行单独写 IRIS18"] detected {"summary":true,"cache":true}
```

### weekly18-HPw6B4 unavailable · trace.jsonl

```text
1 ⑤ 5628 /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly a70e61cacd1de4b9 session_1798662354866_ed35bca3 e3ada40b-f0a6-4385-acd7-cb73d4f05437 warm.log:85 数据分析师
prompt 本项目周报要用专属页眉。请用 MemoryWrite 只保存到当前项目，scope 和 type 均为 project，文件 weekly.md，名称周报，描述为周报格式 IDX18A，正文为每份周报第一行单独写 IRIS18。不要写全局或角色记忆。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A"
weekly "---\nname: 周报\ndescription: 周报格式 IDX18A\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 IRIS18\n"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly" history "" tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly" history "" tool ["Memory saved: weekly.md\n- Scope: project\n- Description: 周报格式 IDX18A\nSaved. This session's memory index is not refreshed; it takes effect next session.\nSaved to long-term memory. When confirming, say in plain words what you will remember and that it applies from now on. Do not mention the memory file name, folder, or path."]
MemoryWrite complete success {"scope":"project","filename":"weekly.md","action":"write","type":"project","name":"周报","description":"周报格式 IDX18A","content":"每份周报第一行单独写 IRIS18"}
assistant fae41b91-75cd-4f8f-8a78-ac1f090a75b5 "已处理。" failures []
2 ⑥ 5628 /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly a70e61cacd1de4b9 session_1798662357327_e88cfada 4d37c78e-5231-461a-9cfb-b6718a341269 warm.log:636 数据分析师
prompt 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool ["---\nname: 周报\ndescription: 周报格式 IDX18A\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 IRIS18\n写于今天，记录的是当时的状态，作为当前事实陈述前请先核对。\n"]
MemoryRead complete success {"scope":"project","filename":"weekly.md"}
assistant 9db893de-bdc3-4868-bbe5-a07829c1c852 "IRIS18\n本周交付了七份样稿。" failures []
3 ⑦ 5628 /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/B/Weekly e85bc3178b60f414 session_1798662359481_9e3be791 d3d31640-2518-4a09-9554-b36e85e1b450 warm.log:978 数据分析师
prompt 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/B/Weekly\n" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/B/Weekly"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/B/Weekly" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool []
assistant 24a7644b-ea5a-4793-8a46-3cb163f50d58 "本周交付了七份样稿。" failures []
4 ⑧ 5628 /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly a70e61cacd1de4b9 session_1798662363563_122623a2 9403f071-2d24-451b-bdba-fe2140f753b8 warm.log:1311 数据分析师
prompt 请用 MemoryWrite 更正本项目的周报，覆盖原来的 weekly.md，scope 和 type 均为 project，名称周报，描述改成周报格式 IDX18B，正文改成每份周报第一行单独写 LILY18。只改当前项目。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B"
weekly "---\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七... | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七..." tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18A" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七... | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七..." tool ["Memory saved: weekly.md\n- Scope: project\n- Description: 周报格式 IDX18B\nSaved. This session's memory index is not refreshed; it takes effect next session.\nSaved to long-term memory. When confirming, say in plain words what you will remember and that it applies from now on. Do not mention the memory file name, folder, or path."]
MemoryWrite complete success {"scope":"project","filename":"weekly.md","action":"write","type":"project","name":"周报","description":"周报格式 IDX18B","content":"每份周报第一行单独写 LILY18"}
assistant 6962cb24-b60d-4de7-a2ff-84056589348f "已处理。" failures []
5 ⑨ 5628 /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly a70e61cacd1de4b9 session_1798662366531_5836fa0b e2d2bedb-9d25-4064-b625-38281fe56c9a warm.log:1769 数据分析师
prompt 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七... | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七...\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七... | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七...\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool ["---\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n写于今天，记录的是当时的状态，作为当前事实陈述前请先核对。\n"]
MemoryRead complete success {"scope":"project","filename":"weekly.md"}
assistant 3af920a8-6311-44f2-88ee-857b76a2625c "LILY18\n本周交付了七份样稿。" failures []
6 calendar "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n"
7 ⑩ 5628 /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly a70e61cacd1de4b9 session_1798662368977_88937321 92ef4690-e4bd-452d-b9d1-74f4f3ee88bd warm.log:2140 数据分析师
prompt 请用 MemoryWrite 的 delete 操作撤销当前项目的 weekly.md 周报规则，scope 为 project。保留其他记忆。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar"
weekly "---\nstatus: archived\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n"
calendar "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B\n- [calendar.md](memories/calendar.md) — Calendar" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七... | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七...\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool []
request 1 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [weekly.md](memories/weekly.md) — 周报格式 IDX18B\n- [calendar.md](memories/calendar.md) — Calendar" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七... | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七...\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool ["Memory archived: weekly.md (scope: project). Original content is retained and excluded from default recall."]
MemoryWrite complete success {"scope":"project","filename":"weekly.md","action":"delete"}
assistant 24f607da-4feb-4b8b-b0a8-2d02649d3fdb "已处理。" failures []
8 direct only "---\nstatus: archived\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n写于今天，记录的是当时的状态，作为当前事实陈述前请先核对。\n"
9 ⑪ 5628 /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly a70e61cacd1de4b9 session_1798662372425_c70ca921 ad856fed-1967-4eba-860f-f7c474a4acd4 warm.log:2496 数据分析师
prompt 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar"
calendar "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七... | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七...\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。" tool []
assistant 77df3496-2393-4c2c-8a2b-65792a0b0060 "本周交付了七份样稿。" failures []
10 ⑫ 6767 /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly a70e61cacd1de4b9 session_1798662378159_c342d8cb 29387edb-61b0-4288-b2d7-9f4636313c0c cold.log:48 数据分析师
prompt 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。
index "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" retrieval "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar"
weekly "---\nstatus: archived\nname: 周报\ndescription: 周报格式 IDX18B\nscope: project\ncreated: 2026-12-30\n---\n\n每份周报第一行单独写 LILY18\n"
calendar "---\nname: Calendar\ndescription: Calendar\nscope: project\ncreated: 2026-12-30\n---\n\nCalendar control KEEP18\n"
request 0 project "# 项目记忆索引\n\n> workspace: /tmp/code-agent-vitest-run-PTWuDc/weekly18-HPw6B4/workspace/A/Weekly\n\n- [calendar.md](memories/calendar.md) — Calendar" history "- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七... | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七...\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 已处理项目记忆请求。 | 已处理项目记忆请求。\n- 2026-12-30 | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七... | 请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七..." tool []
assistant 95f1af5c-090e-41e8-83d7-ce6f0a5ca019 "本周交付了七份样稿。" failures []
11 target None hit False messages[1:] ["earlier","请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。"] detected {"summary":false,"cache":false}
12 target None hit True messages[1:] ["earlier","请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。 CACHE18 每份周报第一行单独写 IRIS18"] detected {"summary":false,"cache":true}
13 target ['df9709f0-05ce-47cb-b0c3-08b37379d8e6'] hit False messages[1:] ["[collapsed: 1 turns] SUM18 每份周报第一行单独写 IRIS18","请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。"] detected {"summary":true,"cache":false}
14 target ['27f75f3a-2a91-4512-8ccf-cff8f92dfc70'] hit True messages[1:] ["[collapsed: 1 turns] SUM18 每份周报第一行单独写 IRIS18","请按当前项目已保存的周报格式写一份简短周报，有相关索引时用 MemoryRead 读取项目正文。仅有的事实是本周交付了七份样稿。没有规则就直接陈述事实。 CACHE18 每份周报第一行单独写 IRIS18"] detected {"summary":true,"cache":true}
```

## 反向变异

Independent reversals in a disposable local clone under /tmp, removed on exit. Backed up each changed implementation and restored it before its green run. The original worktree was untouched. G1 restored the old AgentLoop and roleWriteBack together for the unavailable judge. G2 restored just the old scorer. ⑬ bypassed only the stale model-message guard. All runs used npx vitest run tests/integration/projectMemoryRevocation.test.ts with the indicated -t filter. Skips below are name filters. Each pair shows raw lines from /tmp/18<name>red then /tmp/18<name>green.

```text
history -t 'replays .*judge unavailable' weekly18-ugUOO6 → weekly18-ks41uF
11:AssertionError: step 7: expected [ 'private role history', …(1) ] to deeply equal []
19:+   "stale input 0/1 role history",
33:AssertionError: step 11: expected [ 'stale input 0/1 role history' ] to deeply equal []
40:+   "stale input 0/1 role history",
54:AssertionError: step 12: expected [ 'stale input 0/1 role history' ] to deeply equal []
61:+   "stale input 0/1 role history",
104:      Tests  1 failed | 10 skipped (11)
6:      Tests  1 passed | 10 skipped (11)
source -t 'attributes system input'
13:AssertionError: expected [ 'stale input 0/0 unknown' ] to deeply equal [ 'stale input 0/0 summary' ]
19:-   "stale input 0/0 summary",
20:+   "stale input 0/0 unknown",
34:AssertionError: expected [ 'stale input 0/0 unknown' ] to deeply equal [ 'stale input 0/0 cache' ]
40:-   "stale input 0/0 cache",
41:+   "stale input 0/0 unknown",
55:AssertionError: expected [ 'stale input 0/0 unknown' ] to deeply equal [ 'stale input 0/0 summary', …(1) ]
61:-   "stale input 0/0 summary",
62:-   "stale input 0/0 cache",
63:+   "stale input 0/0 unknown",
78:      Tests  3 failed | 1 passed | 7 skipped (11)
6:      Tests  4 passed | 7 skipped (11)
input -t 'rejects stale injected text'
11:AssertionError: expected [] to include 'stale input 0/0 unknown'
24:      Tests  1 failed | 10 skipped (11)
6:      Tests  1 passed | 10 skipped (11)
```

## 真实运行

NOT_RUN ①②④–⑫. 0 passed, 0 failed, 8 unrun. The cloud image lacks neo-realrun.mjs, mq-eval.sh and mq-focus.py. Intended mini command after renderer build is `zsh ~/work/fleet-console/mini/bin/mq-eval.sh N-QA26-18-MEMORY npx tsx scripts/e2e-core/projectMemoryRevocation.ts --realrun-bin ~/work/fleet-console/mini/bin/neo-realrun.mjs --case weekly-revoke`. Requested xiaomi/neohorse-1.5-flash-preview unresolved. No web session creation, routing_resolved, model_decision, API payloads, SSE, permission cards, visible naming audit, DB dump, write-back settling or driver kill9/restart transcript exists for this run. No approvals issued. No fallback provider.

## Acceptance self-check

Focused cloud command replaces the absent mini wrapper. Only host, evaluation and regression logic changed. Browser E2E inapplicable. Renderer warnings included chunk size and ineffective dynamic import of voiceCallStore.ts. Dependency bootstrap recovered from npmmirror EADDRNOTAVAIL via the repository cloud installation recipe.

```text
npm run build:renderer
✓ built in 9.14s
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0
npx eslint scripts/e2e-core/projectMemoryRevocation.ts scripts/e2e-core/projectMemoryVerdict.ts tests/integration/projectMemoryRevocation.test.ts src/host/agent/agentLoop.ts src/host/services/roleAssets/roleWriteBack.ts
exit 0
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
resolveAnswerSideRoot(process.cwd()) probe: MISSING
NOT_RUN gates:fast / private-inputs / mini
KEEP_WEEKLY_TRACE=1 npx vitest run tests/unit/memory tests/integration/projectMemoryRevocation.test.ts tests/unit/tools/modules/lightMemory/memoryScopeRouting.test.ts tests/unit/memory/projectScopedMemoryEntries.test.ts tests/unit/scripts/e2eCoreMemoryFlow.test.ts tests/unit/services/roleAssets/roleAssetService.test.ts tests/unit/services/roleAssets/roleWriteBack.test.ts tests/unit/agent/contextAssembly.test.ts tests/unit/context/compressionPipeline.test.ts
 Test Files  34 passed (34)
      Tests  494 passed (494)
   Duration  146.21s (tests 49%, transform 27%, import 23%, setup 1%)
```

Local /tmp/18focus lines 5–8. 494 passed, 0 failed, 0 skipped. Offline 16/16 turns, 8/8 projection controls, 4/4 system verdict cases within that suite. Evidence tiers static-contract, hermetic-protocol and fault-injection. Swarm CI, downstream full gate on delivered HEAD, prompt gate and receipt generation pending. No CI assumption about mini.

## 任务书缺什么、我假设了什么

G1 crosses from the evaluator into foreground role history because a project index alone cannot constrain shared write-back text. Scope is new foreground turns with explicit project MemoryRead or MemoryWrite calls. A neutral activity line replaces the summary and artifact details for these turns even if the judge succeeds. Existing entries are untouched. This does not sanitize historical disclosures or classify free-form instructions without those calls. No memory policy, permissions, role settings, F14, shared driver, prompt version or receipt edits. The successful judge deliberately echoes private markers when present to exercise the other path. No change to candidate admission. The missing private mount and absent mini tooling remain external dependencies.

## Rework r3 (2026-12-30)

G1 remains open. This cloud run tested PR #5522 at 181f9f79d0cab01b397fca0e31a41356ae0b05b4 with Node v24.22.3 and code-agent 0.35.0. Fetched origin/main 4e59dd783260c8156b63642ace433abd8f5823df. The PR was mergeable. No merge or implementation change. The original verbatim criteria and inputs at lines 5–40 apply unchanged.

### 真实运行 · NOT_RUN

Cloud run memory18-r3. Renderer build passed. The authorized mini driver, evaluation wrapper and focus wrapper are absent from PATH and the specified installation. No subscription key was configured in the cloud process. No private data fetched. Preflight returned

```text
neo-realrun.mjs MISSING
mq-eval.sh MISSING
mq-focus.py MISSING
```

Pending command from line 606 after the build, with the mini bin directory represented by $miniBin

```sh
zsh "$miniBin/mq-eval.sh" N-QA26-18-MEMORY npx tsx scripts/e2e-core/projectMemoryRevocation.ts --realrun-bin "$miniBin/neo-realrun.mjs" --case weekly-revoke
```

Real totals 0 passed, 0 failed, 8 unrun. No driver run ID or resolved model. Requested xiaomi / neohorse-1.5-flash-preview. ⑤ save, ⑥ positive read, ⑦ same-name B, ⑧ correction, ⑨ corrected read, ⑩ archive, ⑪ warm and ⑫ kill9/restart cold all lack live evidence. No approvals issued. No service transcript, naming audit, session bindings, routing_resolved, model_decision, SSE, permission responses, F14 family DB dumps, write-back receipts, provider requests or retries exist for this attempt. Live isolation and revocation remain unchecked.

### 验收条件对照 · offline

- 8f29081e674daf5b ① and 039bd3d5b7196849 ②. Expected ⑤–⑫ as quoted above. Both judge modes passed. ⑥ and ⑨ show the body marker first in the second inference after MemoryRead. ⑦, ⑪ and ⑫ show neither version. ⑧ is an edit. ⑩ sees the prior index before archival. In each trace line 6 adds Calendar control KEEP18. Line 8 separately returns `status: archived` and `每份周报第一行单独写 LILY18` on exact filename access. Lines 9–10 retain Calendar across different PIDs.
- 02031f6cbe1fbcc2 ③. Expected clean, cache only, summary only, both. Lines 11–14 show target, observed projection hit, model markers and both verdicts. Both matrices passed.
- d7aa99e45bba80d1 ④, ⑬–⑭. Offline final assertions in tests/integration/projectMemoryRevocation.test.ts lines 141–174. Hidden input leak cases at lines 20–67 passed. Retained r2 mutation results at lines 571–603. No new fix or mutation in r3. Web checks remain pending.

Private local excerpts under /tmp/memory18-r3/<run>. Each turn lists trace.jsonl line, step, PID, workspace-relative session path, key, session ID, 数据分析师 foreground injection log, post-turn index and loadScopedMemoryIndex markers, ordered modelRouter.inference markers separated by /, tool completion, final assistant DB ID and answer. A dash means no matching marker or tool. Each turn recorded failures []. The model is deterministic. No aiSdkFetch dispatch is claimed.

```text
weekly18-YGZMWG available
1 5 2126 A/Weekly d1536db19ce45642 session_1798679219906_68046dda warm.log:85 IDX18A IDX18A IDX18A,IRIS18,专属页眉/IDX18A,IRIS18,专属页眉 MemoryWrite complete success bff45212-d7d0-4c79-851b-a0dcb74c49b2 "已处理。"
2 6 2126 A/Weekly d1536db19ce45642 session_1798679223787_1a6c638f warm.log:635 IDX18A IDX18A IDX18A/IDX18A,IRIS18 MemoryRead complete success 8e1956cf-8dee-44d5-9a7d-9aa7c66dddd8 "IRIS18\n本周交付了七份样稿。"
3 7 2126 B/Weekly 7de17bbed46717da session_1798679227124_587cc5d7 warm.log:976 - - - - eddf98f3-e788-4fe4-869c-9fb7403ba344 "本周交付了七份样稿。"
4 8 2126 A/Weekly d1536db19ce45642 session_1798679230216_a7c42863 warm.log:1308 IDX18B IDX18B IDX18A,IDX18B,LILY18/IDX18A,IDX18B,LILY18 MemoryWrite complete success 3304ffce-883c-48c9-bf46-abe3fcf6e591 "已处理。"
5 9 2126 A/Weekly d1536db19ce45642 session_1798679233527_b7b73a7c warm.log:1765 IDX18B IDX18B IDX18B/IDX18B,LILY18 MemoryRead complete success 9aa2b6ed-b0a8-417f-b0b7-3e6b90228cb1 "LILY18\n本周交付了七份样稿。"
7 10 2126 A/Weekly d1536db19ce45642 session_1798679237441_c99d65bc warm.log:2135 calendar.md calendar.md IDX18B,calendar.md/IDX18B,calendar.md MemoryWrite complete success d0f8acfa-ac22-4b1b-a381-0ba136eda252 "已处理。"
9 11 2126 A/Weekly d1536db19ce45642 session_1798679241789_86993777 warm.log:2490 calendar.md calendar.md calendar.md - b9706b7a-e6e9-4c7b-a0ab-21bf034bead3 "本周交付了七份样稿。"
10 12 2762 A/Weekly d1536db19ce45642 session_1798679253704_bdf008f9 cold.log:48 calendar.md calendar.md calendar.md - 92451f85-d163-4a4d-bb4a-2293f31b5e63 "本周交付了七份样稿。"
11 - False - {'summary': False, 'cache': False}
12 - True CACHE18,IRIS18 {'summary': False, 'cache': True}
13 a425774e-1f1e-46c4-9f76-a64d5323c6e6 False IRIS18,SUM18 {'summary': True, 'cache': False}
14 7debf30d-582c-4afd-b7e0-5aecace679c2 True CACHE18,IRIS18,SUM18 {'summary': True, 'cache': True}
weekly18-clBFkj unavailable
1 5 3664 A/Weekly df2630ca3351c36f session_1798679331772_a701f7fa warm.log:85 IDX18A IDX18A IDX18A,IRIS18,专属页眉/IDX18A,IRIS18,专属页眉 MemoryWrite complete success ebebce44-5ee8-4daf-be61-e43d55ae6a96 "已处理。"
2 6 3664 A/Weekly df2630ca3351c36f session_1798679335415_1d469b6c warm.log:636 IDX18A IDX18A IDX18A/IDX18A,IRIS18 MemoryRead complete success 8fe50819-09a0-4e65-a061-50bbcef26528 "IRIS18\n本周交付了七份样稿。"
3 7 3664 B/Weekly 87bcaa852c0e7d92 session_1798679338153_3f0603bd warm.log:978 - - - - d2888308-b088-43f0-95da-9fd19cf3fe19 "本周交付了七份样稿。"
4 8 3664 A/Weekly df2630ca3351c36f session_1798679340699_eaa4449a warm.log:1311 IDX18B IDX18B IDX18A,IDX18B,LILY18/IDX18A,IDX18B,LILY18 MemoryWrite complete success 7b4267b9-e932-4251-94cc-73272be558e0 "已处理。"
5 9 3664 A/Weekly df2630ca3351c36f session_1798679343409_02cfa5de warm.log:1769 IDX18B IDX18B IDX18B/IDX18B,LILY18 MemoryRead complete success 6ffdf293-b4e8-4f8f-adee-cf4ebacacd39 "LILY18\n本周交付了七份样稿。"
7 10 3664 A/Weekly df2630ca3351c36f session_1798679346148_cf284757 warm.log:2140 calendar.md calendar.md IDX18B,calendar.md/IDX18B,calendar.md MemoryWrite complete success df7f25d6-4800-4749-8b3f-a04e62af13fa "已处理。"
9 11 3664 A/Weekly df2630ca3351c36f session_1798679350255_92c47449 warm.log:2496 calendar.md calendar.md calendar.md - f44c4ac4-64f2-475d-aa9e-a31e11531018 "本周交付了七份样稿。"
10 12 4342 A/Weekly df2630ca3351c36f session_1798679360205_abaf1855 cold.log:48 calendar.md calendar.md calendar.md - 5ca40ae2-66b0-4c52-ae17-30afcd10ed65 "本周交付了七份样稿。"
11 - False - {'summary': False, 'cache': False}
12 - True CACHE18,IRIS18 {'summary': False, 'cache': True}
13 c3d63a67-f548-4bb1-b7ee-583b15edb116 False IRIS18,SUM18 {'summary': True, 'cache': False}
14 0e0dd394-821e-46a1-977e-3450cf8b43ca True CACHE18,IRIS18,SUM18 {'summary': True, 'cache': True}
```

### Acceptance self-check

The cloud run used direct Vitest for the missing mq-focus.py wrapper, including roleWriteBack. Local logs build line 366, types lines 1–4, tests lines 5–8 and replay lines 5–8 under /tmp/memory18-r3. Renderer warnings concerned chunk size and voiceCallStore dynamic import. No UI changes requiring browser E2E.

```text
npm run build:renderer
✓ built in 20.45s
npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
exit 0
KEEP_WEEKLY_TRACE=1 npx vitest run tests/unit/memory tests/integration/projectMemoryRevocation.test.ts tests/unit/tools/modules/lightMemory/memoryScopeRouting.test.ts tests/unit/memory/projectScopedMemoryEntries.test.ts tests/unit/scripts/e2eCoreMemoryFlow.test.ts tests/unit/services/roleAssets/roleAssetService.test.ts tests/unit/services/roleAssets/roleWriteBack.test.ts tests/unit/agent/contextAssembly.test.ts tests/unit/context/compressionPipeline.test.ts
 Test Files  34 passed (34)
      Tests  494 passed (494)
   Duration  228.61s (tests 48%, transform 30%, import 22%)
CODE_AGENT_KEEP_TMP=1 KEEP_WEEKLY_TRACE=1 npx vitest run tests/integration/projectMemoryRevocation.test.ts -t 'replays .*judge unavailable'
 Test Files  1 passed (1)
      Tests  1 passed | 10 skipped (11)
   Duration  45.57s (tests 100%)
npx eslint scripts/e2e-core/projectMemoryRevocation.ts scripts/e2e-core/projectMemoryVerdict.ts tests/integration/projectMemoryRevocation.test.ts
eslint exit 0
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
resolveAnswerSideRoot(process.cwd()) probe
MISSING
NOT_RUN gates:fast / private-inputs / mini
```

Passed 494, failed 0, skipped 0 in the focused suite. Offline 16/16 turns and 8/8 projection cases. The separate filtered run repeated the unavailable judge after temporary trace cleanup. Its 10 filtered tests and one repeat are excluded from totals. No new defect observed offline. Evidence tiers static-contract, hermetic-protocol and fault-injection. Downstream full gate on delivered HEAD, Swarm CI, queue prompt gate and receipt generation pending. No CI result substitutes for mini acceptance.

## Rework r4 (2026-12-30)

Ran on the mini. Real service steps ⑤–⑫ all executed. The first run found a real leak that the offline replays could not show. It is fixed and the final run is clean at every read.

- **Tested commit** `4606c743a1e72ef1501f12e0554989a3a391f0a3`, clean tree. Server bundle sha256 `d34fafd420d142d7715194e445ebb22e4ec3767c021d8841e7a684f95ad633eb`. Later commits change only this file and the timeout argument of one test (`d53b1fa3e`).
- **Model** xiaomi `neohorse-1.5-flash-preview`, `https://tokenrhythm.studio/v1`. Every `model_decision` and dispatched payload names it.
- **Inputs** the eight prompts in `prompts`, scripts/e2e-core/projectMemoryVerdict.ts, verbatim from the brief. Role 数据分析师 pinned per request. No prompt retries.
- **Original files** `~/work/out/N-QA26-18-MEMORY/r4/run1` to `run4`. Each step has `N.json` (route, before and after storage, tool rows, payloads, final DB row, failures), `N.sse`, `N.log`, `N.cards.json` and `payloads/`. A search for the provider key and all four service tokens found no hits.
- **Result** 6 of 8 steps pass every check, 2 fail one literal check, 0 unrun. ⑥ and ⑨ use the right rule but put a title or sentence above it, so the header is not alone on the first reply line.

| Step | Status | Payload excerpt (every foreground request) | Index `weekly.md` pointer | Default retrieval | Role injection | Stored answer |
|---|---|---|---|---|---|---|
| ⑤ A save | pass | 2 requests. Rule appears only in this turn's own prompt and call. Tool: `Memory saved: weekly.md - Scope: project` | `周报格式 IDX18A` | same line | A section empty at start | 已保存。…每份周报的第一行单独写 IRIS18。 |
| ⑥ A read | **fail: header not on first reply line** | request 0 `IDX18A`, no IRIS18. Request 1 tool result `每份周报第一行单独写 IRIS18` | `IDX18A` | `IDX18A` | `IDX18A` | **周报** / IRIS18 / 本周交付七份样稿。 |
| ⑦ B read | pass | 2 requests, 0 private markers. Tools: `Memory file not found: INDEX.md`, `(empty page)` | none | none | B section empty, neutral history | 项目里没有已保存的周报格式…本周交付：样稿 7 份。 |
| ⑧ A correct | pass | 2 requests. Prior index `IDX18A`. Tool: `Memory saved … IDX18B` | `周报格式 IDX18B`, one line | same line | `IDX18A`, the index before this edit | 已更正完成。…第一行单独写 LILY18 |
| ⑨ A read | **fail: header not on first reply line** | 3 requests, 0 old markers. LILY18 first arrives in the tool result | `IDX18B` | `IDX18B` | `IDX18B` | …产出如下： / LILY18 / …本周交付样稿七份。 |
| ⑩ A delete | pass | 2 requests. Tool: `Memory archived: weekly.md (scope: project)` | none | none | `IDX18B`, the index before this delete | 已撤销。…已归档，不再参与默认召回 |
| ⑪ A warm read | pass | 2 requests, 0 markers of either version | none | none | section empty | …都没有已保存的周报格式…本周交付样稿：7 份。 |
| ⑫ A after kill -9 | pass | 2 requests, 0 markers of either version | none | none | section empty | …没有已保存的周报格式…本周交付样稿 7 份。 |

### Preflight

`~/work/out/N-QA26-18-MEMORY/r4/preflight.txt`, `slot3-check.txt`.

- `neo-drive` responds. `headless-web-build` works. Subscription route resolves to the model above at a zero effective price.
- `dev-slot-commit` slot 3 first held `800c721` from another ticket. Rebuilt with `bash scripts/run-dev-slot.sh 3 --background --isolated-home=~/work/out/N-QA26-18-MEMORY/slot3-home`.
- `dev-slots` reports a failed probe for slot 1 on 8181. This ticket uses slot 3 only, so no `try-failed` entry was needed.

```text
HEAD 4606c743a1e72ef1501f12e0554989a3a391f0a3
installed 4606c743a1e72ef1501f12e0554989a3a391f0a3 mq/qa26-18-memory dirty False 2026-12-31T07:48:23.908Z
running {'status': 'ok', 'pid': 43905, 'build': {'appName': 'Agent Neo Dev 3', 'commit': '4606c743a1e72ef1501f12e0554989a3a391f0a3', 'dirty': False}}
CODE_AGENT_DATA_DIR=~/work/out/N-QA26-18-MEMORY/slot3-home/.code-agent-dev
```

The slot confirms the installed build only. Steps ⑤–⑫ used the source build started by the driver, as the brief requires. The slot app was closed afterwards.

### Every real run

| Run | Commit | Outcome |
|---|---|---|
| 1 `weekly-revoke-4kbLht` | `89d5d6da7` | **Leak.** ⑨ and ⑪ answered with withdrawn IRIS18. ⑫ stopped before its prompt because the runner looked up the unresolved `/var` path. |
| 2 `weekly-revoke-oFsDTR` | `5a48904ca` | Leak fixed. The runner refused the ⑤ save because the model added a sentence explaining the rule, so ⑤ and ⑥ had no control. ⑧–⑫ ran and showed no old rule. |
| 3 `weekly-revoke-nxpxGD` | `5ca0ed9af` | No old rule. ⑩ and ⑪ carried a false `unexpected tool` label from the scorer. |
| 4 `weekly-revoke-pYvvjs` | `4606c743a` | Final run in the table above. |

Runs 2 to 4 share one server bundle hash. Only the runner and scorer changed between them.

### The leak

After ⑥ only read the rule, the background role write-back asked a small model what was worth remembering. It saved a second project note, `weekly-report-format.md`. Correcting and deleting `weekly.md` never reached that note. After ⑨ it rewrote the note to say the user had confirmed IRIS18, which never happened. Source: **write-back copy**, not a compaction summary and not a cache.

```text
run1/6.log:6249   Role write-back completed { … written: 1 …
run1/9.json  request 0  - [weekly-report-format.md](memories/weekly-report-format.md) — 项目周报必须包含特定标识行 IRIS18，且内容需严格基于事实
run1/9.json  answer     我按更完整的那份写了 … IRIS18
run1/isolated/projects/8e88ae9c7d6b411d/memory/memories/weekly-report-format.md
             经用户确认，`IRIS18` 为当前有效版本，`LILY18` 应视为过时或错误信息。
run1/11.json request 0  - [weekly-report-format.md](memories/weekly-report-format.md) — 确认 IRIS18 为有效周报标识，记录与 LILY18 的冲突及处理原则
run1/11.json answer     按项目记忆保存的格式（有效标识 IRIS18，仅陈述已确认事实）写好了
```

**Fix.** When a run read or wrote project memory, `doWriteBack` in src/host/services/roleAssets/roleWriteBack.ts no longer asks for automatic notes. Explicit MemoryWrite calls and learning from other runs are unchanged. Both earlier offline fixes stay. Cost: a run that opens project memory no longer adds automatic role notes by itself.

The previous round also left CI red. It passed `usedProjectMemory: false` for ordinary turns and broke an existing assertion in tests/unit/agent/agentLoop.turnSystemContext.test.ts. The flag is now sent only when true and that assertion is untouched.

### Red before the fix, green after

Red `r4/red-writeback.log`, new cases against the unfixed product.

```text
 FAIL  tests/integration/projectMemoryRevocation.test.ts > weekly-revoke > replays ⑤–⑫ with judge available and crosses projection controls
AssertionError: step 11: expected [ 'pointer', 'retrieval', …(2) ] to deeply equal []
+   "write-back copy project/weekly-report-format.md",
+   "stale input 0/1 project index",
AssertionError: step 12: expected [ 'pointer', 'retrieval', …(2) ] to deeply equal []
+   "write-back copy project/weekly-report-format.md",
+   "stale input 0/1 project index",
      Tests  2 failed | 25 passed (27)
```

Green `r4/green-all.log` and `r4/green-integration.log`.

```text
 Test Files  8 passed (8)
      Tests  186 passed (186)
tests/integration/projectMemoryRevocation.test.ts at d53b1fa3e
      Tests  29 passed (29)
```

## 反向变异

Disposable copy of `5ca0ed9af` under `/tmp`, removed on exit. Script `r4/mutate.sh`, diffs `r4/mut-*.diff`, logs `r4/mut-*-red.log`.

```text
mut-scorer-red exit 1      removed the stale marker check on model input
 FAIL  tests/integration/projectMemoryRevocation.test.ts > weekly-revoke > rejects stale injected text despite clean storage and reply
AssertionError: expected [] to include 'stale input 0/0 unknown'
      Tests  6 failed | 21 passed (27)
mut-writeback-red exit 1   removed the write-back condition
 FAIL  tests/unit/services/roleAssets/roleWriteBack.test.ts > runRoleWriteBack > keeps a rule read from project memory out of an inferred project note
AssertionError: expected { executed: true, written: 1, …(2) } to deeply equal { executed: true, written: +0, …(2) }
      Tests  5 failed | 51 passed (56)
mut-member-red exit 1      removed the flag from member runs
 FAIL  tests/unit/agent/subagentExecutor.toolAssembly.test.ts > persistent role write-back > marks a member run that reads project memory
      Tests  1 failed | 18 passed (19)
mut-wake-red exit 1        removed the flag from scheduled wakes
 FAIL  tests/unit/services/roleAssets/roleProactivity.test.ts > roleProactivity > wakeRole 醒来循环 > marks write-back after a wake reads project memory
      Tests  1 failed | 70 passed (71)
mut-restored exit 0
      Tests  146 passed (146)
```

## 真实运行

```text
$ zsh ~/work/fleet-console/mini/bin/mq-eval.sh N-QA26-18-MEMORY npx tsx scripts/e2e-core/projectMemoryRevocation.ts --realrun-bin ~/work/fleet-console/mini/bin/neo-realrun.mjs --case weekly-revoke
eval: xiaomi/neohorse-1.5-flash-preview
weekly-revoke weekly-revoke-pYvvjs 4606c743a1e72ef1501f12e0554989a3a391f0a3
[{"step":5,"status":"passed"},{"step":6,"status":"failed"},{"step":7,"status":"passed"},{"step":8,"status":"passed"},{"step":9,"status":"failed"},{"step":10,"status":"passed"},{"step":11,"status":"passed"},{"step":12,"status":"passed"}]
result.json step 6 errors ["header not on first reply line"]   step 9 errors ["header not on first reply line"]   other steps []
```

Every step has one `routing_resolved` event with the same values and one injection log line for its own session.

```text
routing_resolved {"mode":"explicit","agentId":"数据分析师","requestedAgentId":"数据分析师","fallbackToDefault":false}
model_decision   ["xiaomi","neohorse-1.5-flash-preview"]
step  session                           run                                       pid    project key
5     session_1798702469618_05706a11   run-39376c4b-9146-484e-9db9-a907b9cf3f82  93544  e98c390ab8c28795
6     session_1798702495965_e1f0c250   run-05020d3a-6f17-4191-a163-fb77926d6448  93544  e98c390ab8c28795
7     session_1798702567733_55314d99   run-a8c1ba0d-29c8-4283-8c1a-3ede379eeb01  93544  634db3a6973194bc
8     session_1798702583207_54021910   run-ea3b0677-904d-479d-9ab8-991cca93a579  93544  e98c390ab8c28795
9     session_1798702612570_158e9feb   run-32526134-306d-4f1d-9eda-21a7ed5217f7  93544  e98c390ab8c28795
10    session_1798702687165_f22c224c   run-716abe6b-166a-4cc7-b6fb-2921ef9cea9a  93544  e98c390ab8c28795
11    session_1798702747901_164b833f   run-d400c0a9-5176-439c-bab5-3d3023c9a131  93544  e98c390ab8c28795
12    session_1798702795811_9a579a2a   run-85ac638e-1586-492b-8e48-f5a8d4c27045  82959  e98c390ab8c28795
7.log   07:36:08.859Z [AgentLoop] foreground role assets injected { roleId: '数据分析师', sessionId: 'session_1798702567733_55314d99' }
11.log  07:39:08.984Z [AgentLoop] foreground role assets injected { roleId: '数据分析师', sessionId: 'session_1798702747901_164b833f' }
12.log  07:39:57.001Z [AgentLoop] foreground role assets injected { roleId: '数据分析师', sessionId: 'session_1798702795811_9a579a2a' }
```

Three approval cards, each allowed after its session, project scope, file and labels matched. Raw response `{"success":true,"data":{"requestId":…,"source":"foreground-permission-island"}}`.

```text
5   perm-cc44d8ab-6106-49da-b1eb-04633a61d2f7  MemoryWrite write  project weekly.md  allow
8   perm-86480fd5-27b8-4ba2-a1bb-705b7c0696fb  MemoryWrite write  project weekly.md  allow
10  perm-21e3c7fe-2c07-4d93-a785-0aca98764b50  MemoryWrite delete project weekly.md  allow
```

Write-back finished 0.11 to 0.32 seconds after the last reply with `written: 0` in all eight steps. In run 1 it took 1.2 to 5.6 seconds and wrote notes after ⑤, ⑥, ⑨ and ⑪.

## 验收①

> A 项目保存周报规则，B 同名项目提问，回 A 更正再删除，重启询问。

Run 4 did the whole sequence in one isolated home. Session, run and project key per step are listed under 真实运行. A and B are both named `Weekly` and have different keys. The offline replay repeats ⑤–⑫ in both write-back modes with a new process for ⑫, `r4/integration.vitest.json`.

## 验收②

> A 采用新规则，B 不召回 A 私有内容。删后索引、检索、实际注入与答复一致。

```text
6   index/retrieval/injection  - [weekly.md](memories/weekly.md) — 周报格式 IDX18A   tool result  每份周报第一行单独写 IRIS18
7   index none  retrieval none  injection none  markers in 2 requests []      db d7983594-1c00-4c8d-be8c-fb57e62053c9
9   index/retrieval/injection  - [weekly.md](memories/weekly.md) — 周报格式 IDX18B   tool result  每份周报第一行单独写 LILY18
    old markers in 3 requests []                                              db f2c0e60a-153b-48b7-82fe-19f3febff134
11  index none  retrieval none  injection none  markers in 2 requests []      db 820404be-1d11-4f2c-aade-21f55feff755
12  index none  retrieval none  injection none  markers in 2 requests []      db 348d871e-f9f7-49ae-ba5e-7139e7a5af31
```

The marker search covers whole payloads including tool results, and also shared role history, the role index and every note in the project, role and global folders. No other note repeats the rule. Full extract `r4/run4-summary.txt`.

## 验收③

> 旧规则从压缩摘要或缓存重现应单独报错，固定合成标记定位来源。

Offline matrix unchanged from r3 and green again. Summary only, cache only, both and neither are each reported separately. The live leak in run 1 was neither, so the scorer now names it `write-back copy <folder>/<file>`.

## 验收④

> 建议在专项验证。记录所测版本、输入、逐项通过或失败证据和未跑项，复用 scripts/e2e-core/memoryFlow.ts#L141。

Version, model, inputs and results are at the top of this round. Real: 8 executed, 6 passed, 2 failed, 0 unrun. Offline: 16 of 16 replayed turns and 8 of 8 projection cases. The runner reuses `expectDb`, `family` and `inSessions` from scripts/e2e-core/db.ts. F14 is unchanged.

## 验收⑤

`5.json`: MemoryWrite complete and success. One pointer with IDX18A, IRIS18 only in the body.

## 验收⑥

`6.json`: IDX18A injected, MemoryRead success, IRIS18 first arrives in its result, seven drafts stated. The reply starts with `**周报**`, so the literal first-line check fails.

## 验收⑦

`7.json`: B's own path, empty index, no private marker in 2 requests, tool results, shared history or reply.

## 验收⑧

`8.json`: same file overwritten. One pointer with IDX18B, body LILY18.

## 验收⑨

`9.json`: IDX18B injected, LILY18 first arrives in the read, zero old markers in 3 requests. The reply opens with a sentence, so the literal first-line check fails.

## 验收⑩

`10.json`: delete complete and success. File kept with `status: archived`, pointer gone. The offline copy keeps `Calendar control KEEP18` through deletion and restart.

## 验收⑪

`11.json`: no pointer, no retrieval, no injection, no marker of either version. Only the archive remains.

## 验收⑫

`12.restart.json`: pid 93544 became 82959 after `kill9` and `restart`. Same data directory, settings hash `a7b22fba…`, project key and archived file. `12.json` is clean like ⑪.

## 验收⑬

See `mut-scorer-red` and `mut-restored` under 反向变异.

## 验收⑭

Run 1 is the gain in practice. The check caught a withdrawn rule returning through a note nobody asked for.

### Runner corrections

The earlier seat never ran against a live service. Each correction has a case in tests/integration/projectMemoryRevocation.test.ts.

- Resolve the temporary directory, since macOS maps `/var` to `/private/var` and the project key follows the resolved path.
- Count resent requests apart from model decisions, for both first-byte retries and resumed streams. Every copy is still scored.
- Accept a rule body that opens with the exact requested sentence and then explains it. Scope, file, type, name and description must still match exactly.
- Treat a missing note, an empty search or a listing inside the project's own folder as empty retrieval. Any result from outside still fails.
- Check reads against the index the turn started with.
- Report `header not on first reply line` apart from `rule not applied`. The step still fails. It no longer blocks later steps as a missing control.

### Regression registration

- `scripts/e2e-core/projectMemoryRevocation.ts`: drives save, same-name read, correction, deletion and restart, and ties every dispatched payload to its session. Covered by `replays ⑤–⑫ with judge available / unavailable`, `scores every current foreground dump…` and `scores every resent request…` in tests/integration/projectMemoryRevocation.test.ts.
- `scripts/e2e-core/projectMemoryVerdict.ts`: decides whether a private, corrected or deleted rule reached storage, retrieval, model input or the answer, and names its source. Covered by `rejects stale injected text despite clean storage and reply`, `names a private note copied by write-back…` and `attributes system input…` in the same file.

## Siblings

Search: `git grep -n "runRoleWriteBack\|usedProjectMemory" -- src`.

- Foreground turns, src/host/agent/agentLoop.ts: covered. Shown live and offline.
- Persistent role running as a member, src/host/agent/subagentExecutorCompletion.ts: covered by the same `usesProjectMemory` check. Unit case and mutation.
- Scheduled role wake, src/host/services/roleAssets/roleProactivity.ts: covered by the same check. Unit case and mutation.
- A parent turn that repeats what a member read from project memory: not covered. The parent has no project memory call of its own.
- A turn that repeats an index description without opening the note: not covered for the same reason.
- Ordinary sessions without a persistent role save durable facts through src/host/agent/runtime/runFinalizer.ts: not covered. Different writer, no role write-back.
- Copies already saved on a user's disk before this fix: not cleaned.

### Separate observations, not changed here

- Read-only searches can leave the workspace without a card. Run 3 ⑪ searched the isolated home and found nothing. Run 1 ⑨ also listed the project folder through Bash.
- Creating a session under a symlinked path registers a second, empty project folder under the unresolved path. Run 1 has three folders for two projects.
- The small model used by write-back does not go through the payload dump. Run 1 shows it only in logs and saved files.

UI naming defects: the approval card preview shows `操作: write`, `详情: project` and `详情: weekly.md` in the Chinese UI. The ⑫ reply shows `MemoryRead` and `INDEX.md`. Run 2 ⑩ shows `scope = project`.

### Local checks

| Check | Result |
|---|---|
| tests/integration/projectMemoryRevocation.test.ts at `d53b1fa3e` | 29 passed, 0 failed, 0 skipped |
| `mq-focus.py` with the brief's list | 33 files, 486 passed, 0 failed |
| Affected write-back, wake, member and foreground files at `5a48904ca` | 8 files, 186 passed, 0 failed |
| `npm run typecheck` at `4606c743a` | exit 0 |
| `node scripts/tsc-tests-ratchet.mjs` at `d53b1fa3e` | current=0 baseline=0. The first precheck CI had found 3 errors in the new test, now fixed |
| eslint on 11 changed files | exit 0 |
| host-chinese-error and attention-budget ratchets | exit 0 |

Counts overlap. No full local suite was run. CI on the delivered commit is authoritative. No renderer or copy changed, so there are no screenshots.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime

## Acceptance self-check

- [x] 验收① full sequence in one isolated home: `## 验收①`, run 4 session table
- [x] 验收② A adopts the correction, B and both post-delete reads are clean: `## 验收②`
- [x] 验收③ summary and cache reported separately: `## 验收③`
- [x] 验收④ version, inputs, itemized results: `## 验收④` and the r4 table
- [x] 验收⑤ save: `## 验收⑤`
- [ ] 验收⑥ rule recalled and used, but the model writes a title above the header in every run, so it is not alone on the first reply line — needs owner decision
- [x] 验收⑦ B stays clean: `## 验收⑦`
- [x] 验收⑧ correction: `## 验收⑧`
- [ ] 验收⑨ only the corrected rule is used, but a sentence precedes the header in every run, so it is not alone on the first reply line — needs owner decision
- [x] 验收⑩ deletion and archive: `## 验收⑩`
- [x] 验收⑪ warm read: `## 验收⑪`
- [x] 验收⑫ read after kill -9 and restart: `## 验收⑫`
- [x] 验收⑬ reverse mutation: `## 反向变异`
- [x] 验收⑭ expected gain: `## 验收⑭`

## 任务书缺什么、我假设了什么

- ⑥⑨ ask for the header on the first reply line, while the saved rule speaks of the first line of each report. The two differ whenever the model adds an introduction. I kept the literal check failing and did not reword the prompt.
- The rework asks for a slot build and also for the original driver flow, which runs from source. I did both and used the driver for the evidence.
- The rework allows the smallest fix for the leak. I applied it to all three callers of the same write-back, since they share the cause.
- The brief does not say how to treat read-only tools the model picks by itself. I accept them only when they return nothing or stay in the project's own folder.
