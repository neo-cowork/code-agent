import { useComposerStore } from '../../../../stores/composerStore';

// Only explicit expert picks supersede a standby team. Restoring a session does not.
export function selectComposerExpert(id: string, setActiveAgentId: (id: string) => void) {
  const composer = useComposerStore.getState();
  if (composer.selectedTeamRecipeId || composer.divisionGoal != null) composer.setSelectedTeamRecipeId(null);
  setActiveAgentId(id);
}
