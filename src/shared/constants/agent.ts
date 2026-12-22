/**
 * 系统提示词版本号（人读粗粒度标签，用于 telemetry 归因）。
 *
 * 何时 bump：每次对 system prompt 的静态内容（identity / base / constitution /
 * rules / tools 描述等模块）做有意义的修改时，手动 +1 minor/patch。
 * 用途：让 telemetry trace 标注"这是第几版提示词"，从而能按 promptVersion × errorType
 * 聚合失败率。精确复现仍依赖 turn 级的 systemPromptHash（运行时拼装后的 SHA-256，
 * 已落 system_prompt_cache 全文）—— promptVersion 只是粗标签，不替代 hash。
 */
/** 隐藏唤醒回合的「无话可说」出口工具名（N-TASKWAKE）；host 与 renderer 共用，放 shared 以免 runtime 反向依赖 commandCenter 服务图。 */
export const WAKE_NOOP_TOOL_NAME = 'wake_noop';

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
// sys-v256: main bump.
// sys-v257: carry role proactivity quiet-hours guidance on top of main.
// sys-v258: delegate PDF reads in plain language and report selectable text coverage.
export const PROMPT_VERSION = 'sys-v258' as const;

/** Explore 角色在正常目录、静态工具描述和动态 fallback 中共享的单一描述。 */
export const EXPLORE_AGENT_DESCRIPTION =
  'Read-only codebase exploration with cited evidence. Reuse findings; do not repeat the same search.';

/** Context Ledger 的持久化事件标识与 prompt 分层结果。 */
export const CONTEXT_LEDGER = {
  SOURCE_KIND: {
    PROMPT_LAYER: 'prompt_layer',
    TOOL_SCHEMA_SNAPSHOT: 'tool_schema_snapshot',
    MODEL_BINDING: 'model_binding',
    COMPRESSION_SIGNAL: 'compression_signal',
  },
  PROMPT_LAYER_OUTCOME: {
    INCLUDED: 'included',
    DROPPED: 'dropped',
    TRIMMED: 'trimmed',
  },
  BASE_SOURCE: {
    TASK: 'task system prompt',
    PROJECT: 'project system prompt',
    FULL_REPLACE: 'full system prompt',
  },
  SCHEMA_HASH_ALGORITHM: 'sha256',
} as const;

/** SpawnGuard 子代理守卫（spawn 并发 + 嵌套深度） */
export const SPAWN_GUARD = {
  /** 整棵 spawn 树共享的最大并发 agent 数 */
  MAX_TREE_AGENTS: 8,
  /** 默认 spawn 嵌套深度。3 = 主→子→孙→曾孙，适合上下文卸载默认路径。 */
  DEFAULT_SPAWN_DEPTH: 3,
  /** spawn 嵌套硬上限。会话级覆盖必须 clamp 到此值，避免 5 层以上失控。 */
  HARD_MAX_SPAWN_DEPTH: 5,
  /** 超额 spawn 在全树槽位池里等待的默认时长。 */
  QUEUE_WAIT_TIMEOUT_MS: 30_000,
} as const;

/** 预定义 Agent 超时配置 */
export const AGENT_TIMEOUTS = {
  /** 代码审查 */
  CODE_REVIEWER: 300_000,
  /** 文档生成 */
  DOC_GENERATOR: 600_000,
  /** 测试生成 */
  TEST_GENERATOR: 300_000,
  /** 重构助手 */
  REFACTOR_ASSISTANT: 300_000,
  /** 安全审计 */
  SECURITY_AUDITOR: 900_000,
  /** 架构分析 */
  ARCHITECTURE_ANALYZER: 1_800_000,
  /** 动态协调器 - Agent 超时 */
  DYNAMIC_AGENT: 300_000,
  /** 动态协调器 - 总超时 */
  DYNAMIC_TOTAL: 1_800_000,
  /**
   * 并行协调器 - 单任务超时。
   * 组队里研究/产品/内容型 agent 做真多步工作（多源检索+交叉验证+综述），120s 太紧会
   * 在完成前被 coordinator cancel（dogfood 实测 溯真做竞品调研 WebSearch 成功但 120s 被砍）。
   * 提到 600s，与 DOC_GENERATOR 同档；真卡死仍由 idle-timeout（≤90% 预算无输出即杀）兜底。
   */
  PARALLEL_TASK: 600_000,
} as const;

