import type { PermissionResponse } from '../../../shared/contract/permission';
import { FEISHU_APPROVAL_CARD_TEXT } from '../../../shared/i18n/feishuApprovalCard';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { getAuditLogger } from '../../security/auditLogger';
import { createLogger } from '../../services/infra/logger';
import type { FeishuChannel } from './feishuChannel';
import { isRecord, readRecordField, readStringField } from './feishuMessageEvent';
import { handleFeishuReportCallback } from './feishuReportCallback';

const logger = createLogger('FeishuChannel');
const APPROVAL_VALUE_TAG = 'apv';

export interface DecodedApprovalValue {
  resolution: PermissionResponse;
  approvalId: string;
  sessionId: string;
}

export interface FeishuCardCallbackResponse {
  toast?: {
    type: 'info' | 'success' | 'warning' | 'error';
    content: string;
  };
}

export interface LongConnectionApprovalClickInput {
  channel: FeishuChannel;
  rawAction: string;
  decoded: DecodedApprovalValue;
  chatId: string;
  messageId: string;
  operatorOpenId: string;
}

type LongConnectionApprovalClickHandler = (
  input: LongConnectionApprovalClickInput,
) => Promise<FeishuCardCallbackResponse>;

let registeredClickHandler: LongConnectionApprovalClickHandler | null = null;

/** Register or clear the active long-connection approval click handler (owned by ApprovalFeishuRelay). */
export function registerFeishuApprovalClickHandler(
  handler: LongConnectionApprovalClickHandler | null,
): void {
  registeredClickHandler = handler;
}

/** 解码飞书按钮回传的 value。非本 relay 的按钮 / 结构不符一律返回 null（忽略，不误裁决）。 */
export function decodeApprovalValue(value: string | undefined | null): DecodedApprovalValue | null {
  if (!value) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  if (record.t !== APPROVAL_VALUE_TAG) return null;
  const { r, a, s } = record;
  if ((r !== 'allow' && r !== 'deny') || typeof a !== 'string' || typeof s !== 'string') return null;
  return { resolution: r, approvalId: a, sessionId: s };
}

export function recordApprovalRejectedClick(
  accountId: string,
  decoded: DecodedApprovalValue,
  operatorOpenId: string | undefined,
  chatId: string | undefined,
  reason: string,
): void {
  try {
    getAuditLogger().logSecurityIncident({
      sessionId: decoded.sessionId,
      toolName: 'feishu_approval',
      incident: 'Unauthorised Feishu approval attempt',
      details: {
        accountId,
        approvalId: decoded.approvalId,
        resolution: decoded.resolution,
        operatorOpenId,
        chatId,
        reason,
      },
      riskLevel: 'high',
    });
  } catch (err) {
    logger.warn('Failed to audit rejected Feishu approval click', err);
  }
}

function hasForwardedMetadata(
  record: Record<string, unknown>,
  context: Record<string, unknown>,
): boolean {
  return Boolean(
    record.forward_origin
    || record.forwarded
    || context.forward_origin
    || context.forwarded
    || context.parent_id
    || context.root_id
    || context.open_root_id
    || context.merged_message_id,
  );
}

/**
 * Unified long-connection `card.action.trigger` router:
 *   - report cards (`rr:*`) → existing `handleFeishuReportCallback`
 *   - approval cards (`apv` JSON) → strict validation + registered relay handler
 */
export async function handleFeishuCardActionCallback(
  channel: FeishuChannel,
  data: unknown,
): Promise<FeishuCardCallbackResponse | undefined> {
  const reportResult = await handleFeishuReportCallback(channel, data);
  if (reportResult !== undefined) {
    return reportResult;
  }

  if (!isRecord(data)) return undefined;
  const action = readRecordField(data, 'action');
  const value = action ? readRecordField(action, 'value') : undefined;
  const rawAction = value ? readStringField(value, 'action') : undefined;
  const decoded = decodeApprovalValue(rawAction);
  if (!decoded || !rawAction) return undefined;

  const context = readRecordField(data, 'context');
  const messageId = context ? readStringField(context, 'open_message_id') : undefined;
  const chatId = context ? readStringField(context, 'open_chat_id') : undefined;
  const operator = readRecordField(data, 'operator');
  const operatorOpenId = operator ? readStringField(operator, 'open_id') : undefined;
  const operatorType = operator ? readStringField(operator, 'operator_type') : undefined;

  const deny = (reason: string): FeishuCardCallbackResponse => {
    logger.info('Feishu approval callback handled', {
      messageId: messageId ?? null,
      allowed: false,
      reason,
    });
    recordApprovalRejectedClick(channel.accountId, decoded, operatorOpenId, chatId, reason);
    return {
      toast: {
        type: 'warning',
        content: FEISHU_APPROVAL_CARD_TEXT[getHostUiLocale()].unauthorized,
      },
    };
  };

  if (channel.status !== 'connected') {
    return deny('channel_inactive');
  }
  const appId = readStringField(data, 'app_id');
  if (!appId || appId !== channel.feishuAppId) {
    return deny('app_mismatch');
  }
  const host = readStringField(data, 'host');
  const actionTag = action ? readStringField(action, 'tag') : undefined;
  if (host !== 'im_message' || actionTag !== 'button' || !context || !messageId || !chatId) {
    return deny('invalid_metadata');
  }
  if (hasForwardedMetadata(data, context)) {
    return deny('forwarded_context');
  }
  if (
    !operator
    || !operatorOpenId?.startsWith('ou_')
    || operator.is_bot === true
    || operatorType === 'bot'
    || operatorType === 'app'
  ) {
    return deny('invalid_operator');
  }

  if (!registeredClickHandler) {
    return deny('relay_unavailable');
  }

  return registeredClickHandler({
    channel,
    rawAction,
    decoded,
    chatId,
    messageId,
    operatorOpenId,
  });
}
