import type { GoalGateVerificationCard } from './agent';
import type { Message } from './message';

export interface GoalNoticePayload {
  kind: 'start' | 'met' | 'aborted';
  goal: string;
  reason?: string;
  suggestion?: string;
  turns?: number;
  tokensUsed?: number;
  durationMs?: number;
  degraded?: boolean;
  degradedReason?: string;
  /** New receipts store only status; older payloads can carry the full evidence card. */
  verificationCard?: Partial<GoalGateVerificationCard>;
}

interface GoalNoticeEnvelope {
  __goalNotice: GoalNoticePayload;
}

export function encodeGoalNotice(payload: GoalNoticePayload): string {
  return JSON.stringify({ __goalNotice: payload } satisfies GoalNoticeEnvelope);
}

export function parseGoalNotice(content: string): GoalNoticePayload | null {
  try {
    const notice = (JSON.parse(content) as Partial<GoalNoticeEnvelope> | null)?.__goalNotice;
    if (notice && typeof notice.goal === 'string' && typeof notice.kind === 'string') return notice;
  } catch {
    // Ordinary message content need not be JSON.
  }
  return null;
}

/** Storage omits source; recognize only a system timeline row, never user/model prose. */
export function isGoalNoticeMessage(message: Message): boolean {
  if (message.role !== 'system' || message.visibility === 'rewound' || typeof message.content !== 'string'
    || !message.content.includes('"__goalNotice"')) return false;
  return message.source === 'goal' || parseGoalNotice(message.content)?.kind === 'met';
}
