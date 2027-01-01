import { BROWSER_CAPACITY_GUARD } from '../../shared/constants/circuitBreaker';
import * as os from 'os';
import path from 'node:path';
import type { Message, ToolResult } from '../../shared/contract';
import { HostReasonCode } from '../../shared/contract/permission';
import type { MailSendBlockedBy, SessionTaskDeliveryFailure } from '../../shared/constants/sessionCommandCenter';
import { isApprovedRmTaskShellCommand } from '../security/approvedRmCommandMatch';
import { commandWordsFromParse } from '../security/commandParse';
import { compileReadOnlyProbePlan } from '../security/readOnlyProbePlan';
import { isAttendedRefusal } from '../permissions/envAssist/nativeToolPermission';
import { getToolResolver } from '../tools/dispatch/toolResolver';
import { isBashToolName } from '../tools/toolNames';
import { shortenDisplayPaths } from '../agent/workspacePathDisplay';
import { formatMailSendBlockedReceipt, formatSessionTaskCommandFailed } from '../../shared/constants/sessionCommandCenter';
import { isPlanningBookkeepingToolName } from '../../shared/utils/planningToolNames';

export type TaskDeliveryFailure = SessionTaskDeliveryFailure | 'write_failed' | 'user_denied' | 'command_failed';

const FAILED_COMMAND_MAX_CHARS = 200;
const FAILED_REASON_MAX_CHARS = 120;

function terminalDeliveryFailure(messages: readonly Message[]): SessionTaskDeliveryFailure | undefined {
  let lastResult: ToolResult | undefined;
  let lastExecutedResult: ToolResult | undefined;
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      lastResult = result;
      if (result.metadata?.skipped !== true) lastExecutedResult = result;
    }
  }
  if (lastExecutedResult?.success === false && lastExecutedResult.metadata?.code === BROWSER_CAPACITY_GUARD.CODE) {
    const call = messages.flatMap((message) => message.toolCalls ?? [])
      .find(({ id }) => id === lastExecutedResult.toolCallId);
    if (call?.name === 'Browser' || call?.name === 'browser_action') return 'browser_capacity';
  }
  if (!lastResult || lastResult.success) return undefined;
  if (lastResult.metadata?.repairExhausted === true) return 'repair_exhausted';
  const hostReason = lastResult.metadata?.hostReason as { code?: unknown } | undefined;
  if (hostReason?.code === HostReasonCode.PermissionDeniedTimeout) return 'approval_timeout';
  return undefined;
}

/**
 * 证明得了只读的 Bash 成功不算执行进展。
 * 命令缺失或不是字符串时无法证明只读；文法认不出或 win32 时编译返回 null。两种都仍算进展。
 */
function bashExecuteSuccessCounts(command: unknown): boolean {
  if (typeof command !== 'string') return true;
  return compileReadOnlyProbePlan(command, { homeDir: os.homedir(), platform: process.platform }) === null;
}

/** 成功的执行类工具是否算「有进展」：证明得了只读的 Bash 不算。判决与失败文案共用这一条清零规则。 */
function executeSuccessClearsFailure(toolName: string, command: unknown): boolean {
  return !isBashToolName(toolName) || bashExecuteSuccessCounts(command);
}

// 只记最近一次成功的独立 rm。复合命令的退出码不能证明 rm 成功，缺少工作目录时不猜相对路径。
function removedTargets(toolName: string, command: unknown, result: ToolResult): ReadonlySet<string> | undefined {
  if (result.metadata?.skipped === true || result.metadata?.executionStarted === false) return undefined;
  if (!isBashToolName(toolName) || typeof command !== 'string' || !/\brm\b/.test(command)) return undefined;
  const words = commandWordsFromParse(command);
  if (!words || !['rm', '/bin/rm', '/usr/bin/rm'].includes(words[0])) return undefined;
  const targets = words.slice(1).filter(word => path.isAbsolute(word) || word.startsWith('~/'))
    .map(word => word.startsWith('~/') ? path.join(os.homedir(), word.slice(2)) : word);
  return isApprovedRmTaskShellCommand(command, undefined, targets) ? new Set(targets) : undefined;
}

