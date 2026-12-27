import { ROLE_PROACTIVITY } from '@shared/constants';

/** Stored host wake-trigger prefixes matched verbatim by roleHistoryPresentation; bytes must stay unchanged. */
export const STORED_WAKE_TRIGGER_PREFIXES = {
  cadence: `${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}（cadence 触发）`,
  event: `${ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX}（event 触发）`,
} as const;
