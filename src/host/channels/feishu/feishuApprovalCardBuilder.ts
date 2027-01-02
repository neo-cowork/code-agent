import { homedir } from 'node:os';
import type * as lark from '@larksuiteoapi/node-sdk';
import { ROLE_PROACTIVITY } from '../../../shared/constants';
import { FEISHU_CARD_RECIPIENTS_MAX_CHARS, FEISHU_CARD_REQUEST_MAX_BYTES } from '../../../shared/constants/feishu';
import { OUTBOUND_APPROVAL_DEGRADE } from '../../../shared/constants/pendingApproval';
import { UNATTENDED_APPROVAL_TIMEOUT_CODE } from '../../../shared/cronDeniedApprovalReplay';
import type { PendingApprovalRecord, ToolApprovalPayload } from '../../../shared/contract/pendingApproval';
import { FEISHU_APPROVAL_CARD_TEXT } from '../../../shared/i18n/feishuApprovalCard';
import { PARKED_APPROVAL_CLOSURE_SENTENCES } from '../../../shared/parkedApprovalClosure';
import { toolUserLabel } from '../../../shared/utils/toolUserLabel';
import { cleanPreviewText } from '../../permissions/untrustedPreviewText';
import { guardOutboundText } from '../../security/sensitiveDataGuard';
import { isExternalSideEffectTool } from '../../tools/externalSideEffect';
import { createLogger } from '../../services/infra/logger';
import type { FeishuApprovalCardFacts } from './feishuApprovalCardStore';
import { isRecord, readRecordField } from './feishuMessageEvent';

const logger = createLogger('ApprovalFeishuCard');
const FEISHU_RATE_LIMIT_CODES = new Set([99991400, 99991403, 11232, 230020]);

export type FeishuApprovalTerminalKind =
  | 'approved'
  | 'rejected'
  | 'done_by_user'
  | 'timeout'
  | 'expired_24h'
  | 'draft_saved'
  | 'stopped'
  | 'restarted';

export type FeishuApprovalSendResult =
  | { state: 'sent'; messageId: string }
  | { state: 'pending'; retry?: number }
  | { state: 'failed' }
  | { state: 'ambiguous' };

export interface FeishuCardButton {
  text: string;
  value: string;
}

