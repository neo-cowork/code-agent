import type { AgentFailureCode } from '@shared/contract/agentFailure';
import type { ToolStepLabelKey, ToolStepStatus } from '@shared/contract';
import { PARKED_APPROVAL_CLOSURE_SENTENCES } from '@shared/parkedApprovalClosure';
import { SANDBOX_APPROVED_RM_STILL_DENIED_FAILURE_CODE } from '@shared/constants';
import { PHOTO_ARCHIVE_FAILURE_COPY } from '@shared/i18n/photoArchive';

type DeclaredVerbForms = Record<ToolStepLabelKey, string>;

/** Office 文档工具的种类键（humanizeToolStep 的 OFFICE_TOOLS 名字表与之对齐）。 */
export type OfficeToolKind = 'excel' | 'docx' | 'ppt' | 'pdf' | 'chart' | 'docEdit';

interface ToolStepVerbSet {
  declared: DeclaredVerbForms;
  read: string;
  readFallback: string;
  write: string;
  writeFallback: string;
  append: string;
  appendFallback: string;
  edit: string;
  editFallback: string;
  bash: string;
  bashFallback: string;
  search: string;
  searchFallback: string;
  listDir: string;
  listDirFallback: string;
  /** 列目录时 path 为 "."/"./"/缺省（= 工作目录本身）：不用裸点当目标 */
  listDirWorking: string;
  /** 列目录时 path 为 "~"/"~/"（= 主目录）：不用裸波浪号当目标 */
  listDirHome: string;
  office: Record<OfficeToolKind, string>;
  fileStat: string;
  fileStatFallback: string;
  webSearch: string;
  webSearchFallback: string;
  webFetch: string;
  webFetchFallback: string;
  mcpTool: string;
  channelMessage: string;
  subagentSpawn: string;
  subagentSpawnFallback: string;
  subagentSpawnParallel: string;
  subagentMessage: string;
  agentConversation: string;
  agentConversationFallback: string;
  delegateSession: {
    target: string; targetFallback: string; delegate_existing: string; create_new: string;
    correct: string; stop: string; resume: string; unknown: string; reused: string;
  };
  listSessionCandidates: string;
  delegateTask: string;
  delegateTaskFallback: string;
  taskStatus: string;
  steerTask: string;
  cancelTask: string;
  todo: string;
  planUpdate: string;
  planRead: string;
  taskManager: string;
  skill: string;
  skillFallback: string;
  screenshot: string;
  askUser: string;
  memoryStore: string;
  memoryDraft: string;
  memorySearch: string;
  toolSearch: string;
  fallbackNeutral: string;
  connectorFallbackAction: {
    queryStatus: string;
    queryCollections: string;
    queryItems: string;
    query: string;
    create: string;
    update: string;
    delete: string;
  };
  group: {
    explored: string;
    ran: string;
    searchedWeb: string;
    mcp: string;
    subagent: string;
    planned: string;
    skill: string;
    used: string;
  };
}

type NonCompletedToolStepStatus = Exclude<ToolStepStatus, 'completed'>;

interface DomainActionSet {
  query: string;
  create: string;
  update: string;
  delete: string;
  operate: string;
  /** Running computer step when the app is known. `{target}` is the app name. */
  operateNamed?: string;
}

interface ToolStepVerbBundle {
  append: string;
  appendFallback: string;
  listSeparator: string;
  eventReply: Record<ToolStepStatus, string>;
  /** 回复没等到平台确认，可能已经发出：不能写成未成功 */
  eventReplyUnconfirmed: string;
  skillDraft: Record<ToolStepStatus, string>;
  /**
   * sleep_until / wake_on / wake_on_event 的步骤句：at/in 带 {when}（本地时间 / 时长），
   * time 是认不出时间时的说法，job 等自动化跑完，event 带 {event}（自动化名）。
   */
  selfWake: Record<ToolStepStatus, { at: string; in: string; time: string; job: string; event: string }>;
  /** 时长单位（PT2H →「2 小时」）：[单数, 复数]，{n} 是数字。 */
  selfWakeDurationUnits: { day: { one: string; other: string }; hour: { one: string; other: string }; minute: { one: string; other: string }; separator: string };
  groupSingular: Record<ToolStepStatus, Partial<ToolStepVerbSet['group']>>;
  statusForms: Record<NonCompletedToolStepStatus, ToolStepVerbSet>;
  domainActions: Record<ToolStepStatus, {
    browser: DomainActionSet;
    computer: DomainActionSet;
    mcp: DomainActionSet;
    tool: DomainActionSet;
  }>;
  intentWrap: Record<NonCompletedToolStepStatus, string>;
  pendingApprovalStatus: string;
  failureCode: string;
  failureReasonMissing: string;
  notRunPrefix: string;
  /** 等确认时被机器取消（Stop、整岛解除等）、又分不出是否整次运行被停的步骤：只说这一步 */
  cancelledWhileAwaitingApproval: string;
  /** 同一轮已交给后台任务的步骤（HANDED_OFF_TO_BACKGROUND）：整句 */
  handedOffStep: string;
  /** 并行助手各自结局：done / notDone 带 {name}，notDone 的 {reason} 是人话原因 */
  helperOutcome: {
    done: string;
    notDone: string;
    notDoneTitle: string;
    separator: string;
    /** 做到步数上限的并行助手：只有一个没做完时带 {name} 的原因句；几个都没做完时名字由 notDone 带 */
    stepCapReason: string;
    stepCapReasonBare: string;
    /** 紧跟原因的下一步：在同一个对话里说出先接着做剩下部分的哪一块 */
    stepCapNextStep: string;
    sentenceSeparator: string;
  };
  /** 主机封存、从未执行的命令（metadata.skipped）：整句 / 混合组里的未执行计数 */
  skippedCommands: { one: string; other: string };
  skippedCount: { one: string; other: string };
  /** 裸工程错误码（metadata.code，未登记进 toolErrors.codes 的那批）→ 一句人话 + 下一步 */
  rawFailureCodes: {
    ENOENT: string;
    INVALID_ARGS: string;
    FS_ERROR: string;
    COMMAND_FAILED: string;
    /** mail_draft 没有真实收件人：审批卡前就拦下，Neo 会先问用户要地址 */
    MAIL_RECIPIENT_REQUIRED: string;
  };
  /** 登记表外仍未翻译的全大写码（^[A-Z][A-Z0-9_]*$）的兜底句；数字退出码 / HTTP nnn 不走这里 */
  rawFailureCodeFallback: string;
  photoArchiveFailure: typeof PHOTO_ARCHIVE_FAILURE_COPY.en;
  /** 连接器失败码（metadata.code）→ 折叠行单句 + 展开卡摘要/下一步 */
  connectorFailureCodes: Record<
    'not_authorized' | 'not_found' | 'awaiting_permission',
    Record<'mail' | 'calendar' | 'reminders' | 'default', { summary: string; detail: string; folded: string }>
  >;
  /** delegate_session 被拒的小写码（metadata.code）→ 一句人话；不含码名，说明没有交接出去 */
  delegationRejectionCodes: {
    target_unavailable: string;
    not_delegatable: string;
    self_route: string;
    candidate_set_stale: string;
    idempotency_conflict: string;
    workspace_boundary: string;
    write_conflict: string;
    unauthorized_workspace: string;
    target_busy: string;
    target_permission_mode: string;
    untrusted_workspace: string;
    ambiguous: string;
    invalid_call: string;
  };
  delegationRejectionFallback: string;
  /**
   * 停车审批自动收口句（键 = PARKED_APPROVAL_CLOSURE_SENTENCES 的名字；zh 直接用原句，保证字节一致）。
   * 按 Record<共享键联合, string> 收口：host 新增收口原因而任一语言表漏配时，这里直接编译红。
   */
  parkedClosure: Record<keyof typeof PARKED_APPROVAL_CLOSURE_SENTENCES, string>;
  agentFailureReasons: Record<AgentFailureCode.Timeout | AgentFailureCode.PermissionDenied | AgentFailureCode.Unknown, string>;
  failureCodes: {
    'worktree-create-failed': string;
    'gateway-timeout': string;
    'tool-unavailable': string;
    'blocked-by-parent-role': string;
    'invalid-arguments': string;
    'budget-exhausted': string;
    'step-cap-reached': string;
    'parent-gone': string;
    'cancelled-by-user': string;
    'cancelled-by-parent': string;
    'dependency-failed': string;
    'dependency-missing': string;
    'workflow-stage-failed': string;
    'model-error': string;
    [SANDBOX_APPROVED_RM_STILL_DENIED_FAILURE_CODE]: string;
  };
}

