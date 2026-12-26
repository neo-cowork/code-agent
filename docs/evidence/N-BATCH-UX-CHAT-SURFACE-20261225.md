# N-BATCH-UX-CHAT-SURFACE-20261225

Branch `mq/batch-ux-chat-surface-20261225`, based on `0730d1f82`. The fast gate stopped at input resolution. The Cloud checkout lacks the configured or sibling private evaluation archive. The requested fleet-console runner, its two recipes, the fixture, and the dogfood model setting are also absent. No live approvals were requested or issued. Evidence below distinguishes static analysis, hermetic verification and live verification.

## Acceptance

> ① A, light theme: copy the input with `cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"` and send "请用 Read 读取 会议纪要.md，列出三条待办。". Expand the successful step. Screenshots before and after the change, with text and background colours measured in the page and a ratio of at least 4.5:1. Path proof: the `Read` call in `messages.tool_calls` and the result body rendered by `ToolDetails`.

**r2:** done on the mini in the running web app. The Read result measures 2.19:1 on `origin/main` and 16.12:1 on this branch in light mode. The r0 text follows. Blocked on the fleet-console fixture, runner and model setting. No persisted `messages.tool_calls` record or live before/after screenshots were collected. In the component harness, `ToolDetails` rendered the fixture as a successful Read result. Replaying its prior classes over the light page produced RGB (82, 82, 91) on composited RGB (133, 137, 145), or **2.20:1**. The revised box measures **16.12:1**. [Prior class replay](N-BATCH-UX-CHAT-SURFACE-20261225/light-prior-class-replay.png) · [Revised light theme](N-BATCH-UX-CHAT-SURFACE-20261225/tool-surfaces-light.png)

> ② A, all four boxes (two parameter boxes, the result body, live output) in light and dark: a table of measured colours and ratios, plus screenshots, with no visible regression in dark. If live output cannot be caught in a run, render the real `LiveToolOutput` with the built theme CSS and say so.

System Chromium measured visible markup from the real `ToolDetails` and `LiveToolOutput` components with built renderer CSS. The failure row measures the actual result body of a failed browser text-entry fixture. The four boxes use the theme's surface and border tokens. Failure output uses the danger foreground and border tokens. In `ToolResultMediaDisplays.tsx`, the image and video footers both retain a fixed tinted background. The video poster area also has a fixed background. These three elements are outside the four result boxes. A browser fixture using the actual footer classes measured 1.48:1 for the image label, 1.63:1 for the video label and 1.33:1 for video information in light mode. In dark mode the measurements were 12.00:1, 10.52:1 and 3.63:1 respectively. The fixed footer tint remains an accessibility defect for those low-contrast labels.

| Box | Light foreground / background | Ratio | Dark foreground / background | Ratio |
| --- | --- | ---: | --- | ---: |
| Edit parameters | #18181B / #F4F4F5 | 16.12:1 | #F4F4F5 / #18181B | 16.12:1 |
| Read parameters | #18181B / #F4F4F5 | 16.12:1 | #F4F4F5 / #18181B | 16.12:1 |
| Result body | #18181B / #F4F4F5 | 16.12:1 | #F4F4F5 / #18181B | 16.12:1 |
| Live output | #18181B / #F4F4F5 | 16.12:1 | #F4F4F5 / #18181B | 16.12:1 |
| Failed result body | #B91C1C / #F4F4F5 | 5.89:1 | #FCA5A5 / #18181B | 9.33:1 |

The four standard borders resolve to `rgba(0, 0, 0, 0.04)` in light mode and `rgba(255, 255, 255, 0.04)` in dark mode. [Light capture](N-BATCH-UX-CHAT-SURFACE-20261225/tool-surfaces-light.png) · [Dark capture](N-BATCH-UX-CHAT-SURFACE-20261225/tool-surfaces-dark.png) · [Raw measurements](../../.reports/batch-chat/contrast-final.log)

The component fixture shows the user-provided filename. The failed browser action shows the internal selector `#sample-field` and the English state `failed` in Chinese. These are existing result-copy defects outside the contrast change. No raw command or absolute internal path was visible in the tool fixture. The surrounding real chat still needs a separate visible-text audit.

> ③ A, the automatic check: put `bg-gray-900/50` back in one box from a backup copy → red; restore → green. Paste the raw red lines.

The source regression checks all four boxes and retains the raw-error surface in its count. In a temporary checkout, restoring the fixed class in `LiveToolOutput` produced the following output.

```text
     × LiveToolOutput uses the theme surface for output boxes 52ms
AssertionError: expected 'import type { ToolCall } from \'@shar…' not to contain 'bg-gray-900/50'
```

Restoring the fix passed all 30 tests across the four mutation suites.

> ④ B: a before/after table for every changed entry in both languages, with a column stating that the promise is unchanged. Screenshots of all three groups in Chinese and English.

The card summary that stood here was replaced in r2, because its Memory row did not match the code. The table below has one row per changed string. It is generated from `git diff origin/main...HEAD` on the eight copy files, so a row cannot describe a change that is not there. Old examples for the Chinese credential cards come from `src/shared/contract/authInventory.ts`, which the page showed before. Captures of the running web app: [Permissions and data boundaries zh](N-BATCH-UX-CHAT-SURFACE-20261225/privacy-boundaries-zh.png) · [Permissions and data boundaries en](N-BATCH-UX-CHAT-SURFACE-20261225/privacy-boundaries-en.png) · [Voice transcription zh](N-BATCH-UX-CHAT-SURFACE-20261225/privacy-voice-zh.png) · [Voice transcription en](N-BATCH-UX-CHAT-SURFACE-20261225/privacy-voice-en.png) · [Stored credentials zh](N-BATCH-UX-CHAT-SURFACE-20261225/privacy-credentials-zh.png) · [Stored credentials en](N-BATCH-UX-CHAT-SURFACE-20261225/privacy-credentials-en.png)

**src/shared/i18n/privacyBoundaryIndexZh.ts** (39 strings)

