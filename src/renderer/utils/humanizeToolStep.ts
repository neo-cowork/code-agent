import { isInternalMemoryPath } from './internalMemoryPath';
import { cloudBudgetBlockSchema } from '@shared/ipc/schemas/cloudQueue';
import { EXCEL_READ_ACTIONS, EXCEL_WRITE_ACTIONS } from '@shared/constants/excelActions';
import { ASK_USER_QUESTION_TOOL_NAMES } from '@shared/constants/tools';
import { describeHelperOutcomes, type HelperOutcome } from './helperOutcomeCopy';
import { bashCommandNames } from './bashCommandNames';
import { skillDisplayName } from './skillDisplayName';
import { catalogConnectorToolPhrase } from '@shared/utils/catalogConnectorToolLabel';
import { humanizeInternalText } from '@shared/humanizeInternalText';
import { fileGlobStepLabel } from './fileGlobStepLabel';
import { isHtmlMarkupSearch } from './htmlPreviewSearch';
import { spawnLabel } from './agentRoleLabel';
import { SELF_WAKE_TOOL_NAMES, selfWakeStepSentence } from './selfWakeCopy';
import { toolStepPhraseZh } from '../i18n/toolStepPhraseCopy';
import { storedDescriptionUsableInUi } from './storedToolDescriptionLanguage';
// ============================================================================
// humanizeToolStep — 把工具调用（工具名 + 参数）合成一句人话步骤文案
// 消费方：ToolStepGroup 的步骤行主文案 + ToolHeader。原工具名/参数继续留在展开详情
// 次级小字里，本模块管折叠态那一行给非程序员用户看的话。
// ============================================================================

import { isSemanticToolUIEnabled } from './featureFlags';
import { formatDisplayPath, literalStepTargets } from './displayPath';
import type { Translations } from '../i18n';
import type { OfficeToolKind } from '../i18n/toolStepVerbs';
import type { ToolCallTargetContext, ToolStepLabelKey, ToolStepStatus } from '@shared/contract';
import type { Task } from '@shared/contract/backgroundTask';
import { getHumanToolLabel } from './toolHumanLabel';
import { isComputerUseMcpServer, parseMcpToolName, shouldHideMcpServerSlug } from './mcpServerLabel';
import {
  extractWorkbenchReferenceFromToolCall,
  findConnectorToolMetadata,
} from '@shared/contract/workbenchTools';

const ARG_PREVIEW_MAX = 80;
const ANCHORED_PATH_RE = /^(?:[\\/]|[a-z]:[\\/]|~[\\/])/i;

function takePreview(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (trimmed.length <= ARG_PREVIEW_MAX) return trimmed;
  return trimmed.slice(0, ARG_PREVIEW_MAX) + '…';
}

/** 路径专用：不走 takePreview 尾部截断，交给 formatDisplayPath 做中段省略 */
function firstPath(args: Record<string, unknown>, keys: string[], display?: 'basename' | 'absolute-basename'): string {
  for (const key of keys) {
    const value = args[key];
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    // 清理偶发的参数串扰（file_path 后带 offset/limit）
    const cleaned = trimmed.includes(' offset=') || trimmed.includes(' limit=')
      ? trimmed.split(' ')[0]
      : trimmed;
    const basenameOnly = display === 'basename' || (display === 'absolute-basename' && ANCHORED_PATH_RE.test(cleaned));
    return formatDisplayPath(basenameOnly ? cleaned.split(/[\\/]/).filter(Boolean).pop() ?? '' : cleaned);
  }
  return '';
}

function firstString(args: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const preview = takePreview(args[key]);
    if (preview) return preview;
  }
  return '';
}

/**
 * 从工具参数里取完整文件路径（未做展示截断），供点击打开预览。
 * 读/写/编类工具共用。
 */
export function getToolFilePath(
  name: string,
  args: Record<string, unknown> | undefined,
): string | null {
  if (!args) return null;
  const category = classifyToolName(name);
  if (category !== 'read' && category !== 'write' && category !== 'edit' && category !== 'listDir') {
    return null;
  }
  for (const key of ['file_path', 'path']) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) {
      const trimmed = value.trim();
      return trimmed.includes(' offset=') || trimmed.includes(' limit=')
        ? trimmed.split(' ')[0]
        : trimmed;
    }
  }
  return null;
}

export function memoryActionForTool(name: string, args: Record<string, unknown> | undefined) {
  if (name === 'MemoryRead') return 'read';
  if (name === 'MemoryWrite') return args?.action === 'delete' ? 'delete' : 'store';
  const category = classifyToolName(name);
  if (!['read', 'write', 'edit', 'append'].includes(category)) return null;
  const path = category === 'append' ? args?.file_path ?? args?.path : getToolFilePath(name, args);
  if (typeof path !== 'string' || !isInternalMemoryPath(path)) return null;
  return category === 'read' ? 'read' : 'store';
}

/**
 * 未声明工具写盘披露（undeclared-tool:<name>）的展示名：mcp__server__tool →
 * 「server / tool」，解不动（无 server/tool 段、非 mcp 前缀）原样展示。
 * 消费方：RewindPanel 与 TraceNodeRenderer 的回退披露行（turnCheckoutNoteUndeclaredTool）。
 */
export function undeclaredToolDisplayName(name: string): string {
  const parsed = parseMcpToolName(name);
  return parsed && parsed.tool !== '' ? `${parsed.server} / ${parsed.tool}` : name;
}

// 已知即时通讯类 MCP server：命中 + 工具名带 message/im/send 关键字才判定为"发消息"这一更
// 具体的人话，其余 MCP 调用一律走通用"调用了 X 的 Y"。
// ponytail: 名字启发式而非精确 schema 判定；新增即时通讯类 MCP server 需要在这里补一条。
const MESSAGING_MCP_SERVERS = new Set(['lark', 'feishu', 'slack', 'telegram']);

function isMessagingMcpTool(server: string, tool: string): boolean {
  if (!MESSAGING_MCP_SERVERS.has(server)) return false;
  return /message|_im_|^im_|send/i.test(tool);
}

type ToolCategory =
  | 'read' | 'write' | 'append' | 'edit' | 'bash' | 'search' | 'listDir' | 'office' | 'fileStat'
  | 'webSearch' | 'webFetch' | 'mcpChannel' | 'mcp'
  | 'subagentSpawn' | 'subagentMessage' | 'agentConversation' | 'todo' | 'planUpdate' | 'planRead'
  | 'delegateSession' | 'listSessionCandidates' | 'delegateTask' | 'taskStatus' | 'steerTask' | 'cancelTask'
  | 'taskManager' | 'skill' | 'skillDraft' | 'screenshot' | 'computerUse' | 'browserAction'
  | 'askUser' | 'memoryStore' | 'memoryDraft' | 'memorySearch' | 'toolSearch' | 'unknown';

