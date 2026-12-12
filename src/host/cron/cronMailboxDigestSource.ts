// ============================================================================
// Mailbox digest polling & opt-in baseline (N-CONNECTOR-AGENTMAIL-PHASE2-DIGEST)
// ----------------------------------------------------------------------------
// Reuses the direct registry reader (createDefaultMailboxReader) and the
// existing CronMailPoller cadence while keeping cursor, intake, and consumption
// strictly separate from the mail-forward job.
// ============================================================================

import type {
  CronJobAction,
  CronJobDefinition,
  CronRunsOn,
  MailboxDigestSubscription,
} from '../../shared/contract/cron';
import { MAILBOX_DIGEST, MAILBOX_INBOX, MAILBOX_MAX_LIST_LIMIT } from '../../shared/constants';
import {
  MAILBOX_DIGEST_ERRORS,
  mailboxDigestBindingKey,
  mailboxDigestItemKey,
  matchesMailboxDigestHeader,
  normalizeMailboxDigestEmail,
  normalizeMailboxDigestSubjectPrefix,
  normalizeMailboxDigestSubscription,
  redactMailboxAddress,
} from '../../shared/mailboxDigest';
import { MailboxOperationError } from '../connectors/mailbox/errors';
import { getInputSanitizer } from '../security/inputSanitizer';
import { createLogger } from '../services/infra/logger';
import { createDefaultMailboxReader, type CronMailboxReader } from './cronMailboxSource';
import {
  sqliteCronMailboxDigestStore,
  type CronMailboxDigestStore,
} from './cronMailboxDigestStore';

const logger = createLogger('MailboxDigest');

export interface CronMailboxDigestPollDeps {
  reader: CronMailboxReader;
  store: CronMailboxDigestStore;
  now: () => number;
}

export interface MailboxDigestPollOutcome {
  ok: boolean;
  queuedCount: number;
  errorCode?: string;
}

function errorCause(error: unknown): string {
  return error instanceof MailboxOperationError
    ? error.code
    : error instanceof Error
      ? error.name
      : typeof error;
}

function isValidityOrAccountMismatch(error: unknown): boolean {
  if (!(error instanceof MailboxOperationError) || error.code !== 'not_found') return false;
  return /UID validity changed|account changed/i.test(error.message);
}

function isMessageExpungedOrSenderChanged(error: unknown): boolean {
  if (!(error instanceof MailboxOperationError) || error.code !== 'not_found') return false;
  return /no message with uid|sender changed/i.test(error.message);
}

function boundSanitizedBody(rawBody: string): { text: string; truncated: boolean } {
  const sanitized = getInputSanitizer().sanitize(rawBody, 'mailbox-digest', { scope: 'lenient' }).sanitized.trim();
  const chars = Array.from(sanitized);
  if (chars.length <= MAILBOX_DIGEST.MAX_BODY_CHARS) {
    return { text: sanitized, truncated: false };
  }
  return {
    text: chars.slice(0, MAILBOX_DIGEST.MAX_BODY_CHARS).join('').trimEnd(),
    truncated: true,
  };
}

/**
 * Validate and normalize an incoming mailboxDigest configuration before saving a job.
 * Disabled or absent subscriptions leave old report definitions valid and off by default.
 */