| # | Entry id | Field | Old text | New text | Promise unchanged |
| ---: | --- | --- | --- | --- | --- |
| 1 | desktop | summary | 应用截图、窗口文本、辅助功能点击和系统音频是四条不同边界。 | 截图、读取窗口文字、代你点击和读取系统声音是四件不同的事，分开管理。 | Yes. |
| 2 | desktop | data | 屏幕截图; 窗口标题和文本; 辅助功能树; 系统音频状态 | 屏幕截图; 窗口标题和文本; 辅助功能可以读取的界面结构; 系统音频状态 | Yes. Same 4 items. |
| 3 | desktop | storage | 截图和派生摘要保存在本机缓存或当前会话附件。 | 截图和根据截图生成的摘要保存在本机缓存或当前会话附件。 | Yes. |
| 4 | desktop | cloud | 只有在云端模型参与桌面任务时，截图或摘要才会进入模型上下文。 | 只有在云端模型参与桌面任务时，截图或摘要才会发送给模型。 | Yes. |
| 5 | desktop | revoke | 去 macOS 系统设置撤回屏幕录制/辅助功能权限，或关闭 Appshots/Native Desktop。 | 去 macOS 系统设置撤回屏幕录制或辅助功能权限，或在 Neo 里关闭应用截图和桌面活动。 | Yes. |
| 6 | voice | summary | 聊天语音、voice paste、桌面音频、通道语音分别声明转写服务、本地/云端和日志策略。 | 聊天语音、语音粘贴、桌面声音和外部语音消息各有自己的转写服务、传送方式和记录规则。 | Yes. |
| 7 | voice | data | 麦克风音频; 临时音频文件; 转写文本; 转写服务和耗时元数据 | 麦克风音频; 临时音频文件; 转写文本; 转写服务和处理时间 | Yes. Same 4 items. |
| 8 | voice | storage | 音频只应临时落盘；转写文本进入当前会话、剪贴板动作或通道回复。 | 音频只应临时保存在设备上；转写文本进入当前会话、剪贴板或通道回复。 | Yes. |
| 9 | voice | cloud | 取决于转写路径；Groq、智谱、Kimi 等外部转写服务会出云端。 | 使用 Groq、智谱、Kimi 等外部转写服务时，语音数据会发往这些服务。 | Yes. |
| 10 | voice | revoke | 撤回麦克风权限，或在对应语音/通道/模型服务设置里关闭云端路径。 | 撤回麦克风权限，或在对应的语音、通道或模型服务设置里关闭云端转写。 | Yes. |
| 11 | voiceprint | summary | 通话内临时说话人区分与跨通话认出本人是两件事：前者不落盘不建档，后者需要你显式注册。 | 通话内临时说话人区分与跨通话认出本人是两件事：前者不会保存数据或建立档案，后者需要你主动登记声纹。 | Yes. The first saves nothing, the second needs you to enroll. |
| 12 | voiceprint | data | 声纹特征向量（192 维数学向量，非音频）; 注册与最近匹配时间戳 | 用 192 个数字表示的声音特征; 登记时间和最近识别时间 | Yes. Same 2 items. |
| 13 | voiceprint | cloud | 永不上传：声纹向量不出本机、不进诊断包。识别准确性无法完全保证，因此声纹只用于个性化与说话人区分，绝不用于解锁或授权。 | 永不上传：声音特征只留在本机、不进诊断包。识别准确性无法完全保证，因此声纹只用于个性化与说话人区分，绝不用于解锁或授权。 | Yes. Never uploaded, not in diagnostic bundles, never used to unlock or authorize. |
| 14 | call_recording | storage | 只存本机数据目录的录音文件夹，受三重上限管辖：保留 7 天、总量 500MB、最多 10 通，任一超限自动清理最旧的。每次清理都记台账，在实时语音设置里能看到删了几个、释放多少、触发的是哪条上限。 | 只存本机数据目录的录音文件夹，有三项保存上限：保留 7 天、总量 500MB、最多 10 通，任一超限自动清理最旧的。每次清理都有记录，在实时语音设置里能看到删了几个、释放多少、触发的是哪条上限。 | Yes. 7 days, 500 MB, 10 calls, oldest removed first. |
| 15 | call_recording | cloud | 永不自动上传。只有你在导出诊断包时**显式勾选**，录音才会进包；诊断包本身也只导出到你指定的本地路径，发给谁由你决定。 | 永不自动上传。只有你在导出诊断包时主动勾选，录音才会进包；诊断包本身也只导出到你指定的本地路径，发给谁由你决定。 | Yes. Never automatic; only when you tick it on export. |
| 16 | channel | summary | HTTP API、飞书、Telegram 的消息面和凭证面要分开看。 | 通过 HTTP API、飞书或 Telegram 接收的消息，与用于连接这些服务的密钥分别处理。 | Yes. |
| 17 | channel | data | 入站消息; sender/chat 元数据; 附件; channel token/app secret | 收到的消息; 发送者和会话信息; 附件; 连接密钥和应用密码 | Yes. Same 4 items. |
| 18 | channel | storage | 通道配置进 secure storage；默认 local-redact 后再进入会话。 | 连接设置保存在受保护的位置。默认先在本机遮盖消息里的敏感信息，再把消息放进对话。 | Yes. |
| 19 | channel | cloud | 回复会发回对应通道；模型推理可能使用脱敏后的消息内容。 | 回复会发回对应通道；模型可能使用遮盖敏感信息后的消息。 | Yes. |
| 20 | channel | revoke | 禁用或删除通道账号，或去外部平台撤销 token。 | 禁用或删除通道账号，或去外部平台撤销连接密钥。 | Yes. |
| 21 | mcp_plugin | summary | MCP server、插件命令、hook 和外部服务风险需要在详情页可见。 | MCP 服务、插件命令、自动触发的操作和外部服务有哪些风险，需要在详情页看得到。 | Yes. "Needs to be visible on the detail page" kept as a requirement (corrected in r2). |
| 22 | mcp_plugin | data | server/tool 名称; 工具参数; resources; 插件 manifest; hook 上下文 | 服务和工具名称; 传给工具的信息; 可访问的资料; 插件说明; 自动操作用到的信息 | Yes. Same 5 items. |
| 23 | mcp_plugin | storage | MCP/plugin 配置保存在本地；OAuth/token 走对应 auth inventory。 | MCP 和插件设置保存在本机；授权凭证列在下方的已保存凭证中。 | Yes. "auth inventory" is the Stored credentials section on the same page. |
| 24 | mcp_plugin | cloud | 取决于 server/plugin；openWorld 和外部服务能力默认按高风险表达。 | 数据是否离开本机取决于服务或插件。能访问开放网络或外部服务的功能默认标为高风险。 | Yes. |
| 25 | mcp_plugin | revoke | 禁用 server/plugin，撤回 OAuth，或删除 env/header secret。 | 停用服务或插件、撤回授权，或删除启动服务和发送请求时用到的密钥。 | Yes. |
| 26 | model_provider | summary | 模型服务的密钥是凭证边界；prompt/工具结果是否出云端是数据边界。 | 密钥用于连接模型服务。你发的话和工具结果是否离开本机，取决于使用的模型服务。 | Yes. |
| 27 | model_provider | data | provider API key; base URL; 模型请求上下文; 工具摘要 | 模型服务密钥; 服务地址; 发给模型的相关内容; 工具摘要 | Yes. Same 4 items. |
| 28 | model_provider | storage | 密钥进入 secure storage / Keychain；普通设置读取只显示 configured。 | 密钥保存在受保护的位置（如系统钥匙串）。设置只显示是否已保存密钥。 | Yes. |
| 29 | model_provider | cloud | 使用云端模型时，prompt、工具摘要和必要附件会发给模型服务。 | 使用云端模型时，你发的话、工具摘要和必要附件会发给模型服务。 | Yes. |
| 30 | model_provider | revoke | 删除模型服务密钥，切换本地模型，或去服务商控制台轮换。 | 删除模型服务密钥，切换本地模型，或去服务商网站换一个新密钥。 | Yes. |
| 31 | memory | title | Memory | 记忆 | Yes. Name only. |
| 32 | memory | summary | 记忆默认本地持久化；进入模型上下文时才可能出云端。 | 记忆默认保存在本机；只有发送给模型时才可能离开本机。 | Yes. Local by default; leaves the device only when sent to the model. |
| 33 | memory | data | 记忆文本; 关联会话; 更新时间; 压缩摘要 | 记忆文本; 关联会话; 更新时间; 简短摘要 | Yes. Same 4 items. |
| 34 | memory | cloud | 被选入模型上下文的记忆片段会随当前模型服务出云端。 | 如果使用云端模型，选中的记忆片段会发送给当前模型服务。 | Yes. Only selected snippets, only to the current provider. |
| 35 | telemetry_diagnostic | summary | 自动遥测是 metadata；失败诊断包和用户导出是单独边界。 | 自动收集的使用情况仅包含运行信息。排查故障的诊断包和你主动导出的资料分别处理。 | Yes. |
| 36 | telemetry_diagnostic | data | 运行元数据; 错误分类; 版本指纹; scrub 后的 raw payload | 运行情况; 错误分类; 版本标识; 遮盖敏感信息后的诊断详情 | Yes. Same 4 items. |
| 37 | telemetry_diagnostic | storage | 诊断包先生成在本机；上传前 scrub。 | 诊断包先在本机生成，上传前会遮盖敏感信息。 | Yes. |
| 38 | telemetry_diagnostic | cloud | 自动 telemetry 不含完整 prompt/代码内容；诊断上传需要单独说明。 | 自动收集的记录不包含完整的提问或代码。上传诊断包需要单独说明。 | Yes. "Needs a separate explanation" kept as a requirement (corrected in r2). |
| 39 | telemetry_diagnostic | revoke | 关闭遥测；诊断包上传保持显式动作。 | 关闭遥测；诊断包只有经你主动操作才会上传。 | Yes. Same statement as before: upload is an explicit action. The app does not match it, see "Found while checking". |

**src/renderer/i18n/privacyBoundaryIndexEn.ts** (36 strings)

