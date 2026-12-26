# 后台任务结束后的汇报点名回复语言

后台任务结束时，Host 给主对话注入一条隐藏的中文通知，让模型向用户汇报。用户用英文提问时，模型只看到这条中文通知，汇报常常跟成中文。现在这条通知的末尾多一句话，直接点名回复语言。

语言取自用户自己最近一条真实请求：请求里写了「Reply in English」「请用英文回复」这类明确指令的按指令，否则按正文语种，识别不出来时沿用界面语言。隐藏通知本身不参与识别。

这句话同时写明先后顺序，与设置里常驻偏好的既有约定一致：

1. 用户发起这项任务的那条消息里明确指定了回复语言，或者在本次对话里提过仍然有效的长期要求的，用那种语言。只针对之前某一次回复的要求不算。
2. 否则，用户在设置里保存了回复语言偏好的，用该偏好。
3. 否则，用 Host 点名的语言，只回复一次，不附带其他语言的翻译。

链接和按钮上的文字也跟着同一种语言：点名语言之后紧跟一句「回复里的链接或按钮文字也必须是这种语言」，两条例外也写明命中时整条回复连同链接文字一起换语言。

英文请求时模型收到的句子是：

> Reply only in English, once; do not add a translation. Any link or button label in the reply must be in English as well. Two exceptions, in this order, and each one switches the whole reply, labels included, to that language: if the user's own message that started this task (not this background-task notice) explicitly asks for a specific reply language, or the user earlier gave a standing reply-language instruction in this conversation that still applies, use that language (a one-time request made for an earlier reply does not count); otherwise, if the user saved a reply-language preference in Settings, use that preference.

中文请求时收到对应的中文句。系统提示词和沟通约定没有改动。

这句话不举「Open notes.md」这类例子。带例子的写法在真跑里让模型在 25 次汇报中有 19 次主动附上打开文件的链接（此前约十次一次），其中 2 次链接写法是坏的。

只靠这句话还不够：用户存了中文回复偏好、这次写明 Reply in English 时，50 次真跑仍有 1 次英文汇报的末尾出现「[打开 trip-summary.md](!open:trip-summary.md)」。所以汇报落库前再检查一次（后台汇报本来就是整条写完、清理过路径和链接后才显示）：正文里没有中文、而打开或预览文件的链接文字里有中文时，把链接文字换成文件名本身。中文文件名保持原样，正文是中文的汇报不动，普通对话的回复不经过这一步。检查在 `src/host/services/commandCenter/backgroundTaskReportCleanup.ts` 的 `relabelChineseFileLinksInNonChineseReply`，由 `systemContextStack.ts` 在后台汇报轮调用，对应测试在 `tests/unit/agent/systemContextStack.persistence.test.ts`。

回归测试见 `tests/unit/services/foregroundWake.test.ts` 的 `explicit reply-language instruction on wake prompts`，经 `createForegroundWake` 覆盖两个通知分支、中英文请求、界面语言回退、隐藏通知不作语言来源、明确指定语言排在设置偏好之前、上一项任务的单次语言要求不带到下一项任务，以及链接文字的语言跟在点名的语言后面。
