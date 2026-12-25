import { homedir } from 'node:os';
import type * as lark from '@larksuiteoapi/node-sdk';
import { ROLE_PROACTIVITY } from '../../../shared/constants';
import { OUTBOUND_APPROVAL_DEGRADE } from '../../../shared/constants/pendingApproval';
import { UNATTENDED_APPROVAL_TIMEOUT_CODE } from '../../../shared/cronDeniedApprovalReplay';
import type { PendingApprovalRecord } from '../../../shared/contract/pendingApproval';
import { FEISHU_APPROVAL_CARD_TEXT } from '../../../shared/i18n/feishuApprovalCard';
import { PARKED_APPROVAL_CLOSURE_SENTENCES } from '../../../shared/parkedApprovalClosure';
import { toolUserLabel } from '../../../shared/utils/toolUserLabel';
import { guardOutboundText } from '../../security/sensitiveDataGuard';
import { createLogger } from '../../services/infra/logger';
import { isRecord, readRecordField } from './feishuMessageEvent';

const logger = createLogger('ApprovalFeishuCard');
const FEISHU_RATE_LIMIT_CODES = new Set([99991400, 99991403, 11232, 230020]);

export type FeishuApprovalTerminalKind =
  | 'approved'
  | 'rejected'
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

/** Sanitize outgoing Feishu text: shorten home paths to ~ and redact secrets/PII via guardOutboundText. */
export function sanitizeFeishuOutboundText(text: string): string {
  return guardOutboundText(shortenHomePaths(text)).text;
}

/**
 * Build a Feishu Card JSON 2.0 payload with optional callback buttons.
 * Patching omits `buttons`, keeping schema 2.0 while removing interactive controls.
 */
export function buildFeishuSchema2Card(
  text: string,
  buttons?: FeishuCardButton[],
): Record<string, unknown> {
  const elements: Record<string, unknown>[] = [
    {
      tag: 'markdown',
      content: text,
    },
  ];
  if (buttons && buttons.length > 0) {
    for (const [index, button] of buttons.entries()) {
      elements.push({
        tag: 'button',
        text: { tag: 'plain_text', content: button.text },
        type: index === 0 ? 'primary' : 'default',
        behaviors: [
          {
            type: 'callback',
            value: { action: button.value },
          },
        ],
      });
    }
  }
  return {
    schema: '2.0',
    config: { width_mode: 'fill', enable_forward: false, update_multi: true },
    body: { elements },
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
  text: string,
  buttons?: FeishuCardButton[],
): Promise<FeishuApprovalSendResult> {
  try {
    const card = buildFeishuSchema2Card(text, buttons);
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
    return { state: 'ambiguous' };
  }
}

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
  if (
    feedback.startsWith('Auto-rejected after restart:')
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

/** Build sanitized localized parked-approval card text (no internal tool names, ~ home paths, guarded). */
export function buildApprovalParkedCardText(input: {
  locale: 'zh' | 'en';
  tool: string;
  displayAction?: string | null;
  argsPreview?: string | null;
  riskClass?: string | null;
  taskName?: string | null;
  isRoleWake?: boolean;
  noButtons?: boolean;
}): string {
  const copy = FEISHU_APPROVAL_CARD_TEXT[input.locale];
  const label = resolveUserActionLabel(input.tool, input.displayAction, input.locale);
  const lines: string[] = [copy.heading];
  const trimmedName = input.taskName?.trim();
  if (trimmedName) {
    const template = input.isRoleWake ? copy.expertLine : copy.taskLine;
    lines.push(template.replace('{name}', () => trimmedName));
  }
  lines.push(copy.action.replace('{label}', () => label));
  const trimmedTarget = input.argsPreview?.trim();
  if (trimmedTarget) {
    lines.push(copy.target.replace('{target}', () => trimmedTarget));
  }
  if (input.riskClass === 'external') {
    lines.push(copy.external);
  }
  lines.push(input.noButtons ? copy.entryNoButtons : copy.entry);
  return sanitizeFeishuOutboundText(lines.join('\n'));
}

/** Build sanitized localized final card text for any terminal ledger outcome. */
export function buildApprovalFinalCardText(input: {
  locale: 'zh' | 'en';
  outcome: FeishuApprovalTerminalKind;
  tool: string;
  displayAction?: string | null;
  taskName?: string | null;
  isRoleWake?: boolean;
}): string {
  const copy = FEISHU_APPROVAL_CARD_TEXT[input.locale];
  const label = resolveUserActionLabel(input.tool, input.displayAction, input.locale);
  const templateByOutcome: Record<FeishuApprovalTerminalKind, string> = {
    approved: copy.approved,
    rejected: copy.rejected,
    timeout: copy.timeout.replace('{wait}', () => copy.waitUnattended),
    expired_24h: copy.timeout.replace('{wait}', () => copy.waitDay),
    draft_saved: copy.draftSaved,
    stopped: copy.stopped,
    restarted: copy.restarted,
  };
  const verdict = templateByOutcome[input.outcome].replace('{label}', () => label);
  const trimmedName = input.taskName?.trim();
  if (!trimmedName) {
    return sanitizeFeishuOutboundText(verdict);
  }
  const nameLine = (input.isRoleWake ? copy.expertLine : copy.taskLine).replace('{name}', () => trimmedName);
  return sanitizeFeishuOutboundText(`${nameLine}\n${verdict}`);
}