const READ_TOOLS = new Set(['Read', 'read_file', 'read_pdf', 'read_xlsx', 'ReadDocument']);
const WRITE_TOOLS = new Set(['Write', 'write_file']);
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'edit_file', 'NotebookEdit', 'notebook_edit']);
// terminal_write 归 bash 档：它就是「往终端敲了一条命令」，聊天里必须显示敲了什么
// （本批「注入对用户可见」红线在会话侧的那一半）。只读的 terminal_read/list/wait
// 不并进来——它们不是「运行了命令」，混进 ran 桶会谎报动作。
const BASH_TOOLS = new Set(['Bash', 'bash', 'Process', 'code_execute', 'terminal_write']);
const SEARCH_TOOLS = new Set(['Grep', 'Glob', 'grep', 'glob', 'academic_search', 'ocr_search']);
// ListDirectory 是 schema 注册名（modules/file/listDirectory.schema.ts）；LS/list_directory 是历史名。
const LISTDIR_TOOLS = new Set(['LS', 'list_directory', 'ListDirectory']);
// Office 文档工具（生成/编辑表格、文档、演示稿、PDF、图表）：步骤行按文档种类给专句，
// 有输出/目标路径时带文件名（见 buildToolStep 的 office 分支）。词表在 toolStepVerbs 的 office 表。
const OFFICE_TOOLS: Record<string, OfficeToolKind> = {
  excel_generate: 'excel',
  docx_generate: 'docx',
  ppt_generate: 'ppt',
  pdf_generate: 'pdf',
  chart_generate: 'chart',
  DocEdit: 'docEdit',
};
const WEBSEARCH_TOOLS = new Set(['WebSearch']);
const WEBFETCH_TOOLS = new Set(['WebFetch', 'web_fetch', 'http_request', 'screenshot_page', 'twitter_fetch', 'youtube_transcript']);
const SUBAGENT_SPAWN_TOOLS = new Set(['spawn_agent', 'AgentSpawn', 'Task', 'Explore']);
const AGENT_CONVERSATION_TOOLS = new Set(['teammate', 'agent_message', 'send_input', 'send_message']);
const SUBAGENT_MESSAGE_TOOLS = new Set(['wait_agent', 'close_agent']);
const DELEGATE_TASK_TOOLS = new Set(['delegate_task']);
const TASK_STATUS_TOOLS = new Set(['task_status']);
const STEER_TASK_TOOLS = new Set(['steer_task']);
const CANCEL_TASK_TOOLS = new Set(['cancel_task']);
const TODO_TOOLS = new Set(['todo_write']);
const PLAN_UPDATE_TOOLS = new Set(['plan_update', 'Plan', 'PlanMode']);
const PLAN_READ_TOOLS = new Set(['plan_read']);
// TaskManager：会话任务清单统一入口（create/list/update/replace/patch）
const TASK_MANAGER_TOOLS = new Set(['TaskManager']);
// Skill 工具 schema 名是 PascalCase `Skill`；历史小写也认
const SKILL_TOOLS = new Set(['skill', 'Skill']);
const SCREENSHOT_TOOLS = new Set(['screenshot']);
const COMPUTER_TOOLS = new Set(['computer_use']);
const BROWSER_TOOLS = new Set(['browser_action']);
const ASK_USER_TOOLS = new Set<string>(ASK_USER_QUESTION_TOOL_NAMES);
const MEMORY_STORE_TOOLS = new Set(['memory_store']);
const MEMORY_SEARCH_TOOLS = new Set(['memory_search']);
// ToolSearch：工具目录检索，对用户零意义的纯内部动作，不进主流聚合行
const TOOL_SEARCH_TOOLS = new Set(['ToolSearch', 'tool_search']);



/** 带入参的分类：ExcelAutomate / Blob 按 action 落到既有或专属步骤；其余沿用按工具名分类。 */
export function classifyToolCall(name: string, args: Record<string, unknown> | undefined): ToolCategory {
  if (name === 'ExcelAutomate') {
    const action = args?.action;
    if (typeof action === 'string' && EXCEL_READ_ACTIONS.has(action)) return 'read';
    if (typeof action === 'string' && EXCEL_WRITE_ACTIONS.has(action)) return 'write';
  }
  // Blob 是文件查看族：stat 只看元信息（大小/时间/hash，不读内容），落专属「文件信息」句；
  // read_text/read_base64 是读内容，与 Read 同句。缺 action 的形状按读取兜（schema 本要求必填）。
  if (name === 'Blob') return args?.action === 'stat' ? 'fileStat' : 'read';
  return classifyToolName(name);
}

/** The background task a handed-off call went to: only its outcome and recorded outputs matter here. */
type HandoffTaskOutcome = Pick<Task, 'status' | 'outputRefs'>;

/** ExcelAutomate 的步骤只显示文件名（不露完整路径）；generate 用 output_path。 */
function excelFileName(args: Record<string, unknown>): string {
  const raw = (args.action === 'generate' ? [args.output_path] : [args.file_path]).find((v): v is string => typeof v === 'string' && v.trim() !== '');
  return raw?.trim().split(/[\\/]/).filter(Boolean).pop() ?? '';
}

/** Office 工具的文件名（basename，不露完整路径）：generate 系用 output_path，DocEdit 用 file_path。 */
function officeFileName(args: Record<string, unknown>): string {
  const raw = [args.output_path, args.file_path, args.path].find((v): v is string => typeof v === 'string' && v.trim() !== '');
  return raw?.trim().split(/[\\/]/).filter(Boolean).pop() ?? '';
}

