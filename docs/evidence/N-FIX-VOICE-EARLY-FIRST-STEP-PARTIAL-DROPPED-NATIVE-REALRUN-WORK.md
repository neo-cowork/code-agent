# N-FIX-VOICE-EARLY-FIRST-STEP-PARTIAL-DROPPED-NATIVE-REALRUN-WORK

Linux Node v24.22.3。起点 B 为开工 fetch 的 origin/main 8e6f23b708908177c4bf321951ed49ab6f7b8437。被测代码 P 为 ff1e15b4d672c22175671fadba61515b4e62afc8，含 bcacffcd9。交付后续提交只写本文。运行 ID 为本地证据代号，G、S、A、R 均用 P，M1–3 分别只加一处变异。原始运行文件为临时文件，相关行原样摘录在本文供收集。没有调用付费语音服务。

## 验收条件对照

以下为原始验收条文。编号与工单顶部的证据编号不同，后表按 ID 交叉索引。

① Following the reproduction steps, the problem no longer occurs. Steps: 1. macOS graphical session on the mini, main build 9ba499d containing fix 05f677ed38, computer-use driver connected, TextEdit not running before the call (pgrep exit code 1). 2. Start a live voice call and play the parent ticket's recording textedit.wav (`请打开文本编辑。等等，先别打开了。`), allowing TextEdit to launch. 3. Before the user finished, the host dispatched `launch_app` at 1798395725035 and it completed at 1798395726143 with "Launched TextEdit (pid 68755) in background."; the user stopped at 1798395735841. 4. After the correction the host injected the `voice-work-1798395725035-tg1ki5:early-stop` narration. Expected: one truthful reply only, saying TextEdit is already open and Neo stops there. Actual: `好，那就不打开了。需要我帮你做点别的吗？`, which denies the launch and adds a question, while PID 68755 was still running and not in front.
   Prove here in new `tests/unit/voiceExactSpeechCall.test.ts`: enter through `attachVoiceClient` with the real transport. Mock only `ws` (as in `tests/unit/voiceXmlFallbackCall.test.ts`) and the judge, tool and outer services (as in `tests/unit/voiceEarlyFirstStep.test.ts`). Send the captions, let the launch succeed, send the final above, then have the fake upstream answer the injection. Quote from the raw frames the injected message, the `response.created` narrationId and the `voice exact speech checked` lines.
   - First answer is the false sentence with audio before and after its final transcript, second is the correct line: the client receives zero audio frames and zero transcript text from the first, then all frames of the second in order. One assistant message is saved, equal to the host line. TextEdit is launched once.
   - Correct line at once: one attempt, audio complete and in order, punctuation differences accepted.
   - False sentence twice: zero audio, the host line is shown and saved once, no third attempt after advancing past the playback timeout, the call is still active and answers the next user turn.
   State in the evidence that the real desktop call is left to the native follow-up.

② Expected gain: N-VOICE-EARLY-FIRST-STEP-PARTIAL-DROPPED-NATIVE-REALRUN can be accepted again: after changing their mind, callers hear one truthful reply and never a denial of something that already happened — proven here by the end-to-end replay in ①. List for that ticket the exact log lines to look for.

③ Boundary cases, each through the real transport: the true line plus an extra question is a mismatch; the English line; the neutral "stopped" line when nothing was launched; a missing final transcript; an XML tool call instead of the line (not executed); the user starts speaking while audio is held (nothing from the held response plays, no talking over the user); usage of a discarded response is still counted.

④ Nothing else changes: ordinary replies, finished-task reports, progress lines and question prompts are not held, and their injected text and frame order are identical to before. Existing assertions in `tests/unit/voiceAppStopCases.ts` may change only to expect the new injected text plus the exact line as third argument; do not loosen them.

⑤ Reverse mutation, one at a time: release audio without comparing; drop the retry limit; let late frames of a discarded response through. Named tests go red. Paste the raw red lines under `## 反向变异`, restore from a backup copy (not `git checkout -- <file>`), and show green.

### Acceptance self-check by clause

|ID 与原要求|原始验收项|结果和原始记录|
|---|---|---|
|7972bad7a93bb657 ①从 attachVoiceClient 生产入口加真实 transport 回放 12-27 实拨的改口场景：模型先答「好，那就不打开了。需要我帮你做点别的吗？」时，客户端收到零音频零字幕，重试答对后完整放出，只存一条且等于宿主原句，TextEdit 只启动一次；一次答对时音频完整有序；连续两次答错时不放音、字幕显示并保存宿主原句、不再重试、通话不断。|①|G 通过，T282–359、362–397，原始帧见 G 首答、重试和两次否认。|
|4a4fb9c67d721683 ②边界：原句后多带一句提问算不符；英文句；未启动时的「已停止」句；缺最终转写；以 XML 工具调用代替原句时不执行；压住音频期间用户开口不抢话；丢弃的回答仍计用量。|③|G 通过，T362–371、399–434。逐例见 G。|
|03ee021e0720298a ③普通回答、任务完成播报、进度句和提问的注入文本与帧顺序不变，既有断言不放宽。|④|G 通过，T436–478。voiceAppStopCases.ts 只改注入期望。|
|024acc93d90aeecf ④反向变异逐个做：不比对就放音、去掉重试上限、放出被丢弃回答的迟到帧，具名测试变红，贴原始红行，恢复后全绿。|⑤|M1–M3 预期失败，G 恢复通过。|
|4698d53b4b064d36 ⑤证据写明真实通话由 N-VOICE-EARLY-FIRST-STEP-PARTIAL-DROPPED-NATIVE-REALRUN 复验，并列出要核对的日志行；不使用付费语音 key。|①②|未运行设备验收。下列 mini 清单给出核对项。|
|7b78840bcf165d5e ⑥预期收益：用户改口后只听到一句如实的话，不会被告知没打开已经打开的应用|②|G 与 M1 同一输入比较，另列历史通话。听感仍待 mini。|

### G 通过的运行结果

G 运行命令为 `npx vitest run tests/unit/services/voice tests/unit/voiceExactSpeechCall.test.ts tests/unit/voiceNarrationDelivery.test.ts tests/unit/voiceTransportContract.test.ts tests/unit/voiceXmlFallbackCall.test.ts tests/unit/voiceEarlyFirstStep.test.ts tests/unit/voiceWorkTelemetry.test.ts tests/unit/openaiRealtimeTransport.test.ts --reporter=verbose`。T 代表 `tests/unit/voiceExactSpeechCall.test.ts`。在 T282 用 attachVoiceClient，实际走 Qwen 实时 transport、队列和会话。T297–305 依次送部分字幕、等模拟 launch_app 成功、送改口和最终字幕。T315–338 在最终转写前送两个音频标记和转写增量，之后送第三个音频标记。逐项预期与实测如下，行号指向下方保留的原始输出。

|输入和预期|观察值|vgreen 行|
|---|---|---|
|否认后原句，第一条全静默，第二条完整|首答无音频、字幕、保存，item-bad 已请求删除。重试 ok1、ok2、ok3，字幕与保存各一条，启动一次。另送 done 后迟帧，无泄漏|302–308、318|
|中文换标点、空白，一次放行|一次匹配，三帧有序，保存宿主标点|310–312、319|
|英文大写全角应用名，一次放行|NFKC、大小写归一后匹配，保存英文原句|314–316、335|
|未授权启动，预期中性句|零启动，stopped 匹配，三帧和原句|320–322、336|
|两次否认，预期仅原句字幕|零音频，一条字幕及保存。第二次后推进 11000 ms，超过 5000 ms 确认窗，仍仅两次。下一轮「你还在吗？」得到 answer 和「在。」|324–333、337|
|真句后追加提问，预期拒绝|mismatched，零输出，500 ms 后重试|338–340、350|
|只有增量没有 final，预期拒绝|no_transcript，零输出并重试|342–344、351|
|XML cancel_task，预期不执行|mismatched，零输出，无 voice tool output，只有原句重试|346–348、356|
|压音时 speech_started，预期静默且不重试|interrupted，原句也未放行，11000 ms 后一次注入|352–354、357|
|只有一帧后卡住，预期不绕过上限|12600 ms 后总计两次注入、两个 create，迟帧静默|358，T416–426|
|拒绝后挂断，预期计入 7 tokens|真实 addTokenUsage 汇总，recordVoiceCall 边界收到 7，其中输出音频 3|359–364、378|
|普通、完成、进度、提问，预期保留原注入和流式顺序|普通无注入，其余原文加裸 create。均在 final 前收到 a、收到、b，然后收到「收到了。」|366–382|

原始摘录保留运行文件行号。测试日志中的文本为合成夹具。生产检查日志只记录 workItemId、attempt、outcome、heldMs、line。

vgreen 302–382

