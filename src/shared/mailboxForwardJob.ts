// The one host-managed mail-forward automation (N-CONNECTOR-AGENTMAIL-FORWARD-TASK) is marked by
// metadata.mailboxForward; host sync and the renderer's job views recognise it the same way.
import type { CronJobDefinition } from './contract/cron';
import { MAILBOX_FORWARD } from './constants/mailbox';

export function isMailboxForwardJob(job: Pick<CronJobDefinition, 'metadata'>): boolean {
  return job.metadata?.[MAILBOX_FORWARD.JOB_METADATA_KEY] === true;
}