/** Shorten the current user's home directory (and generic /Users/<name> or /home/<name> paths) to ~. */
function shortenHomePaths(text: string, homeDir: string = homedir()): string {
  let out = text;
  const trimmedHome = homeDir.replace(/[\\/]+$/, '');
  if (trimmedHome && trimmedHome !== '/') {
    const escaped = trimmedHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`${escaped}(?=[/\\\\]|$|\\s)`, 'g'), '~');
    const posixHome = trimmedHome.replaceAll('\\', '/');
    if (posixHome !== trimmedHome) {
      const escapedPosix = posixHome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`${escapedPosix}(?=[/\\\\]|$|\\s)`, 'g'), '~');
    }
  }
  return out.replace(
    /(^|[\s"'(=:,：、\u300c\uff08])(?:\/(?:Users|home)\/[^/\s"'`]+|[A-Za-z]:[\\/]Users[\\/][^\\/\s"'`]+)(?=[/\\])/g,
    '$1~',
  );
}

/**
 * Sanitize outgoing Feishu text: shorten home paths to ~ and redact secrets/PII via guardOutboundText.
 * Pass the session so that pieces of secrets seen in that session are masked too.
 */
export function sanitizeFeishuOutboundText(text: string, sessionId?: string | null): string {
  return guardOutboundText(shortenHomePaths(text), sessionId ? { sessionId } : undefined).text;
}

function schema2Card(elements: Record<string, unknown>[]): Record<string, unknown> {
  return {
    schema: '2.0',
    config: { width_mode: 'fill', enable_forward: false, update_multi: true },
    body: { elements },
  };
}

function buttonElements(buttons: FeishuCardButton[] = []): Record<string, unknown>[] {
  return buttons.map((button, index) => ({
    tag: 'button',
    text: { tag: 'plain_text', content: button.text },
    type: index === 0 ? 'primary' : 'default',
    behaviors: [
      {
        type: 'callback',
        value: { action: button.value },
      },
    ],
  }));
}

/**
 * Build a Feishu Card JSON 2.0 payload with optional callback buttons.
 * Patching omits `buttons`, keeping schema 2.0 while removing interactive controls.
 */
export function buildFeishuSchema2Card(
  text: string,
  buttons?: FeishuCardButton[],
): Record<string, unknown> {
  return schema2Card([{ tag: 'markdown', content: text }, ...buttonElements(buttons)]);
}

/** Plain text, so `*`, `_` and the like in names, paths and commands reach the reader untouched. */
function plainTextElement(text: string, sessionId?: string | null): Record<string, unknown> {
  return { tag: 'div', text: { tag: 'plain_text', content: sanitizeFeishuOutboundText(text, sessionId) } };
}

function foldedCommandElement(title: string, command: string, sessionId?: string | null): Record<string, unknown> {
  return {
    tag: 'collapsible_panel',
    expanded: false,
    header: {
      title: { tag: 'plain_text', content: title },
      icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', size: '16px 16px' },
      icon_position: 'follow_text',
      icon_expanded_angle: -180,
    },
    elements: [plainTextElement(command, sessionId)],
  };
}

function readAxiosRetryAfter(headers: unknown): number | undefined {
  if (!isRecord(headers)) return undefined;
  const raw = headers['retry-after'] ?? headers['Retry-After'];
  const parsed = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/** Send a schema 2.0 interactive card with bounded timeout and explicit ambiguous-result classification. */
export async function sendFeishuSchema2Card(
  client: lark.Client,
  chatId: string,
  card: Record<string, unknown>,
): Promise<FeishuApprovalSendResult> {
  try {
    const receiveIdType = chatId.startsWith('ou_') ? 'open_id' : 'chat_id';
    const requestPromise = client.im.message.create({
      params: { receive_id_type: receiveIdType },
      data: {
        receive_id: chatId,
        msg_type: 'interactive',
        content: JSON.stringify(card),
      },
    });
    void requestPromise.catch(() => undefined);

    let timer: NodeJS.Timeout | undefined;
    const timeoutPromise = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), ROLE_PROACTIVITY.REPORT_SEND_TIMEOUT_MS);
      timer.unref();
    });
    let response: Awaited<typeof requestPromise> | 'timeout';
    try {
      response = await Promise.race([requestPromise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (response === 'timeout') {
      logger.warn('Feishu approval card send timed out');
      return { state: 'ambiguous' };
    }
    if (response.code === 0) {
      const messageId = response.data?.message_id;
      const responseChatId = response.data?.chat_id;
      if (typeof messageId === 'string' && messageId.length > 0 && (!responseChatId || responseChatId === chatId)) {
        return { state: 'sent', messageId };
      }
      logger.warn('Feishu approval card send result uncertain', {
        reason: messageId ? 'chat_mismatch' : 'message_id_missing',
      });
      return { state: 'ambiguous' };
    }
    if (typeof response.code === 'number' && FEISHU_RATE_LIMIT_CODES.has(response.code)) {
      return { state: 'pending' };
    }
    logger.warn('Feishu approval card rejected', { code: response.code ?? null });
    return { state: 'failed' };
  } catch (error) {
    const response = isRecord(error) ? readRecordField(error, 'response') : undefined;
    const status = typeof response?.status === 'number' ? response.status : undefined;
    const data = response ? readRecordField(response, 'data') : undefined;
    const code = typeof data?.code === 'number' ? data.code : undefined;
    if (status === 429 || (code !== undefined && FEISHU_RATE_LIMIT_CODES.has(code))) {
      return { state: 'pending', retry: readAxiosRetryAfter(response?.headers) };
    }
    if (status !== undefined && status >= 400 && status < 500) {
      logger.warn('Feishu approval card rejected', { status, code: code ?? null });
      return { state: 'failed' };
    }
    logger.warn('Feishu approval card send result uncertain', {
      reason: status === undefined ? 'network_error' : 'server_error',
      status: status ?? null,
      code: code ?? null,
    });
    return { state: 'ambiguous' };
  }
}

const RESTART_REJECTION_PREFIX = 'Auto-rejected after restart:';

/**
 * Derive the final card state from the persisted `pending_approvals` ledger row
 * rather than from the transient event status.
 */
export function classifyLedgerApprovalOutcome(
  row: Pick<PendingApprovalRecord, 'status' | 'feedback'>,
): FeishuApprovalTerminalKind | null {
  if (row.status === 'pending') return null;
  if (row.status === 'approved') return 'approved';
  if (row.status === 'orphaned') return 'restarted';

  const feedback = row.feedback ?? '';
  if (feedback.startsWith(OUTBOUND_APPROVAL_DEGRADE.saved.code)) {
    return 'draft_saved';
  }
  if (feedback.startsWith(UNATTENDED_APPROVAL_TIMEOUT_CODE)) {
    return 'timeout';
  }
  // Also written as "… after restart" when the answer came after one.
  if (feedback.startsWith('user did it themselves')) {
    return 'done_by_user';
  }
  if (feedback.startsWith(`${RESTART_REJECTION_PREFIX} expired_after_restart_24h`)) {
    return 'expired_24h';
  }
  if (
    feedback.startsWith(RESTART_REJECTION_PREFIX)
    || feedback.startsWith('Auto-rejected after process restart:')
    || feedback.includes('run_ended_after_restart')
    || feedback === 'Auto-rejected: owning run is no longer alive'
    || feedback === 'Orphaned by process restart'
  ) {
    return 'restarted';
  }
  if (feedback === 'run cancelled') {
    return 'stopped';
  }
  if (feedback === PARKED_APPROVAL_CLOSURE_SENTENCES.expiredAfterRestart24h) {
    return 'expired_24h';
  }
  return 'rejected';
}

function resolveUserActionLabel(
  tool: string,
  displayAction: string | null | undefined,
  locale: 'zh' | 'en',
): string {
  const trimmed = displayAction?.trim();
  if (trimmed && trimmed.toLowerCase() !== tool.trim().toLowerCase()) return trimmed;
  return toolUserLabel(tool, locale);
}

/** Steps whose stored preview is a shell command rather than a file, address or recipient. */
const SHELL_STEP_TOOLS = new Set(['bash', 'terminal_write', 'acp:terminal/create']);

function isShellStep(tool: string): boolean {
  return SHELL_STEP_TOOLS.has(tool.trim().toLowerCase());
}

/** True when a step description spells out the command, or a part of it, instead of describing it. */
function repeatsCommand(description: string, command: string): boolean {
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ');
  const words = normalize(description);
  const whole = normalize(command);
  if (!words || !whole) return false;
  if (whole.includes(words)) return true;
  const parts = command.split(/[;&|\n]+/).map(normalize).filter((part) => part.includes(' '));
  return [whole, ...parts].some((part) => {
    if (!words.includes(part)) return false;
    const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?<!\\w)${escaped}(?!\\w)`).test(words);
  });
}