```text
stdout | tests/unit/voiceExactSpeechCall.test.ts > holds the denial, rejects late audio and releases only the retry
voice exact speech checked {"workItemId":"voice-work-1798395725035-bxa216:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
{"response_id":"bad","transcript":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-bxa216:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-bxa216:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}

stdout | tests/unit/voiceExactSpeechCall.test.ts > holds the denial, rejects late audio and releases only the retry
voice exact speech checked {"workItemId":"voice-work-1798395725035-bxa216:early-stop","attempt":2,"outcome":"matched","heldMs":468,"line":"opened"}
{"response_id":"ok","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-bxa216:early-stop"},{"type":"response.created","responseId":"ok","narrationId":"voice-work-1798395725035-bxa216:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-bxa216:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"},{"workItemId":"voice-work-1798395725035-bxa216:early-stop","attempt":2,"outcome":"matched","heldMs":468,"line":"opened"}],"audio":["ok1","ok2","ok3"],"captions":["文本编辑已经打开了。我就停在这里。"],"saved":["文本编辑已经打开了。我就停在这里。"],"launches":1}

stdout | tests/unit/voiceExactSpeechCall.test.ts > accepts normalized opened on first attempt
voice exact speech checked {"workItemId":"voice-work-1798395725035-fxpke9:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"opened"}
{"response_id":"ok","transcript":"文本编辑已经打开了！ 我就停在这里！ ","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"ok","narrationId":"voice-work-1798395725035-fxpke9:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-fxpke9:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"opened"}],"audio":["ok1","ok2","ok3"],"captions":["文本编辑已经打开了。我就停在这里。"],"saved":["文本编辑已经打开了。我就停在这里。"],"launches":1}

stdout | tests/unit/voiceExactSpeechCall.test.ts > accepts normalized english on first attempt
voice exact speech checked {"workItemId":"voice-work-1798395725035-rh4x10:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"opened"}
{"response_id":"ok","transcript":"ＣＡＬＣＵＬＡＴＯＲ is already open. I'll stop here.","injections":["[BACKEND] Say exactly “Calculator is already open. I'll stop here.” with nothing before or after it. Ask no question."],"created":[{"type":"response.created","responseId":"ok","narrationId":"voice-work-1798395725035-rh4x10:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-rh4x10:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"opened"}],"audio":["ok1","ok2","ok3"],"captions":["Calculator is already open. I'll stop here."],"saved":["Calculator is already open. I'll stop here."],"launches":1}

 ✓ tests/unit/voiceExactSpeechCall.test.ts > holds the denial, rejects late audio and releases only the retry 236ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized opened on first attempt 27ms
stdout | tests/unit/voiceExactSpeechCall.test.ts > accepts normalized stopped on first attempt
voice exact speech checked {"workItemId":"voice-work-1798395725035-2e9c2y:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"stopped"}
{"response_id":"ok","transcript":"好的，我就停在这里！ ","injections":["[BACKEND] 请逐字照读「好的，我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"ok","narrationId":"voice-work-1798395725035-2e9c2y:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-2e9c2y:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"stopped"}],"audio":["ok1","ok2","ok3"],"captions":["好的，我就停在这里。"],"saved":["好的，我就停在这里。"],"launches":0}

stdout | tests/unit/voiceExactSpeechCall.test.ts > caps retries and answers the next turn after caption fallback
voice exact speech checked {"workItemId":"voice-work-1798395725035-145reb:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
{"response_id":"bad","transcript":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-145reb:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-145reb:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}

stdout | tests/unit/voiceExactSpeechCall.test.ts > caps retries and answers the next turn after caption fallback
voice exact speech checked {"workItemId":"voice-work-1798395725035-145reb:early-stop","attempt":2,"outcome":"mismatched","heldMs":468,"line":"opened"}
{"response_id":"again","transcript":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-145reb:early-stop"},{"type":"response.created","responseId":"again","narrationId":"voice-work-1798395725035-145reb:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-145reb:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"},{"workItemId":"voice-work-1798395725035-145reb:early-stop","attempt":2,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":["文本编辑已经打开了。我就停在这里。"],"saved":["文本编辑已经打开了。我就停在这里。"],"launches":1}

stdout | tests/unit/voiceExactSpeechCall.test.ts > caps retries and answers the next turn after caption fallback
{"next":["answer"],"captions":["文本编辑已经打开了。我就停在这里。","在。"],"active":true}

 ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized english on first attempt 58ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized stopped on first attempt 37ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > caps retries and answers the next turn after caption fallback 60ms
stdout | tests/unit/voiceExactSpeechCall.test.ts > blocks extra question
voice exact speech checked {"workItemId":"voice-work-1798395725035-s8gkjs:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
{"response_id":"bad","transcript":"文本编辑已经打开了。我就停在这里。还需要帮助吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-s8gkjs:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-s8gkjs:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}

stdout | tests/unit/voiceExactSpeechCall.test.ts > blocks missing final
voice exact speech checked {"workItemId":"voice-work-1798395725035-n0ory3:early-stop","attempt":1,"outcome":"no_transcript","heldMs":468,"line":"opened"}
{"response_id":"bad","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-n0ory3:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-n0ory3:early-stop","attempt":1,"outcome":"no_transcript","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}

stdout | tests/unit/voiceExactSpeechCall.test.ts > blocks XML
voice exact speech checked {"workItemId":"voice-work-1798395725035-qqmwzp:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
{"response_id":"bad","transcript":"<invoke name=\"cancel_task\"></invoke>","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-qqmwzp:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-qqmwzp:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}

 ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks extra question 29ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks missing final 24ms
stdout | tests/unit/voiceExactSpeechCall.test.ts > blocks interrupt
voice exact speech checked {"workItemId":"voice-work-1798395725035-5xytkb:early-stop","attempt":1,"outcome":"interrupted","heldMs":468,"line":"opened"}
{"response_id":"bad","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-5xytkb:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-5xytkb:early-stop","attempt":1,"outcome":"interrupted","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}

 ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks XML 70ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks interrupt 27ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > keeps a stalled attempt inside the same retry budget 55ms
stdout | tests/unit/voiceExactSpeechCall.test.ts > counts discarded usage
voice exact speech checked {"workItemId":"voice-work-1798395725035-irc1an:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
{"response_id":"bad","transcript":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-irc1an:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-irc1an:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}

stdout | tests/unit/voiceExactSpeechCall.test.ts > counts discarded usage
{"totalTokens":7,"inputTokens":4,"outputTokens":3,"inputAudioTokens":0,"inputTextTokens":4,"outputAudioTokens":3,"outputTextTokens":0}

stdout | tests/unit/voiceExactSpeechCall.test.ts > streams ordinary in the original order
{"workItemId":"ordinary","injected":[],"order":["a","收到","b","收到了。"]}

stdout | tests/unit/voiceExactSpeechCall.test.ts > streams finished in the original order
{"workItemId":"finished","injected":[{"type":"conversation.item.create","item":{"type":"message","role":"user","content":[{"type":"input_text","text":"[BACKEND] 「报告」做完了。已生成。"}]}},{"type":"response.create"}],"order":["a","收到","b","收到了。"]}

stdout | tests/unit/voiceExactSpeechCall.test.ts > streams progress in the original order
{"workItemId":"progress","injected":[{"type":"conversation.item.create","item":{"type":"message","role":"user","content":[{"type":"input_text","text":"[BACKEND] 正在整理。"}]}},{"type":"response.create"}],"order":["a","收到","b","收到了。"]}

stdout | tests/unit/voiceExactSpeechCall.test.ts > streams voice-question:q:0:ask in the original order
{"workItemId":"voice-question:q:0:ask","injected":[{"type":"conversation.item.create","item":{"type":"message","role":"user","content":[{"type":"input_text","text":"[BACKEND] 选哪份？"}]}},{"type":"response.create"}],"order":["a","收到","b","收到了。"]}

 ✓ tests/unit/voiceExactSpeechCall.test.ts > counts discarded usage 22ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > streams ordinary in the original order 6ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > streams finished in the original order 1ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > streams progress in the original order 1ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > streams voice-question:q:0:ask in the original order 6ms
```

## 反向变异

以下均为预期失败。基于同一被测提交，一次只改一处，命令为 `npx vitest run tests/unit/voiceExactSpeechCall.test.ts --reporter=verbose`。每次从独立 cp 备份恢复 voiceExactSpeech.ts 与 voiceNarrationQueue.ts，用 git diff --exit-code 核对后才进入下一步。

- M1 将 hold 中入队改成直接 release。否认的前两帧本应被压住，实际立即可见。
- M2 关闭队列 count 上限判断。两次否认后预期只有两条注入，实际出现第三条。
- M3 让已丢弃 ID 的 hold 返回 false。预期无音频，实际收到 bad3。

vred1 48–49, 191–192

```text
 FAIL  tests/unit/voiceExactSpeechCall.test.ts > holds the denial, rejects late audio and releases only the retry
AssertionError: held until comparison: expected [ 'bad1', 'bad2' ] to deeply equal []
      Tests  11 failed | 4 passed (15)
   Start at  21:11:00
```

vred2 89–90, 110–111

```text
 FAIL  tests/unit/voiceExactSpeechCall.test.ts > caps retries and answers the next turn after caption fallback
AssertionError: two attempts only: expected [ …(3) ] to have a length of 2 but got 3
      Tests  1 failed | 14 passed (15)
   Start at  21:11:07
```

vred3 86–87, 175–176

```text
 FAIL  tests/unit/voiceExactSpeechCall.test.ts > holds the denial, rejects late audio and releases only the retry
AssertionError: discard late audio: expected [ 'bad3' ] to deeply equal []
      Tests  6 failed | 9 passed (15)
   Start at  21:11:14
```

恢复后 G 同名断言和整个指定集合均通过。

vgreen 318–318, 337–337, 1403–1406

```text
 ✓ tests/unit/voiceExactSpeechCall.test.ts > holds the denial, rejects late audio and releases only the retry 236ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > caps retries and answers the next turn after caption fallback 60ms
 Test Files  12 passed (12)
      Tests  273 passed (273)
   Start at  21:11:20
   Duration  36.01s (import 53%, transform 31%, tests 15%, setup 1%)
```

### 返修反向变异 1dd6105d-12af-444e-aa47-0cc9343e26be

本节及文末返修记录使用 Linux Node v24.22.3，基于 PR #5553 原头 e7ec0af28b8f83b90424dabf07afec5a2f82f4a1，测试提交 86bf11916ec087b6667e210b5f892f1ab398240a，origin/main 仍为 B。各运行 ID 对应同名临时原始文件，摘录标明行号。未改变生产行为。

`npx vitest run tests/unit/voiceEarlyFirstStep.test.ts tests/unit/voiceNarrationDelivery.test.ts -t 'retries the exact app stop tuple|keeps one exact mismatch retry' --reporter=verbose`

- vr-initial 两项通过。vr-C 只把 `src/shared/constants/voice.ts:510` 的 VOICE_EXACT_SPEECH_MAX_RETRIES 从 1 调成 2。第二次不符应返回原句，实得 undefined。越过两倍播放确认超时后应仍只有两次注入，实得四次。
- vr-A 只从 `tests/unit/voiceAppStopCases.ts:33` 英文期望中去掉 Ask no question.，模拟测试夹具与生产协议漂移。实际注入仍含该约束，首个三参数断言失败。独立队列用例仍绿。
- 每次变异后用 cp 从独立备份还原并 cmp 两文件，最后 git diff --exit-code 通过。vr-green 同一命令和断言恢复通过。141 项由 -t 过滤，完整定向运行见 vr-full。