export function normalizeAndAssertMailboxDigestOnSave(
  runsOn: CronRunsOn,
  action: CronJobAction,
): CronJobAction {
  if (action.type !== 'agent') return action;
  const raw = action.mailboxDigest as unknown;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return action.mailboxDigest === undefined ? action : { ...action, mailboxDigest: undefined };
  }
  const candidate = raw as Record<string, unknown>;
  if (candidate.enabled !== true) {
    return { ...action, mailboxDigest: undefined };
  }
  if (runsOn !== 'local') {
    throw new Error(MAILBOX_DIGEST_ERRORS.CLOUD_UNSUPPORTED);
  }
  const accountId = typeof candidate.accountId === 'string'
    ? normalizeMailboxDigestEmail(candidate.accountId)
    : '';
  if (!accountId) {
    throw new Error(MAILBOX_DIGEST_ERRORS.NOT_CONNECTED);
  }
  const senderAddress = typeof candidate.senderAddress === 'string'
    ? normalizeMailboxDigestEmail(candidate.senderAddress)
    : '';
  if (!senderAddress) {
    throw new Error(MAILBOX_DIGEST_ERRORS.INVALID_SENDER);
  }
  const subjectPrefix = typeof candidate.subjectPrefix === 'string'
    ? normalizeMailboxDigestSubjectPrefix(candidate.subjectPrefix)
    : '';
  if (!subjectPrefix) {
    throw new Error(MAILBOX_DIGEST_ERRORS.INVALID_PREFIX);
  }
  return {
    ...action,
    mailboxDigest: {
      enabled: true,
      accountId,
      senderAddress,
      subjectPrefix,
    },
  };
}

export interface MailboxDigestSaveEffect {
  commit(jobId: string): void;
}

const NOOP_SAVE_EFFECT: MailboxDigestSaveEffect = { commit() {} };

/**
 * Capture the initial IMAP baseline (uidValidity + current highest UID, headers only)
 * as part of successful opt-in before persisting the job definition.
 */
export async function prepareMailboxDigestOnSave(
  previous: Pick<CronJobDefinition, 'id' | 'action'> | undefined,
  next: Pick<CronJobDefinition, 'runsOn' | 'action'>,
  options?: {
    reader?: CronMailboxReader;
    store?: CronMailboxDigestStore;
    now?: () => number;
  },
): Promise<MailboxDigestSaveEffect> {
  const prevSub = previous?.action.type === 'agent'
    ? normalizeMailboxDigestSubscription(previous.action.mailboxDigest)
    : undefined;
  const nextSub = next.action.type === 'agent'
    ? normalizeMailboxDigestSubscription(next.action.mailboxDigest)
    : undefined;
  const store = options?.store ?? sqliteCronMailboxDigestStore;
  const now = options?.now ?? Date.now;

  if (!nextSub) {
    if (!prevSub) return NOOP_SAVE_EFFECT;
    return {
      commit(jobId) {
        store.deleteJobState(jobId);
        logger.info(`mailbox-digest opted out job=${jobId}`);
      },
    };
  }

  const nextBindingKey = mailboxDigestBindingKey(nextSub);
  if (prevSub && previous?.id && mailboxDigestBindingKey(prevSub) === nextBindingKey) {
    const existingCursor = store.loadCursor(previous.id);
    if (existingCursor?.bindingKey === nextBindingKey) {
      return NOOP_SAVE_EFFECT;
    }
  }

  const reader = options?.reader ?? createDefaultMailboxReader();
  const connected = await reader.connectedAddress().catch(() => null);
  if (!connected) {
    throw new Error(MAILBOX_DIGEST_ERRORS.NOT_CONNECTED);
  }
  if (connected.toLowerCase() !== nextSub.accountId) {
    throw new Error(MAILBOX_DIGEST_ERRORS.ACCOUNT_MISMATCH);
  }

  let listing: Awaited<ReturnType<CronMailboxReader['list']>>;
  try {
    listing = await reader.list({ limit: MAILBOX_MAX_LIST_LIMIT });
  } catch (error) {
    logger.warn(`mailbox-digest baseline failed account=${redactMailboxAddress(connected)} cause=${errorCause(error)}`);
    throw new Error(MAILBOX_DIGEST_ERRORS.BASELINE_FAILED, { cause: error });
  }

  const highWaterUid = listing.messages.reduce((max, msg) => (msg.uid > max ? msg.uid : max), 0);
  const capturedAt = now();
  const bindingChanged = Boolean(prevSub && mailboxDigestBindingKey(prevSub) !== nextBindingKey);

  return {
    commit(jobId) {
      if (bindingChanged) {
        store.clearUnconsumedItems(jobId);
      }
      store.saveCursor({
        jobId,
        accountId: nextSub.accountId,
        mailbox: MAILBOX_INBOX,
        bindingKey: nextBindingKey,
        uidValidity: listing.uidValidity,
        highWaterUid,
        lastPollStatus: 'ok',
        lastPollError: null,
        lastPolledAt: capturedAt,
        updatedAt: capturedAt,
      });
      logger.info(
        `mailbox-digest baseline captured job=${jobId} account=${redactMailboxAddress(nextSub.accountId)}`
        + ` uidValidity=${listing.uidValidity} highWaterUid=${highWaterUid} listed=${listing.messages.length}`,
      );
    },
  };
}

