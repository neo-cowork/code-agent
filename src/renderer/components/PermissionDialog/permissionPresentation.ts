import type { Translations } from '../../hooks/useI18n';
import { catalogConnectorDisplayName } from '@shared/utils/catalogConnectorToolLabel';
import type { Language } from '../../i18n';
import type { PermissionRequest } from './types';
import { formatFilePath, isDangerousCommand, type ApprovalPathContext } from './utils';
import { redactCredentialText } from '@shared/security/secretPatterns';
import { humanizeToolPath } from '@shared/utils/humanizeToolPath';
import { PermissionRequestReason } from '@shared/contract';
import { findConnectorToolMetadata } from '@shared/contract/workbenchTools';
import type { RmCommandTargets } from '@shared/rmCommandTargets';
import { isDeleteShellCommand, parseRmTargets } from '@shared/rmCommandTargets';
import { browserSessionGrantEn, browserSessionGrantZh } from '../../i18n/browserSessionGrant';
import { isSandboxEscalation } from './sandboxEscalationPresentation';
import { approvalMcpTool } from './approvalText';

function fileTarget(request: PermissionRequest): string | undefined {
  return request.details.filePath || request.details.path;
}

/**
 * /dev/null 的 basename 是 "null"，进标题会读成空值或普通文件名。
 * 设备节点与 DOS 保留名用完整路径展示，不当文件名截断。
 *
 * 标题是否保留完整路径。比设备白名单宽是**有意的**：多显示路径无害，少显示才误导。
 * 覆盖警告不看这条——只看 host 下发的 `details.targetKind`。
 */
function isDeviceOrSpecialPath(target: string): boolean {
  const normalized = target.replace(/\\/g, '/').replace(/\/+$/u, '');
  const lower = normalized.toLowerCase();
  if (lower === '/dev' || lower.startsWith('/dev/')) return true;
  if (lower === '/proc' || lower.startsWith('/proc/')) return true;
  if (lower === '/private/dev' || lower.startsWith('/private/dev/')) return true;
  if (/^(nul|con|prn|aux|com[1-9]|lpt[1-9])$/i.test(normalized)) return true;
  if (/^\/\/\.\/(nul|con|prn|aux|com[1-9]|lpt[1-9])$/i.test(normalized)) return true;
  return false;
}

function compactFileTarget(target: string, p: Translations['decisionCard']['permission']): string {
  const redacted = redactCredentialText(target);
  if (isDeviceOrSpecialPath(redacted)) return redacted;

  const normalized = redacted.replace(/\\/g, '/');
  const withoutTrailingSlashes = normalized.replace(/\/+$/u, '');
  const withoutTrailingDots = withoutTrailingSlashes.replace(/(?:\/+\.)+$/u, '');
  const name = withoutTrailingDots.split('/').pop();
  if (!/^(?:\/|[a-z]:)/iu.test(normalized)) {
    if (!name || name === '.') return p.targetCurrentFolder;
    if (name === '..') {
      return /^(?:\.\/+)*\.\.$/u.test(withoutTrailingDots) ? p.targetParentFolder : withoutTrailingDots;
    }
  }
  return name || (withoutTrailingSlashes ? '/' : redacted);
}

function isOutsideWorkspace(request: PermissionRequest): boolean {
  return request.boundary?.id === 'file.external_read' || request.boundary?.id === 'file.external_write';
}

