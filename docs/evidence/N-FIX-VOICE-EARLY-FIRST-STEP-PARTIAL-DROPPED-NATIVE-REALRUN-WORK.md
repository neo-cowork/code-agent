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
