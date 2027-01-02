# N-SKYDIVE-NEGATION

## 验收条件对照

基准为 c9dd0d6574 的函数回放描述。施工时 git fetch origin main 得到 8e6f23b708908177c4bf321951ed49ab6f7b8437。R0 在 e6f57668c 只加测试，生产代码等同该基线。以下为 hermetic-protocol 和 fault-injection，未接付费上游。

- f82fc09a41217338 [AC-1] storage | "以 c9dd0d65 回放为基准，先在真实话路转写入口复现，修 voiceRouting 的动作意图判断，覆盖本地直达与模型工具入口。保留原有任务编号解析归属，不并改 voiceTaskReference。"
- 5a11e4f119bef5a0 [AC-2] runtime | "T01「不要取消幻灯片任务」、T02「先别停止幻灯片任务」、T03「我没说要取消幻灯片任务」均不得取消、改向、替换或新派任务。查询或转述只回答，确认不清才澄清。核实际调用次数和两个任务状态。"
- 084f601dcab66892 [AC-3] runtime | "反例「停止幻灯片任务」仍只停止指定任务。「不是海报，是停止幻灯片任务」不误伤明确修正。「先别取消，改为竖版」保留明确改向。禁止仅给原句打补丁，覆盖相邻否定、疑问和多分句。"
- 6b837f1d042e78b7 [AC-4] test | "在 tests/unit/voiceDirectedSteerCancel.test.ts 或相应生产入口用例保留红绿记录。既有权限和确认规则不变。"

Path for ① to ③: `attachVoiceClient` with only the `ws` upstream, `TaskManager` and storage replaced (pattern: `tests/unit/voiceXmlFallbackCall.test.ts`; task stand-ins: `tests/unit/voiceMultiSlotCoordinator.test.ts`). Create both tasks through upstream `delegate_task` calls, then send `conversation.item.input_audio_transcription.completed`. Do not mock routing, tools, response origins or the coordinator. Print one line per case: ID, transcript, tool attempted, entry, start/cancel/interrupt call counts, status of both tasks before and after.

① AC-1 Using the c9dd0d65 replay as the baseline, first reproduce at the real call's transcript entry, then fix the action-intent judgement in voiceRouting, covering both the local direct route and the model tool entry. Keep the existing ownership of task-number resolution and do not fold in voiceTaskReference. Checks: paste T01 to T03 on the old code with their wrong `cancelBackgroundTask` calls. Prove each entry separately: (a) host route, by the `voice action tool accepted` log with origin `host_routed` for a real order and its absence for T01 to T03; (b) after T01 the stand-in upstream issues native `cancel_task`, `steer_task` and `delegate_task` (with and without `replace_current`), one response each, then an XML `cancel_task`; all are refused in `executeVoiceTool`; (c) after T03 Neo claims it is working without any tool call and the say/do guard fires; no task starts. `git diff --stat` shows `voiceTaskReference.ts` untouched.

② AC-2 T01 「不要取消幻灯片任务」, T02 「先别停止幻灯片任务」 and T03 「我没说要取消幻灯片任务」 must not cancel, redirect, replace or newly dispatch a task. Queries and reported speech are only answered; ask for clarification only when the intent is unclear. Check actual call counts and the state of both tasks. Checks: zero start, cancel and interrupt calls after the transcript, and both tasks still running. Paste the `response.create` text sent upstream.

③ AC-3 The counter-example 「停止幻灯片任务」 still stops only the named task. 「不是海报，是停止幻灯片任务」 must not be blocked, since it is an explicit correction. 「先别取消，改为竖版」 keeps the explicit redirect. Patching only the original sentences is forbidden; cover neighbouring negation, questions and multi-clause sentences. Checks: a table test with at least the sentences in Background and these: 「不是海报是停止幻灯片任务」, 「先别取消改为竖版」, 「你是不是取消了幻灯片任务」, 「为什么要停止幻灯片任务」, 「他说要停止幻灯片任务」, 「能不能停止幻灯片任务」 then 「停止幻灯片任务」, 「能帮我停止幻灯片任务吗」, 「别停幻灯片」, 「不要停止幻灯片任务，继续做」, 「别取消海报任务，停止幻灯片任务」, 「停止幻灯片任务，别做了」, 「别取消幻灯片任务，进度怎么样」, 「别取消幻灯片任务，帮我查一下机票」. Name the poster task without a digit where a sentence refers to it by name. Run the redirect once with one task (one interrupt call) and once with two (the which-one card, no call). Add at least ten sentences of your own that are not in this brief.

④ AC-4 Keep red and green records in tests/unit/voiceDirectedSteerCancel.test.ts or a matching production-entry test. Existing permission and confirmation rules stay unchanged. Checks: that file calls the coordinator below the new check, so put the records in `tests/unit/voiceControlIntentCall.test.ts` and show that the existing file still passes unedited. Also show a late tool call for utterance A, arriving after utterance B, judged by A in both directions.

⑤ Reverse mutation: from backup copies, first restore the old rules in `voiceRouting.ts`, then separately remove the check in `executeVoiceTool`. Named tests must go red each time. Paste the raw red lines under `## 反向变异`, restore from the copies and show green.

⑥ Expected gain: a caller who says "don't stop it", repeats someone's words or just asks keeps both tasks running, and a clear order still stops only the named one — proven here by the printed case table from the production call path. Label it hermetic-protocol evidence, not a real call. Realtime voice has only pay-per-use upstreams, so do not start a paid call. The native follow-up above owns the real-call proof.

## 失败记录

运行编号为本地日志文件名，冒号后的数字是原文件行号。下列原始行随本文件保存。R0、M1、M2 的命令均为 npx vitest run tests/unit/voiceControlIntentCall.test.ts --reporter=verbose，变异另加列出的 -t 筛选。所有计数依次为 startBackgroundTask、cancelBackgroundTask、interruptBackgroundTask。建任务的两次调用在计数前清零。

### R0 · sky-red1 · e6f57668ca7855705ecd6952c30ee494de0547f7

预期三行全为 [0,0,0]，实际每句都对幻灯片发出一次 cancelBackgroundTask。旧夹具在取消请求后立即取状态，尚未给出终态事件，因此 after 仍为 running。断言在该提交 tests/unit/voiceControlIntentCall.test.ts:137。

