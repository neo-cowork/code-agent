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
