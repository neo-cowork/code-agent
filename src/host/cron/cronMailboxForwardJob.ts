// ============================================================================
// The one host-managed mail-forward automation (N-CONNECTOR-AGENTMAIL-FORWARD-TASK)
// ----------------------------------------------------------------------------
// The mailbox card's switch is the only control: settings.connectors.mailboxForward
// says on/off, this module makes the cron job match. On = an enabled event job polling
// the connected mailbox (connector 'mailbox'), in 'auto' mode so each allowed mail
// really runs (outbound mail still asks approval). Off, or no mailbox connected = the
// job is disabled, kept so its run history and decision ledger stay readable.
// ============================================================================

import type { CronJobDefinition, EventConnectorMailScheduleConfig } from '../../shared/contract/cron';
import { CRON_EVENT_TRIGGER, MAILBOX_FORWARD, MAILBOX_INBOX } from '../../shared/constants';
import { resolveCronEventActionMode } from '../../shared/cronEventActionMode';
import { mailboxForwardCopy } from '../../shared/i18n/mailboxForward';
import { getHostUiLocale } from '../config/hostUiLocale';
import { parseMailboxForwardInput, readMailboxForward, saveMailboxForward } from '../connectors/mailbox/forwardSettings';
import { getMailboxStore } from '../connectors/mailbox/store';
import { createLogger } from '../services/infra/logger';
import { sqliteCronMailWatermarkStore } from './cronMailWatermarkStore';

const logger = createLogger('MailForward');
/** Saved in place of a real binding when the feature is switched on again: never matches, so the next poll seeds. */
const REARMED_BINDING = 'rearmed';

function isForwardJob(job: CronJobDefinition): boolean {
  return job.metadata?.[MAILBOX_FORWARD.JOB_METADATA_KEY] === true;
}

function forwardSchedule(address: string): EventConnectorMailScheduleConfig {
  return {
    type: 'event',
    source: 'connector',
    connector: 'mailbox',
    accountId: address,
    mailbox: MAILBOX_INBOX,
    eventName: 'message',
    pollIntervalSec: CRON_EVENT_TRIGGER.MIN_POLL_INTERVAL_SEC,
    batchWindowSec: MAILBOX_FORWARD.BATCH_WINDOW_SEC,
    minRunIntervalSec: CRON_EVENT_TRIGGER.MIN_MIN_RUN_INTERVAL_SEC,
  };
}

/** Make the host-managed job match the card's settings and the connected mailbox. */
async function syncMailboxForwardJob(): Promise<void> {
  const { getCronService } = await import('./cronService');
  const service = getCronService();
  const address = getMailboxStore().loadAccount()?.address ?? null;
  const forward = readMailboxForward(address);
  const wanted = forward.enabled && Boolean(address);
  const existing = service.listJobs().find(isForwardJob);

  if (!existing) {
    if (!wanted || !address) return;
    const copy = mailboxForwardCopy[getHostUiLocale()];
    const created = await service.createJob({
      name: copy.jobName,
      scheduleType: 'event',
      schedule: forwardSchedule(address),
      action: { type: 'agent', agentType: 'default', prompt: copy.prompt },
      maxRunBudget: CRON_EVENT_TRIGGER.DEFAULT_RUN_BUDGET_USD,
      enabled: true,
      metadata: { [MAILBOX_FORWARD.JOB_METADATA_KEY]: true },
    });
    await service.setEventActionMode(created.id, 'auto');
    logger.info(`mail-forward job created job=${created.id}`);
    return;
  }

  const schedule = existing.schedule;
  const rebind = Boolean(address) && (
    schedule.type !== 'event' || schedule.source !== 'connector' || schedule.connector !== 'mailbox'
    || schedule.accountId.toLowerCase() !== address?.toLowerCase()
  );
  if (wanted && !existing.enabled) {
    // Switched on again: what arrived while it was off is "mail already in the inbox" too. Unbind the
    // saved watermark so the first poll only seeds (the poller dropped its in-memory state when it went off).
    sqliteCronMailWatermarkStore.save(existing.id, REARMED_BINDING, [], Date.now());
  }
  if (rebind || existing.enabled !== wanted) {
    await service.updateJob(existing.id, {
      ...(rebind && address ? { schedule: forwardSchedule(address), scheduleType: 'event' as const } : {}),
      enabled: wanted,
    });
  }
  const current = service.getJob(existing.id);
  if (wanted && current && resolveCronEventActionMode(current) !== 'auto') {
    await service.setEventActionMode(existing.id, 'auto');
  }
  logger.info(`mail-forward job synced job=${existing.id} enabled=${wanted} rebound=${rebind}`);
}

type MailboxForwardCard = ReturnType<typeof readMailboxForward>;

/** Mailbox card: what the forward section shows. */
export function readMailboxForwardCard(): MailboxForwardCard {
  return readMailboxForward(getMailboxStore().loadAccount()?.address ?? null);
}

/** Mailbox card: save the forward section, then make the job match it. */
export async function saveMailboxForwardCard(
  payload: unknown,
): Promise<{ ok: true; state: MailboxForwardCard } | { ok: false; code: 'invalid_args' }> {
  const parsed = parseMailboxForwardInput(payload);
  if (!parsed) return { ok: false, code: 'invalid_args' };
  await saveMailboxForward(parsed);
  await syncMailboxForwardJob();
  return { ok: true, state: readMailboxForwardCard() };
}

/** After the mailbox is connected again or disconnected: the job follows the address, or stops. */
export async function syncMailboxForwardJobQuietly(): Promise<void> {
  try {
    await syncMailboxForwardJob();
  } catch (error) {
    logger.warn(`mail-forward job not synced cause=${error instanceof Error ? error.name : typeof error}`);
  }
}
