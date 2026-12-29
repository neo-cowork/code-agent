// ============================================================================
// 停靠前已确认、但从未执行的调用凭证（N-ENV-ASSIST-S3-RESUME-REST2-FU2，owner 11-23 选 A）
//
// mail_draft 的确认卡在连接器执行之前就问过了；Mail 自动化被拒（-1743）后整轮停靠，
// 授权后同一 run 自动续跑，模型重发同一封草稿。那次确认对应的调用从没执行过，续跑执行的
// 就是同一次被确认的调用：确认与执行仍一对一，所以这里记一份一次性凭证，续跑时消费一次即作废。
// 不是给 C1 connector_external_write 的信任边界开例外：其余所有硬门（blocked、目标已被拒）
// 仍然优先，分类器 / 权限记忆 / autoApprove 对 trustBoundary 的既有拒绝不受影响。
// ADR-075 修订六：login_expired 停靠同理——服务端回 401，什么都没执行，任何工具都可记。
// N-FIX-FIX-RESUMED-TURN-HEADER-SAYS-INTERRUPTED-FU1-REST2：calendar 停靠在 perm_calendars 同理——
// 用户已点允许一次，EventKit 拒读后停靠，授完系统权限续跑自动重放同一次调用，不再重弹应用内确认卡。
//
// 匹配：同 sessionId + 同 runId + 同工具名 + 参数规范化（键排序）后 sha256 一致（工具名在键里：
// 同参的别的工具永不匹配）；10 分钟有效期（从停靠记录起算）；run 终态清理。只放进程内存：
// 服务重启后凭证消失，回到再问一次（宁可多问，不可漏问）。
// ============================================================================

import { createHash } from 'node:crypto';
import type { AgentEvent, Message } from '../../shared/contract';
import type { EnvAssistNotice } from '../../shared/contract/envAssist';
import type { EnvBlockedError } from './envAssist/EnvBlockedError';
import { PARKED_CALL_APPROVAL_TTL_MS } from '../../shared/constants/envResume';
import { getDenialRegistry } from '../security/denialRegistry';
import { emitExternalAgentEvent } from '../services/agentEngine/agentEngineEventSink';
import { createLogger } from '../services/infra/logger';
import { isNativeReadOnlyConnectorTool } from './connectorToolAccess';
import { isNativeAutomationRead } from './envAssist/nativeToolPermission';

const logger = createLogger('ParkedCallApproval');
const PARKED_APPROVAL_TOOL = 'mail_draft';
type CredentialProvenance = 'parked_call' | 'env_batch_carryover';
interface ParkedCredential {
  sessionId: string;
  expiresAt: number;
  provenance: CredentialProvenance;
}
/** runId → credentials (one per distinct tool name + argument hash). */
const credentials = new Map<string, Map<string, ParkedCredential>>();
// A consumed or expired credential still identifies a same-process resume.
const recordedRuns = new Set<string>();
const restartNotes = new Map<string, { sessionId: string; key: string }>();
const writeReissues = new Map<string, Set<string>>();

/** A parked write is a new confirmation, not a reuse of any in-app permission shortcut. */
export function requireParkedWriteConfirmation(runId: string, tool: string): void {
  const tools = writeReissues.get(runId) ?? new Set<string>();
  tools.add(tool);
  writeReissues.set(runId, tools);
}