| # | Entry id | Field | Old text | New text | Promise unchanged |
| ---: | --- | --- | --- | --- | --- |
| 40 | desktop | summary | App screenshots, window text, accessibility clicks and system audio are four separate boundaries. | Taking screenshots, reading window text, clicking for you and reading system audio are four different things, each managed separately. | Yes. |
| 41 | desktop | data | Screenshots; Window titles and text; Accessibility tree; System audio status | Screenshots; Window titles and text; On-screen controls that Accessibility access can read; System audio status | Yes. Same 4 items. |
| 42 | desktop | storage | Screenshots and derived summaries are kept in the local cache or as attachments of the current conversation. | Screenshots and summaries made from them are kept in the local cache or as attachments of the current conversation. | Yes. |
| 43 | desktop | cloud | Screenshots or summaries enter the model context only when a cloud model takes part in a desktop task. | Screenshots or summaries are sent to the model only when a cloud model takes part in a desktop task. | Yes. |
| 44 | desktop | revoke | Revoke Screen Recording / Accessibility in macOS System Settings, or turn off Appshots / Native Desktop. | Turn off Screen Recording or Accessibility access in macOS System Settings, or turn off app screenshots and desktop activity in Neo. | Yes. |
| 45 | voice | summary | Chat voice, voice paste, desktop audio and channel voice each declare their provider, local/cloud path and logging policy. | Chat voice, voice paste, desktop audio and channel voice messages each have their own transcription service, rules for where audio goes and rules for what is logged. | Yes. |
| 46 | voice | data | Microphone audio; Temporary audio files; Transcribed text; Provider and timing metadata | Microphone audio; Temporary audio files; Transcribed text; Service used and processing time | Yes. Same 4 items. |
| 47 | voice | storage | Audio should only touch disk temporarily; transcribed text goes into the current conversation, a clipboard action or a channel reply. | Audio should be stored on this device only temporarily; transcribed text goes into the current conversation, the clipboard or a channel reply. | Yes. |
| 48 | voice | cloud | Depends on the transcription path; external providers such as Groq, Zhipu and Kimi send audio to the cloud. | When an outside transcription service such as Groq, Zhipu or Kimi is used, your audio is sent to that service. | Yes. |
| 49 | voice | revoke | Revoke microphone permission, or turn off the cloud path in the matching voice / channel / provider settings. | Turn off microphone access, or turn off cloud transcription in the matching voice, channel or model provider settings. | Yes. |
| 50 | voiceprint | data | Voiceprint feature vector (a 192-dimension mathematical vector, not audio); Enrollment and latest match timestamps | Voice characteristics represented by 192 numbers; When you enrolled and when your voice last matched | Yes. Same 2 items. |
| 51 | voiceprint | cloud | Never uploaded: the voiceprint vector does not leave this computer and is not included in diagnostic bundles. Recognition accuracy cannot be fully guaranteed, so voiceprints are used only for personalization and telling speakers apart, never to unlock or authorize anything. | Never uploaded: your voice characteristics stay on this computer and are not included in diagnostic bundles. Recognition accuracy cannot be fully guaranteed, so voiceprints are used only for personalization and telling speakers apart, never to unlock or authorize anything. | Yes. Never uploaded, not in diagnostic bundles, never used to unlock or authorize. |
| 52 | channel | summary | For HTTP API, Feishu and Telegram, the message side and the credential side should be looked at separately. | Messages from the HTTP API, Feishu and Telegram are handled separately from the credentials used to connect those services. | Yes. |
| 53 | channel | data | Inbound messages; Sender / chat metadata; Attachments; Channel token / app secret | Received messages; Sender and chat details; Attachments; Connection keys and app passwords | Yes. Same 4 items. |
| 54 | channel | storage | Channel configuration goes into secure storage; messages are redacted locally by default before entering a conversation. | Channel settings are kept in a protected location. By default, sensitive details are hidden on this device before messages are added to a chat. | Yes. |
| 55 | channel | cloud | Replies are sent back to the channel; model inference may use the redacted message content. | Replies are sent back to the channel; the model may use message content after sensitive details are hidden. | Yes. |
| 56 | channel | revoke | Disable or delete the channel account, or revoke the token on the external platform. | Disable or delete the channel account, or cancel the connection key on the external platform. | Yes. |
| 57 | mcp_plugin | summary | The risks of MCP servers, plugin commands, hooks and external services need to be visible on their detail pages. | Detail pages need to show the risks of MCP services, plugin commands, automatic actions and external services. | Yes. "Needs to be visible on the detail page" kept as a requirement (corrected in r2). |
| 58 | mcp_plugin | data | Server / tool names; Tool arguments; Resources; Plugin manifest; Hook context | Service and tool names; Information sent to tools; Materials they can read; Plugin description; Information used by automatic actions | Yes. Same 5 items. |
| 59 | mcp_plugin | storage | MCP / plugin configuration is stored locally; OAuth tokens are tracked in the matching sign-in inventory. | MCP and plugin settings are stored on this device; sign-in credentials are listed under Stored credentials below. | Yes. "auth inventory" is the Stored credentials section on the same page. |
| 60 | mcp_plugin | cloud | Depends on the server or plugin; open-world and external-service capabilities are treated as high risk by default. | Whether data leaves this device depends on the service or plugin. Features that can reach the open internet or outside services are marked high risk by default. | Yes. |
| 61 | mcp_plugin | revoke | Disable the server or plugin, revoke OAuth, or delete the env / header secret. | Turn off the service or plugin, cancel its sign-in access, or delete the keys used to start the service or send requests. | Yes. |
| 62 | model_provider | summary | A provider key is a credential boundary; whether prompts and tool results go to the cloud is a data boundary. | A key connects you to the model provider. The model you use determines whether messages and tool results leave your device. | Yes. |
| 63 | model_provider | data | Provider API key; Base URL; Model request context; Tool summaries | Provider API key; Service address; Related content sent to the model; Tool summaries | Yes. Same 4 items. |
| 64 | model_provider | storage | API keys go into secure storage / Keychain; regular settings reads only show whether one is configured. | Keys are kept in a protected location such as the system Keychain. Settings only show whether a key is saved. | Yes. |
| 65 | model_provider | cloud | When a cloud model is used, prompts, tool summaries and necessary attachments are sent to the provider. | When a cloud model is used, your messages, tool summaries and necessary attachments are sent to the provider. | Yes. |
| 66 | model_provider | revoke | Delete the provider key, switch to a local model, or rotate the key in the provider's console. | Delete the provider key, switch to a local model, or replace the key on the provider's website. | Yes. |
| 67 | memory | summary | Memory is stored locally by default; it can reach the cloud only when it enters the model context. | Memory is stored on this device by default; it can leave the device only when it is sent to the model. | Yes. Local by default; leaves the device only when sent to the model. |
| 68 | memory | data | Memory text; Linked conversations; Last updated time; Compacted summaries | Memory text; Linked conversations; Last updated time; Short summaries | Yes. Same 4 items. |
| 69 | memory | storage | Stored in the local database or the memory folder you configured. | Stored in a database on this device or in the memory folder you chose. | Yes. |
| 70 | memory | cloud | Memory snippets selected into the model context are sent to the current provider. | If you use a cloud model, the selected memory snippets are sent to the current model provider. | Yes. Only selected snippets, only to the current provider. |
| 71 | telemetry_diagnostic | summary | Automatic telemetry is metadata only; failure diagnostic bundles and user exports are separate boundaries. | Automatic usage reports contain only information about how the app runs. Diagnostic bundles for troubleshooting and files you export yourself are handled separately. | Yes. |
| 72 | telemetry_diagnostic | data | Run metadata; Error categories; Version fingerprint; Scrubbed raw payload | Run details; Error categories; Version identifier; Troubleshooting details with sensitive information hidden | Yes. Same 4 items. |
| 73 | telemetry_diagnostic | storage | Diagnostic bundles are generated on this computer first and scrubbed before upload. | Diagnostic bundles are generated on this computer first and have sensitive information hidden before upload. | Yes. |
| 74 | telemetry_diagnostic | cloud | Automatic telemetry contains no full prompts or code; uploading a diagnostic bundle needs a separate explanation. | Automatic reports contain no full prompts or code. Uploading a diagnostic bundle needs a separate explanation. | Yes. "Needs a separate explanation" kept as a requirement (corrected in r2). |
| 75 | telemetry_diagnostic | revoke | Turn off telemetry; uploading a diagnostic bundle stays an explicit action. | Turn off telemetry; a diagnostic bundle is uploaded only when you choose to do it. | Yes. Same statement as before: upload is an explicit action. The app does not match it, see "Found while checking". |

**src/shared/i18n/voiceTranscriptionZh.ts** (16 strings)

