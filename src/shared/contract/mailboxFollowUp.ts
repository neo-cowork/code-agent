export interface MailboxFollowUpView {
  counterparty: string | null;
  promise: string | null;
  dueDate: string | null;
  nudgeDraft: string | null;
  reminded: boolean;
  status: 'open' | 'closed' | 'deleted';
}

export interface MailboxFollowUpReceipt {
  id: string;
  kind: 'tracking' | 'reply' | 'due';
}

export function isMailboxFollowUpDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
