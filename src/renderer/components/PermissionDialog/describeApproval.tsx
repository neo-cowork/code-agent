import { externalApprovalFunction } from '@shared/utils/toolUserLabel';
import { approvalMcpLabel, approvalMcpTool } from './approvalText';
import { runCopy } from '../../i18n/demoRun';
// ============================================================================
// describeApproval - 审批卡标题 / 图标 / 问句 / 后果行的唯一解析点
//
// 先把请求归到一个封闭的 kind，再对 kind 做穷尽 switch（assertNever）：
// 命令模板只属于真 shell；没人登记过文案的请求落到 generic（中性文案），
// 绝不再因为 type === 'command' 或 file_write 就借用命令/文件模板。
// 参照 openai/codex approval_overlay.rs 的穷尽 match：新增 kind 不写文案就编不过。
// ============================================================================

import React from 'react';
import { HostReasonCode } from '@shared/contract';
import { commandEffects } from '@shared/security/commandEffects';
import { AlarmClock, Bot, CalendarDays, ClipboardList, FilePenLine, FileSpreadsheet, Globe, HardDrive, Image, Settings2, Shield, Terminal } from 'lucide-react';
import { getProposeProjectMemoryPreviewMessages } from '@shared/i18n/proposeProjectMemoryPreview';
import { redactCredentialText } from '@shared/security/secretPatterns';
import type { Translations } from '../../hooks/useI18n';
import type { Language } from '../../i18n';
import type { PermissionRequest } from './types';
import { formatFilePath, getPermissionConfig, getPermissionTitle, type ApprovalPathContext } from './utils';
import { actionObjectQuestion, isHighRiskCommandRequest, permissionConsequence, permissionSummary } from './permissionPresentation';
import { catalogConnectorDisplayName } from '@shared/utils/catalogConnectorToolLabel';
import { formatDateTime } from '../../utils/formatDateTime';
import { resolveReadObjectLabel } from '../../utils/toolHumanLabel';
import { browserSessionGrantEn, browserSessionGrantZh } from '../../i18n/browserSessionGrant';
import { describeExcelWorkbookApproval, isExcelWorkbookApproval } from './excelApprovalPresentation';
import { describeSessionTaskApproval } from './sessionTaskApprovalPresentation';
import { describeSelfWakeApproval } from './selfWakeApprovalPresentation';
import { describeImageReadApproval, hasImageReadSubject, imageReadBatchEntries } from './imageReadApprovalPresentation';
import { describeLocalConnectorApproval } from './localConnectorApprovalPresentation';
import { describeSessionTaskApproval as describeFallbackSessionTaskApproval, isSessionTaskApproval } from './taskApprovalPresentation';
import { SELF_WAKE_TOOL_NAMES } from '../../utils/selfWakeCopy';
import { useSessionStore } from '../../stores/sessionStore';

type ApprovalKind =
  | 'shell'
  | 'file_read'
  | 'file_write'
  | 'file_edit'
  | 'file_delete'
  | 'network'
  | 'folder_access'
  | 'web_open'
  | 'web_action'
  | 'demo_send'
  | 'web_upload'
  | 'web_clipboard'
  | 'memory_draft'
  | 'role_setting'
  | 'subtask'
  | 'calendar_read'
  | 'excel_workbook'
  | 'self_wake'
  | 'image_read'
  | 'local_connector'
  | 'session_task'
  | 'read_generic'
  | 'generic';

type BrowserFormSubmit =
  | { kind: 'form'; site: string; method: string; crossOrigin: boolean; byKey?: boolean }
  | { kind: 'form'; site: null; byKey?: boolean }
  | { kind: 'button'; site: string | null }
  | { kind: 'relay_unknown'; site: null; byKey?: boolean; oldExtension?: boolean };