| # | Entry id | Field | Old text | New text | Promise unchanged |
| ---: | --- | --- | --- | --- | --- |
| 76 | chat_voice | cloud | 当前实现走 Groq Whisper，音频会发送到外部服务。 | 音频会发送给 Groq Whisper 转成文字。 | Yes. |
| 77 | chat_voice | temporaryStorage | 主进程在系统临时目录写入音频文件，转写完成后删除。 | 音频文件暂存在系统的临时文件夹，转写完成后删除。 | Yes. |
| 78 | chat_voice | logPolicy | 日志只记录 size、mimeType、duration、错误码，不记录转写正文。 | 日志只记录文件大小、音频格式、时长、错误码，不记录转写正文。 | Yes. Same logged fields, transcript still excluded. |
| 79 | voice_paste | title | Voice Paste | 语音粘贴 | Yes. Name only. |
| 80 | voice_paste | trigger | 触发全局 voice paste 录音并把转写结果粘贴到当前应用。 | 开始语音粘贴录音，把转成的文字粘贴到当前应用。 | Yes. |
| 81 | voice_paste | providers | 本地 whisper-cpp; Groq Whisper; 智谱/Kimi 后处理 | 本地 whisper-cpp; Groq Whisper; 智谱/Kimi（整理文字） | Yes. Same 3 items. |
| 82 | voice_paste | cloud | 优先本地 whisper-cpp；本地不可用时回落 Groq，后处理可能调用智谱或 Kimi。 | 优先在本机用 whisper-cpp 转写。本机无法转写时会使用 Groq，整理文字时可能用到智谱或 Kimi。 | Yes. Local first, Groq as fallback, Zhipu or Kimi for the text. |
| 83 | voice_paste | logPolicy | 日志只记录转写服务、字符数、duration、错误码，不记录正文片段。 | 日志只记录转写服务、字数、耗时、错误码，不记录正文片段。 | Yes. Same logged fields, transcript still excluded. |
| 84 | desktop_audio | trigger | 启用桌面音频、会议转写或 Native Desktop 音频能力。 | 启用桌面音频、会议转写或桌面助手的声音功能。 | Yes. |
| 85 | desktop_audio | providers | whisper-cpp; qwen3-asr; none | whisper-cpp; qwen3-asr; 不转写 | Yes. Same 3 items. |
| 86 | desktop_audio | cloud | 取决于当前 Native Desktop ASR engine；本地 engine 不出云端。 | 取决于桌面助手选用的转写服务。使用本机转写时，音频不会离开这台设备。 | Yes. |
| 87 | desktop_audio | logPolicy | 日志记录 engine、duration、音频段数量和错误码，不记录转写正文。 | 日志记录所用转写服务、耗时、音频段数量和错误码，不记录转写正文。 | Yes. Same logged fields, transcript still excluded. |
| 88 | channel_audio | providers | 通道 adapter 配置的转写服务 | 为这项外部连接选用的转写服务 | Yes. Same 1 item. |
| 89 | channel_audio | cloud | 独立于桌面 Whisper 设置；是否出云端由通道 ASR 配置决定。 | 音频是否离开设备取决于这项外部连接的转写设置，与桌面 Whisper 设置无关。 | Yes. |
| 90 | channel_audio | temporaryStorage | 下载的音频附件应只在本机临时保存并按消息处理周期清理。 | 下载的音频附件应只在本机临时保存，消息处理完成后清理。 | Yes. Temporary, on this device, removed with the message. |
| 91 | channel_audio | logPolicy | 日志只记录 channel、转写服务、duration、错误码，不记录正文。 | 日志只记录消息来源、转写服务、耗时、错误码，不记录正文。 | Yes. Same logged fields, transcript still excluded. |

**src/shared/i18n/authInventoryZh.ts** (23 strings)

| # | Entry id | Field | Old text | New text | Promise unchanged |
| ---: | --- | --- | --- | --- | --- |
| 92 | provider.api_key | storage | secure storage / Keychain / encrypted backup | 受保护的存储位置、系统钥匙串或加密备份 | Yes. |
| 93 | provider.api_key | display | 普通读取只显示 apiKeyConfigured；不展示完整密钥。 | 平时只显示是否已保存密钥，完整密钥不会显示。 | Yes. The full key is never shown. |
| 94 | provider.api_key | diagnosticPolicy | 诊断包和日志必须脱敏模型服务密钥。 | 诊断包和日志必须隐藏模型服务密钥。 | Yes. |
| 95 | channel.token | title | 通道 Token 和 App Secret | 外部通道的连接密钥和应用密码 | Yes. Name only. |
| 96 | channel.token | storage | 通道配置保存在 secure storage。 | 通道设置保存在受保护的位置。 | Yes. |
| 97 | channel.token | display | 表单默认 password/masked；复制完整值必须是显式动作。 | 表单默认隐藏密钥和密码。只有你主动复制，才会取得完整内容。 | Yes. Hidden by default; copying is your own action. |
| 98 | channel.token | diagnosticPolicy | channel raw payload 和日志默认隐藏 token、secret、authorization、cookie。 | 通道的消息详情和日志默认隐藏连接密钥、密码、授权信息和登录信息（Cookie）。 | Yes. |
| 99 | mcp.env | title | MCP 环境变量凭证 | MCP 服务启动时使用的凭证 | Yes. Name only. |
| 100 | mcp.env | storage | MCP server config，本地保存。 | 保存在本机的 MCP 服务设置中。 | Yes. |
| 101 | mcp.env | display | 疑似 secret 的 env value 默认只显示 configured/masked。 | 看起来像密钥或密码的内容默认隐藏，只显示是否已设置。 | Yes. |
| 102 | mcp.env | diagnosticPolicy | MCP 调用日志递归隐藏 secret-like env。 | MCP 操作日志会隐藏各层记录中看起来像密钥或密码的启动设置。 | Yes. |
| 103 | mcp.header | title | MCP Header 凭证 | MCP 发送请求时使用的凭证 | Yes. Name only. |
| 104 | mcp.header | storage | MCP server config，本地保存。 | 保存在本机的 MCP 服务设置中。 | Yes. |
| 105 | mcp.header | display | Header value 默认 masked；JSON 原文编辑需要提示风险。 | 随请求发送的凭证默认隐藏。直接编辑完整配置时需要提示风险。 | Yes. "Needs a risk warning" kept as a requirement (corrected in r2). |
| 106 | mcp.header | diagnosticPolicy | 诊断和日志隐藏 Authorization、cookie、密钥。 | 诊断和日志隐藏授权信息、登录信息（Cookie）和密钥。 | Yes. |
| 107 | mcp.oauth | title | MCP OAuth 授权 | MCP 服务的登录授权 | Yes. Name only. |
| 108 | mcp.oauth | storage | OAuth token store / secure storage。 | 保存在授权凭证库或其他受保护的位置。 | Yes. |
| 109 | mcp.oauth | display | UI 只显示 connected、expired、reauthorize、revoke，不展示 token。 | 页面只显示已连接或已过期，以及重新授权和撤销授权的选项。凭证不会显示。 | Yes. |
| 110 | mcp.oauth | diagnosticPolicy | OAuth token 永不进入普通设置 payload、日志或诊断明文。 | 普通设置数据、日志和诊断资料永远不会包含可直接读取的授权凭证。 | Yes. "Never" kept. |
| 111 | browser.relay_token | title | 浏览器 Relay Token | 浏览器连接密钥 | Yes. Name only. |
| 112 | browser.relay_token | storage | 浏览器扩展本地存储和本机 relay 配置。 | 保存在本机的浏览器扩展及其连接设置中。 | Yes. |
| 113 | browser.relay_token | display | 只显示 token hint 和连接状态；完整 token 只在受控管理动作中出现。 | 只显示密钥提示和连接状态。完整密钥只在受控的管理操作中显示。 | Yes. Full key only in controlled management actions. |
| 114 | browser.relay_token | diagnosticPolicy | relay token、cookie、authorization 在日志和诊断包里脱敏。 | 日志和诊断包会隐藏浏览器连接密钥、登录信息（Cookie）和授权信息。 | Yes. |

**src/renderer/i18n/privacyVoiceAuthEn.ts** (43 strings)

