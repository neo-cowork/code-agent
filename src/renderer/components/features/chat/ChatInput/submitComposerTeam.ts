import { useTeamRecipeStore } from '../../../../stores/teamRecipeStore';
import { launchTeamRecipe } from '../../../../utils/launchTeamRecipe';
import { teamRecipeErrorText } from '../../../../utils/teamRecipeError';
import { launchRecipe } from '../../../../services/teamClient';
import { useComposerStore } from '../../../../stores/composerStore';
import { toast } from '../../../../hooks/useToast';
import type { Translations } from '../../../../i18n';

export function requestsDivision(text: string) {
  return /^(?:请|麻烦|帮我|请帮我)?(?:按任务分工|分工(?:核对|调查|调研|整理|分析|检查|完成)|组(?:个|建一个)团队|让团队分工)|^(?:please )?(?:divide (?:this|the) task|split (?:this|the) work (?:among|between)|assemble a team)\b/i.test(text)
    && !/批量|批处理|逐个|每个文件|batch|each file|是什么|什么意思|需要几|多少人|怎么做|为什么|如何|[吗呢?？]$/i.test(text);
}

export async function submitComposerTeam(id: string, goal: string, sessionId: string | null, t: Translations,
  clear: () => void, restore: () => void) {
  const recipe = useTeamRecipeStore.getState().recipes.find(item => item.id === id);
  const composer = useComposerStore.getState();
  composer.setSelectedTeamRecipeId(null);
  if (!recipe) return false;
  clear();
  const excluded = composer.standbyExcludedMemberKeys;
  const result = sessionId ? await launchRecipe(sessionId, recipe.id, goal, excluded)
    : await launchTeamRecipe(recipe.id, recipe.name, goal, excluded);
  if (!result.ok) {
    restore();
    toast.error(teamRecipeErrorText(result.error ?? '', t.team.checkGraphInvalid) || t.chatInputSubmit.teamRecipeLaunchFailed);
  }
  return true;
}