function permissionWaitCopy(summary: string, detail: string) {
  return { summary, detail, folded: `${summary} · ${detail}` };
}

const permissionWaitZh = '请在 macOS 弹出的窗口中允许访问，然后再问一次。';
const permissionWaitEn = 'Answer the macOS dialog, then ask again.';

export const toolStepVerbsZh: ToolStepVerbBundle = {
  photoArchiveFailure: PHOTO_ARCHIVE_FAILURE_COPY.zh,
  skillDraft: {
    'pending-approval': '请求起草技能',
    'running': '正在起草技能',
    'completed': '已起草技能',
    'failed': '未能起草技能',
  },
  append: '已追加到 {target}',
  appendFallback: '已追加到文件',
  listSeparator: '、',
  eventReply: {
    'pending-approval': '请求回复消息',
    running: '正在处理回复',
    completed: '已处理回复',
    failed: '处理回复未成功',
  },
  eventReplyUnconfirmed: '回复结果待确认',
  selfWake: {
    'pending-approval': { at: '请求设唤醒：{when} 左右回来继续', in: '请求设唤醒：{when}后回来继续', time: '请求设唤醒', job: '请求设唤醒：等自动化跑完回来继续', event: '请求设唤醒：等「{event}」跑完回来继续' },
    running: { at: '正在设唤醒：{when} 左右回来继续', in: '正在设唤醒：{when}后回来继续', time: '正在设唤醒', job: '正在设唤醒：等自动化跑完回来继续', event: '正在设唤醒：等「{event}」跑完回来继续' },
    completed: { at: '设好了唤醒：{when} 左右回来继续', in: '设好了唤醒：{when}后回来继续', time: '设好了唤醒', job: '设好了唤醒：等自动化跑完回来继续', event: '设好了唤醒：等「{event}」跑完回来继续' },
    failed: { at: '设唤醒未成功', in: '设唤醒未成功', time: '设唤醒未成功', job: '设唤醒未成功', event: '设唤醒未成功' },
  },
  selfWakeDurationUnits: { day: { one: '{n} 天', other: '{n} 天' }, hour: { one: '{n} 小时', other: '{n} 小时' }, minute: { one: '{n} 分钟', other: '{n} 分钟' }, separator: ' ' },
  groupSingular: { completed: {}, failed: {}, running: {}, 'pending-approval': {} },
  statusForms: {
    'pending-approval': {
      delegateSession: { target: '「{target}」', targetFallback: '另一个对话', delegate_existing: '请求把任务交给{target}', create_new: '请求新建对话并交给它', correct: '请求调整对{target}的委托', stop: '请求停止对{target}的委托', resume: '请求恢复对{target}的委托', unknown: '请求处理一项跨对话委托', reused: '已送达过，未重复发送' },
      listSessionCandidates: '请求查找可委托的对话',
      declared: { tmeetMeetingListUpcoming: '请求查询待开始/进行中的会议', tmeetMeetingListEnded: '请求查询近 30 天已结束的会议', tmeetMeetingCreate: '请求创建会议', tmeetMeetingSearch: '请求搜索会议', tmeetRecordList: '请求查腾讯会议录制', tmeetRecordRead: '请求读腾讯会议转写和纪要', feishuMinutesSearch: '请求搜飞书妙记', feishuMinutesRead: '请求读一条飞书妙记', meetingRecords: '请求查会议记录', listScheduledTasks: '请求查看定时任务', viewSettings: '请求查看 Neo 设置', changeSetting: '请求修改 Neo 设置', runCode: '请求运行脚本' },
      append: '请求追加到 {target}', appendFallback: '请求追加到文件',
      read: '请求读取 {target}', readFallback: '请求读取一个文件', write: '请求写入 {target}', writeFallback: '请求写入一个文件',
      edit: '请求编辑 {target}', editFallback: '请求编辑一个文件', bash: '请求运行命令 {command}', bashFallback: '请求运行命令',
      search: '请求搜索 {query}', searchFallback: '请求搜索内容', listDir: '请求查看 {target} 目录', listDirFallback: '请求查看目录',
      office: { excel: '请求导出表格', docx: '请求生成文档', ppt: '请求生成演示文稿', pdf: '请求生成 PDF', chart: '请求生成图表', docEdit: '请求编辑文档' },
      listDirWorking: '请求查看当前工作目录', listDirHome: '请求查看主目录', fileStat: '请求查看 {target} 的文件信息', fileStatFallback: '请求查看文件信息',
      webSearch: '请求联网搜索 {query}', webSearchFallback: '请求联网搜索', webFetch: '请求打开 {target}', webFetchFallback: '请求打开网页',
      mcpTool: '请求调用 {server}', channelMessage: '请求在{channel}发消息', subagentSpawn: '请求启动代理 — {description}', subagentSpawnFallback: '请求启动代理', subagentSpawnParallel: '请求启动 {count} 个代理 — {names}',
      subagentMessage: '请求给代理发消息', agentConversation: '请求联系 {name}', agentConversationFallback: '请求联系代理', delegateTask: '请求派出后台任务：{description}', delegateTaskFallback: '请求派出后台任务',
      taskStatus: '请求查看后台任务进度', steerTask: '请求调整后台任务', cancelTask: '请求取消后台任务', todo: '请求更新待办清单', planUpdate: '请求更新计划', planRead: '请求查看计划', taskManager: '请求更新任务',
      skill: '请求使用技能 {skill}', skillFallback: '请求使用技能', screenshot: '请求截图', askUser: '请求向你提问', memoryStore: '请求保存一条记忆', memoryDraft: '请求保存项目记忆草稿', memorySearch: '请求搜索记忆', toolSearch: '请求查找可用工具', fallbackNeutral: '请求执行工具操作',
      connectorFallbackAction: { queryStatus: '请求查询连接状态', queryCollections: '请求查询可用列表', queryItems: '请求查询日程', query: '请求查询信息', create: '请求创建内容', update: '请求更新内容', delete: '请求删除内容' },
      group: { explored: '请求查看 {count} 次内容', ran: '请求运行 {count} 条命令', searchedWeb: '请求联网查询 {count} 次', mcp: '请求调用 {count} 次工具', subagent: '请求派发 {count} 次代理任务', planned: '请求更新 {count} 次任务', skill: '请求使用 {count} 次技能', used: '请求执行 {count} 个步骤' },
    },
    running: {
      delegateSession: { target: '「{target}」', targetFallback: '另一个对话', delegate_existing: '正在把任务交给{target}', create_new: '正在新建对话并交给它', correct: '正在调整对{target}的委托', stop: '正在停止对{target}的委托', resume: '正在恢复对{target}的委托', unknown: '正在处理一项跨对话委托', reused: '已送达过，未重复发送' },
      listSessionCandidates: '正在查找可委托的对话',
      declared: { tmeetMeetingListUpcoming: '正在查询待开始/进行中的会议', tmeetMeetingListEnded: '正在查询近 30 天已结束的会议', tmeetMeetingCreate: '正在创建会议', tmeetMeetingSearch: '正在搜索会议', tmeetRecordList: '正在查腾讯会议录制', tmeetRecordRead: '正在读腾讯会议转写和纪要', feishuMinutesSearch: '正在搜飞书妙记', feishuMinutesRead: '正在读一条飞书妙记', meetingRecords: '正在查会议记录', listScheduledTasks: '正在查看定时任务', viewSettings: '正在查看 Neo 设置', changeSetting: '正在修改 Neo 设置', runCode: '正在运行脚本' },
      append: '正在追加到 {target}', appendFallback: '正在追加到文件',
      read: '正在读取 {target}', readFallback: '正在读取文件', write: '正在写入 {target}', writeFallback: '正在写入文件',
      edit: '正在编辑 {target}', editFallback: '正在编辑文件', bash: '正在运行命令 {command}', bashFallback: '正在运行命令',
      search: '正在搜索 {query}', searchFallback: '正在搜索内容', listDir: '正在查看 {target} 目录', listDirFallback: '正在查看目录',
      office: { excel: '正在导出表格', docx: '正在生成文档', ppt: '正在生成演示文稿', pdf: '正在生成 PDF', chart: '正在生成图表', docEdit: '正在编辑文档' },
      listDirWorking: '正在查看当前工作目录', listDirHome: '正在查看主目录', fileStat: '正在查看 {target} 的文件信息', fileStatFallback: '正在查看文件信息',
      webSearch: '正在联网搜索 {query}', webSearchFallback: '正在联网搜索', webFetch: '正在打开 {target}', webFetchFallback: '正在打开网页',
      mcpTool: '正在调用 {server}', channelMessage: '正在{channel}发消息', subagentSpawn: '正在启动代理 — {description}', subagentSpawnFallback: '正在启动代理', subagentSpawnParallel: '正在启动 {count} 个代理 — {names}',
      subagentMessage: '正在给代理发消息', agentConversation: '正在跟 {name} 说话', agentConversationFallback: '正在跟代理说话', delegateTask: '正在派出后台任务：{description}', delegateTaskFallback: '正在派出后台任务',
      taskStatus: '正在查看后台任务进度', steerTask: '正在调整后台任务', cancelTask: '正在取消后台任务', todo: '正在更新待办清单', planUpdate: '正在更新计划', planRead: '正在查看计划', taskManager: '正在更新任务',
      skill: '正在使用技能 {skill}', skillFallback: '正在使用技能', screenshot: '正在截图', askUser: '正在等待你的回答', memoryStore: '正在保存一条记忆', memoryDraft: '正在保存项目记忆草稿', memorySearch: '正在搜索记忆', toolSearch: '正在查找可用工具', fallbackNeutral: '正在执行工具操作',
      connectorFallbackAction: { queryStatus: '正在查询连接状态', queryCollections: '正在查询可用列表', queryItems: '正在查询日程', query: '正在查询信息', create: '正在创建内容', update: '正在更新内容', delete: '正在删除内容' },
      group: { explored: '正在查看 {count} 次内容', ran: '正在运行 {count} 条命令', searchedWeb: '正在联网查询 {count} 次', mcp: '正在调用 {count} 次工具', subagent: '正在派发 {count} 次代理任务', planned: '正在更新 {count} 次任务', skill: '正在使用 {count} 次技能', used: '正在执行 {count} 个步骤' },
    },
    failed: {
      delegateSession: { target: '「{target}」', targetFallback: '另一个对话', delegate_existing: '把任务交给{target}未成功', create_new: '新建对话并委托未成功', correct: '调整对{target}的委托未成功', stop: '停止对{target}的委托未成功', resume: '恢复对{target}的委托未成功', unknown: '处理跨对话委托未成功', reused: '已送达过，未重复发送' },
      listSessionCandidates: '查找可委托的对话未成功',
      declared: { tmeetMeetingListUpcoming: '查询待开始/进行中的会议未成功', tmeetMeetingListEnded: '查询近 30 天已结束的会议未成功', tmeetMeetingCreate: '创建会议未成功', tmeetMeetingSearch: '搜索会议未成功', tmeetRecordList: '查腾讯会议录制未成功', tmeetRecordRead: '读腾讯会议转写和纪要未成功', feishuMinutesSearch: '搜飞书妙记未成功', feishuMinutesRead: '读一条飞书妙记未成功', meetingRecords: '查会议记录未成功', listScheduledTasks: '查看定时任务未成功', viewSettings: '查看 Neo 设置未成功', changeSetting: '修改 Neo 设置未成功', runCode: '运行脚本未成功' },
      append: '追加到 {target} 未成功', appendFallback: '追加到文件未成功',
      read: '读取 {target} 未成功', readFallback: '读取文件未成功', write: '写入 {target} 未成功', writeFallback: '写入文件未成功',
      edit: '编辑 {target} 未成功', editFallback: '编辑文件未成功', bash: '运行命令 {command} 未成功', bashFallback: '运行命令未成功',
      search: '搜索 {query} 未成功', searchFallback: '搜索内容未成功', listDir: '查看 {target} 目录未成功', listDirFallback: '查看目录未成功',
      office: { excel: '导出表格未成功', docx: '生成文档未成功', ppt: '生成演示文稿未成功', pdf: '生成 PDF 未成功', chart: '生成图表未成功', docEdit: '编辑文档未成功' },
      listDirWorking: '查看当前工作目录未成功', listDirHome: '查看主目录未成功', fileStat: '查看 {target} 的文件信息未成功', fileStatFallback: '查看文件信息未成功',
      webSearch: '联网搜索 {query} 未成功', webSearchFallback: '联网搜索未成功', webFetch: '打开 {target} 未成功', webFetchFallback: '打开网页未成功',
      mcpTool: '调用 {server} 未成功', channelMessage: '在{channel}发消息未成功', subagentSpawn: '启动代理未成功 — {description}', subagentSpawnFallback: '启动代理未成功', subagentSpawnParallel: '启动 {count} 个代理未成功 — {names}',
      subagentMessage: '给代理发消息未成功', agentConversation: '联系 {name} 未成功', agentConversationFallback: '联系代理未成功', delegateTask: '派出后台任务未成功：{description}', delegateTaskFallback: '派出后台任务未成功',
      taskStatus: '查看后台任务进度未成功', steerTask: '调整后台任务未成功', cancelTask: '取消后台任务未成功', todo: '更新待办清单未成功', planUpdate: '更新计划未成功', planRead: '查看计划未成功', taskManager: '更新任务未成功',
      skill: '使用技能 {skill} 未成功', skillFallback: '使用技能未成功', screenshot: '截图未成功', askUser: '向你提问未成功', memoryStore: '保存记忆未成功', memoryDraft: '保存项目记忆草稿未成功', memorySearch: '搜索记忆未成功', toolSearch: '查找可用工具未成功', fallbackNeutral: '执行工具操作未成功',
      connectorFallbackAction: { queryStatus: '查询连接状态未成功', queryCollections: '查询可用列表未成功', queryItems: '查询日程未成功', query: '查询信息未成功', create: '创建内容未成功', update: '更新内容未成功', delete: '删除内容未成功' },
      group: { explored: '查看 {count} 次内容未成功', ran: '运行 {count} 条命令未成功', searchedWeb: '联网查询 {count} 次未成功', mcp: '调用 {count} 次工具未成功', subagent: '派发 {count} 次代理任务未成功', planned: '更新 {count} 次任务未成功', skill: '使用 {count} 次技能未成功', used: '执行 {count} 个步骤未成功' },
    },
  },
  domainActions: {
    'pending-approval': {
      browser: { query: '请求查看浏览器信息', create: '请求在浏览器中创建内容', update: '请求更新浏览器内容', delete: '请求清理浏览器数据', operate: '请求操作浏览器' },
      computer: { query: '请求查看电脑状态', create: '请求在电脑上创建内容', update: '请求更新电脑内容', delete: '请求清理电脑内容', operate: '请求操作电脑' },
      mcp: { query: '请求通过 {domain} 查询信息', create: '请求通过 {domain} 创建内容', update: '请求通过 {domain} 更新内容', delete: '请求通过 {domain} 删除内容', operate: '请求调用 {domain}' },
      tool: { query: '请求查询工具信息', create: '请求创建内容', update: '请求更新内容', delete: '请求删除内容', operate: '请求执行工具操作' },
    },
    running: {
      browser: { query: '正在查看浏览器信息', create: '正在浏览器中创建内容', update: '正在更新浏览器内容', delete: '正在清理浏览器数据', operate: '正在操作浏览器' },
      computer: { query: '正在查看电脑状态', create: '正在电脑上创建内容', update: '正在更新电脑内容', delete: '正在清理电脑内容', operate: '正在操作电脑', operateNamed: '正在操作：{target}' },
      mcp: { query: '正在通过 {domain} 查询信息', create: '正在通过 {domain} 创建内容', update: '正在通过 {domain} 更新内容', delete: '正在通过 {domain} 删除内容', operate: '正在调用 {domain}' },
      tool: { query: '正在查询工具信息', create: '正在创建内容', update: '正在更新内容', delete: '正在删除内容', operate: '正在执行工具操作' },
    },
    completed: {
      browser: { query: '查看了浏览器信息', create: '在浏览器中创建了内容', update: '更新了浏览器内容', delete: '清理了浏览器数据', operate: '操作了浏览器' },
      computer: { query: '查看了电脑状态', create: '在电脑上创建了内容', update: '更新了电脑内容', delete: '清理了电脑内容', operate: '操作了电脑' },
      mcp: { query: '通过 {domain} 查询了信息', create: '通过 {domain} 创建了内容', update: '通过 {domain} 更新了内容', delete: '通过 {domain} 删除了内容', operate: '调用了 {domain}' },
      tool: { query: '查询了工具信息', create: '创建了内容', update: '更新了内容', delete: '删除了内容', operate: '执行了工具操作' },
    },
    failed: {
      browser: { query: '查看浏览器信息未成功', create: '在浏览器中创建内容未成功', update: '更新浏览器内容未成功', delete: '清理浏览器数据未成功', operate: '操作浏览器未成功' },
      computer: { query: '查看电脑状态未成功', create: '在电脑上创建内容未成功', update: '更新电脑内容未成功', delete: '清理电脑内容未成功', operate: '操作电脑未成功' },
      mcp: { query: '通过 {domain} 查询信息未成功', create: '通过 {domain} 创建内容未成功', update: '通过 {domain} 更新内容未成功', delete: '通过 {domain} 删除内容未成功', operate: '调用 {domain} 未成功' },
      tool: { query: '查询工具信息未成功', create: '创建内容未成功', update: '更新内容未成功', delete: '删除内容未成功', operate: '执行工具操作未成功' },
    },
  },
  intentWrap: { 'pending-approval': '请求{action}', running: '正在{action}', failed: '{action}未成功' },
  pendingApprovalStatus: '待确认',
  failureCode: '错误码 {code}',
  failureReasonMissing: '暂无失败原因摘要，可展开详情查看记录',
  notRunPrefix: '未执行',
  cancelledWhileAwaitingApproval: '这一步在等你确认时已取消',
  handedOffStep: '这一步已交给后台任务去做',
  helperOutcome: {
    done: '{name}已完成',
    notDone: '{name}未完成 — {reason}',
    notDoneTitle: '{name}未完成',
    separator: '；',
    stepCapReason: '{name}做到步数上限，已停下',
    stepCapReasonBare: '做到步数上限，已停下',
    stepCapNextStep: '在当前对话里告诉我，先接着做剩下的哪一部分。',
    sentenceSeparator: '。',
  },
  skippedCommands: { one: '有一条命令没有执行', other: '有 {count} 条命令没有执行' },
  skippedCount: { one: '{count} 条未执行', other: '{count} 条未执行' },
  rawFailureCodes: {
    ENOENT: '找不到这个文件或目录，请确认路径是否正确',
    INVALID_ARGS: '这一步准备的内容不完整，Neo 会调整后再试',
    FS_ERROR: '文件读写失败，请确认文件没被占用且有权限',
    COMMAND_FAILED: '命令运行失败，可展开查看输出',
    MAIL_RECIPIENT_REQUIRED: '还缺收件人的邮箱地址，Neo 会先问你',
  },
  rawFailureCodeFallback: '这一步没有成功，展开可查看详情',
  connectorFailureCodes: {
    awaiting_permission: {
      mail: permissionWaitCopy('等你允许访问邮件', permissionWaitZh),
      reminders: permissionWaitCopy('等你允许访问提醒事项', permissionWaitZh),
      calendar: permissionWaitCopy('等你允许访问该应用', permissionWaitZh),
      default: permissionWaitCopy('等你允许访问该应用', permissionWaitZh),
    },
    not_authorized: {
      mail: {
        summary: '邮件未获授权',
        detail: '请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 控制邮件，然后重试。',
        folded: '邮件未获授权：请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 控制邮件，然后重试。',
      },
      calendar: {
        summary: '日历未获授权',
        detail: '请在「系统设置 > 隐私与安全性 > 日历」中允许 Neo 访问日历，然后重试。',
        folded: '日历未获授权：请在「系统设置 > 隐私与安全性 > 日历」中允许 Neo 访问日历，然后重试。',
      },
      reminders: {
        summary: '提醒事项未获授权',
        detail: '请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 控制提醒事项，然后重试。',
        folded: '提醒事项未获授权：请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 控制提醒事项，然后重试。',
      },
      default: {
        summary: '该应用未获授权',
        detail: '请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 访问该应用，然后重试。',
        folded: '该应用未获授权：请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 访问该应用，然后重试。',
      },
    },
    not_found: {
      mail: {
        summary: '找不到指定的邮箱或账户',
        detail: '请在邮件应用中检查对应账户和邮箱是否存在后重试。',
        folded: '找不到指定的邮箱或账户：请在邮件应用中检查对应账户和邮箱是否存在后重试。',
      },
      calendar: {
        summary: '找不到指定的日历或日程',
        detail: '请在日历应用中检查对应日历和日程是否存在后重试。',
        folded: '找不到指定的日历或日程：请在日历应用中检查对应日历和日程是否存在后重试。',
      },
      reminders: {
        summary: '找不到指定的提醒列表或提醒',
        detail: '请在提醒事项应用中检查对应列表是否存在后重试。',
        folded: '找不到指定的提醒列表或提醒：请在提醒事项应用中检查对应列表是否存在后重试。',
      },
      default: {
        summary: '找不到指定的账户或列表',
        detail: '请在对应应用中检查项目是否存在后重试。',
        folded: '找不到指定的账户或列表：请在对应应用中检查项目是否存在后重试。',
      },
    },
  },
  delegationRejectionCodes: {
    target_unavailable: 'Neo 找不到要交接的那个对话，所以没有交接出去。请确认对话还在后重试。',
    not_delegatable: '那个对话现在不能接收交接，所以没有交接出去。请换一个对话再试。',
    self_route: '不能把任务交接给当前这个对话本身，所以没有交接出去。请指定另一个对话。',
    candidate_set_stale: '可选的对话列表已经变化，所以没有交接出去。请重新说一次要交给哪个对话。',
    idempotency_conflict: '这一条和刚才交给同一个对话的那条撞在一起了，所以这条没有交接出去；刚才那条不受影响。请再说一次这件事，Neo 会重新交给它。',
    workspace_boundary: '那个对话在另一个工作目录，超出了这次允许的范围，所以没有交接出去。',
    write_conflict: '那个对话正在改同一批文件，为避免冲突没有交接出去。请等它完成后再试。',
    unauthorized_workspace: '你还没有授权访问那个对话所在的目录，所以没有交接出去。',
    target_busy: '那个对话正在处理别的任务，所以没有交接出去。请等它忙完后再试。',
    target_permission_mode: '那个对话的权限模式不允许接收交接，所以没有交接出去。',
    untrusted_workspace: '那个对话所在的目录还没有被信任，所以没有交接出去。请先信任该目录。',
    ambiguous: 'Neo 分不清你指的是哪个对话，所以没有交接出去。请说出对话名称后再试。',
    invalid_call: 'Neo 这次没能发出交接，所以没有交接出去。请稍后再试一次。',
  },
  delegationRejectionFallback: '这次交接没有成功，没有交接出去。请稍后再试，或展开查看详情。',
  parkedClosure: { ...PARKED_APPROVAL_CLOSURE_SENTENCES },
  agentFailureReasons: {
    timeout: '处理时间超过了限制',
    'permission-denied': '需要的权限没有通过',
    unknown: '失败原因还不明确',
  },
  failureCodes: {
    'worktree-create-failed': '无法为这次任务准备运行环境',
    'gateway-timeout': '服务暂时没有响应',
    'tool-unavailable': '所需能力当前不可用',
    'blocked-by-parent-role': '当前角色不允许这一步',
    'invalid-arguments': '助手设置的等待时间超过了允许的上限，需要缩短',
    'budget-exhausted': '这次任务的额度已经用完',
    'step-cap-reached': '这次任务做到步数上限，已停下',
    'parent-gone': '上级任务已经结束',
    'cancelled-by-user': '已按你的操作取消',
    'cancelled-by-parent': '上级任务已取消这一步',
    'dependency-failed': '前置步骤没有完成',
    'dependency-missing': '还缺少必要的前置条件',
    'workflow-stage-failed': '这一阶段没有完成',
    'model-error': '模型没有给出可用结果',
    [SANDBOX_APPROVED_RM_STILL_DENIED_FAILURE_CODE]: '你已批准删除该文件，但沙盒仍然拒绝了删除；可以在访达里手动删除，或将文件移到当前工作目录后再试',
  },
};

