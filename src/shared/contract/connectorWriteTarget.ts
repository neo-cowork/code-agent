/** What an operation does to the range. `other` = an operation Neo does not recognise. */
export const CONNECTOR_WRITE_CHANGE_KINDS = ['value', 'format', 'merge', 'picture', 'other'] as const;

export interface ConnectorWriteChange {
  /** A1-style range, e.g. `A1` or `B2:AA10`. */
  range: string;
  kind: (typeof CONNECTOR_WRITE_CHANGE_KINDS)[number];
  /**
   * New content, redacted and capped; absent = the call did not say. Empty string clears the range,
   * unless `valueOmittedChars` says there is content that nobody can see (spaces, zero-width characters).
   */
  value?: string;
  /** Characters of the new content that `value` leaves out. */
  valueOmittedChars?: number;
}

/**
 * Where an online-document write lands and what it writes. Built only by the host from the intercepted
 * arguments and earlier results of the same chat; never trusted from tool arguments. All text is untrusted
 * document content that the host has already stripped, capped and redacted.
 */
export interface ConnectorWriteTarget {
  /** `name` when a lookup in this chat matched exactly; otherwise a link or the end of the id. */
  document: { name?: string; link?: string; idEnding?: string };
  /** Neither field = the call did not name a sheet. */
  sheet: { name?: string; id?: string };
  changes: ConnectorWriteChange[];
  /** Changes beyond `changes`; total = changes.length + changesNotIncluded. */
  changesNotIncluded: number;
}
