// ============================================================================
// toolUserLabel —— 工具名 → 用户语义名（N-FIX-UI-RAW-TOOL-NAMES-EXPOSED）
//
// host 通知、停车收件箱等「不经 renderer i18n」的面向用户文案共用这一处，
// 不再把 Bash / mail_send 之类的内部工具名原样拼进标题或正文。
// 原始命令只放在审批卡的可展开详情里，通知只说动作。
// ============================================================================

import { scheduledTaskLabels } from '../i18n/scheduledTasks';
import { APPROVAL_NOTIFICATION_TEXT, type ApprovalNotificationContext } from '../i18n/approvalNotification';
import { WAITING_ON_USER_LABELS } from '../i18n/waitingOnUserLabels';
import { findConnectorToolMetadata, isMcpToolName } from '../contract/workbenchTools';
import { catalogConnectorToolPhrase } from './catalogConnectorToolLabel';

const TOOL_USER_LABELS: Record<string, string> = {
  bash: '运行命令',
  write: '写入文件',
  writefile: '写入文件',
  append: '追加到文件',
  edit: '编辑文件',
  editfile: '编辑文件',
  multiedit: '编辑文件',
  notebookedit: '编辑笔记本',
  docedit: '编辑文档',
  excelgenerate: '导出表格',
  docxgenerate: '生成文档',
  read: '读取文件',
  readfile: '读取文件',
  listdirectory: '查看目录',
  ls: '查看目录',
  glob: '查找文件',
  grep: '搜索内容',
  webfetch: '网页抓取',
  websearch: '联网搜索',
  httprequest: '网络请求',
  memorysearch: '记忆检索',
  libraryadd: '放入资料库',
  browseraction: '浏览器操作',
  browser: '浏览器操作',
  browsernavigate: '打开网页',
  computeruse: '电脑操作',
  terminalwrite: '向终端输入',
  processwrite: '向终端输入',
  processsubmit: '向终端输入',
  process: '管理终端进程',
  agentspawn: '启动助手',
  askuserquestion: '询问用户',
  excelautomate: '处理表格',
  explore: '查看项目内容',
  externalsearch: '搜索外部资料',
  mcpunified: '使用外部工具',
  memorywrite: '保存到记忆',
  pdfautomate: '处理 PDF',
  plan: '管理计划',
  planmode: '切换规划模式',
  proposecanvasops: '建议修改画布',
  proposeprojectmemory: '保存记忆草稿',
  proposeslidesops: '建议修改幻灯片',
  proposevideoops: '建议修改视频',
  requestdesignautonomy: '请求自主设计权限',
  skillcreate: '创建技能',
  proposeskill: '起草技能',
  task: '交给助手处理',
  taskmanager: '管理任务',
  academicsearch: '搜索学术资料',
  agentmessage: '给助手发消息',
  canceltask: '取消任务',
  chartgenerate: '生成图表',
  closeagent: '关闭助手',
  confirmaction: '请求操作确认',
  decide: '批量评估',
  delegatesession: '转交会话',
  delegatetask: '转交任务',
  enterplanmode: '开始规划',
  exitplanmode: '提交计划供确认',
  findingswrite: '记录发现',
  gitcommit: '保存代码版本',
  gitdiff: '查看代码改动',
  gitworktree: '管理独立代码副本',
  githubpr: '处理 GitHub 合并请求',
  imageanalyze: '分析图片',
  imagegenerate: '生成图片',
  jira: '管理工单',
  killshell: '停止后台命令',
  mcp: '调用外部工具',
  memoryamend: '修改记忆',
  mermaidexport: '导出示意图',
  pdfcompress: '压缩 PDF',
  pdfgenerate: '生成 PDF',
  planupdate: '更新计划',
  pptedit: '编辑演示文稿',
  pptgenerate: '生成演示文稿',
  proposerole: '建议专家设置',
  proposeteamrecipe: '建议团队配置',
  qrcodegenerate: '生成二维码',
  replytoevent: '回复事件',
  requestdirectory: '请求访问文件夹',
  screenshotpage: '截取网页内容',
  sendinput: '给助手发送指令',
  setroleproactivity: '调整专家主动工作设置',
  listscheduledtasks: scheduledTaskLabels.zh.view,
  viewsettings: '查看设置',
  changesetting: '修改设置',
  sleepuntil: '定时恢复工作',
  spacecreate: '创建空间',
  spawnagent: '启动协作助手',
  steertask: '调整任务方向',
  taskcreate: '新建任务',
  taskupdate: '更新任务',
  teammate: '管理协作助手',
  twitterfetch: '读取 X 帖子',
  visualedit: '调整页面外观',
  wakeon: '设置唤醒条件',
  wakeonevent: '设置事件触发恢复',
  workflow: '运行工作流',
  workfloworchestrate: '协调工作流程',
  xlwingsexecute: '处理 Excel 表格',
  youtubetranscript: '读取 YouTube 字幕',
};