| # | Entry id | Field | Old text | New text | Promise unchanged |
| ---: | --- | --- | --- | --- | --- |
| 115 | chat_voice | cloud | Currently uses Groq Whisper; audio is sent to an external service. | Audio is sent to Groq Whisper to turn it into text. | Yes. |
| 116 | chat_voice | temporaryStorage | The main process writes the audio file to the system temp folder and deletes it once transcription finishes. | The recording is saved in the system’s temporary folder and deleted after transcription. | Yes. |
| 117 | chat_voice | logPolicy | Logs record only size, mimeType, duration and error codes, never the transcribed text. | Logs record only file size, audio format, duration and error codes, never the transcribed text. | Yes. Same logged fields, transcript still excluded. |
| 118 | voice_paste | trigger | Start a global voice paste recording and paste the transcript into the current app. | Start a Voice Paste recording from any app and paste the transcript into the current app. | Yes. |
| 119 | voice_paste | providers | Local whisper-cpp; Groq Whisper; Zhipu/Kimi post-processing | Local whisper-cpp; Groq Whisper; Zhipu/Kimi for tidying up text | Yes. Same 3 items. |
| 120 | voice_paste | cloud | Prefers local whisper-cpp; falls back to Groq when it is unavailable, and post-processing may call Zhipu or Kimi. | Uses whisper-cpp on this device first. If it is unavailable, Groq is used instead, and tidying up the text may use Zhipu or Kimi. | Yes. Local first, Groq as fallback, Zhipu or Kimi for the text. |
| 121 | voice_paste | logPolicy | Logs record only provider, character count, duration and error codes, never fragments of the text. | Logs record only the transcription service, character count, duration and error codes, never fragments of the text. | Yes. Same logged fields, transcript still excluded. |
| 122 | desktop_audio | trigger | Turn on desktop audio, meeting transcription or the Native Desktop audio capability. | Turn on desktop audio, meeting transcription or the desktop assistant audio feature. | Yes. |
| 123 | desktop_audio | providers | whisper-cpp; qwen3-asr; none | whisper-cpp; qwen3-asr; No transcription | Yes. Same 3 items. |
| 124 | desktop_audio | cloud | Depends on the current Native Desktop ASR engine; local engines never leave the device. | This depends on the desktop assistant’s transcription service. When it runs locally, audio stays on this device. | Yes. |
| 125 | desktop_audio | logPolicy | Logs record engine, duration, number of audio segments and error codes, never the transcribed text. | Logs record the transcription service, duration, number of audio segments and error codes, never the transcribed text. | Yes. Same logged fields, transcript still excluded. |
| 126 | channel_audio | providers | The ASR provider configured in the channel adapter | The transcription service selected for the channel | Yes. Same 1 item. |
| 127 | channel_audio | cloud | Independent of the desktop Whisper settings; whether audio leaves the device is decided by the channel ASR configuration. | The channel’s transcription settings determine whether audio leaves this device, independently of desktop Whisper settings. | Yes. |
| 128 | channel_audio | temporaryStorage | Downloaded audio attachments should be kept only temporarily on this device and cleaned up with the message handling cycle. | Downloaded audio attachments should be kept only temporarily on this device and removed once the message has been handled. | Yes. Temporary, on this device, removed with the message. |
| 129 | channel_audio | logPolicy | Logs record only channel, provider, duration and error codes, never the text. | Logs record only the message source, transcription service, duration and error codes, never the text. | Yes. Same logged fields, transcript still excluded. |
| 130 | provider.api_key | storage | secure storage / Keychain / encrypted backup | Protected storage, the system Keychain or an encrypted backup | Yes. |
| 131 | provider.api_key | display | Normal reads only show apiKeyConfigured; the full key is never displayed. | Settings only show whether a key is saved. The full key is never shown. | Yes. The full key is never shown. |
| 132 | provider.api_key | diagnosticPolicy | Diagnostic bundles and logs must redact provider keys. | Diagnostic bundles and logs must hide model provider keys. | Yes. |
| 133 | channel.token | title | Channel tokens and app secrets | Channel connection keys and app passwords | Yes. Name only. |
| 134 | channel.token | examples | HTTP API key; Feishu appSecret; Telegram botToken | HTTP API key; Feishu app password; Telegram bot connection key | Yes. Same 3 items. |
| 135 | channel.token | storage | Channel configuration is kept in secure storage. | Channel settings are kept in a protected location. | Yes. |
| 136 | channel.token | display | Forms default to password/masked; copying the full value must be an explicit action. | Forms hide keys and passwords by default. The full value is copied only when you choose to copy it. | Yes. Hidden by default; copying is your own action. |
| 137 | channel.token | diagnosticPolicy | Channel raw payloads and logs hide token, secret, authorization and cookie by default. | Channel message details and logs hide keys, passwords, authorization details and sign-in cookies by default. | Yes. |
| 138 | mcp.env | title | MCP environment variable credentials | Credentials used to start MCP services | Yes. Name only. |
| 139 | mcp.env | examples | TOKEN; API_KEY; PRIVATE_KEY | Connection keys; Service keys; Private keys | Yes. Same 3 items. |
| 140 | mcp.env | storage | MCP server config, stored locally. | Stored on this device in the MCP service settings. | Yes. |
| 141 | mcp.env | display | Env values that look like secrets only show configured/masked by default. | By default, values that look like passwords or keys are hidden. The page only shows whether they’re set. | Yes. |
| 142 | mcp.env | diagnosticPolicy | MCP call logs recursively hide secret-like env values. | MCP logs hide startup settings that look like passwords or keys, even within nested details. | Yes. |
| 143 | mcp.header | title | MCP header credentials | Credentials sent with MCP requests | Yes. Name only. |
| 144 | mcp.header | examples | Authorization; X-API-Key; Cookie | Authorization details; Service keys; Sign-in cookies | Yes. Same 3 items. |
| 145 | mcp.header | storage | MCP server config, stored locally. | Stored on this device in the MCP service settings. | Yes. |
| 146 | mcp.header | display | Header values are masked by default; editing the raw JSON needs a risk warning. | Values sent with requests are hidden by default. Editing the full configuration directly needs a risk warning. | Yes. "Needs a risk warning" kept as a requirement (corrected in r2). |
| 147 | mcp.header | diagnosticPolicy | Diagnostics and logs hide Authorization, cookie and API key values. | Diagnostic bundles and logs hide authorization details, sign-in cookies and service keys. | Yes. |
| 148 | mcp.oauth | title | MCP OAuth authorization | Sign-in access for MCP services | Yes. Name only. |
| 149 | mcp.oauth | examples | access token; refresh token; client secret | Access credentials; Renewal credentials; App passwords | Yes. Same 3 items. |
| 150 | mcp.oauth | storage | OAuth token store / secure storage. | Kept in the sign-in credential store or another protected location. | Yes. |
| 151 | mcp.oauth | display | The UI only shows connected, expired, reauthorize and revoke; tokens are never displayed. | The page only shows whether the connection is active or expired, with options to renew or remove access. It never displays the credentials. | Yes. |
| 152 | mcp.oauth | diagnosticPolicy | OAuth tokens never enter ordinary settings payloads, logs or diagnostics in plain text. | Ordinary settings data, logs and diagnostic bundles never contain readable sign-in credentials. | Yes. "Never" kept. |
| 153 | browser.relay_token | title | Browser relay token | Browser connection key | Yes. Name only. |
| 154 | browser.relay_token | examples | Chrome extension token; local relay token | Chrome extension connection key; Local browser connection key | Yes. Same 2 items. |
| 155 | browser.relay_token | storage | Browser extension local storage and the local relay configuration. | Stored on this device in the browser extension and its connection settings. | Yes. |
| 156 | browser.relay_token | display | Only the token hint and connection status are shown; the full token appears only in controlled management actions. | The page shows a hint and connection status. The full connection key appears only during controlled management actions. | Yes. Full key only in controlled management actions. |
| 157 | browser.relay_token | diagnosticPolicy | Relay token, cookie and authorization are redacted in logs and diagnostic bundles. | Logs and diagnostic bundles hide the browser connection key, sign-in cookies and authorization details. | Yes. |

**src/renderer/i18n/privacyCredentialExamplesZh.ts** (5 strings)

| # | Entry id | Field | Old text | New text | Promise unchanged |
| ---: | --- | --- | --- | --- | --- |
| 158 | channel.token | examples | HTTP API key; Feishu appSecret; Telegram botToken | HTTP 接口密钥; 飞书应用密码; Telegram 机器人连接密钥 | Yes. Same 3 items. |
| 159 | mcp.env | examples | TOKEN; API_KEY; PRIVATE_KEY | 连接密钥; 服务密钥; 私钥 | Yes. Same 3 items. |
| 160 | mcp.header | examples | Authorization; X-API-Key; Cookie | 授权信息; 服务密钥; 登录信息（Cookie） | Yes. Same 3 items. |
| 161 | mcp.oauth | examples | access token; refresh token; client secret | 访问凭证; 续期凭证; 应用密码 | Yes. Same 3 items. |
| 162 | browser.relay_token | examples | Chrome extension token; local relay token | Chrome 扩展连接密钥; 本机浏览器连接密钥 | Yes. Same 2 items. |

**src/renderer/i18n/zhSettingsWork.ts** (5 strings)