/**
 * L0 Active Tool Result Prune 常量。
 * 压缩管线里跑在 L1 tool-result-budget 之前：超预算结果整体换成确定性占位符
 * （先落盘归档再替换），而不是走 L1 的有损 head+tail 截断——占位符与轮次无关，
 * 同内容每轮生成同字节，避免压缩层反复改写内容打掉 provider prompt cache 前缀。
 */
export const ACTIVE_TOOL_RESULT_PRUNE = {
  ENABLED: true,
  /** Unknown-window fallback; runtime derives this threshold from the active model window. */
  MAX_TOKENS_PER_RESULT: 4096,
} as const;

/**
 * B7 scaffold profile 总开关：模型能力档 → 脚手架注入厚度映射。
 * 默认关——eval 非劣证据（--compare 配对 + 10pp 边界）出来前不 default-on。
 * 关闭时 resolveScaffoldProfileForModel 恒返 standard，全量行为与现状逐字一致。
 */
export const SCAFFOLD_PROFILE = {
  ENABLED: false,
} as const;

/**
 * 上下文压缩经济学闸（WP2-3）：省下 tokens − 压缩调用成本×权重 ≥ 阈值才提交。
 * 只闸自动触发源（auto_threshold）；手动压缩与溢出恢复不受限。
 */
export const COMPACTION_ECONOMICS = {
  /** 压缩调用成本折权：调用走轻量 compact model 且节省按后续多轮摊销，故折算而非全价 */
  CALL_COST_WEIGHT: 0.2,
  /** 净节省阈值（tokens）：低于此不值得打掉 provider prompt cache 前缀 */
  MIN_NET_SAVINGS_TOKENS: 500,
  /** 连续 N 次摘要失败（校验不过/调用异常）进入冷却 */
  FAILURE_COOLDOWN_THRESHOLD: 3,
  /** 冷却时长（冷却期内跳过付费 AI 摘要，确定性压缩层不受影响） */
  FAILURE_COOLDOWN_MS: 10 * 60 * 1000,
} as const;

/** 子 Agent 上下文压缩配置 */
export const SUBAGENT_COMPACTION = {
  /** 触发压缩的上下文窗口占用比例 */
  THRESHOLD: 0.80,
  /** 尾部保留的消息对数（assistant+user 为一对） */
  PRESERVE_RECENT_PAIRS: 3,
  /** 截断后 user 消息（工具结果）的最大字符数 */
  TOOL_RESULT_MAX_CHARS: 200,
  /** 截断后 assistant 消息（工具调用描述）的最大字符数 */
  ASSISTANT_MAX_CHARS: 400,
  /** 跳过前 N 轮迭代（消息量少无需压缩） */
  SKIP_FIRST_ITERATIONS: 3,
} as const;

