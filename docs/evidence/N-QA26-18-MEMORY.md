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