| # | Entry id | Field | Old text | New text | Promise unchanged |
| ---: | --- | --- | --- | --- | --- |
| 163 | privacy | pageDescription | 权限与数据边界总览。默认本地优先；会出云端的路径、通道凭证和诊断包单独表达。 | 了解 Neo 可以访问哪些信息、哪些默认保存在本机、哪些会发给外部服务，以及连接密钥和诊断包如何处理。 | Yes. Page or section introduction, no storage or sharing rule changed. |
| 164 | privacy.boundary | description | 只解释和跳转，具体开关仍留在原设置页。 | 查看各项功能能访问哪些信息，以及去哪里更改设置。 | Yes. Page or section introduction, no storage or sharing rule changed. |
| 165 | privacy.voice | description | 桌面语音、voice paste、桌面音频和通道语音不共用一个权限解释。 | 查看各类录音在哪里转成文字、文件会保存多久，以及日志会记录什么。 | Yes. Page or section introduction, no storage or sharing rule changed. |
| 166 | privacy.auth | title | 凭证库存 | 已保存的凭证 | Yes. Page or section introduction, no storage or sharing rule changed. |
| 167 | privacy.auth | description | 模型服务密钥、OAuth、channel token、MCP env/header、browser relay token 分开管理和展示。 | 查看模型服务、外部通道、MCP 服务和浏览器连接使用的密钥与登录凭证如何保存和展示。 | Yes. Page or section introduction, no storage or sharing rule changed. |

**src/renderer/i18n/enSettingsWork.ts** (6 strings)

| # | Entry id | Field | Old text | New text | Promise unchanged |
| ---: | --- | --- | --- | --- | --- |
| 168 | privacy | pageDescription | Overview of permissions and data boundaries. Local-first by default; cloud paths, channel credentials, and diagnostic packages are shown separately. | See what Neo can access, what stays on this device by default, what goes to online services, and how it handles connection keys and diagnostic bundles. | Yes. Page or section introduction, no storage or sharing rule changed. |
| 169 | privacy.boundary | description | Explains and links out only. The actual switches stay on their original settings pages. | See what each feature can access and where to change its settings. | Yes. Page or section introduction, no storage or sharing rule changed. |
| 170 | privacy.voice | description | Desktop voice, voice paste, desktop audio, and channel voice do not share one permission explanation. | See where each type of recording is turned into text, how long files are kept and what is logged. | Yes. Page or section introduction, no storage or sharing rule changed. |
| 171 | privacy.auth | title | Credential inventory | Stored credentials | Yes. Page or section introduction, no storage or sharing rule changed. |
| 172 | privacy.auth | description | API keys, OAuth, channel tokens, MCP env/header values, and browser relay tokens are managed and shown separately. | See how Neo stores and shows keys and sign-in details for model services, channels, MCP services and the browser connection. | Yes. Page or section introduction, no storage or sharing rule changed. |
| 173 | privacy.telemetry.crashReports | body | Crash and error reports (scrubbed before upload — never contain source code, prompts or secrets). Helps us fix crashes you hit. | Crash and error reports help us fix problems you encounter. Sensitive details are removed before upload. Reports never contain source code, prompts or secrets. | Yes. Cleaned before upload; no source code, prompts or secrets. |

> ⑤ B, the word check: put one listed word back → red; restore → green. Existing privacy copy tests pass, and zh/en ids match one to one.

The check reads rendered text from `PrivacySettings` in both locales, including examples. The first run caught pre-existing English copy in the crash report description. After fixing that phrase, reintroducing `mimeType` in the English chat voice card failed the expected test. Restoring the copy passed all 30 tests across the mutation suites. The final privacy file run passed 14 tests in three files. Typed locale maps and the utility tests cover the same contract IDs in both languages.

```text
     × keeps internal terms out of rendered privacy copy (en) 102ms
AssertionError: expected 'Privacy guardOverview of permissions …' not to match /…/\s*masked|mimeType|raw payload|raw JSON|local-redact|openWorld|scrub|\bhooks?\b|auth inventory|secure storage|OAuth token store
```

> ⑥ C: open Logs without pinning it, then send two text follow-ups ("把第一条待办改写得更具体。", "再给每条待办加一个建议负责人。"). After each reply the panel is still open on Logs and shows the new turn. Path proof: record tabs, active tab and collapsed state before and after the reload that follows each reply.

**r2:** done in the running web app, in Chinese and English. Logs stays open and active after both follow-ups. The r0 text follows. Blocked on the requested dogfood environment. The reload path is exercised with the session store and a mocked load response.

> ⑦ C, unit tests through `switchSession(current, { force: true })`: an unpinned logs tab, its active state and the panel state are unchanged (red before the fix, paste it); moving to another chat drops an unpinned logs tab and carries a pinned one; a panel collapsed by the user stays collapsed.

The force-reload test exercises open and user-collapsed states. The workbench action tests exercise switching with unpinned and pinned Logs. Removing the same-chat guard produced the following failures. Restoring the guard passed all 30 tests across the mutation suites.

```text
     × keeps Logs selected on force reload (collapsed: false) 197ms
     × keeps Logs selected on force reload (collapsed: true) 54ms
AssertionError: expected { showSettings: false, …(204) } to match object { workbenchTabs: [ 'logs' ], …(3) }
```

> ⑧ D, tests: a chat with a stored owner, switch expert, run a chat sync → the box still shows the chosen expert; after an accepted send it shows the owner; after a failed send it keeps the choice. Cover each way of choosing, and a card click. Reverse mutation: restore the unconditional overwrite → red; restore the fix → green.

The explicit selection is stored separately from the owner cache. The composer routes through its shared selection action. The store test covers reload, switching away and back, and consuming the matching choice. The welcome test covers clicking a guest's wake proposal and filling the composer without consuming it. Hermetic tests cover /agent search, @ selection, the add menu, the slash-command picker and a failed inline /agent send. Each test uses the real per-chat store and checks the selected guest after sync. The ChatView tests exercise a mocked host accepting and rejecting the requested guest in the actual delivery handler. The welcome tests cover changing experts while an owner proposal is being accepted. A real host acceptance and reply signature still need end-to-end evidence. Restoring the owner overwrite of the displayed choice produced the following failure. Restoring the fix passed all 30 tests across the mutation suites.

```text
     × keeps an explicit guest across sync and chat switches until the matching send is accepted 37ms
AssertionError: expected 'owner' to be 'guest' // Object.is equality
```

> ⑨ D, real run in both directions. In 万卷's empty chat pick 持衡 from the /agent search and send "帮我看看这句合同条款有什么风险：乙方逾期一天按合同总额的 5% 支付违约金。"; in 持衡's empty chat pick 万卷 and send "写文献综述时，怎样归纳几篇论文的共识和分歧？". Before sending: box, note, title and cards agree. After: the reply signature is the chosen expert and the box shows the owner. Path proof: the request body carries `preferredAgentId` for the chosen expert, and the stored reply names the same one. Repeat once with a starter card. Capture the note in English too.

**r2:** done in the running web app, both directions plus starter cards, in Chinese and English. The r0 text follows. Blocked on the dogfood runner and model setting. No request or reply signature was captured. The actual note component was rendered with the bundled role names and the built theme CSS in both languages. [Chinese note](N-BATCH-UX-CHAT-SURFACE-20261225/expert-note-zh.png) · [English note](N-BATCH-UX-CHAT-SURFACE-20261225/expert-note-en.png) The guest wake-proposal action fills the draft so it does not consume the guest's proposal from the owner's chat. Quick prompts retain their regular direct-send behavior when the composer is empty.

> ⑩ Expected gain: light-theme users can read tool results, the privacy page is understandable, logs stay open during follow-ups, and users know which expert answers next; all four feedback items close in one delivery — proven by ①, ④, ⑥ and ⑨ on the web build with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw output and screenshots pasted.

**r2:** the live runs for ①, ⑥ and ⑨ are the end-to-end result. The r0 text follows. Closure evidence is incomplete. The Cloud checkout cannot run the specified dogfood recipe. No branch push or PR was made because the hard gate requires a successful run.

## Visible copy outside the three privacy card groups

The lower Privacy sections still show engineering language including `Bad-case reflow`, `PII`, `Python 3.12`, and the path `~/.code-agent/.env`. The static view also shows the internal-build default in the scoring selector. These are defects in the surrounding page outside the three requested card groups. The browser relay and sign-in card labels and group introductions were simplified after visual review.

## Changed directories outside the lane

- `src/shared/i18n/` supplies the Chinese strings through the existing contracts. Regressions are checked in the renderer privacy copy utility and rendered privacy tests. Shared contract IDs and behavior are unmodified.
- `src/renderer/stores/` owns workbench tab state and per-chat expert selection. Regressions cover the store reload path, cross-chat pin behavior, guest selection and the stale owner-cache case.

## Cloud command results