export function classifyToolName(name: string): ToolCategory {
  if (READ_TOOLS.has(name)) return 'read';
  if (WRITE_TOOLS.has(name)) return 'write';
  if (name === 'Append') return 'append';
  if (EDIT_TOOLS.has(name)) return 'edit';
  if (BASH_TOOLS.has(name)) return 'bash';
  if (SEARCH_TOOLS.has(name)) return 'search';
  if (LISTDIR_TOOLS.has(name)) return 'listDir';
  if (OFFICE_TOOLS[name]) return 'office';
  if (WEBSEARCH_TOOLS.has(name)) return 'webSearch';
  if (WEBFETCH_TOOLS.has(name)) return 'webFetch';
  if (SUBAGENT_SPAWN_TOOLS.has(name)) return 'subagentSpawn';
  if (AGENT_CONVERSATION_TOOLS.has(name)) return 'agentConversation';
  if (SUBAGENT_MESSAGE_TOOLS.has(name)) return 'subagentMessage';
  if (name === 'delegate_session') return 'delegateSession';
  if (name === 'list_session_candidates') return 'listSessionCandidates';
  if (DELEGATE_TASK_TOOLS.has(name)) return 'delegateTask';
  if (TASK_STATUS_TOOLS.has(name)) return 'taskStatus';
  if (STEER_TASK_TOOLS.has(name)) return 'steerTask';
  if (CANCEL_TASK_TOOLS.has(name)) return 'cancelTask';
  if (TODO_TOOLS.has(name)) return 'todo';
  if (PLAN_UPDATE_TOOLS.has(name)) return 'planUpdate';
  if (PLAN_READ_TOOLS.has(name)) return 'planRead';
  if (TASK_MANAGER_TOOLS.has(name)) return 'taskManager';
  if (SKILL_TOOLS.has(name)) return 'skill';
  if (name === 'propose_skill') return 'skillDraft';
  if (SCREENSHOT_TOOLS.has(name)) return 'screenshot';
  if (COMPUTER_TOOLS.has(name)) return 'computerUse';
  if (BROWSER_TOOLS.has(name)) return 'browserAction';
  if (ASK_USER_TOOLS.has(name)) return 'askUser';
  if (name === 'ProposeProjectMemory') return 'memoryDraft';
  if (MEMORY_STORE_TOOLS.has(name)) return 'memoryStore';
  if (MEMORY_SEARCH_TOOLS.has(name)) return 'memorySearch';
  if (TOOL_SEARCH_TOOLS.has(name)) return 'toolSearch';
  const mcp = parseMcpToolName(name);
  if (mcp) return isMessagingMcpTool(mcp.server, mcp.tool) ? 'mcpChannel' : 'mcp';
  return 'unknown';
}

/**
 * 纯内部动作：不出现在用户可见主流聚合行（可进展开明细次级小字）。
 * 口径对齐「Bash/Read 执行流水不进上下文」——对用户零意义的运行时动作。
 */
export function isInternalStreamTool(name: string): boolean {
  return name === 'attempt_completion' || classifyToolName(name) === 'toolSearch';
}

/**
 * 展开明细次级小字：原始工具名（仅在展开态露出，不进主行）。
 */
export function toolNameForDetail(name: string): string {
  return name;
}

/**
 * cua-driver / browser_action 类"动作型"工具的人话：{verb} {action} {target}。
 * 沿用既有格式（tests/renderer/utils/toolStepGrouping.browserComputer.test.ts 钉死的输出）。
 */
type GenericActionKind = 'query' | 'create' | 'update' | 'delete' | 'operate';
type GenericActionDomain = 'browser' | 'computer' | 'mcp' | 'tool';

function classifyGenericAction(value: string, domain: GenericActionDomain): GenericActionKind {
  const normalized = value.trim().toLowerCase();
  if (/(?:^|_)(?:list|get|read|search|query|check|inspect|observe|find)(?:_|$)/u.test(normalized)) return 'query';
  if (/(?:^|_)(?:create|add|new|insert|send|post|write)(?:_|$)/u.test(normalized)) return 'create';
  if (/(?:^|_)(?:update|edit|set|change|rename|move)(?:_|$)/u.test(normalized)) return 'update';
  if (/(?:^|_)(?:clear|delete|remove|kill|drop)(?:_|$)/u.test(normalized) || ((domain === 'browser' || domain === 'computer') && /(?:^|_)close(?:_|$)/u.test(normalized))) return 'delete';
  return 'operate';
}

function inferGenericActionDomain(name: string): GenericActionDomain {
  const normalized = name.toLowerCase();
  if (/browser|web|cookie|tab|page/u.test(normalized)) return 'browser';
  if (/computer|desktop|window|screen|cursor|keyboard/u.test(normalized)) return 'computer';
  return 'tool';
}

function lastComputerApp(args: Record<string, unknown> | undefined): string {
  if (!args) return '';
  const names: string[] = [];
  const own = takePreview(args.targetApp);
  if (own) names.push(own);
  if (Array.isArray(args.actions)) {
    for (const sub of args.actions) {
      if (!sub || typeof sub !== 'object') continue;
      const name = takePreview((sub as { targetApp?: unknown }).targetApp);
      if (name) names.push(name);
    }
  }
  return names.length > 0 ? names[names.length - 1] : '';
}

/** Fill targetApp from the turn lease when this computer step did not name an app. */
export function computerLabelArgs(
  args: Record<string, unknown> | undefined,
  leasedApp: string | undefined,
): Record<string, unknown> | undefined {
  const leased = typeof leasedApp === 'string' ? leasedApp.trim() : '';
  if (!leased || lastComputerApp(args)) return args;
  return { ...(args ?? {}), targetApp: leased };
}

function buildDomainActionSentence(
  domain: GenericActionDomain,
  actionValue: string,
  status: ToolStepStatus,
  args: Record<string, unknown>,
  t: Translations,
  domainLabel?: string,
): string {
  const kind = classifyGenericAction(actionValue, domain);
  const template = t.toolStepHumanize.domainActions[status][domain][kind];
  if (domain === 'computer' && status === 'running' && kind === 'operate') {
    const app = lastComputerApp(args);
    const named = t.toolStepHumanize.domainActions.running.computer.operateNamed;
    if (app && named) return named.replace('{target}', app);
  }
  const sentence = template.replace('{domain}', domainLabel || t.receiptPresentation.humanToolLabels.unknownTool);
  if (domain !== 'browser' && domain !== 'computer') return sentence;
  const rawAction = typeof args.action === 'string' ? args.action : '';
  const isTypingAction = rawAction === 'type' || rawAction === 'smart_type';
  const target = takePreview(
    isTypingAction
      ? args.selector ?? args.targetApp ?? args.role ?? args.name
      : args.selector ?? args.url ?? args.text ?? args.key ?? args.role ?? args.targetApp,
  );
  return target ? `${sentence} · ${target}` : sentence;
}

const CJK_PATTERN = /[㐀-䶿一-鿿豈-﫿]/;

/** 目录连接器（飞书等）的步骤句：「正在飞书创建日程」而不是「通过 lark 创建内容」。 */
function catalogConnectorStepPhrase(name: string, status: ToolStepStatus, language: 'zh' | 'en'): string | undefined {
  const tense = status === 'running' ? 'progressive' : status === 'completed' ? 'past' : 'imperative';
  const phrase = catalogConnectorToolPhrase(name, language, tense);
  if (!phrase) return undefined;
  const lowered = `${phrase.charAt(0).toLowerCase()}${phrase.slice(1)}`;
  if (language === 'en') return status === 'pending-approval' ? `Request to ${lowered}` : status === 'failed' ? `Could not ${lowered}` : phrase;
  return status === 'pending-approval' ? toolStepPhraseZh.connectorRequest(phrase) : status === 'failed' ? toolStepPhraseZh.connectorFailed(phrase) : phrase;
}