function countsAsCommandFailure(toolName: string, command: unknown, result: ToolResult, removed: ReadonlySet<string> | undefined): boolean {
  if (!isBashToolName(toolName) || result.metadata?.code !== 'COMMAND_FAILED') return false;
  if (!removed || typeof command !== 'string') return true;
  const plan = compileReadOnlyProbePlan(command, { homeDir: os.homedir(), platform: process.platform });
  if (plan?.steps.length !== 1) return true;
  const { cmd } = plan.steps[0];
  const output = typeof result.metadata.output === 'string' ? result.metadata.output.trim() : '';
  const error = result.error?.trim() ?? '';
  // test -e 和 [ -e ] 判假时只有退出码 1，没有诊断文本。
  if (cmd.kind === 'test') {
    if (cmd.flag !== '-e' || !removed.has(cmd.path)) return true;
    if (!output && error === 'Command failed with exit code 1') return false;
  } else {
    if (cmd.kind !== 'ls' && cmd.kind !== 'stat') return true;
    if (!cmd.paths.length || !cmd.paths.every(target => removed.has(target))) return true;
  }
  // 权限错误、混合错误、空输出等均不能证明文件已不存在。
  const diagnostic = output || error.replace(/^Command failed with exit code \d+\r?\n/, '');
  return !diagnostic.split(/\r?\n/).every(line => /(?:^|: )No such file or directory$/.test(line));
}

function isDeliverableProgressSuccess(
  toolName: string,
  command: unknown,
  result: ToolResult,
  permissionLevel: string | undefined,
): boolean {
  if (!result.success || isPlanningBookkeepingToolName(toolName)) return false;
  if (result.metadata?.code === 'SENSITIVE_STEP_HANDBACK' && result.metadata.executionStarted === false) return false;
  if (permissionLevel === 'write') return true;
  return permissionLevel === 'execute' && executeSuccessClearsFailure(toolName, command);
}

export function hasDeliverableProgress(messages: readonly Message[]): boolean {
  const toolCallsById = new Map<string, { name: string; command: unknown }>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) {
      toolCallsById.set(call.id, { name: call.name, command: call.arguments?.command });
    }
  }
  const resolver = getToolResolver();
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      const call = toolCallsById.get(result.toolCallId);
      if (!call) continue;
      if (isDeliverableProgressSuccess(call.name, call.command, result, resolver.getDefinition(call.name)?.permissionLevel)) {
        return true;
      }
    }
  }
  return false;
}

function hasUnrecoveredDeliverableCheckFailure(messages: readonly Message[]): boolean {
  const foregroundRun = messages.some((message) => message.role === 'user' && message.isMeta !== true);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'assistant') {
      if (foregroundRun && message.isMeta === true) continue;
      return (message.metadata?.deliverableCheckFailure?.kinds.length ?? 0) > 0;
    }
    if (message.role === 'user' && (!foregroundRun || message.isMeta !== true)) return false;
  }
  return false;
}

/** The user's own turn (not one Neo started itself) ended with a reply written after the last tool result. */
function isUserTurnWithReply(messages: readonly Message[]): boolean {
  const [first] = messages;
  if (first?.role !== 'user' || first.isMeta || first.metadata?.relayedInput) return false;
  const lastResult = messages.findLastIndex((message) => (message.toolResults?.length ?? 0) > 0);
  return messages.slice(lastResult + 1).some((message) => message.role === 'assistant' && !message.isMeta
    && !message.metadata?.envAssist && !message.metadata?.agentError && message.content.trim() !== '');
}