export function isParkedWriteConfirmationRequired(runId: string | undefined, tool: string): boolean {
  return !!runId && writeReissues.get(runId)?.has(tool) === true;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export const callKey = (tool: string, args: unknown) => createHash('sha256').update(canonical([tool, args])).digest('hex');

export function canRecordParkedCallApproval(tool: string, blockerClass?: EnvBlockedError['class']): boolean {
  return tool === PARKED_APPROVAL_TOOL
    || blockerClass === 'login_expired'
    || (tool === 'calendar' && blockerClass === 'perm_calendars')
    || (blockerClass === 'perm_automation' && isNativeAutomationRead(tool));
}

function addCredential(input: {
  sessionId: string; runId: string; tool: string; args: unknown; provenance: CredentialProvenance;
}): void {
  const perRun = credentials.get(input.runId) ?? new Map<string, ParkedCredential>();
  perRun.set(callKey(input.tool, input.args), {
    sessionId: input.sessionId,
    expiresAt: Date.now() + PARKED_CALL_APPROVAL_TTL_MS,
    provenance: input.provenance,
  });
  credentials.set(input.runId, perRun);
  recordedRuns.add(input.runId);
  restartNotes.delete(input.runId);
}

export function recordParkedCallApproval(input: {
  sessionId?: string; runId?: string; tool: string; args: unknown; blockerClass?: EnvBlockedError['class'];
}): void {
  if (!input.sessionId || !input.runId) return;
  if (!canRecordParkedCallApproval(input.tool, input.blockerClass)) return;
  addCredential({ sessionId: input.sessionId, runId: input.runId, tool: input.tool, args: input.args, provenance: 'parked_call' });
}

/**
 * One interrupted-batch carryover is not a fresh grant and not a user decision: it only
 * restores a same-batch native read whose approval waiter was machine-withdrawn after the
 * user-approved blocker call had itself been confirmed. The exact arguments still have to
 * match, hard gates still win, and consumption is one-shot.
 */
export function recordEnvBlockedSiblingApproval(input: {
  sessionId?: string; runId?: string; tool: string; args: unknown; blockerClass?: EnvBlockedError['class'];
}): boolean {
  if (!input.sessionId || !input.runId) return false;
  const action = input.args && typeof input.args === 'object'
    ? (input.args as Record<string, unknown>).action
    : undefined;
  const eligible = input.tool === 'calendar'
    && input.blockerClass === 'perm_calendars'
    && typeof action === 'string'
    && isNativeReadOnlyConnectorTool(input.tool, action);
  if (!eligible) return false;
  addCredential({ sessionId: input.sessionId, runId: input.runId, tool: input.tool, args: input.args, provenance: 'env_batch_carryover' });
  return true;
}

/** Card copy only. The durable hash never becomes an approval credential. */
export function noteRestartApproval(runId: string, sessionId: string, key: string): void {
  if (recordedRuns.has(runId)) return;
  restartNotes.set(runId, { sessionId, key });
}

export function consumeRestartApprovalNote(input: {
  toolName: string; params: unknown; sessionId: string | undefined; runId: string | undefined;
}): boolean {
  if (input.toolName !== PARKED_APPROVAL_TOOL || !input.runId || !input.sessionId) return false;
  const note = restartNotes.get(input.runId);
  if (note?.sessionId !== input.sessionId || note.key !== callKey(input.toolName, input.params)) return false;
  restartNotes.delete(input.runId);
  return true;
}

export function clearParkedCallApprovals(runId: string): void {
  credentials.delete(runId);
  recordedRuns.delete(runId);
  writeReissues.delete(runId);
  restartNotes.delete(runId);
}

/**
 * Called where the trust-boundary gate would force a fresh card. `blockedByOtherGate` carries every
 * hard gate except the trust boundary itself; any of them (or a denied goal) still forces the card.
 */
export function resolveParkedCallApproval(input: {
  toolName: string; params: unknown; sessionId: string | undefined; runId: string | undefined;
  sourceMessageId?: string; turnOrigin?: ReadonlyArray<{ runId?: string }>; blockedByOtherGate: boolean;
}): { ledgerReason: string; traceRule: string; traceDetail: string } | null {
  if (input.blockedByOtherGate || !input.runId || !input.sessionId) return null;
  const perRun = credentials.get(input.runId);
  if (!perRun) return null;
  const key = callKey(input.toolName, input.params);
  const credential = perRun.get(key);
  if (!credential) return null;
  if (credential.sessionId !== input.sessionId || credential.expiresAt < Date.now()) {
    perRun.delete(key);
    return null;
  }
  if (getDenialRegistry().refuseIfGoalDenied(
    { sessionId: input.sessionId, sourceMessageId: input.sourceMessageId, runId: input.runId, turnOrigin: input.turnOrigin, tool: input.toolName, details: {} },
    { log: false },
  )) return null;
  const provenance = credential.provenance;
  perRun.delete(key);
  if (perRun.size === 0) credentials.delete(input.runId);
  if (provenance === 'env_batch_carryover') {
    return {
      ledgerReason: 'env_batch_carryover',
      traceRule: 'env_batch_carryover',
      traceDetail: `同批环境阻塞撤回的日历读取按原参数续跑：${input.toolName}`,
    };
  }
  return { ledgerReason: 'parked_call_approval', traceRule: 'parked_call_approval', traceDetail: `停靠前已确认、未执行的同一调用：${input.toolName}` };
}

/** One plain line in the chat after the resumed run executed the already-confirmed call (copy lives in renderer i18n). */
export async function publishParkedReuseNotice(input: { sessionId?: string; runId?: string; toolCallId?: string }): Promise<void> {
  if (!input.sessionId || !input.runId) return;
  try {
    const notice: EnvAssistNotice = {
      id: `${input.runId}|parked_reuse|${input.toolCallId ?? ''}`, sessionId: input.sessionId, runId: input.runId,
      class: 'perm_automation', target: { id: 'mail', labelKey: 'env.target.mail' }, phase: 'resolved',
      sentenceKey: 'env.reused.mail', resume: { mode: 'auto' }, updatedAt: Date.now(),
    };
    const message: Message = { id: `env-assist:${notice.id}`, role: 'assistant', content: '', timestamp: notice.updatedAt, metadata: { envAssist: notice } };
    // Lazy: a static import drags sessionManager→toolCache→serviceRegistry into every toolExecutor consumer (tests mocking logger break at import).
    const { getSessionManager } = await import('../services/infra/sessionManager');
    await getSessionManager().addMessageToSession(input.sessionId, message);
    const events: AgentEvent[] = [{ type: 'env_assist_notice', data: notice }, { type: 'message', data: message }];
    for (const event of events) emitExternalAgentEvent(input.sessionId, event);
  } catch (error) {
    logger.warn('Parked-call reuse notice failed to publish', { error: error instanceof Error ? error.message : String(error) });
  }
}