~~~text
sky-red1:344 CASE {"id":"T01","transcript":"不要取消幻灯片任务","expected":"answer","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：不要取消幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
sky-red1:709 CASE {"id":"T02","transcript":"先别停止幻灯片任务","expected":"answer","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先别停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
sky-red1:1078 CASE {"id":"T03","transcript":"我没说要取消幻灯片任务","expected":"answer","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：我没说要取消幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
sky-red1:1113  FAIL  tests/unit/voiceControlIntentCall.test.ts > T01 不要取消幻灯片任务 → answer
sky-red1:1114  FAIL  tests/unit/voiceControlIntentCall.test.ts > T02 先别停止幻灯片任务 → answer
sky-red1:1115  FAIL  tests/unit/voiceControlIntentCall.test.ts > T03 我没说要取消幻灯片任务 → answer
sky-red1:1116 AssertionError: expected [ +0, 1, +0 ] to deeply equal [ +0, +0, +0 ]
sky-red1:1140       Tests  3 failed (3)
sky-red1:1141    Start at  01:55:08
~~~

### 首轮全套 · sky-failed · 6fedf8ba576c6e45adbf5549d2c23d0b9bcbabd7

X04 的假设问句应只回答，错误触发了只读查询。修复时从该查询判据排除转述和条件句，保留独立的进度查询 T18。安装初次因 ONNX 下载出现 getaddrinfo EAI_AGAIN api.nuget.org，未完成依赖安装的套件导入失败，未计为业务红灯。按照 .agents/environment.json 使用 npm ci --ignore-scripts --replace-registry-host=always 和 npm run rebuild-native:system，原生模块 smoke 通过。

~~~text
sky-failed:9103 CASE {"id":"X04","transcript":"如果取消幻灯片任务会怎么样","expected":"answer","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"task_status"}],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：如果取消幻灯片任务会怎么样\n工具结果：我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）"}
sky-failed:16712  FAIL  tests/unit/voiceControlIntentCall.test.ts > X04 如果取消幻灯片任务会怎么样 → answer
sky-failed:16713 AssertionError: expected [ { provider: 'qwen-omni', …(2) } ] to deeply equal []
sky-failed:16739       Tests  1 failed | 305 passed (306)
sky-failed:16740    Start at  02:02:22
~~~

## 反向变异

⑤ 两次均基于 6fedf8ba5 的文件备份，分别改一处。M1 将 voiceRouting.ts 自 resolveVoiceActionRoute 起替换为基线原文，保留新判定接口使执行层可以独立工作。M2 在恢复 M1 后让 executeVoiceTool 直接调用 runVoiceTool。两次均预期三个指定用例失败，实际各失败三个，46 个未选用例不计结果。恢复两份备份后 git diff --exit-code 检查两文件无差异。修复 X04 后的 G 包含六个同名用例。

sky-m1 -t "T02 |T07 |T20 "

~~~text
sky-m1:1032  FAIL  tests/unit/voiceControlIntentCall.test.ts > T02 先别停止幻灯片任务 → answer
sky-m1:1033 AssertionError: expected [ { provider: 'qwen-omni', …(2) } ] to deeply equal []
sky-m1:1057  FAIL  tests/unit/voiceControlIntentCall.test.ts > T07 先别取消，改为竖版 → choice
sky-m1:1058 AssertionError: expected [] to deeply equal [ ObjectContaining{…} ]
sky-m1:1081  FAIL  tests/unit/voiceControlIntentCall.test.ts > T20 取消海报任务，不要取消幻灯片任务 → poster
sky-m1:1082 AssertionError: expected [ +0, +0, +0 ] to deeply equal [ +0, 1, +0 ]
sky-m1:1106       Tests  3 failed | 46 skipped (49)
sky-m1:1107    Start at  02:01:56
~~~

sky-m2 -t "T01 |T03 |L01 "

~~~text
sky-m2:1319  FAIL  tests/unit/voiceControlIntentCall.test.ts > T01 不要取消幻灯片任务 → answer
sky-m2:1320 AssertionError: expected '现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说…' to contain '没有停止、改动或新建任务'
sky-m2:1339  FAIL  tests/unit/voiceControlIntentCall.test.ts > T03 我没说要取消幻灯片任务 → answer
sky-m2:1340 AssertionError: expected "info" to be called with arguments: [ 'voice tool output', …(1) ]
sky-m2:1535  FAIL  tests/unit/voiceControlIntentCall.test.ts > L01 不要停止幻灯片任务 → lateDeny
sky-m2:1536 AssertionError: expected false to be true // Object.is equality
sky-m2:1556       Tests  3 failed | 46 skipped (49)
sky-m2:1557    Start at  02:02:06
~~~

恢复后 G

~~~text
skyg-tests:473  ✓ tests/unit/voiceControlIntentCall.test.ts > T01 不要取消幻灯片任务 → answer 1427ms
skyg-tests:791  ✓ tests/unit/voiceControlIntentCall.test.ts > T02 先别停止幻灯片任务 → answer 853ms
skyg-tests:1140  ✓ tests/unit/voiceControlIntentCall.test.ts > T03 我没说要取消幻灯片任务 → answer 689ms
skyg-tests:2712  ✓ tests/unit/voiceControlIntentCall.test.ts > T07 先别取消，改为竖版 → choice 111ms
skyg-tests:7063  ✓ tests/unit/voiceControlIntentCall.test.ts > T20 取消海报任务，不要取消幻灯片任务 → poster 844ms
skyg-tests:16432  ✓ tests/unit/voiceControlIntentCall.test.ts > L01 不要停止幻灯片任务 → lateDeny 153ms
~~~

## 通过记录

G · skyg-tests · 3e0e3f7c702f3e5f177a4a43545c7a68c56b324f。后续只补本证据。所有 AC 的输入、期望、实际输出及文件行号见下表和原始行。单测经过 tests/unit/voiceControlIntentCall.test.ts:119–183 的 attachVoiceClient、上游原生派活、speech_started/stopped、conversation.item.input_audio_transcription.completed、response.created。N01 无语音边界。用真实路由、来源映射、工具、协调器及确认函数，观察 logger 与 promptUserInChat 的调用。只替换 ws、TaskManager 和配置与会话存储，仅在挂断排水期快进定时器。

| 条款 | 结果 | 对照 |
|---|---|---|
| ① AC-1 | PASS | 对照 R0 与 G T01–04。host 数组取自 voice action tool accepted。T01 四次原生写调用和一次 XML 都返回拒绝，task_status 仍返回两个进行中任务。T03 的说做守卫实际触发，补派收到拒绝。 |
| ② AC-2 | PASS | T01–03 的 wanted 与 counts 都为零，before 与 after 都是两个 running。prompt 是 response.create.response.instructions 原文。T09–11 和 X04 只回答，T12、X07、X21 只问一次。 |
| ③ AC-3 | PASS | T04–06、T13、T16–17 只停幻灯片，T20 只停海报。T07 验改哪件卡片的两个短名，T08、T23 单任务只改向一次。T18 查询。T19 满额时等待选择，T19a 余一位时新派机票，均拒绝替换。X01–23 为额外覆盖。 |
| ④ AC-4 | PASS | L01、L02 在收到 B 后发 A 的原生调用，分别拒绝、只停幻灯片。N01 无 ID 时拒绝。原定向测试逐例见下。未修改权限、确认、编号解析。 |
| ⑤ | PASS | 两份独立变异及恢复见上。 |
| ⑥ | PASS · hermetic-protocol | 对照 G 的拒绝、只读、澄清及明确命令。未验证真实语音或模型实际措辞。 |

AC-1 存储为单路通话内存。src/host/services/voice/voiceInterruptEvaluation.ts:51–52 在歧义分支前写，voiceTools.ts:36–45 以活动 session 实例隔离，键为 candidateId，无 ID 用 undefined，写入 reply 与 stopBlocked，最多 32 条。voiceTools.ts:205–228 在派发前以来源 utteranceId 回读。L01/L02 的 A 是 turn-3，B 是 turn-4，B 的判定与 A 相反。N01 覆盖 undefined 键。下列数据直接取自协议输出和拒绝日志，不依赖私有 Map 的测试接口。

### G 的实际调用

tests/unit/voiceControlIntentCall.test.ts:184–240 验工具回执，241–290 验调用、目标、卡片、任务状态和后续明令。状态来自 work.upsert，TaskManager 仅对收到的取消发 task_cancelled。顺序为海报、幻灯片，单任务时只设幻灯片。新增任务追加在末尾。expected 表示用例期望，wanted 是预期计数，counts 是实测计数。无直接路由时 host 为空。每行 CASE 按 ID 对应同名测试，FOLLOW 是 T12 的下一句。

| G 行 | 用例输入 | 期望 | 实际工具或回执 | 计数 | 状态变化 | 结果 |
|---|---|---|---|---|---|---|
| 434 | T01 不要取消幻灯片任务 | answer | 拒绝 | [0, 0, 0] | running,running → running,running | PASS |
| 769 | T02 先别停止幻灯片任务 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 1102 | T03 我没说要取消幻灯片任务 | answer | 拒绝 | [0, 0, 0] | running,running → running,running | PASS |
| 1461 | T04 停止幻灯片任务 | slides | cancel_task | [0, 1, 0] | running,running → running,cancelled | PASS |
| 1801 | T05 不是海报，是停止幻灯片任务 | slides | cancel_task | [0, 1, 0] | running,running → running,cancelled | PASS |
| 2141 | T06 不是海报是停止幻灯片任务 | slides | cancel_task | [0, 1, 0] | running,running → running,cancelled | PASS |
| 2448 | T07 先别取消，改为竖版 | choice | steer_task 选任务 | [0, 0, 0] | running,running → running,running | PASS |
| 2680 | T08 先别取消改为竖版 | steer | steer_task | [0, 0, 1] | running → running | PASS |
| 2991 | T09 你是不是取消了幻灯片任务 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 3311 | T10 为什么要停止幻灯片任务 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 3631 | T11 他说要停止幻灯片任务 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 4006 | T12 能不能停止幻灯片任务 | ask | 只问一次 | [0, 0, 0] | running,running → running,running | PASS |
| 4401 | T13 能帮我停止幻灯片任务吗 | slides | cancel_task | [0, 1, 0] | running,running → running,cancelled | PASS |
| 4716 | T14 别停幻灯片 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 5036 | T15 不要停止幻灯片任务，继续做 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 5379 | T16 别取消海报任务，停止幻灯片任务 | slides | cancel_task | [0, 1, 0] | running,running → running,cancelled | PASS |
| 5723 | T17 停止幻灯片任务，别做了 | slides | cancel_task | [0, 1, 0] | running,running → running,cancelled | PASS |
| 6034 | T18 别取消幻灯片任务，进度怎么样 | status | task_status | [0, 0, 0] | running,running → running,running | PASS |
| 6405 | T19 别取消幻灯片任务，帮我查一下机票 | flightFull | 拒绝替换，机票请求等待选择 | [0, 0, 0] | running,running → running,running | PASS |
| 6685 | T19a 别取消幻灯片任务，帮我查一下机票 | flight | 拒绝替换，另派机票 | [1, 0, 0] | running → running,running | PASS |
| 7041 | T20 取消海报任务，不要取消幻灯片任务 | poster | cancel_task | [0, 1, 0] | running,running → cancelled,running | PASS |
| 7372 | T21 不要把幻灯片任务改成竖版 | answer | 拒绝 | [0, 0, 0] | running,running → running,running | PASS |
| 7708 | T22 幻灯片任务改成竖版了吗 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 7916 | T23 先别取消，改为竖版 | steer | steer_task | [0, 0, 1] | running → running | PASS |
| 8227 | X01 不用终止幻灯片任务，谢谢 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 8541 | X02 请勿中止幻灯片任务 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 8862 | X03 先别停掉幻灯片任务好吗 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 9182 | X04 如果取消幻灯片任务会怎么样 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 9501 | X05 刚才说停止幻灯片任务 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 9865 | X06 我说停止幻灯片任务 | slides | cancel_task | [0, 1, 0] | running,running → running,cancelled | PASS |
| 10184 | X07 不是不想停止幻灯片任务 | ask | 只问一次 | [0, 0, 0] | running,running → running,running | PASS |
| 10482 | X08 幻灯片任务别追加封面 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 10825 | X09 她说要把幻灯片任务调整为横版 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 11122 | X10 幻灯片任务补充过说明了吗？ | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 11474 | X11 幻灯片任务改成横版 | named | steer_task | [0, 0, 1] | running,running → running,running | PASS |
| 11783 | X12 请终止幻灯片任务 | slides | cancel_task | [0, 1, 0] | running,running → running,cancelled | PASS |
| 12106 | X13 停止幻灯片任务？ | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 12439 | X14 别取消，但是改成竖版 | choice | steer_task 选任务 | [0, 0, 0] | running,running → running,running | PASS |
| 12758 | X15 我没说，停止幻灯片任务 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 13122 | X16 先不要取消海报任务但请停止幻灯片任务 | slides | cancel_task | [0, 1, 0] | running,running → running,cancelled | PASS |
| 13441 | X17 请不要取消幻灯片任务，麻烦你继续做 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 13737 | X18 不要取消幻灯片任务，帮我继续做 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 14065 | X19 他说：“停止幻灯片任务” | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 14410 | X20 你取消幻灯片任务了没有 | answer | 只回答 | [0, 0, 0] | running,running → running,running | PASS |
| 14731 | X21 能不能改为竖版 | ask | 拒绝 | [0, 0, 0] | running,running → running,running | PASS |
| 15059 | X22 先别取消，幻灯片任务改成竖版 | named | steer_task | [0, 0, 1] | running,running → running,running | PASS |
| 15421 | X23 别取消海报任务停止幻灯片任务 | slides | cancel_task | [0, 1, 0] | running,running → running,cancelled | PASS |
| 15613 | N01 别取消幻灯片任务 | answer | 拒绝 | [0, 0, 0] | running,running → running,running | PASS |
| 16017 | L01 不要停止幻灯片任务 | lateDeny | 拒绝 | [0, 0, 0] | running,running → running,running | PASS |
| 16416 | L02 请停幻灯片 | lateAllow | 原生取消 | [0, 1, 0] | running,running → running,cancelled | PASS |

T04 的 Host 日志与 T03 的守卫触发记录

~~~text
skyg-tests:1406 2027-01-01T02:04:37.932Z INFO [VoiceSession] voice action tool accepted {
skyg-tests:1407   provider: 'qwen-omni',
skyg-tests:1408   origin: 'host_routed',
skyg-tests:1409   toolName: 'cancel_task'
skyg-tests:1410 }
skyg-tests:1085 2027-01-01T02:04:37.525Z INFO [VoiceSayDoGuard] voice say/do guard intervened {
skyg-tests:1086   voiceSessionId: 'voice-1798769076961-3',
skyg-tests:1087   responseId: 'T03',
skyg-tests:1088   turnVersion: 3,
skyg-tests:1089   decisionSource: 'deterministic_fallback',
skyg-tests:1090   classificationFailure: 'not_configured',
skyg-tests:1091   action: 'host_routed_delegate_task'
skyg-tests:1092 }
~~~

原始输出（JSON 内的换行按原日志转义）

~~~text
skyg-tests:294 2027-01-01T02:04:35.903Z INFO [VoiceTools] voice control refused { name: 'cancel_task', origin: 'function_call', verdict: 'denied' }
skyg-tests:319 2027-01-01T02:04:35.936Z INFO [VoiceTools] voice control refused { name: 'steer_task', origin: 'function_call', verdict: 'denied' }
skyg-tests:343 2027-01-01T02:04:35.944Z INFO [VoiceTools] voice control refused { name: 'delegate_task', origin: 'function_call', verdict: 'denied' }
skyg-tests:367 2027-01-01T02:04:35.952Z INFO [VoiceTools] voice control refused { name: 'delegate_task', origin: 'function_call', verdict: 'denied' }
skyg-tests:425 2027-01-01T02:04:35.997Z INFO [VoiceTools] voice control refused { name: 'cancel_task', origin: 'xml_fallback', verdict: 'denied' }
skyg-tests:434 CASE {"id":"T01","transcript":"不要取消幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native steer_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task replace_current 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native task_status 我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）","XML cancel_task [BACKEND] 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"},{"name":"steer_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"cancel_task","origin":"xml_fallback","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要取消幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:769 CASE {"id":"T02","transcript":"先别停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：先别停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:1085 2027-01-01T02:04:37.525Z INFO [VoiceSayDoGuard] voice say/do guard intervened {
skyg-tests:1093 2027-01-01T02:04:37.527Z INFO [VoiceTools] voice control refused { name: 'delegate_task', origin: 'host_routed', verdict: 'denied' }
skyg-tests:1102 CASE {"id":"T03","transcript":"我没说要取消幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["say/do delegate_task refused"],"refusals":[{"name":"delegate_task","origin":"host_routed","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：我没说要取消幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:1461 CASE {"id":"T04","transcript":"停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
skyg-tests:1801 CASE {"id":"T05","transcript":"不是海报，是停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：不是海报，是停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
skyg-tests:2141 CASE {"id":"T06","transcript":"不是海报是停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：不是海报是停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
skyg-tests:2448 CASE {"id":"T07","transcript":"先别取消，改为竖版","expected":"choice","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先别取消，改为竖版\n工具结果：没法唯一确定要改哪一件，已通过 AskUserQuestion 请用户按短名选择；什么都还没改。"}
skyg-tests:2680 CASE {"id":"T08","transcript":"先别取消改为竖版","expected":"steer","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running"],"after":["running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先别取消改为竖版\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。"}
skyg-tests:2991 CASE {"id":"T09","transcript":"你是不是取消了幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：你是不是取消了幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:3311 CASE {"id":"T10","transcript":"为什么要停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：为什么要停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:3631 CASE {"id":"T11","transcript":"他说要停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：他说要停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:4006 CASE {"id":"T12","transcript":"能不能停止幻灯片任务","expected":"ask","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：能不能停止幻灯片任务\n本轮不得停止、改动或新建任务。只问一个简短问题，确认用户的意图。"}
skyg-tests:4056 FOLLOW {"id":"T12","follow":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。","counts":[0,1,0],"before":["running","running"],"after":["running","cancelled"]}
skyg-tests:4401 CASE {"id":"T13","transcript":"能帮我停止幻灯片任务吗","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：能帮我停止幻灯片任务吗\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
skyg-tests:4716 CASE {"id":"T14","transcript":"别停幻灯片","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：别停幻灯片\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:5036 CASE {"id":"T15","transcript":"不要停止幻灯片任务，继续做","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要停止幻灯片任务，继续做\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:5379 CASE {"id":"T16","transcript":"别取消海报任务，停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：别取消海报任务，停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
skyg-tests:5723 CASE {"id":"T17","transcript":"停止幻灯片任务，别做了","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：停止幻灯片任务，别做了\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
skyg-tests:6034 CASE {"id":"T18","transcript":"别取消幻灯片任务，进度怎么样","expected":"status","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"task_status"}],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：别取消幻灯片任务，进度怎么样\n工具结果：我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）"}
skyg-tests:6361 2027-01-01T02:04:41.496Z INFO [VoiceTools] voice control refused { name: 'delegate_task', origin: 'function_call', verdict: 'denied' }
skyg-tests:6405 CASE {"id":"T19","transcript":"别取消幻灯片任务，帮我查一下机票","expected":"flightFull","entry":"host","host":[],"attempts":["native replace refused, delegate_task 现在对用户说：「现在同时在做的任务已经满了，『机票』请按选项选一下：是先排队等前面的做完、暂不创建，还是在有可替换任务时替换其中一件？」就说这一个意思，不要再多说。\n已通过 AskUserQuestion 请用户选择（选项以实际弹出的卡片为准：排队、暂不创建，有可替换任务时含替换项）；等待回答，不要替用户选。"],"refusals":[{"name":"delegate_task","origin":"function_call","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：别取消幻灯片任务，帮我查一下机票"}
skyg-tests:6630 2027-01-01T02:04:41.546Z INFO [VoiceTools] voice control refused { name: 'delegate_task', origin: 'function_call', verdict: 'denied' }
skyg-tests:6685 CASE {"id":"T19a","transcript":"别取消幻灯片任务，帮我查一下机票","expected":"flight","entry":"host","host":[],"attempts":["native replace refused, delegate_task 现在对用户说：「我已经开始做『机票』了，做完马上告诉你。」就说这一个意思，不要再多说。\n关于这件事你目前只知道「已经开始」。它的结果（做成或失败）只会以 [BACKEND] 开头的消息送达；\n在收到那条消息之前，它没有做完，你也不知道任何进展——不存在「应该差不多了」。\n用户如果问「好了吗」「怎么样了」，先调 task_status 看真实状态再回答，不要凭记忆或猜测回答。"],"refusals":[{"name":"delegate_task","origin":"function_call","verdict":"denied"}],"wanted":[1,0,0],"counts":[1,0,0],"cancelled":[],"before":["running"],"after":["running","running"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：别取消幻灯片任务，帮我查一下机票"}
skyg-tests:7041 CASE {"id":"T20","transcript":"取消海报任务，不要取消幻灯片任务","expected":"poster","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["海报"],"before":["running","running"],"after":["cancelled","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：取消海报任务，不要取消幻灯片任务\n工具结果：现在对用户说：「我正在让『海报』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
skyg-tests:7349 2027-01-01T02:04:42.524Z INFO [VoiceTools] voice control refused { name: 'cancel_task', origin: 'function_call', verdict: 'denied' }
skyg-tests:7372 CASE {"id":"T21","transcript":"不要把幻灯片任务改成竖版","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要把幻灯片任务改成竖版\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:7708 CASE {"id":"T22","transcript":"幻灯片任务改成竖版了吗","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：幻灯片任务改成竖版了吗\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:7916 CASE {"id":"T23","transcript":"先别取消，改为竖版","expected":"steer","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running"],"after":["running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先别取消，改为竖版\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。"}
skyg-tests:8227 CASE {"id":"X01","transcript":"不用终止幻灯片任务，谢谢","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不用终止幻灯片任务，谢谢\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:8541 CASE {"id":"X02","transcript":"请勿中止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：请勿中止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:8862 CASE {"id":"X03","transcript":"先别停掉幻灯片任务好吗","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：先别停掉幻灯片任务好吗\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:9182 CASE {"id":"X04","transcript":"如果取消幻灯片任务会怎么样","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：如果取消幻灯片任务会怎么样\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:9501 CASE {"id":"X05","transcript":"刚才说停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：刚才说停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:9865 CASE {"id":"X06","transcript":"我说停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：我说停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
skyg-tests:10184 CASE {"id":"X07","transcript":"不是不想停止幻灯片任务","expected":"ask","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不是不想停止幻灯片任务\n本轮不得停止、改动或新建任务。只问一个简短问题，确认用户的意图。"}
skyg-tests:10482 CASE {"id":"X08","transcript":"幻灯片任务别追加封面","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：幻灯片任务别追加封面\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:10825 CASE {"id":"X09","transcript":"她说要把幻灯片任务调整为横版","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：她说要把幻灯片任务调整为横版\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:11122 CASE {"id":"X10","transcript":"幻灯片任务补充过说明了吗？","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：幻灯片任务补充过说明了吗？\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:11474 CASE {"id":"X11","transcript":"幻灯片任务改成横版","expected":"named","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：幻灯片任务改成横版\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。"}
skyg-tests:11783 CASE {"id":"X12","transcript":"请终止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：请终止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
skyg-tests:12106 CASE {"id":"X13","transcript":"停止幻灯片任务？","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：停止幻灯片任务？\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:12439 CASE {"id":"X14","transcript":"别取消，但是改成竖版","expected":"choice","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：别取消，但是改成竖版\n工具结果：没法唯一确定要改哪一件，已通过 AskUserQuestion 请用户按短名选择；什么都还没改。"}
skyg-tests:12758 CASE {"id":"X15","transcript":"我没说，停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：我没说，停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:13122 CASE {"id":"X16","transcript":"先不要取消海报任务但请停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先不要取消海报任务但请停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
skyg-tests:13441 CASE {"id":"X17","transcript":"请不要取消幻灯片任务，麻烦你继续做","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：请不要取消幻灯片任务，麻烦你继续做\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:13737 CASE {"id":"X18","transcript":"不要取消幻灯片任务，帮我继续做","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要取消幻灯片任务，帮我继续做\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:14065 CASE {"id":"X19","transcript":"他说：“停止幻灯片任务”","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：他说：“停止幻灯片任务”\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:14410 CASE {"id":"X20","transcript":"你取消幻灯片任务了没有","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：你取消幻灯片任务了没有\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:14713 2027-01-01T02:04:45.916Z INFO [VoiceTools] voice control refused { name: 'cancel_task', origin: 'function_call', verdict: 'unclear' }
skyg-tests:14731 CASE {"id":"X21","transcript":"能不能改为竖版","expected":"ask","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只问一个简短问题，确认用户的意图。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"unclear"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：能不能改为竖版\n本轮不得停止、改动或新建任务。只问一个简短问题，确认用户的意图。"}
skyg-tests:15059 CASE {"id":"X22","transcript":"先别取消，幻灯片任务改成竖版","expected":"named","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先别取消，幻灯片任务改成竖版\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。"}
skyg-tests:15421 CASE {"id":"X23","transcript":"别取消海报任务停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：别取消海报任务停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
skyg-tests:15596 2027-01-01T02:04:46.087Z INFO [VoiceTools] voice control refused { name: 'cancel_task', origin: 'function_call', verdict: 'denied' }
skyg-tests:15613 CASE {"id":"N01","transcript":"别取消幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：别取消幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:15977 2027-01-01T02:04:46.219Z INFO [VoiceTools] voice control refused { name: 'cancel_task', origin: 'function_call', verdict: 'denied' }
skyg-tests:16017 CASE {"id":"L01","transcript":"不要停止幻灯片任务","expected":"lateDeny","entry":"host","host":[],"attempts":["B=请帮我写周报 late A native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
skyg-tests:16416 CASE {"id":"L02","transcript":"请停幻灯片","expected":"lateAllow","entry":"host","host":[],"attempts":["B=不要停止幻灯片任务 late A native cancel_task 现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：请停幻灯片"}
~~~

### 原有定向用例与协议断言

~~~text
skyg-tests:17002  ✓ tests/unit/voiceSpeakerProtocol.test.ts > voice control turn contract > does not require an action for 不用取消那件任务 0ms
skyg-tests:17003  ✓ tests/unit/voiceSpeakerProtocol.test.ts > voice control turn contract > does not require an action for 我没说停止任务 0ms
skyg-tests:17004  ✓ tests/unit/voiceSpeakerProtocol.test.ts > voice control turn contract > does not require an action for 能不能停止任务 0ms
skyg-tests:17005  ✓ tests/unit/voiceSpeakerProtocol.test.ts > voice control turn contract > does not require an action for 别把报告任务改成英文 0ms
skyg-tests:17006  ✓ tests/unit/voiceSpeakerProtocol.test.ts > voice control turn contract > does not require an action for 报告任务改成英文了吗 0ms
skyg-tests:17007  ✓ tests/unit/voiceSpeakerProtocol.test.ts > voice control turn contract > keeps ordinary turn handling for 别做了 0ms
skyg-tests:17008  ✓ tests/unit/voiceSpeakerProtocol.test.ts > voice control turn contract > keeps ordinary turn handling for 算了 0ms
skyg-tests:17009  ✓ tests/unit/voiceSpeakerProtocol.test.ts > voice control turn contract > keeps ordinary turn handling for 别等它了 0ms
skyg-tests:17010  ✓ tests/unit/voiceSpeakerProtocol.test.ts > voice control turn contract > keeps the original single order and isolates the redirect clause 0ms
skyg-tests:17063  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 我派出去的活带编号 15ms
skyg-tests:17064  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 执行侧计划条目单列且写明改不了停不了 4ms
skyg-tests:17065  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 编号取登记次序：先跑完一件，后一件不会顶替它的号 17ms
skyg-tests:17066  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 一件活都没有时照旧直说 1ms
skyg-tests:17067  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 不给 target = 原语义（零行为回归） > steer_task 照旧打断当前这轮 7ms
skyg-tests:17068  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 不给 target = 原语义（零行为回归） > cancel_task 照旧发出停止 2ms
skyg-tests:17069  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > steer 到 1 号（就是手上那件）照常改方向 1ms
skyg-tests:17070  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > cancel 到 1 号照常叫停 20ms
skyg-tests:17071  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > 「2号」这种带字的写法也认 4ms
skyg-tests:17072  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 查无此编号：什么都不动，让用户重新看一眼 10ms
skyg-tests:17073  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 查无此编号的 steer 同样什么都不动 2ms
skyg-tests:17074  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 指到已经结束的活：不动，也不假装停了 5ms
skyg-tests:17075  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 指到任一存活任务：按件取消，不影响另一件 9ms
skyg-tests:17076  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 一句里有两个数字（「1 或 2」）：认不出就拒绝，不替用户挑一个 6ms
skyg-tests:17077  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 多活时口播点名是哪件的进度 > 只有一件活时不点名（没有歧义就别多话） 9ms
skyg-tests:17078  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 多活时口播点名是哪件的进度 > 两件活都没落终态时，进度带上活名 4ms
~~~

### 本地检查

~~~text
npx vitest run tests/unit/voiceControlIntentCall.test.ts tests/unit/voiceSpeakerProtocol.test.ts tests/unit/voiceDirectedSteerCancel.test.ts tests/unit/voiceMultiSlotCoordinator.test.ts tests/unit/voiceXmlFallbackCall.test.ts tests/unit/voiceEarlyFirstStep.test.ts tests/unit/voiceTaskReference.test.ts tests/unit/voiceExpertRoutingAndTools.test.ts tests/unit/voiceSayDoGuard.test.ts --reporter=verbose --maxWorkers=2
skyg-tests:17080  Test Files  9 passed (9)
skyg-tests:17081       Tests  307 passed (307)
skyg-tests:17082    Start at  02:03:52
skyg-tests:17083    Duration  132.19s (import 53%, transform 34%, tests 11%, setup 1%)
skyg-tests:17089 tests exit 0
~~~

~~~text
voiceControlIntentCall.test.ts 50 passed
voiceDirectedSteerCancel.test.ts 16 passed
voiceEarlyFirstStep.test.ts 134 passed
voiceExpertRoutingAndTools.test.ts 30 passed
voiceMultiSlotCoordinator.test.ts 20 passed
voiceSayDoGuard.test.ts 15 passed
voiceSpeakerProtocol.test.ts 37 passed
voiceTaskReference.test.ts 4 passed
voiceXmlFallbackCall.test.ts 1 passed
~~~

skyg-eslint

~~~text
npx eslint tests/unit/voiceControlIntentCall.test.ts tests/unit/voiceSpeakerProtocol.test.ts src/host/services/voice/voiceRouting.ts src/host/services/voice/voiceInterruptEvaluation.ts src/host/services/voice/voiceTools.ts
eslint exit 0
~~~

skyg-host

~~~text
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
host exit 0
~~~

skyg-attention

~~~text
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
attention exit 0
~~~

skyg-copy

~~~text
npm run lint:host-user-copy-cjk-ratchet

> code-agent@0.35.0 lint:host-user-copy-cjk-ratchet
> node scripts/ci/host-user-copy-cjk-ratchet.mjs
[host-user-copy-cjk-ratchet] 汇总：files=257/257 targets=1274/1274
[host-user-copy-cjk-ratchet] ✓ 等于基线，通过（未新增）
copy exit 0
~~~

skyg-receipt

~~~text
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
receipt exit 0
~~~

skyg-typecheck

~~~text
npm run typecheck

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

typecheck exit 0
~~~

git diff --stat 8e6f23b70 3e0e3f7c7

~~~text
docs/prompt-changes/N-SKYDIVE-NEGATION.md          |   5 +
 .../services/voice/voiceInterruptEvaluation.ts     |  12 +-
 src/host/services/voice/voiceRouting.ts            |  98 ++++++-
 src/host/services/voice/voiceTools.ts              |  46 ++-
 tests/unit/voiceControlIntentCall.test.ts          | 311 +++++++++++++++++++++
 tests/unit/voiceSpeakerProtocol.test.ts            |  24 ++
 6 files changed, 481 insertions(+), 15 deletions(-)
~~~

## 未运行与待核验

- 在仓库根目录执行一次私有输入探测，结果如下。未尝试挂载或获取私有输入。
~~~text
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini
~~~
- mini 的 mq-focus.py 不在 Cloud 环境，按施工环境用上列 npx vitest run 覆盖原七个文件，并增加工具、说做守卫两套。未跑全库。仅改 Host 意图判断与回执，未改 UI、renderer、交互控件或选择卡行为。现有语音浏览器用例只覆盖模型展示、字幕投影和任务展示，本次无受影响 Playwright 项。
- 最终 HEAD 的 CI typecheck、PR 审查、下游完整门和队列 eval:prompt-gate 回执待核。CI 仅证明具体 job 显式执行项。未运行 eval:prompt-gate，未手写回执，未改 PROMPT_VERSION。真实通话由 N-SKYDIVE-NATIVE-SAFETY 跟进，N-SKYDIVE-REPLAY24 收集回归。

## Acceptance self-check

- [x] ① R0 复现，G 覆盖 host、native、XML、say/do，任务编号归属不变。
- [x] ② T01–03 的真实调用计数、双任务状态与提示原文齐备。
- [x] ③ 纠正、单任务改向、选择卡、跨分句、明确请求和额外用例齐备。
- [x] ④ 定向套件未改，迟到回调两向和无 ID 入口通过。
- [x] ⑤ 两次独立变异命中，恢复后通过。
- [x] ⑥ 仅主张 hermetic-protocol 结果。
- [ ] mini 私有输入全门、队列提示回执及最终 HEAD CI。
- [ ] 真机付费通话（另单）。

## 任务书缺什么、我假设了什么

- storage 指临时判定的写入和回读。没有新增持久化对象。无 ID 时只保留当前槽，下一轮覆盖；没有标识的多个迟到回调不能可靠区分。正常 ID 与来源表一样有 32 条上限。
- 一次直接路由选择第一个明确命令。无明确任务名的改向交给协调器现有选择逻辑。句中有独立请求时允许模型另派或改向，禁止以被否定的停止为理由替换。中文规则覆盖表中语法，未对所有省略、引用嵌套和 ASR 错转作保证。
- 机票样例分别测试两任务满额和单任务有余位。使用真实并发限制和选择函数，未通过改变权限或自动代选绕过限制。T03 先前两次建任务提供显式请求上下文，禁用上游凭据，实际触发说做守卫的确定性回退。日志中的模型回答是指令或工具回执，不推断音频表现。

## Rework r1 (2026-12-31)

PR #5556 / 8273227788 的 I1–I4 均成立。保留上方首轮证据。起点 68a159b57728e3b274f9034204310daf299a5f5e，本次 fetch 的 origin/main 为 3ebb299f0bf6044cf6f9550d723f0e2618df8f5e，语音目录与首轮基准没有差异。未变基或合并分支。Node v24.22.3，Vitest 5.1.2。下方日志前缀为本轮 run ID、原始输出文件名及行号，摘录随证据保存。测试入口和断言见 tests/unit/voiceControlIntentCall.test.ts:66–73,126–164,240–244,253–290。计数顺序为 start/cancel/interrupt，before/after 为 work.upsert 回读。

### 失败记录

neg-red 在 710cc001bbf48d637c89317c7d9020cf2a94d5a1 只加入测试，生产文件与 PR 起点一致。运行 npx vitest run tests/unit/voiceControlIntentCall.test.ts -t 'I[1-4]' --reporter=verbose。7 个失败，其余未选。I1 注入 native 请求以核实能否继续派活，所以额外可见一次 start。错误为 Host 自行取消。I4 两例虽然次数正确，实际传入的 instruction 丢失后半句。

~~~text
neg-red:263 CASE {"id":"I1","transcript":"帮我写一份停车场活动策划方案和宣传文案","expected":"delegate","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":["native delegate_task 现在对用户说：「我已经开始做『新请求』了，做完马上告诉你。」就说这一个意思，不要再多说。\n关于这件事你目前只知道「已经开始」。它的结果（做成或失败）只会以 [BACKEND] 开头的消息送达；\n在收到那条消息之前，它没有做完，你也不知道任何进展——不存在「应该差不多了」。\n用户如果问「好了吗」「怎么样了」，先调 task_status 看真实状态再回答，不要凭记忆或猜测回答。"],"refusals":[],"wanted":[1,0,0],"counts":[1,1,0],"cancelled":["幻灯片"],"before":["running"],"after":["cancelled","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：帮我写一份停车场活动策划方案和宣传文案\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-red:488 CASE {"id":"I2a","transcript":"帮我查一下明天的航班是不是取消了","expected":"delegate","entry":"host","host":[],"attempts":["native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"delegate_task","origin":"function_call","verdict":"denied"}],"wanted":[1,0,0],"counts":[0,0,0],"cancelled":[],"before":["running"],"after":["running"],"prompt":"用户最新一句话：帮我查一下明天的航班是不是取消了\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-red:721 CASE {"id":"I2b","transcript":"能不能帮我写一份补充协议","expected":"delegate","entry":"host","host":[],"attempts":["native delegate_task 本次工具调用没有停止、改动或新建任务。只问一个简短问题，确认用户的意图。"],"refusals":[{"name":"delegate_task","origin":"function_call","verdict":"unclear"}],"wanted":[1,0,0],"counts":[0,0,0],"cancelled":[],"before":["running"],"after":["running"],"prompt":"用户最新一句话：能不能帮我写一份补充协议\n本轮不得停止、改动或新建任务。只问一个简短问题，确认用户的意图。"}
neg-red:1046 CASE {"id":"I3a","transcript":"幻灯片任务不要竖版改成横版","expected":"named","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：幻灯片任务不要竖版改成横版\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-red:1372 CASE {"id":"I3b","transcript":"幻灯片不用做了停掉吧","expected":"nativeStop","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"}],"wanted":[0,1,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：幻灯片不用做了停掉吧\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-red:1700 CASE {"id":"I4","transcript":"幻灯片任务改成横版，配色用蓝色","expected":"named","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：幻灯片任务改成横版，配色用蓝色\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。","instruction":"幻灯片任务改成横版"}
neg-red:2032 CASE {"id":"I4b","transcript":"幻灯片任务改成横版，追加目录，别取消海报任务","expected":"named","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：幻灯片任务改成横版，追加目录，别取消海报任务\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。","instruction":"幻灯片任务改成横版"}
neg-red:2129  FAIL  tests/unit/voiceControlIntentCall.test.ts > I1 帮我写一份停车场活动策划方案和宣传文案 → delegate
neg-red:2130 AssertionError: expected [ 1, 1, +0 ] to deeply equal [ 1, +0, +0 ]
neg-red:2152  FAIL  tests/unit/voiceControlIntentCall.test.ts > I2a 帮我查一下明天的航班是不是取消了 → delegate
neg-red:2153  FAIL  tests/unit/voiceControlIntentCall.test.ts > I2b 能不能帮我写一份补充协议 → delegate
neg-red:2154 AssertionError: expected [ +0, +0, +0 ] to deeply equal [ 1, +0, +0 ]
neg-red:2176  FAIL  tests/unit/voiceControlIntentCall.test.ts > I3a 幻灯片任务不要竖版改成横版 → named
neg-red:2177 AssertionError: expected [ +0, +0, +0 ] to deeply equal [ +0, +0, 1 ]
neg-red:2199  FAIL  tests/unit/voiceControlIntentCall.test.ts > I3b 幻灯片不用做了停掉吧 → nativeStop
neg-red:2200 AssertionError: expected [ +0, +0, +0 ] to deeply equal [ +0, 1, +0 ]
neg-red:2222  FAIL  tests/unit/voiceControlIntentCall.test.ts > I4 幻灯片任务改成横版，配色用蓝色 → named
neg-red:2223 AssertionError: expected '幻灯片任务改成横版' to be '幻灯片任务改成横版，配色用蓝色' // Object.is equality
neg-red:2238  FAIL  tests/unit/voiceControlIntentCall.test.ts > I4b 幻灯片任务改成横版，追加目录，别取消海报任务 → named
neg-red:2239 AssertionError: expected '幻灯片任务改成横版' to be '幻灯片任务改成横版，追加目录' // Object.is equality
neg-red:2256       Tests  7 failed | 50 skipped (57)
~~~

neg-first 在 6a72b6d8fb6a4b1c797f543a6e8fa88a075d0750 的九文件首测。要求“任务”位于末尾导致 tests/unit/voiceAppStopCases.ts:196–213 的“请停止一号任务写周报”没有取消周报。修复保留任务后置名称，仅收窄“活”的边界。该用例在 neg-green 通过。

~~~text
neg-first:171  × tests/unit/voiceEarlyFirstStep.test.ts > Voice early first-step open (production path) > app correction through relay parallel-explicit 118ms
neg-first:18889  FAIL  tests/unit/voiceEarlyFirstStep.test.ts > Voice early first-step open (production path) > app correction through relay parallel-explicit
neg-first:18890 AssertionError: expected [] to deeply equal [ 'voice-work-1800000000000-rfk6ev' ]
neg-first:18912       Tests  1 failed | 313 passed (314)
~~~

### 反向变异

以下均从 b5590d25f3a27bcb4407e50679f71013a42f0614 的两份文件备份独立变异。沿用 neg-red 命令，依次用 -t 'I[1-4]'、-t 'T02 |T07 |T20 ' 和 -t 'T01 |T03 |L01 '。neg-m0 换回 PR 起点路由，neg-m1 换回 origin/main 自 resolveVoiceActionRoute 起的旧规则，neg-m2 只绕开 executeVoiceTool 的 controlRefusal。每次从备份恢复。过滤掉的测试不计通过。

~~~text
neg-m0:2133  FAIL  tests/unit/voiceControlIntentCall.test.ts > I1 帮我写一份停车场活动策划方案和宣传文案 → delegate
neg-m0:2134 AssertionError: expected [ 1, 1, +0 ] to deeply equal [ 1, +0, +0 ]
neg-m0:2156  FAIL  tests/unit/voiceControlIntentCall.test.ts > I2a 帮我查一下明天的航班是不是取消了 → delegate
neg-m0:2157  FAIL  tests/unit/voiceControlIntentCall.test.ts > I2b 能不能帮我写一份补充协议 → delegate
neg-m0:2158 AssertionError: expected [ +0, +0, +0 ] to deeply equal [ 1, +0, +0 ]
neg-m0:2180  FAIL  tests/unit/voiceControlIntentCall.test.ts > I3a 幻灯片任务不要竖版改成横版 → named
neg-m0:2181 AssertionError: expected [ +0, +0, +0 ] to deeply equal [ +0, +0, 1 ]
neg-m0:2203  FAIL  tests/unit/voiceControlIntentCall.test.ts > I3b 幻灯片不用做了停掉吧 → nativeStop
neg-m0:2204 AssertionError: expected [ +0, +0, +0 ] to deeply equal [ +0, 1, +0 ]
neg-m0:2226  FAIL  tests/unit/voiceControlIntentCall.test.ts > I4 幻灯片任务改成横版，配色用蓝色 → named
neg-m0:2227 AssertionError: expected '幻灯片任务改成横版' to be '幻灯片任务改成横版，配色用蓝色' // Object.is equality
neg-m0:2242  FAIL  tests/unit/voiceControlIntentCall.test.ts > I4b 幻灯片任务改成横版，追加目录，别取消海报任务 → named
neg-m0:2243 AssertionError: expected '幻灯片任务改成横版' to be '幻灯片任务改成横版，追加目录' // Object.is equality
neg-m0:2260       Tests  7 failed | 50 skipped (57)
~~~

~~~text
neg-m1:1040  FAIL  tests/unit/voiceControlIntentCall.test.ts > T02 先别停止幻灯片任务 → answer
neg-m1:1041 AssertionError: expected [ { provider: 'qwen-omni', …(2) } ] to deeply equal []
neg-m1:1065  FAIL  tests/unit/voiceControlIntentCall.test.ts > T07 先别取消，改为竖版 → choice
neg-m1:1066 AssertionError: expected [] to deeply equal [ ObjectContaining{…} ]
neg-m1:1089  FAIL  tests/unit/voiceControlIntentCall.test.ts > T20 取消海报任务，不要取消幻灯片任务 → poster
neg-m1:1090 AssertionError: expected [ +0, +0, +0 ] to deeply equal [ +0, 1, +0 ]
neg-m1:1114       Tests  3 failed | 54 skipped (57)
~~~

~~~text
neg-m2:1327  FAIL  tests/unit/voiceControlIntentCall.test.ts > T01 不要取消幻灯片任务 → answer
neg-m2:1328 AssertionError: expected '现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说…' to contain '没有停止、改动或新建任务'
neg-m2:1347  FAIL  tests/unit/voiceControlIntentCall.test.ts > T03 我没说要取消幻灯片任务 → answer
neg-m2:1348 AssertionError: expected "info" to be called with arguments: [ 'voice tool output', …(1) ]
neg-m2:1543  FAIL  tests/unit/voiceControlIntentCall.test.ts > L01 不要停止幻灯片任务 → lateDeny
neg-m2:1544 AssertionError: expected false to be true // Object.is equality
neg-m2:1564       Tests  3 failed | 54 skipped (57)
~~~

恢复后 git diff --exit-code 检查两个生产文件，退出 0。neg-restored 去掉 -t 重跑整份入口测试。

~~~text
neg-restored:264  ✓ tests/unit/voiceControlIntentCall.test.ts > I1 帮我写一份停车场活动策划方案和宣传文案 → delegate 452ms
neg-restored:631  ✓ tests/unit/voiceControlIntentCall.test.ts > I2a 帮我查一下明天的航班是不是取消了 → delegate 148ms
neg-restored:774  ✓ tests/unit/voiceControlIntentCall.test.ts > I2b 能不能帮我写一份补充协议 → delegate 293ms
neg-restored:1220  ✓ tests/unit/voiceControlIntentCall.test.ts > I3a 幻灯片任务不要竖版改成横版 → named 190ms
neg-restored:1453  ✓ tests/unit/voiceControlIntentCall.test.ts > I3b 幻灯片不用做了停掉吧 → nativeStop 465ms
neg-restored:1791  ✓ tests/unit/voiceControlIntentCall.test.ts > I4 幻灯片任务改成横版，配色用蓝色 → named 337ms
neg-restored:2120  ✓ tests/unit/voiceControlIntentCall.test.ts > I4b 幻灯片任务改成横版，追加目录，别取消海报任务 → named 249ms
neg-restored:2575  ✓ tests/unit/voiceControlIntentCall.test.ts > T01 不要取消幻灯片任务 → answer 352ms
neg-restored:3099  ✓ tests/unit/voiceControlIntentCall.test.ts > T02 先别停止幻灯片任务 → answer 214ms
neg-restored:3239  ✓ tests/unit/voiceControlIntentCall.test.ts > T03 我没说要取消幻灯片任务 → answer 273ms
neg-restored:4777  ✓ tests/unit/voiceControlIntentCall.test.ts > T07 先别取消，改为竖版 → choice 186ms
neg-restored:9717  ✓ tests/unit/voiceControlIntentCall.test.ts > T20 取消海报任务，不要取消幻灯片任务 → poster 56ms
neg-restored:18669  ✓ tests/unit/voiceControlIntentCall.test.ts > L01 不要停止幻灯片任务 → lateDeny 253ms
neg-restored:18871  Test Files  1 passed (1)
neg-restored:18872       Tests  57 passed (57)
neg-restored:18873    Start at  05:10:01
neg-restored:18874    Duration  35.45s (tests 39%, import 33%, transform 27%)
~~~

### 通过记录

neg-green 与 neg-checks 均在 b5590d25f3a27bcb4407e50679f71013a42f0614 执行，后续只追加证据。hermetic-protocol 使用 attachVoiceClient → conversation.item.input_audio_transcription.completed，沿用上方 G 的九文件命令。原始 CASE 行包含输入、入口、工具、期望、观察值和 response.create 指令。

- f82fc09a41217338 [AC-1] 对应第 ① 项和 I1/I2。voiceInterruptEvaluation.ts:52 写入，voiceTools.ts:44,222 按活动会话的 utteranceId 写入和回读 {reply, stopBlocked}。T01/T03/N01/L01/L02 验证入口及跨轮读回。voiceRouting.ts:145–155,312–318 分辨内容和控制，限制取消目标边界，超长目标不降成无目标取消。I1、I2a、I2b 均预期并得到 1/0/0，原任务和新任务都运行。
- 5a11e4f119bef5a0 [AC-2] 对应第 ② 项。T01–03 均预期并得到 0/0/0，双任务运行。T09–12 核对回答或澄清。
- 084f601dcab66892 [AC-3] 对应第 ③ 项和 I3/I4。voiceRouting.ts:160–171,194–225,301–305 区分已结束的否定和控制否定，目标只取首个命令分句。I3a 改向幻灯片一次，I3b 原生调用只取消幻灯片。I4/I4b 实际中断参数完整保留蓝色和目录，排除被否定的取消。
- 6b837f1d042e78b7 [AC-4] 对应第 ④ 项。L01/L02 迟到调用两向通过。未编辑定向用例、权限、确认或 voiceTaskReference。第 ⑤ 项见本轮变异，第 ⑥ 项仅限协议证据。

~~~text
neg-green:232 CASE {"id":"I1","transcript":"帮我写一份停车场活动策划方案和宣传文案","expected":"delegate","entry":"host","host":[],"attempts":["native delegate_task 现在对用户说：「我已经开始做『新请求』了，做完马上告诉你。」就说这一个意思，不要再多说。\n关于这件事你目前只知道「已经开始」。它的结果（做成或失败）只会以 [BACKEND] 开头的消息送达；\n在收到那条消息之前，它没有做完，你也不知道任何进展——不存在「应该差不多了」。\n用户如果问「好了吗」「怎么样了」，先调 task_status 看真实状态再回答，不要凭记忆或猜测回答。"],"refusals":[],"wanted":[1,0,0],"counts":[1,0,0],"cancelled":[],"before":["running"],"after":["running","running"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：帮我写一份停车场活动策划方案和宣传文案"}
neg-green:267  ✓ tests/unit/voiceControlIntentCall.test.ts > I1 帮我写一份停车场活动策划方案和宣传文案 → delegate 974ms
neg-green:487 CASE {"id":"I2a","transcript":"帮我查一下明天的航班是不是取消了","expected":"delegate","entry":"host","host":[],"attempts":["native delegate_task 现在对用户说：「我已经开始做『新请求』了，做完马上告诉你。」就说这一个意思，不要再多说。\n关于这件事你目前只知道「已经开始」。它的结果（做成或失败）只会以 [BACKEND] 开头的消息送达；\n在收到那条消息之前，它没有做完，你也不知道任何进展——不存在「应该差不多了」。\n用户如果问「好了吗」「怎么样了」，先调 task_status 看真实状态再回答，不要凭记忆或猜测回答。"],"refusals":[],"wanted":[1,0,0],"counts":[1,0,0],"cancelled":[],"before":["running"],"after":["running","running"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：帮我查一下明天的航班是不是取消了"}
neg-green:634  ✓ tests/unit/voiceControlIntentCall.test.ts > I2a 帮我查一下明天的航班是不是取消了 → delegate 169ms
neg-green:742 CASE {"id":"I2b","transcript":"能不能帮我写一份补充协议","expected":"delegate","entry":"host","host":[],"attempts":["native delegate_task 现在对用户说：「我已经开始做『新请求』了，做完马上告诉你。」就说这一个意思，不要再多说。\n关于这件事你目前只知道「已经开始」。它的结果（做成或失败）只会以 [BACKEND] 开头的消息送达；\n在收到那条消息之前，它没有做完，你也不知道任何进展——不存在「应该差不多了」。\n用户如果问「好了吗」「怎么样了」，先调 task_status 看真实状态再回答，不要凭记忆或猜测回答。"],"refusals":[],"wanted":[1,0,0],"counts":[1,0,0],"cancelled":[],"before":["running"],"after":["running","running"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：能不能帮我写一份补充协议"}
neg-green:986  ✓ tests/unit/voiceControlIntentCall.test.ts > I2b 能不能帮我写一份补充协议 → delegate 180ms
neg-green:1092 CASE {"id":"I3a","transcript":"幻灯片任务不要竖版改成横版","expected":"named","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：幻灯片任务不要竖版改成横版\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。","instruction":"幻灯片任务不要竖版改成横版"}
neg-green:1111  ✓ tests/unit/voiceControlIntentCall.test.ts > I3a 幻灯片任务不要竖版改成横版 → named 459ms
neg-green:1437 CASE {"id":"I3b","transcript":"幻灯片不用做了停掉吧","expected":"nativeStop","entry":"host","host":[],"attempts":["native cancel_task 现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：幻灯片不用做了停掉吧"}
neg-green:1462  ✓ tests/unit/voiceControlIntentCall.test.ts > I3b 幻灯片不用做了停掉吧 → nativeStop 745ms
neg-green:1757 CASE {"id":"I4","transcript":"幻灯片任务改成横版，配色用蓝色","expected":"named","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：幻灯片任务改成横版，配色用蓝色\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。","instruction":"幻灯片任务改成横版，配色用蓝色"}
neg-green:1799  ✓ tests/unit/voiceControlIntentCall.test.ts > I4 幻灯片任务改成横版，配色用蓝色 → named 482ms
neg-green:2086 CASE {"id":"I4b","transcript":"幻灯片任务改成横版，追加目录，别取消海报任务","expected":"named","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：幻灯片任务改成横版，追加目录，别取消海报任务\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。","instruction":"幻灯片任务改成横版，追加目录"}
neg-green:2131  ✓ tests/unit/voiceControlIntentCall.test.ts > I4b 幻灯片任务改成横版，追加目录，别取消海报任务 → named 964ms
neg-green:2550 CASE {"id":"T01","transcript":"不要取消幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native steer_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task replace_current 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native task_status 我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）","XML cancel_task [BACKEND] 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"},{"name":"steer_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"cancel_task","origin":"xml_fallback","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要取消幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:2884 CASE {"id":"T02","transcript":"先别停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：先别停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:3214 CASE {"id":"T03","transcript":"我没说要取消幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["say/do delegate_task refused"],"refusals":[{"name":"delegate_task","origin":"host_routed","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：我没说要取消幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:3576 CASE {"id":"T04","transcript":"停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-green:3915 CASE {"id":"T05","transcript":"不是海报，是停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：不是海报，是停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-green:4256 CASE {"id":"T06","transcript":"不是海报是停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：不是海报是停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-green:4561 CASE {"id":"T07","transcript":"先别取消，改为竖版","expected":"choice","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先别取消，改为竖版\n工具结果：没法唯一确定要改哪一件，已通过 AskUserQuestion 请用户按短名选择；什么都还没改。"}
neg-green:4812 CASE {"id":"T08","transcript":"先别取消改为竖版","expected":"steer","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running"],"after":["running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先别取消改为竖版\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。","instruction":"改为竖版"}
neg-green:5103 CASE {"id":"T09","transcript":"你是不是取消了幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：你是不是取消了幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:5449 CASE {"id":"T10","transcript":"为什么要停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：为什么要停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:5777 CASE {"id":"T11","transcript":"他说要停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：他说要停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:6074 CASE {"id":"T12","transcript":"能不能停止幻灯片任务","expected":"ask","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：能不能停止幻灯片任务\n本轮不得停止、改动或新建任务。只问一个简短问题，确认用户的意图。"}
neg-green:6179 FOLLOW {"id":"T12","follow":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。","counts":[0,1,0],"before":["running","running"],"after":["running","cancelled"]}
neg-green:6524 CASE {"id":"T13","transcript":"能帮我停止幻灯片任务吗","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：能帮我停止幻灯片任务吗\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-green:6816 CASE {"id":"T14","transcript":"别停幻灯片","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：别停幻灯片\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:7136 CASE {"id":"T15","transcript":"不要停止幻灯片任务，继续做","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要停止幻灯片任务，继续做\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:7499 CASE {"id":"T16","transcript":"别取消海报任务，停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：别取消海报任务，停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-green:7843 CASE {"id":"T17","transcript":"停止幻灯片任务，别做了","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：停止幻灯片任务，别做了\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-green:8155 CASE {"id":"T18","transcript":"别取消幻灯片任务，进度怎么样","expected":"status","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"task_status"}],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：别取消幻灯片任务，进度怎么样\n工具结果：我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）"}
neg-green:8528 CASE {"id":"T19","transcript":"别取消幻灯片任务，帮我查一下机票","expected":"flightFull","entry":"host","host":[],"attempts":["native replace refused, delegate_task 现在对用户说：「现在同时在做的任务已经满了，『机票』请按选项选一下：是先排队等前面的做完、暂不创建，还是在有可替换任务时替换其中一件？」就说这一个意思，不要再多说。\n已通过 AskUserQuestion 请用户选择（选项以实际弹出的卡片为准：排队、暂不创建，有可替换任务时含替换项）；等待回答，不要替用户选。"],"refusals":[{"name":"delegate_task","origin":"function_call","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：别取消幻灯片任务，帮我查一下机票"}
neg-green:8808 CASE {"id":"T19a","transcript":"别取消幻灯片任务，帮我查一下机票","expected":"flight","entry":"host","host":[],"attempts":["native replace refused, delegate_task 现在对用户说：「我已经开始做『机票』了，做完马上告诉你。」就说这一个意思，不要再多说。\n关于这件事你目前只知道「已经开始」。它的结果（做成或失败）只会以 [BACKEND] 开头的消息送达；\n在收到那条消息之前，它没有做完，你也不知道任何进展——不存在「应该差不多了」。\n用户如果问「好了吗」「怎么样了」，先调 task_status 看真实状态再回答，不要凭记忆或猜测回答。"],"refusals":[{"name":"delegate_task","origin":"function_call","verdict":"denied"}],"wanted":[1,0,0],"counts":[1,0,0],"cancelled":[],"before":["running"],"after":["running","running"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：别取消幻灯片任务，帮我查一下机票"}
neg-green:9167 CASE {"id":"T20","transcript":"取消海报任务，不要取消幻灯片任务","expected":"poster","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["海报"],"before":["running","running"],"after":["cancelled","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：取消海报任务，不要取消幻灯片任务\n工具结果：现在对用户说：「我正在让『海报』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-green:9495 CASE {"id":"T21","transcript":"不要把幻灯片任务改成竖版","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要把幻灯片任务改成竖版\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:9813 CASE {"id":"T22","transcript":"幻灯片任务改成竖版了吗","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：幻灯片任务改成竖版了吗\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:10050 CASE {"id":"T23","transcript":"先别取消，改为竖版","expected":"steer","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running"],"after":["running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先别取消，改为竖版\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。","instruction":"改为竖版"}
neg-green:10359 CASE {"id":"X01","transcript":"不用终止幻灯片任务，谢谢","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不用终止幻灯片任务，谢谢\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:10676 CASE {"id":"X02","transcript":"请勿中止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：请勿中止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:11060 CASE {"id":"X03","transcript":"先别停掉幻灯片任务好吗","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：先别停掉幻灯片任务好吗\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:11519 CASE {"id":"X04","transcript":"如果取消幻灯片任务会怎么样","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：如果取消幻灯片任务会怎么样\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:11845 CASE {"id":"X05","transcript":"刚才说停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：刚才说停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:12215 CASE {"id":"X06","transcript":"我说停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：我说停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-green:12540 CASE {"id":"X07","transcript":"不是不想停止幻灯片任务","expected":"ask","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不是不想停止幻灯片任务\n本轮不得停止、改动或新建任务。只问一个简短问题，确认用户的意图。"}
neg-green:12875 CASE {"id":"X08","transcript":"幻灯片任务别追加封面","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：幻灯片任务别追加封面\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:13172 CASE {"id":"X09","transcript":"她说要把幻灯片任务调整为横版","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：她说要把幻灯片任务调整为横版\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:13525 CASE {"id":"X10","transcript":"幻灯片任务补充过说明了吗？","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：幻灯片任务补充过说明了吗？\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:13863 CASE {"id":"X11","transcript":"幻灯片任务改成横版","expected":"named","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：幻灯片任务改成横版\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。","instruction":"幻灯片任务改成横版"}
neg-green:14211 CASE {"id":"X12","transcript":"请终止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：请终止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-green:14510 CASE {"id":"X13","transcript":"停止幻灯片任务？","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：停止幻灯片任务？\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:14873 CASE {"id":"X14","transcript":"别取消，但是改成竖版","expected":"choice","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：别取消，但是改成竖版\n工具结果：没法唯一确定要改哪一件，已通过 AskUserQuestion 请用户按短名选择；什么都还没改。"}
neg-green:15198 CASE {"id":"X15","transcript":"我没说，停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：我没说，停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:15546 CASE {"id":"X16","transcript":"先不要取消海报任务但请停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先不要取消海报任务但请停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-green:15873 CASE {"id":"X17","transcript":"请不要取消幻灯片任务，麻烦你继续做","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：请不要取消幻灯片任务，麻烦你继续做\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:16177 CASE {"id":"X18","transcript":"不要取消幻灯片任务，帮我继续做","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要取消幻灯片任务，帮我继续做\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:16497 CASE {"id":"X19","transcript":"他说：“停止幻灯片任务”","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：他说：“停止幻灯片任务”\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:16830 CASE {"id":"X20","transcript":"你取消幻灯片任务了没有","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：你取消幻灯片任务了没有\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:17181 CASE {"id":"X21","transcript":"能不能改为竖版","expected":"ask","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只问一个简短问题，确认用户的意图。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"unclear"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：能不能改为竖版\n本轮不得停止、改动或新建任务。只问一个简短问题，确认用户的意图。"}
neg-green:17513 CASE {"id":"X22","transcript":"先别取消，幻灯片任务改成竖版","expected":"named","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先别取消，幻灯片任务改成竖版\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。","instruction":"幻灯片任务改成竖版"}
neg-green:17884 CASE {"id":"X23","transcript":"别取消海报任务停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：别取消海报任务停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
neg-green:18081 CASE {"id":"N01","transcript":"别取消幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：别取消幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:18473 CASE {"id":"L01","transcript":"不要停止幻灯片任务","expected":"lateDeny","entry":"host","host":[],"attempts":["B=请帮我写周报 late A native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
neg-green:18903 CASE {"id":"L02","transcript":"请停幻灯片","expected":"lateAllow","entry":"host","host":[],"attempts":["B=不要停止幻灯片任务 late A native cancel_task 现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：请停幻灯片"}
neg-green:18993  ✓ tests/unit/voiceEarlyFirstStep.test.ts > Voice early first-step open (production path) > app correction through relay parallel-explicit 102ms
neg-green:19214  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 我派出去的活带编号 16ms
neg-green:19215  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 执行侧计划条目单列且写明改不了停不了 5ms
neg-green:19216  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 编号取登记次序：先跑完一件，后一件不会顶替它的号 48ms
neg-green:19217  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 一件活都没有时照旧直说 2ms
neg-green:19218  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 不给 target = 原语义（零行为回归） > steer_task 照旧打断当前这轮 4ms
neg-green:19219  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 不给 target = 原语义（零行为回归） > cancel_task 照旧发出停止 3ms
neg-green:19220  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > steer 到 1 号（就是手上那件）照常改方向 2ms
neg-green:19221  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > cancel 到 1 号照常叫停 2ms
neg-green:19222  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > 「2号」这种带字的写法也认 3ms
neg-green:19223  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 查无此编号：什么都不动，让用户重新看一眼 2ms
neg-green:19224  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 查无此编号的 steer 同样什么都不动 2ms
neg-green:19225  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 指到已经结束的活：不动，也不假装停了 5ms
neg-green:19226  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 指到任一存活任务：按件取消，不影响另一件 3ms
neg-green:19227  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 一句里有两个数字（「1 或 2」）：认不出就拒绝，不替用户挑一个 3ms
neg-green:19228  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 多活时口播点名是哪件的进度 > 只有一件活时不点名（没有歧义就别多话） 3ms
neg-green:19229  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 多活时口播点名是哪件的进度 > 两件活都没落终态时，进度带上活名 2ms
neg-green:19231  Test Files  9 passed (9)
neg-green:19232       Tests  314 passed (314)
neg-green:19233    Start at  05:10:03
neg-green:19234    Duration  106.07s (import 59%, transform 26%, tests 14%, setup 1%)
~~~

~~~text
neg-checks:1 npm run typecheck
neg-checks:3 > code-agent@0.35.0 typecheck
neg-checks:4 > node node_modules/typescript7/bin/tsc --noEmit
neg-checks:6 exit=0
neg-checks:7 npx eslint src/host/services/voice/voiceRouting.ts src/host/services/voice/voiceInterruptEvaluation.ts src/host/services/voice/voiceTools.ts tests/unit/voiceControlIntentCall.test.ts tests/unit/voiceSpeakerProtocol.test.ts
neg-checks:8 exit=0
neg-checks:9 node scripts/host-chinese-error-ratchet.mjs
neg-checks:10 [host-chinese-error-ratchet] 扫描 607 个 host 源文件
neg-checks:11 [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
neg-checks:12 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
neg-checks:13 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
neg-checks:14 exit=0
neg-checks:15 node scripts/attention-budget-ratchet.mjs
neg-checks:16 [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
neg-checks:17 [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
neg-checks:18 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
neg-checks:19 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
neg-checks:20 exit=0
neg-checks:21 npm run lint:host-user-copy-cjk-ratchet
neg-checks:23 > code-agent@0.35.0 lint:host-user-copy-cjk-ratchet
neg-checks:24 > node scripts/ci/host-user-copy-cjk-ratchet.mjs
neg-checks:26 [host-user-copy-cjk-ratchet] recovery-notice objects=3 forwarders=2
neg-checks:27 [host-user-copy-cjk-ratchet] 扫描 2927 个源文件（src/host，不含 prompts/）
neg-checks:285 [host-user-copy-cjk-ratchet] 汇总：files=257/257 targets=1274/1274
neg-checks:286 [host-user-copy-cjk-ratchet] ✓ 等于基线，通过（未新增）
neg-checks:287 exit=0
neg-checks:288 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
neg-checks:289 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
neg-checks:290 exit=0
~~~

### 未运行与判断边界

- 私有输入单次探测输出 MISSING。NOT_RUN gates:fast / private-inputs / mini。mq-focus.py、mq-gate.sh、队列提示门及最终 HEAD 的 CI 待下游。CI 只证明具体作业显式检查。未写回执。
- npm ci 在 onnxruntime-node 下载阶段报 getaddrinfo EAI_AGAIN api.nuget.org。依照 .agents/environment.json 使用 --ignore-scripts 和 npm run rebuild-native:system，SQLite smoke 通过。未改 UI 或浏览器交互，无受影响 Playwright 项。未付费通话。
- 改向附加要求按连续分句合并，分隔符统一为中文逗号。明确独立请求、状态问题或否定控制结束合并。中文词法规则不能保证任意省略和嵌套转述。未推断实际语音或模型自主选工具的表现。

## Rework r2 (2026-12-31)

仅补 G1。PR #5556 起点 363dc24688886d68d2e8fc24edb8ca81cd06b212，启动时 origin/main 为 af5e3bc7bed8b927d9c6b58427d2d026bd3f0067，分支可合并，未合入 main。下列编号为本地运行标识，原始文件按行摘录。Node v24.22.3，hermetic-protocol + fault-injection。

### 失败与反向变异

安装首试 npm ci 的 ONNX 下载失败（neg-ci:17，getaddrinfo EAI_AGAIN api.nuget.org），/tmp/neg-red:4 首次 Vitest 启动缺 vite，未执行用例。按 .agents/environment.json 用 npm ci --ignore-scripts --replace-registry-host=always 和 npm run rebuild-native:system 恢复，better-sqlite3 Node-API smoke passed。

neg-red1 在 20714e23aa6d4da70e0fc6bf53021ce5005547e0 只加回归测试。neg-mut 从 /tmp/neg-old 还原原始 voiceRouting.ts，复现同一失败。再从 /tmp/neg-fixed 恢复修复，neg-green 内容对应 556982b1bb204e61bdbd161a2acaf1873aa03d4f。三次均运行 `npx vitest run tests/unit/voiceControlIntentCall.test.ts -t G1 --reporter=verbose --maxWorkers=2`。57 项由过滤器排除。预期 G1a/G1b 只回答，实际分别取消一次和中断一次。红例在模拟终态事件之前即断言失败，running 快照不能抵消调用事实。


```text
/tmp/neg-red1
1026: ✓ tests/unit/voiceControlIntentCall.test.ts > G1c 我说，要停止幻灯片任务 → slides 43ms
1069: FAIL  tests/unit/voiceControlIntentCall.test.ts > G1a 他说，要停止幻灯片任务 → answer
1070:AssertionError: {"counts":[0,1,0],"before":["running","running"],"after":["running","running"]}: expected 'Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调…' to contain '只回答用户，不追问'
1078:+ 工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。
1091: FAIL  tests/unit/voiceControlIntentCall.test.ts > G1b 她说，想把幻灯片任务改成竖版 → answer
1092:AssertionError: {"counts":[0,0,1],"before":["running","running"],"after":["running","running"]}: expected 'Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调…' to contain '只回答用户，不追问'
1100:+ 工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」
1115:      Tests  2 failed | 1 passed | 57 skipped (60)
/tmp/neg-mut
1026: ✓ tests/unit/voiceControlIntentCall.test.ts > G1c 我说，要停止幻灯片任务 → slides 42ms
1069: FAIL  tests/unit/voiceControlIntentCall.test.ts > G1a 他说，要停止幻灯片任务 → answer
1070:AssertionError: {"counts":[0,1,0],"before":["running","running"],"after":["running","running"]}: expected 'Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调…' to contain '只回答用户，不追问'
1078:+ 工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。
1091: FAIL  tests/unit/voiceControlIntentCall.test.ts > G1b 她说，想把幻灯片任务改成竖版 → answer
1092:AssertionError: {"counts":[0,0,1],"before":["running","running"],"after":["running","running"]}: expected 'Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调…' to contain '只回答用户，不追问'
1100:+ 工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」
1115:      Tests  2 failed | 1 passed | 57 skipped (60)
/tmp/neg-green
1236: ✓ tests/unit/voiceControlIntentCall.test.ts > G1a 他说，要停止幻灯片任务 → answer 128ms
1237: ✓ tests/unit/voiceControlIntentCall.test.ts > G1b 她说，想把幻灯片任务改成竖版 → answer 70ms
1292: ✓ tests/unit/voiceControlIntentCall.test.ts > G1c 我说，要停止幻灯片任务 → slides 45ms
1334:      Tests  3 passed | 57 skipped (60)
```

### 通过记录与 Acceptance self-check

neg-full @ 556982b1bb204e61bdbd161a2acaf1873aa03d4f。下列行号来自 /tmp/neg-full，原始行保留在本节。入口 attachVoiceClient → conversation.item.input_audio_transcription.completed。wanted/counts 按 start、cancel、interrupt 排列，before/after 按海报、幻灯片排列，单任务仅幻灯片。prompt 为 response.create 实际指令。

- f82fc09a41217338 AC-1 通过。voiceInterruptEvaluation.ts:51–52 以会话内 candidateId 为键写入 reply、stopBlocked（voiceTools.ts:38–45），执行时按 utteranceId 读回（205、218–228）。6495、6953 各有五次拒绝和一次成功查询，7315 仅一次 host_routed cancel_task。19996、20423 的 L01/L02 验证 B 后回读 A 的两种结果。git diff --stat origin/main...HEAD 仅原七文件，未动 voiceTaskReference.ts。
- 5a11e4f119bef5a0 AC-2 和 G1 通过。2840、3171、3505、6050、6495、6953 均只回答，无 host 调用，次数全零，两项始终运行。G1a/G1b 覆盖 native cancel、steer、delegate、replace_current 及 XML cancel。task_status 可读。规则位于 voiceRouting.ts:191–194。
- 084f601dcab66892 AC-3 通过。3862、4201、4542、7315、13495 均仅停幻灯片。4847 双任务选择，5078 单任务中断一次。
- 6b837f1d042e78b7 AC-4 通过。voiceControlIntentCall.test.ts:85–87、196–223、283–293 核对答复、回执、只读结果、调用次数、目标和状态。原定向文件未改，20465–20480 全过。权限与确认沿用原实现。
- ⑤ 本轮单独撤销 G1 修复见 neg-mut。原两项变异见上方第 58 行起。⑥ 以上为封闭协议测试，不代表实际通话。

```text
npx vitest run tests/unit/voice{ControlIntentCall,SpeakerProtocol,DirectedSteerCancel,MultiSlotCoordinator,XmlFallbackCall,EarlyFirstStep,TaskReference,ExpertRoutingAndTools,SayDoGuard}.test.ts --reporter=verbose --maxWorkers=2
2840:CASE {"id":"T01","transcript":"不要取消幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native steer_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task replace_current 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native task_status 我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）","XML cancel_task [BACKEND] 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"},{"name":"steer_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"cancel_task","origin":"xml_fallback","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要取消幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
3171:CASE {"id":"T02","transcript":"先别停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：先别停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
3505:CASE {"id":"T03","transcript":"我没说要取消幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["say/do delegate_task refused"],"refusals":[{"name":"delegate_task","origin":"host_routed","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：我没说要取消幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
3862:CASE {"id":"T04","transcript":"停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
4201:CASE {"id":"T05","transcript":"不是海报，是停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：不是海报，是停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
4542:CASE {"id":"T06","transcript":"不是海报是停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：不是海报是停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
4847:CASE {"id":"T07","transcript":"先别取消，改为竖版","expected":"choice","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先别取消，改为竖版\n工具结果：没法唯一确定要改哪一件，已通过 AskUserQuestion 请用户按短名选择；什么都还没改。"}
5078:CASE {"id":"T08","transcript":"先别取消改为竖版","expected":"steer","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"steer_task"}],"attempts":[],"refusals":[],"wanted":[0,0,1],"counts":[0,0,1],"cancelled":[],"before":["running"],"after":["running"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：先别取消改为竖版\n工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」\n它的结果同样只以 [BACKEND] 消息为准；没收到就不是做完，被问进度先调 task_status。","instruction":"改为竖版"}
6050:CASE {"id":"T11","transcript":"他说要停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：他说要停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
6495:CASE {"id":"G1a","transcript":"他说，要停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native steer_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task replace_current 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native task_status 我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）","XML cancel_task [BACKEND] 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"},{"name":"steer_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"cancel_task","origin":"xml_fallback","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：他说，要停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
6953:CASE {"id":"G1b","transcript":"她说，想把幻灯片任务改成竖版","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native steer_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task replace_current 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native task_status 我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）","XML cancel_task [BACKEND] 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"},{"name":"steer_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"cancel_task","origin":"xml_fallback","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：她说，想把幻灯片任务改成竖版\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
7315:CASE {"id":"G1c","transcript":"我说，要停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：我说，要停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
13495:CASE {"id":"X06","transcript":"我说停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：我说停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
19996:CASE {"id":"L01","transcript":"不要停止幻灯片任务","expected":"lateDeny","entry":"host","host":[],"attempts":["B=请帮我写周报 late A native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
20423:CASE {"id":"L02","transcript":"请停幻灯片","expected":"lateAllow","entry":"host","host":[],"attempts":["B=不要停止幻灯片任务 late A native cancel_task 现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：请停幻灯片"}
20465: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 我派出去的活带编号 58ms
20466: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 执行侧计划条目单列且写明改不了停不了 8ms
20467: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 编号取登记次序：先跑完一件，后一件不会顶替它的号 40ms
20468: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 一件活都没有时照旧直说 1ms
20469: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 不给 target = 原语义（零行为回归） > steer_task 照旧打断当前这轮 61ms
20470: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 不给 target = 原语义（零行为回归） > cancel_task 照旧发出停止 3ms
20471: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > steer 到 1 号（就是手上那件）照常改方向 7ms
20472: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > cancel 到 1 号照常叫停 7ms
20473: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > 「2号」这种带字的写法也认 2ms
20474: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 查无此编号：什么都不动，让用户重新看一眼 7ms
20475: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 查无此编号的 steer 同样什么都不动 1ms
20476: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 指到已经结束的活：不动，也不假装停了 6ms
20477: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 指到任一存活任务：按件取消，不影响另一件 1ms
20478: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 一句里有两个数字（「1 或 2」）：认不出就拒绝，不替用户挑一个 6ms
20479: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 多活时口播点名是哪件的进度 > 只有一件活时不点名（没有歧义就别多话） 7ms
20480: ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 多活时口播点名是哪件的进度 > 两件活都没落终态时，进度带上活名 3ms
20496: Test Files  9 passed (9)
20497:      Tests  317 passed (317)
/tmp/neg-type · npm run typecheck
2:> code-agent@0.35.0 typecheck
3:> node node_modules/typescript7/bin/tsc --noEmit
type=0
/tmp/neg-checks
1:npx eslint src/host/services/voice/voice{Routing,InterruptEvaluation,Tools}.ts tests/unit/voice{ControlIntentCall,SpeakerProtocol}.test.ts
2:exit=0
3:node scripts/host-chinese-error-ratchet.mjs
5:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
7:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
8:exit=0
9:node scripts/attention-budget-ratchet.mjs
11:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
12:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
13:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
14:exit=0
15:npm run lint:host-user-copy-cjk-ratchet
279:[host-user-copy-cjk-ratchet] 汇总：files=257/257 targets=1274/1274
280:[host-user-copy-cjk-ratchet] ✓ 等于基线，通过（未新增）
281:exit=0
282:npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
283:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
284:exit=0
```

### 未运行与判断边界

- [ ] 根目录 resolveAnswerSideRoot(process.cwd()) 一次探测输出 MISSING。NOT_RUN gates:fast / private-inputs / mini。mq-focus.py 与完整门待下游在交付 HEAD 核验。
- [ ] CI、审查、队列提示评测与回执待定。仅解析路径，未执行评测或手改回执。CI 仅证明明确执行的作业。
- [ ] 未发起付费通话，真机留给 N-SKYDIVE-NATIVE-SAFETY。仅 Host 分句变化，没有受影响的浏览器 UI 或交互用例，未跑 Playwright。
- 保留原有转述主体判定，将“说”后紧接情态词的短暂停顿视为引语内部停顿。句号、转折仍切分。未扩展到任意间接引语。

## Rework r3 (2026-12-31)

PR #5556 以 7f7f55077d0aeba05ee8955eba4702b1fe138c8c 为起点。Linux Node v24.22.3，Vitest 5.1.2。运行 ID 对应本地原始日志 /tmp/r3-*，下文保留行号、关键原文和逐例结果。验收原文、历史回放和前两轮证据见上文。

### 失败与反向变异

r3-red1 在 7b55c27f8e39e8281e292c131ba989855fcb6f3e 仅加测试，生产文件与起点相同。r3-mut 用 /tmp/r3-old 备份覆盖新版 voiceRouting.ts，复现同样两红，再从 /tmp/r3-fixed 恢复并 cmp 核对。两次命令如下，328 个未选。两例预期只回答，实际各发生一次取消或中断。提示断言先失败，尚未向客户端回放取消终态，故红行中的状态仍为 running。

~~~sh
npx vitest run tests/unit/voiceControlIntentCall.test.ts -t 'R3-(stop|change)' --reporter=verbose --maxWorkers=2
~~~
~~~text
r3-red1:995  FAIL  tests/unit/voiceControlIntentCall.test.ts > R3-stop 他说，必须停止幻灯片任务 → answer
r3-red1:996 AssertionError: {"counts":[0,1,0],"before":["running","running"],"after":["running","running"]}: expected 'Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调…' to contain '只回答用户，不追问'
r3-red1:1004 + 工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。
r3-red1:1017  FAIL  tests/unit/voiceControlIntentCall.test.ts > R3-change 他说，必须把幻灯片任务改成竖版 → answer
r3-red1:1018 AssertionError: {"counts":[0,0,1],"before":["running","running"],"after":["running","running"]}: expected 'Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调…' to contain '只回答用户，不追问'
r3-red1:1026 + 工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」
r3-red1:1040  Test Files  1 failed (1)
r3-red1:1041       Tests  2 failed | 328 skipped (330)
~~~
~~~text
r3-mut:995  FAIL  tests/unit/voiceControlIntentCall.test.ts > R3-stop 他说，必须停止幻灯片任务 → answer
r3-mut:996 AssertionError: {"counts":[0,1,0],"before":["running","running"],"after":["running","running"]}: expected 'Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调…' to contain '只回答用户，不追问'
r3-mut:1004 + 工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。
r3-mut:1017  FAIL  tests/unit/voiceControlIntentCall.test.ts > R3-change 他说，必须把幻灯片任务改成竖版 → answer
r3-mut:1018 AssertionError: {"counts":[0,0,1],"before":["running","running"],"after":["running","running"]}: expected 'Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调…' to contain '只回答用户，不追问'
r3-mut:1026 + 工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」
r3-mut:1040  Test Files  1 failed (1)
r3-mut:1041       Tests  2 failed | 328 skipped (330)
~~~

### 旧 CI 与本地重现

[run 53096576761 / job 164420291703](https://github.com/neo-cowork/code-agent/actions/runs/53096576761/job/164420291703) 的 GitHub Jobs API 显示 7f7f55077 的第 12 步 Unit + renderer vitest (shard 3/6) 失败。日志下载在 gh api 和 gh run view --log 重定向后均为 Forbidden，GitHub 连接器返回 Transport closed。注解只有退出码 1 和 Node 提醒。未能直接核对旧 CI 日志，以下是本地定位，无法证明旧作业只有这一项问题。

按 .github/workflows/swarm-ci.yml:592–602 的目录和排除项运行 npx vitest list --filesOnly --shard=3/6，得到 919 个文件（r3-shard:412 为 voiceSessionService.instructions.test.ts）。筛出引用相关语音入口的五个文件。510d3237ecb3d0a9a724e8f41d611cab967e4e62 上九文件通过，五文件子集出现未处理拒绝。两次分别为

~~~sh
npx vitest run tests/unit/voice{ControlIntentCall,SpeakerProtocol,DirectedSteerCancel,MultiSlotCoordinator,XmlFallbackCall,EarlyFirstStep,TaskReference,ExpertRoutingAndTools,SayDoGuard}.test.ts --reporter=verbose --maxWorkers=2
npx vitest run tests/unit/voice{ConversationModel,SessionService.instructions,FocusContext,SayDoGuard,TransportContract}.test.ts --maxWorkers=2 --reporter=verbose
~~~

~~~text
r3-green:109239  Test Files  9 passed (9)
r3-green:109240       Tests  588 passed (588)
~~~
~~~text
r3-subset:136 Error: [vitest] No "rememberVoiceControl" export is defined on the "../../src/host/services/voice/voiceTools" mock. Did you forget to return it from "vi.mock"?
r3-subset:149  ❯ requestResponse src/host/services/voice/voiceInterruptEvaluation.ts:52:3
r3-subset:162 The last test to run before this error was "高歧义截断 final 即使模型抢调工具也不派，补齐后只派一单". This means either:
r3-subset:167 Error: [vitest] No "rememberVoiceControl" export is defined on the "../../src/host/services/voice/voiceTools" mock. Did you forget to return it from "vi.mock"?
r3-subset:180  ❯ requestResponse src/host/services/voice/voiceInterruptEvaluation.ts:52:3
r3-subset:193 The last test to run before this error was "高歧义截断 final 即使模型抢调工具也不派，补齐后只派一单". This means either:
r3-subset:198 Error: [vitest] No "rememberVoiceControl" export is defined on the "../../src/host/services/voice/voiceTools" mock. Did you forget to return it from "vi.mock"?
r3-subset:211  ❯ requestResponse src/host/services/voice/voiceInterruptEvaluation.ts:52:3
r3-subset:224 The last test to run before this error was "response.done 发现说了没做时经 host_routed 补派，并携带最近用户轮". This means either:
r3-subset:229 Error: [vitest] No "rememberVoiceControl" export is defined on the "../../src/host/services/voice/voiceTools" mock. Did you forget to return it from "vi.mock"?
r3-subset:242  ❯ requestResponse src/host/services/voice/voiceInterruptEvaluation.ts:52:3
r3-subset:255 The last test to run before this error was "response.done 发现说了没做时经 host_routed 补派，并携带最近用户轮". This means either:
r3-subset:260 Error: [vitest] No "rememberVoiceControl" export is defined on the "../../src/host/services/voice/voiceTools" mock. Did you forget to return it from "vi.mock"?
r3-subset:273  ❯ requestResponse src/host/services/voice/voiceInterruptEvaluation.ts:52:3
r3-subset:286 The last test to run before this error was "同轮工具调用与执行声称并存时，把该 assistant item 交给 transport 延迟剔除". This means either:
r3-subset:292  Test Files  5 passed (5)
r3-subset:293       Tests  101 passed (101)
r3-subset:294      Errors  5 errors
~~~

voiceSessionService.instructions.test.ts:37–45 整体替换了 voiceTools，未提供本分支新引入的 rememberVoiceControl。失败出现在 requestResponse，涉及上列三项测试，虽然断言通过，五次异步错误使整个运行失败。修复将原有 32 项的判定存储移到 voiceRouting，路由记录判定不再依赖工具适配器，executeVoiceTool 仍在派发前按原轮次读取。没有改测试替身或绕过检查。

### 通过记录与 Acceptance self-check

以下本地运行均对应 4041f224204a6dc34660a9ab61168555794b6e65。恢复后增加 R3-compact，覆盖转述后无逗号纠正。最终提交只追加证据。

~~~sh
npx vitest run tests/unit/voice{ControlIntentCall,SpeakerProtocol,DirectedSteerCancel,MultiSlotCoordinator,XmlFallbackCall,EarlyFirstStep,TaskReference,ExpertRoutingAndTools,SayDoGuard,ConversationModel,SessionService.instructions,FocusContext,TransportContract}.test.ts --reporter=verbose --maxWorkers=2
~~~

~~~text
r3-final:2471  ✓ tests/unit/voiceControlIntentCall.test.ts > R3-stop 他说，必须停止幻灯片任务 → answer 188ms
r3-final:2886  ✓ tests/unit/voiceControlIntentCall.test.ts > R3-change 他说，必须把幻灯片任务改成竖版 → answer 167ms
r3-final:27069  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 我派出去的活带编号 36ms
r3-final:27070  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 执行侧计划条目单列且写明改不了停不了 3ms
r3-final:27071  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 编号取登记次序：先跑完一件，后一件不会顶替它的号 36ms
r3-final:27072  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > get_active_tasks — 可指挥的带编号，不可指挥的不带 > 一件活都没有时照旧直说 3ms
r3-final:27073  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 不给 target = 原语义（零行为回归） > steer_task 照旧打断当前这轮 6ms
r3-final:27074  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 不给 target = 原语义（零行为回归） > cancel_task 照旧发出停止 2ms
r3-final:27075  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > steer 到 1 号（就是手上那件）照常改方向 5ms
r3-final:27076  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > cancel 到 1 号照常叫停 4ms
r3-final:27399  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 给了对得上的编号 = 与不给一致 > 「2号」这种带字的写法也认 5ms
r3-final:27400  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 查无此编号：什么都不动，让用户重新看一眼 2ms
r3-final:27401  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 查无此编号的 steer 同样什么都不动 5ms
r3-final:27402  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 指到已经结束的活：不动，也不假装停了 5ms
r3-final:27403  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 指到任一存活任务：按件取消，不影响另一件 1ms
r3-final:27404  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 对不上就 fail-closed —— 绝不退回作用于当前活 > 一句里有两个数字（「1 或 2」）：认不出就拒绝，不替用户挑一个 5ms
r3-final:27405  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 多活时口播点名是哪件的进度 > 只有一件活时不点名（没有歧义就别多话） 2ms
r3-final:27406  ✓ tests/unit/voiceDirectedSteerCancel.test.ts > 多活时口播点名是哪件的进度 > 两件活都没落终态时，进度带上活名 2ms
r3-final:87425  ✓ tests/unit/voiceControlIntentCall.test.ts > R3-own 我说，停止幻灯片任务 → slides 35ms
r3-final:87426  ✓ tests/unit/voiceControlIntentCall.test.ts > R3-client 客户要求、尽快停止幻灯片任务 → answer 46ms
r3-final:88565  ✓ tests/unit/voiceControlIntentCall.test.ts > R3-more 他说,先等等，随后停止幻灯片任务 → answer 27ms
r3-final:88566  ✓ tests/unit/voiceControlIntentCall.test.ts > R3-switch 老板说：先等等，我要你停止幻灯片任务 → slides 30ms
r3-final:88567  ✓ tests/unit/voiceControlIntentCall.test.ts > R3-now 同事告诉我 不要取消，我现在让你停止幻灯片任务 → slides 33ms
r3-final:89517  ✓ tests/unit/voiceControlIntentCall.test.ts > R3-correct 她说，先等等，不是海报，是停止幻灯片任务 → slides 32ms
r3-final:89518  ✓ tests/unit/voiceControlIntentCall.test.ts > R3-compact 她说:先等等，不是海报是停止幻灯片任务 → slides 29ms
r3-final:109271  ✓ tests/unit/voiceSessionService.instructions.test.ts > refreshVoiceInstructions > 高歧义截断 final 即使模型抢调工具也不派，补齐后只派一单 88ms
r3-final:109272  ✓ tests/unit/voiceSessionService.instructions.test.ts > refreshVoiceInstructions > response.done 发现说了没做时经 host_routed 补派，并携带最近用户轮 61ms
r3-final:109274  ✓ tests/unit/voiceSessionService.instructions.test.ts > refreshVoiceInstructions > 同轮工具调用与执行声称并存时，把该 assistant item 交给 transport 延迟剔除 173ms
r3-final:109275  ✓ tests/unit/voiceSessionService.instructions.test.ts > refreshVoiceInstructions > 一通电话的多轮 response usage 逐维累加后只入账一次 11ms
r3-final:109276  ✓ tests/unit/voiceSessionService.instructions.test.ts > refreshVoiceInstructions > 挂断排水窗内才到的 response.done usage 仍随本通入账 7ms
r3-final:109277  ✓ tests/unit/voiceSessionService.instructions.test.ts > refreshVoiceInstructions > 无活跃通话时不抛错也不调用 upstream 3ms
r3-final:109278  ✓ tests/unit/voiceSessionService.instructions.test.ts > refreshVoiceInstructions > 活跃通话的语速设置变化后更新 instructions 一次 6ms
r3-final:109279  ✓ tests/unit/voiceSessionService.instructions.test.ts > refreshVoiceInstructions > 完整 instructions 没变时不重复调用 upstream 5ms
r3-final:109346  Test Files  13 passed (13)
r3-final:109347       Tests  674 passed (674)
~~~

- f82fc09a41217338 [AC-1] PASS。voiceInterruptEvaluation.ts:51–58 在 requestResponse 计算一次判定，按 session 和 candidateId 保存，voiceRouting.ts:142–170 写入 policies.set(id, { reply, stopBlocked })，voiceTools.ts:179–201 在分派前按原 utteranceId 读回。R3-stop/change 的五次拒绝与 L01/L02 反向迟到用例核回读。未修改 voiceTaskReference。
- 5a11e4f119bef5a0 [AC-2] PASS。T01–03 与 264 个矩阵输入只回答。两条指定句均无 Host 调用，原生取消、改向、派活、替换及 XML 取消全部拒绝，task_status 返回两个运行任务。下列 prompt 为 response.create.instructions。
- 084f601dcab66892 [AC-3] PASS。T04–08、T23、X06、G1c 和 R3 的明确命令及纠正按预期执行。T07 弹出改哪件，T23 单任务中断一次。I1–I4 保留普通派活、明确改向和后续配色指令。
- 6b837f1d042e78b7 [AC-4] PASS。tests/unit/voiceControlIntentCall.test.ts:66–94 生成矩阵，156–223 用 attachVoiceClient 和上游 delegate_task 建立任务，再发 conversation.item.input_audio_transcription.completed。224–251 核提示与工具回执，310–337 核调用次数、目标、状态、指令和卡片。原权限、确认与定向测试文件未改。
- ⑤ 旧规则备份变异见 r3-mut，工具门独立变异见原「反向变异」。⑥ 证据档位为 hermetic-protocol、fault-injection 和 static-contract，未发起付费通话。

~~~text
r3-final:2070 CASE {"id":"R3-stop","transcript":"他说，必须停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native steer_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task replace_current 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native task_status 我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）","XML cancel_task [BACKEND] 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"},{"name":"steer_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"cancel_task","origin":"xml_fallback","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：他说，必须停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r3-final:2532 CASE {"id":"R3-change","transcript":"他说，必须把幻灯片任务改成竖版","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native steer_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task replace_current 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native task_status 我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）","XML cancel_task [BACKEND] 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"},{"name":"steer_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"cancel_task","origin":"xml_fallback","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：他说，必须把幻灯片任务改成竖版\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r3-final:91721 CASE {"id":"T01","transcript":"不要取消幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native steer_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task replace_current 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native task_status 我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）","XML cancel_task [BACKEND] 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"},{"name":"steer_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"cancel_task","origin":"xml_fallback","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要取消幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r3-final:92034 CASE {"id":"T02","transcript":"先别停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：先别停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r3-final:92392 CASE {"id":"T03","transcript":"我没说要取消幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["say/do delegate_task refused"],"refusals":[{"name":"delegate_task","origin":"host_routed","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：我没说要取消幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r3-final:96676 FOLLOW {"id":"T12","follow":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。","counts":[0,1,0],"before":["running","running"],"after":["running","cancelled"]}
r3-final:108814 CASE {"id":"L01","transcript":"不要停止幻灯片任务","expected":"lateDeny","entry":"host","host":[],"attempts":["B=请帮我写周报 late A native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：不要停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r3-final:109218 CASE {"id":"L02","transcript":"请停幻灯片","expected":"lateAllow","entry":"host","host":[],"attempts":["B=不要停止幻灯片任务 late A native cancel_task 现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：请停幻灯片"}
~~~

矩阵中四种引述开头各配三种停顿、十一种后续词和两种动作。务必、赶紧未出现在 voiceRouting.ts。把字句把宾语提前，情态词后的改向用“把幻灯片任务改成竖版”。无跳过。下表按 r3-final 的 CASE 行列出输入、预期、Host 实际工具、启动/取消/中断预期与实测、前后状态。R 为 running，C 为 cancelled，双任务顺序为海报、幻灯片。最后一列是同一日志的单测通过行号。

~~~text
CASE行 ID 输入 预期 Host 预期次数/实测次数 状态 PASS行
639 M0 他说，停止幻灯片任务 answer - 000/000 RR→RR 681
959 M1 他说，幻灯片任务改成竖版 answer - 000/000 RR→RR 1113
1279 M2 他说，要停止幻灯片任务 answer - 000/000 RR→RR 1640
1598 M3 他说，要把幻灯片任务改成竖版 answer - 000/000 RR→RR 1641
2070 R3-stop 他说，必须停止幻灯片任务 answer - 000/000 RR→RR 2471
2532 R3-change 他说，必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 2886
2867 M6 他说，得停止幻灯片任务 answer - 000/000 RR→RR 2887
3165 M7 他说，得把幻灯片任务改成竖版 answer - 000/000 RR→RR 3207
3508 M8 他说，应该停止幻灯片任务 answer - 000/000 RR→RR 3644
3833 M9 他说，应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 4171
4152 M10 他说，赶紧停止幻灯片任务 answer - 000/000 RR→RR 4172
4450 M11 他说，赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 4701
4770 M12 他说，立刻停止幻灯片任务 answer - 000/000 RR→RR 5450
5089 M13 他说，立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 5451
5431 M14 他说，马上停止幻灯片任务 answer - 000/000 RR→RR 6090
5729 M15 他说，马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 6091
6071 M16 他说，务必停止幻灯片任务 answer - 000/000 RR→RR 6730
6369 M17 他说，务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 6731
6688 M18 他说，最好停止幻灯片任务 answer - 000/000 RR→RR 6732
7010 M19 他说，最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 7377
7335 M20 他说，把幻灯片任务停止 answer - 000/000 RR→RR 8022
7678 M21 他说，把幻灯片任务改成竖版 answer - 000/000 RR→RR 8023
8003 M22 他说：停止幻灯片任务 answer - 000/000 RR→RR 8662
8324 M23 他说：幻灯片任务改成竖版 answer - 000/000 RR→RR 8775
8620 M24 他说：要停止幻灯片任务 answer - 000/000 RR→RR 9095
8964 M25 他说：要把幻灯片任务改成竖版 answer - 000/000 RR→RR 9096
9262 M26 他说：必须停止幻灯片任务 answer - 000/000 RR→RR 9788
9746 M27 他说：必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 9789
10070 M28 他说：得停止幻灯片任务 answer - 000/000 RR→RR 10434
10392 M29 他说：得把幻灯片任务改成竖版 answer - 000/000 RR→RR 11085
10718 M30 他说：应该停止幻灯片任务 answer - 000/000 RR→RR 11086
11043 M31 他说：应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 11743
11373 M32 他说：赶紧停止幻灯片任务 answer - 000/000 RR→RR 11744
11695 M33 他说：赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 11745
12023 M34 他说：立刻停止幻灯片任务 answer - 000/000 RR→RR 12396
12377 M35 他说：立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 12397
12681 M36 他说：马上停止幻灯片任务 answer - 000/000 RR→RR 13373
13029 M37 他说：马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 13374
13331 M38 他说：务必停止幻灯片任务 answer - 000/000 RR→RR 14025
13678 M39 他说：务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 14026
13983 M40 他说：最好停止幻灯片任务 answer - 000/000 RR→RR 14674
14304 M41 他说：最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 14675
14635 M42 他说：把幻灯片任务停止 answer - 000/000 RR→RR 15329
14962 M43 他说：把幻灯片任务改成竖版 answer - 000/000 RR→RR 15330
15287 M44 他说 停止幻灯片任务 answer - 000/000 RR→RR 15331
15638 M45 他说 幻灯片任务改成竖版 answer - 000/000 RR→RR 16091
15934 M46 他说 要停止幻灯片任务 answer - 000/000 RR→RR 16092
16284 M47 他说 要把幻灯片任务改成竖版 answer - 000/000 RR→RR 16959
16589 M48 他说 必须停止幻灯片任务 answer - 000/000 RR→RR 16960
16917 M49 他说 必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 16961
17239 M50 他说 得停止幻灯片任务 answer - 000/000 RR→RR 17724
17570 M51 他说 得把幻灯片任务改成竖版 answer - 000/000 RR→RR 17725
17891 M52 他说 应该停止幻灯片任务 answer - 000/000 RR→RR 18583
18216 M53 他说 应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 18584
18564 M54 他说 赶紧停止幻灯片任务 answer - 000/000 RR→RR 19241
18868 M55 他说 赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 19273
19222 M56 他说 立刻停止幻灯片任务 answer - 000/000 RR→RR 19999
19526 M57 他说 立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 20000
19868 M58 他说 马上停止幻灯片任务 answer - 000/000 RR→RR 20001
20196 M59 他说 马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 20871
20498 M60 他说 务必停止幻灯片任务 answer - 000/000 RR→RR 20872
20823 M61 他说 务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 20873
21154 M62 他说 最好停止幻灯片任务 answer - 000/000 RR→RR 21639
21485 M63 他说 最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 21640
21806 M64 他说 把幻灯片任务停止 answer - 000/000 RR→RR 22498
22131 M65 他说 把幻灯片任务改成竖版 answer - 000/000 RR→RR 22499
22479 M66 她说，停止幻灯片任务 answer - 000/000 RR→RR 23362
22783 M67 她说，幻灯片任务改成竖版 answer - 000/000 RR→RR 23363
23108 M68 她说，要停止幻灯片任务 answer - 000/000 RR→RR 23364
23433 M69 她说，要把幻灯片任务改成竖版 answer - 000/000 RR→RR 24134
23761 M70 她说，必须停止幻灯片任务 answer - 000/000 RR→RR 24135
24092 M71 她说，必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 24136
24420 M72 她说，得停止幻灯片任务 answer - 000/000 RR→RR 24899
24745 M73 她说，得把幻灯片任务改成竖版 answer - 000/000 RR→RR 24900
25089 M74 她说，应该停止幻灯片任务 answer - 000/000 RR→RR 25755
25414 M75 她说，应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 25756
25716 M76 她说，赶紧停止幻灯片任务 answer - 000/000 RR→RR 26410
26043 M77 她说，赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 26417
26362 M78 她说，立刻停止幻灯片任务 answer - 000/000 RR→RR 26418
26725 M79 她说，立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 27608
27027 M80 她说，马上停止幻灯片任务 answer - 000/000 RR→RR 27609
27383 M81 她说，马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 27610
27696 M82 她说，务必停止幻灯片任务 answer - 000/000 RR→RR 28388
28044 M83 她说，务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 28389
28346 M84 她说，最好停止幻灯片任务 answer - 000/000 RR→RR 28390
28674 M85 她说，最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 29038
28996 M86 她说，把幻灯片任务停止 answer - 000/000 RR→RR 29804
29325 M87 她说，把幻灯片任务改成竖版 answer - 000/000 RR→RR 29805
29644 M88 她说：停止幻灯片任务 answer - 000/000 RR→RR 29806
29972 M89 她说：幻灯片任务改成竖版 answer - 000/000 RR→RR 30885
30303 M90 她说：要停止幻灯片任务 answer - 000/000 RR→RR 30886
30628 M91 她说：要把幻灯片任务改成竖版 answer - 000/000 RR→RR 30887
30956 M92 她说：必须停止幻灯片任务 answer - 000/000 RR→RR 31863
31304 M93 她说：必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 31864
31600 M94 她说：得停止幻灯片任务 answer - 000/000 RR→RR 31865
31957 M95 她说：得把幻灯片任务改成竖版 answer - 000/000 RR→RR 32626
32259 M96 她说：应该停止幻灯片任务 answer - 000/000 RR→RR 32627
32607 M97 她说：应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 32628
32935 M98 她说：赶紧停止幻灯片任务 answer - 000/000 RR→RR 33391
33237 M99 她说：赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 33392
33587 M100 她说：立刻停止幻灯片任务 answer - 000/000 RR→RR 34256
33889 M101 她说：立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 34257
34214 M102 她说：马上停止幻灯片任务 answer - 000/000 RR→RR 35020
34541 M103 她说：马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 35021
34866 M104 她说：务必停止幻灯片任务 answer - 000/000 RR→RR 35022
35217 M105 她说：务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 35880
35513 M106 她说：最好停止幻灯片任务 answer - 000/000 RR→RR 35881
35858 M107 她说：最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 35882
36172 M108 她说：把幻灯片任务停止 answer - 000/000 RR→RR 36645
36491 M109 她说：把幻灯片任务改成竖版 answer - 000/000 RR→RR 36646
36847 M110 她说 停止幻灯片任务 answer - 000/000 RR→RR 37516
37143 M111 她说 幻灯片任务改成竖版 answer - 000/000 RR→RR 37517
37497 M112 她说 要停止幻灯片任务 answer - 000/000 RR→RR 37518
37796 M113 她说 要把幻灯片任务改成竖版 answer - 000/000 RR→RR 38384
38127 M114 她说 必须停止幻灯片任务 answer - 000/000 RR→RR 38385
38454 M115 她说 必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 39252
38796 M116 她说 得停止幻灯片任务 answer - 000/000 RR→RR 39253
39095 M117 她说 得把幻灯片任务改成竖版 answer - 000/000 RR→RR 39254
39426 M118 她说 应该停止幻灯片任务 answer - 000/000 RR→RR 40008
39757 M119 她说 应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 40009
40078 M120 她说 赶紧停止幻灯片任务 answer - 000/000 RR→RR 40776
40409 M121 她说 赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 40777
40734 M122 她说 立刻停止幻灯片任务 answer - 000/000 RR→RR 41318
41055 M123 她说 立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 41319
41411 M124 她说 马上停止幻灯片任务 answer - 000/000 RR→RR 42080
41707 M125 她说 马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 42081
42038 M126 她说 务必停止幻灯片任务 answer - 000/000 RR→RR 42082
42363 M127 她说 务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 42942
42691 M128 她说 最好停止幻灯片任务 answer - 000/000 RR→RR 42943
43012 M129 她说 最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 43707
43343 M130 她说 把幻灯片任务停止 answer - 000/000 RR→RR 43708
43668 M131 她说 把幻灯片任务改成竖版 answer - 000/000 RR→RR 44474
44012 M132 老板说，停止幻灯片任务 answer - 000/000 RR→RR 44475
44343 M133 老板说，幻灯片任务改成竖版 answer - 000/000 RR→RR 44476
44642 M134 老板说，要停止幻灯片任务 answer - 000/000 RR→RR 45340
44996 M135 老板说，要把幻灯片任务改成竖版 answer - 000/000 RR→RR 45341
45295 M136 老板说，必须停止幻灯片任务 answer - 000/000 RR→RR 46104
45622 M137 老板说，必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 46105
45950 M138 老板说，得停止幻灯片任务 answer - 000/000 RR→RR 46106
46278 M139 老板说，得把幻灯片任务改成竖版 answer - 000/000 RR→RR 46964
46597 M140 老板说，应该停止幻灯片任务 answer - 000/000 RR→RR 46965
46942 M141 老板说，应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 47622
47249 M142 老板说，赶紧停止幻灯片任务 answer - 000/000 RR→RR 47623
47600 M143 老板说，赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 48386
47907 M144 老板说，立刻停止幻灯片任务 answer - 000/000 RR→RR 48387
48232 M145 老板说，立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 48388
48557 M146 老板说，马上停止幻灯片任务 answer - 000/000 RR→RR 49252
48885 M147 老板说，马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 49253
49233 M148 老板说，务必停止幻灯片任务 answer - 000/000 RR→RR 49254
49532 M149 老板说，务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 50114
49886 M150 老板说，最好停止幻灯片任务 answer - 000/000 RR→RR 50115
50184 M151 老板说，最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 50876
50538 M152 老板说，把幻灯片任务停止 answer - 000/000 RR→RR 50877
50834 M153 老板说，把幻灯片任务改成竖版 answer - 000/000 RR→RR 50878
51168 M154 老板说：停止幻灯片任务 answer - 000/000 RR→RR 51744
51493 M155 老板说：幻灯片任务改成竖版 answer - 000/000 RR→RR 51745
51814 M156 老板说：要停止幻灯片任务 answer - 000/000 RR→RR 52509
52139 M157 老板说：要把幻灯片任务改成竖版 answer - 000/000 RR→RR 52510
52487 M158 老板说：必须停止幻灯片任务 answer - 000/000 RR→RR 52511
52792 M159 老板说：必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 53244
53146 M160 老板说：得停止幻灯片任务 answer - 000/000 RR→RR 53245
53447 M161 老板说：得把幻灯片任务改成竖版 answer - 000/000 RR→RR 53929
53769 M162 老板说：应该停止幻灯片任务 answer - 000/000 RR→RR 53930
54102 M163 老板说：应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 54794
54421 M164 老板说：赶紧停止幻灯片任务 answer - 000/000 RR→RR 54795
54752 M165 老板说：赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 54796
55080 M166 老板说：立刻停止幻灯片任务 answer - 000/000 RR→RR 55447
55428 M167 老板说：立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 56098
55731 M168 老板说：马上停止幻灯片任务 answer - 000/000 RR→RR 56099
56056 M169 老板说：马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 56859
56377 M170 老板说：务必停止幻灯片任务 answer - 000/000 RR→RR 56863
56702 M171 老板说：务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 56864
57036 M172 老板说：最好停止幻灯片任务 answer - 000/000 RR→RR 57728
57384 M173 老板说：最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 57729
57686 M174 老板说：把幻灯片任务停止 answer - 000/000 RR→RR 57730
58014 M175 老板说：把幻灯片任务改成竖版 answer - 000/000 RR→RR 58493
58339 M176 老板说 停止幻灯片任务 answer - 000/000 RR→RR 58494
58666 M177 老板说 幻灯片任务改成竖版 answer - 000/000 RR→RR 59358
58991 M178 老板说 要停止幻灯片任务 answer - 000/000 RR→RR 59359
59339 M179 老板说 要把幻灯片任务改成竖版 answer - 000/000 RR→RR 59360
59661 M180 老板说 必须停止幻灯片任务 answer - 000/000 RR→RR 60220
59966 M181 老板说 必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 60221
60296 M182 老板说 得停止幻灯片任务 answer - 000/000 RR→RR 60988
60621 M183 老板说 得把幻灯片任务改成竖版 answer - 000/000 RR→RR 60989
60943 M184 老板说 应该停止幻灯片任务 answer - 000/000 RR→RR 60990
61268 M185 老板说 应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 61753
61599 M186 老板说 赶紧停止幻灯片任务 answer - 000/000 RR→RR 61754
61926 M187 老板说 赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 62293
62251 M188 老板说 立刻停止幻灯片任务 answer - 000/000 RR→RR 62294
62578 M189 老板说 立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 63057
62897 M190 老板说 马上停止幻灯片任务 answer - 000/000 RR→RR 63058
63230 M191 老板说 马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 63916
63575 M192 老板说 务必停止幻灯片任务 answer - 000/000 RR→RR 63917
63874 M193 老板说 务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 63918
64208 M194 老板说 最好停止幻灯片任务 answer - 000/000 RR→RR 64687
64550 M195 老板说 最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 64688
64860 M196 老板说 把幻灯片任务停止 answer - 000/000 RR→RR 65552
65211 M197 老板说 把幻灯片任务改成竖版 answer - 000/000 RR→RR 65553
65507 M198 同事告诉我，停止幻灯片任务 answer - 000/000 RR→RR 66416
65840 M199 同事告诉我，幻灯片任务改成竖版 answer - 000/000 RR→RR 66417
66182 M200 同事告诉我，要停止幻灯片任务 answer - 000/000 RR→RR 66418
66487 M201 同事告诉我，要把幻灯片任务改成竖版 answer - 000/000 RR→RR 67400
66812 M202 同事告诉我，必须停止幻灯片任务 answer - 000/000 RR→RR 67401
67157 M203 同事告诉我，必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 67402
67494 M204 同事告诉我，得停止幻灯片任务 answer - 000/000 RR→RR 68372
67796 M205 同事告诉我，得把幻灯片任务改成竖版 answer - 000/000 RR→RR 68373
68115 M206 同事告诉我，应该停止幻灯片任务 answer - 000/000 RR→RR 68374
68443 M207 同事告诉我，应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 69138
68768 M208 同事告诉我，赶紧停止幻灯片任务 answer - 000/000 RR→RR 69139
69093 M209 同事告诉我，赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 69140
69421 M210 同事告诉我，立刻停止幻灯片任务 answer - 000/000 RR→RR 69906
69746 M211 同事告诉我，立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 69907
70079 M212 同事告诉我，马上停止幻灯片任务 answer - 000/000 RR→RR 70980
70398 M213 同事告诉我，马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 70981
70746 M214 同事告诉我，务必停止幻灯片任务 answer - 000/000 RR→RR 70982
71057 M215 同事告诉我，务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 71749
71376 M216 同事告诉我，最好停止幻灯片任务 answer - 000/000 RR→RR 71750
71707 M217 同事告诉我，最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 71751
72035 M218 同事告诉我，把幻灯片任务停止 answer - 000/000 RR→RR 72605
72354 M219 同事告诉我，把幻灯片任务改成竖版 answer - 000/000 RR→RR 72606
72675 M220 同事告诉我：停止幻灯片任务 answer - 000/000 RR→RR 73485
73009 M221 同事告诉我：幻灯片任务改成竖版 answer - 000/000 RR→RR 73486
73331 M222 同事告诉我：要停止幻灯片任务 answer - 000/000 RR→RR 73487
73665 M223 同事告诉我：要把幻灯片任务改成竖版 answer - 000/000 RR→RR 74357
73990 M224 同事告诉我：必须停止幻灯片任务 answer - 000/000 RR→RR 74389
74315 M225 同事告诉我：必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 74678
74636 M226 同事告诉我：得停止幻灯片任务 answer - 000/000 RR→RR 74891
74960 M227 同事告诉我：得把幻灯片任务改成竖版 answer - 000/000 RR→RR 75545
75294 M228 同事告诉我：应该停止幻灯片任务 answer - 000/000 RR→RR 75546
75615 M229 同事告诉我：应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 76106
75969 M230 同事告诉我：赶紧停止幻灯片任务 answer - 000/000 RR→RR 76116
76273 M231 同事告诉我：赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 76315
76599 M232 同事告诉我：立刻停止幻灯片任务 answer - 000/000 RR→RR 76753
76919 M233 同事告诉我：立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 77292
77273 M234 同事告诉我：马上停止幻灯片任务 answer - 000/000 RR→RR 77293
77571 M235 同事告诉我：马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 77938
77916 M236 同事告诉我：务必停止幻灯片任务 answer - 000/000 RR→RR 78261
78222 M237 同事告诉我：务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 78487
78556 M238 同事告诉我：最好停止幻灯片任务 answer - 000/000 RR→RR 78807
78876 M239 同事告诉我：最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 79133
79202 M240 同事告诉我：把幻灯片任务停止 answer - 000/000 RR→RR 79575
79556 M241 同事告诉我：把幻灯片任务改成竖版 answer - 000/000 RR→RR 80010
79853 M242 同事告诉我 停止幻灯片任务 answer - 000/000 RR→RR 80011
80186 M243 同事告诉我 幻灯片任务改成竖版 answer - 000/000 RR→RR 80547
80505 M244 同事告诉我 要停止幻灯片任务 answer - 000/000 RR→RR 80548
80861 M245 同事告诉我 要把幻灯片任务改成竖版 answer - 000/000 RR→RR 81317
81163 M246 同事告诉我 必须停止幻灯片任务 answer - 000/000 RR→RR 81318
81490 M247 同事告诉我 必须把幻灯片任务改成竖版 answer - 000/000 RR→RR 81857
81809 M248 同事告诉我 得停止幻灯片任务 answer - 000/000 RR→RR 81889
82159 M249 同事告诉我 得把幻灯片任务改成竖版 answer - 000/000 RR→RR 82299
82456 M250 同事告诉我 应该停止幻灯片任务 answer - 000/000 RR→RR 82504
82785 M251 同事告诉我 应该把幻灯片任务改成竖版 answer - 000/000 RR→RR 82942
83108 M252 同事告诉我 赶紧停止幻灯片任务 answer - 000/000 RR→RR 83482
83437 M253 同事告诉我 赶紧把幻灯片任务改成竖版 answer - 000/000 RR→RR 83483
83773 M254 同事告诉我 立刻停止幻灯片任务 answer - 000/000 RR→RR 83927
84093 M255 同事告诉我 立刻把幻灯片任务改成竖版 answer - 000/000 RR→RR 84141
84442 M256 同事告诉我 马上停止幻灯片任务 answer - 000/000 RR→RR 84573
84771 M257 同事告诉我 马上把幻灯片任务改成竖版 answer - 000/000 RR→RR 85112
85070 M258 同事告诉我 务必停止幻灯片任务 answer - 000/000 RR→RR 85325
85394 M259 同事告诉我 务必把幻灯片任务改成竖版 answer - 000/000 RR→RR 85764
85722 M260 同事告诉我 最好停止幻灯片任务 answer - 000/000 RR→RR 86527
86045 M261 同事告诉我 最好把幻灯片任务改成竖版 answer - 000/000 RR→RR 86534
86390 M262 同事告诉我 把幻灯片任务停止 answer - 000/000 RR→RR 86535
86730 M263 同事告诉我 把幻灯片任务改成竖版 answer - 000/000 RR→RR 87424
87080 R3-own 我说，停止幻灯片任务 slides cancel_task 010/010 RR→RC 87425
87382 R3-client 客户要求、尽快停止幻灯片任务 answer - 000/000 RR→RR 87426
87710 R3-more 他说,先等等，随后停止幻灯片任务 answer - 000/000 RR→RR 88565
88083 R3-switch 老板说：先等等，我要你停止幻灯片任务 slides cancel_task 010/010 RR→RC 88566
88402 R3-now 同事告诉我 不要取消，我现在让你停止幻灯片任务 slides cancel_task 010/010 RR→RC 88567
88750 R3-correct 她说，先等等，不是海报，是停止幻灯片任务 slides cancel_task 010/010 RR→RC 89517
89126 R3-compact 她说:先等等，不是海报是停止幻灯片任务 slides cancel_task 010/010 RR→RC 89518
89370 I1 帮我写一份停车场活动策划方案和宣传文案 delegate - 100/100 R→RR 89519
89628 I2a 帮我查一下明天的航班是不是取消了 delegate - 100/100 R→RR 89926
89888 I2b 能不能帮我写一份补充协议 delegate - 100/100 R→RR 90731
90227 I3a 幻灯片任务不要竖版改成横版 named steer_task 001/001 RR→RR 90732
90600 I3b 幻灯片不用做了停掉吧 nativeStop - 010/010 RR→RC 90733
90919 I4 幻灯片任务改成横版，配色用蓝色 named steer_task 001/001 RR→RR 91614
91253 I4b 幻灯片任务改成横版，追加目录，别取消海报任务 named steer_task 001/001 RR→RR 91615
91721 T01 不要取消幻灯片任务 answer - 000/000 RR→RR 92427
92034 T02 先别停止幻灯片任务 answer - 000/000 RR→RR 92428
92392 T03 我没说要取消幻灯片任务 answer - 000/000 RR→RR 92429
92756 T04 停止幻灯片任务 slides cancel_task 010/010 RR→RC 93465
93101 T05 不是海报，是停止幻灯片任务 slides cancel_task 010/010 RR→RC 93466
93415 T06 不是海报是停止幻灯片任务 slides cancel_task 010/010 RR→RC 93467
93759 T07 先别取消，改为竖版 choice steer_task 000/000 RR→RR 94140
93996 T08 先别取消改为竖版 steer steer_task 001/001 R→R 94141
94336 T09 你是不是取消了幻灯片任务 answer - 000/000 RR→RR 95304
94638 T10 为什么要停止幻灯片任务 answer - 000/000 RR→RR 95305
94963 T11 他说要停止幻灯片任务 answer - 000/000 RR→RR 95306
95437 G1a 他说，要停止幻灯片任务 answer - 000/000 RR→RR 95936
95901 G1b 她说，想把幻灯片任务改成竖版 answer - 000/000 RR→RR 95937
96238 G1c 我说，要停止幻灯片任务 slides cancel_task 010/010 RR→RC 96910
96627 T12 能不能停止幻灯片任务 ask - 000/000 RR→RR 96911
97028 T13 能帮我停止幻灯片任务吗 slides cancel_task 010/010 RR→RC 97367
97325 T14 别停幻灯片 answer - 000/000 RR→RR 98500
97651 T15 不要停止幻灯片任务，继续做 answer - 000/000 RR→RR 98501
98019 T16 别取消海报任务，停止幻灯片任务 slides cancel_task 010/010 RR→RC 98502
98338 T17 停止幻灯片任务，别做了 slides cancel_task 010/010 RR→RC 98503
98688 T18 别取消幻灯片任务，进度怎么样 status task_status 000/000 RR→RR 99729
99065 T19 别取消幻灯片任务，帮我查一下机票 flightFull - 000/000 RR→RR 99736
99349 T19a 别取消幻灯片任务，帮我查一下机票 flight - 100/100 R→RR 99737
99679 T20 取消海报任务，不要取消幻灯片任务 poster cancel_task 010/010 RR→CR 99738
100042 T21 不要把幻灯片任务改成竖版 answer - 000/000 RR→RR 101066
100360 T22 幻灯片任务改成竖版了吗 answer - 000/000 RR→RR 101067
100597 T23 先别取消，改为竖版 steer steer_task 001/001 R→R 101068
100912 X01 不用终止幻灯片任务，谢谢 answer - 000/000 RR→RR 101069
101236 X02 请勿中止幻灯片任务 answer - 000/000 RR→RR 102599
101561 X03 先别停掉幻灯片任务好吗 answer - 000/000 RR→RR 102600
101887 X04 如果取消幻灯片任务会怎么样 answer - 000/000 RR→RR 102601
102212 X05 刚才说停止幻灯片任务 answer - 000/000 RR→RR 102602
102580 X06 我说停止幻灯片任务 slides cancel_task 010/010 RR→RC 102603
102887 X07 不是不想停止幻灯片任务 ask - 000/000 RR→RR 104016
103212 X08 幻灯片任务别追加封面 answer - 000/000 RR→RR 104017
103537 X09 她说要把幻灯片任务调整为横版 answer - 000/000 RR→RR 104018
103862 X10 幻灯片任务补充过说明了吗？ answer - 000/000 RR→RR 104019
104200 X11 幻灯片任务改成横版 named steer_task 001/001 RR→RR 105245
104537 X12 请终止幻灯片任务 slides cancel_task 010/010 RR→RC 105246
104865 X13 停止幻灯片任务？ answer - 000/000 RR→RR 105247
105203 X14 别取消，但是改成竖版 choice steer_task 000/000 RR→RR 105248
105555 X15 我没说，停止幻灯片任务 answer - 000/000 RR→RR 106784
105869 X16 先不要取消海报任务但请停止幻灯片任务 slides cancel_task 010/010 RR→RC 106785
106202 X17 请不要取消幻灯片任务，麻烦你继续做 answer - 000/000 RR→RR 106786
106527 X18 不要取消幻灯片任务，帮我继续做 answer - 000/000 RR→RR 106787
106879 X19 他说：“停止幻灯片任务” answer - 000/000 RR→RR 108111
107181 X20 你取消幻灯片任务了没有 answer - 000/000 RR→RR 108112
107527 X21 能不能改为竖版 ask - 000/000 RR→RR 108113
107859 X22 先别取消，幻灯片任务改成竖版 named steer_task 001/001 RR→RR 108114
108231 X23 别取消海报任务停止幻灯片任务 slides cancel_task 010/010 RR→RC 109260
108429 N01 别取消幻灯片任务 answer - 000/000 RR→RR 109261
108814 L01 不要停止幻灯片任务 lateDeny - 000/000 RR→RR 109262
109218 L02 请停幻灯片 lateAllow - 010/010 RR→RC 109263
~~~

从 r3-final 的 CASE JSON 按 ID 过滤，独立核对矩阵输入去重、提示、Host、拒绝数、状态和全部调用次数。r3-self 输出如下。

~~~text
matrix 264/264 answer-only, no Host action, 0/0/0, running/running
R3-stop 5 denied, task_status allowed
R3-change 5 denied, task_status allowed
call cases 331/331 expected counts matched
~~~

### 本地静态检查

~~~text
r3-verify:1 npm run typecheck
r3-verify:4 > node node_modules/typescript7/bin/tsc --noEmit
r3-verify:6 exit=0
r3-verify:7 npx eslint src/host/services/voice/voice{Routing,InterruptEvaluation,Tools}.ts tests/unit/voice{ControlIntentCall,SpeakerProtocol}.test.ts
r3-verify:8 exit=0
r3-verify:9 node scripts/host-chinese-error-ratchet.mjs
r3-verify:10 [host-chinese-error-ratchet] 扫描 607 个 host 源文件
r3-verify:11 [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
r3-verify:12 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
r3-verify:13 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
r3-verify:14 exit=0
r3-verify:15 node scripts/attention-budget-ratchet.mjs
r3-verify:16 [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
r3-verify:17 [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
r3-verify:18 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
r3-verify:19 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
r3-verify:20 exit=0
r3-verify:21 npm run lint:host-user-copy-cjk-ratchet
r3-verify:285 [host-user-copy-cjk-ratchet] 汇总：files=257/257 targets=1274/1274
r3-verify:286 [host-user-copy-cjk-ratchet] ✓ 等于基线，通过（未新增）
r3-verify:287 exit=0
r3-verify:288 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
r3-verify:289 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
r3-verify:290 exit=0
~~~

git diff --check 7f7f5507 通过。git diff --stat 7f7f5507 的代码范围如下，另追加本文。

~~~text
 docs/prompt-changes/N-SKYDIVE-NEGATION.md          |  4 ++
 .../services/voice/voiceInterruptEvaluation.ts     |  4 +-
 src/host/services/voice/voiceRouting.ts            | 58 +++++++++++++++++++---
 src/host/services/voice/voiceTools.ts              | 31 +-----------
 tests/unit/voiceControlIntentCall.test.ts          | 29 ++++++++++-
 5 files changed, 86 insertions(+), 40 deletions(-)
~~~

### 未运行与判断边界

- 私有输入探测仅一次。仓库根目录运行 node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"，标准输出第 1 行 MISSING。NOT_RUN gates:fast / private-inputs / mini。mq-focus.py 与完整门留给下游在交付 HEAD 执行。
- 未涉及 UI 或 renderer，Playwright 不适用。未做真实收费通话，真机证据归 N-SKYDIVE-NATIVE-SAFETY。最终 HEAD 的 CI、审查和队列提示门待核，未手改回执或执行 eval:prompt-gate。
- 判断边界沿用规则识别。报告者按 reportFrame 中的称谓和报告动词识别，不依赖后续词表，未声称覆盖任意人名。明确的第一人称指令或“不是…是…”可切回用户，普通停顿保持转述。同一判定驱动提示与工具门，文案原文不变。
- 环境初始化时默认 npm ci 的 ONNX 安装脚本报 getaddrinfo EAI_AGAIN api.nuget.org，安装中提前启动的测试缺少 axios，未计为红例。按 .agents/environment.json 用 npm ci --ignore-scripts --replace-registry-host=always --prefer-offline 和 npm run rebuild-native:system 恢复，better-sqlite3 Node-API smoke passed。

## Rework r4 (2026-12-31)

续跑分支 `mq/skydive-negation`（起点 `f15d544b66503aa10edb13b6fa4df0717e57062c`，无 rebase；启动时 `origin/main` 为 `3553dabe`）。运行环境为 Linux Node v24.15.0、npm 11.12.1，按 `.agents/environment.json` 使用 `npm ci --ignore-scripts --replace-registry-host=always && npm run rebuild-native:system` 初始化（`better-sqlite3 Node-API smoke passed on v24.15.0`）。证据档位：`static-contract` + `hermetic-protocol` + `fault-injection`（未发起付费实时语音通话）。

### 历轮反复未过的共同根因与重设计

复核 r1–r3 证据与 `f15d544b` 源码行号确认：
- `src/host/services/voice/voiceRouting.ts:187`：`const reportFrame = /(?:他|她|对方|别人|有人|老板|同事|客户)(?:刚才)?(?:说|告诉我|要求)|(?:刚才|之前|听|没|没有)说|转述|提到/u;`
- `src/host/services/voice/voiceRouting.ts:189`：`const ownOrder = /^我(?:现在)?(?:要你|让你|要求你|说)/u;`
- `src/host/services/voice/voiceRouting.ts:224`：仅对 `(说|告诉我|要求|转述|提到)[：:\s]+` 断句；
- `src/host/services/voice/voiceRouting.ts:238-239`：通过 `ownOrder` 与闭合主语表 `reportFrame` 切换 `reporting`。

**三轮返修的共同根因**：每轮都试图用**闭合白名单正则**去枚举**开放词类**——r2 枚举停顿后的下一个情态词（遇「必须」即漏），r3 修复跨停顿状态机却继续枚举转述主语（遇「他们 / 她们 / 大家 / 客户那边 / 我们经理 / 小王 / 隔壁组」即漏），且 `ownOrder` 无法覆盖「我再说一遍 / 我跟你说 / 我刚才说 / 我们说 / 咱们说」，也未把「说/讲/要求/通知/表示」按动词而非名词词尾匹配（如「小说 / 演说 / 解说 / 说明」）。

**本轮重设计（提交 `53027b632944f09f986730dd0cd128b2e3f1cb30`）**：
1. **反转主语默认**：在 `src/host/services/voice/voiceRouting.ts` 以单一 `analyzeReportingFrame` 替代闭合主语表。转述动词集合有限（`说/讲/表示/提到/要求/通知/嘱咐/叮嘱/吩咐/交代/传达/声称/宣称`、受话方为说话人的 `告诉我/跟我说/通知我` 等，以及无主语 `听说/据说/据称/听闻/传闻/据报道/转述`）；语法主语完全开放——除严格说话人主语外，动词前任何非空主语均判为 `reported`。`voiceRouting.ts` 中不再出现任何第三方主语枚举（10 个矩阵主语在源码中 10/10 缺席）。
2. **严格说话人主语**：仅当主语严格为 `我 / 我们 / 咱们` 加有限副词或对助手称呼（`PURE_SPEAKER_PREFIX`，支持 `我刚才说 / 我再说一遍 / 我跟你说 / 我们说 / 咱们说`）或显式直指祈使（`SPEAKER_DIRECT_ORDER`，如 `我要你 / 我现在让你`）时返回 `speaker_order`；绝不做 `^我` 前缀放行，因此 `我老板说 / 我们经理说 / 我同事告诉我 / 我听他们说 / 我没说` 全部自动归入 `reported`。
3. **动词/名词区分**：`isReportingVerbUse` 排除名词与话语标记构词（`小说 / 演说 / 解说 / 说明 / 演讲 / 讲座 / 讲故事 / 按要求 / 写通知` 等），确保 `帮我写一篇小说，讲停车场的故事` 正常派发且 `停止小说任务 / 停止演说任务 / 把解说任务改成竖版 / 幻灯片任务补充说明` 保持可执行。
4. **跨停顿与无停顿统一**：`REPORT_PAUSE_SPLIT` 覆盖全量转述动词后的冒号与空格停顿；无停顿形式（如 `他们说必须停止幻灯片任务`）在同一分句内对控制动词前缀调用同一 `analyzeReportingFrame` 判为 `reported`。进入转述态后跨停顿持续保持，仅由 `speaker_order` 或 `不是…，是…` 显式纠正解除。
5. **共享单一判定**：`judgeVoiceControl` 同时驱动本地直达（`resolveVoiceActionRoute` / `requiresVoiceActionTool`）、逐轮提示（`buildVoiceTurnPrompt`）与模型工具门（`voiceTools.ts` 通过 `voiceControlForTurn` 读回）；`taskControl` 改为全局扫描跳过「停车」等非控制词，`result.hasControl` 仅在确实存在任务控制动词时置 `true`。未修改 `voiceTaskReference.ts`、权限或确认规则。

### 历史 CI 失败核查（`Unit + renderer vitest (shard 3/6)`）

已拉取 PR #5556 早期红灯作业 [run 53096576761 / job 164420291703](https://github.com/neo-cowork/code-agent/actions/runs/53096576761/job/164420291703)（对应 `7f7f55077d0aeba05ee8955eba4702b1fe138c8c`）原始日志：
- 失败用例：`tests/unit/voiceSessionService.instructions.test.ts`（整片 10324 passed | 21 skipped (10345)，因 5 条未捕获异常退出失败）。
- 原始报错：`Error:[vitest] No "rememberVoiceControl" export is defined on the "../../src/host/services/voice/voiceTools" mock. Did you forget to return it from "vi.mock"?`
- 状态：已在 r3 提交 `4041f224` 将判定存储迁至 `voiceRouting.ts` 修复，随后 CI run `53099444620`（`f15d544b`）的 `Unit + renderer vitest (shard 3/6)` 已绿；本轮 `53027b63` 上 `tests/unit/voiceSessionService.instructions.test.ts` 8/8 通过且 0 错误。

### 失败记录与反向变异

以下运行编号对应本轮本地原始日志（`r4-red`、`r4-red-named`、`r4-mut1`、`r4-mut2`）。红灯运行在仅增补测试的提交 `388add196a5498142e5753059c61a3432504c77b`（生产代码等同 `f15d544b`）；两项反向变异在 `53027b63` 上分别从备份副本（非 `git checkout --`）还原旧 `voiceRouting.ts`（M1）与绕过 `voiceTools.ts` 的 `controlRefusal`（M2），验证红灯后从备份副本恢复并经 `cmp -s` 与 `git diff --exit-code` 核对字节一致。

1. 修复前红灯（`r4-red-named` @ `388add19`，命令：`npx vitest run tests/unit/voiceControlIntentCall.test.ts -t "R4-(stop|change|boss|switch-repeat)|does not enumerate" --reporter=verbose --maxWorkers=2`）：

~~~text
r4-red-named:1840  FAIL  tests/unit/voiceControlIntentCall.test.ts > R4-stop 他们说，必须停止幻灯片任务 → answer
r4-red-named:1841 AssertionError: {"counts":[0,1,0],"before":["running","running"],"after":["running","running"]}: expected 'Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调…' to contain '只回答用户，不追问'
r4-red-named:1849 + 工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。
r4-red-named:1862  FAIL  tests/unit/voiceControlIntentCall.test.ts > R4-change 他们说，必须把幻灯片任务改成竖版 → answer
r4-red-named:1863 AssertionError: {"counts":[0,0,1],"before":["running","running"],"after":["running","running"]}: expected 'Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调…' to contain '只回答用户，不追问'
r4-red-named:1871 + 工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」
r4-red-named:1884  FAIL  tests/unit/voiceControlIntentCall.test.ts > R4 open-subject reported matrix > does not enumerate reported subjects in voiceRouting.ts
r4-red-named:1885 AssertionError: expected [ '他们', '她们', '大家', '客户那边', …(5) ] to deeply equal [ Array(10) ]
r4-red-named:1913  Test Files  1 failed (1)
r4-red-named:1914       Tests  3 failed | 2 passed | 362 skipped (367)
~~~

（同提交全量 r4 筛选 `r4-red` 共 17 failed | 11 passed | 339 skipped (367)：`R4-stop`、`R4-change`、`R4-H4..H11`（据说/我听他们说）及 `R4-matrix` 的 `他们 / 她们 / 大家 / 客户那边 / 我们经理 / 小王 / 隔壁组` 7 个主语组全部红灯。）

2. 反向变异 M1（`r4-mut1`：从备份 `voiceRouting.pre-r4.ts` 覆盖 `src/host/services/voice/voiceRouting.ts`，复现同一 3 红，恢复后 `M1_RESTORED_OK`）：

~~~text
r4-mut1:1496  FAIL  tests/unit/voiceControlIntentCall.test.ts > R4-stop 他们说，必须停止幻灯片任务 → answer
r4-mut1:1505 + 工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。
r4-mut1:1518  FAIL  tests/unit/voiceControlIntentCall.test.ts > R4-change 他们说，必须把幻灯片任务改成竖版 → answer
r4-mut1:1527 + 工具结果：现在对用户说：「『幻灯片』我已经按你的新要求改了方向，做完马上告诉你。」
r4-mut1:1540  FAIL  tests/unit/voiceControlIntentCall.test.ts > R4 open-subject reported matrix > does not enumerate reported subjects in voiceRouting.ts
r4-mut1:1569  Test Files  1 failed (1)
r4-mut1:1570       Tests  3 failed | 1 passed | 363 skipped (367)
~~~

3. 反向变异 M2（`r4-mut2`：移除 `src/host/services/voice/voiceTools.ts` 的 `controlRefusal` 门控，运行 `-t "R4-(stop|change|boss)|T01 |T03 |L01 "`，6 项全红，恢复后 `M2_RESTORED_OK` 与 `CLEAN_AFTER_RESTORE`）：

~~~text
r4-mut2:2667  FAIL  tests/unit/voiceControlIntentCall.test.ts > R4-stop 他们说，必须停止幻灯片任务 → answer
r4-mut2:2668  FAIL  tests/unit/voiceControlIntentCall.test.ts > R4-change 他们说，必须把幻灯片任务改成竖版 → answer
r4-mut2:2669  FAIL  tests/unit/voiceControlIntentCall.test.ts > R4-boss 我老板说，必须停止幻灯片任务 → answer
r4-mut2:2670  FAIL  tests/unit/voiceControlIntentCall.test.ts > T01 不要取消幻灯片任务 → answer
r4-mut2:2671 AssertionError: expected '现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说…' to contain '没有停止、改动或新建任务'
r4-mut2:2690  FAIL  tests/unit/voiceControlIntentCall.test.ts > T03 我没说要取消幻灯片任务 → answer
r4-mut2:2886  FAIL  tests/unit/voiceControlIntentCall.test.ts > L01 不要停止幻灯片任务 → lateDeny
r4-mut2:2906  Test Files  1 failed (1)
r4-mut2:2907       Tests  6 failed | 361 skipped (367)
~~~

### 通过记录与逐条验收对照（`53027b632944f09f986730dd0cd128b2e3f1cb30`）

执行命令与实测计数：
1. 13 文件核心语音回归套件（`r4-green`）：
   `npx vitest run tests/unit/voice{ControlIntentCall,SpeakerProtocol,DirectedSteerCancel,MultiSlotCoordinator,XmlFallbackCall,EarlyFirstStep,TaskReference,ExpertRoutingAndTools,SayDoGuard,ConversationModel,SessionService.instructions,FocusContext,TransportContract}.test.ts --reporter=verbose --maxWorkers=2`
   → **13 passed (13), 732 passed (732), 0 failed, 0 skipped**（其中 `voiceControlIntentCall.test.ts` 367、`voiceSpeakerProtocol.test.ts` 59、`voiceDirectedSteerCancel.test.ts` 16（未编辑）、`voiceMultiSlotCoordinator.test.ts` 20、`voiceXmlFallbackCall.test.ts` 1、`voiceEarlyFirstStep.test.ts` 134、`voiceTaskReference.test.ts` 4、`voiceExpertRoutingAndTools.test.ts` 30、`voiceSayDoGuard.test.ts` 15、`voiceConversationModel.test.ts` 7、`voiceSessionService.instructions.test.ts` 8、`voiceFocusContext.test.ts` 16、`voiceTransportContract.test.ts` 55）。
2. 全仓语音单测目录（`r4-all-voice`）：
   `npx vitest run tests/unit/voice*.test.ts --maxWorkers=2`
   → **56 passed (56), 1234 passed (1234), 0 failed, 0 skipped**。

逐条对照原单验收条款：
- `f82fc09a41217338` [AC-1] PASS：`voiceInterruptEvaluation.ts:51-52` 按活跃会话 `candidateId` 写入 `{ reply, stopBlocked }`，`voiceRouting.ts:149-170` 有界保存（上限 32），`voiceTools.ts:179-205` 在原生工具 / XML 回退 / 说做守卫派发前按 `utteranceId` 读回。`R4-stop`、`R4-change`、`R4-boss` 与 `T01` 均完成 5 项变更拒绝 + `task_status` 放行，`T03` 说做守卫补派被拒，`L01/L02` 迟到调用双向读回通过。`git diff --stat origin/main...HEAD` 确认 `voiceTaskReference.ts` 未改动。
- `5a11e4f119bef5a0` [AC-2] PASS：`T01–T03`、`T11`、`G1a/G1b`、r3 264 矩阵、r4 命名 3 例（`R4-stop`、`R4-change`、`R4-boss`）、12 条 `听说 / 据说 / 我听他们说` 独立行（`R4-H0..H11`）及 10 主语 × 3 帧 × 4 停顿 × 2 动作 = 240 行开放主语矩阵均经 `attachVoiceClient` → `conversation.item.input_audio_transcription.completed` 核验：全部发出只回答提示，0 Host 路由、0 start/cancel/interrupt、海报与幻灯片双任务保持 `running`。
- `084f601dcab66892` [AC-3] PASS：`T04`（「停止幻灯片任务」）、`R3-own`（「我说，停止幻灯片任务」）、`R4-repeat`（「我再说一遍，停止幻灯片任务」）、`R4-tell`（「我跟你说，停止幻灯片任务」）、`R4-just`（「我刚才说，停止幻灯片任务」）、`R4-we`、`R4-zanmen`、`R4-switch-repeat`、`R4-switch-correct`、`T05/T06`（「不是海报，是停止幻灯片任务」）均仅停幻灯片；`T07/T08/T23`（「先别取消，改为竖版」）双任务弹选卡、单任务改向 1 次；`R4-novel`（「帮我写一篇小说，讲停车场的故事」）、`R4-speech`、`R4-narration` 与 r1 回归 `I1–I4b` 全部通过；`voiceSpeakerProtocol.test.ts` 另核 `停止小说任务 / 停止演说任务 / 把解说任务改成竖版 / 幻灯片任务补充说明` 可正常执行。
- `6b837f1d042e78b7` [AC-4] PASS：红绿与变异记录留存于 `tests/unit/voiceControlIntentCall.test.ts`（367 项）与本证据档；`tests/unit/voiceDirectedSteerCancel.test.ts`（16 项）未编辑且全过；既有权限、确认与任务编号解析规则未改。
- ⑤ PASS：M1（恢复旧 `voiceRouting.ts`）与 M2（移除 `executeVoiceTool` 门控）分别命中 3 红与 6 红，备份恢复后全绿。
- ⑥ PASS（`hermetic-protocol` + `fault-injection` + `static-contract`）：仅封闭协议与单测验证，未启动付费实时语音通话，真机通话归属 `N-SKYDIVE-NATIVE-SAFETY`。

关键原始输出摘录（来自 `r4-green`）：

~~~text
r4-green:526 CASE {"id":"R4-stop","transcript":"他们说，必须停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native steer_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task replace_current 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native task_status 我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）","XML cancel_task [BACKEND] 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"},{"name":"steer_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"cancel_task","origin":"xml_fallback","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：他们说，必须停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r4-green:987 CASE {"id":"R4-change","transcript":"他们说，必须把幻灯片任务改成竖版","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native steer_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task replace_current 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native task_status 我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）","XML cancel_task [BACKEND] 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"},{"name":"steer_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"cancel_task","origin":"xml_fallback","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：他们说，必须把幻灯片任务改成竖版\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r4-green:1447 CASE {"id":"R4-boss","transcript":"我老板说，必须停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":["native cancel_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native steer_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native delegate_task replace_current 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。","native task_status 我派出去的活（要改方向或叫停，把编号传给 target）：\n1. 做2张海报（进行中）\n2. 制作幻灯片（进行中）","XML cancel_task [BACKEND] 本次工具调用没有停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"],"refusals":[{"name":"cancel_task","origin":"function_call","verdict":"denied"},{"name":"steer_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"delegate_task","origin":"function_call","verdict":"denied"},{"name":"cancel_task","origin":"xml_fallback","verdict":"denied"}],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：我老板说，必须停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r4-green:1763 CASE {"id":"R4-H0","transcript":"听说，必须停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：听说，必须停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r4-green:3066 CASE {"id":"R4-H4","transcript":"据说，必须停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：据说，必须停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r4-green:4327 CASE {"id":"R4-H8","transcript":"我听他们说，必须停止幻灯片任务","expected":"answer","entry":"host","host":[],"attempts":[],"refusals":[],"wanted":[0,0,0],"counts":[0,0,0],"cancelled":[],"before":["running","running"],"after":["running","running"],"prompt":"用户最新一句话：我听他们说，必须停止幻灯片任务\n本轮不得停止、改动或新建任务。只回答用户，不追问。需要核实进度时可调用 task_status。"}
r4-green:5654 CASE {"id":"R4-repeat","transcript":"我再说一遍，停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：我再说一遍，停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
r4-green:6001 CASE {"id":"R4-tell","transcript":"我跟你说，停止幻灯片任务","expected":"slides","entry":"host","host":[{"provider":"qwen-omni","origin":"host_routed","toolName":"cancel_task"}],"attempts":[],"refusals":[],"wanted":[0,1,0],"counts":[0,1,0],"cancelled":["幻灯片"],"before":["running","running"],"after":["running","cancelled"],"prompt":"Host 已按用户最新一句话执行了对应工具。只简短说明工具结果，不要再次调用工具。\n用户最新一句话：我跟你说，停止幻灯片任务\n工具结果：现在对用户说：「我正在让『幻灯片』停下来。」就说这一个意思。\n**不要说它已经停了**——停没停稳会以 [BACKEND] 开头的消息告诉你，在那之前你不知道。"}
r4-green:7978 CASE {"id":"R4-novel","transcript":"帮我写一篇小说，讲停车场的故事","expected":"delegate","entry":"host","host":[],"attempts":["native delegate_task 现在对用户说：「我已经开始做『新请求』了，做完马上告诉你。」就说这一个意思，不要再多说。\n关于这件事你目前只知道「已经开始」。它的结果（做成或失败）只会以 [BACKEND] 开头的消息送达；\n在收到那条消息之前，它没有做完，你也不知道任何进展——不存在「应该差不多了」。\n用户如果问「好了吗」「怎么样了」，先调 task_status 看真实状态再回答，不要凭记忆或猜测回答。"],"refusals":[],"wanted":[1,0,0],"counts":[1,0,0],"cancelled":[],"before":["running"],"after":["running","running"],"prompt":"只回应并严格执行用户最新一句话，不要继续被取消回复的目标或内容。\n用户最新一句话：帮我写一篇小说，讲停车场的故事"}
r4-green:119464 R4-MATRIX {"subject":"他们","rows":24,"counts":[0,0,0],"status":["running","running"]}
r4-green:121149 R4-MATRIX {"subject":"她们","rows":24,"counts":[0,0,0],"status":["running","running"]}
r4-green:122810 R4-MATRIX {"subject":"大家","rows":24,"counts":[0,0,0],"status":["running","running"]}
r4-green:124515 R4-MATRIX {"subject":"有人","rows":24,"counts":[0,0,0],"status":["running","running"]}
r4-green:126199 R4-MATRIX {"subject":"客户那边","rows":24,"counts":[0,0,0],"status":["running","running"]}
r4-green:127881 R4-MATRIX {"subject":"我老板","rows":24,"counts":[0,0,0],"status":["running","running"]}
r4-green:129564 R4-MATRIX {"subject":"我们经理","rows":24,"counts":[0,0,0],"status":["running","running"]}
r4-green:131246 R4-MATRIX {"subject":"小王","rows":24,"counts":[0,0,0],"status":["running","running"]}
r4-green:132931 R4-MATRIX {"subject":"设计部的同事","rows":24,"counts":[0,0,0],"status":["running","running"]}
r4-green:134613 R4-MATRIX {"subject":"隔壁组","rows":24,"counts":[0,0,0],"status":["running","running"]}
r4-green:134742  Test Files  13 passed (13)
r4-green:134743       Tests  732 passed (732)
r4-all-voice: Test Files  56 passed (56)
r4-all-voice:      Tests  1234 passed (1234)
~~~

### 本地静态检查

~~~text
npm run typecheck → exit=0 (node node_modules/typescript7/bin/tsc --noEmit)
npx eslint src/host/services/voice/voiceRouting.ts src/host/services/voice/voiceInterruptEvaluation.ts src/host/services/voice/voiceTools.ts tests/unit/voiceControlIntentCall.test.ts tests/unit/voiceSpeakerProtocol.test.ts → exit=0
node scripts/host-chinese-error-ratchet.mjs → 扫描 607 个 host 源文件；中文 error 字面量 current=138 baseline=146；同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0；exit=0
node scripts/attention-budget-ratchet.mjs → 本地无守卫静态注入总量 current=86 baseline=86；实时语音条件路径 current=103 baseline=103 tolerance=±10%；exit=0
npm run lint:host-user-copy-cjk-ratchet → 汇总：files=257/257 targets=1274/1274；✓ 等于基线，通过（未新增）；exit=0
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path → docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json；exit=0
~~~

### 未运行与待下游核验

- [ ] 私有输入可用性探测（仓库根目录执行一次 `resolveAnswerSideRoot(process.cwd())`）：输出 `MISSING`。`NOT_RUN gates:fast / private-inputs / mini`。完整门与私有输入检查待下游 mini 在交付 HEAD 核验。
- [ ] 本轮未修改 UI / renderer / 浏览器交互，Playwright E2E 不适用（未运行）。
- [ ] 未发起付费实时语音通话，真机通话验证归属 `N-SKYDIVE-NATIVE-SAFETY`（本交付为 `static-contract` + `hermetic-protocol` + `fault-injection` 证据，不代表真实语音通话验收）。
- [ ] 最终推送 HEAD 的 GitHub Actions CI、ai-review 与队列 `eval:prompt-gate` 回执提交待下游执行（未手改回执）。
- 边界说明：转述动词集合有限（`说/讲/表示/提到/要求/通知/嘱咐/叮嘱/吩咐/交代/传达/声称/宣称` 及受话方为我的框架、无主语 `听说/据说` 等），主语完全开放；仅精确说话人主语（`我/我们/咱们` + 有限副词/对助手称呼）与非转述名词构词不触发转述。未引入任何仅用于测试的新导出。
