/** Host-owned reference to an inbox message. An IMAP UID only identifies mail within one UID epoch. */
export interface MailboxForwardReference {
  jobId: string;
  account: string;
  mailbox: string;
  uid: number;
  uidValidity: number;
  senderAddress: string;
}

export interface MailboxForwardCard {
  connectedAddress: string | null;
  enabled: boolean;
  allowedSenders: string[];
  defaultRoleId: string | null;
  replyWithResult: boolean;
  sendCapableRoleIds: string[];
}

export type MailboxForwardSaveResult =
  | { ok: true; state: MailboxForwardCard }
  | { ok: false; code: 'invalid_args' };

export type MailboxForwardRedoError =
  | 'mail_missing'
  | 'sender_not_allowed'
  | 'expert_cannot_send'
  | 'already_redone'
  | 'redo_unavailable';

export interface MailboxForwardRedoReceipt {
  roleId: string | null;
}

export type MailboxForwardRedoResult =
  | { ok: true; receipt: MailboxForwardRedoReceipt }
  | { ok: false; code: MailboxForwardRedoError };
