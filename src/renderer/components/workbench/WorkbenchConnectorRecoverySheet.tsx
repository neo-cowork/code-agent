import { useWorkbenchCapabilityQuickActionRunner } from '../../hooks/useWorkbenchCapabilityQuickActionRunner';
import type { WorkbenchConnectorRegistryItem } from '../../utils/workbenchCapabilityRegistry';
import { WorkbenchCapabilitySheetLite } from './WorkbenchCapabilitySheetLite';

export function WorkbenchConnectorRecoverySheet({
  capability,
  onClose,
}: {
  capability: WorkbenchConnectorRegistryItem;
  onClose: () => void;
}) {
  const { runningActionKey, actionErrors, completedActions, runQuickAction } = useWorkbenchCapabilityQuickActionRunner();
  return (
    <WorkbenchCapabilitySheetLite
      isOpen
      capability={capability}
      runningActionKey={runningActionKey}
      actionError={actionErrors[capability.key]}
      completedAction={completedActions[capability.key]}
      onQuickAction={runQuickAction}
      onClose={onClose}
    />
  );
}