const TOOL_USER_LABELS_EN: Record<string, string> = {
  listscheduledtasks: scheduledTaskLabels.en.view,
  viewsettings: 'View settings', changesetting: 'Change a setting',
  bash: 'Run command', write: 'Write file', writefile: 'Write file', edit: 'Edit file', editfile: 'Edit file',
  append: 'Append to file', multiedit: 'Edit file', notebookedit: 'Edit notebook',
  listdirectory: 'View directory', ls: 'View directory',
  docedit: 'Edit document', excelgenerate: 'Export spreadsheet', docxgenerate: 'Create document',
  read: 'Read file', readfile: 'Read file', glob: 'Find files', grep: 'Search contents',
  webfetch: 'Web fetch', websearch: 'Web search', memorysearch: 'Memory search', libraryadd: 'Add to Library',
  httprequest: 'Network request',
  browseraction: 'Browser action', browser: 'Browser action', browsernavigate: 'Open a web page', computeruse: 'Computer action',
  terminalwrite: 'Type into terminal', processwrite: 'Type into terminal',
  processsubmit: 'Type into terminal', process: 'Manage terminal processes',
  agentspawn: 'Start an assistant',
  askuserquestion: 'Ask a question',
  excelautomate: 'Work on a spreadsheet',
  explore: 'Inspect the project',
  externalsearch: 'Search external sources',
  mcpunified: 'Use an external tool',
  memorywrite: 'Save to memory',
  pdfautomate: 'Work on a PDF',
  plan: 'Organize task steps',
  planmode: 'Change planning mode',
  proposecanvasops: 'Suggest canvas changes',
  proposeprojectmemory: 'Save memory draft',
  proposeslidesops: 'Suggest slide changes',
  proposevideoops: 'Suggest video changes',
  requestdesignautonomy: 'Request permission to make design decisions',
  skillcreate: 'Create a skill',
  proposeskill: 'Draft a skill',
  task: 'Assign work to an assistant',
  taskmanager: 'Manage tasks',
  academicsearch: 'Search academic sources',
  agentmessage: 'Message an assistant',
  canceltask: 'Cancel a task',
  chartgenerate: 'Create a chart',
  closeagent: 'Close an assistant',
  confirmaction: 'Ask for confirmation',
  decide: 'Evaluate items in a batch',
  delegatesession: 'Hand off the conversation',
  delegatetask: 'Hand off a task',
  enterplanmode: 'Start planning',
  exitplanmode: 'Submit the plan for approval',
  findingswrite: 'Record findings',
  gitcommit: 'Save a code revision',
  gitdiff: 'View code changes',
  gitworktree: 'Manage separate copies of the code',
  githubpr: 'Work with GitHub pull requests',
  imageanalyze: 'Analyze an image',
  imagegenerate: 'Generate an image',
  jira: 'Manage tracked issues',
  killshell: 'Stop a background command',
  mcp: 'Call an external tool',
  memoryamend: 'Edit a memory',
  mermaidexport: 'Export a diagram',
  pdfcompress: 'Compress a PDF',
  pdfgenerate: 'Create a PDF',
  planupdate: 'Update the plan',
  pptedit: 'Edit a presentation',
  pptgenerate: 'Create a presentation',
  proposerole: 'Suggest expert settings',
  proposeteamrecipe: 'Suggest a team setup',
  qrcodegenerate: 'Create a QR code',
  replytoevent: 'Reply to an event',
  requestdirectory: 'Request folder access',
  screenshotpage: 'Take a page screenshot',
  sendinput: 'Send instructions to an assistant',
  setroleproactivity: 'Change when the expert works proactively',
  sleepuntil: 'Schedule when work resumes',
  spacecreate: 'Create a space',
  spawnagent: 'Start a collaborating assistant',
  steertask: 'Redirect a task',
  taskcreate: 'Create a task',
  taskupdate: 'Update a task',
  teammate: 'Manage collaborating assistants',
  twitterfetch: 'Read posts from X',
  visualedit: 'Edit the page appearance',
  wakeon: 'Set when to resume work',
  wakeonevent: 'Resume work when an event occurs',
  workflow: 'Run a series of steps',
  workfloworchestrate: 'Coordinate a workflow',
  xlwingsexecute: 'Work on a spreadsheet in Excel',
  youtubetranscript: 'Read YouTube captions',
};

