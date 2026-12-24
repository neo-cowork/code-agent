/** What an online-document write card shows before the user decides. Shared by the host summary and the card. */
export const CONNECTOR_WRITE_TARGET = {
  /** How far back in the same chat a file or sheet name may come from. */
  LOOKBACK_MESSAGES: 200,
  /** Changes carried on the request; the rest are only counted. */
  MAX_CHANGES: 20,
  /** Changes on the card face and in the one-line parked summary; the rest go to the scrollable details. */
  FACE_CHANGES: 3,
  NAME_MAX_CHARS: 80,
  VALUE_MAX_CHARS: 200,
  /** Characters kept when only an opaque document id is known. */
  ID_ENDING_CHARS: 6,
  /** Per-value and per-name caps inside the one-line parked summary (itself capped at 300). */
  SUMMARY_VALUE_CHARS: 36,
  SUMMARY_NAME_CHARS: 48,
} as const;

/** Bounds of the generic "argument: value" preview on approval cards. */
export const PARAM_PREVIEW = {
  MAX_LINES: 3,
  TEXT_MAX_CHARS: 120,
  NESTED_MAX_CHARS: 240,
  /** Below this much room left, the remaining entries are counted instead of started. */
  NESTED_MIN_CHARS: 16,
  NESTED_MAX_ITEMS: 5,
  NESTED_MAX_DEPTH: 4,
} as const;