// Match complete segments before using the shared target list for display. Unsupported
// syntax can change the command's effects or the meaning of its operands.
const BARE_WORD = String.raw`[^\s"'\\;&|<>$\x60()#{}]+`;
const SINGLE_QUOTED_WORD = String.raw`'[^'\\\r\n]+'`;
const DELETE_WORD = String.raw`${BARE_WORD}|"[^"\\$\x60\r\n]+"|${SINGLE_QUOTED_WORD}`;
const ECHO_WORD = String.raw`"(?:\$\?|[^"\\$\x60\r\n])*"|\$\?|${BARE_WORD}|${SINGLE_QUOTED_WORD}`;
const QUIET_REDIRECT = String.raw`(?:2>&1|[12]?>[ \t]*/dev/null)`;
const DELETE_SEGMENT = new RegExp(
  String.raw`[ \t]*(?:rm[ \t]+(?<options>(?:(?:-[fvrR]+|--force|--recursive)[ \t]+)*)(?<endOptions>--[ \t]+)?(?<operands>(?:${DELETE_WORD})(?:[ \t]+(?:${DELETE_WORD}))*?)`
  + String.raw`|cd[ \t]+(?<directory>${DELETE_WORD})(?=[ \t;&]|$)|echo(?:[ \t]+(?:${ECHO_WORD}))*|ls(?:[ \t]+(?:${DELETE_WORD}))*|pwd|true)`
  + String.raw`(?:[ \t]*${QUIET_REDIRECT})*[ \t]*(?<separator>&&|;|$)`,
  'gyu',
);
const GLOB_PATTERN = /[*?]|\[[^\]]+\]/u;