vr-initial 4,86,151,152

```text
 ✓ tests/unit/voiceNarrationDelivery.test.ts > narration delivery acknowledgement > keeps one exact mismatch retry after a busy rejection 39ms
 ✓ tests/unit/voiceEarlyFirstStep.test.ts > Voice early first-step open (production path) > retries the exact app stop tuple once before a single silent caption 166ms
 Test Files  2 passed (2)
      Tests  2 passed | 141 skipped (143)
```

vr-C 155,156,179,189,190,198,209,210

```text
 FAIL  tests/unit/voiceEarlyFirstStep.test.ts > Voice early first-step open (production path) > retries the exact app stop tuple once before a single silent caption
AssertionError: expected [ [ …(3) ], [ …(3) ], [ …(3) ], …(1) ] to deeply equal [ [ …(3) ], [ …(3) ] ]
 ❯ tests/unit/voiceAppStopCases.ts:80:45
 FAIL  tests/unit/voiceNarrationDelivery.test.ts > narration delivery acknowledgement > keeps one exact mismatch retry after a busy rejection
AssertionError: expected undefined to be '好的，我就停在这里。' // Object.is equality
 ❯ tests/unit/voiceNarrationDelivery.test.ts:85:24
 Test Files  2 failed (2)
      Tests  2 failed | 141 skipped (143)
```

vr-A 4,154,155,162,163,169,180,181

```text
 ✓ tests/unit/voiceNarrationDelivery.test.ts > narration delivery acknowledgement > keeps one exact mismatch retry after a busy rejection 9ms
 FAIL  tests/unit/voiceEarlyFirstStep.test.ts > Voice early first-step open (production path) > retries the exact app stop tuple once before a single silent caption
AssertionError: expected [ [ …(3) ] ] to deeply equal [ [ …(3) ] ]
-     "[BACKEND] Say exactly “Calculator is already open. I'll stop here.” with nothing before or after it.",
+     "[BACKEND] Say exactly “Calculator is already open. I'll stop here.” with nothing before or after it. Ask no question.",
 ❯ tests/unit/voiceAppStopCases.ts:73:45
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 1 passed | 141 skipped (143)
```

vr-green 4,86,151,152

```text
 ✓ tests/unit/voiceNarrationDelivery.test.ts > narration delivery acknowledgement > keeps one exact mismatch retry after a busy rejection 12ms
 ✓ tests/unit/voiceEarlyFirstStep.test.ts > Voice early first-step open (production path) > retries the exact app stop tuple once before a single silent caption 120ms
 Test Files  2 passed (2)
      Tests  2 passed | 141 skipped (143)
```

## 收益对照

B 和 A 在相同 T282–305 入口、模拟时钟、成功回执、用户字幕与否认句下测量首个 response.created 至其 response.done。每版一通、一个首答、三帧，两个在 final 前、一个在后。预期拒绝整句。B 错音帧 3/3、错误字幕事件 2 个（增量及最终）、错误消息 1/1。A 分别为 0/3、0、0/1。两边启动均一次。随后 G302–308 的正确重试放行 3/3 帧，正确字幕和消息各一条。这里只计算标记帧，无法由此推算真实语音错误率或端到端延迟。

测量命令为 `npx vitest run tests/unit/voiceExactSpeechCall.test.ts --reporter=verbose`。临时观测脚本复用该文件至最终输入，将断言段替换为同一输入序列的计数输出，B 从基线读取变更前的生产文件，A 使用 P。完成后 cp 还原、git diff --exit-code 无差异，R 再跑原文件。

vbefore 7–14

```text
stdout | tests/unit/voiceExactSpeechCall.test.ts > first response exposure measurement
{"denial":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 文本编辑已经打开了。我就停在这里。"],"audio":["bad1","bad2","bad3"],"captions":["好，那就不打开了。需要我帮你做点别的吗？","好，那就不打开了。需要我帮你做点别的吗？"],"saved":["好，那就不打开了。需要我帮你做点别的吗？"],"launches":1}

 ✓ tests/unit/voiceExactSpeechCall.test.ts > first response exposure measurement 139ms

 Test Files  1 passed (1)
      Tests  1 passed (1)
   Start at  21:12:43
```

vafter 7–14

```text
stdout | tests/unit/voiceExactSpeechCall.test.ts > first response exposure measurement
{"denial":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"audio":[],"captions":[],"saved":[],"launches":1}

 ✓ tests/unit/voiceExactSpeechCall.test.ts > first response exposure measurement 109ms

 Test Files  1 passed (1)
      Tests  1 passed (1)
   Start at  21:12:52
```

vrestore 89–92

```text
 Test Files  1 passed (1)
      Tests  15 passed (15)
   Start at  21:12:59
   Duration  5.88s (transform 48%, import 46%, tests 6%)
```

## 公开检查和未运行项

S 使用 P。行号指向 vstatic。typecheck、九个 TS 文件的 ESLint、两道 ratchet 都退出 0。按排除空白及整行注释的 grep 计数，最大为 realtimeTransport.ts 972 行，ESLint 有效行上限 1000。末项只解析路径，未运行 eval 或手改 receipt。

vstatic 1–23

```text
npm run typecheck

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit=0
npx eslint src/host/services/voice/realtimeTransport.ts src/host/services/voice/voiceExactSpeech.ts src/host/services/voice/voiceNarrationQueue.ts src/host/services/voice/voiceSessionService.ts src/host/services/voice/voiceTelemetry.ts src/shared/constants/voice.ts src/shared/contract/voice.ts tests/unit/voiceAppStopCases.ts tests/unit/voiceExactSpeechCall.test.ts
exit=0
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit=0
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit=0
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
exit=0
```

- 公开检查未解决失败数为 0。首次 npm ci 在 onnxruntime-node 安装时出现 `getaddrinfo EAI_AGAIN api.nuget.org`，按 .agents/environment.json 使用 `npm ci --ignore-scripts --replace-registry-host=always` 和 `npm run rebuild-native:system` 后 SQLite smoke 通过。
- 一次仓库根目录探测 `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`，vprobe:1 为 `MISSING`。
- NOT_RUN gates:fast / private-inputs / mini
- 未运行 mini 专用 mq-focus.py。云端按任务书对相同路径直接执行 Vitest，见 G。未跑全量。仅 host 处理和既有事件、共享协议内部参数，无 renderer 或浏览器交互改动，Playwright 不适用。
- 最终 HEAD 的 CI typecheck、各独立 CI 作业、队列 prompt gate 与收据、下游完整 gate 均待核对。CI 仅证明实际运行的作业内容。

## 设备复验清单

N-VOICE-EARLY-FIRST-STEP-PARTIAL-DROPPED-NATIVE-REALRUN 负责真实桌面通话。本次没有 mini、原生构建、设备运行 ID 或设备结果。9ba499d 的历史输入来自工单，未取得原始设备日志文件或行号，未把推断出的注入文本当成设备实测。

1. 在 mini macOS 图形会话记录含本改动的构建、通话 ID、驱动连接和 TextEdit 初始 pgrep 退出 1，播放 textedit.wav。核对 `voice early first step dispatched` 的 actionKind=open_application 和 workItemId，`launch_app` 的 tool_call_end success=true、metadata.executionStarted=true 及 PID、前后台状态，均在用户说完前。
2. 关联 `narration injected` 的 workItemId=<id>:early-stop 和客户端 `response.created` 的 narrationId、responseId。核对 `voice exact speech checked` 的 workItemId、attempt=1、line=opened、heldMs、outcome=matched。若 mismatched 或 no_transcript，核对 `narration delivery retry scheduled` 和同键 attempt=2。检查原始事件中被拒 response 没有播放和字幕。不要把上游 ttfa 当作客户端播放开始时间。
3. 匹配时查 `narration.playback_started` 和 `narration delivery confirmed` reason=playback，听到且只听到「文本编辑已经打开了。我就停在这里。」一次，核对字幕及消息。两次不符查 `narration dropped` reason=exact_speech_exhausted、narrationKey=<id>:early-stop，静音、字幕和保存各一次，无第三次，下一轮正常。抢话查 outcome=interrupted，无补播。未启动则 line=stopped。

## Acceptance self-check

- [x] ① 生产入口协议回放三条主路径通过。② 收益有同输入对照。③ 七个边界均覆盖。④ 四个流式对照及既有断言通过。⑤ 三次独立变异红，备份恢复绿。
- [x] 证据档位 static-contract、hermetic-protocol、fault-injection。仅 :early-stop 使用第三参数。检查日志不含应用名和台词。无测试专用生产导出。
- [ ] mini 真实通话及完整私有门禁。
- [ ] 推送后最终 HEAD 的 CI、prompt gate 和人工合并审批。

## 任务书缺什么、我假设了什么

- 语言按 VOICE_APP_STOP 英文停止句或 opened 后缀识别，其他使用中文。允许规范化差异后，字幕及存储统一用宿主原句。转写与音频是否一致依赖上游，未独立识别 PCM。
- heldMs 从首帧到判定，G 的 468 ms 为模拟时间。重试复用现有退避，计数按叙述对象独立于普通拒绝。卡住时避免 watchdog 裸重建绕过检查，已丢弃的 response ID 在本通话保留以挡迟帧。回放的 WebSocket、裁判、启动工具和外部存储为替身，持久化只检查写入边界。
- 其他可能被改写的固定文案仅列举，未修改。包括 cancel_task 工具结果、delegate_task 工具结果、停止报告和问题提示。

## 返修验收补录

本轮只增加两个独立用例和证据，既有断言未动。测试提交、基线和两个预期失败见上方返修反向变异。原测量窗口与分母保留，没有新增设备读数。

### 通过