/** Goal 模式配置（/goal 自治循环；闸3 兜底阈值，用户可在 goal 契约里覆盖） */
export const GOAL_MODE = {
  /** 默认轮次上限（用户可用 --max-turns 覆盖） */
  DEFAULT_MAX_TURNS: 100,
  /** 默认 token 预算（用户可用 --budget 覆盖；Codex 失控案例烧掉 9 亿 token，必须有兜底） */
  DEFAULT_TOKEN_BUDGET: 2_000_000,
  /** 连续零工具调用轮次阈值 → anti-spin 可恢复暂停 */
  ANTI_SPIN_THRESHOLD: 3,
  /** 目标检查点重注入间隔（轮），对齐 GoalTracker 默认值 */
  CHECKPOINT_INTERVAL: 3,
  /**
   * 简单 goal（纯软目标、无 verify 命令）的审计重注入间隔（轮）。
   * 比基础间隔长——轻任务不需要每 3 轮就跑一次重型完成前自检，省 token 又不脱敏。
   */
  SIMPLE_CHECKPOINT_INTERVAL: 6,
  /**
   * 闸1/闸2 失败后的有界修复机会（三分支裁决：allow_finalize / repair_prompt /
   * exhausted_release）。到限不再注回失败输出，放行收尾但带降级标记——
   * 长任务绝不无限阻塞在验证修复循环里（此前只有 maxIterations 兜底）。
   */
  GATE_REPAIR_MAX_ATTEMPTS: 2,
  /** 闸1 验证命令超时（ms）；测试/构建可能较久，超时即判失败 */
  VERIFY_TIMEOUT_MS: 600_000,
  /** 闸1 验证输出注回模型时的最大字符数（控 token） */
  VERIFY_OUTPUT_MAX_CHARS: 4_000,
  /** 闸2 Reviewer 子代理迭代上限（够它读文件/跑命令再裁决，又不无限循环） */
  REVIEW_MAX_ITERATIONS: 15,
  /** 闸2 评审理由注回模型时的最大字符数（控 token） */
  REVIEW_OUTPUT_MAX_CHARS: 4_000,
  /**
   * 闸0（公开证据自证核验，maka self-check gate 借鉴）的打回预算。
   * 证据不足最多打回这么多次，用尽后放行进闸1/闸2——闸0 是前置增强不设新死锁面。
   */
  EVIDENCE_GATE_MAX_BOUNCES: 2,
  /**
   * goal 模式下 artifact 修复的硬中止倍数：attempts 达到
   * ARTIFACT_REPAIR_MAX_ATTEMPTS × 该倍数仍未过验收 → 直接 markAborted 终止 goal。
   * 背景：admission stop 只 force 当轮 final response，goal 未达成会重进 repair，
   * attempts 无限涨（dogfood 实测烧到 6/4 仍在盲修）。修复轮有文件变更，闸3 的
   * NO_PROGRESS_THRESHOLD 兜不住这种循环。
   */
  ARTIFACT_REPAIR_GOAL_ABORT_MULTIPLIER: 2,
} as const;

/** Swarm goal 配置（P4：goal 内 swarm 执行 + 主动性 advance 合流，内部文档） */
export const SWARM_GOAL = {
  /** 单次 workflow 扇出预算占 goal 剩余预算的最大比例（留余量给主 agent 收尾 + 闸2 评审） */
  MAX_BUDGET_FRACTION: 0.8,
  /** advance 发起的 goal run 默认 token 预算（无人值守场景，远小于交互式 /goal 的默认值） */
  ADVANCE_GOAL_TOKEN_BUDGET: 200_000,
  /** advance 发起的 goal run 默认轮次上限 */
  ADVANCE_GOAL_MAX_TURNS: 30,
  /** advance 目标提案标记提取正则（角色醒来输出 <goal>…</goal> 时升级为 goal run） */
  GOAL_TAG_PATTERN: /<goal>([\s\S]*?)<\/goal>/i,
  /** advance 验收命令提案标记提取正则（可选，有则作为闸1 verify 命令） */
  VERIFY_TAG_PATTERN: /<verify>([\s\S]*?)<\/verify>/i,
} as const;

/** Stop hook 完成闸配置（GAP-006） */
export const STOP_HOOK = {
  /** 用户 Stop hook block 后允许的最大重试（继续干活）次数，超过即放行停止，防 hook 无限拦截死循环 */
  USER_MAX_RETRIES: 1,
} as const;

