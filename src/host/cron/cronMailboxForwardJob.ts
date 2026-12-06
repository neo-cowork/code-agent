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
import { isMailboxForwardJob } from '../../shared/mailboxForwardJob';
import { getHostUiLocale, type HostUiLocale } from '../config/hostUiLocale';
import { getConfigService } from '../services/core/configService';
import { parseMailboxForwardInput, readMailboxForward, saveMailboxForward } from '../connectors/mailbox/forwardSettings';
import type { MailboxForwardCard, MailboxForwardSaveResult } from '../../shared/contract/mailboxForward';
import { listForwardRoles } from '../connectors/mailbox/forwardRouting';
import { getMailboxStore } from '../connectors/mailbox/store';
import { createLogger } from '../services/infra/logger';
import { sqliteCronMailWatermarkStore } from './cronMailWatermarkStore';

const logger = createLogger('MailForward');
/** Saved in place of a real binding when the feature is switched on again: never matches, so the next poll seeds. */
const REARMED_BINDING = 'rearmed';

const COPY_LOCALES: readonly HostUiLocale[] = ['zh', 'en'];

/**
 * Name and prompt in the given UI language. Only text this module wrote is replaced: a name or
 * prompt the user rewrote (not one of the copies) stays as it is.
 */
function localizedUpdates(job: CronJobDefinition, locale: HostUiLocale): Partial<Pick<CronJobDefinition, 'name' | 'action'>> {
  const copy = mailboxForwardCopy[locale];
  const managedName = COPY_LOCALES.some((each) => mailboxForwardCopy[each].jobName === job.name);
  const action = job.action;
  const managedPrompt = action.type === 'agent' && COPY_LOCALES.some((each) => mailboxForwardCopy[each].prompt === action.prompt);
  return {
    ...(managedName && job.name !== copy.jobName ? { name: copy.jobName } : {}),
    ...(managedPrompt && action.type === 'agent' && action.prompt !== copy.prompt ? { action: { ...action, prompt: copy.prompt } } : {}),
  };
}

async function relocalizeMailboxForwardJob(locale: HostUiLocale): Promise<void> {
  const { getCronService } = await import('./cronService');
  const service = getCronService();
  const job = service.listJobs().find(isMailboxForwardJob);
  if (!job) return;
  const updates = localizedUpdates(job, locale);
  if (Object.keys(updates).length === 0) return;
  await service.updateJob(job.id, updates);
  logger.info(`mail-forward job relocalized job=${job.id} locale=${locale}`);
}

let languageWatched = false;

/**
 * The automation's stored name and standing prompt follow the UI language: approval cards, run
 * receipts and notifications are written from them. Called on the first mailbox poll and on every
 * card save; it brings the job to the current language once, then follows each language switch.
 */
export function ensureMailboxForwardLanguageSync(): void {
  if (languageWatched) return;
  languageWatched = true;
  let current = getHostUiLocale();
  void relocalizeMailboxForwardJob(current).catch((error: unknown) => {
    logger.warn(`mail-forward job not relocalized cause=${error instanceof Error ? error.name : typeof error}`);
  });
  getConfigService().onSettingsUpdated((settings) => {
    const next: HostUiLocale = settings.ui?.language === 'en' ? 'en' : 'zh';
    if (next === current) return;
    current = next;
    void relocalizeMailboxForwardJob(next).catch((error: unknown) => {
      logger.warn(`mail-forward job not relocalized cause=${error instanceof Error ? error.name : typeof error}`);
    });
  });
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
  const existing = service.listJobs().find(isMailboxForwardJob);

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

export async function readSendCapableRoleIds(): Promise<string[]> {
  try {
    return (await listForwardRoles()).filter((role) => role.canSendMail).map((role) => role.roleId);
  } catch (error) {
    logger.warn(`mail-forward expert list unavailable cause=${error instanceof Error ? error.name : typeof error}`);
    return [];
  }
}

/** Mailbox card: what the forward section shows. */
export async function readMailboxForwardCard(): Promise<MailboxForwardCard> {
  const state = readMailboxForward(getMailboxStore().loadAccount()?.address ?? null);
  return { ...state, sendCapableRoleIds: await readSendCapableRoleIds() };
}

/** Mailbox card: save the forward section, then make the job match it. */
export async function saveMailboxForwardCard(
  payload: unknown,
): Promise<MailboxForwardSaveResult> {
  const parsed = parseMailboxForwardInput(payload);
  if (!parsed) return { ok: false, code: 'invalid_args' };
  await saveMailboxForward(parsed);
  await syncMailboxForwardJob();
  ensureMailboxForwardLanguageSync();
  return { ok: true, state: await readMailboxForwardCard() };
}

/** After the mailbox is connected again or disconnected: the job follows the address, or stops. */
export async function syncMailboxForwardJobQuietly(): Promise<void> {
  try {
    await syncMailboxForwardJob();
  } catch (error) {
    logger.warn(`mail-forward job not synced cause=${error instanceof Error ? error.name : typeof error}`);
  }
}