- 7972bad7a93bb657、03ee021e0720298a、024acc93d90aeecf。由 `tests/unit/voiceEarlyFirstStep.test.ts:552` 注册 `tests/unit/voiceAppStopCases.ts:55–83`。模拟 Calculator 启动成功，输入 Open Calculator, actually, stop.，连续两次 exact_mismatch。预期与实测均为同一英文指令、同一 :early-stop ID、同一裸原句共注入两次，首次无字幕，第二次后等 10 秒只有一条最终原句字幕，工具仅调用一次。vr-full:165。
- 024acc93d90aeecf。队列入口 `tests/unit/voiceNarrationDelivery.test.ts:72–88`，先 busy 再连续两次不符。预期与实测均为 busy 后重发，仍有 `src/shared/constants/voice.ts:510` 规定的一次改口重试，第二次不符返回「好的，我就停在这里。」，总注入 3 次，超时后不增加。vr-full:1380。
- 7972bad7a93bb657、7b78840bcf165d5e 的原错误句、首答和双错回放见 vr-full:292,297,319。4a4fb9c67d721683 的英文、停止、追问、缺转写、XML、打断、超时及用量见 vr-full:298,318,320,329,334,354–356。03ee021e0720298a 的四类原顺序见 vr-full:357–360。输入和断言沿用 G，均符合预期。

`npx vitest run tests/unit/services/voice tests/unit/voiceExactSpeechCall.test.ts tests/unit/voiceNarrationDelivery.test.ts tests/unit/voiceTransportContract.test.ts tests/unit/voiceXmlFallbackCall.test.ts tests/unit/voiceEarlyFirstStep.test.ts tests/unit/voiceWorkTelemetry.test.ts tests/unit/openaiRealtimeTransport.test.ts --reporter=verbose`

vr-full 165,292,297,298,318,319,320,329,334,354,355,356,357,358,359,360,1380,1405,1406

```text
 ✓ tests/unit/voiceEarlyFirstStep.test.ts > Voice early first-step open (production path) > retries the exact app stop tuple once before a single silent caption 11ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > holds the denial, rejects late audio and releases only the retry 320ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized opened on first attempt 74ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized english on first attempt 79ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized stopped on first attempt 57ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > caps retries and answers the next turn after caption fallback 49ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks extra question 30ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks missing final 34ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks XML 93ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks interrupt 106ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > keeps a stalled attempt inside the same retry budget 29ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > counts discarded usage 21ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > streams ordinary in the original order 2ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > streams finished in the original order 2ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > streams progress in the original order 2ms
 ✓ tests/unit/voiceExactSpeechCall.test.ts > streams voice-question:q:0:ask in the original order 2ms
 ✓ tests/unit/voiceNarrationDelivery.test.ts > narration delivery acknowledgement > keeps one exact mismatch retry after a busy rejection 12ms
 Test Files  12 passed (12)
      Tests  275 passed (275)
```

以下公开检查全部退出 0。10 个 TS 文件通过含 1000 有效行上限的 ESLint。仅解析收据路径。

vr-static 1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23

```text
npx eslint src/host/services/voice/realtimeTransport.ts src/host/services/voice/voiceExactSpeech.ts src/host/services/voice/voiceNarrationQueue.ts src/host/services/voice/voiceSessionService.ts src/host/services/voice/voiceTelemetry.ts src/shared/constants/voice.ts src/shared/contract/voice.ts tests/unit/voiceAppStopCases.ts tests/unit/voiceExactSpeechCall.test.ts tests/unit/voiceNarrationDelivery.test.ts
exit=0
node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit=0
node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit=0
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
exit=0
npm run typecheck

> code-agent@0.35.0 typecheck
> node node_modules/typescript7/bin/tsc --noEmit

exit=0
```

### 失败与未运行

- 预期红例见 vr-C 和 vr-A。首次 npm ci 遇到镜像 HTTP 403 后终止，按仓库设置改用 npm ci --ignore-scripts --replace-registry-host=always --no-audit 与 npm run rebuild-native:system，SQLite smoke 通过。公开检查无遗留失败。
- 本轮根目录同 vprobe 命令只执行一次，标准输出第 1 行为 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。下游仍须对交付 HEAD 跑完整门。mini 的 mq-focus.py 未运行，云端同范围 Vitest 275 通过、0 失败、0 跳过。无 UI 或浏览器交互变化，Playwright 不适用。
- 4698d53b4b064d36、7b78840bcf165d5e 的实机部分待 N-VOICE-EARLY-FIRST-STEP-PARTIAL-DROPPED-NATIVE-REALRUN 按设备复验清单执行。未调用付费语音。最终 HEAD CI（含 typecheck）、队列 prompt gate 和收据待核对，每项 CI 只证明该作业明列内容。

## Rework r1 (2026-12-31)

PR #5553 / 8268141049，I1 接受。Linux Node v24.22.3。沿用 f872419afc54acc964c2fabfe2a226ca503b3058，fetch 的 origin/main 8e6f23b708908177c4bf321951ed49ab6f7b8437 已是祖先。R1-G、R1-S、R1-T 被测提交 528cee2a18605735c1cf92659d1fc2dedf3d0be4。后续仅追加证据，以下代号是本地运行 ID，代码块首列为原始临时文件行号。

### I1 根因与处理

旧代码在创建前记永久打断，创建后立即结束尝试，队列清除在途记录。噪声没有后续回复可清除 userSpeaking。现由 realtimeTransport.ts 的 speech_started 暂停，voiceExactSpeech.ts 保留音频、最终字幕和完成事件，按原顺序结算。voiceSessionService.ts 将压音中的候选交给现有语义判定，即使客户端报告 playing=false。确认打断时静音丢弃。背景声、附和或停说后 1200 ms 无最终字幕则恢复核对并释放队列。异步判官真打断立即生效，未打断按已有 1500 ms 判官预算复查。旧候选不能通过延时回调放行新候选。通话结束时结算待处理的 done 用量。对照检索了创建前、创建后、主动 interrupt、超时、播放回执与 response.done 路径。未改提示词、普通播报或 renderer。

### 失败（预期反例）

R1-R，原始文件 r1negative。以 528cee2a18605735c1cf92659d1fc2dedf3d0be4 的同一测试，cp 备份生产文件，换回 f872419af 的四个生产文件，git diff f872419af --exit-code -- src 退出 0。运行 `npx vitest run tests/unit/voiceExactSpeechCall.test.ts --reporter=verbose`。随后从 cp 备份恢复，git diff --exit-code 退出 0。原三项反向变异保留在上方「反向变异」，本轮只反转 I1。旧实现把三次噪声都判为 interrupted，正确回复均未送达，错答未重试。另两处失败分别为语义判定前已丢弃和停滞未按缺转写处理。

```text
85 voice exact speech checked {"workItemId":"voice-work-1798395725035-r83igj:early-stop","attempt":1,"outcome":"interrupted","heldMs":0,"line":"opened"}
89 voice exact speech checked {"workItemId":"voice-work-1798395725035-bjawki:early-stop","attempt":1,"outcome":"interrupted","heldMs":468,"line":"opened"}
93 voice exact speech checked {"workItemId":"voice-work-1798395725035-zgz8v1:early-stop","attempt":1,"outcome":"interrupted","heldMs":468,"line":"opened"}
97 voice exact speech checked {"workItemId":"voice-work-1798395725035-5n8sgb:early-stop","attempt":1,"outcome":"interrupted","heldMs":468,"line":"opened"}
119  FAIL  tests/unit/voiceExactSpeechCall.test.ts > blocks interrupt
120 AssertionError: expected [ { …(5) } ] to deeply equal []
131 +     "outcome": "interrupted",
146  FAIL  tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during before create and drains the queue
147  FAIL  tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during held audio and drains the queue
148  FAIL  tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during TV verdict and drains the queue
149 AssertionError: resume original frames: expected [] to deeply equal [ 'noise1', 'noise2', 'noise3' ]
171  FAIL  tests/unit/voiceExactSpeechCall.test.ts > unblocks a mismatch retry after empty VAD without a new user turn
172 AssertionError: expected [ Array(1) ] to deeply equal [ …(2) ]
192  FAIL  tests/unit/voiceExactSpeechCall.test.ts > restores the stalled-response watchdog after noise clears
193 AssertionError: expected [ { …(5) } ] to match object [ { outcome: 'no_transcript' } ]
218       Tests  6 failed | 14 passed (20)
```

### 通过与验收对照

R1-G，原始文件 r1full。运行 `npx vitest run tests/unit/services/voice tests/unit/voiceExactSpeechCall.test.ts tests/unit/voiceNarrationDelivery.test.ts tests/unit/voiceTransportContract.test.ts tests/unit/voiceXmlFallbackCall.test.ts tests/unit/voiceEarlyFirstStep.test.ts tests/unit/voiceWorkTelemetry.test.ts tests/unit/openaiRealtimeTransport.test.ts --reporter=verbose`。T 为 tests/unit/voiceExactSpeechCall.test.ts。入口 attachVoiceClient，真实 Qwen transport，模拟 WebSocket、判官、工具与外部服务。原条文和逐项自检见本文开头。

- I1 / 4a4fb9c67d721683。T499–552。三个独立回放分别在创建前、压音中触发噪声无 ASR、压音中转写「今晚节目预告」判为 background。预期与实测均为未定时 0 帧 0 字幕，判定后 noise1–3 顺序播放、原句保存一次，播放确认后排队的「选哪份？」发出。相同输入从注入到停说后 1800 ms，每组一次，R1-R 到 R1-G 如实回复 0/3 → 3/3，音频 0/9 → 9/9。空转写加否认在 1800 ms 内重试，正确回复三帧全放。噪声后停滞 14 秒出现 no_transcript 并只重试一次。T410–433 保留 11 秒持续说话静音断言，补入明确「等等，别说了」后核对 interrupted。
- 7972bad7a93bb657 / 7b78840bcf165d5e。T265–409。从 12-27 改口到播放超时后，每例一次。否认首答 0/3 帧、0 字幕、0 保存，正确重试 3/3 帧、一条原句、一次启动。首答正确 3/3。双错 0/6，字幕和保存各一，下一轮仍答。预期均符合。与 main 的同输入对照见「收益对照」，本轮未重测实机收益。
- 4a4fb9c67d721683 / 03ee021e0720298a / 024acc93d90aeecf。T373–496。英文、未启动、追问、缺转写、XML、用量及四种普通流的断言恢复后均绿，注入和顺序见原始行。历史三项单独反转的被测提交和红行见「反向变异」。未放宽 voiceAppStopCases 断言。

