import type { CronUrgency } from '@shared/contract/sessionAutomation';
import { displayCronResultText } from './displayCronResultText';
import { isCronPermissionDeniedMarker, isUserOnlyCronDenial } from '@shared/cronPermissionDenied';
import { declaresCronUrgencyQuiet, isCronUrgency, parseUrgencyHeader } from '@shared/cronUrgency';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Presentation only: unknown action results remain available in technical details. */
export function cronRunResultView(value: unknown): {
  isAgentResult: boolean;
  memoryOutcome?: 'saved' | 'declined';
  urgency?: CronUrgency;
  summaryText?: string;
  artifacts: string[];
  alertReason?: string;
} {
  if (!isRecord(value) || typeof value.sessionId !== 'string' ||
      (value.actionType !== 'demonstration' && (typeof value.agentType !== 'string' || typeof value.prompt !== 'string'))) {
    return { isAgentResult: false, artifacts: [] };
  }
  const digest = isRecord(value.digest) ? value.digest : undefined;
  const source = typeof digest?.fullSummary === 'string' ? digest.fullSummary
    : typeof digest?.summary === 'string' ? digest.summary : '';
  const summaryText = displayCronResultText(source) || undefined;
  const parsed = parseUrgencyHeader(source);
  const declaredInDigest = parsed.urgency !== 'fyi' || declaresCronUrgencyQuiet(source);
  // A user-only denial was capped to the persisted tier by the host; the digest header must not override it.
  const cappedByHost = isUserOnlyCronDenial(value.permissionDenied) && isCronUrgency(value.urgency);
  // Host normalizes an absent header to fyi. Do not invent a declared chip for it.
  const urgency = cappedByHost
    ? value.urgency as CronUrgency
    : declaredInDigest
    ? parsed.urgency
    : isCronUrgency(value.urgency) && value.urgency !== 'fyi'
      ? value.urgency
      : undefined;
  const artifacts = Array.isArray(digest?.artifacts)
    ? [...new Set(digest.artifacts
      .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      .map((artifact) => artifact.trim()))]
    : [];
  const alertReason = typeof value.alertReason === 'string'
    ? displayCronResultText(value.alertReason) || undefined
    : undefined;
  return {
    isAgentResult: true,
    memoryOutcome: value.memorySaved === true ? 'saved'
      : isCronPermissionDeniedMarker(value.declinedMemorySave) ? 'declined' : undefined,
    urgency,
    summaryText,
    artifacts,
    alertReason,
  };
}