/** turn_outcome 交付物落盘核对（issue #1998：产物幻觉闭环） */
export const TURN_OUTCOME = {
  /**
   * 声称/声明的交付物盘上核对不通过（不存在或为空）时，最多回喂模型补几轮。
   * 补轮仍缺则放行收尾，但在 final 里如实说明哪些没交付——绝不无限阻塞在补交循环里。
   */
  MAX_DELIVERABLE_REPAIR_ROUNDS: 1,
  /**
   * 输入资料目录名：路径里带这些段的文件是「引用输入」不是交付物，
   * 最终回复提到它们（如「已读取 资料/周报.md」）不进落盘核对。
   */
  INPUT_MATERIALS_DIR_NAMES: ['资料'],
  /**
   * 单次落盘核对处理的声称路径上限。declare_deliverables 没有数量上限，
   * 超出的声称不核对、不参与 verified 提升——收尾同步 IO 必须有界（ai-review #2007）。
   */
  MAX_DELIVERABLE_CLAIMS: 50,
  /**
   * 单次落盘核对回读（readFileSync+sha256）的总字节预算。预算内逐文件回读带 digest；
   * 超出后降级为 stat 存在性+非空检查（幻觉拦截仍在，只是不再回读字节），
   * 防止「声明数百个大文件」在 host 收尾同步读数 GB 阻塞事件循环。
   */
  MAX_DELIVERABLE_READBACK_BYTES: 64 * 1024 * 1024,
  /**
   * 单次收尾正文占位符扫描的总字节预算（N-ARTIFACT-PLACEHOLDER-GATE）：声称的
   * 文档/表格/演示/网页/数据类交付物逐个抽正文（文本直读，docx/xlsx/pptx 走
   * mammoth/exceljs/JSZip 读取器），超出预算的文件跳过扫描——fail-open，占位漏检
   * 不拦交付，存在性核对不受此预算影响。
   */
  MAX_DELIVERABLE_PLACEHOLDER_SCAN_BYTES: 10 * 1024 * 1024,
} as const;

/** 交付物渲染审查（docx/pdf/xlsx：转 PDF → 栅格化 → 逐页 VLM） */
export const ARTIFACT_RENDER_REVIEW = {
  /** 单文件最多审查前 N 页 */
  MAX_PAGES: 10,
  /** 单次交付（一轮审查）VLM 调用上限 */
  MAX_VLM_CALLS_PER_DELIVERY: 10,
  /** 整轮（含补轮）VLM 总调用上限，防止每轮对全部文件重跑把付费调用打到 40 */
  MAX_VLM_CALLS_PER_TURN: 20,
  /** VLM 发现问题后最多回喂修正轮数；仍失败则不给 verified */
  MAX_REPAIR_ROUNDS: 3,
  /** 会走渲染审查的交付物扩展名（PPT 仍走 visualReview，不在此列） */
  RENDERABLE_EXTENSIONS: ['docx', 'pdf', 'xlsx'] as const,
} as const;

/** System prompt 预算配置（GAP-023 动态化） */
export const SYSTEM_PROMPT_BUDGET = {
  /** 预算下限（无模型信息/小窗口模型时的默认值，等于历史固定值 6000） */
  MIN_TOKENS: 6000,
  /** 按模型上下文窗口动态计算的比例（大窗口模型不被固定 6000 卡死能力发现块） */
  WINDOW_RATIO: 0.1,
} as const;

/** 多 Agent 流水线反死循环配置（GAP-004） */
export const WORKFLOW_ANTI_LOOP = {
  /** 单 stage 失败后的默认重试次数（stage 可用 maxRetries 覆盖） */
  DEFAULT_MAX_RETRIES: 2,
  /** 同一 workflow run 内允许的总回退（onFailureRoute）次数，超过即 circuit breaker 跳闸暂停 + 通知用户 */
  MAX_TOTAL_FALLBACKS: 1,
} as const;

/** Generator-Critic 交付前自动验证配置（GAP-013） */
export const DELIVERY_CRITIC = {
  /** 触发 critic 的最小修改文件数（修改 ≥N 个文件的 run 才值得花一次子代理审查） */
  FILE_THRESHOLD: 3,
  /** critic 子代理迭代上限 */
  MAX_ITERATIONS: 15,
  /** 每 run 交付前 critic 最多拦下打回次数，达上限强制放行防无限循环 */
  MAX_BLOCKS: 3,
  /** critic 意见注回模型时的最大字符数（控 token） */
  OUTPUT_MAX_CHARS: 4_000,
} as const;

/** Max Mode（best-of-N）配置 — roadmap 3.3，三段式：propose-only 并发 → judge 选索引 → 赢家 replay */
export const MAX_MODE = {
  /** 并发候选数（每步 N 倍模型调用成本，显式开关默认关） */
  DEFAULT_CANDIDATES: 5,
  /** 候选数硬上限（防错误配置导致海量并发扇出，Codex R1-M3） */
  MAX_CANDIDATES: 10,
  /** judge 渲染单个候选的最大字符数（控 judge 输入 token） */
  CANDIDATE_RENDER_MAX_CHARS: 4_000,
} as const;