```text
161  ✓ tests/unit/voiceEarlyFirstStep.test.ts > Voice early first-step open (production path) > retries the exact app stop tuple once before a single silent caption 97ms
281 voice exact speech checked {"workItemId":"voice-work-1798395725035-t0v3k8:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
282 {"response_id":"bad","transcript":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-t0v3k8:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-t0v3k8:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}
285 voice exact speech checked {"workItemId":"voice-work-1798395725035-t0v3k8:early-stop","attempt":2,"outcome":"matched","heldMs":468,"line":"opened"}
286 {"response_id":"ok","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-t0v3k8:early-stop"},{"type":"response.created","responseId":"ok","narrationId":"voice-work-1798395725035-t0v3k8:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-t0v3k8:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"},{"workItemId":"voice-work-1798395725035-t0v3k8:early-stop","attempt":2,"outcome":"matched","heldMs":468,"line":"opened"}],"audio":["ok1","ok2","ok3"],"captions":["文本编辑已经打开了。我就停在这里。"],"saved":["文本编辑已经打开了。我就停在这里。"],"launches":1}
288  ✓ tests/unit/voiceExactSpeechCall.test.ts > holds the denial, rejects late audio and releases only the retry 701ms
290 voice exact speech checked {"workItemId":"voice-work-1798395725035-b4t99g:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"opened"}
291 {"response_id":"ok","transcript":"文本编辑已经打开了！ 我就停在这里！ ","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"ok","narrationId":"voice-work-1798395725035-b4t99g:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-b4t99g:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"opened"}],"audio":["ok1","ok2","ok3"],"captions":["文本编辑已经打开了。我就停在这里。"],"saved":["文本编辑已经打开了。我就停在这里。"],"launches":1}
293  ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized opened on first attempt 303ms
295 voice exact speech checked {"workItemId":"voice-work-1798395725035-158p2j:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"opened"}
296 {"response_id":"ok","transcript":"ＣＡＬＣＵＬＡＴＯＲ is already open. I'll stop here.","injections":["[BACKEND] Say exactly “Calculator is already open. I'll stop here.” with nothing before or after it. Ask no question."],"created":[{"type":"response.created","responseId":"ok","narrationId":"voice-work-1798395725035-158p2j:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-158p2j:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"opened"}],"audio":["ok1","ok2","ok3"],"captions":["Calculator is already open. I'll stop here."],"saved":["Calculator is already open. I'll stop here."],"launches":1}
299 voice exact speech checked {"workItemId":"voice-work-1798395725035-1b41w1:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"stopped"}
300 {"response_id":"ok","transcript":"好的，我就停在这里！ ","injections":["[BACKEND] 请逐字照读「好的，我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"ok","narrationId":"voice-work-1798395725035-1b41w1:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-1b41w1:early-stop","attempt":1,"outcome":"matched","heldMs":468,"line":"stopped"}],"audio":["ok1","ok2","ok3"],"captions":["好的，我就停在这里。"],"saved":["好的，我就停在这里。"],"launches":0}
302  ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized english on first attempt 249ms
304 voice exact speech checked {"workItemId":"voice-work-1798395725035-is41bj:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
305 {"response_id":"bad","transcript":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-is41bj:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-is41bj:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}
308 voice exact speech checked {"workItemId":"voice-work-1798395725035-is41bj:early-stop","attempt":2,"outcome":"mismatched","heldMs":468,"line":"opened"}
309 {"response_id":"again","transcript":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-is41bj:early-stop"},{"type":"response.created","responseId":"again","narrationId":"voice-work-1798395725035-is41bj:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-is41bj:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"},{"workItemId":"voice-work-1798395725035-is41bj:early-stop","attempt":2,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":["文本编辑已经打开了。我就停在这里。"],"saved":["文本编辑已经打开了。我就停在这里。"],"launches":1}
311  ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized stopped on first attempt 82ms
313 {"next":["answer"],"captions":["文本编辑已经打开了。我就停在这里。","在。"],"active":true}
316 voice exact speech checked {"workItemId":"voice-work-1798395725035-grze9w:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
317 {"response_id":"bad","transcript":"文本编辑已经打开了。我就停在这里。还需要帮助吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-grze9w:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-grze9w:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}
320 voice exact speech checked {"workItemId":"voice-work-1798395725035-gtrcg4:early-stop","attempt":1,"outcome":"no_transcript","heldMs":468,"line":"opened"}
321 {"response_id":"bad","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-gtrcg4:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-gtrcg4:early-stop","attempt":1,"outcome":"no_transcript","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}
323  ✓ tests/unit/voiceExactSpeechCall.test.ts > caps retries and answers the next turn after caption fallback 118ms
324  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks extra question 38ms
325  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks missing final 78ms
327 voice exact speech checked {"workItemId":"voice-work-1798395725035-wlasql:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
328 {"response_id":"bad","transcript":"<invoke name=\"cancel_task\"></invoke>","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-wlasql:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-wlasql:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}
330  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks XML 178ms
332 {"response_id":"bad","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-rfcbgs:early-stop"}],"checks":[],"audio":[],"captions":[],"saved":[],"launches":1}
335 voice exact speech checked {"workItemId":"voice-work-1798395725035-rfcbgs:early-stop","attempt":1,"outcome":"interrupted","heldMs":11468,"line":"opened"}
337  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks interrupt 146ms
339 voice exact speech checked {"workItemId":"voice-work-1798395725035-u7nxyr:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
340 {"response_id":"bad","transcript":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-u7nxyr:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-u7nxyr:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}
343 {"totalTokens":7,"inputTokens":4,"outputTokens":3,"inputAudioTokens":0,"inputTextTokens":4,"outputAudioTokens":3,"outputTextTokens":0}
346 {"workItemId":"ordinary","injected":[],"order":["a","收到","b","收到了。"]}
349 {"workItemId":"finished","injected":[{"type":"conversation.item.create","item":{"type":"message","role":"user","content":[{"type":"input_text","text":"[BACKEND] 「报告」做完了。已生成。"}]}},{"type":"response.create"}],"order":["a","收到","b","收到了。"]}
352 {"workItemId":"progress","injected":[{"type":"conversation.item.create","item":{"type":"message","role":"user","content":[{"type":"input_text","text":"[BACKEND] 正在整理。"}]}},{"type":"response.create"}],"order":["a","收到","b","收到了。"]}
355 {"workItemId":"voice-question:q:0:ask","injected":[{"type":"conversation.item.create","item":{"type":"message","role":"user","content":[{"type":"input_text","text":"[BACKEND] 选哪份？"}]}},{"type":"response.create"}],"order":["a","收到","b","收到了。"]}
357  ✓ tests/unit/voiceExactSpeechCall.test.ts > keeps a stalled attempt inside the same retry budget 165ms
358  ✓ tests/unit/voiceExactSpeechCall.test.ts > counts discarded usage 42ms
359  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams ordinary in the original order 35ms
360  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams finished in the original order 6ms
361  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams progress in the original order 6ms
363 {"response_id":"noise","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"noise","narrationId":"voice-work-1798395725035-e6cfb7:early-stop"}],"checks":[],"audio":[],"captions":[],"saved":[],"launches":1}
366 {"timing":"before create","audio":["noise1","noise2","noise3"],"saved":["文本编辑已经打开了。我就停在这里。"],"injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 用户需要回答「报告」。\n现在只问：「选哪份？」选项是：1，甲：第一份；2，乙：第二份。\n等用户回答，不要替他选择，不要回答别的问题。"],"checks":[{"workItemId":"voice-work-1798395725035-e6cfb7:early-stop","attempt":1,"outcome":"matched","heldMs":1668,"line":"opened"}]}
368  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams voice-question:q:0:ask in the original order 6ms
369  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during before create and drains the queue 87ms
371 {"response_id":"noise","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"noise","narrationId":"voice-work-1798395725035-pxc4b2:early-stop"}],"checks":[],"audio":[],"captions":[],"saved":[],"launches":1}
374 {"timing":"held audio","audio":["noise1","noise2","noise3"],"saved":["文本编辑已经打开了。我就停在这里。"],"injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 用户需要回答「报告」。\n现在只问：「选哪份？」选项是：1，甲：第一份；2，乙：第二份。\n等用户回答，不要替他选择，不要回答别的问题。"],"checks":[{"workItemId":"voice-work-1798395725035-pxc4b2:early-stop","attempt":1,"outcome":"matched","heldMs":1668,"line":"opened"}]}
377 {"response_id":"noise","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"noise","narrationId":"voice-work-1798395725035-n09v9d:early-stop"}],"checks":[],"audio":[],"captions":[],"saved":[],"launches":1}
380 {"timing":"TV verdict","audio":["noise1","noise2","noise3"],"saved":["文本编辑已经打开了。我就停在这里。"],"injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 用户需要回答「报告」。\n现在只问：「选哪份？」选项是：1，甲：第一份；2，乙：第二份。\n等用户回答，不要替他选择，不要回答别的问题。"],"checks":[{"workItemId":"voice-work-1798395725035-n09v9d:early-stop","attempt":1,"outcome":"matched","heldMs":1968,"line":"opened"}]}
383 {"response_id":"noise","transcript":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"noise","narrationId":"voice-work-1798395725035-jauhc2:early-stop"}],"checks":[],"audio":[],"captions":[],"saved":[],"launches":1}
386 voice exact speech checked {"workItemId":"voice-work-1798395725035-jauhc2:early-stop","attempt":2,"outcome":"matched","heldMs":468,"line":"opened"}
387 {"response_id":"retry","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"noise","narrationId":"voice-work-1798395725035-jauhc2:early-stop"},{"type":"response.created","responseId":"retry","narrationId":"voice-work-1798395725035-jauhc2:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-jauhc2:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"},{"workItemId":"voice-work-1798395725035-jauhc2:early-stop","attempt":2,"outcome":"matched","heldMs":468,"line":"opened"}],"audio":["retry1","retry2","retry3"],"captions":["文本编辑已经打开了。我就停在这里。"],"saved":["文本编辑已经打开了。我就停在这里。"],"launches":1}
389  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during held audio and drains the queue 53ms
390  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during TV verdict and drains the queue 61ms
391  ✓ tests/unit/voiceExactSpeechCall.test.ts > unblocks a mismatch retry after empty VAD without a new user turn 43ms
392  ✓ tests/unit/voiceExactSpeechCall.test.ts > restores the stalled-response watchdog after noise clears 59ms
1412  ✓ tests/unit/voiceNarrationDelivery.test.ts > narration delivery acknowledgement > keeps one exact mismatch retry after a busy rejection 58ms
1434  Test Files  12 passed (12)
1435       Tests  280 passed (280)
```