interface ApprovalDescription {
  kind: ApprovalKind;
  taskRows?: Array<{ label: string; value: string }>;
  title: string;
  question: string;
  consequence: string | undefined;
  icon: React.ReactElement;
  /** 浏览器会话授权专属卡（按站点命名）是否接管标题/问句/详情；站点未解析的导航走 web_open 文案。 */
  dedicatedBrowserCard: boolean;
  formSubmit?: BrowserFormSubmit;
}

function assertNever(value: never): never {
  throw new Error(`Unhandled approval kind: ${String(value)}`);
}

const FILE_TITLE_KEY = {
  file_read: 'titleFileRead',
  file_write: 'titleFileWrite',
  file_edit: 'titleFileEdit',
  file_delete: 'titleFileDelete',
} as const;

const CALENDAR_READ_ACTIONS = new Set(['list_events', 'list_calendars']);

const WEB_OPEN_ACTIONS = new Set(['open', 'navigate', 'new_tab', 'newTab']);
// 宿主站点解析表（browserSessionGrant.ts ACTIONS）之外、真正在网页上点击/输入/交互的动作：
// 站点永远解析不出，离开专属卡的「无法确认当前网站」，改走通用网页操作卡展示输入内容/目标元素。
// 窗口与标签控制（close_window / nav_back / nav_forward / refresh / switchTab / 无 url 的 newTab）
// 不是「在网页上点击或输入」，继续留在专属卡，避免把关窗/切标签误导成点击/输入。
const PAGE_INTERACTION_ACTIONS = new Set([
  'click', 'click_text', 'type', 'press_key', 'scroll', 'hover', 'drag', 'fill_form', 'execute_goal',
]);
const WINDOW_TAB_CONTROL_ACTIONS = new Set([
  'close_window', 'nav_back', 'nav_forward', 'refresh', 'switchTab', 'switch_tab', 'newTab', 'new_tab', 'close_tab', 'closeTab',
]);