export const toolStepVerbsEn: ToolStepVerbBundle = {
  photoArchiveFailure: PHOTO_ARCHIVE_FAILURE_COPY.en,
  skillDraft: {
    'pending-approval': 'Request to draft a skill',
    'running': 'Drafting a skill',
    'completed': 'Drafted a skill',
    'failed': 'Could not draft a skill',
  },
  append: 'Appended to {target}',
  appendFallback: 'Appended to a file',
  listSeparator: ', ',
  eventReply: {
    'pending-approval': 'Request to reply to a message',
    running: 'Processing the reply',
    completed: 'Processed the reply',
    failed: 'Could not process the reply',
  },
  eventReplyUnconfirmed: 'Reply not confirmed',
  selfWake: {
    'pending-approval': { at: 'Request to set a wake-up: back around {when}', in: 'Request to set a wake-up: back in {when}', time: 'Request to set a wake-up', job: 'Request to set a wake-up: back after an automation finishes', event: 'Request to set a wake-up: back after “{event}” finishes' },
    running: { at: 'Setting a wake-up: back around {when}', in: 'Setting a wake-up: back in {when}', time: 'Setting a wake-up', job: 'Setting a wake-up: back after an automation finishes', event: 'Setting a wake-up: back after “{event}” finishes' },
    completed: { at: 'Set a wake-up: back around {when}', in: 'Set a wake-up: back in {when}', time: 'Set a wake-up', job: 'Set a wake-up: back after an automation finishes', event: 'Set a wake-up: back after “{event}” finishes' },
    failed: { at: 'Could not set a wake-up', in: 'Could not set a wake-up', time: 'Could not set a wake-up', job: 'Could not set a wake-up', event: 'Could not set a wake-up' },
  },
  selfWakeDurationUnits: { day: { one: '{n} day', other: '{n} days' }, hour: { one: '{n} hour', other: '{n} hours' }, minute: { one: '{n} minute', other: '{n} minutes' }, separator: ' ' },
  groupSingular: {
    completed: { explored: 'Looked at content {count} time', ran: 'Ran {count} command', searchedWeb: 'Searched the web {count} time', mcp: 'Called tools {count} time', subagent: 'Dispatched {count} agent task', planned: 'Updated tasks {count} time', skill: 'Used skills {count} time', used: 'Ran {count} step' },
    failed: { explored: 'Could not inspect content {count} time', ran: 'Could not run {count} command', searchedWeb: 'Could not search the web {count} time', mcp: 'Could not call tools {count} time', subagent: 'Could not dispatch {count} agent task', planned: 'Could not update tasks {count} time', skill: 'Could not use skills {count} time', used: 'Could not run {count} step' },
    running: { explored: 'Inspecting content {count} time', ran: 'Running {count} command', searchedWeb: 'Searching the web {count} time', mcp: 'Calling tools {count} time', subagent: 'Dispatching {count} agent task', planned: 'Updating tasks {count} time', skill: 'Using skills {count} time', used: 'Running {count} step' },
    'pending-approval': { explored: 'Request to inspect content {count} time', ran: 'Request to run {count} command', searchedWeb: 'Request to search the web {count} time', mcp: 'Request to call tools {count} time', subagent: 'Request to dispatch {count} agent task', planned: 'Request to update tasks {count} time', skill: 'Request to use skills {count} time', used: 'Request to run {count} step' },
  },
  statusForms: {
    'pending-approval': {
      delegateSession: { target: '“{target}”', targetFallback: 'another conversation', delegate_existing: 'Request to send the task to {target}', create_new: 'Request to create a conversation and send it the task', correct: 'Request to adjust the delegation to {target}', stop: 'Request to stop the delegation to {target}', resume: 'Request to resume the delegation to {target}', unknown: 'Request to handle a cross-conversation delegation', reused: 'Already delivered; not sent again' },
      listSessionCandidates: 'Request to find conversations for delegation',
      office: { excel: 'Request to export spreadsheet', docx: 'Request to create a document', ppt: 'Request to create a presentation', pdf: 'Request to create a PDF', chart: 'Request to create a chart', docEdit: 'Request to edit a document' },
      listDirWorking: 'Request to view the working folder', listDirHome: 'Request to view the home folder', fileStat: 'Request to check file info for {target}', fileStatFallback: 'Request to check file info',
      declared: { tmeetMeetingListUpcoming: 'Request to check upcoming/in-progress meetings', tmeetMeetingListEnded: 'Request to check meetings ended in the last 30 days', tmeetMeetingCreate: 'Request to create a meeting', tmeetMeetingSearch: 'Request to search meetings', tmeetRecordList: 'Request to check Tencent Meeting recordings', tmeetRecordRead: 'Request to read a Tencent Meeting transcript', feishuMinutesSearch: 'Request to search Feishu Minutes', feishuMinutesRead: 'Request to read a Feishu Minutes record', meetingRecords: 'Request to check meeting records', listScheduledTasks: 'Request to check scheduled tasks', viewSettings: 'Request to check Neo settings', changeSetting: 'Request to change a Neo setting', runCode: 'Request to run a script' },
      append: 'Request to append to {target}', appendFallback: 'Request to append to a file',
      read: 'Request to read {target}', readFallback: 'Request to read a file', write: 'Request to write {target}', writeFallback: 'Request to write a file', edit: 'Request to edit {target}', editFallback: 'Request to edit a file', bash: 'Request to run command {command}', bashFallback: 'Request to run a command', search: 'Request to search for {query}', searchFallback: 'Request to search content', listDir: 'Request to view the {target} directory', listDirFallback: 'Request to view a directory', webSearch: 'Request to search the web for {query}', webSearchFallback: 'Request to search the web', webFetch: 'Request to open {target}', webFetchFallback: 'Request to open a web page', mcpTool: 'Request to call {server}', channelMessage: 'Request to send a message in {channel}', subagentSpawn: 'Request to start an agent — {description}', subagentSpawnFallback: 'Request to start an agent', subagentSpawnParallel: 'Request to start {count} agent tasks — {names}', subagentMessage: 'Request to message an agent', agentConversation: 'Request to contact {name}', agentConversationFallback: 'Request to contact an agent', delegateTask: 'Request to start background task: {description}', delegateTaskFallback: 'Request to start a background task', taskStatus: 'Request to check background task progress', steerTask: 'Request to adjust a background task', cancelTask: 'Request to cancel a background task', todo: 'Request to update the to-do list', planUpdate: 'Request to update the plan', planRead: 'Request to view the plan', taskManager: 'Request to update tasks', skill: 'Request to use the {skill} skill', skillFallback: 'Request to use a skill', screenshot: 'Request to take a screenshot', askUser: 'Request to ask you a question', memoryStore: 'Request to save a memory', memoryDraft: 'Request to save a project-memory draft', memorySearch: 'Request to search memory', toolSearch: 'Request to look up available tools', fallbackNeutral: 'Request to run a tool operation', connectorFallbackAction: { queryStatus: 'Request to check connection status', queryCollections: 'Request to list available collections', queryItems: 'Request to query items', query: 'Request to query information', create: 'Request to create content', update: 'Request to update content', delete: 'Request to delete content' }, group: { explored: 'Request to inspect content {count} times', ran: 'Request to run {count} commands', searchedWeb: 'Request to search the web {count} times', mcp: 'Request to call tools {count} times', subagent: 'Request to dispatch {count} agent tasks', planned: 'Request to update tasks {count} times', skill: 'Request to use skills {count} times', used: 'Request to run {count} steps' },
    },
    running: {
      delegateSession: { target: '“{target}”', targetFallback: 'another conversation', delegate_existing: 'Sending the task to {target}', create_new: 'Creating a conversation and sending it the task', correct: 'Adjusting the delegation to {target}', stop: 'Stopping the delegation to {target}', resume: 'Resuming the delegation to {target}', unknown: 'Handling a cross-conversation delegation', reused: 'Already delivered; not sent again' },
      listSessionCandidates: 'Finding conversations for delegation',
      office: { excel: 'Exporting spreadsheet', docx: 'Creating a document', ppt: 'Creating a presentation', pdf: 'Creating a PDF', chart: 'Creating a chart', docEdit: 'Editing a document' },
      listDirWorking: 'Viewing the working folder', listDirHome: 'Viewing the home folder', fileStat: 'Checking file info for {target}', fileStatFallback: 'Checking file info',
      declared: { tmeetMeetingListUpcoming: 'Checking upcoming/in-progress meetings', tmeetMeetingListEnded: 'Checking meetings ended in the last 30 days', tmeetMeetingCreate: 'Creating a meeting', tmeetMeetingSearch: 'Searching meetings', tmeetRecordList: 'Checking Tencent Meeting recordings', tmeetRecordRead: 'Reading a Tencent Meeting transcript', feishuMinutesSearch: 'Searching Feishu Minutes', feishuMinutesRead: 'Reading a Feishu Minutes record', meetingRecords: 'Checking meeting records', listScheduledTasks: 'Checking scheduled tasks', viewSettings: 'Checking Neo settings', changeSetting: 'Changing a Neo setting', runCode: 'Running a script' },
      append: 'Appending to {target}', appendFallback: 'Appending to a file',
      read: 'Reading {target}', readFallback: 'Reading a file', write: 'Writing {target}', writeFallback: 'Writing a file', edit: 'Editing {target}', editFallback: 'Editing a file', bash: 'Running command {command}', bashFallback: 'Running a command', search: 'Searching for {query}', searchFallback: 'Searching content', listDir: 'Viewing the {target} directory', listDirFallback: 'Viewing a directory', webSearch: 'Searching the web for {query}', webSearchFallback: 'Searching the web', webFetch: 'Opening {target}', webFetchFallback: 'Opening a web page', mcpTool: 'Calling {server}', channelMessage: 'Sending a message in {channel}', subagentSpawn: 'Starting an agent — {description}', subagentSpawnFallback: 'Starting an agent', subagentSpawnParallel: 'Starting {count} agent tasks — {names}', subagentMessage: 'Messaging an agent', agentConversation: 'Talking to {name}', agentConversationFallback: 'Talking to an agent', delegateTask: 'Starting background task: {description}', delegateTaskFallback: 'Starting a background task', taskStatus: 'Checking background task progress', steerTask: 'Adjusting a background task', cancelTask: 'Cancelling a background task', todo: 'Updating the to-do list', planUpdate: 'Updating the plan', planRead: 'Viewing the plan', taskManager: 'Updating tasks', skill: 'Using the {skill} skill', skillFallback: 'Using a skill', screenshot: 'Taking a screenshot', askUser: 'Waiting for your answer', memoryStore: 'Saving a memory', memoryDraft: 'Saving a project-memory draft', memorySearch: 'Searching memory', toolSearch: 'Looking up available tools', fallbackNeutral: 'Running a tool operation', connectorFallbackAction: { queryStatus: 'Checking connection status', queryCollections: 'Listing available collections', queryItems: 'Querying items', query: 'Querying information', create: 'Creating content', update: 'Updating content', delete: 'Deleting content' }, group: { explored: 'Inspecting content {count} times', ran: 'Running {count} commands', searchedWeb: 'Searching the web {count} times', mcp: 'Calling tools {count} times', subagent: 'Dispatching {count} agent tasks', planned: 'Updating tasks {count} times', skill: 'Using skills {count} times', used: 'Running {count} steps' },
    },
    failed: {
      delegateSession: { target: '“{target}”', targetFallback: 'another conversation', delegate_existing: 'Could not send the task to {target}', create_new: 'Could not create a conversation and delegate the task', correct: 'Could not adjust the delegation to {target}', stop: 'Could not stop the delegation to {target}', resume: 'Could not resume the delegation to {target}', unknown: 'Could not handle the cross-conversation delegation', reused: 'Already delivered; not sent again' },
      listSessionCandidates: 'Could not find conversations for delegation',
      office: { excel: 'Could not export spreadsheet', docx: 'Could not create a document', ppt: 'Could not create a presentation', pdf: 'Could not create a PDF', chart: 'Could not create a chart', docEdit: 'Could not edit a document' },
      listDirWorking: 'Could not view the working folder', listDirHome: 'Could not view the home folder', fileStat: 'Could not check file info for {target}', fileStatFallback: 'Could not check file info',
      declared: { tmeetMeetingListUpcoming: 'Could not check upcoming/in-progress meetings', tmeetMeetingListEnded: 'Could not check meetings ended in the last 30 days', tmeetMeetingCreate: 'Could not create a meeting', tmeetMeetingSearch: 'Could not search meetings', tmeetRecordList: 'Could not check Tencent Meeting recordings', tmeetRecordRead: 'Could not read a Tencent Meeting transcript', feishuMinutesSearch: 'Could not search Feishu Minutes', feishuMinutesRead: 'Could not read a Feishu Minutes record', meetingRecords: 'Could not check meeting records', listScheduledTasks: 'Could not check scheduled tasks', viewSettings: 'Could not check Neo settings', changeSetting: 'Could not change a Neo setting', runCode: 'Could not run a script' },
      append: 'Could not append to {target}', appendFallback: 'Could not append to a file',
      read: 'Could not read {target}', readFallback: 'Could not read a file', write: 'Could not write {target}', writeFallback: 'Could not write a file', edit: 'Could not edit {target}', editFallback: 'Could not edit a file', bash: 'Could not run command {command}', bashFallback: 'Could not run a command', search: 'Could not search for {query}', searchFallback: 'Could not search content', listDir: 'Could not view the {target} directory', listDirFallback: 'Could not view a directory', webSearch: 'Could not search the web for {query}', webSearchFallback: 'Could not search the web', webFetch: 'Could not open {target}', webFetchFallback: 'Could not open a web page', mcpTool: 'Could not call {server}', channelMessage: 'Could not send a message in {channel}', subagentSpawn: 'Could not start an agent — {description}', subagentSpawnFallback: 'Could not start an agent', subagentSpawnParallel: 'Could not start {count} agent tasks — {names}', subagentMessage: 'Could not message an agent', agentConversation: 'Could not contact {name}', agentConversationFallback: 'Could not contact an agent', delegateTask: 'Could not start background task: {description}', delegateTaskFallback: 'Could not start a background task', taskStatus: 'Could not check background task progress', steerTask: 'Could not adjust a background task', cancelTask: 'Could not cancel a background task', todo: 'Could not update the to-do list', planUpdate: 'Could not update the plan', planRead: 'Could not view the plan', taskManager: 'Could not update tasks', skill: 'Could not use the {skill} skill', skillFallback: 'Could not use a skill', screenshot: 'Could not take a screenshot', askUser: 'Could not ask you a question', memoryStore: 'Could not save a memory', memoryDraft: 'Could not save a project-memory draft', memorySearch: 'Could not search memory', toolSearch: 'Could not look up available tools', fallbackNeutral: 'Could not run the tool operation', connectorFallbackAction: { queryStatus: 'Could not check connection status', queryCollections: 'Could not list available collections', queryItems: 'Could not query items', query: 'Could not query information', create: 'Could not create content', update: 'Could not update content', delete: 'Could not delete content' }, group: { explored: 'Could not inspect content {count} times', ran: 'Could not run {count} commands', searchedWeb: 'Could not search the web {count} times', mcp: 'Could not call tools {count} times', subagent: 'Could not dispatch {count} agent tasks', planned: 'Could not update tasks {count} times', skill: 'Could not use skills {count} times', used: 'Could not run {count} steps' },
    },
  },
  domainActions: {
    'pending-approval': { browser: { query: 'Request to inspect browser information', create: 'Request to create browser content', update: 'Request to update browser content', delete: 'Request to clear browser data', operate: 'Request to control the browser' }, computer: { query: 'Request to inspect computer state', create: 'Request to create computer content', update: 'Request to update computer content', delete: 'Request to clear computer content', operate: 'Request to control the computer' }, mcp: { query: 'Request to query information through {domain}', create: 'Request to create content through {domain}', update: 'Request to update content through {domain}', delete: 'Request to delete content through {domain}', operate: 'Request to call {domain}' }, tool: { query: 'Request to query tool information', create: 'Request to create content', update: 'Request to update content', delete: 'Request to delete content', operate: 'Request to run a tool operation' } },
    running: { browser: { query: 'Inspecting browser information', create: 'Creating browser content', update: 'Updating browser content', delete: 'Clearing browser data', operate: 'Controlling the browser' }, computer: { query: 'Inspecting computer state', create: 'Creating computer content', update: 'Updating computer content', delete: 'Clearing computer content', operate: 'Controlling the computer', operateNamed: 'Operating: {target}' }, mcp: { query: 'Querying information through {domain}', create: 'Creating content through {domain}', update: 'Updating content through {domain}', delete: 'Deleting content through {domain}', operate: 'Calling {domain}' }, tool: { query: 'Querying tool information', create: 'Creating content', update: 'Updating content', delete: 'Deleting content', operate: 'Running a tool operation' } },
    completed: { browser: { query: 'Inspected browser information', create: 'Created browser content', update: 'Updated browser content', delete: 'Cleared browser data', operate: 'Controlled the browser' }, computer: { query: 'Inspected computer state', create: 'Created computer content', update: 'Updated computer content', delete: 'Cleared computer content', operate: 'Controlled the computer' }, mcp: { query: 'Queried information through {domain}', create: 'Created content through {domain}', update: 'Updated content through {domain}', delete: 'Deleted content through {domain}', operate: 'Called {domain}' }, tool: { query: 'Queried tool information', create: 'Created content', update: 'Updated content', delete: 'Deleted content', operate: 'Ran a tool operation' } },
    failed: { browser: { query: 'Could not inspect browser information', create: 'Could not create browser content', update: 'Could not update browser content', delete: 'Could not clear browser data', operate: 'Could not control the browser' }, computer: { query: 'Could not inspect computer state', create: 'Could not create computer content', update: 'Could not update computer content', delete: 'Could not clear computer content', operate: 'Could not control the computer' }, mcp: { query: 'Could not query information through {domain}', create: 'Could not create content through {domain}', update: 'Could not update content through {domain}', delete: 'Could not delete content through {domain}', operate: 'Could not call {domain}' }, tool: { query: 'Could not query tool information', create: 'Could not create content', update: 'Could not update content', delete: 'Could not delete content', operate: 'Could not run the tool operation' } },
  },
  intentWrap: { 'pending-approval': 'Request to {action}', running: '{action} in progress', failed: 'Could not {action}' },
  pendingApprovalStatus: 'Approval needed',
  failureCode: 'Error code {code}',
  failureReasonMissing: 'No failure summary is available; expand the details to inspect the record',
  notRunPrefix: 'Not run',
  cancelledWhileAwaitingApproval: 'This step was cancelled while it waited for your approval',
  handedOffStep: 'Handed to a background task',
  helperOutcome: {
    done: '{name} done',
    notDone: '{name} not done — {reason}',
    notDoneTitle: '{name} not done',
    separator: '; ',
    stepCapReason: '{name} reached its step limit and stopped',
    stepCapReasonBare: 'reached its step limit and stopped',
    stepCapNextStep: 'In this chat, tell me which remaining part to do first.',
    sentenceSeparator: '. ',
  },
  skippedCommands: { one: 'A command did not run', other: '{count} commands did not run' },
  skippedCount: { one: '{count} not run', other: '{count} not run' },
  rawFailureCodes: {
    ENOENT: 'Could not find that file or folder; check the path',
    INVALID_ARGS: 'This step was set up incompletely; Neo will adjust and try again',
    FS_ERROR: 'Reading or writing the file failed; make sure it is not in use and you have access',
    COMMAND_FAILED: 'The command failed to run; expand to see its output',
    MAIL_RECIPIENT_REQUIRED: 'The recipient’s email address is missing; Neo will ask you for it',
  },
  rawFailureCodeFallback: 'This step did not succeed; expand for details',
  connectorFailureCodes: {
    awaiting_permission: {
      mail: permissionWaitCopy('Waiting for you to allow Mail', permissionWaitEn),
      reminders: permissionWaitCopy('Waiting for you to allow Reminders', permissionWaitEn),
      calendar: permissionWaitCopy('Waiting for you to allow access', permissionWaitEn),
      default: permissionWaitCopy('Waiting for you to allow access', permissionWaitEn),
    },
    not_authorized: {
      mail: {
        summary: 'Mail is not authorized',
        detail: 'Allow Neo to control Mail in System Settings > Privacy & Security > Automation, then try again.',
        folded: 'Mail is not authorized: allow Neo to control Mail in System Settings > Privacy & Security > Automation, then try again.',
      },
      calendar: {
        summary: 'Calendar is not authorized',
        detail: 'Allow Neo to access Calendar in System Settings > Privacy & Security > Calendars, then try again.',
        folded: 'Calendar is not authorized: allow Neo to access Calendar in System Settings > Privacy & Security > Calendars, then try again.',
      },
      reminders: {
        summary: 'Reminders is not authorized',
        detail: 'Allow Neo to control Reminders in System Settings > Privacy & Security > Automation, then try again.',
        folded: 'Reminders is not authorized: allow Neo to control Reminders in System Settings > Privacy & Security > Automation, then try again.',
      },
      default: {
        summary: 'App access is not authorized',
        detail: 'Allow Neo to access the app in System Settings > Privacy & Security > Automation, then try again.',
        folded: 'App access is not authorized: allow Neo to access the app in System Settings > Privacy & Security > Automation, then try again.',
      },
    },
    not_found: {
      mail: {
        summary: 'Mailbox or account not found',
        detail: 'Check that the account and mailbox exist in Mail, then try again.',
        folded: 'Mailbox or account not found: check that the account and mailbox exist in Mail, then try again.',
      },
      calendar: {
        summary: 'Calendar or event not found',
        detail: 'Check that the calendar and event exist in Calendar, then try again.',
        folded: 'Calendar or event not found: check that the calendar and event exist in Calendar, then try again.',
      },
      reminders: {
        summary: 'Reminder list or reminder not found',
        detail: 'Check that the list exists in Reminders, then try again.',
        folded: 'Reminder list or reminder not found: check that the list exists in Reminders, then try again.',
      },
      default: {
        summary: 'Account or list not found',
        detail: 'Check that it exists in the app, then try again.',
        folded: 'Account or list not found: check that it exists in the app, then try again.',
      },
    },
  },
  delegationRejectionCodes: {
    target_unavailable: 'Neo could not find the chat to hand this to, so nothing was handed over. Check that it still exists and try again.',
    not_delegatable: 'That chat cannot take a hand-off right now, so nothing was handed over. Pick a different chat and try again.',
    self_route: 'A task cannot be handed to the chat it came from, so nothing was handed over. Name a different chat.',
    candidate_set_stale: 'The list of chats you could hand over to has changed, so nothing was handed over. Say which chat you mean again.',
    idempotency_conflict: 'This hand-off collided with the one you just sent to the same chat, so this one was not handed over; the earlier one is unaffected. Say this item again and Neo will hand it over as a new one.',
    workspace_boundary: 'That chat works in a folder outside what is allowed here, so nothing was handed over.',
    write_conflict: 'That chat is already changing the same files, so nothing was handed over to avoid a clash. Try again once it finishes.',
    unauthorized_workspace: 'You have not allowed access to the folder that chat works in, so nothing was handed over.',
    target_busy: 'That chat is busy with another task, so nothing was handed over. Try again when it is free.',
    target_permission_mode: 'That chat is in a permission mode that cannot take hand-offs, so nothing was handed over.',
    untrusted_workspace: 'The folder that chat works in is not trusted yet, so nothing was handed over. Trust the folder first, then try again.',
    ambiguous: 'Neo could not tell which chat you meant, so nothing was handed over. Name the chat and try again.',
    invalid_call: 'Neo could not send this hand-off, so nothing was handed over. Try again in a moment.',
  },
  delegationRejectionFallback: 'This hand-off did not go through, so nothing was handed over. Try again in a moment, or expand for details.',
  parkedClosure: {
    expiredAfterRestart24h: 'This step waited for your confirmation for over 24 hours, so it was voided automatically and did not run.',
    workingDirectoryUnavailable: "This conversation has no working directory, so it can't be run safely after a restart. It did not run.",
    runEndedAfterRestart: 'The run this step belonged to has already ended, so it did not run; you will be asked again the next time it triggers.',
    argsUnavailable: 'After the app restarted, the full details of this step could not be found, so it was not run for safety.',
  },
  agentFailureReasons: {
    timeout: 'This task exceeded its time limit',
    'permission-denied': 'The required permission was not granted',
    unknown: 'The cause of the failure is not yet known',
  },
  failureCodes: {
    'worktree-create-failed': 'Could not prepare the workspace for this task',
    'gateway-timeout': 'The service did not respond in time',
    'tool-unavailable': 'The required capability is unavailable',
    'blocked-by-parent-role': 'This step is not allowed for the current role',
    'invalid-arguments': 'The wait time the assistant set exceeds the allowed limit and must be shortened.',
    'budget-exhausted': 'This task used up its budget',
    'step-cap-reached': 'This task reached its step limit and stopped',
    'parent-gone': 'The parent task has already ended',
    'cancelled-by-user': 'Cancelled as requested',
    'cancelled-by-parent': 'The parent task cancelled this step',
    'dependency-failed': 'A required earlier step did not finish',
    'dependency-missing': 'A required earlier step is missing',
    'workflow-stage-failed': 'This stage did not finish',
    'model-error': 'The model did not return a usable result',
    [SANDBOX_APPROVED_RM_STILL_DENIED_FAILURE_CODE]: 'You approved deleting this file, but the sandbox still blocked it. Delete it manually in Finder, or move it into the working folder and try again',
  },
};
