// One ceiling per member across the original submission and its only correction.
export const TEAM_CHECK_MEMBER_USD = 1;

/** The brief passed every check and is in the library, but could not be saved to the conversation. */
export const TEAM_BRIEF_UNSAVED = 'TEAM_BRIEF_UNSAVED';
/** Any other closing message (a gap, a failure or a plain summary) could not be saved. */
export const TEAM_NOTICE_UNSAVED = 'TEAM_NOTICE_UNSAVED';
export type TeamUnsavedCode = typeof TEAM_BRIEF_UNSAVED | typeof TEAM_NOTICE_UNSAVED;
