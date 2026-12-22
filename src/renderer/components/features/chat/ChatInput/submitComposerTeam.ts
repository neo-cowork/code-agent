import { useTeamRecipeStore } from '../../../../stores/teamRecipeStore';
import { launchTeamRecipe } from '../../../../utils/launchTeamRecipe';
import { teamRecipeErrorText } from '../../../../utils/teamRecipeError';
import { launchRecipe } from '../../../../services/teamClient';
import { useComposerStore } from '../../../../stores/composerStore';
import { toast } from '../../../../hooks/useToast';
import type { Translations } from '../../../../i18n';

export function shouldPreviewDivision(text: string) {
  const { dismissedDivision, selectionRevision } = useComposerStore.getState();
  if (dismissedDivision) {
    useComposerStore.setState({ dismissedDivision: undefined });
    if (dismissedDivision.revision === selectionRevision && dismissedDivision.goal === text) return false;
  }
  const fixedBatch = /批量|批处理|逐[个份项张条件页行篇一]|每(?:一个|一)?[个份项张条件页行篇]|依次|batch|\b(?:each|every) (?:file|document|image|item|row|page)\b|one by one/i;
  const question = /什么|有何|哪[些个里种]|需要几|多少|怎么|为何|如何|是否|要多久|[吗呢?？][。！!]*$/;
  if (fixedBatch.test(text) || question.test(text)) return false;
  // A team or division phrase alone can be the subject of an informational question.
  const request = text.match(/^(?:请帮我|请|麻烦|帮我)?(?:按任务分工|分工|组(?:个|建一个)团队|让团队分工)[，,:：\s]*(?:来|帮我|去)?(.+)$/su);
  if (request) return /^(?:核对|调查|调研|整理|分析|检查|完成|撰写|编写|汇总|评审|复核|对比|比较|研究|制作|处理|审查|制定|起草|设计|查找|收集|交付|做一)/u.test(request[1]);
  return /^(?:please )?(?:divide (?:this|the) task|split (?:this|the) work (?:among|between)|assemble a team)\b/i.test(text);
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
