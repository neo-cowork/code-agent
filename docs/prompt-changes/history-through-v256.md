# 历史提示词版本

```ts
// 版本门把 src/host/prompts/ 下任何改动都当成提示词文本。sys-v70 只覆盖 cache-break 归因，请求字节未变。
// sys-v71：N-TOOLRES-K2 r3 只给工具 schema 加了 host 侧 accesses 声明（快照字节比对证明请求体不变），
// 版本门按 *.schema.ts 实质改动触发 bump；此处是启发式的归因切分，不是提示词变更。
// sys-v72：同单 r5 再调 lsp/diagnostics 的 accesses 声明（仍是 host 侧元数据，模型只收 name/description/inputSchema）。
// sys-v73：N-JEV-DECIDE-TOOL 新增 deferred 工具 decide 的 schema 与 triage 技能（模型可见面变化）。
// sys-v76：N-WF-STALL-NOTICE 后台 workflow 硬停滞新增 'stalled' 非终态完成通知（模型可见面变化）。
// sys-v77：N-MEDIA-GEN-CONTRACT 将 image_generate 改为批量 prompt/reference/output_file_path 合同（模型可见面变化）。
// sys-v78：N-MEDIA-GEN-CONTRACT 返修把 reference_images 收紧到最多 1 张（maxItems，模型可见面变化）。
// sys-v79：N-MEDIA-GEN-PHASE2 把 video_generate/music_generate 对齐 image 合同（output_file_path、
// video 新增 model/image_path、描述加计费与参考单价；模型可见面变化）。
// sys-v80：N-PY-RUNTIME-K2 将数据处理 Python 指向托管解释器（模型可见面变化）。
// sys-v80：N-INIT-MEMORY-AGENT-DRAFT 新增 deferred 工具 ProposeProjectMemory 的 schema
// （候选项目记忆草稿；默认请求只进折叠索引，ToolSearch 加载后模型可见）。
// sys-v81：N-HOME-STARTER-CARDS-FILES 单轮 Office 文件交付改走原生生成工具：FILE_DELIVERABLE
// 提醒替代 Python 工作流场景提醒、委派工具收口、文字前台按轮次放行 docx_generate/excel_generate/DocEdit。
// sys-v82：N-HOME-STARTER-CARDS-FILES rework r2——小范围单轮对比（竞品简报卡形）不再注入
// 委派/并行派发提醒、委派工具收口；已有文件的转换/另存不再判成单轮文件交付（提醒与工具面变化）。
// sys-v83：N-COMPUTERUSE-GRANT-TARGETAPP 整合合并——本单 computer_use schema 增 targetApp/bundleId、
// 工具索引空 footer 省略，叠加 main 的 sys-v81/v82 提醒变化；合并面与任一父提交的 v82 面均不同（模型可见面变化）。
// sys-v84：N-COMPUTERUSE-GRANT-TARGETAPP rework r1——按应用授权的安全收口撤掉模型可声明、Host 门上
// 无法校验的 bundleId 参数（computer_use schema 只留 targetApp；模型可见面变化）。
// sys-v85：N-DELIVERABLE-WORKDIR-LAZY-FU1——四个 *.schema.ts（AskUserQuestion/confirm_action/
// MemoryWrite/memory_amend）加 touchesWorkDirectory 元数据（不进请求体），模型文本门要求 bump。
// sys-v85：N-MEDIA-GEN-MUSIC-FALLBACK 给 music_generate 描述补 MUSIC_SERVICE_UNAVAILABLE 出路指引（模型可见面变化）。
// sys-v85(main)：整合合并——本单 sys-v80 的 ProposeProjectMemory schema 叠加 main 的 sys-v81–v84 面
// （含 N-TOOL-UNAVAILABLE-UNLOCK-HINT-FU1 折叠索引行），合并面未在任何一侧记录过，升版。
// sys-v86：N-MEDIA-GEN-MUSIC-FALLBACK 返修把 music_generate 补进 ToolSearch 索引（<deferred-tools> [media] 行，模型可见面变化）。
// sys-v86：N-DELIVERABLE-WORKDIR-LAZY-FU1 整合合并——两侧各自把合并前基线升到 sys-v85
// （本单四工具 touchesWorkDirectory 元数据 × main 的 ProposeProjectMemory schema + plugin 工具索引行），
// 合并面未在任何一侧记录过，升版。
// sys-v87：N-MEDIA-GEN-MUSIC-FALLBACK 集成合并——本单 music_generate 索引/描述叠加 main 的
// ProposeProjectMemory 折叠索引行与 schema，合并面未在任何一侧记录过，升版。
// sys-v88：N-DELIVERABLE-WORKDIR-LAZY-FU1 整合合并 r3——本单四工具 touchesWorkDirectory 元数据
// × main 的 music_generate 索引/描述面，合并后的 prompt 输入哈希面未在任何一侧记录过，升版。
// sys-v89：N-DELIVERABLE-WORKDIR-LAZY-FU1-FU1——11 个连接器/网络写工具（calendar×3/mail×2/
// reminders×3/tmeetMeetingCreate/jira/http_request）加 touchesWorkDirectory 元数据
//（同 sys-v85 的 FU1 四工具，不进请求体，模型文本门要求 bump）。
// sys-v90：N-DELEGATE-WORKDIR-LAZY——delegate_task/steer_task/cancel_task 加
// touchesWorkDirectory 元数据（同 sys-v89，不进请求体，模型文本门要求 bump）。
// sys-v92：N-COMPUTERUSE-TARGET-APP-LEASE——computer_use type/key/targetApp 说明写明
// 本回合已声明 targetApp 后，省略 targetApp 的 type/key（含 computer_batch 子动作）会被拒绝。
// 整合合并：本单 sys-v90 × main 已合入的 sys-v90 撞号，合并后的 prompt 输入哈希面
// 未在任何一侧记录过，按惯例升版。
// sys-v93：N-IMAGE-MULTI-REF-IMPL——image_generate reference_images 由最多 1 张放宽到 1-3 张
//（图1/图2/图3 = 数组顺序、比例跟随最后一张），schema 描述与示例同步改写。
// sys-v95：N-FIX-BROWSER-SECRETREF-HARDEN-FU1-FU2-FU2——Browser 工具（BrowserTool.ts 与
// browser.schema.ts 两份逐字孪生）inputSchema 与 ## Parameters: 列表补列 secretRef，
// 描述与 browser_action 的 secretRef 逐字一致；模型才能把密码引用作为 secretRef
// 参数传入而非把引用文本打进 text（FB-552/FB-544）。
// sys-v97：N-ROLE-CREATE-DIRECT-CORE——propose_role 工具说明明确 host 会从
// 用户原话判定直接创建或确认卡，模型不得提供直接创建参数。
// sys-v99：N-CONNECTOR-READ-UNTRUSTED——mail/calendar/reminders/tmeetMeetingList/
// tmeetMeetingSearch 五个连接器读 schema 加 readsUntrustedContent 元数据（同 sys-v89
// 的 touchesWorkDirectory 口径：不进请求体，wire 序列化不含它，模型文本门要求 bump）。
// 整合合并：本单与 main 已合入的 sys-v98 撞号，合并后的 prompt 输入哈希面未被记录过，按惯例升版。
// 整合合并：本单 sys-v93（image_generate 多参考图 schema 面）× main 已合入的 sys-v95
//（Browser secretRef schema 面），合并后的 prompt 输入哈希面未在任何一侧记录过，按惯例升版。
// sys-v96：N-FG-CONNECTOR-TOOLS——指挥台 brain 提示词加 3a 条（连接器工具在场时
// 发邮件/建日程/设提醒直调，审批卡在聊天内确认），且命中意图的轮次工具面新增
// mail/calendar/reminders 连接器读写工具（ADR-059 修订，per-turn 进面）。
// 整合合并 r2：本单 sys-v96（image 多参考图 × secretRef 合并面）× main 已合入的
// sys-v96（连接器工具面）撞号，两个 sys-v96 的哈希面互不包含，合并面未在任何一侧
// 记录过，按惯例升版。
// 整合合并 r3：本单（image 多参考图 schema 面）× main 已合入的 sys-v99 撞号，合并面未在任何一侧
// 记录过，按惯例升版。
// sys-v100：整合 set_role_proactivity 的 schema 全额下发及 ToolSearch 索引行，
// 合并后的 prompt 输入哈希面未在任何一侧记录过，按惯例升版。
// sys-v101：N-FIX-BROWSER-TARGETREF-STRING-WASTE-STEPS 整合合并——browser_action / Browser schema
// targetRef 与 destinationTargetRef 扩为 ['object', 'string'] 并附单串 refId 示例（模型可见面变化），
// 与 main 已合入的 sys-v100 撞号，按惯例升版。
// sys-v102：整合 list_experts 可选 name 参数，支持 edit-role 从当前槽读取
// 持久化专家定义；合并后模型可见面未在任一侧单独记录。
// sys-v103：native Reminders/Calendar create 的目标名称改为可选，并说明本地化名称校验。
// sys-v104：task_status 描述纳入 spawn_agent 后台子代理的真实状态。
// sys-v105：压缩 task_status 描述，保持模型可见的后台子代理提示在上下文预算内。
// sys-v106：N-FIX-BROWSER-TASK-CONTEXT-BLOAT-SNAPSHOT——get_dom_snapshot 改紧凑逐行输出（refId | tag | label）+
// 字符预算 + offset 分页；browser_action schema 新增 offset，targetRef 描述改为 refId 行。
// sys-v107/v108 (GUI disclosure branch): first GUI action includes Bash/osascript; notices belong in visible content.
// sys-v108：整合 main 多参考图 schema 与 delegate_task 满槽选择卡指引。
// sys-v111: integrate main sys-v109 with missing-attachment context and same-language reply.
// sys-v113: integrate main sys-v112 with the measured GUI disclosure wording (unchanged).
// sys-v114: trim two filler words from the skills rule to fit the resident-layer budget (no semantic change).
// sys-v115：整合合并——keep_result_page 枚举/描述/结果文案（本单）叠上 main 的 sys-v114 面，
// 合并面未在任何一侧单独记录过，按惯例升版。
// sys-v116 (main): preserve the main-branch prompt changes.
// sys-v117–118: add wait_for_user and refine its instructions.
// sys-v119: integrate wait_for_user with the updated main prompt surface.
// sys-v120 (main): forbid mechanism/tool-name talk and align reply/narration language with user turn in communication contract.
// sys-v121：N-MEETING-PAGE——新增 meeting_records、tmeetRecordList / tmeetRecordRead / feishuMinutesSearch / feishuMinutesRead 只读工具，五个会议读取工具加 stepLabel。
// sys-v122：整合合并——本单 sys-v121（会议读取工具面）叠上 main 的 sys-v120（沟通约定面），合并后的 prompt 输入哈希面未在任何一侧记录过，按惯例升版。
// sys-v123：N-MEETING-PAGE——meeting_records 进文字前台白名单（allowInTextForeground），前台分诊规则加「问过去的会用 meeting_records」。
// sys-v124：N-FIX-EN-GENERATION-COST-CONFIRM-HOST-ZH-FU1——ui.language=en 时系统提示词追加回复语言指令（zh 字节不变）；叠加 main 的 sys-v123。
// sys-v125: merge main's shared inability/language contract with ordered tool-face resolution and background handoff.
// sys-v126：整合合并——自然语言定时任务按轮暴露 schedule_task 与精简后的延迟工具 JSON 用法措辞，叠上 main 的 sys-v125。
// sys-v127–128：N-FIX-EN-REPLY-LANG-SOUL-TEMPLATE-ZH——SOUL.md 旧句「用中文沟通」在 ui.language=en 时取用期换成语言中立句（zh 字节不变）；init-soul 模板不再钉语言。
// sys-v132：N-FIX-CALENDAR-TOOL-MODEL-EPOCH-MATH——calendar_create/update_event 增加 start_local/end_local（本机本地时间由 host 换算，模型不再算 epoch）与 create 的可选 notes，叠上 main 的 sys-v131。
// sys-v135: integrate main sys-v134 with Bash command-substitution refusal guidance.
// sys-v138: reminders_create omits notes unless the user asks, and must not restate the title or the time.
// sys-v139 (branch): chat can copy a workspace file into the Library with library_add.
// sys-v140 (branch): library_add confirms inside the handler, after empty and app-data checks.
// sys-v139：N-FIX-BG-NEGATION-RE-BIE-FALSE-NEGATIVE——后台请求否定的「别」只认祈使：分句先整词摘掉「别」复合词（含报告/这个/部分等消歧前词）再测，分别/特别/差别等不再误判为否定，词尾字+祈使别（这份报告别放后台）与别处理/别处于仍算否定。
// sys-v140：同单 r1——「别」排除从单字前后瞻改为整词摘除（BIE_COMPOUND_WORDS_RE），修复词尾字+祈使别（报告别/这个别/部分别…）与别处理/别处于被误组词放走的回归；sys-v139 未发版，两版合并为本 PR 的净行为。
// sys-v141：同单 r2——以汉字收尾的「别」易混词（个别/类别/级别/告别/识别…）仅在前一字非汉字时整词摘除，修复「这一个别/警告别/班级别」把祈使别吞掉而被误判为明确要后台。
// sys-v142：N-FIX-EN-SPACE-TERM-UNIFY——space_create/list/query 描述与 Space 上下文提示词英文统一为 Space（不再用 collaboration space）。
// sys-v143：整合合并——本单 library_add 提示词（分支侧 sys-v139/v140，与 main 的 bg-negation 撞号）叠上 main 的 sys-v142，合并后的 prompt 输入哈希面未在任何一侧记录过，按惯例升版。
// sys-v148: integrate the event reply tool with main's sys-v147 prompt surface.
// sys-v153: integrate main with the people memory prompt surface.
// sys-v154: an explicit PPT style preview request is routed to the bundled theme-samples.mjs.
// sys-v155: same ticket, next round: the style samples and the style question come from the foreground conversation; a background task only renders and reports.
// sys-v158: integrate main's sys-v157 with native session task progress tools in text foreground turns.
// sys-v159: integrate readable background task short names with main's task progress prompt.
// sys-v160: inline_actions and the delegated task prompt give options in plain words, never shell commands for the user to copy.
// sys-v161: integrate main's prompt changes with kept-page guidance.
// sys-v162: strip engineering jargon (工具面/accepted/终态/并发槽/lane) from delegate_task schema descriptions, the foreground brain block, steer/cancel receipts, the background wake contract and the background run context.
// sys-v163: keep main's lane_key description and the 才 in queue_when_full; reworded, they made the model drop lane_key and fill queue_when_full in real runs.
// sys-v164: queue_when_full says "otherwise do not pass it" (paid for by a shorter delegate_task description, CORE tool table unchanged).
// sys-v165: queue_when_full keys only on the user's explicit reply to queue, not on the model judging whether background tasks are full.
// sys-v166: integrate Whisper default model guidance with main's prompt changes.
// sys-v167: guide user-facing replies away from execution details and internal paths.
// sys-v168: reminder, calendar and mail write schemas declare named resource domains. The model still receives the same name, description and input schema.
// sys-v169: mail draft/send also declare a read of args.attachments. Name, description and input schema are unchanged; the read is omitted when the list is empty.
// sys-v170: mail / mail_send descriptions cover a mailbox connected directly over IMAP/SMTP; mail gains uid_validity / since_uid, mail_send gains from.
// sys-v171: expose propose_skill and its confirmation guidance for skill draft requests.
// sys-v172: integrate automatic memory indexing with main's sys-v171 prompt surface.
// sys-v173: request_directory explains that a conversation without a project folder cannot show a folder approval card.
// sys-v174: integrate main's sys-v173 request_directory guidance with one-turn Word minutes delivery (request-language guidance, destination-position exports, filename-plus-summary reply).
// sys-v175: Computer Use execute_goal completion requires a verified app outcome and an append task carries the exact quoted text; integrated with main's sys-v174 prompt surface.
// sys-v176: background helpers may ask the user and accept an optional display name.
// sys-v178: honor user background refusal on foreground turns and denied-tool retries without auto-handoff or capability-boundary excuses.
// sys-v179: same ticket, prereview r1: narrow stay-in-foreground detection to imperative non-negated clauses and scope refusal guidance to handoff-eligible foreground denials.
// sys-v180: remove the unreachable gui_agent schema with its unused SDK.
// sys-v183: integrate main's tool removal with the memory path and save guidance.
// sys-v184: require the first write before acknowledging a saved preference.
// sys-v186: compact memory guidance after main integration.
// sys-v187: mail_send accepts inReplyTo and references so a follow-up nudge stays in the original exchange.
// sys-v188: sleep_until / wake_on / wake_on_event join the plain-chat foreground tool list (allowInTextForeground); the foreground brain block gains rule 3d on when to use them.
// sys-v189: sleep_until takes a relative request as an ISO 8601 duration (PT2H) that the host converts, and its result gives the local wake time.
// sys-v190: foreground rule 3d says only the timed wake (sleep_until) is cancelled by a new message, automation waits stay, and setting a wake needs no task list.
// sys-v191: self-wake tool results state what to tell the user: sleep_until gives the local time "while Neo is running" and that a new message cancels it; wake_on / wake_on_event say a new message does not cancel the wait.
// sys-v192: the sleep_until result drops the time-zone id and asks for everyday wording; the self-wake reason says the user sees it on the approval card (no paths, time-zone names or timestamps).
// sys-v193: review intent ignores incidental location tokens and mismatched dynamic reminders stay silent.
// sys-v194: image_process input also accepts SVG and HEIC/HEIF (iPhone photos); its description and format field say these default to PNG output.
// sys-v195: clarify when helpers can ask the user directly.
// sys-v196: keep deck delegation and scope reader hints and tool refusals to the current turn.
// sys-v197: screenshot outputPath only when the user named a save path; delegated screen captures use the screenshot tool.
// sys-v200: delegate_task can request approval before each permission-requiring action.
// sys-v201: forward Space scope and declare output paths for structured English deliverables.
// sys-v202: distinguish background approval policy from an actual pending request.
// sys-v203: match delegated task names, titles and hand-offs to the latest user message.
// sys-v204: derive the short name from the task title in the same language.
// sys-v205: enclose absolute PNG destinations in slide preview reports.
// sys-v206: keep the preview instructions within the existing reminder budget.
// sys-v207: add view_settings / change_setting, loaded only when the user talks about Neo settings.
// sys-v208: view_settings no longer covers the start folder (it decides which scheduled tasks load).
// sys-v209: view_settings / change_setting declare step labels; model-visible wording unchanged.
// sys-v210: view_settings also covers the design canvas default image and video models.
// sys-v211: the canvas proposal tool says a selected image is used as the reference automatically.
// sys-v212: schedule_task can suggest change tracking for recurring checks.
// sys-v213: ProposeCanvasOps asks only on the canvas, not through the permission card; model-visible wording unchanged.
// sys-v214: foreground static reads of a single user-supplied public page.
// sys-v215: decide defaults to a 0.85 confidence floor, matching Jev 1.16.
// sys-v216: read named files directly, reuse verified edits and follow requested checks without redundant discovery.
// sys-v217: an unreadable page offers the background read as one (!send) choice.
// sys-v218: combine foreground page guidance with main's read and edit tool instructions.
// sys-v219: restore persisted compaction boundaries in model history.
// sys-v220: route folder PDFs through the document reader in chat and delegated work.
// sys-v221: describe managed screenshot availability after capture and a declined copy.
// sys-v222: localize limit handoffs and distinguish pending work from confirmed file state.
// sys-v223: omit memory instructions for tasks with memory disabled.
// sys-v224: bind source files and requested outputs when delegating background work.
// sys-v225: keep command center lane terminology internal during hand-offs.
// sys-v226: return the app retraction receipt for redundant voice cancellation.
// sys-v228: explain read-only calendar access on scheduled role runs.
// sys-v229: preserve the user request before applying PreCompact hook limits.
// sys-v230: judge material changes between scheduled reports before delivery.
// sys-v231: teach explicit preview targets and describe design fixes and motion effects in plain language.
// sys-v233: keep raw search errors out of research prompts.
// sys-v234: separate confirmed facts from suggested additions in copy-ready text.
// sys-v235: compact task routing and planning within the fixed prompt budget.
// sys-v236: request confirmation by field without proposing unverified wording.
// sys-v237: apply the factual boundary to every printable preview block.
// sys-v238: preserve factual roles in printable layouts and final copy.
// sys-v239: omit inferred weekdays and venue branding throughout previews.
// sys-v240: lead previews with verbatim copy and forbid disclosed additions.
// sys-v241: limit design placeholders to visuals and keep the exact title line.
// sys-v242: keep every user phrase character for character in design copy.
// sys-v243: keep every part of the venue name inside the location line.
// sys-v244: ban only added venue words so user-written titles stay verbatim.
// sys-v245: allow requested translation or rewording of the verbatim copy.
// sys-v246: compact recon and one-shot script guidance to stay within the fixed prompt budget.
// sys-v247: keep eyebrow, header, footer and signature lines out of design copy and layouts.
// sys-v248: limit that ban to lines the model adds, so user-given titles and confirmed signatures stay.
// sys-v249: direct file consent to the work card, never chat.
// sys-v251: answer in place after skipped read-only shell checks.
// sys-v252: ground task notification guidance in settings lookup results.
// sys-v253: ask for missing quiet hours and keep Chinese topic examples for literal exclusion matching.
// sys-v254: include query-directed page fetches in deep research report inputs.
// sys-v255: explain local date changes in the transient tail.
export const PROMPT_VERSION = 'sys-v256' as const;
```