```text
$ npm run build:renderer
✓ built in 51.77s

$ npm run build:renderer -- --outDir <isolated renderer output>
✓ built in 42.36s

$ npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
(exit 0)

$ npx eslint <changed TS/TSX files>
✖ 2 problems (0 errors, 2 warnings)

$ node scripts/check-design-system.mjs
✓ 设计系统门通过

$ node scripts/check-copy.mjs
[check-copy] ✓ 文案门通过

$ npx vitest run <affected files>
Test Files  9 passed (9)
     Tests  71 passed (71)

$ npx vitest run <privacy boundary and copy files after localizing examples>
Test Files  3 passed (3)
     Tests  14 passed (14)

$ npx vitest run tests/renderer/components/{useChatInputAgentCommand.test.tsx,chatInput.pendingCommand.test.ts}
Test Files  2 passed (2)
     Tests  26 passed (26)

$ npx vitest run tests/renderer/components/{inputAddMenu.capabilities,useChatInputSlashCommands}.test.tsx
Test Files  2 passed (2)
     Tests  22 passed (22)

$ npx vitest run tests/renderer/stores
Test Files  105 passed (105)
     Tests  802 passed (802)

$ npx vitest run tests/unit/security --reporter=dot
Test Files  3 failed | 44 passed (47)
     Tests  7 failed | 1144 passed | 1 skipped (1152)

$ npx vitest run <three failed security files on unchanged origin/main>
Test Files  1 failed | 2 passed (3)
     Tests  1 failed | 30 passed (31)

$ npx vitest run <same three security files on the feature branch>
Test Files  1 failed | 2 passed (3)
     Tests  1 failed | 30 passed (31)

$ npx vitest run tests/renderer/components/chatView.sessionWorkspace.test.ts
Test Files  1 passed (1)
     Tests  29 passed (29)

$ npx vitest run tests/renderer/components/newSessionWelcomeExpertRole.test.tsx
Test Files  1 passed (1)
     Tests  19 passed (19)

$ npx vitest run <mutation files> (restored)
Test Files  4 passed (4)
     Tests  30 passed (30)
```

The single typecheck and the 71-test run preceded the final copy edits and welcome proposal race guard. Focused checks were rerun after those changes. The two ESLint warnings point to existing lines in `ToolDetails.tsx`.

The first browser attempt stopped at web server startup. Rebuilding `node-pty` restored the native module. The browser retry used the installed system Chromium because the Playwright browser download was forbidden.

```text
$ npm run verify:browser-runtime && npm run test:swarm:e2e
[WebServer] Error: Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64: Error: Cannot find module './prebuilds/linux-x64//pty.node'
Error: Process from config.webServer was not able to start. Exit code: 1
```


```text
$ npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=b0ae27a4-6d3e-46e4-a27a-b211fb9cb640

$ npx playwright install chromium
Error: Download failed: server returned code 403 body 'Domain forbidden'.
Failed to install browsers
```

The security failures reported the following errors.

```text
auditLogger.test.ts
AssertionError: expected "vi.fn()" to not be called at all, but actually been called 2 times
"Audit write stream error"

commandSafety.approvalDecisionGaps.test.ts
AssertionError: expected true to be false // Object.is equality

folderTrustService.eventLoopStall.test.ts
HookTimeoutError: Hook timed out in 10000ms.
```

The same command safety assertion reproduced on unchanged `origin/main` and on the focused feature-branch retry. Audit logging and folder trust passed in both focused runs. The batch changes renderer code and shared display copy.

The system Chromium retry ran the affected long-chat and workbench specs. Both workbench tests passed. Two long-chat variants failed.

```text
Test timeout of 120000ms exceeded.
Error: expect(received).toBe(expected) // Object.is equality
Expected: true
Received: false
- Timeout 15000ms exceeded while waiting on the predicate
```

```text
Error: expect(received).toBeNull()
Received: "DIV"

2 failed
5 passed (15.9m)
```

The renderer utils directory run had one browser-runtime failure. The isolated retry used a workspace-local launcher link to the installed system Chromium and passed the failing test. The downloaded Playwright Chromium cache remained unavailable.

```text
$ npx vitest run tests/renderer/utils --reporter=dot
Test Files  1 failed | 160 passed (161)
     Tests  1 failed | 1932 passed (1933)
Error: browserType.launch: Executable doesn't exist at ~/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell

$ PLAYWRIGHT_BROWSERS_PATH=<workspace Chromium launcher> npx vitest run tests/renderer/utils/offlineReload.browser.test.ts
Test Files  1 passed (1)
     Tests  1 passed (1)
```

The two failed long-chat cases passed when run alone on unchanged `origin/main` with the same system Chromium. Both also passed in the focused feature-branch retry. The components directory run finished with eight browser files blocked by the missing Playwright executable and two assertions run against earlier source while the branch was being edited. A first system Chromium retry for eight browser-dependent component files recorded four hook timeouts and three test timeouts; one file passed. The timed-out files were then rerun with one worker and identical timeout limits. The security failure and missing private inputs already block a PR under the mandatory gate.

```text
$ npx vitest run tests/renderer/components --reporter=dot
Test Files  10 failed | 1176 passed (1186)
     Tests  3 failed | 13878 passed | 21 skipped (13902)
Error: browserType.launch: Executable doesn't exist at ~/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell

newSessionWelcomeExpertRole.test.tsx
AssertionError: expected "vi.fn()" to be called with arguments: [ 'Accepted owner prompt' ]
Number of calls: 0

privacySettings.boundaryCopy.test.tsx
AssertionError: expected '<div class="space-y-6"><header><h3 cl…' to contain 'MCP 服务的登录授权'
```

Both feature assertions passed on the final tree along with the composer chip assertions.

```text
$ npx vitest run tests/renderer/components/{newSessionWelcomeExpertRole.test.tsx,privacySettings.boundaryCopy.test.tsx,agentChip.test.tsx}
Test Files  3 passed (3)
     Tests  35 passed (35)
```



```text
$ PLAYWRIGHT_BROWSERS_PATH=<workspace Chromium launcher> npx vitest run <eight browser component files>
HookTimeoutError: Hook timed out in 30000ms.
TestTimeoutError: Test timed out in 30000ms.
TimeoutError: page.goto: Timeout 30000ms exceeded.
Test Files  7 failed | 1 passed (8)
     Tests  3 failed | 12 passed | 13 skipped (28)
```

```text
$ PLAYWRIGHT_BROWSERS_PATH=<workspace Chromium launcher> npx vitest run --maxWorkers=1 <seven timed-out browser component files>
sidebarTrailingAxis.alignment.test.tsx
HookTimeoutError: Hook timed out in 30000ms.

mediaAssetLightbox.browser.test.ts
TestTimeoutError: Test timed out in 30000ms.

messageContent.orderedListMarkerWidth.test.tsx
TestTimeoutError: Test timed out in 30000ms.

Test Files  3 failed | 4 passed (7)
     Tests  2 failed | 18 passed | 2 skipped (22)
```


```text
$ npx playwright test <two failed long-chat cases on unchanged origin/main>
2 passed (4.8m)

$ npx playwright test <same two cases on the feature branch with system Chromium>
2 passed (3.6m)

$ npx vitest run tests/renderer/components/{newSessionWelcomeExpertRole.test.tsx,toolResultSurface.test.ts}
Test Files  2 passed (2)
     Tests  21 passed (21)

$ npx vitest run tests/renderer/components/agentChip.test.tsx
Test Files  1 passed (1)
     Tests  10 passed (10)
```

证据档位：static-contract + hermetic-protocol + fault-injection. System Chromium also ran component captures and focused web checks outside the requested dogfood run.

## Rework r1 (2026-12-26)

PR #5402 started at `3570b0413151ea2d51224866ff1cbadf8e98d023`. I reproduced and accepted I1, I2 and I3. The earlier delivery status above describes the initial run. The existing PR was already a draft when r1 started.

- I1 (`b0bf3bc20`). Composer hydration and the no-selection handoff both sync without options. For the same session that call now keeps the host-synced owner and guest. Switching sessions, resetting to null and applying host metadata still take the full sync path.
- I2 (`f1e177838`). Entering a draft or space resets the owner in the same update as the session key and slot selection.
- I3 (`e4cc3c721`). When a guest is pending, conditional routing cleanup uses the existing matching-guest action. It leaves the owner cache, another chat and a newer selection intact. Unconditional session deletion still clears both maps.

## 验收条件对照