// 失败/中断行统一改成「准备做什么」的意图式。中文不能裸删任意一个「了」：
// 参数或目标名里也可能带这个字，只允许改写词表里审过的句首动词；英文同理只改
// 已登记的过去式首词。新增模板若不命中，保持原文，测试会要求为反例补 intent 键。
const EN_COMPLETED_PREFIX_TO_INTENT = new Map<string, string>([
  ['Checked', 'Check'],
  ['Created', 'Create'],
  ['Wrote', 'Write'],
  ['Edited', 'Edit'],
  ['Ran', 'Run'],
  ['Searched', 'Search'],
  ['Viewed', 'View'],
  ['Opened', 'Open'],
  ['Called', 'Call'],
  ['Sent', 'Send'],
  ['Started', 'Start'],
  ['Adjusted', 'Adjust'],
  ['Cancelled', 'Cancel'],
  ['Updated', 'Update'],
  ['Used', 'Use'],
  ['Took', 'Take'],
  ['Asked', 'Ask'],
  ['Saved', 'Save'],
  ['Looked', 'Look'],
]);

function toCompletedConnectorAction(action: string, t: Translations): string {
  if (CJK_PATTERN.test(t.toolStepHumanize.writeFallback)) {
    const verb = Array.from(action).slice(0, 2).join('');
    return verb ? toolStepPhraseZh.connectorCompleted(verb, action.slice(verb.length)) : action;
  }
  const capitalized = action.charAt(0).toUpperCase() + action.slice(1);
  for (const [completed, intent] of EN_COMPLETED_PREFIX_TO_INTENT) {
    if (capitalized.startsWith(intent)) {
      return completed + capitalized.slice(intent.length);
    }
  }
  return capitalized;
}

function wrapIntentAction(action: string, status: Exclude<ToolStepStatus, 'completed'>, t: Translations): string {
  const normalizedAction = CJK_PATTERN.test(action)
    ? action
    : action.charAt(0).toLowerCase() + action.slice(1);
  return t.toolStepHumanize.intentWrap[status].replace('{action}', normalizedAction);
}

function connectorFallbackAction(
  name: string,
  args: Record<string, unknown> | undefined,
  t: Translations,
  status: ToolStepStatus,
): string | null {
  const reference = extractWorkbenchReferenceFromToolCall({ name, arguments: args ?? {} });
  if (reference?.kind !== 'connector') return null;

  const metadata = findConnectorToolMetadata(name);
  if (metadata?.action) {
    const action = CJK_PATTERN.test(t.toolStepHumanize.writeFallback)
      ? metadata.action.zh
      : metadata.action.en;
    return status === 'completed'
      ? toCompletedConnectorAction(action, t)
      : wrapIntentAction(action, status, t);
  }

  const action = reference.action?.trim().toLowerCase();
  if (!action) return null;
  const h = status === 'completed'
    ? t.toolStepHumanize.connectorFallbackAction
    : t.toolStepHumanize.statusForms[status].connectorFallbackAction;
  return action === 'get_status'
    ? h.queryStatus
    : action === 'list_calendars'
      ? h.queryCollections
      : action === 'list_events'
        ? h.queryItems
        : /^(?:list|get|read|search|query)(?:_|$)/u.test(action)
          ? h.query
          : /^(?:create|add)(?:_|$)/u.test(action)
            ? h.create
            : /^(?:update|edit)(?:_|$)/u.test(action)
              ? h.update
              : /^(?:delete|remove)(?:_|$)/u.test(action)
                ? h.delete
              : null;
}

/**
 * shortDescription 是模型自写的自由文本，语种不受控（工具 schema 里给的示例本身
 * 就是英文），实测会在中文界面上原样上屏、还被 CSS 截成半句英文。
 * 语种与界面不一致时判定不可用，退回本地化模板。
 * 判据从 t 自己取（拿一条已知译文当界面语种的样本），不新增参数——调用方漏传
 * 就静默失去保护的门不算门。
 * ponytail: 只按"有没有汉字"分两种字形，不做真正的语种识别；新增非拉丁语界面
 * 时这里会把汉字描述判为不匹配，退模板，仍然安全。
 */
function matchesUiScript(text: string, t: Translations): boolean {
  return CJK_PATTERN.test(t.toolStepHumanize.writeFallback) === CJK_PATTERN.test(text);
}

/** 模型有时把内部工具名当描述（"Use task_status"）；含原始工具名作独立词的描述不可用，退回本地化模板。 */
export function mentionsRawToolName(text: string, toolName: string): boolean {
  if (!toolName) return false;
  const escaped = toolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_])${escaped}($|[^A-Za-z0-9_])`, 'i').test(text);
}

/**
 * Bash 行的"人话描述"：只读 arguments.description（shortDescription 在缺省时会被宿主
 * 兜成 `Run: <命令首行>`，绝不能用）。过滤规则见 docs/tasks/2026-11-16-bash-row-description-decision.md：
 * 单行、汉字≤40 / 拉丁≤60 字符、语种与界面一致、不含路径/变量/管道/重定向/URL/反引号/--flag、不含命令首词、
 * 不是命令本身（或其片段）、不含原始工具名。任何一条不满足 → undefined，调用方退回通用文案。
 */
// 汉字 40 字、拉丁文 60 字符：英文动词短语天然更长，真跑中 41~49 字符的英文描述都很干净。
const BASH_DESCRIPTION_MAX_LENGTH_CJK = 40;
const BASH_DESCRIPTION_MAX_LENGTH_LATIN = 60;
const BASH_DESCRIPTION_COMMAND_LIKE = /[\\/~$`|&;<>·\r\n]|(^|\s)-{1,2}[A-Za-z]/;

export function usableBashDescription(
  name: string,
  args: Record<string, unknown> | undefined,
  t: Translations,
): string | undefined {
  if (name !== 'Bash' && name !== 'bash') return undefined;
  const raw = args?.description;
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim();
  const maxLength = CJK_PATTERN.test(text) ? BASH_DESCRIPTION_MAX_LENGTH_CJK : BASH_DESCRIPTION_MAX_LENGTH_LATIN;
  if (!text || text.length > maxLength) return undefined;
  if (BASH_DESCRIPTION_COMMAND_LIKE.test(text)) return undefined;
  if (!matchesUiScript(text, t)) return undefined;
  if ([...BASH_TOOLS].some((tool) => mentionsRawToolName(text, tool))) return undefined;
  const command = typeof args?.command === 'string' ? args.command.trim() : '';
  if (command) {
    const lowered = text.toLowerCase();
    const loweredCommand = command.toLowerCase();
    if (lowered.length >= 3 && loweredCommand.includes(lowered)) return undefined;
    if (loweredCommand.length >= 3 && lowered.includes(loweredCommand)) return undefined;
    if (bashCommandNames(command).some(word => mentionsRawToolName(text, word))) return undefined;
  }
  return text;
}