/** Checkpoint writer 配置（roadmap 3.4） */
export const CHECKPOINT_WRITER = {
  /** 主循环插入重建边界前的短等待窗口；超时即 fail-closed 落回 summary 压缩，避免前台卡住。 */
  REBUILD_FOREGROUND_WAIT_TIMEOUT_MS: 5_000,
  /** writer 后台等待上限；保留给手工/后台证据路径，主循环不再用它阻塞用户。 */
  REBUILD_WAIT_TIMEOUT_MS: 90_000,
  /** writer 子代理单次输出 token 上限（完整 11 段 checkpoint + memory） */
  LLM_MAX_OUTPUT_TOKENS: 8_192,
  /** 验证失败时的最大尝试次数（首次 + 带违规反馈重试） */
  LLM_MAX_ATTEMPTS: 2,
  /** writer 子代理温度（结构化输出要求稳定） */
  LLM_TEMPERATURE: 0.2,
  /** 注入 writer prompt 的会话内容 token 预算 */
  PROMPT_CONVERSATION_MAX_TOKENS: 24_000,
} as const;

/** agent 自发挂起-续跑（self-wake） */
export const AGENT_WAKE = {
  /**
   * 单个会话累计能挂起多少次醒来。防的是「醒来→没解决→又挂起」的重试风暴和死循环：
   * 挂起本身零成本，但每次醒来都真跑一轮模型，无上限就是无上限烧钱。
   */
  MAX_PER_SESSION: 20,
  /** 到点检查间隔。醒来是「大概那个时候」的语义，不需要秒级精度。 */
  TICK_INTERVAL_MS: 30_000,
  /** Maximum time a due wake batch waits for agent runtime initialization. */
  RUNTIME_READY_WAIT_MS: 60_000,
  /** 单次挂起最长等多久（30 天）。再长就该做成自动化任务而不是挂起一轮对话。 */
  MAX_SLEEP_MS: 30 * 24 * 60 * 60 * 1000,
} as const;


/**
 * 审批刚答完、工具结果还没到本页时，行保持「进行中」的宽限。旁观他端发起的 run 时，
 * 终态广播到对账拉库约 3~6 秒；超过它仍无结果就是真没结果，读作「已中断」，不无限转圈。
 */
export const APPROVAL_ANSWER_RESULT_GRACE_MS = 15_000;

/** Subagent progress watchdog; total execution budget remains an independent hard limit. */
export const SUBAGENT_IDLE = {
  IDLE_MS: 120_000,
  IN_TOOL_MS: 600_000,
  GRACE_MS: 5_000,
} as const;

/**
 * host run 级错误码：撞最大执行轮次上限（max iterations）后按部分结果收尾。
 * runFinalizer 的 error 事件带这个 code；CLI 据此把退出码映射为
 * CLI_EXIT_PARTIAL_MAX_ITERATIONS（2），与「正常完成 0 / 异常失败 1」区分。
 */
export const RUN_ERROR_CODE_MAX_ITERATIONS = 'MAX_ITERATIONS_REACHED';

/**
 * 后台条目「用户取消/中断」收线标记（稳定 code，renderer 据此翻译面板结果行）。
 * run 以 interrupted/cancelled 终态收线时作为 completionMessage 传入
 * BackgroundTaskManager.markCompleted；面板/通知侧不许直接展示这个裸串。
 */
export const BACKGROUND_TASK_BROWSER_TAKEOVER = 'BROWSER_TAKEOVER_WAITING_USER';
export const BACKGROUND_TASK_CANCELLED = 'USER_CANCELLED';
export const BACKGROUND_TASK_DELETE_INCOMPLETE = 'DELETE_INCOMPLETE';
export const BACKGROUND_TASK_MAX_LEFTOVER_PATHS = 8;

/** 成员完成账本里 filesChanged 的条数上限（防止大目录改动撑爆账本行）。 */
export const SUBAGENT_FILES_CHANGED_MAX = 200;

/** Internal placeholder used before a spawned helper has a display name. */
export const UNNAMED_DYNAMIC_AGENT = 'Dynamic Agent';
