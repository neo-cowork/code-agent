import { execFile } from 'child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { CRON_EVENT_TRIGGER } from '../../shared/constants/cronEventTrigger';
import { AUTOMATION_BUNDLE_IDS } from '../../shared/constants/envAssist';
import type { CronJobDefinition } from '../../shared/contract/cron';
import { readPassiveAutomationStatus } from '../connectors/native/passiveAutomation';
import { isAutomationDenialOverridden } from '../services/infra/devFaultLoader';

type MailSourceIssue = NonNullable<CronJobDefinition['mailSourceIssue']>;
type PassiveStatus = Awaited<ReturnType<typeof readPassiveAutomationStatus>>;

export class CronMailPollError extends Error {
  constructor(
    readonly cause: 'connector-missing' | 'connector-not-ready' | 'read-error' | MailSourceIssue,
    message: string,
    readonly skipped = false,
  ) {
    super(message);
    this.name = 'CronMailPollError';
  }
}

let lastAnswer: 'granted' | 'undecided' | 'denied' | undefined;
let observedShell = false;
let openingMail: Promise<PassiveStatus> | undefined;

async function readStatus(): Promise<PassiveStatus> {
  if (isAutomationDenialOverridden('mail')) return 'denied';
  const status = await readPassiveAutomationStatus(AUTOMATION_BUNDLE_IDS.mail);
  if (status !== 'unavailable') observedShell = true;
  return status;
}

async function openAndCheckMail(): Promise<PassiveStatus> {
  const { MAIL_ACCESS_OPEN_TIMEOUT_MS, MAIL_ACCESS_RECHECK_MS } = CRON_EVENT_TRIGGER;
  const signal = AbortSignal.timeout(MAIL_ACCESS_OPEN_TIMEOUT_MS);
  try {
    await new Promise<void>((resolve, reject) => {
      execFile('/usr/bin/open', ['-g', '-j', '-b', AUTOMATION_BUNDLE_IDS.mail], { signal }, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
    while (!signal.aborted) {
      // A slow bridge response must not keep the polling tick past the launch budget.
      const status = await new Promise<PassiveStatus>((resolve, reject) => {
        const onTimeout = () => resolve('unavailable');
        signal.addEventListener('abort', onTimeout, { once: true });
        void readStatus().then(resolve, reject).finally(() => signal.removeEventListener('abort', onTimeout));
      });
      if (status !== 'not_running') return status;
      await delay(MAIL_ACCESS_RECHECK_MS, undefined, { signal });
    }
  } catch {
    // Launch failed or the target did not become queryable before the deadline.
  }
  return 'not_running';
}

/** Called before both listing and reading a message body; only headless uses legacy readiness. */
export async function requireCronMailAccess(): Promise<'granted' | 'headless'> {
  let status = await readStatus();
  if (status === 'not_running') {
    if (lastAnswer === 'denied' || lastAnswer === 'undecided') {
      status = lastAnswer;
    } else {
      openingMail ??= openAndCheckMail().finally(() => { openingMail = undefined; });
      status = await openingMail;
    }
  }
  switch (status) {
    case 'granted':
      lastAnswer = status;
      return status;
    case 'undecided':
      lastAnswer = status;
      throw new CronMailPollError('authorization-pending', 'Mail automation permission is undecided.', true);
    case 'denied':
      lastAnswer = status;
      throw new CronMailPollError('not-authorized', 'Mail automation permission is denied.', true);
    case 'unavailable':
      if (!observedShell && !process.env.CODE_AGENT_TAURI_BOOT_TOKEN && !lastAnswer) return 'headless';
      break;
  }
  throw new CronMailPollError('connector-not-ready', 'Mail automation permission could not be checked.', true);
}