/** Read only the successful, model-visible receipt; never expose bookkeeping or args. */
export function parseDelegateSessionReceipt(result?: { success?: boolean; output?: unknown; metadata?: Record<string, unknown> }): {
  budgetBlock?: import('@shared/contract/cloudBudget').CloudBudgetBlock;
  target?: string; reused: boolean; queuedAhead?: number; cloudQueuePosition?: number; awaitingStart?: boolean;
} | undefined {
  if (result?.success !== true || typeof result.output !== 'string') return undefined;
  try {
    const value: unknown = JSON.parse(result.output);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const receipt = value as Record<string, unknown>;
    // 宿主回执的 status 随生命周期变化（active / terminal_observed / stopped…），
    // 这里只认"成功形状"：有 delegationId 与 status 即可，不按具体状态值挡。
    if (typeof receipt.delegationId !== 'string' || !receipt.delegationId || typeof receipt.status !== 'string') return undefined;
    return {
      target: typeof receipt.target === 'string' ? takePreview(receipt.target) || undefined : undefined,
      budgetBlock: cloudBudgetBlockSchema.safeParse(result.metadata?.budgetBlock).data,
      reused: receipt.reused === true,
      awaitingStart: receipt.awaitingStart === true,
      cloudQueuePosition: typeof receipt.cloudQueuePosition === 'number' && Number.isSafeInteger(receipt.cloudQueuePosition)
        && receipt.cloudQueuePosition > 0 ? receipt.cloudQueuePosition : undefined,
      queuedAhead: typeof receipt.queuedAhead === 'number' && Number.isFinite(receipt.queuedAhead)
        && receipt.queuedAhead >= 0 ? receipt.queuedAhead : undefined,
    };
  } catch {
    return undefined;
  }
}

/** Only show a completed write when the finished task recorded the requested workbook. */
function handedOffExcelWriteDone(name: string, args: Record<string, unknown> | undefined, task: HandoffTaskOutcome | undefined): boolean {
  if (name !== 'ExcelAutomate' || classifyToolCall(name, args) !== 'write' || task?.status !== 'completed') return false;
  const target = excelFileName(args ?? {});
  return Boolean(target) && task.outputRefs.some((ref) => ref.path?.split(/[\\/]/).filter(Boolean).pop() === target);
}

/** 优先使用同语种的产品描述，按状态选模板；未识别工具用人话名，内部动作不暴露原名。 */
export function humanizeToolStep(...args: Parameters<typeof buildToolStep>): string {
  const t = args[2];
  const language = CJK_PATTERN.test(t.toolStepHumanize.writeFallback) ? 'zh' : 'en';
  const skipped = args[6]?.skipped === true;
  const notRun = args[4] === 'failed' && args[6]?.notRun === true;
  const actionStatus = skipped && args[6]?.resultMetadata?.executionStarted === false ? 'failed' : 'pending-approval';
  const step = args[6]?.handedOff === true
    ? handedOffExcelWriteDone(args[0], args[1], args[6].handoffTask)
      ? buildToolStep(args[0], args[1], t, args[3], 'completed', args[5])
      : t.toolStepHumanize.handedOffStep
    : skipped && classifyToolName(args[0]) === 'bash'
    ? t.toolStepHumanize.skippedCommands.one
    : notRun || skipped
    ? `${t.toolStepHumanize.notRunPrefix} · ${buildToolStep(args[0], args[1], t, args[3], actionStatus, args[5], args[6])}`
    : buildToolStep(...args);
  return humanizeInternalText(step, language, { preserveToolLiterals: literalStepTargets(args[1]) }).text;
}

/**
 * 「你已允许」回执在工具没有成功时的动作句：只说批准了什么（「邮件 · 保存邮件草稿」），不用完成时，
 * 也不下结论——结论只在失败行给一次。取请求式，剥掉带 intentWrap 外壳的那一段（连接器句是
 * 「邮件 · 请求保存邮件草稿」，外壳在分隔符之后）；没有这一段的保持请求式。
 */
export function humanizeApprovedToolAction(
  name: string,
  args: Record<string, unknown> | undefined,
  t: Translations,
  stepLabel?: ToolStepLabelKey,
): string {
  const parts = humanizeToolStep(name, args, t, undefined, 'pending-approval', stepLabel).split(' · ');
  const [prefix = '', suffix = ''] = t.toolStepHumanize.intentWrap['pending-approval'].split('{action}');
  const index = parts.findIndex((part) => part.startsWith(prefix) && part.endsWith(suffix));
  if (index >= 0) {
    const action = parts[index].slice(prefix.length, parts[index].length - suffix.length);
    parts[index] = `${action.charAt(0).toUpperCase()}${action.slice(1)}`;
  }
  return parts.join(' · ');
}

