import type { CloudBudgetBlock } from '@shared/contract/cloudBudget';
import { cloudBudgetReason } from '@shared/i18n/cloudBudget';
import { useI18n } from '../../../hooks/useI18n';
import { openBudgetSettings } from '../../../utils/budgetSettingsNavigation';
import { Button } from '../../primitives';

export function CloudBudgetNotice({ block }: { block: CloudBudgetBlock }) {
  const { t, language } = useI18n();
  return (
    <div role="status" data-testid="cloud-budget-notice" className="space-y-2 rounded-lg border border-zinc-700 p-3 text-sm text-zinc-200">
      <p>{cloudBudgetReason(block, language)}</p>
      {block.code === 'CLOUD_BUDGET_REACHED' && (
        <Button size="sm" onClick={openBudgetSettings}>{t.settings.general.budget.cloudAction}</Button>
      )}
    </div>
  );
}