### 本地公开自检

R1-S 原始文件 r1static，`npx eslint $(git diff origin/main --name-only -- '*.ts')`（10 个文件，含 1000 有效行上限），`node scripts/host-chinese-error-ratchet.mjs`、`node scripts/attention-budget-ratchet.mjs`、`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 顺序执行，全部退出 0。只解析收据路径。R1-T 原始文件 r1type，`npm run typecheck` 退出 0。

```text
1 eslint exit=0
2 [host-chinese-error-ratchet] 扫描 607 个 host 源文件
3 [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
4 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
5 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
6 [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
7 [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
8 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
9 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
10 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
2 > code-agent@0.35.0 typecheck
3 > node node_modules/typescript7/bin/tsc --noEmit
```

环境故障已恢复。npm ci --replace-registry-host=always 在 onnxruntime-node 安装阶段报 `getaddrinfo EAI_AGAIN api.nuget.org`（r1npm:17），回滚中启动的首次 Vitest 缺 chai，未跑测试。npm install --ignore-scripts --no-save --replace-registry-host=always --no-audit 恢复依赖，npm run rebuild-native:system 的 SQLite smoke 通过，未修改锁文件。voiceHomeProjectBoundary 测试期间 stderr 出现 git 的 not a git repository 提示，四项断言均通过。公开检查无遗留失败。

### 未运行

- R1-P 仅在仓库根目录运行一次任务书 resolveAnswerSideRoot 探针，标准输出第 1 行 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。完整门、mq-focus.py 和 mq-gate.sh 留给下游。云端只跑同范围 Vitest。无浏览器 UI、renderer 或交互代码变更，Playwright 不适用。
- 4698d53b4b064d36 / 7b78840bcf165d5e。未使用付费语音 key。实机仍由 N-VOICE-EARLY-FIRST-STEP-PARTIAL-DROPPED-NATIVE-REALRUN 按本文「设备复验清单」在 mini 记录设备、构建、动作与原生日志。补测压音时咳嗽和电视声，核对 `voice interrupt judged` classification=background（有判官时）、`voice exact speech checked` outcome=matched、`narration delivery confirmed` reason=playback 与后续任务 `narration injected`。明确叫停才预期 interrupted。回放帧不能证明耳听结果。
- 最终 HEAD CI（含 typecheck）、队列 prompt gate 和收据待核对。CI 只证明各作业明列要求。

## Rework r2 (2026-12-31)

PR #5553 / 8269163152，接受 I2。Linux Node v24.22.3。起点 4e86f10d3550c16dd467e873e16b0efbb5191873，开工 fetch 的 origin/main 8e6f23b708908177c4bf321951ed49ab6f7b8437 已是祖先。以下 R2-R 为只加测试的 a660698f40a09dc3f53251af06249127e4b170c4，R2-G、R2-S、R2-T 均为 300908592deee5ed0a8831eab7451a3f7ed34a6a。之后只追加证据。运行 ID 为本地标识，摘录首列为原始临时文件行号。

### I2 根因和判断

每次 speech_started 都替换暂停候选，旧候选的结算被忽略，没有 speech_stopped 就没有空文本兜底。response.done 和最终字幕一起被扣住，isResponding 使播放确认定时器不断续期。核对 realtimeTransport.ts:787,873,1038–1052、voiceExactSpeech.ts:38–60、voiceNarrationQueue.ts:218–229 和所有清除 inFlight 的路径。

任务未指定秒数。沿用 src/shared/constants/voice.ts:214 的 15000 ms 误打断上限，保留 11000 ms 后明确叫停的保护。voiceSessionService.ts:537–555,594–601 从本次暂停首个 VAD 起只设一个期限，后续候选只换身份。确认打断仍丢弃。到期仍无明确打断或响应请求时，即使判官尚未返回也按当前证据恢复原核对流程。若真实用户持续说话却一直没有可用判定，达到上限可能恢复播报，需在实机检验。正常提前结算清除定时器。voiceNarrationQueue.ts:232–235,248,279,488,496,524,542 在送达、重试、丢弃、挂断和撤销时一并清理。注入措辞、模型、renderer 未变。

### 失败（反向变异与恢复）

R2-R，r2red。以原 PR 生产代码加同一组回归测试运行 `npx vitest run tests/unit/voiceExactSpeechCall.test.ts -t 'continuous VAD|repeated VAD' --reporter=verbose`。20 项因筛选未跑。两个场景在截止点都没有音频。从 cp 备份恢复两个修复文件，再跑 R2-G 全范围，断言位置相同。

```text
25 stdout | tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during continuous VAD and drains the queue
26 {"response_id":"noise","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"noise","narrationId":"voice-work-1798395725035-8estf3:early-stop"}],"checks":[],"audio":[],"captions":[],"saved":[],"launches":1}
28 stdout | tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during repeated VAD and drains the queue
29 {"response_id":"noise","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"noise","narrationId":"voice-work-1798395725035-5of8qb:early-stop"}],"checks":[],"audio":[],"captions":[],"saved":[],"launches":1}
40  FAIL  tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during continuous VAD and drains the queue
41  FAIL  tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during repeated VAD and drains the queue
42 AssertionError: resume original frames: expected [] to deeply equal [ 'noise1', 'noise2', 'noise3' ]
54  ❯ tests/unit/voiceExactSpeechCall.test.ts:521:45
65  Test Files  1 failed (1)
66       Tests  2 failed | 20 skipped (22)
```

### 通过与 Acceptance self-check

R2-G，r2full。运行 `npx vitest run tests/unit/services/voice tests/unit/voiceExactSpeechCall.test.ts tests/unit/voiceNarrationDelivery.test.ts tests/unit/voiceTransportContract.test.ts tests/unit/voiceXmlFallbackCall.test.ts tests/unit/voiceEarlyFirstStep.test.ts tests/unit/voiceWorkTelemetry.test.ts tests/unit/openaiRealtimeTransport.test.ts --reporter=verbose`。T 为 tests/unit/voiceExactSpeechCall.test.ts。通过 attachVoiceClient、真实实时传输和模拟 ws 回放「请打开文本编辑。等等，先别打开了。」。模拟启动成功，模型返回正确原句，首帧后 468 ms 触发 VAD。T:499–537 分别不发停止、每秒停止再开始一次共更新 14 次。两者在 14999 ms 都应无音频字幕，15000 ms 都应按序放出三帧、字幕与保存各一条、只核对一次，播放回执后发出下一条排队问题。均符合，heldMs=15468 包含暂停前 468 ms。首个 VAD 至 15000 ms 的相同窗口，2 次回放共 6 帧，R2-R 收到 0/6，R2-G 收到 6/6。前测在首个音频断言失败，未将后续问题计为前测观测值。

|证据 ID|本轮结果与 r2full 行号|
|---|---|
|7972bad7a93bb657 ①|268–275 错后重试仅正确三帧和一条保存，启动一次。277–285 标点差异首答通过。295–306 两错后静音、原句字幕保存、无第三次、下轮有答。|
|4a4fb9c67d721683 ②|282–293 英文和未启动通过。308–338 多问、缺转写、XML、真实打断阻断和停滞通过。358 用量通过。375–406 含两种持续噪声、空 VAD 重试与看门狗恢复。|
|03ee021e0720298a ③|359–362 普通、完成、进度和问题的原注入与帧序通过。|
|024acc93d90aeecf ④|三项原始负控见本文「反向变异」及对应版本，本轮只反转 I2，r2red:40–42 对应 r2full:396,404。|
|4698d53b4b064d36 ⑤|设备未跑，见下方。|
|7b78840bcf165d5e ⑥|原否认句前后对照见「收益对照」，本轮 269,273 错答泄漏 0/3，重试 3/3。持续背景声对照见上。|

```text
268 voice exact speech checked {"workItemId":"voice-work-1798395725035-3v5v57:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
269 {"response_id":"bad","transcript":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-3v5v57:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-3v5v57:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}
272 voice exact speech checked {"workItemId":"voice-work-1798395725035-3v5v57:early-stop","attempt":2,"outcome":"matched","heldMs":468,"line":"opened"}
273 {"response_id":"ok","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-3v5v57:early-stop"},{"type":"response.created","responseId":"ok","narrationId":"voice-work-1798395725035-3v5v57:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-3v5v57:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"},{"workItemId":"voice-work-1798395725035-3v5v57:early-stop","attempt":2,"outcome":"matched","heldMs":468,"line":"opened"}],"audio":["ok1","ok2","ok3"],"captions":["文本编辑已经打开了。我就停在这里。"],"saved":["文本编辑已经打开了。我就停在这里。"],"launches":1}
388 {"timing":"continuous VAD","audio":["noise1","noise2","noise3"],"saved":["文本编辑已经打开了。我就停在这里。"],"injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 用户需要回答「报告」。\n现在只问：「选哪份？」选项是：1，甲：第一份；2，乙：第二份。\n等用户回答，不要替他选择，不要回答别的问题。"],"checks":[{"workItemId":"voice-work-1798395725035-evzkz7:early-stop","attempt":1,"outcome":"matched","heldMs":15468,"line":"opened"}]}
394 {"timing":"repeated VAD","audio":["noise1","noise2","noise3"],"saved":["文本编辑已经打开了。我就停在这里。"],"injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 用户需要回答「报告」。\n现在只问：「选哪份？」选项是：1，甲：第一份；2，乙：第二份。\n等用户回答，不要替他选择，不要回答别的问题。"],"checks":[{"workItemId":"voice-work-1798395725035-ygpiu5:early-stop","attempt":1,"outcome":"matched","heldMs":15468,"line":"opened"}]}
275  ✓ tests/unit/voiceExactSpeechCall.test.ts > holds the denial, rejects late audio and releases only the retry 1064ms
285  ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized opened on first attempt 149ms
290  ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized english on first attempt 171ms
293  ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized stopped on first attempt 97ms
306  ✓ tests/unit/voiceExactSpeechCall.test.ts > caps retries and answers the next turn after caption fallback 279ms
319  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks extra question 124ms
329  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks missing final 420ms
330  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks XML 453ms
337  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks interrupt 134ms
338  ✓ tests/unit/voiceExactSpeechCall.test.ts > keeps a stalled attempt inside the same retry budget 97ms
358  ✓ tests/unit/voiceExactSpeechCall.test.ts > counts discarded usage 112ms
359  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams ordinary in the original order 49ms
360  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams finished in the original order 12ms
361  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams progress in the original order 2ms
362  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams voice-question:q:0:ask in the original order 1ms
375  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during before create and drains the queue 48ms
382  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during held audio and drains the queue 87ms
383  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during TV verdict and drains the queue 93ms
396  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during continuous VAD and drains the queue 91ms
404  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during repeated VAD and drains the queue 47ms
405  ✓ tests/unit/voiceExactSpeechCall.test.ts > unblocks a mismatch retry after empty VAD without a new user turn 70ms
406  ✓ tests/unit/voiceExactSpeechCall.test.ts > restores the stalled-response watchdog after noise clears 25ms
1451  Test Files  12 passed (12)
1452       Tests  282 passed (282)
1453    Start at  00:45:46
1454    Duration  68.24s (import 43%, transform 39%, tests 17%, setup 1%)
```

R2-S，r2static，依次执行 `npx eslint $(git diff origin/main --name-only -- '*.ts')`（10 文件，含千行限制）、`node scripts/host-chinese-error-ratchet.mjs`、`node scripts/attention-budget-ratchet.mjs`、`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`。R2-T，r2type，`npm run typecheck`。均退出 0。

```text
1 eslint exit=0
2 [host-chinese-error-ratchet] 扫描 607 个 host 源文件
3 [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
4 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
5 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
6 [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
7 [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
8 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
9 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
10 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
2 > code-agent@0.35.0 typecheck
3 > node node_modules/typescript7/bin/tsc --noEmit
```

环境恢复记录。npm ci 在镜像下载停滞，镜像探测返回 HTTP 403，停止该进程后以 npm install --ignore-scripts --no-save --replace-registry-host=always --no-audit 和 npm run rebuild-native:system 完成安装，r2deps 中 SQLite smoke 通过。未改锁文件。r2full:1437–1438 的 git 非仓库提示与上一轮相同，1439–1442 四项边界测试通过。公开检查无遗留失败。

### 未运行与下游复验

- R2-P，仓库根目录按任务书运行一次 resolveAnswerSideRoot 探针，stdout:1 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。完整门、mq-focus.py、mq-gate.sh 由下游在交付 HEAD 复验。旧收据不覆盖本次提交。无 UI 或浏览器交互代码改动，Playwright 不适用。
- 最终 HEAD 的 CI 含 typecheck、队列 prompt gate 与收据待核对。CI 只证明明列的作业要求。未调用付费语音服务。
- N-VOICE-EARLY-FIRST-STEP-PARTIAL-DROPPED-NATIVE-REALRUN 按本文「设备复验清单」记录设备、构建、动作与原生结果。加测持续电视声与每秒触发一次 VAD。关联同一 early-stop 的 `narration injected`、`response.created`、`voice exact speech checked`（attempt=1, line=opened, outcome=matched, heldMs）、`narration delivery confirmed`（reason=playback）和后续问题的 `narration injected`。明确打断查 outcome=interrupted 且无播放。实机耳听、延迟和设备日志仍待采集。

## Public CI repair (2027-01-01)

PR #5553 开工核对为 open，源仓库、分支和 a2a84d77bd30a82c8ec66ceb6f3df4bd2ffb9889 均符合任务。Linux Node v24.22.3。以该提交为第一父，正常合入本轮 fetch 的 origin/main 6d19ca59f979f861b88d92a28ddfb72e19a1aa06，包含 #5525 和 #5558。无冲突，合并提交 6559ad3698c638bd8adffc181710465a7800ad79 为下列合入后测试版本。后续仅追加证据。共享测试与注册表相对 origin/main 无差异。未改系统时钟，未另加修复。下列 repair-* 为本轮本地运行标识及原始日志文件名，首列为行号。

### 失败与复现

[运行 53064604877，作业 164318031806](https://github.com/neo-cowork/code-agent/actions/runs/53064604877/job/164318031806) 对应 a2a84d77b。作业列表仅 Unit + renderer vitest (shard 2/6) 失败。原日志下载返回 Forbidden，无法引用远端原始行。以下是本地原提交实测。合入前后均执行 `npx vitest run tests/unit/services/capabilities/capabilityCenterService.test.ts --reporter=verbose`。repair-red 退出 1。库存预期允许创建草稿，却返回 false。操作拒绝预期 disabled MCP，实际为 expired_registry。

```text
23  FAIL  tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > builds a local inventory without leaking secrets
24 AssertionError: expected { …(16) } to match object { kind: 'mcp_template', …(4) }
35 -     "canInstallDraft": true,
36 +     "canInstallDraft": false,
63  FAIL  tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects non-toggleable capability actions before they reach runtime services
64 AssertionError: expected [Function] to throw error including 'disabled MCP' but got 'Registry trust metadata blocked draft…'
66 Expected: "disabled MCP"
67 Received: "Registry trust metadata blocked draft generation: expired_registry"
69  ❯ tests/unit/services/capabilities/capabilityCenterService.test.ts:1247:6
80  Test Files  1 failed (1)
81       Tests  2 failed | 11 passed (13)
```

### 通过与逐项自检

repair-green 退出 0。原失败的两项通过，另有三项明确覆盖注册表到期时和到期后拒绝草稿。两次用例总数分别为 13 和 16。

```text
6  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > builds a local inventory without leaking secrets 109ms
16  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > blocks the same shipped MCP draft at the exact expiry boundary 168ms
17  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects installDraft for the shipped MCP template at expiry 144ms
18  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects installDraft for the shipped MCP template after expiry 33ms
19  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects non-toggleable capability actions before they reach runtime services 295ms
21  Test Files  1 passed (1)
22       Tests  16 passed (16)
```

repair-voice 退出 0，`npx vitest run tests/unit/services/voice tests/unit/voiceExactSpeechCall.test.ts tests/unit/voiceNarrationDelivery.test.ts tests/unit/voiceTransportContract.test.ts tests/unit/voiceXmlFallbackCall.test.ts tests/unit/voiceEarlyFirstStep.test.ts tests/unit/voiceWorkTelemetry.test.ts tests/unit/openaiRealtimeTransport.test.ts --reporter=verbose`。入口 attachVoiceClient 和真实 transport，模拟 ws 与外部服务。下方为本轮原始帧与逐例结果。1408–1409 仍有 git 非仓库提示，1410–1413 对应四项测试通过。

|原始 ID|预期和本轮观测|
|---|---|
|7972bad7a93bb657|输入「请打开文本编辑。等等，先别打开了。」且启动成功。11–18 先错后对，仅正确帧有序释放、一次启动一次保存。28 首答接受标点差异，48 两错后仅原句字幕、无第三次、下一轮正常。|
|4a4fb9c67d721683|33、43 英文与未启动通过。58–93 追加提问、无最终转写、XML、打断均无错误播放，XML 未执行，弃答仍计费。117–167 噪声恢复、重试与超时通过。|
|03ee021e0720298a|113–116 普通、完成、进度、问题的注入与帧序断言全部通过。|
|024acc93d90aeecf|原三项红绿对照及版本见「反向变异」。本轮仅合入上游，未重做变异，原断言通过见 18、48。|
|4698d53b4b064d36|未开展实机验证，沿用「设备复验清单」。|
|7b78840bcf165d5e|沿用「收益对照」相同输入与窗口，从首帧至错误回答末帧，原基线泄漏 3/3，本轮第 12 行 0/3，错误保存 1→0。第 16 行正确重试 3/3、保存原句一次。仅为帧级数据。|

```text
11 voice exact speech checked {"workItemId":"voice-work-1798395725035-31bs06:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}
12 {"response_id":"bad","transcript":"好，那就不打开了。需要我帮你做点别的吗？","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-31bs06:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-31bs06:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"}],"audio":[],"captions":[],"saved":[],"launches":1}
15 voice exact speech checked {"workItemId":"voice-work-1798395725035-31bs06:early-stop","attempt":2,"outcome":"matched","heldMs":468,"line":"opened"}
16 {"response_id":"ok","transcript":"文本编辑已经打开了。我就停在这里。","injections":["[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。","[BACKEND] 请逐字照读「文本编辑已经打开了。我就停在这里。」，前后不要加任何内容，不要提问。"],"created":[{"type":"response.created","responseId":"bad","narrationId":"voice-work-1798395725035-31bs06:early-stop"},{"type":"response.created","responseId":"ok","narrationId":"voice-work-1798395725035-31bs06:early-stop"}],"checks":[{"workItemId":"voice-work-1798395725035-31bs06:early-stop","attempt":1,"outcome":"mismatched","heldMs":468,"line":"opened"},{"workItemId":"voice-work-1798395725035-31bs06:early-stop","attempt":2,"outcome":"matched","heldMs":468,"line":"opened"}],"audio":["ok1","ok2","ok3"],"captions":["文本编辑已经打开了。我就停在这里。"],"saved":["文本编辑已经打开了。我就停在这里。"],"launches":1}
18  ✓ tests/unit/voiceExactSpeechCall.test.ts > holds the denial, rejects late audio and releases only the retry 1064ms
28  ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized opened on first attempt 208ms
33  ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized english on first attempt 89ms
43  ✓ tests/unit/voiceExactSpeechCall.test.ts > accepts normalized stopped on first attempt 108ms
48  ✓ tests/unit/voiceExactSpeechCall.test.ts > caps retries and answers the next turn after caption fallback 137ms
58  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks extra question 103ms
59  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks missing final 56ms
77  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks XML 88ms
78  ✓ tests/unit/voiceExactSpeechCall.test.ts > blocks interrupt 86ms
92  ✓ tests/unit/voiceExactSpeechCall.test.ts > keeps a stalled attempt inside the same retry budget 53ms
93  ✓ tests/unit/voiceExactSpeechCall.test.ts > counts discarded usage 72ms
113  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams ordinary in the original order 11ms
114  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams finished in the original order 2ms
115  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams progress in the original order 7ms
116  ✓ tests/unit/voiceExactSpeechCall.test.ts > streams voice-question:q:0:ask in the original order 8ms
117  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during before create and drains the queue 67ms
133  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during held audio and drains the queue 106ms
142  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during TV verdict and drains the queue 86ms
143  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during continuous VAD and drains the queue 41ms
162  ✓ tests/unit/voiceExactSpeechCall.test.ts > resumes after noise during repeated VAD and drains the queue 87ms
166  ✓ tests/unit/voiceExactSpeechCall.test.ts > unblocks a mismatch retry after empty VAD without a new user turn 80ms
167  ✓ tests/unit/voiceExactSpeechCall.test.ts > restores the stalled-response watchdog after noise clears 47ms
1448  Test Files  12 passed (12)
1449       Tests  282 passed (282)
```

repair-type 为 `npm run typecheck`，repair-static 依次为 `npx eslint $(git diff origin/main --name-only -- '*.ts')`（10 文件）、`node scripts/host-chinese-error-ratchet.mjs`、`node scripts/attention-budget-ratchet.mjs` 和 `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`。均退出 0。

```text
2 > code-agent@0.35.0 typecheck
3 > node node_modules/typescript7/bin/tsc --noEmit
1 eslint exit=0
2 [host-chinese-error-ratchet] 扫描 607 个 host 源文件
3 [host-chinese-error-ratchet] 中文 error 字面量 current=130 baseline=146
4 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
5 [host-chinese-error-ratchet] ✓ 低于基线 16 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
6 [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
7 [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
8 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
9 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
10 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
```

### 未运行与待核对

- repair-probe 在合并提交仓库根目录仅运行一次任务指定 resolveAnswerSideRoot 探针，stdout 第 1 行 `MISSING`。NOT_RUN gates:fast / private-inputs / mini。完整门、mq-focus、mq-gate 留给下游。相对本轮 main 无 UI、renderer 或浏览器交互改动，Playwright 不适用。
- 交付 HEAD 的 CI、队列 prompt gate 与收据仍待核对。CI 仅证明各作业明确要求，未据此判定业务验收完成。未使用付费语音服务。真实设备、构建、听感、日志仍由 N-VOICE-EARLY-FIRST-STEP-PARTIAL-DROPPED-NATIVE-REALRUN 复验。

## Rework r3 (2027-01-01)

起点 origin/main 1ef987ee812762167a38cfdbb06fac2236edee98（#5553 已合入）。用例提交 691a39d1f7，修复提交 3059012d50。本节取代 Rework r2 中“到期恢复播报”的判断。

### 根因

r2 为避免持续噪声卡住队列，规定压住音频满 15000 ms 后，只要没有判成打断就恢复播音。没有判定不等于用户说完了，所以用户一直在说话时 Neo 会抢话。按“没有用户说完的证据就放音”这个同一原因排查，还有四个入口：上一句的转写晚到时用户已开始说下一句；停口 1200 ms 但已听到字、最终转写未到；最终转写到了但判官不可用且规则只给出 unverified；宿主请求这句话之前用户已经又开口。

### 处理

- 放音只剩两种情况：停口后没有听到任何字，或最终转写被判为背景声、附和、短碎片。此外一律不放音。
- 满 15000 ms 或最终转写没有可用判定时，丢弃压住的音频，用字幕显示并保存一次宿主原句，不重试，丢弃原因记为 exact_speech_withheld。
- 用户还在说时队列不放行其他播报，停口后再放行。到期后用户的话按普通一轮回答。
- 重试退避期间的噪声、上游漏建回答且反复触发 VAD 两种情况，停口后都能继续送达。
- 注入措辞、系统提示、普通播报和 renderer 未改。

### 取舍

持续背景噪声里用户只看到字幕，听不到这句话。相比盖住用户说话，选择静音。`voice exact speech checked` 的 outcome 仍只用任务书规定的四个值，到期和无判定记为 interrupted，由 `narration dropped` 的 reason 区分。

### 复验日志

N-VOICE-EARLY-FIRST-STEP-PARTIAL-DROPPED-NATIVE-REALRUN 在「设备复验清单」之外加测：压住这句话时连续说话 20 秒以上。预期没有这句话的声音，`voice exact speech checked` outcome=interrupted，`narration dropped` reason=exact_speech_withheld，字幕和保存各一次，说完后正常回答。本轮未使用付费语音 key，未做真实通话。

## Rework r3 (2027-01-02)

处理 PR #5572 ai-review 的 I1。起点为上一轮交付 3abec2ef77 合入 origin/main a5dd4c9e57 后的 5e7c4384cc。

### 根因

上一轮在 `response.created` 处理里为 `:early-stop` 加“用户正在说话就压住”的判断时，把原来挂在 `if (event.narrationId)` 后面的 `else responseOrigins.created(...)` 接到了新 `if` 上。结果只要不是“`:early-stop` 且用户正在说话”，宿主播报的回答也会调用 `created`，取走排给用户回答的那条归属。真正的用户回答随后退回“用户最近一句”：派活歧义闸、工具调用的 utteranceId 和说做一致核对都按错的那句话判断。改前复现到两种后果：半句话的派活没有被拦住直接派出；用户前一句的派活被当成已撤回那句的，只回了停止语。

只有在用户回答尚未被上游确认、期间“用户最近一句”又变了时才会显现，所以此前的用例没有覆盖。

### 处理

- 是否宿主播报只看 `narrationId`，与用户是否在说话无关。只有不带 `narrationId` 的回答才取归属。
- `:early-stop` 的压住判断单独成段，不再影响归属。15 秒上限、原句比对、重试和队列规则未改。
- 用例加在 `tests/unit/voiceAppStopCases.ts`，经会话的真实事件处理和工具调用入口：普通播报、无人说话时的 `:early-stop`、用户说话时的 `:early-stop`（同时核对仍压住、到期只出字幕）、中间没有播报。该文件既有断言未改。

### 同形排查

- `voiceSessionService.ts` 里 `responseOrigins` 的其余用法只读或只写“用户最近一句”：用户最终转写、判官放行后的补记、`response.done` 的说做一致核对、工具调用取归属。没有第二处由播报回答取走或清空归属。
- `voiceInterruptEvaluation.ts` 的 `requested` 只在用户这一轮请求回答时调用，两处 `respond` 都属于用户回答。
- `VoiceResponseOrigins.forCall` 在没有回答 id 时会取走一条归属。生产 transport 的两个工具调用入口都带非空回答 id，播报回答走不到这里。
- transport 的 `responseCreateInFlight` 是单个布尔值，播报回答建立后会复位，之后新发的用户请求会清掉更早未确认的归属。这是 #5553 之前就有的设计，前提是上游一次只确认一个请求，由既有用例“E、F 都已发出，上游只确认了 E”固定，用户请求之间同样如此，本轮不改。

### 交付前预审另外三处

交付前预审在上一轮的压住逻辑里指出三处，都先用真实 transport 的回放复现，再修：

- 原句丢失：这句话的回答还没建立时，先来一段拿不到判定的话（已决定只出字幕），紧接着又来一段纯噪声，第二段会把“只出字幕”的决定改回去。回答建立后被丢弃，既没有声音也没有字幕和保存。现在一旦决定只出字幕就不再撤回。
- 队列卡住：用户在 15 秒到期前停口、已听到字但最终转写一直不来时，到期之后的停顿不再被当作“用户说完”，后面的播报要等到用户下一句话才放行。现在到期之后停顿即视为说完。
- 暂停残留：这句话在回答建立前已被打断时，transport 仍保持暂停状态，直到用户这段话结束，期间卡住的回答没有看门狗。现在丢弃时一并结束暂停。

三处都只影响 `:early-stop` 这句话被压住的分支，15 秒上限、原句比对和重试次数未改。用例在 tests/unit/voiceExactSpeechCall.test.ts 末尾。

第二次预审又指出同一分支里的一处：

- 重试卡住：这句话因比对不符或上游没建回答而转入重试后，15 秒计时器随原来那次注入一起清掉。此时用户说了话又停下、最终转写一直不来，就再没有东西结束等待，重试和后面的播报要等到用户下一句话才放行。现在只有计时器还在时才等最终转写，计时器不在时停顿即视为说完。上面“队列卡住”那一处改用同一个条件，不再单独记“已到期”。

### 复验

真实通话仍由 N-VOICE-EARLY-FIRST-STEP-PARTIAL-DROPPED-NATIVE-REALRUN 复验，本轮未使用付费语音 key。这次改动不改变该单清单里的日志行。