The verbatim criteria, original commands, measurements and screenshot links remain in [Acceptance](#acceptance) and [Cloud command results](#cloud-command-results). This round changed only the renderer stores and their regression tests.

| Item | Evidence and outcome |
| --- | --- |
| ① | Prior component contrast measurement only. Live Read trace and before/after run unavailable. |
| ② | Prior built CSS measurements and screenshots of the four boxes in both themes. |
| ③ | Prior fixed-background mutation failed and restored check passed. |
| ④ | Prior bilingual copy table and group screenshots. |
| ⑤ | Prior forbidden-word mutation and copy checks. |
| ⑥ | Live follow-ups unavailable. Browser workbench coverage does not establish the live reload trace. |
| ⑦ | Store suite below includes forced reload and pinned/unpinned switch coverage. |
| ⑧ | Prior selection and send tests plus the r1 store regressions below. |
| ⑨ | Prior bilingual note captures only. No live request, signature or card run. |
| ⑩ | Live acceptance remains incomplete. No dogfood permission cards or decisions in r1. |

## 反向变异

Each regression ran against the preceding implementation before its fix. The same command ran again after each change.

```text
$ npx vitest run tests/renderer/stores/appStore.activeAgent.test.ts
I1
 FAIL  tests/renderer/stores/appStore.activeAgent.test.ts > appStore activeAgentId per-session > retains the owner and guest when the composer hydrates after session sync
AssertionError: expected { showSettings: false, …(204) } to match object { activeAgentOwnerId: 'owner', …(1) }
-   "activeAgentId": "guest",
-   "activeAgentOwnerId": "owner",
+   "activeAgentId": "owner",
+   "activeAgentOwnerId": null,
      Tests  1 failed | 13 passed (14)
      Tests  14 passed (14)
I2
 FAIL  tests/renderer/stores/appStore.activeAgent.test.ts > appStore activeAgentId per-session > drops the chat owner on entering draft
 FAIL  tests/renderer/stores/appStore.activeAgent.test.ts > appStore activeAgentId per-session > drops the chat owner on entering space:project
AssertionError: expected { showSettings: false, …(204) } to match object { activeAgentSessionKey: null, …(2) }
-   "activeAgentOwnerId": null,
+   "activeAgentOwnerId": "owner",
      Tests  2 failed | 14 passed (16)
      Tests  16 passed (16)
I3
 FAIL  tests/renderer/stores/appStore.activeAgent.test.ts > appStore activeAgentId per-session > clears only the matching background guest on routing degradation
AssertionError: expected 'guest' to be 'owner' // Object.is equality
Expected: "owner"
Received: "guest"
      Tests  1 failed | 16 passed (17)
      Tests  17 passed (17)
```

For a combined negative control I copied both pre-fix store backups over the implementations, repeated the same test command, restored the fixed backups and checked for a clean source diff.

```text
      Tests  4 failed | 13 passed (17)
      Tests  17 passed (17)
```

## Acceptance self-check

```text
$ npm run typecheck
> node node_modules/typescript7/bin/tsc --noEmit
(exit 0)
$ npx eslint src/renderer/stores/{activeAgentActions,composerStore}.ts tests/renderer/stores/appStore.activeAgent.test.ts
(exit 0, no diagnostics)
$ node scripts/check-design-system.mjs
✓ 设计系统门通过
$ node scripts/check-copy.mjs
[check-copy] ✓ 文案门通过
$ npx vitest run tests/renderer/stores/appStore.activeAgent.test.ts tests/renderer/stores/composerStore.test.ts tests/renderer/utils/routingDegradation.test.ts
 Test Files  3 passed (3)
      Tests  38 passed (38)
$ npx vitest run tests/renderer/stores --maxWorkers=2
 Test Files  105 passed (105)
      Tests  806 passed (806)
$ npm run verify:browser-runtime && npm run test:swarm:e2e
      5578 pixels (ratio 0.01 of all image pixels) are different.
      5096 pixels (ratio 0.01 of all image pixels) are different.
  2 failed
  1 flaky
  11 passed (9.7m)
$ npm run test:e2e:new-session -- --output=<isolated-output>
    Locator: locator('[data-slash-command-popover]').locator('[data-slash-command-id="new"]')
    Error: element(s) not found
  1 failed
  4 passed (2.3m)
$ npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/composer-popover-short-viewport.spec.ts:173 --output=<isolated-output>
{"step":"agent-command-popover","popover":{"x":64,"y":143.375,"width":766,"height":240},"boundaryTop":89}
{"step":"agent-mention-popover","popover":{"x":64,"y":345.375,"width":766,"height":38},"boundaryTop":89}
  1 passed (1.5m)
$ npm run gates:fast
▶ gates:fast inputs
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=a597c303-f9b9-4ae2-a761-cad5c7f46931
```

The focused expert test opened both popovers and hit-tested the first option. The full Swarm command returned nonzero. The workbench empty-state test passed on its configured retry. Both approval screenshots differed from their checked-in CI images. The accessibility report counted 303 violating nodes across 14 scans. No baseline was changed.

I unpacked `git archive 3570b0413` in an isolated directory and repeated `npm run test:e2e:new-session -- --retries=0`. Both builds opened the picker but failed the same missing `new` locator at `tests/e2e/new-session.e2e.spec.ts:95` (4 passed, 1 failed each). The empty picker exposed command names such as `/create-role` and English category labels such as `automation`. I recorded these as existing copy defects outside the three store fixes. The synthetic approval card shows a raw command by design in `tests/e2e/visual-shotbase.spec.ts:226`. No command was approved or executed through the card.

For the screenshot comparison I ran `npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/visual-shotbase.spec.ts --retries=0` on the original tip. The first dark control timed out waiting for the app shell, so I repeated it alone with `-g dark`.

Both pairs of actual PNGs were byte-identical (`cmp` exit 0). These are the SHA-256 values on both builds.

```text
9bba8349e553d869461d1a7cdcc276091215ff96cb3795dc695934c4778200b3  dangerous-command-approval-light-actual.png
20955681adf4ef4083a966ffa0c6b76e1814d6643f5f9bc30ea0959de7a50748  dangerous-command-approval-dark-actual.png
```

The dedicated workbench rerun passed without retries.

```text
$ npm run test:e2e:workbench-overview -- --output=<isolated-output>
  2 passed (1.1m)
```

The affected expert and workbench browser cases passed. I classified the approval screenshots and empty-picker assertion as pre-existing based on the controls above. The full browser suites still need downstream review.

证据档位：static-contract + hermetic-protocol + fault-injection. Browser tests used the built Web app and local fixtures.

## 任务书缺什么、我假设了什么

- I treated a same-session sync without options as composer hydration. The session store and creation paths pass an options object, even when the host has no metadata. A new host response still takes precedence over cached identity.
- The renderer stores own the affected state. Regression scope covers the composer, active expert cache, routing cleanup and store directory. No shared contract, host routing, translation, baseline or permission changes in r1. Earlier full utils, components and security results above remain historical, including their failures.
- The first install stopped at `getaddrinfo EAI_AGAIN api.nuget.org` in the ONNX installer. Used the Cloud bootstrap `npm ci --ignore-scripts --replace-registry-host=always`, `npm run rebuild-native:system` and `npm rebuild node-pty` with cached Node headers. Playwright used temporary launcher links to system Chromium 156 with video disabled. The diagnostic reported a partial bundled cache and missing bundled ffmpeg.
- The private evaluation archive was unavailable via `NEO_EVAL_ANSWERS_DIR` or the sibling archive paths checked by `src/host/testing/answerSide.ts`. The fast gate stopped at input resolution. Its later checks remain unverified. The Cloud delivery instructions replace mini-only commands. No live model, private fixture, or mini runner was used. The PR stays in draft for downstream checks.

## Rework r2 (2026-12-26)

Runs used the web build of this branch with the dogfood model `xiaomi/neohorse-1.5-flash-preview`. Model replies were real, not stubbed. The "before" captures come from a build of `origin/main` at `397d6468ec`. Raw output and screenshots stay with the delivery evidence.

| Item | Result |
| --- | --- |
| Tool result box | Read step expanded in the app. Light: 2.19:1 before, 16.12:1 after. Dark: 6.93:1 before, 16.12:1 after. |
| Logs panel | Two text-only follow-ups in each language. Tabs, active tab and collapsed state are the same before and after each reply, and the new turn is listed. On `origin/main` the first reply closes the panel. |
| Expert for the next message | 万卷 → 持衡 and 持衡 → 万卷 through `/agent`, plus starter cards. The request and the stored reply name the chosen expert, and the box returns to the owner. |
| Privacy copy | Fixed grammar, stray spaces and leftover jargon. Three statements had turned a requirement into a claim ("needs a risk warning" had become "warns you"). They are requirements again in both languages. |

### Found while checking

The privacy page says a diagnostic bundle is uploaded only when the user chooses to do it. `src/host/telemetry/telemetryCollector.ts` queues a masked bundle by itself after a session with errors, and `src/host/telemetry/telemetryUploaderService.ts` uploads it while cloud upload is on. The page already said this before the rewrite, so the wording was kept. Whether to change the page or the behaviour is a product decision.
