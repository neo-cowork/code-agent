# 后台任务结束后的汇报点名回复语言

后台任务结束时，Host 给主对话注入一条隐藏的中文通知，让模型向用户汇报。用户用英文提问时，模型只看到这条中文通知，汇报常常跟成中文。现在这条通知的末尾多一句话，直接点名回复语言。

语言取自用户自己最近一条真实请求：请求里写了「Reply in English」「请用英文回复」这类明确指令的按指令，否则按正文语种，识别不出来时沿用界面语言。隐藏通知本身不参与识别。

这句话同时写明先后顺序，与设置里常驻偏好的既有约定一致：

1. 用户在本次对话里明确指定过回复语言的，用最近一次指定的语言。
2. 否则，用户在设置里保存了回复语言偏好的，用该偏好。
3. 否则，用 Host 点名的语言，只回复一次，不附带其他语言的翻译。

英文请求时模型收到的句子是：

> Reply only in English, once; do not add a translation. Two exceptions, in this order: if the user's own messages in this conversation (not this background-task notice) explicitly ask for a specific reply language, use the language they asked for most recently; otherwise, if the user saved a reply-language preference in Settings, use that preference.

中文请求时收到对应的中文句。系统提示词和沟通约定没有改动。

回归测试见 `tests/unit/services/foregroundWake.test.ts` 的 `explicit reply-language instruction on wake prompts`，经 `createForegroundWake` 覆盖两个通知分支、中英文请求、界面语言回退、隐藏通知不作语言来源，以及明确指定语言排在设置偏好之前。
