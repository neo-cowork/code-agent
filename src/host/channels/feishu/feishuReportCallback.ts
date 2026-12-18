import type * as lark from '@larksuiteoapi/node-sdk';
import { ROLE_PROACTIVITY } from '../../../shared/constants';
import { ROLE_REPORT_COPY } from '../../../shared/i18n/roleWakeNotificationCopy';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { createLogger } from '../../services/infra/logger';
import { reportDelivery } from '../../services/roleAssets/roleReportRouting';
import { isRecord, readRecordField, readStringField } from './feishuMessageEvent';
import type { FeishuChannel } from './feishuChannel';

const logger = createLogger('FeishuChannel');
const REPORT_PREFIX = 'rr:';
const REPORT_REF_PATTERN = /^[a-f0-9-]{36}$/;
const FEISHU_RATE_LIMIT_CODES = new Set([99991400, 99991403, 11232, 230020]);

interface FeishuCardCallbackResponse {
  toast?: {
    type: 'info' | 'success' | 'warning' | 'error';
    content: string;
  };
}

type FeishuReportSendResult =
  | { state: 'sent'; messageId: string }
  | { state: 'pending'; retry?: number }
  | { state: 'failed' }
  | { state: 'ambiguous' };

type FeishuReportDenyReason =
  | 'channel_inactive'
  | 'app_mismatch'
  | 'invalid_metadata'
  | 'forwarded_context'
  | 'invalid_operator'
  | 'invalid_action'
  | 'delivery_unavailable'
  | 'denied'
  | 'error';

function buildFeishuReportCard(text: string, ref?: string): Record<string, unknown> {
  const elements: Record<string, unknown>[] = [
    {
      tag: 'div',
      text: { tag: 'plain_text', content: text },
    },
  ];
  if (ref) {
    elements.push({
      tag: 'button',
      text: { tag: 'plain_text', content: ROLE_REPORT_COPY[getHostUiLocale()].view },
      type: 'default',
      behaviors: [
        {
          type: 'callback',
          value: { action: `${REPORT_PREFIX}${ref}` },
        },
      ],
    });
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

export async function sendFeishuReportPart(
  client: lark.Client,
  chat: string,
  text: string,
  ref?: string,
): Promise<FeishuReportSendResult> {
  try {
    const card = buildFeishuReportCard(text, ref);
    const requestPromise = client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: chat,
        msg_type: 'interactive',
        content: JSON.stringify(card),
      },
    });
    // Prevent late unhandled rejections if the send timeout wins the race.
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
      logger.warn('Feishu report card send timed out');
      return { state: 'ambiguous' };
    }
    if (response.code === 0) {
      const messageId = response.data?.message_id;
      const responseChatId = response.data?.chat_id;
      if (typeof messageId === 'string' && messageId.length > 0 && (!responseChatId || responseChatId === chat)) {
        return { state: 'sent', messageId };
      }
      return { state: 'ambiguous' };
    }
    if (typeof response.code === 'number' && FEISHU_RATE_LIMIT_CODES.has(response.code)) {
      return { state: 'pending' };
    }
    logger.warn('Feishu report card rejected', { code: response.code ?? null });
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
      logger.warn('Feishu report card rejected', { status, code: code ?? null });
      return { state: 'failed' };
    }
    return { state: 'ambiguous' };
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

export async function handleFeishuReportCallback(
  channel: FeishuChannel,
  data: unknown,
): Promise<FeishuCardCallbackResponse | undefined> {
  if (!isRecord(data)) return undefined;
  const action = readRecordField(data, 'action');
  const value = action ? readRecordField(action, 'value') : undefined;
  const rawAction = value ? readStringField(value, 'action') : undefined;
  if (!rawAction?.startsWith(REPORT_PREFIX)) return undefined;

  const context = readRecordField(data, 'context');
  const receipt = context ? readStringField(context, 'open_message_id') : undefined;

  const deny = (reason: FeishuReportDenyReason): FeishuCardCallbackResponse => {
    logger.info('Feishu report callback handled', {
      receipt: receipt ?? null,
      allowed: false,
      reason,
    });
    return {
      toast: {
        type: 'warning',
        content: ROLE_REPORT_COPY[getHostUiLocale()].unavailable,
      },
    };
  };

  if (!channel.isReportCallbackActive()) {
    return deny('channel_inactive');
  }
  const appId = readStringField(data, 'app_id');
  if (!appId || appId !== channel.feishuAppId) {
    return deny('app_mismatch');
  }
  const host = readStringField(data, 'host');
  const actionTag = action ? readStringField(action, 'tag') : undefined;
  const chat = context ? readStringField(context, 'open_chat_id') : undefined;
  if (host !== 'im_message' || actionTag !== 'button' || !context || !receipt || !chat?.startsWith('oc_')) {
    return deny('invalid_metadata');
  }
  if (hasForwardedMetadata(data, context)) {
    return deny('forwarded_context');
  }

  const operator = readRecordField(data, 'operator');
  const operatorOpenId = operator ? readStringField(operator, 'open_id') : undefined;
  const operatorType = operator ? readStringField(operator, 'operator_type') : undefined;
  if (
    !operator
    || !operatorOpenId?.startsWith('ou_')
    || operator.is_bot === true
    || operatorType === 'bot'
    || operatorType === 'app'
  ) {
    return deny('invalid_operator');
  }

  const ref = rawAction.slice(REPORT_PREFIX.length);
  if (!REPORT_REF_PATTERN.test(ref)) {
    return deny('invalid_action');
  }

  const delivery = reportDelivery();
  if (!delivery) {
    return deny('delivery_unavailable');
  }

  let ackResolve!: (response: FeishuCardCallbackResponse) => void;
  const ackPromise = new Promise<FeishuCardCallbackResponse>((resolve) => {
    ackResolve = resolve;
  });
  let acknowledged = false;

  const acknowledge = async (): Promise<void> => {
    acknowledged = true;
    logger.info('Feishu report callback handled', {
      receipt,
      allowed: true,
      reason: 'ok',
    });
    ackResolve({});
    await new Promise<void>((resolve) => { setImmediate(resolve); });
  };

  void delivery.reopen(channel, chat, receipt, ref, acknowledge, operatorOpenId)
    .then((allowed) => {
      if (!acknowledged && !allowed) {
        ackResolve(deny('denied'));
      }
    })
    .catch(() => {
      logger.warn('Feishu report callback interrupted', {
        receipt,
        phase: acknowledged ? 'readback' : 'lookup',
      });
      if (!acknowledged) {
        ackResolve(deny('error'));
      }
    });

  return ackPromise;
}