function buildToolStep(
  name: string,
  args: Record<string, unknown> | undefined,
  t: Translations,
  shortDescription?: string,
  status: ToolStepStatus = 'completed',
  stepLabel?: ToolStepLabelKey,
  renderContext: { notRun?: boolean; skipped?: boolean; handedOff?: boolean; handoffTask?: HandoffTaskOutcome; helperOutcomes?: HelperOutcome[]; connectorPrefixRendered?: boolean; delegationReceipt?: ReturnType<typeof parseDelegateSessionReceipt>; resultMetadata?: Record<string, unknown> } = {},
): string {
  if (name === 'mail_send' && status === 'completed' && renderContext.resultMetadata?.deliveryState === 'handed_off') {
    return t.receiptPresentation.mailHandoff;
  }
  const memory = memoryActionForTool(name, args);
  if (memory === 'read') return t.memorySource.read[status];
  if (memory === 'delete') return t.toolStepHumanize.domainActions[status].tool.delete;
  if (memory === 'store') {
    if (name === 'MemoryWrite') {
      if (status === 'failed' && !args?.file_path && !args?.path) {
        return buildDomainActionSentence('tool', firstString(args ?? {}, ['action']) || name, status, args ?? {}, t);
      }
      if (status === 'completed') {
        const outcome = renderContext.resultMetadata?.outcome;
        if (outcome === 'diverted-to-candidate' || outcome === 'skipped-known') return t.memorySource.pendingReview;
        if (outcome === 'skipped-equivalent' || outcome === 'skipped-closed') return t.memorySource.unchanged;
      }
    }
    return (status === 'completed' ? t.toolStepHumanize : t.toolStepHumanize.statusForms[status]).memoryStore;
  }
  // Both an observed reply and a sent reply can complete this step.
  if (name === 'reply_to_event') {
    return status === 'failed' && renderContext.resultMetadata?.outcomeUnknown === true
      ? t.toolStepHumanize.eventReplyUnconfirmed
      : t.toolStepHumanize.eventReply[status];
  }
  if (SELF_WAKE_TOOL_NAMES.has(name)) return selfWakeStepSentence(name, args, t, status);
  // ponytail: 只认 pattern 恰好是单个 U+FFFD（替换字符）这一种形状——搜「文档里有没有乱码」
  // 是目前唯一会这么调的用法，写成规则集反而要先编出一批还不存在的用法。天花板：出现第二种
  // 「按字符类排查」的搜索（控制字符、零宽空格）时，换成一张 pattern → 文案的小表。
  const toolKind = classifyToolCall(name, args);
  if (toolKind === 'search' && args?.pattern === '\uFFFD' && status === 'completed') return t.deliveryExperience.checkCharacters;
  if (toolKind === 'delegateSession' || toolKind === 'listSessionCandidates') {
    const h = status === 'completed' ? t.toolStepHumanize : t.toolStepHumanize.statusForms[status];
    if (toolKind === 'listSessionCandidates') return h.listSessionCandidates;
    const receipt = status === 'completed' ? renderContext.delegationReceipt : undefined;
    const copy = h.delegateSession;
    const target = receipt?.target ? copy.target.replace('{target}', receipt.target) : copy.targetFallback;
    if (receipt?.budgetBlock) return target;
    if (receipt?.reused) return receipt.target ? `${copy.reused} · ${target}` : copy.reused;
    const action = args?.action;
    const template = action === 'delegate_existing' || action === 'create_new' || action === 'correct'
      || action === 'stop' || action === 'resume' ? copy[action] : copy.unknown;
    return template.replace('{target}', target);
  }
  if (stepLabel) {
    return status === 'completed'
      ? t.toolStepHumanize.declared[stepLabel]
      : t.toolStepHumanize.statusForms[status].declared[stepLabel];
  }

  if (isHtmlMarkupSearch(name, args)) return (status === 'completed' ? t.toolStepHumanize : t.toolStepHumanize.statusForms[status]).searchFallback;
  const pattern = typeof args?.pattern === 'string' ? args.pattern.trim() : '';
  // Stored and live rows can carry an English host default with a Chinese query.
  // The query's script must not make that English sentence eligible as a zh title.
  if (status === 'completed' && !matchesUiScript('Search in files', t)) {
    if (name === 'Glob' && /^(?:Find files(?: matching .+)?)$/s.test(shortDescription ?? '')) {
      return fileGlobStepLabel(pattern, t.automationPresentation, true)
        ?? t.automationPresentation.browseFiles;
    }
    if (name === 'Grep' && /^(?:Search in files|Search for ".*")$/s.test(shortDescription ?? '')) {
      const query = firstString(args ?? {}, ['pattern', 'query']);
      return query ? t.toolStepHumanize.search.replace('{query}', () => query) : t.toolStepHumanize.searchFallback;
    }
  }

  if (toolKind === 'search') {
    const completedGlob = status === 'completed' && (name === 'Glob' || name === 'glob');
    const label = fileGlobStepLabel(pattern, t.automationPresentation, completedGlob);
    if (label) return label;
  }

  if (toolKind === 'bash') {
    const fallback = status === 'completed' ? t.toolStepHumanize.bashFallback : t.toolStepHumanize.statusForms[status].bashFallback;
    const description = usableBashDescription(name, args, t);
    if (!description) return fallback;
    // 描述本身不带时态：只有完成态单独显示；结果没到时必须由状态词说明命令还在跑，否则看不出跑没跑完。
    return status === 'completed' ? description : `${fallback} · ${description}`;
  }

  const schemaDescription = '';
  const preferredDescription = typeof shortDescription === 'string' && shortDescription.trim()
    ? shortDescription.trim()
    : schemaDescription;
  if (
    isSemanticToolUIEnabled()
    && toolKind !== 'read'
    && toolKind !== 'listDir'
    && !(name === 'ExcelAutomate' && toolKind === 'write')
    && status === 'completed'
    && preferredDescription
    && matchesUiScript(preferredDescription, t)
    && storedDescriptionUsableInUi(preferredDescription, args, t)
    && !mentionsRawToolName(preferredDescription, name)
  ) {
    return preferredDescription;
  }

  const a = args || {};
  const h = status === 'completed'
    ? t.toolStepHumanize
    : t.toolStepHumanize.statusForms[status];

  switch (toolKind) {
    case 'read': {
      const target = name === 'ExcelAutomate' ? excelFileName(a) : firstPath(a, ['file_path', 'path'], 'absolute-basename');
      return target ? (name === 'ExcelAutomate' && status === 'completed' ? t.toolStepHumanize.excelRead : h.read).replace('{target}', target) : h.readFallback;
    }
    case 'write': {
      const target = name === 'ExcelAutomate' ? excelFileName(a) : firstPath(a, ['file_path', 'path']);
      return target ? (name === 'ExcelAutomate' && status === 'completed' ? t.toolStepHumanize.excelWrite : h.write).replace('{target}', target) : h.writeFallback;
    }
    case 'append': {
      const target = firstPath(a, ['file_path'], 'basename');
      return target ? h.append.replace('{target}', target) : h.appendFallback;
    }
    case 'edit': {
      const target = firstPath(a, ['file_path', 'path']);
      return target ? h.edit.replace('{target}', target) : h.editFallback;
    }
    case 'search': {
      const query = firstString(a, ['pattern', 'query']);
      return query ? h.search.replace('{query}', query) : h.searchFallback;
    }
    case 'listDir': {
      // "."/"./"/缺省 = 工作目录本身（ListDirectory schema：path 默认 workingDir）；
      // "~"/"~/" = 主目录。绝对位置缺少可读的工作区名称，默认行只描述查看动作。
      const rawPath = typeof a.path === 'string' ? a.path.trim() : '';
      if (rawPath === '' || rawPath === '.' || rawPath === './') return h.listDirWorking;
      if (rawPath === '~' || rawPath === '~/') return h.listDirHome;
      if (ANCHORED_PATH_RE.test(rawPath)) return h.listDirFallback;
      const target = firstPath(a, ['path']);
      return target ? h.listDir.replace('{target}', target) : h.listDirFallback;
    }
    case 'fileStat': {
      const target = firstPath(a, ['file_path', 'path']);
      return target ? h.fileStat.replace('{target}', target) : h.fileStatFallback;
    }
    case 'office': {
      const kind = OFFICE_TOOLS[name];
      const sentence = h.office[kind];
      // 失败行不带文件名：与既有「…未成功」句式一致，文件名留给详情/错误行。
      const file = status === 'failed' ? '' : officeFileName(a);
      return file ? `${sentence} ${file}` : sentence;
    }
    case 'webSearch': {
      const query = takePreview(a.query);
      return query ? h.webSearch.replace('{query}', query) : h.webSearchFallback;
    }
    case 'webFetch': {
      const target = takePreview(a.url);
      return target ? h.webFetch.replace('{target}', target) : h.webFetchFallback;
    }
    case 'mcpChannel': {
      const mcp = parseMcpToolName(name);
      if (!mcp) return h.fallbackNeutral;
      const channel = t.toolStepHumanize.channelNames[mcp.server] || mcp.server;
      return h.channelMessage.replace('{channel}', channel);
    }
    case 'mcp': {
      const mcp = parseMcpToolName(name);
      if (!mcp) return h.fallbackNeutral;
      const catalogPhrase = catalogConnectorStepPhrase(name, status, CJK_PATTERN.test(h.writeFallback) ? 'zh' : 'en');
      if (catalogPhrase) return catalogPhrase;
      // cua-driver 是 Computer Use 后端：整套复用 computer 域既有四态人话，
      // server slug 与 mcp__ 前缀都不出现在步骤行（FB-2291）。
      if (isComputerUseMcpServer(mcp.server)) {
        return buildDomainActionSentence('computer', mcp.tool, status, a, t);
      }
      // 未知且 slug 脏（带 - / _ 或纯数字）的 server 不拼进句子，走通用工具句；
      // 已知友好 server（exa / github…）与频道名照旧走 mcp 句式。
      if (shouldHideMcpServerSlug(mcp.server, t.toolStepHumanize.channelNames)) {
        return buildDomainActionSentence('tool', mcp.tool, status, a, t);
      }
      return buildDomainActionSentence('mcp', mcp.tool, status, a, t, mcp.server);
    }
    case 'subagentSpawn': {
      const helperSentence = renderContext.helperOutcomes && status === 'failed'
        ? describeHelperOutcomes(renderContext.helperOutcomes, t) : null;
      if (helperSentence) return helperSentence;
      const parallelEntries = a.parallel === true && Array.isArray(a.agents)
        ? a.agents.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x))
        : [];
      if (name !== 'Task' && name !== 'Explore' && parallelEntries.length > 0) {
        const labels = parallelEntries.map((entry) =>
          spawnLabel(entry.name, entry.role, t.agentRoleLabels) || t.agentRoleLabels.assistant);
        if (parallelEntries.length === 1) {
          if (labels[0]) return h.subagentSpawn.replace('{description}', labels[0]);
        } else if (labels.length > 0) {
          const shown = labels.slice(0, 3).join(t.punctuation.listSeparator);
          const names = labels.length > 3 ? `${shown}…` : shown;
          return h.subagentSpawnParallel
            .replace('{count}', String(parallelEntries.length))
            .replace('{names}', names);
        }
      }
      const roleArg = name === 'Task' ? a.subagent_type : a.role;
      const role = name === 'Explore' ? 'explore' : typeof roleArg === 'string' ? roleArg.trim() : '';
      const description = (name === 'Task' ? firstString(a, ['description']) : '')
        || spawnLabel(name === 'Task' || name === 'Explore' ? undefined : a.name, role, t.agentRoleLabels)
        || firstString(a, ['description']);
      return description
        ? h.subagentSpawn.replace('{description}', description)
        : h.subagentSpawnFallback;
    }
    case 'subagentMessage':
      return h.subagentMessage;
    case 'agentConversation': {
      const name = firstString(a, ['name', 'role', 'agentName', 'agent_name', 'agentId', 'target']);
      return name
        ? h.agentConversation.replace('{name}', name)
        : h.agentConversationFallback;
    }
    case 'delegateTask': {
      const description = firstString(a, ['description', 'title']);
      return description
        ? h.delegateTask.replace('{description}', description)
        : h.delegateTaskFallback;
    }
    case 'taskStatus':
      return h.taskStatus;
    case 'steerTask':
      return h.steerTask;
    case 'cancelTask':
      return h.cancelTask;
    case 'todo':
      return h.todo;
    case 'planUpdate':
      return h.planUpdate;
    case 'planRead':
      return h.planRead;
    case 'taskManager':
      return h.taskManager;
    case 'skillDraft':
      return t.toolStepHumanize.skillDraft[status];
    case 'skill': {
      // Skill schema 用 command 传技能名；历史/别名可能用 skill / name
      const language = CJK_PATTERN.test(t.toolStepHumanize.writeFallback) ? 'zh' : 'en';
      const skillName = skillDisplayName(firstString(a, ['command', 'skill', 'name']), language, t, '');
      return skillName ? h.skill.replace('{skill}', skillName) : h.skillFallback;
    }
    case 'screenshot':
      return h.screenshot;
    case 'computerUse':
      return buildDomainActionSentence('computer', firstString(a, ['action']), status, a, t);
    case 'browserAction':
      return buildDomainActionSentence('browser', firstString(a, ['action']), status, a, t);
    case 'askUser':
      return h.askUser;
    case 'memoryStore':
      return h.memoryStore;
    case 'memoryDraft':
      // 同项目同主题已有记忆时宿主不写入（meta.outcome = 'exists'），完成行不能说「保存了」。
      return status === 'completed' && renderContext.resultMetadata?.outcome === 'exists'
        ? t.toolStepHumanize.memoryDraftExisted
        : h.memoryDraft;
    case 'memorySearch':
      return h.memorySearch;
    case 'toolSearch':
      // 仅用于展开明细；主流聚合行会过滤 isInternalStreamTool
      return h.toolSearch;
    default: {
      const connectorAction = connectorFallbackAction(name, args, t, status);
      if (connectorAction) {
        if (renderContext.connectorPrefixRendered) return connectorAction;
        const humanToolName = getHumanToolLabel({
          toolName: name,
          labels: t.receiptPresentation.humanToolLabels,
        });
        return humanToolName.trim().toLowerCase() === name.trim().toLowerCase()
          ? connectorAction
          : t.toolStepHumanize.fallbackWithTool
              .replace('{tool}', humanToolName)
              .replace('{action}', connectorAction);
      }
      const domain = inferGenericActionDomain(name);
      const actionValue = firstString(a, ['action']) || name;
      return buildDomainActionSentence(domain, actionValue, status, a, t);
    }
  }
}