/**
 * Pick what the card says about a parked step from its stored payload. For shell steps `argsPreview`
 * is the command: the full stored one when the preview was cut (same rule as ParkedApprovalCards.tsx).
 */
export function selectParkedStepText(
  tool: string,
  payload: Partial<ToolApprovalPayload> | null,
): { displayAction: string | null; argsPreview: string | null } {
  const displayAction = typeof payload?.displayAction === 'string' ? payload.displayAction : null;
  const preview = typeof payload?.argsPreview === 'string' ? payload.argsPreview : null;
  if (!isShellStep(tool)) return { displayAction, argsPreview: preview };
  const stored = typeof payload?.argsSummary === 'string' && payload.argsSummary ? payload.argsSummary : null;
  const command = preview?.endsWith('…') && stored ? stored : (preview ?? stored);
  return {
    displayAction: displayAction && command && repeatsCommand(displayAction, command) ? null : displayAction,
    argsPreview: command,
  };
}

/**
 * Who a mail or message step reaches, from fields only the host fills in. The tool's own arguments never
 * count: the model can add any it likes. When the host cannot name everyone exactly as they will be used,
 * the card says so and the user decides in the app, because what is sent cannot be taken back.
 */
export function selectRecipientFacts(
  tool: string,
  payload: Partial<ToolApprovalPayload> | null,
  sessionId: string | null,
): Pick<FeishuApprovalCardFacts, 'mailRecipients' | 'recipientsNotShown'> {
  const mail = payload?.mailRecipients;
  if (mail) {
    const everyone = [...mail.to, ...mail.cc, ...mail.bcc];
    const exact = everyone.length > 0
      && everyone.join(', ').length <= FEISHU_CARD_RECIPIENTS_MAX_CHARS
      && everyone.every((entry) => sanitizeFeishuOutboundText(cleanPreviewText(entry), sessionId) === entry);
    return exact ? { mailRecipients: mail } : { recipientsNotShown: true };
  }
  const named = payload?.replyDestination || (tool === 'browser_action.demo_send' && payload?.displayAction);
  return isExternalSideEffectTool(tool) && !named ? { recipientsNotShown: true } : {};
}

/**
 * Build the localized parked-approval card (no internal tool names, ~ home paths, guarded text).
 * A shell command never appears in the visible text; it waits in a section that starts collapsed.
 */