function displayableDeleteTargets(command: string, parsed: RmCommandTargets) {
  const operands: { path: string; relative: boolean; literalHomePrefix: boolean; glob: boolean }[] = [];
  let directory: string | undefined;
  let leftDirectoryChain = false;
  let hasAmbiguousDirectory = false;
  let hasRmOptions = false;
  let consumed = 0;
  const words = new RegExp(DELETE_WORD, 'gu');
  const trimmed = command.trimEnd();
  for (const { index, 0: segment, groups } of trimmed.matchAll(DELETE_SEGMENT)) {
    if (index !== consumed || !groups) return undefined;
    if (groups.directory) {
      if (index !== 0 || groups.separator !== '&&') return undefined;
      directory = groups.directory.replace(/^(["'])(.*)\1$/u, '$2');
      const knownDirectory = /^(?:\/|\.\.?\/)/u.test(directory) || groups.directory.startsWith('~/');
      if (!knownDirectory || /[*?[{\x60$]/u.test(directory)) return undefined;
    }
    if (groups.options) hasRmOptions = true;
    for (const [word] of (groups.operands ?? '').matchAll(words)) {
      const quoted = word.startsWith('"') || word.startsWith("'");
      const path = parsed.targets[operands.length];
      if (path !== (quoted ? word.slice(1, -1) : word)) return undefined;
      if (!groups.endOptions && path !== '-' && path.startsWith('-')) return undefined;
      if (!quoted && path.startsWith('~') && !path.startsWith('~/')) return undefined;
      const usesHomePrefix = path.startsWith('~/');
      const relative = !path.startsWith('/') && (quoted || !usesHomePrefix);
      if (leftDirectoryChain && relative) hasAmbiguousDirectory = true;
      operands.push({ path, relative, literalHomePrefix: quoted && usesHomePrefix, glob: !quoted && GLOB_PATTERN.test(word) });
    }
    // A semicolon starts a new list that can run even after cd fails.
    if (directory && groups.separator === ';') leftDirectoryChain = true;
    consumed += segment.length;
    if (groups.separator === '&&' && consumed === trimmed.length) return undefined;
  }
  if (consumed !== trimmed.length || operands.length !== parsed.targets.length) return undefined;
  const prefix = directory && !hasAmbiguousDirectory ? directory.replace(/\/$/u, '') : undefined;
  return {
    operands: operands.map(({ path, relative, literalHomePrefix, glob }) => {
      const directoryPrefix = prefix !== undefined && relative ? `${prefix}/` : literalHomePrefix ? './' : '';
      return { path: `${directoryPrefix}${path}`, glob };
    }),
    hasAmbiguousDirectory,
    hasRmOptions,
  };
}

function hasSingleFileDeleteFlag(request: PermissionRequest): boolean {
  return request.type === 'command' && request.details.commandSecurityFlags?.includes('single_file_delete') === true;
}

function exactSingleDeleteTarget(command: string, parsed = parseRmTargets(command)) {
  if (!parsed.exact || parsed.recursive || parsed.targets.length !== 1) return undefined;
  const display = displayableDeleteTargets(command, parsed);
  if (!display || display.hasAmbiguousDirectory) return undefined;
  return { path: display.operands[0].path, hasRmOptions: display.hasRmOptions };
}

export function singleFileDeleteName(request: PermissionRequest): string | undefined {
  if (request.type !== 'command' || isHighRiskCommandRequest(request)) return undefined;
  const target = exactSingleDeleteTarget(request.details.command ?? '');
  if (!target || target.hasRmOptions) return undefined;
  const name = target.path.split(/[\\/]/u).pop();
  return name ? redactCredentialText(name) : undefined;
}

function isFlaggedOrRecursiveDeletionRequest(request: PermissionRequest): boolean {
  const flags = request.details.commandSecurityFlags ?? [];
  return request.type === 'file_delete'
    || flags.some((flag) => /delete|sudo_rm/u.test(flag))
    || /\brm\s+-(?:[^\s]*r[^\s]*f|[^\s]*f[^\s]*r)\b/u.test(request.details.command ?? '');
}

function isDeletionRequest(request: PermissionRequest): boolean {
  return isFlaggedOrRecursiveDeletionRequest(request)
    || isDeleteShellCommand(request.details.command ?? '');
}

/**
 * 安全默认的唯一判据：删除/不可逆、工作区外写入、显式警告，以及高风险命令
 * 都默认突出拒绝动作。展示层只消费结论，不再各自拼一套风险条件。
 */
export function isSafeDefaultDeny(request: PermissionRequest): boolean {
  const commandRisk = request.details.commandRiskLevel;
  return isDeletionRequest(request)
    || request.boundary?.id === 'file.external_write'
    || request.dangerLevel === 'warning'
    || request.dangerLevel === 'danger'
    || commandRisk === 'high'
    || commandRisk === 'critical';
}

/**
 * 卡片「危险红卡」判据的请求形状部分（PermissionCard 的 isDangerous 去掉 editable
 * 与 request-null 两个卡片态）。后果行的按应用抑制必须与标题/正文用同一把尺：
 * 两处各拼一套条件迟早漂移回「标题说应用、后果行说命令」。
 */
export function isDangerousRequestShape(request: PermissionRequest): boolean {
  return request.dangerLevel === 'danger'
    || request.type === 'dangerous_command'
    || (request.type === 'command' && isDangerousCommand(request.details.command));
}

/** 高危命令：卡面保留风险后果和危险标识，命令原文可展开核对。 */
export function isHighRiskCommandRequest(request: PermissionRequest): boolean {
  const risk = request.details.commandRiskLevel;
  return request.type === 'dangerous_command'
    || request.dangerLevel === 'danger'
    || (request.type === 'command' && (risk === 'high' || risk === 'critical'));
}

function isGenericCommandRequest(request: PermissionRequest): boolean {
  return request.type === 'command'
    && request.tool.trim().toLowerCase() !== 'bash'
    // App-specific consent keeps its existing force-confirm command warning.
    && !request.details.targetApp?.name
    && !request.details.command;
}

const MAX_OBJECT_PREVIEW_CHARS = 60;

function sanitizeObjectLabel(raw: string): string | undefined {
  const collapsed = redactCredentialText(raw).replace(/\s+/gu, ' ').trim();
  if (!collapsed) return undefined;
  return collapsed.length > MAX_OBJECT_PREVIEW_CHARS
    ? `${collapsed.slice(0, MAX_OBJECT_PREVIEW_CHARS - 1)}…`
    : collapsed;
}

export function commandPurpose(request: PermissionRequest): string | undefined {
  const { command, description } = request.details;
  if (!command || !description || request.tool.toLowerCase() !== 'bash' || isHighRiskCommandRequest(request)) return;
  const purpose = sanitizeObjectLabel(description);
  if (purpose && !command.includes(purpose) && !description.includes(command) && !/[\n`{};]/u.test(description)) return purpose;
}

function firstRecipientFromRawArgs(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const first = value.split(/[,;\n]/u).map((part) => part.trim()).find(Boolean);
    return first ? sanitizeObjectLabel(first) : undefined;
  }
  if (Array.isArray(value)) {
    const first = value.find((item): item is string => typeof item === 'string' && item.trim().length > 0);
    return first ? sanitizeObjectLabel(first) : undefined;
  }
  return undefined;
}

function extractSafeObjectFromRecord(record: Record<string, unknown> | undefined): string | undefined {
  if (!record) return undefined;
  for (const key of ['title', 'subject'] as const) {
    const val = record[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      const clean = sanitizeObjectLabel(val);
      if (clean) return clean;
    }
  }
  const recipient = firstRecipientFromRawArgs(record.to);
  if (recipient) return recipient;
  if (typeof record.name === 'string' && record.name.trim().length > 0) {
    const clean = sanitizeObjectLabel(record.name);
    if (clean) return clean;
  }
  return undefined;
}

function extractSafeObject(request: PermissionRequest): string | undefined {
  const fromRawArgs = extractSafeObjectFromRecord(request.rawArgs);
  if (fromRawArgs) return fromRawArgs;
  const fromDetails = extractSafeObjectFromRecord(request.details as Record<string, unknown> | undefined);
  if (fromDetails) return fromDetails;
  if (typeof request.argsPreview === 'string' && request.argsPreview.trim().length > 0) {
    // 宿主按「 · 」拼接参数预览各段；段内的逗号、分号是正文本身，切开会把半句话当成对象。
    const firstSegment = request.argsPreview
      .split(' · ')
      .map((seg) => seg.trim())
      .find(Boolean);
    if (firstSegment) {
      return sanitizeObjectLabel(firstSegment);
    }
  }
  return undefined;
}

/**
 * 共享的「动作 + 对象」一句话问句，在回落到无内容兜底句前由 permissionSummary 与 describeKind 共用。
 * 绝不暴露原始工具名；对象经 redactCredentialText 脱敏。
 */
export function actionObjectQuestion(
  request: PermissionRequest,
  t: Translations,
  language: Language,
): string | undefined {
  const p = t.decisionCard.permission;
  const meta = findConnectorToolMetadata(request.tool);
  const rawAction = meta?.action ? (language === 'en' ? meta.action.en : meta.action.zh) : undefined;
  const action = rawAction
    ? (language === 'en' ? rawAction.charAt(0).toUpperCase() + rawAction.slice(1) : rawAction)
    : undefined;
  const object = extractSafeObject(request);
  if (action && object) {
    return p.questionActionWithObject.replace('{action}', action).replace('{object}', object);
  }
  if (action) {
    return p.questionActionOnly.replace('{action}', action);
  }
  if (object) {
    return p.questionObjectOnly.replace('{object}', object);
  }
  return undefined;
}

export function permissionSummary(request: PermissionRequest, t: Translations, language: Language): string {
  const browser = request.details.browserSessionGrant;
  const copy = language === 'en' ? browserSessionGrantEn : browserSessionGrantZh;
  const action = copy.actions[request.details.action ?? ''];
  if (browser && action) return copy.question.replace('{action}', action)
    .replace('{site}', browser.target?.slice(browser.target.indexOf('@') + 1) ?? copy.unknownSite);

  const p = t.decisionCard.permission;
  const send = request.details.screenshotSend;
  if (request.tool === 'screenshot.analyze' && send) {
    return p.screenshotSend[send.scope].replace('{recipient}', () => `${send.provider} / ${send.model}`);
  }
  if (isGenericCommandRequest(request)) return actionObjectQuestion(request, t, language) ?? p.genericApprovalQuestion;
  const target = fileTarget(request);
  const compactTarget = target ? compactFileTarget(target, p) : undefined;
  // 工作区外是凭据/隐私外泄与误写的关键信号：读、写、改、删的问句都带限定，不只靠后果行。
  const qualifier = isOutsideWorkspace(request) ? p.workspaceOutsideQualifier : '';
  const deleteName = singleFileDeleteName(request);
  if (deleteName) return p.questionFileDelete.replace('{target}', () => deleteName);
  if (
    request.reasonCode === PermissionRequestReason.UncertainWriteTargetWithPathDeny
    && !isFlaggedOrRecursiveDeletionRequest(request)
  ) {
    return p.questionUncertainWriteTarget;
  }
  switch (request.type) {
    case 'file_read':
      return compactTarget
        ? p.questionFileRead.replace('{target}', `${compactTarget}${qualifier}`)
        : (actionObjectQuestion(request, t, language) ?? p.questionFallback);
    case 'file_write':
      return compactTarget
        ? p.questionFileWrite.replace('{target}', `${compactTarget}${qualifier}`)
        : (actionObjectQuestion(request, t, language) ?? p.questionFallback);
    case 'file_edit':
      return compactTarget
        ? p.questionFileEdit.replace('{target}', `${compactTarget}${qualifier}`)
        : (actionObjectQuestion(request, t, language) ?? p.questionFallback);
    case 'file_delete':
      return compactTarget
        ? p.questionFileDelete.replace('{target}', `${compactTarget}${qualifier}`)
        : (actionObjectQuestion(request, t, language) ?? p.questionFallback);
    case 'command':
    case 'dangerous_command': {
      const { command } = request.details;
      if (command && request.tool.toLowerCase() === 'bash' && !isHighRiskCommandRequest(request)) {
        if (/^\s*(?:node|python3?|ruby)\s/u.test(command)) return p.commandScript;
      }
      return p.questionCommand;
    }
    case 'network': {
      // N-HTTPREQ-CONNECTOR-CARD-DISCLOSE：连接器令牌写不是普通「访问 URL」——请求会以
      // 用户已连接应用的身份发出，问句必须点名连接器与「以你的身份」，URL 详情交给披露块。
      const connectorName = request.details.connectorTokenAttached === true && request.boundary?.connectorName
        ? (language === 'en' ? request.boundary.connectorNameEn ?? request.boundary.connectorName : request.boundary.connectorName)
        : undefined;
      if (connectorName) {
        return p.questionConnectorWrite.replace('{connector}', connectorName);
      }
      // Only the MCP wrapper's server/tool fields mean an external tool call; elsewhere
      // they are argument names (same gate as the card title).
      return approvalMcpTool(request)
        ? p.questionMcpGeneric
        : request.details.url
          ? p.questionNetwork.replace('{target}', redactCredentialText(request.details.url))
          : (actionObjectQuestion(request, t, language) ?? p.questionFallback);
    }
    case 'mcp':
      return p.questionMcpGeneric;
    default:
      return actionObjectQuestion(request, t, language) ?? p.questionFallback;
  }
}

function fileCountText(count: number | undefined, t: Translations): string {
  if (count === undefined) return '';
  const p = t.decisionCard.permission;
  return (count === 1 ? p.fileCountOne : p.fileCount).replace('{count}', String(count));
}

/**
 * 删除后果行的文件数口径（N-FIX-APPROVAL-CARD-DELETE-COUNT-UNDERSTATED）：
 * 与宿主 details.affectedFileCount 共用 shared/rmCommandTargets 的同一套解析——
 * 宿主盘点的真实计数优先；解析确切且非递归时目标数即文件数；file_delete 工具
 * 请求单目标仍是 1。其余（通配符、变量展开、管道喂入、无宿主盘点的递归多目标）
 * 一律不写数字：能判定不止一个就改说「多个文件」，解析不出目标就什么都不写，
 * 绝不许退回误导性的「约 1 个文件」。
 */
function deletionCountText(request: PermissionRequest, parsed: RmCommandTargets, t: Translations): string {
  const hostCount = request.details.affectedFileCount;
  if (hostCount !== undefined) return fileCountText(hostCount, t);
  const emptyDirCount = parsed.emptyDirTargets ?? 0;
  const fileTargetCount = Math.max(0, parsed.targets.length - emptyDirCount);
  if (parsed.exact && !parsed.recursive && parsed.targets.length > 0) {
    return fileTargetCount > 0 ? fileCountText(fileTargetCount, t) : '';
  }
  if (request.type === 'file_delete' && request.details.affectedPath) return fileCountText(1, t);
  if (fileTargetCount > 1 || (!parsed.exact && fileTargetCount > 0)) {
    return t.decisionCard.permission.fileCountMany;
  }
  return '';
}

/** 多目标删除后果行最多点名几个目标，其余并进「等 N 个」。 */
const DELETE_NAMED_TARGET_LIMIT = 3;

/**
 * 多目标 rm 的后果句（FB-1618）：宿主的 affectedPath 只是第一个目标、计数却是全部
 * 目标之和，照抄就成了「一个名字、三个文件」。目标清单确切时按命令顺序点名前 3 个，
 * 超出的写「等 N 个」。通配符按匹配范围展示，无法静态描述的目标则回退到通用后果句。
 */
function multiTargetDeletionConsequence(
  request: PermissionRequest,
  parsed: RmCommandTargets,
  t: Translations,
  pathContext?: ApprovalPathContext,
): string | undefined {
  const total = parsed.targets.length;
  const p = t.decisionCard.permission;
  const display = displayableDeleteTargets(request.details.command ?? '', parsed);
  const format = ({ path }: { path: string }) => formatFilePath(redactCredentialText(path), pathContext);
  if (!parsed.exact) {
    const operands = display?.operands;
    const patterns = operands?.filter(({ glob }) => glob);
    if (!operands || !patterns?.length) return p.consequenceDeleteUnnamed;
    const scope = p.consequenceDeleteGlobScope.replace('{patterns}', () => (
      patterns.map(format).join(p.consequenceDeleteNameJoiner)
    ));
    const names = operands.filter(({ glob }) => !glob).map(format).join(p.consequenceDeleteNameJoiner);
    const named = names
      ? p.consequenceDeleteNamesAndScope.replace('{names}', () => names).replace('{scope}', () => scope)
      : scope;
    return p.consequenceDelete.replace('{target}', () => named).replace('{count}', '');
  }
  if (total === 0 || (total === 1 && !display?.hasAmbiguousDirectory)) return undefined;
  const targets = display?.operands ?? parsed.targets.map((path) => ({ path }));
  const names = targets
    .slice(0, DELETE_NAMED_TARGET_LIMIT)
    .map(format)
    .join(p.consequenceDeleteNameJoiner);
  const named = total > DELETE_NAMED_TARGET_LIMIT
    ? p.consequenceDeleteNamesMore
      .replace('{total}', String(total))
      .replace('{rest}', String(total - DELETE_NAMED_TARGET_LIMIT))
      .replace('{names}', () => names)
    : names;
  return p.consequenceDelete
    .replace('{target}', () => named)
    .replace('{count}', deletionCountText(request, parsed, t));
}

/** 与 rmCommandTargets 的 INDETERMINATE_TARGET_CHARS 同一组：这些字展开后不是一个确定路径。 */
const INDETERMINATE_REDIRECT_CHARS = /[*?[{`$]/u;

/**
 * 没有 rm 操作数、但有写重定向时，壳仍会截断或写入落点。用写入句点名那个文件，
 * 不许说「不会删除任何文件」。落点不确切时不写文件个数。
 */
function writeRedirectConsequence(
  parsed: RmCommandTargets,
  t: Translations,
  pathContext?: ApprovalPathContext,
): string | undefined {
  const paths = parsed.writeRedirects;
  if (!paths || paths.length === 0) return undefined;
  const p = t.decisionCard.permission;
  const indeterminate = paths.some((path) => INDETERMINATE_REDIRECT_CHARS.test(path));
  const visible = paths.slice(0, DELETE_NAMED_TARGET_LIMIT);
  const names = visible
    .map((path) => formatFilePath(redactCredentialText(path), pathContext))
    .join(p.consequenceDeleteNameJoiner);
  const named = !indeterminate && paths.length > DELETE_NAMED_TARGET_LIMIT
    ? p.consequenceDeleteNamesMore
      .replace('{total}', String(paths.length))
      .replace('{rest}', String(paths.length - DELETE_NAMED_TARGET_LIMIT))
      .replace('{names}', () => names)
    : names;
  return p.consequenceWrite
    .replace('{target}', () => named)
    .replace('{count}', indeterminate ? '' : fileCountText(paths.length, t));
}

function formatDeletionConsequence(
  request: PermissionRequest,
  parsedRmTargets: RmCommandTargets,
  safeTarget: string | undefined,
  t: Translations,
  pathContext?: ApprovalPathContext,
): string {
  const p = t.decisionCard.permission;
  const multiTarget = multiTargetDeletionConsequence(request, parsedRmTargets, t, pathContext);
  if (multiTarget !== undefined) return multiTarget;
  if (!safeTarget) {
    if (
      parsedRmTargets.targets.length === 0
      && parsedRmTargets.exact
      && isDeleteShellCommand(request.details.command ?? '')
    ) {
      return writeRedirectConsequence(parsedRmTargets, t, pathContext) ?? p.consequenceDeleteNoTarget;
    }
    return p.consequenceDeleteUnnamed;
  }
  return p.consequenceDelete
    .replace('{target}', () => safeTarget)
    .replace('{count}', deletionCountText(request, parsedRmTargets, t));
}

export function permissionConsequence(
  request: PermissionRequest,
  t: Translations,
  language: Language,
  pathContext?: ApprovalPathContext,
): string | undefined {
  // 沙盒放宽卡的问句已经说明放开哪一个文件或目录，不再叠命令后果行。
  if (isSandboxEscalation(request)) return undefined;
  // 按应用授权卡（appGrantCard && !isDangerous，判据与 PermissionCard 同源）问的是
  // 「要不要让 Neo 操作这个应用」，命令风险后果行会把刚统一的口径撕回去：标题与
  // 正文都说应用，后果行回头说命令。该卡不渲染命令后果行——问题句已把授权语义说尽。
  if (request.details.targetApp?.name && request.forceConfirm !== true && !isDangerousRequestShape(request)) {
    return undefined;
  }
  const p = t.decisionCard.permission;
  if (isGenericCommandRequest(request)) return undefined;
  const command = request.details.command ?? '';
  const parsedRmTargets = parseRmTargets(command);
  if (request.type === 'command' || request.type === 'dangerous_command') {
    const deletion = exactSingleDeleteTarget(command, parsedRmTargets);
    if (deletion) {
      const { path } = deletion;
      const name = singleFileDeleteName(request);
      const target = name && hasSingleFileDeleteFlag(request) && !pathContext?.homeDir
        ? name
        : formatFilePath(redactCredentialText(path), pathContext);
      const count = path !== parsedRmTargets.targets[0] || hasSingleFileDeleteFlag(request)
        ? ''
        : deletionCountText(request, parsedRmTargets, t);
      return p.consequenceDelete.replace('{count}', count).replace('{target}', () => target);
    }
  }
  const target = request.details.affectedPath
    || fileTarget(request)
    || parsedRmTargets.targets[0];
  const redactedTarget = target ? redactCredentialText(target) : undefined;
  const safeTarget = redactedTarget ? formatFilePath(redactedTarget, pathContext) : undefined;
  // 写入类后果句里的上传 / 临时目录路径用位置词显示（含 .. 的路径原样）；删除后果句保持原口径。
  const humanTarget = redactedTarget ? humanizeToolPath(redactedTarget, language, request.details.pathDisplay) : undefined;
  const isHumanized = Boolean(humanTarget && redactedTarget && humanTarget !== redactedTarget);
  const writeTarget = isHumanized ? humanTarget : safeTarget;
  // 写入分支保持单文件口径：写类请求只动 path/filePath 指向的那一个文件。
  const writeCount = request.details.affectedFileCount ?? (safeTarget ? 1 : undefined);

  if (isFlaggedOrRecursiveDeletionRequest(request)) {
    return formatDeletionConsequence(request, parsedRmTargets, safeTarget, t, pathContext);
  }
  if (
    request.details.targetKind === 'device'
    && (request.type === 'file_write' || request.type === 'file_edit')
  ) {
    // Append 直写穿透：内容送达设备、节点保留；其余写类工具是原子替换，节点本身被换下。
    if (request.tool === 'Append') {
      return p.consequenceDeviceAppend.replace('{target}', writeTarget ?? p.targetFallback);
    }
    const copy = isOutsideWorkspace(request) ? p.consequenceDeviceOutside : p.consequenceDevice;
    return copy.replace('{target}', writeTarget ?? p.targetFallback);
  }
  if (request.reasonCode === PermissionRequestReason.UncertainWriteTargetWithPathDeny) {
    return p.consequenceUncertainWriteTarget;
  }
  if (request.boundary?.id === 'file.external_read') {
    return p.consequenceReadOutside.replace('{target}', target ? compactFileTarget(target, p) : p.targetFallback);
  }
  if (request.boundary?.id === 'file.external_write') {
    const template = request.details.targetKind === 'absent' ? p.consequenceOutsideNew : p.consequenceOutside;
    return template
      .replace('{target}', writeTarget ?? p.targetFallback)
      .replace('{count}', fileCountText(writeCount, t));
  }
  if (request.details.connectorAccess?.access === 'write' || request.riskClass === 'external'
    || request.boundary?.id === 'connector.external_write'
    || (request.type === 'network' && request.details.method && !['GET', 'HEAD', 'OPTIONS'].includes(request.details.method.toUpperCase()))) {
    const connector = request.details.connectorAccess;
    const endpoint = (connector && catalogConnectorDisplayName(connector.connectorId, language, connector.connectorName))
      || request.details.url
      || p.externalServiceFallback;
    return p.consequenceNetwork.replace('{target}', redactCredentialText(endpoint));
  }
  if (request.type === 'file_write' || request.type === 'file_edit') {
    if (request.details.targetKind === 'absent') return undefined;
    const compactWriteTarget = isHumanized
      ? humanTarget
      : (redactedTarget ? formatFilePath(redactedTarget, pathContext, 60) : undefined);
    return p.consequenceWrite
      .replace('{target}', compactWriteTarget ?? p.targetFallback)
      .replace('{count}', fileCountText(writeCount, t));
  }
  if (request.type === 'command' || request.type === 'dangerous_command') {
    const securityFlags = request.details.commandSecurityFlags ?? [];
    const networkOnlyFlags = securityFlags.length > 0 && securityFlags.every((flag) => (
      flag === 'egress_private_host'
      || flag === 'egress_loopback_readonly'
      || flag === 'egress_unresolvable_target'
    ));
    if (request.dangerLevel !== 'danger' && networkOnlyFlags) {
      return securityFlags.includes('egress_loopback_readonly')
        ? p.consequenceLocalNetworkProbe
        : p.consequencePrivateNetworkCommand;
    }
    if (isHighRiskCommandRequest(request)) return p.consequenceHighRiskCommand;
    // 分类器点了名的两类（#1611）：推到 Git 远端是外发，读凭据路径是隐私，卡面必须说出来。
    const classifierRules = request.decisionTrace?.steps.map((step) => step.rule) ?? [];
    if (classifierRules.includes('B1: sensitive_credential_read')) return p.consequenceCredentialReadCommand;
    if (classifierRules.includes('B1: git_remote_or_credential_write')) return p.consequenceGitRemoteWriteCommand;
    // 不带 -rf 的删除命令（plain rm / rm -v / rm *.log / rmdir / unlink，含 &&/; 链式调用）
    // 宿主不打删除旗标；放在高危/凭据/Git 远端三条之后，确保组合命令（如 `git push && rm a b`）
    // 不顶掉原有风险警告。
    if (isDeleteShellCommand(request.details.command ?? '')) {
      return formatDeletionConsequence(request, parsedRmTargets, safeTarget, t, pathContext);
    }
    // 其余命令（含宿主标 unknown 的——那只表示「不在已知安全名单里」，不是风险结论）不套泛泛的警告。
  }
  return undefined;
}