// ============================================================================
// 多工具聚合（相邻工具调用折叠成一个 tool_group 时的组头文案）
// 动词桶 + 计数（Claude Code 式）。纯内部动作（ToolSearch）不进主流。
// ============================================================================

type GroupBucket = 'explored' | 'ran' | 'searchedWeb' | 'mcp' | 'subagent' | 'planned' | 'skill' | 'used';

function groupBucketFor(category: ToolCategory): GroupBucket | null {
  switch (category) {
    case 'toolSearch':
      // 主流不计数
      return null;
    case 'read':
    case 'write':
    case 'append':
    case 'edit':
    case 'listDir':
    case 'search':
    case 'memorySearch':
      return 'explored';
    case 'bash':
      return 'ran';
    case 'webSearch':
    case 'webFetch':
      return 'searchedWeb';
    case 'mcp':
    case 'mcpChannel':
      return 'mcp';
    case 'subagentSpawn':
    case 'subagentMessage':
    case 'agentConversation':
    case 'delegateSession':
    case 'listSessionCandidates':
    case 'delegateTask':
    case 'taskStatus':
    case 'steerTask':
    case 'cancelTask':
      return 'subagent';
    case 'todo':
    case 'planUpdate':
    case 'planRead':
    case 'taskManager':
      return 'planned';
    case 'skill':
      return 'skill';
    default:
      return 'used';
  }
}