function shellWarning(request: PermissionRequest, t: Translations, consequence?: string) {
  const p = t.decisionCard.permission;
  const command = request.details.command ?? '';
  const copy = p.commandEffects;
  const download = /\b(?:curl|wget)(?=[\s"';&|)]|$)[^|]*\|\s*(?:bash|sh|zsh)\b/u.test(command);
  const flags = new Set(request.details.commandSecurityFlags);
  const warnings = new Set<string>();
  // Network effects are independent of both the risk tier and output redirection.
  if (/\b(?:curl|wget|scp|rsync)(?=[\s"';&|)]|$)/u.test(command)) warnings.add(p.commandTransfer);
  if (flags.has('pipe_to_shell') || download) warnings.add(copy.download);
  if (consequence && consequence !== p.consequenceHighRiskCommand) warnings.add(consequence);
  // A specific deletion warning does not exhaust the effects of a compound command.
  if (!isHighRiskCommandRequest(request)) return [...warnings].join(' ') || undefined;
  if (flags.has('git_force_push') || /\bgit\s+push\b[^;&|\n]*\s(?:-f|--force(?:-with-lease)?)(?:[=\s]|$)/u.test(command)) warnings.add(copy.forcePush);
  if (flags.has('git_hard_reset')) warnings.add(copy.reset);
  if (flags.has('chmod_777') || flags.has('sudo_chmod')) warnings.add(copy.permissions);
  if (flags.has('kill_all') || flags.has('killall')) warnings.add(copy.stop);
  if (flags.has('system_shutdown')) warnings.add(copy.shutdown);
  if (flags.has('shadow_access')) warnings.add(copy.credentials);
  if (flags.has('fork_bomb')) warnings.add(copy.overload);
  if (flags.has('disk_overwrite') || flags.has('format_disk') || flags.has('dd_to_device') || flags.has('disk_wipe')) warnings.add(copy.disk);
  for (const effect of commandEffects(command)) {
    if (effect === 'push' && warnings.has(copy.forcePush)) continue;
    if (effect === 'redirect') {
      const target = /^[^'"\x60<>;&|\n]+>\s*(\/[\p{L}\p{N}._/-]+)\s*$/u.exec(command)?.[1];
      if (target === '/dev/null') {
        if (!warnings.size) warnings.add(copy.unknown);
        warnings.add(copy.discard);
        continue;
      }
      if (target) {
        warnings.add(copy.overwrite.replace('{target}', () => redactCredentialText(target)));
        continue;
      }
    }
    warnings.add(copy[effect]);
  }
  return [...warnings].join(' ') || copy.unknown;
}

function isShellRequest(request: PermissionRequest): boolean {
  if (request.type === 'dangerous_command') return true;
  if (request.type !== 'command') return false;
  return request.tool.trim().toLowerCase() === 'bash'
    || Boolean(request.details.command)
    || Boolean(request.details.targetApp?.name);
}

function fileTarget(request: PermissionRequest): string | undefined {
  return request.details.filePath || request.details.path;
}

/** 上传审批卡只露文件名：host 给的是「.../<名>」，绝对路径与 sha256/大小都不上卡面。 */
function uploadFileName(request: PermissionRequest): string | undefined {
  const raw = request.details.file;
  if (typeof raw !== 'string') return undefined;
  const name = raw.split(/[\\/]/u).pop()?.trim();
  return name ? redactCredentialText(name) : undefined;
}

function readObjectLabel(request: PermissionRequest, t: Translations): string | undefined {
  return resolveReadObjectLabel({ toolName: request.tool, labels: t.receiptPresentation.humanToolLabels });
}

function classify(request: PermissionRequest, t: Translations): Exclude<ApprovalKind, 'session_task'> {
  const tool = request.tool.trim();
  if (tool === 'ProposeProjectMemory') return 'memory_draft';
  const lower = tool.toLowerCase();
  if (lower === 'image_analyze' && request.type === 'network' && hasImageReadSubject(request.details)) return 'image_read';
  if (lower === 'set_role_proactivity') return 'role_setting';
  if (lower === 'spawn_agent' || lower === 'agentspawn') return 'subtask';
  // 自唤醒按权限档推断成 file_write，但没有文件目标：用专卡说清何时回来，不借通用卡的逐参数预览。
  if (SELF_WAKE_TOOL_NAMES.has(tool)) return 'self_wake';
  if (lower === 'calendar' && CALENDAR_READ_ACTIONS.has(String(request.details.action ?? ''))) return 'calendar_read';
  if (isExcelWorkbookApproval(request)) return 'excel_workbook';
  if (/^browser(?:$|[_.])/u.test(lower)) {
    const action = String(request.details.action ?? '');
    if (action === 'write_clipboard') return 'web_clipboard';
    if (request.details.demoSend) return 'demo_send';
    if (lower === 'browser_action.upload_file' && uploadFileName(request)) return 'web_upload';
    return request.details.url && (!action || WEB_OPEN_ACTIONS.has(action)) ? 'web_open' : 'web_action';
  }
  if (request.type === 'directory_access') return request.details.path ? 'folder_access' : 'generic';
  if (isShellRequest(request)) return 'shell';
  if (request.details.localConnector) return 'local_connector';
  switch (request.type) {
    case 'file_read':
    case 'file_write':
    case 'file_edit':
    case 'file_delete':
      // 没有文件目标的「文件类」请求只是 permissionLevel 推断出来的类型，不是真文件操作。
      if (fileTarget(request)) return request.type;
      // 无文件目标的只读请求 = 只读协议工具（提醒/会议记录/邮件…）：有对象名就说读什么。
      return request.type === 'file_read' && readObjectLabel(request, t) ? 'read_generic' : 'generic';
    case 'command':
      // 协议工具体内的审批（shadowAdapter）对无 path/url 的只读工具写下 type=command：同样按对象名命名。
      return !request.details.url && readObjectLabel(request, t) ? 'read_generic' : 'generic';
    case 'network':
    case 'mcp':
      return 'network';
    default:
      return 'generic';
  }
}

function folderConsequence(
  request: PermissionRequest,
  p: Translations['decisionCard']['permission'],
  pathContext?: ApprovalPathContext,
): string {
  const access = request.details.requestedAccess ?? request.details.access;
  const copy = access === 'read_write'
    ? p.consequenceFolderReadWrite
    : access === 'read_only'
      ? p.consequenceFolderReadOnly
      : p.consequenceFolderUnknown;
  const target = formatFilePath(redactCredentialText(request.details.path ?? ''), pathContext);
  return copy.replace('{target}', target);
}

/** 宿主 reason 里带内部标识（snake_case / 默认的 "protocol tool X"）时不上卡。 */
function userFacingReason(reason: string | undefined): string | undefined {
  const text = reason?.trim();
  if (!text || /^protocol tool /u.test(text) || /\b[a-z]+(?:_[a-z]+)+\b/u.test(text)) return undefined;
  return redactCredentialText(text);
}

type CalendarReadScopeArgs = {
  action?: unknown;
  from_ms?: unknown;
  to_ms?: unknown;
  calendar?: unknown;
  limit?: unknown;
};

function singleCalendarReadScope(args: CalendarReadScopeArgs, p: Translations['decisionCard']['permission'], language: Language): string {
  if (args.action === 'get_status') return p.calendarReadScopeStatus;
  if (args.action === 'list_calendars') return p.calendarReadScopeCalendars;
  const time = (raw: unknown): string | undefined => {
    const ms = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
    return typeof ms === 'number' && Number.isFinite(ms) ? formatDateTime(ms, language) : undefined;
  };
  const from = time(args.from_ms);
  const to = time(args.to_ms);
  const range = from && to
    ? p.calendarReadRange.replace('{from}', from).replace('{to}', to)
    : from
      ? p.calendarReadRangeFrom.replace('{from}', from)
      : to
        ? p.calendarReadRangeUntil.replace('{to}', to)
        : p.calendarReadRangeDefault;
  const name = typeof args.calendar === 'string' ? redactCredentialText(args.calendar.trim()) : '';
  const calendar = name ? p.calendarReadCalendar.replace('{name}', name) : p.calendarReadAllCalendars;
  const limit = typeof args.limit === 'number' && Number.isFinite(args.limit)
    ? `${p.calendarReadSeparator}${p.calendarReadLimit.replace('{count}', String(args.limit))}`
    : '';
  return `${range}${p.calendarReadSeparator}${calendar}${limit}`;
}

function calendarReadScope(request: PermissionRequest, p: Translations['decisionCard']['permission'], language: Language): string {
  const batch = request.details.calendarBatchReadScopes;
  if (batch && batch.length > 1) {
    return `${p.calendarReadBatchPrefix}\n${batch.map((scope, index) => `${index + 1}. ${singleCalendarReadScope(scope, p, language)}`).join('\n')}`;
  }
  return singleCalendarReadScope(request.details, p, language);
}

function iconFor(kind: ApprovalKind, request: PermissionRequest): React.ReactElement {
  switch (kind) {
    case 'shell':
      // dangerous_command 的警告三角是既有视觉（e2e 基线）；终端图标只给普通 shell 命令。
      return request.type === 'dangerous_command'
        ? getPermissionConfig('dangerous_command').icon as React.ReactElement
        : React.createElement(Terminal, { size: 20 });
    case 'file_read':
    case 'file_write':
    case 'file_edit':
    case 'file_delete':
      return getPermissionConfig(kind).icon as React.ReactElement;
    case 'network':
      return getPermissionConfig(request.type).icon as React.ReactElement;
    case 'folder_access':
      return getPermissionConfig('directory_access').icon as React.ReactElement;
    case 'web_open':
    case 'web_action':
    case 'demo_send':
    case 'web_upload':
    case 'web_clipboard':
      return React.createElement(Globe, { size: 20 });
    case 'memory_draft':
      return React.createElement(FilePenLine, { size: 20 });
    case 'role_setting':
      return React.createElement(Settings2, { size: 20 });
    case 'subtask':
      return React.createElement(Bot, { size: 20 });
    case 'calendar_read':
      return React.createElement(CalendarDays, { size: 20 });
    case 'excel_workbook':
      return React.createElement(FileSpreadsheet, { size: 20 });
    case 'self_wake':
      return React.createElement(AlarmClock, { size: 20 });
    case 'image_read':
      return React.createElement(Image, { size: 20 });
    case 'local_connector':
      return React.createElement(HardDrive, { size: 20 });
    case 'session_task':
      return React.createElement(ClipboardList, { size: 20 });
    case 'read_generic':
    case 'generic':
      return React.createElement(Shield, { size: 20 });
    default:
      return assertNever(kind);
  }
}

export function describeApproval(
  request: PermissionRequest,
  t: Translations,
  language: Language,
  pathContext?: ApprovalPathContext,
): ApprovalDescription {
  const described = describeKind(request, t, language, pathContext);
  const grant = request.details.browserSessionGrant;
  const grantCopy = language === 'en' ? browserSessionGrantEn : browserSessionGrantZh;
  const actionKey = String(request.details.action ?? '');
  const knownGrantAction = Boolean(grantCopy.actions[actionKey]);
  // 站点已解析的授权卡（按站点问句）保持专属文案；站点未解析的网页导航只说「访问这个网址」，
  // 不再借专属卡的「无法确认当前网站」。
  // 站点永远解析不出的页面动作（点击/输入等）或不在 browserSessionGrant 动作表里的动作
  // （如 navigate/screenshot/set_viewport/get_content/launch，NEO-084）同样离开专属卡，
  // 改走通用网页操作卡展示具体动作、URL 与预览，不出空白的「允许进行以下操作？/ 无法确认当前网站」。
  const unresolvablePageAction = described.kind === 'web_action' && !grant?.target
    && (PAGE_INTERACTION_ACTIONS.has(actionKey)
      || (!knownGrantAction && !WINDOW_TAB_CONTROL_ACTIONS.has(actionKey)));
  const dedicatedBrowserCard = Boolean(grant) && !(described.kind === 'web_open' && !grant?.target) && !unresolvablePageAction;
  return dedicatedBrowserCard
    ? { ...described, question: permissionSummary(request, t, language), dedicatedBrowserCard }
    : { ...described, dedicatedBrowserCard };
}

function validBrowserSiteHost(site: unknown): string | null {
  if (typeof site !== 'string' || !site || site === 'unknown') return null;
  if (!/^(?:[a-z0-9._-]+|\[[a-f0-9:.]+\])(?::[0-9]+)?$/iu.test(site) || !URL.canParse(`https://${site}`)) {
    return null;
  }
  return site;
}

// Consequence traces record the effective submitter action, which can differ from the tab origin.
function describeBrowserFormSubmit(request: PermissionRequest): BrowserFormSubmit | undefined {
  const { action, browserSessionGrant } = request.details;
  if ((action !== 'click' && action !== 'click_text' && action !== 'press_key') || browserSessionGrant?.target) return undefined;
  const consequenceSteps = (request.decisionTrace?.steps ?? [])
    .filter((step) => step.rule === 'browser_computer_consequence' && step.result === 'ask');
  for (const { reason } of consequenceSteps) {
    if (typeof reason !== 'object' || reason === null) continue;
    const site = validBrowserSiteHost(reason.metadata?.site);
    if (reason.code === HostReasonCode.PermissionBrowserSubmitClickConfirmationRequired) {
      return { kind: 'button', site };
    }
    if (reason.code === HostReasonCode.PermissionBrowserKeySubmitConfirmationRequired) {
      return site
        ? { kind: 'form', site, method: String(reason.metadata?.method ?? 'GET'), crossOrigin: reason.metadata?.crossOrigin === true, byKey: true }
        : { kind: 'form', site: null, byKey: true };
    }
    if (reason.code === HostReasonCode.PermissionBrowserRelayTargetUnknownConfirmationRequired) {
      return {
        kind: 'relay_unknown',
        site: null,
        byKey: action === 'press_key',
        oldExtension: reason.metadata?.cause === 'old_extension',
      };
    }
  }
  const reasons = consequenceSteps
    .map(({ reason }) => typeof reason === 'string' ? reason : reason?.modelText);
  for (const reason of [...reasons, request.reason]) {
    if (typeof reason !== 'string') continue;
    const known = /^Browser click submits a form \(([A-Z]+) to ([^,)]+?)(, cross-origin)?\) and requires confirmation/u.exec(reason);
    if (known) {
      const [, method, rawSite, crossOrigin] = known;
      const site = validBrowserSiteHost(rawSite);
      if (!site) return { kind: 'form', site: null };
      return { kind: 'form', site, method, crossOrigin: Boolean(crossOrigin) };
    }
    if (reason.startsWith('Browser click may submit a form (target host unknown; live-target probe unavailable) and requires confirmation')) {
      return { kind: 'form', site: null };
    }
  }
  return undefined;
}

function describeKind(
  request: PermissionRequest,
  t: Translations,
  language: Language,
  pathContext?: ApprovalPathContext,
): Omit<ApprovalDescription, 'dedicatedBrowserCard'> {
  const task = describeSessionTaskApproval(request, language);
  if (task) return { kind: 'session_task', ...task, consequence: undefined, icon: iconFor('session_task', request) };
  if (isSessionTaskApproval(request)) {
    const sessionState = useSessionStore.getState?.();
    return {
      kind: 'session_task',
      ...describeFallbackSessionTaskApproval(request, t, {
        todos: sessionState?.todos,
        sessionTasks: sessionState?.sessionTasks,
      }),
      icon: iconFor('session_task', request),
    };
  }
  const kind = classify(request, t);
  const p = t.decisionCard.permission;
  const icon = iconFor(kind, request);
  const url = request.details.url ? redactCredentialText(request.details.url) : undefined;
  const mcpTool = approvalMcpTool(request);
  const mcpTitle = mcpTool && !request.details.localConnector && !request.details.connectorAccess && externalApprovalFunction(mcpTool)
    ? approvalMcpLabel(mcpTool, language) : undefined;

  const reasonLine = (text: string): string => {
    const reason = userFacingReason(request.reason);
    return reason ? `${text}\n${p.reasonLine.replace('{reason}', reason)}` : text;
  };

  switch (kind) {
    case 'shell':
    case 'file_read':
    case 'file_write':
    case 'file_edit':
    case 'file_delete':
    case 'network': {
      const consequence = permissionConsequence(request, t, language, pathContext);
      const title = kind === 'shell' || kind === 'network'
        ? getPermissionTitle(request.type, p)
        : p[FILE_TITLE_KEY[kind]];
      const connector = request.details.connectorAccess;
      const connectorName = connector ? catalogConnectorDisplayName(connector.connectorId, language, connector.connectorName) : '';
      return {
        kind,
        title: mcpTitle ?? title,
        question: connector
          ? (connector.access === 'read' ? p.connectorRead : p.connectorWrite).replace('{connector}', connectorName)
          : permissionSummary(request, t, language),
        consequence: kind === 'shell' ? shellWarning(request, t, consequence) : consequence,
        icon,
      };
    }
    case 'folder_access':
      return {
        kind,
        title: p.titleFolderAccess,
        question: p.questionFolderAccess,
        consequence: reasonLine(folderConsequence(request, p, pathContext)),
        icon,
      };
    case 'web_open':
      return {
        kind,
        title: p.titleWebOpen,
        question: url ? p.questionNetwork.replace('{target}', url) : (actionObjectQuestion(request, t, language) ?? p.genericApprovalQuestion),
        consequence: url ? p.consequenceWebOpen.replace('{target}', url) : undefined,
        icon,
      };
    case 'web_action': {
      const formSubmit = describeBrowserFormSubmit(request);
      const copy = language === 'en' ? browserSessionGrantEn : browserSessionGrantZh;
      const question = formSubmit?.kind === 'relay_unknown'
        ? (formSubmit.byKey ? copy.relayTargetUnknownKeyQuestion : copy.relayTargetUnknownQuestion)
        : formSubmit?.kind === 'button'
          ? (formSubmit.site ? copy.buttonClickQuestion.replace('{site}', formSubmit.site) : copy.buttonClickUnknownQuestion)
          : formSubmit?.site ? copy.formSubmitQuestion.replace('{site}', formSubmit.site)
            : formSubmit ? copy.formSubmitUnknownQuestion : p.questionWebAction;
      return { kind, title: p.titleWebAction, question, consequence: p.consequenceWebAction, icon, formSubmit };
    }
    case 'demo_send': {
      const copy = runCopy(language);
      return { kind, title: copy.title, question: copy.destination + ' ' + request.details.demoSend?.host, consequence: '', icon };
    }
    case 'web_upload': {
      const file = uploadFileName(request) ?? '';
      return { kind, title: p.titleWebUpload, question: p.questionWebUpload.replace('{file}', file), consequence: p.consequenceWebUpload, icon };
    }
    case 'web_clipboard':
      return { kind, title: p.titleWebClipboard, question: p.questionWebClipboard, consequence: p.consequenceWebClipboard, icon };
    case 'memory_draft': {
      const copy = getProposeProjectMemoryPreviewMessages(language);
      return {
        kind,
        title: copy.cardTitle,
        question: request.details.preview?.summary || copy.summaryNoTopic,
        consequence: copy.cardNote,
        icon,
      };
    }
    case 'role_setting':
      return {
        kind,
        title: p.titleRoleSetting,
        question: p.questionRoleSetting,
        // 旧 -> 新复述只由详情区的 preview.summary 展示一次；没有 preview 才退回宿主 reason。
        consequence: request.details.preview?.summary ? undefined : userFacingReason(request.reason),
        icon,
      };
    case 'subtask':
      return { kind, title: p.titleSubtask, question: p.questionSubtask, consequence: undefined, icon };
    case 'calendar_read':
      return { kind, title: p.titleCalendarRead, question: p.questionCalendarRead, consequence: calendarReadScope(request, p, language), icon };
    case 'excel_workbook':
      return { kind, ...describeExcelWorkbookApproval(request, t), icon };
    case 'self_wake':
      return { kind, ...describeSelfWakeApproval(request, t), icon };
    case 'image_read': {
      const file = fileTarget(request);
      const single = typeof file === 'string' && file.trim() ? file : undefined;
      return {
        kind,
        ...describeImageReadApproval(single, language, single ? 0 : imageReadBatchEntries(request.details).length),
        icon,
      };
    }
    case 'local_connector':
      return { kind, ...describeLocalConnectorApproval(request, language), icon };
    case 'read_generic': {
      const label = readObjectLabel(request, t) ?? '';
      return {
        kind,
        title: p.titleReadObject.replace('{label}', label),
        question: p.questionReadObject.replace('{label}', label),
        consequence: undefined,
        icon,
      };
    }
    case 'generic':
      return {
        kind,
        title: mcpTitle ?? p.genericApprovalTitle,
        question: actionObjectQuestion(request, t, language) ?? p.genericApprovalQuestion,
        consequence: undefined,
        icon,
      };
    default:
      return assertNever(kind);
  }
}
