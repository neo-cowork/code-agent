import { randomUUID } from 'node:crypto';
import { isChannelDeliveryUncertain } from '../channelDeliveryUncertain';

export class FeishuSendOutcomeUnknownError extends Error {
  constructor(cause: unknown) {
    super('Feishu delivery outcome uncertain after a lost response', { cause });
  }
}

/** When the response is lost, retry once with the same 36-character Feishu uuid. */
export async function sendFeishuMessageWithRetry<T extends { code?: number; data?: { message_id?: string } }>(
  send: (uuid: string) => Promise<T>,
): Promise<T> {
  const uuid = randomUUID();
  try {
    return await send(uuid);
  } catch (error) {
    if (!isChannelDeliveryUncertain(error)) throw error;

    // The first request may have delivered. A rejected retry leaves that outcome unknown.
    let retried: T;
    try {
      retried = await send(uuid);
    } catch (retryError) {
      throw new FeishuSendOutcomeUnknownError(retryError);
    }
    if (retried.code === 0 && retried.data?.message_id) return retried;
    throw new FeishuSendOutcomeUnknownError(retried);
  }
}