/** 用户看得懂的动作名；连接器工具返回连接器名（邮件/日历…），未知工具返回「操作」而不是原名。 */
export function toolUserLabel(toolName?: string, language: 'zh' | 'en' = 'zh'): string {
  return resolveToolUserLabel(toolName, language) ?? (language === 'en' ? 'Action' : '操作');
}

/** A label suitable for naming an action in approval copy, if one is known. */
export function resolveToolUserLabel(toolName: string | undefined, language: 'zh' | 'en'): string | undefined {
  const en = language === 'en';
  const name = (toolName ?? '').trim();
  if (!name || name === '操作') return undefined;
  if (/[\u4e00-\u9fff]/.test(name)) return name; // 已经是中文展示名
  const connector = findConnectorToolMetadata(name);
  if (connector) {
    if (en) return connector.action?.en ? `${connector.connectorNameEn}: ${connector.action.en}` : connector.connectorNameEn;
    return connector.action?.zh ? `${connector.connectorName}：${connector.action.zh}` : connector.connectorName;
  }
  const catalog = catalogConnectorToolPhrase(name, language);
  if (catalog) return catalog;
  if (isMcpToolName(name)) return en ? 'External tool' : '外部工具';
  const key = name.toLowerCase().replace(/[-_\s]/g, '');
  const labels = en ? TOOL_USER_LABELS_EN : TOOL_USER_LABELS;
  return Object.hasOwn(labels, key) ? labels[key] : undefined;
}

/** Approval copy for host banners; only localized actions, never commands or tool ids. */
export function permissionNotice(
  toolName: string | undefined,
  language: 'zh' | 'en',
  context: ApprovalNotificationContext = 'approval',
  sessionTitle?: string,
): { title: string; body: string } {
  const copy = APPROVAL_NOTIFICATION_TEXT[language];
  // Keep Chinese titles with product names, but avoid appending an English chat title to a Chinese banner.
  const omitEnglishTitle = language === 'zh' && !!sessionTitle
    && /\p{Script=Latin}/u.test(sessionTitle)
    && !/\p{Script=Han}/u.test(sessionTitle);
  const title = sessionTitle && !omitEnglishTitle ? copy.namedTitle(sessionTitle) : copy.title;
  const label = resolveToolUserLabel(toolName, language);
  const body = label
    ? WAITING_ON_USER_LABELS[language].approvalWithLabel.replace('{label}', () => label)
    : copy.noTool;
  return { title, body: body + copy[context] };
}
