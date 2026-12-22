import { MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS, MAIL_WRITE_TOTAL_BUDGET_MS } from '../../../shared/constants/envAssist';
import { createLogger } from '../../services/infra/logger';

const logger = createLogger('NativeMail', { lane: 'mcp' });

export class MailQueueTimeout extends Error {
  readonly code = 'MAIL_WRITE_QUEUE_TIMEOUT';

  constructor(waitMs: number) {
    super('Mail is busy. The write did not start. Do not retry automatically.');
    logger.warn('Mail write expired before launch', { code: this.code, waitMs });
  }
}

/** Settle the caller independently of the FIFO chain, which must still wait for its predecessor. */
export function mailWriteBudget() {
  const queuedAt = Date.now();
  const maxWait = MAIL_WRITE_TOTAL_BUDGET_MS - MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS;
  let failure: MailQueueTimeout | undefined;
  const expire = () => failure ??= new MailQueueTimeout(Date.now() - queuedAt);
  let timer: ReturnType<typeof setTimeout>;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(expire()), maxWait + 1);
  });

  function remaining() {
    const left = MAIL_WRITE_TOTAL_BUDGET_MS - (Date.now() - queuedAt);
    if (failure || left < MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS) throw expire();
    return left;
  }

  return {
    remaining,
    beforeLaunch(timeoutMs: number) {
      clearTimeout(timer);
      return Math.min(timeoutMs, remaining());
    },
    wait(script: Promise<string>) {
      return Promise.race([script, expired]).finally(() => clearTimeout(timer));
    },
  };
}
