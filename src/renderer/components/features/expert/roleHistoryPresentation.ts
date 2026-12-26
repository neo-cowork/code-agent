import { ROLE_ASSETS, ROLE_PROACTIVITY } from "@shared/constants";
import { STORED_WAKE_TRIGGER_PREFIXES } from "../../../i18n/roleWakeStored";

type WakeLabels = Record<'cadence' | 'event' | 'fallback' | 'firstWake', string> & { proactive?: string };
type DecisionLabels = Record<'advance' | 'report' | 'suggest', string>;

/** Only the summary prefix is a status; quoted tags elsewhere remain user text. */
export function formatRoleHistoryLine(line: string, labels: DecisionLabels, wakeLabels?: WakeLabels): string {
  if (wakeLabels) {
    const history = line.match(/^((?:- )?\d{4}-\d{2}-\d{2})(?: \| (.*?) \| | )([\s\S]*)$/);
    if (history) {
      const [, date, label, summary] = history;
      const prefix = label === undefined ? `${date} ` : `${date} | ${formatWakeSummary(label, wakeLabels)} | `;
      line = prefix + formatWakeSummary(summary, wakeLabels);
    } else {
      line = line.split('\n').map((part) => formatWakeSummary(part, wakeLabels)).join('\n');
    }
  }
  return line.replace(
    /^((?:- )?\d{4}-\d{2}-\d{2}(?: \| .*? \| | )|)[ \t]*\[(advance|report|suggest)\](?=\s|$)/gm,
    (_match, prefix: string, decision: keyof DecisionLabels) => `${prefix}${labels[decision]}`,
  );
}

function formatWakeSummary(value: string, labels: WakeLabels): string {
  const decision = value.match(/^\[(advance|report|suggest)\]\s*/)?.[0] ?? '';
  const summary = value.slice(decision.length);
  if (summary === ROLE_ASSETS.FIRST_WAKE_HISTORY_FALLBACK_SUMMARY) return decision + labels.firstWake;
  const prefix = ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX;
  if (labels.proactive && summary === prefix) return decision + labels.proactive;
  if (summary.match(ROLE_ASSETS.WAKE_TASK_PROMPT_PATTERN)?.index === 0 || summary === ROLE_ASSETS.WAKE_HISTORY_FALLBACK_SUMMARY) {
    return decision + labels.fallback;
  }
  for (const trigger of ['cadence', 'event'] as const) {
    const stored = STORED_WAKE_TRIGGER_PREFIXES[trigger];
    if (summary.startsWith(stored)) return decision + labels[trigger] + summary.slice(stored.length);
    // The serialized trigger label is stable; the Chinese view keeps it as before.
    if (labels.proactive && summary === `${prefix}(${trigger})`) return decision + labels[trigger];
  }
  return value;
}
