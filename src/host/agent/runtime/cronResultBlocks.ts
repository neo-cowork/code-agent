import { EXTERNAL_WATCH } from '../../../shared/constants/feishu';
import { CRON_AGENT_SNAPSHOT } from '../../../shared/constants/memory';
import { CRON_SUMMARY_TAG_PATTERN } from '../../../shared/cronRunDigest';
import { CRON_EVENT_DECISION_BLOCK_PATTERN } from '../../cron/cronEventDecisions';

// Cron reads these blocks from the final message. Preserve each complete block
// once, in source order, without carrying over the model's delivery claim.
export const cronResultBlocks = new RegExp([
  CRON_SUMMARY_TAG_PATTERN, EXTERNAL_WATCH.ALERT_TAG_PATTERN,
  CRON_AGENT_SNAPSHOT.TAG_PATTERN, CRON_EVENT_DECISION_BLOCK_PATTERN,
].map(pattern => pattern.source).join('|'), 'gi');

export function withCronResultBlocks(note: string, original: string): string {
  return [note, ...(original.match(cronResultBlocks) ?? [])].join('\n');
}