/**
 * 把一组相邻工具调用聚合成一句人话概览，例如 "查看了 3 次内容、运行了 1 条命令"。
 * ToolSearch 等纯内部动作被过滤，不进主流聚合语。
 * 若过滤后无可见工具，返回空串（调用方应不渲染主流行 / 整组）。
 */
export function humanizeToolGroupLabel(
  toolNames: string[],
  t: Translations,
  status: ToolStepStatus = 'completed',
  notRun = false,
  skippedBashCount = 0,
): string {
  if (skippedBashCount > 0) {
    const ran = humanizeToolGroupLabel(toolNames, t, status, notRun);
    const h = t.toolStepHumanize;
    const skipped = ran
      ? h.skippedCount[skippedBashCount === 1 ? 'one' : 'other']
      : h.skippedCommands[skippedBashCount === 1 ? 'one' : 'other'];
    return [ran, skipped.replace('{count}', String(skippedBashCount))].filter(Boolean).join(t.deliveryExperience.labelSeparator);
  }
  if (notRun && status === 'failed') {
    const label = humanizeToolGroupLabel(toolNames, t, 'pending-approval');
    return label ? `${t.toolStepHumanize.notRunPrefix} · ${label}` : '';
  }
  const counts = new Map<GroupBucket, number>();
  const order: GroupBucket[] = [];
  for (const name of toolNames) {
    const bucket = groupBucketFor(classifyToolName(name));
    if (!bucket) continue;
    if (!counts.has(bucket)) order.push(bucket);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }

  if (order.length === 0) return '';

  const g = status === 'completed'
    ? t.toolStepHumanize.group
    : t.toolStepHumanize.statusForms[status].group;
  return order
    .map((bucket) => {
      const count = counts.get(bucket) ?? 0;
      const singular = count === 1 ? t.toolStepHumanize.groupSingular[status][bucket] : undefined;
      return (singular ?? g[bucket]).replace('{count}', String(count));
    })
    .join(t.toolStepHumanize.listSeparator);
}

// ============================================================================
// targetContext 推导（2026-08-07）
// ============================================================================
// 原来这个字段是让模型在 `_meta` 里填的。真库数据说它不该由模型填：
//   - 它渲染出来是 TargetContextIcon 里**由 kind 唯一决定的一个 12px 图标**，
//     `label` 只进 aria-label、从不作为可见文字出现；
//   - 模型给 18 个工具里的 7 个填出自相矛盾的 kind（Bash→file/app、
//     WebSearch→browser/mcp_server、AskUserQuestion→app/file/memory）；
//   - 而它填对的那 11 个，全是从工具名就能推出来的。
// 所以改成这里推导，模型侧的 schema 与提示词同步删掉（省 ~1.8K token/请求）。
//
// 复用上面的 classifyToolName，**不新建工具名表**——新工具进了那边的集合，
// 这边自动跟上；没进的落到 'unknown' → 返回 undefined（无图标）。
// 2026-07 起 5357 次真实调用实测：browser 36.9% / file 27.0% / mcp_server 0.5%，
// 其余 35.5% 无图标。无图标是正确行为，不是缺口——Bash 的目标是一条命令，
// 不是可图标化的实体，那正是 shortDescription 存在的理由。
//
// app kind 刻意不在这里推：它是唯一带真信息的 kind（NSWorkspace 真 app logo），
// 需要 bundleId，由宿主的 cuaNarration 推导后写进 ToolCall，这里不抢。
// ============================================================================

const TOOL_CATEGORY_TO_TARGET_KIND: Partial<Record<ToolCategory, ToolCallTargetContext['kind']>> = {
  read: 'file',
  write: 'file',
  edit: 'file',
  search: 'file',
  listDir: 'file',
  webSearch: 'browser',
  webFetch: 'browser',
  browserAction: 'browser',
  screenshot: 'browser',
  mcp: 'mcp_server',
  mcpChannel: 'mcp_server',
  memoryStore: 'memory',
  memoryDraft: 'memory',
  memorySearch: 'memory',
};

/** label 只进 aria-label（屏幕阅读器），不作为可见文字渲染。 */
function targetLabelFor(
  kind: ToolCallTargetContext['kind'],
  name: string,
  args: Record<string, unknown> | undefined,
): string | undefined {
  if (kind === 'mcp_server') return parseMcpToolName(name)?.server;
  if (kind === 'file') {
    const path = getToolFilePath(name, args) ?? firstPath(args ?? {}, ['file_path', 'path', 'pattern']);
    if (!path) return undefined;
    return path.split('/').filter(Boolean).pop() || path;
  }
  if (kind === 'browser') {
    const url = firstString(args ?? {}, ['url']);
    if (!url) return undefined;
    try {
      return new URL(url).hostname || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * 从工具名 + 入参推 targetContext。推不出来返回 undefined——**不许兜底成某个
 * kind**，`TargetContextIcon` 拿不到 kind 就不渲染，那是正确行为。
 */
export function deriveToolTargetContext(
  name: string,
  args: Record<string, unknown> | undefined,
): ToolCallTargetContext | undefined {
  if (memoryActionForTool(name, args)) return { kind: 'memory' };
  const kind = TOOL_CATEGORY_TO_TARGET_KIND[classifyToolName(name)];
  if (!kind) return undefined;
  const label = targetLabelFor(kind, name, args);
  return label ? { kind, label } : { kind };
}