export function buildApprovalParkedCard(input: {
  locale: 'zh' | 'en';
  tool: string;
  displayAction?: string | null;
  argsPreview?: string | null;
  riskClass?: string | null;
  taskName?: string | null;
  isRoleWake?: boolean;
  sessionId?: string | null;
  facts?: FeishuApprovalCardFacts | null;
  buttons?: FeishuCardButton[];
}): Record<string, unknown> {
  const copy = FEISHU_APPROVAL_CARD_TEXT[input.locale];
  const label = resolveUserActionLabel(input.tool, input.displayAction, input.locale);
  const preview = input.argsPreview?.trim();
  const command = preview && isShellStep(input.tool) ? preview : null;

  const summary: string[] = [];
  const trimmedName = input.taskName?.trim();
  if (trimmedName) {
    const template = input.isRoleWake ? copy.expertLine : copy.taskLine;
    summary.push(template.replace('{name}', () => trimmedName));
  }
  summary.push(copy.action.replace('{label}', () => label));
  if (preview && !command && !input.facts?.recipientsNotShown) {
    summary.push(copy.target.replace('{target}', () => preview));
  }
  const { requestedAccess, accessReason, replyDestination, mailRecipients, recipientsNotShown } = input.facts ?? {};
  for (const [line, list] of [
    [copy.mailTo, mailRecipients?.to],
    [copy.mailCc, mailRecipients?.cc],
    [copy.mailBcc, mailRecipients?.bcc],
  ] as const) {
    if (list?.length) summary.push(line.replace('{list}', () => list.join(', ')));
  }
  if (recipientsNotShown) summary.push(copy.recipientsNotShown);
  if (replyDestination) summary.push(copy.replyTo.replace('{destination}', () => replyDestination));
  if (requestedAccess) {
    summary.push(requestedAccess === 'read_write' ? copy.accessReadWrite : copy.accessReadOnly);
    const reason = accessReason?.trim();
    if (reason) summary.push(copy.accessReason.replace('{reason}', () => reason));
  }
  const notes = [
    ...(input.riskClass === 'external' ? [copy.external] : []),
    input.buttons?.length ? copy.entry : copy.entryNoButtons,
  ];

  const assemble = (commandElements: Record<string, unknown>[]) => schema2Card([
    { tag: 'markdown', content: copy.heading },
    plainTextElement(summary.join('\n'), input.sessionId),
    ...commandElements,
    plainTextElement(notes.join('\n'), input.sessionId),
    ...buttonElements(input.buttons),
  ]);
  if (!command) return assemble([]);
  const card = assemble([foldedCommandElement(copy.viewCommand, command, input.sessionId)]);
  // The request carries the card as a JSON string inside JSON, so measure it encoded twice.
  const requestBytes = Buffer.byteLength(JSON.stringify(JSON.stringify(card)));
  return requestBytes <= FEISHU_CARD_REQUEST_MAX_BYTES ? card : assemble([plainTextElement(copy.commandTooLong)]);
}

/** Build sanitized localized final card text for any terminal ledger outcome. */
function buildApprovalFinalCardText(input: {
  locale: 'zh' | 'en';
  outcome: FeishuApprovalTerminalKind;
  tool: string;
  displayAction?: string | null;
  taskName?: string | null;
  isRoleWake?: boolean;
  sessionId?: string | null;
}): string {
  const copy = FEISHU_APPROVAL_CARD_TEXT[input.locale];
  const label = resolveUserActionLabel(input.tool, input.displayAction, input.locale);
  const templateByOutcome: Record<FeishuApprovalTerminalKind, string> = {
    approved: copy.approved,
    rejected: copy.rejected,
    done_by_user: copy.doneByUser,
    timeout: copy.timeout.replace('{wait}', () => copy.waitUnattended),
    expired_24h: copy.timeout.replace('{wait}', () => copy.waitDay),
    draft_saved: copy.draftSaved,
    stopped: copy.stopped,
    restarted: copy.restarted,
  };
  const verdict = templateByOutcome[input.outcome].replace('{label}', () => label);
  const trimmedName = input.taskName?.trim();
  if (!trimmedName) {
    return sanitizeFeishuOutboundText(verdict, input.sessionId);
  }
  const nameLine = (input.isRoleWake ? copy.expertLine : copy.taskLine).replace('{name}', () => trimmedName);
  return sanitizeFeishuOutboundText(`${nameLine}\n${verdict}`, input.sessionId);
}

