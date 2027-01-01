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
