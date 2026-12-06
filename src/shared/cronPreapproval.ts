/** The rules and phrases shown for the exact task prompt being saved. */
export interface CronPreapprovalPreview {
  confirmation: string;
  rules: Array<{ rule: string; roleId?: string; phrases: string[] }>;
}

export const CRON_PREAPPROVAL_CHANGED = 'CRON_PREAPPROVAL_CHANGED';