export function getTaskDeliveryFailure(
  messages: readonly Message[],
  deliverableArtifactCount: number,
  /** attended: the host knows the user is at this session. Missing means it does not know, and every failed write counts. */
  options: { attended?: boolean } = {},
): TaskDeliveryFailure | undefined {
  const terminalFailure = terminalDeliveryFailure(messages);
  if (terminalFailure && deliverableArtifactCount === 0) return terminalFailure;

  const toolCallsById = new Map<string, { name: string; arguments: Record<string, unknown> }>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) {
      toolCallsById.set(call.id, { name: call.name, arguments: call.arguments });
    }
  }

  let mailSendBlocked = false;
  let mailSent = false;
  let writeSucceeded = false;
  let executeSucceeded = false;
  let writeFailed = false;
  let planningWriteFailed = false;
  let nonPlanningToolSucceeded = false;
  let writeDeniedByUser = false;
  let executeDeniedByUser = false;
  let commandFailed = false;
  let removed: ReadonlySet<string> | undefined;
  let directoryNoProject = false;
  const refusalWasAnswered = options.attended === true && isUserTurnWithReply(messages);
  const resolver = getToolResolver();
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      const call = toolCallsById.get(result.toolCallId);
      if (!call) continue;
      const toolName = call.name;
      const isPlanning = isPlanningBookkeepingToolName(toolName);
      const handbackWithoutExecution = result.metadata?.code === 'SENSITIVE_STEP_HANDBACK'
        && result.metadata.executionStarted === false;
      if (!isPlanning && result.success && result.metadata?.skipped !== true && !handbackWithoutExecution) {
        nonPlanningToolSucceeded = true;
      }
      const hostReason = result.metadata?.hostReason as { code?: unknown } | undefined;
      if (toolName === 'mail_send') {
        mailSent ||= result.success;
        // Any user rule (the Connectors page's Block row or another rule); the receipt says which (describeMailSendBlocked).
        mailSendBlocked ||= !result.success && hostReason?.code === HostReasonCode.PermissionDeniedUserRule;
      }
      if (toolName === 'request_directory') {
        directoryNoProject = !result.success && result.metadata?.code === 'NO_PROJECT';
        if (directoryNoProject) continue;
      }
      const permissionLevel = resolver.getDefinition(toolName)?.permissionLevel;
      const isWrite = permissionLevel === 'write';
      if (!isWrite && permissionLevel !== 'execute') continue;
      if (result.success) {
        if (handbackWithoutExecution) continue;
        if (isWrite) {
          if (isPlanning) planningWriteFailed = false;
          else writeSucceeded = true;
        } else if (executeSuccessClearsFailure(toolName, call.arguments?.command)) {
          executeSucceeded = true;
          removed = removedTargets(toolName, call.arguments?.command, result);
          commandFailed = false;
        }
        continue;
      }
      // The user turned macOS access down and got a reply: skipped by choice, not a failed delivery. The wording of the reply
      // is not judged; this metadata is only written together with the card that says the step was skipped.
      if (isWrite && refusalWasAnswered && isAttendedRefusal(toolName, result.metadata)) continue;
      const deniedByUser = hostReason?.code === HostReasonCode.PermissionDeniedByUser
        || hostReason?.code === HostReasonCode.PermissionSkippedAfterUserDenial;
      // In an attended conversation, declining a role-proactivity confirmation card keeps the
      // existing cadence by user choice rather than failing a write or background task.
      if (toolName === 'set_role_proactivity' && refusalWasAnswered && deniedByUser && result.metadata?.changed === false) {
        continue;
      }
      if (isWrite) {
        if (!isPlanning || deniedByUser) {
          writeFailed = true;
          if (deniedByUser) writeDeniedByUser = true;
        } else {
          planningWriteFailed = true;
        }
      } else if (deniedByUser) executeDeniedByUser = true;
      else if (countsAsCommandFailure(toolName, call.arguments?.command, result, removed)) commandFailed = true;
    }
  }

  if (mailSendBlocked && !mailSent) return 'mail_send_blocked';
  if (deliverableArtifactCount > 0 || writeSucceeded) {
    return hasUnrecoveredDeliverableCheckFailure(messages) ? 'deliverable_incomplete' : undefined;
  }
  // 写失败语义与原来一致：只有成功的写（或交付产物）能救；执行类成功不救。
  if (writeFailed) return writeDeniedByUser ? 'user_denied' : 'write_failed';
  // 仅被拒的执行类工具：之后认不出只读的成功执行才算有进展。证明只读的 Bash 不救。
  if (executeDeniedByUser && !executeSucceeded) return 'user_denied';
  // 最后一条会算进展的执行是失败的 Bash（COMMAND_FAILED），之后没有成功的执行也没有交付物。
  if (commandFailed) return 'command_failed';
  if (directoryNoProject) return 'directory_no_project';
  // 没有非规划工具成功（纯清单编辑，或非规划读/查工具均失败）且规划写工具未恢复地失败，仍保留写失败结论。
  if (!nonPlanningToolSucceeded && planningWriteFailed) return 'write_failed';
  if (hasUnrecoveredDeliverableCheckFailure(messages)) return 'deliverable_incomplete';
  return undefined;
}

