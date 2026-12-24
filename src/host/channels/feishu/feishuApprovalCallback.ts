import { FEISHU_APPROVAL_CARD_TEXT } from '../../../shared/i18n/feishuApprovalCard';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { createLogger } from '../../services/infra/logger';
import {
  decodeApprovalValue,
  getActiveApprovalFeishuRelay,
} from './approvalFeishuRelay';
import { recordApprovalRejectedClick } from './feishuApprovalDecision';
import type { FeishuChannel } from './feishuChannel';
import { isRecord, readRecordField, readStringField } from './feishuMessageEvent';
import { handleFeishuReportCallback } from './feishuReportCallback';

const logger = createLogger('FeishuChannel');

export interface FeishuCardCallbackResponse {
  toast?: {
    type: 'info' | 'success' | 'warning' | 'error';
    content: string;
  };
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
 *   - approval cards (`apv` JSON) → strict validation + `ApprovalFeishuRelay`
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

  const relay = getActiveApprovalFeishuRelay();
  if (!relay) {
    return deny('relay_unavailable');
  }

  return relay.handleLongConnectionApprovalClick({
    channel,
    rawAction,
    decoded,
    chatId,
    messageId,
    operatorOpenId,
  });
}
