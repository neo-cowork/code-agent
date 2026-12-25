import { existsSync } from 'node:fs';
import { CRON_AGENT_SNAPSHOT, CRON_EVENT_DECISIONS, EXTERNAL_WATCH } from '../../../shared/constants';
import { CRON_SUMMARY_TAG_PATTERN, parseCronRunDigest } from '../../../shared/cronRunDigest';
import { declaresCronUrgencyQuiet, parseUrgencyHeader } from '../../../shared/cronUrgency';
import { parseStatedEventDecisions } from '../../cron/cronEventDecisions';
import { getDatabase } from '../../services/core/databaseService';
import { createLogger } from '../../services/infra/logger';
import { normalizeDeliverablePath } from './deliverableDiskCheck';

const logger = createLogger('DesktopCronReply');

/** Only a scheduled run has readers for the blocks below. Any other session would show or store them as text. */
export function isScheduledRun(sessionId: string): boolean {
  try {
    const kind = getDatabase().getSession(sessionId)?.origin?.kind;
    return kind === 'cron' || kind === 'heartbeat';
  } catch (error) {
    logger.warn('Session origin unavailable, scheduled-run signals are not kept', { error: error instanceof Error ? error.name : typeof error });
    return false;
  }
}

/**
 * Rebuild a scheduled-run reply whose words may not be published. The blocks that decide notification, the next
 * comparison and the event ledger keep their shape. An alert or a summary is sent out, so it carries the notice only.
 */
export function withCronSignals(body: string, notice: string, source: string, workingDirectory: string): string {
  const { fullSummary, summary, notDone, artifacts } = parseCronRunDigest(source);
  const header = fullSummary ?? summary ?? source;
  const { urgency } = parseUrgencyHeader(header);
  const sent: string[] = [];
  if (EXTERNAL_WATCH.ALERT_TAG_PATTERN.test(source)) sent.push(`<cron_alert>\n${notice}\n</cron_alert>`);
  if (notDone || CRON_SUMMARY_TAG_PATTERN.test(source)) {
    sent.push(['<cron_summary>',
      ...(urgency !== 'fyi' || declaresCronUrgencyQuiet(header) ? [`urgency: ${urgency}`] : []),
      ...(notDone ? ['outcome: not_done'] : []),
      notice,
      // A file that is there is its own proof.
      ...artifacts.filter(item => existsSync(normalizeDeliverablePath(item, workingDirectory))).map(item => `artifact: ${item}`),
      '</cron_summary>'].join('\n'));
  }
  // A snapshot is never displayed. A decision keeps its event and action. Without a reason the ledger uses its own words.
  const snapshots = source.match(new RegExp(CRON_AGENT_SNAPSHOT.TAG_PATTERN.source, 'gi')) ?? [];
  const tag = CRON_EVENT_DECISIONS.DECISION_TAG;
  const decisions = parseStatedEventDecisions(source).map(({ eventId, action }) => `<${tag} id="${eventId}" action="${action}"></${tag}>`);
  return [...sent, ...(sent.length && body === notice ? [] : [body]), ...snapshots, ...decisions].join('\n');
}