function resolveStopReasonCopy(reason: string | null | undefined, locale: 'zh' | 'en'): string {
  const copy = FEISHU_APPROVAL_CARD_TEXT[locale];
  switch (reason) {
    case 'run_ended': return copy.stopReasonRunEnded;
    case 'working_directory_unavailable': return copy.stopReasonFolderGone;
    case 'expert_unavailable': return copy.stopReasonExpertGone;
    case 'budget_exhausted': return copy.stopReasonBudgetExhausted;
    case 'interrupted_by_restart': return copy.stopReasonInterrupted;
    case 'send_failed': return copy.stopReasonSendFailed;
    case 'step_unavailable': return copy.stopReasonUnavailable;
    case 'stopped_midway': return copy.stopReasonStopped;
    default: return copy.stopReasonFailed;
  }
}

/**
 * Compute the desired Feishu card patch (stateKey, text, optional buttons) for a resolved ledger row,
 * accounting for late-actionable timeout/draft_saved states and persisted continuation state.
 */
export function resolveFeishuApprovalCardPatch(input: {
  locale: 'zh' | 'en';
  outcome: FeishuApprovalTerminalKind;
  routeKind: 'unattended_dm' | 'channel';
  noButtons: boolean;
  isRoleWake: boolean;
  tool: string;
  displayAction?: string | null;
  taskName?: string | null;
  sessionId?: string | null;
  approvalId: string;
  encodeButtonValue: (resolution: 'allow' | 'deny', approvalId: string, sessionId: string) => string;
  continuation?: {
    state: 'waiting_for_run' | 'running' | 'finished' | 'stopped' | 'declined';
    reason: string | null;
    summary: string | null;
  } | null;
}): { stateKey: string; text: string; buttons?: FeishuCardButton[] } {
  const copy = FEISHU_APPROVAL_CARD_TEXT[input.locale];
  const label = resolveUserActionLabel(input.tool, input.displayAction, input.locale);
  const trimmedName = input.routeKind === 'unattended_dm' ? input.taskName?.trim() : undefined;
  const prefix = trimmedName
    ? `${(input.isRoleWake ? copy.expertLine : copy.taskLine).replace('{name}', () => trimmedName)}\n`
    : '';

  if (input.continuation) {
    const { state, reason, summary } = input.continuation;
    if (state === 'waiting_for_run') {
      return {
        stateKey: 'continuation_waiting',
        text: sanitizeFeishuOutboundText(`${prefix}${copy.continuationWaiting.replace('{label}', () => label)}`, input.sessionId),
      };
    }
    if (state === 'running') {
      return {
        stateKey: 'continuation_running',
        text: sanitizeFeishuOutboundText(`${prefix}${copy.continuationRunning.replace('{label}', () => label)}`, input.sessionId),
      };
    }
    if (state === 'finished') {
      const heading = copy.continuationFinished.replace('{label}', () => label);
      const body = summary?.trim() ? `${heading}\n${summary.trim()}` : heading;
      return {
        stateKey: 'continuation_finished',
        text: sanitizeFeishuOutboundText(`${prefix}${body}`, input.sessionId),
      };
    }
    if (state === 'stopped') {
      // The turn ended with its own account of what is missing: that beats a generic error line.
      const reasonText = (reason === 'continuation_failed' && summary?.trim()) || resolveStopReasonCopy(reason, input.locale);
      const body = copy.continuationStopped
        .replace('{label}', () => label)
        .replace('{reason}', () => reasonText);
      return {
        stateKey: 'continuation_stopped',
        text: sanitizeFeishuOutboundText(`${prefix}${body}`, input.sessionId),
      };
    }
    return {
      stateKey: 'continuation_declined',
      text: sanitizeFeishuOutboundText(`${prefix}${copy.continuationDeclined.replace('{label}', () => label)}`, input.sessionId),
    };
  }

  const text = buildApprovalFinalCardText({
    locale: input.locale,
    outcome: input.outcome,
    tool: input.tool,
    displayAction: input.displayAction,
    taskName: input.routeKind === 'unattended_dm' ? input.taskName : null,
    isRoleWake: input.isRoleWake,
    sessionId: input.sessionId,
  });

  const lateActionable = input.routeKind === 'unattended_dm'
    && !input.noButtons
    && !input.isRoleWake
    && Boolean(input.sessionId)
    && (input.outcome === 'timeout' || input.outcome === 'draft_saved');

  if (lateActionable && input.sessionId) {
    return {
      stateKey: input.outcome === 'timeout' ? 'timeout_actionable' : 'draft_saved_actionable',
      text,
      buttons: [
        { text: copy.approveAndContinue, value: input.encodeButtonValue('allow', input.approvalId, input.sessionId) },
        { text: copy.noThanks, value: input.encodeButtonValue('deny', input.approvalId, input.sessionId) },
      ],
    };
  }

  return { stateKey: input.outcome, text };
}