/**
 * mail_send_blocked → the receipt for who stopped the last blocked send: the gate marks only the Connectors page's
 * own Block row (chat, or a scheduled run that runs again); any other user rule points to its settings page.
 */
export function describeMailSendBlocked(messages: readonly Message[], locale: 'zh' | 'en'): string {
  const sendCallIds = new Set(messages.filter((message) => message.role === 'assistant')
    .flatMap((message) => message.toolCalls ?? []).filter((call) => call.name === 'mail_send').map((call) => call.id));
  let by: MailSendBlockedBy = 'rule';
  for (const message of messages) {
    for (const result of message.toolResults ?? []) {
      const hostReason = result.metadata?.hostReason as { code?: unknown; metadata?: Record<string, unknown> } | undefined;
      if (result.success || !sendCallIds.has(result.toolCallId) || hostReason?.code !== HostReasonCode.PermissionDeniedUserRule) continue;
      const marker = hostReason.metadata?.connectorPresetBlock;
      by = marker === 'chat' || marker === 'unattended' ? marker : 'rule';
    }
  }
  return formatMailSendBlockedReceipt(locale, by);
}

/**
 * 最后一条失败的 Bash（COMMAND_FAILED）→ 给用户看的白话句：命令行 + 原因首行。
 * 绝对路径一律缩成 ./相对 或末两段，不外露家目录。
 */
export function describeFailedCommand(
  messages: readonly Message[],
  workspaceRoot: string | undefined,
  locale: 'zh' | 'en',
  /** 助手自报没做完时：后面哪怕有成功的执行，也要把最后一条失败的命令带进展开详情。 */
  keepAfterLaterSuccess = false,
): string | undefined {
  const callsById = new Map<string, { name: string; arguments: Record<string, unknown> }>();
  const resolver = getToolResolver();
  let removed: ReadonlySet<string> | undefined;
  let failed: { command: string; result: ToolResult } | undefined;
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) {
      callsById.set(call.id, { name: call.name, arguments: call.arguments ?? {} });
    }
    for (const result of message.toolResults ?? []) {
      const call = callsById.get(result.toolCallId);
      if (!call) continue;
      if (result.success) {
        if (result.metadata?.code === 'SENSITIVE_STEP_HANDBACK' && result.metadata.executionStarted === false) continue;
        if (resolver.getDefinition(call.name)?.permissionLevel === 'execute'
          && executeSuccessClearsFailure(call.name, call.arguments.command)) {
          removed = removedTargets(call.name, call.arguments.command, result);
          if (!keepAfterLaterSuccess) failed = undefined;
        }
      } else if (typeof call.arguments.command === 'string'
        && countsAsCommandFailure(call.name, call.arguments.command, result, removed)) {
        failed = { command: call.arguments.command, result };
      }
    }
  }
  if (!failed) return undefined;
  const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
  // 会话没带工作目录时（web），退回 Bash 结果自带的写入根——那就是这条命令实际跑的工作区。
  const isolation = failed.result.metadata?.writeIsolation as { targetPath?: unknown } | undefined;
  const root = workspaceRoot ?? (typeof isolation?.targetPath === 'string' ? isolation.targetPath : undefined);
  // 路径匹配会把紧贴的 ; & | 一起吞掉（`cd /ws;`），按词剥掉尾部分隔符再缩路径。
  const show = (text: string) => text.split(/(\s+)/).map((token) => {
    const [, body = token, tail = ''] = token.match(/^(.*?)([;&|]+)$/) ?? [];
    return shortenDisplayPaths(body, root) + tail;
  }).join('');
  const output = typeof failed.result.metadata?.output === 'string' ? failed.result.metadata.output : '';
  const reasonLine = output.split('\n').map((line) => line.trim()).find(Boolean);
  return formatSessionTaskCommandFailed(
    locale,
    clip(show(failed.command.replace(/\s+/g, ' ').trim()), FAILED_COMMAND_MAX_CHARS),
    reasonLine ? clip(show(reasonLine), FAILED_REASON_MAX_CHARS) : undefined,
  );
}
