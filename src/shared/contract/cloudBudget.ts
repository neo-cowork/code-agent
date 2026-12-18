export interface CloudBudgetBlock {
  code: 'CLOUD_BUDGET_REACHED' | 'CLOUD_USAGE_UNAVAILABLE';
  limit: number | null;
  resetAt: number | null;
}

export interface CloudBudgetSetting {
  accountId: string;
  limit: number;
  resetAt: number;
}