export function deleteMailboxDigestJobState(
  jobId: string,
  store: CronMailboxDigestStore = sqliteCronMailboxDigestStore,
): void {
  store.deleteJobState(jobId);
}

/**
 * Poll a single scheduled job's mailbox digest subscription:
 * - Verifies connected mailbox matches the bound account
 * - Pages in ascending UID order above the durable cursor (never skips past bounded list)
 * - Filters headers (exact normalized sender + literal subject prefix) BEFORE any body read
 * - Reads bounded body with saveAttachments=false and account/sender/UIDVALIDITY identity binding
 * - Persists eligible items BEFORE advancing the cursor
 * - Holds the watermark on partial-batch or transient failure
 */
export async function pollMailboxDigestJob(
  deps: CronMailboxDigestPollDeps,
  definition: Pick<CronJobDefinition, 'id'>,
  subscription: MailboxDigestSubscription,
  isCurrent: () => boolean = () => true,
): Promise<MailboxDigestPollOutcome> {
  const bindingKey = mailboxDigestBindingKey(subscription);
  const redactedAccount = redactMailboxAddress(subscription.accountId);
  const now = deps.now();

  let connected: string | null;
  try {
    connected = await deps.reader.connectedAddress();
  } catch (error) {
    const cause = errorCause(error);
    deps.store.recordPollError(definition.id, cause, now);
    logger.warn(`mailbox-digest poll failed job=${definition.id} account=${redactedAccount} stage=status cause=${cause}`);
    return { ok: false, queuedCount: 0, errorCode: cause };
  }
  if (!isCurrent()) return { ok: true, queuedCount: 0 };

  if (connected?.toLowerCase() !== subscription.accountId) {
    const cause = connected ? MAILBOX_DIGEST_ERRORS.ACCOUNT_MISMATCH : MAILBOX_DIGEST_ERRORS.NOT_CONNECTED;
    deps.store.recordPollError(definition.id, cause, now);
    logger.warn(`mailbox-digest poll skipped job=${definition.id} account=${redactedAccount} cause=${cause}`);
    return { ok: false, queuedCount: 0, errorCode: cause };
  }

  const cursor = deps.store.loadCursor(definition.id);
  if (cursor?.bindingKey !== bindingKey) {
    try {
      const baseline = await deps.reader.list({ limit: MAILBOX_MAX_LIST_LIMIT });
      if (!isCurrent()) return { ok: true, queuedCount: 0 };
      const highWaterUid = baseline.messages.reduce((max, msg) => (msg.uid > max ? msg.uid : max), 0);
      const seededAt = deps.now();
      deps.store.saveCursor({
        jobId: definition.id,
        accountId: subscription.accountId,
        mailbox: MAILBOX_INBOX,
        bindingKey,
        uidValidity: baseline.uidValidity,
        highWaterUid,
        lastPollStatus: 'ok',
        lastPollError: null,
        lastPolledAt: seededAt,
        updatedAt: seededAt,
      });
      logger.info(
        `mailbox-digest re-seeded job=${definition.id} account=${redactedAccount}`
        + ` uidValidity=${baseline.uidValidity} highWaterUid=${highWaterUid} decision=baseline`,
      );
      return { ok: true, queuedCount: 0 };
    } catch (error) {
      const cause = errorCause(error);
      deps.store.recordPollError(definition.id, cause, deps.now());
      logger.warn(`mailbox-digest seed failed job=${definition.id} account=${redactedAccount} cause=${cause}`);
      return { ok: false, queuedCount: 0, errorCode: cause };
    }
  }

  let queuedCount = 0;
  let currentHighWaterUid = cursor.highWaterUid;
  const currentUidValidity = cursor.uidValidity;

  for (let page = 0; page < MAILBOX_DIGEST.MAX_PAGES_PER_POLL; page += 1) {
    let listing: Awaited<ReturnType<CronMailboxReader['list']>>;
    let validityChanged: boolean;
    try {
      listing = await deps.reader.list({
        uidValidity: currentUidValidity,
        sinceUid: currentHighWaterUid,
        limit: MAILBOX_DIGEST.POLL_LIST_LIMIT,
        oldestFirst: true,
      });
      validityChanged = listing.uidValidity !== currentUidValidity;
      if (validityChanged && listing.hasMore) {
        if (!isCurrent()) return { ok: true, queuedCount };
        // The oldest page cannot establish a baseline. Read the newest header
        // without the stale cursor and use its UID and validity together.
        listing = await deps.reader.list({ limit: 1 });
      }
    } catch (error) {
      const cause = errorCause(error);
      deps.store.recordPollError(definition.id, cause, deps.now());
      logger.warn(`mailbox-digest list failed job=${definition.id} account=${redactedAccount} cause=${cause}`);
      return { ok: false, queuedCount, errorCode: cause };
    }
    if (!isCurrent()) return { ok: true, queuedCount };

    if (validityChanged) {
      // UIDVALIDITY changed: re-seed cursor to the new validity's current highest UID
      // without flooding old inbox mail; previously ingested items remain deduped by Message-ID.
      const newHighWater = listing.messages.reduce((max, msg) => (msg.uid > max ? msg.uid : max), 0);
      const resetAt = deps.now();
      deps.store.saveCursor({
        jobId: definition.id,
        accountId: subscription.accountId,
        mailbox: MAILBOX_INBOX,
        bindingKey,
        uidValidity: listing.uidValidity,
        highWaterUid: newHighWater,
        lastPollStatus: 'ok',
        lastPollError: null,
        lastPolledAt: resetAt,
        updatedAt: resetAt,
      });
      logger.info(
        `mailbox-digest uidvalidity-reset job=${definition.id} account=${redactedAccount}`
        + ` oldValidity=${currentUidValidity} newValidity=${listing.uidValidity} highWaterUid=${newHighWater}`,
      );
      return { ok: true, queuedCount };
    }

    const ascending = [...listing.messages]
      .filter((msg) => msg.uid > currentHighWaterUid)
      .sort((left, right) => left.uid - right.uid);

    if (ascending.length === 0) {
      const okAt = deps.now();
      deps.store.saveCursor({
        jobId: definition.id,
        accountId: subscription.accountId,
        mailbox: MAILBOX_INBOX,
        bindingKey,
        uidValidity: currentUidValidity,
        highWaterUid: currentHighWaterUid,
        lastPollStatus: 'ok',
        lastPollError: null,
        lastPolledAt: okAt,
        updatedAt: okAt,
      });
      return { ok: true, queuedCount };
    }

    for (const message of ascending) {
      if (!isCurrent()) return { ok: true, queuedCount };
      const itemKey = mailboxDigestItemKey(subscription.accountId, listing.uidValidity, message.uid);
      const match = matchesMailboxDigestHeader(subscription, message.from, message.subject);
      if (!match.matched) {
        logger.info(
          `mailbox-digest decision=${match.reason} job=${definition.id} account=${redactedAccount}`
          + ` uidValidity=${listing.uidValidity} uid=${message.uid}`,
        );
        currentHighWaterUid = message.uid;
        continue;
      }

      if (deps.store.hasItem(definition.id, subscription.accountId, itemKey, message.messageId)) {
        logger.info(
          `mailbox-digest decision=deduped job=${definition.id} account=${redactedAccount}`
          + ` uidValidity=${listing.uidValidity} uid=${message.uid}`,
        );
        currentHighWaterUid = message.uid;
        continue;
      }

      let readout: Awaited<ReturnType<CronMailboxReader['read']>>;
      try {
        readout = await deps.reader.read(
          message.uid,
          '.',
          false,
          {
            account: subscription.accountId,
            uidValidity: listing.uidValidity,
            senderAddress: subscription.senderAddress,
          },
        );
      } catch (error) {
        const cause = errorCause(error);
        if (isMessageExpungedOrSenderChanged(error)) {
          logger.warn(
            `mailbox-digest decision=skipped-unavailable job=${definition.id} account=${redactedAccount}`
            + ` uidValidity=${listing.uidValidity} uid=${message.uid} cause=${cause}`,
          );
          currentHighWaterUid = message.uid;
          continue;
        }
        // Hold watermark BEFORE the failed UID so retries re-fetch it cleanly.
        const failAt = deps.now();
        deps.store.saveCursor({
          jobId: definition.id,
          accountId: subscription.accountId,
          mailbox: MAILBOX_INBOX,
          bindingKey,
          uidValidity: currentUidValidity,
          highWaterUid: currentHighWaterUid,
          lastPollStatus: 'error',
          lastPollError: cause,
          lastPolledAt: failAt,
          updatedAt: failAt,
        });
        logger.warn(
          `mailbox-digest read-failed job=${definition.id} account=${redactedAccount}`
          + ` uidValidity=${listing.uidValidity} uid=${message.uid} heldHighWaterUid=${currentHighWaterUid}`
          + ` cause=${cause}${isValidityOrAccountMismatch(error) ? ' identity-mismatch' : ''}`,
        );
        return { ok: false, queuedCount, errorCode: cause };
      }
      if (!isCurrent()) return { ok: true, queuedCount };

      const bounded = boundSanitizedBody(readout.text);
      const itemNow = deps.now();
      const inserted = deps.store.insertQueuedItem({
        jobId: definition.id,
        itemKey,
        messageIdHeader: message.messageId || null,
        accountId: subscription.accountId,
        mailbox: MAILBOX_INBOX,
        uidValidity: listing.uidValidity,
        uid: message.uid,
        senderAddress: match.senderAddress,
        fromHeader: message.from || match.senderAddress,
        subject: message.subject || readout.subject || '',
        receivedAt: message.dateMs,
        bodyText: bounded.text,
        bodyTruncated: bounded.truncated,
        createdAt: itemNow,
        updatedAt: itemNow,
      });
      if (inserted) queuedCount += 1;

      // Persist eligible item FIRST, then advance and persist cursor.
      currentHighWaterUid = message.uid;
      deps.store.saveCursor({
        jobId: definition.id,
        accountId: subscription.accountId,
        mailbox: MAILBOX_INBOX,
        bindingKey,
        uidValidity: currentUidValidity,
        highWaterUid: currentHighWaterUid,
        lastPollStatus: 'ok',
        lastPollError: null,
        lastPolledAt: itemNow,
        updatedAt: itemNow,
      });
      logger.info(
        `mailbox-digest decision=matched job=${definition.id} account=${redactedAccount}`
        + ` uidValidity=${listing.uidValidity} uid=${message.uid} inserted=${inserted}`,
      );
    }

    const pageDoneAt = deps.now();
    deps.store.saveCursor({
      jobId: definition.id,
      accountId: subscription.accountId,
      mailbox: MAILBOX_INBOX,
      bindingKey,
      uidValidity: currentUidValidity,
      highWaterUid: currentHighWaterUid,
      lastPollStatus: 'ok',
      lastPollError: null,
      lastPolledAt: pageDoneAt,
      updatedAt: pageDoneAt,
    });

    const moreAvailable = listing.hasMore === true;
    if (!moreAvailable) {
      break;
    }
    logger.info(
      `mailbox-digest paging job=${definition.id} account=${redactedAccount}`
      + ` page=${page + 1} highWaterUid=${currentHighWaterUid}`,
    );
  }

  return { ok: true, queuedCount };
}
