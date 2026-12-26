// One ceiling per member across the original submission and its only correction.
export const TEAM_CHECK_MEMBER_USD = 1;

/** The recipe does not pair every author with one reviewer in another role, or has no lead. */
export const TEAM_CHECK_GRAPH_INVALID = 'INVALID_TEAM_CHECK_GRAPH';

/** The brief passed every check and is in the library, but could not be saved to the conversation. */
export const TEAM_BRIEF_UNSAVED = 'TEAM_BRIEF_UNSAVED';
/** Another closing message could not be saved, but it and the work so far are in the library, marked undelivered. */
export const TEAM_NOTICE_ARCHIVED = 'TEAM_NOTICE_ARCHIVED';
/** Any other closing message (a gap, a failure or a plain summary) could not be saved anywhere. */
export const TEAM_NOTICE_UNSAVED = 'TEAM_NOTICE_UNSAVED';
export type TeamUnsavedCode = typeof TEAM_BRIEF_UNSAVED | typeof TEAM_NOTICE_ARCHIVED | typeof TEAM_NOTICE_UNSAVED;

/** Longest new assignment text kept in the public team record. */
export const TEAM_ASSIGNMENT_TEXT_LIMIT = 500;

export const TEAM_SOURCE_FOLDER_REQUIRED = 'TEAM_SOURCE_FOLDER_REQUIRED';
