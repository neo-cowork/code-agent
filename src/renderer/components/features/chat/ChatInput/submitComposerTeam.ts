import { divisionSources } from '@shared/contract/taskDivision';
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

  // Only affirmative requests can interrupt an ordinary send.
  if (/[?？]|[吗呢][。！!]*$|什么|有何|怎么|如何|为何|是否|哪[些个里种]|几|多少|何时/.test(text)) return false;
  const request = text.replace(/^(?:请帮我|请|麻烦|帮我|please\s+)\s*/i, '');
  if (/^(?:组(?:建)?(?:一个|个)?团队|使用团队|让团队)(?:来|去|帮我|负责|分工)\s*\S/.test(request)
    || /^(?:set up|assemble|form|use) (?:a|the) team to \S/i.test(request)) return true;

  // Two complementary duties count even without a named team.
  const duties = request.replace(/^(?:按任务分工|分工)[，,:：\s]*/, '');
  const [first, second = ''] = duties.replace(/^(?:安排|让)/, '').split(/[，,；;]\s*/, 2);
  if (/^一(?:个)?人(?:负责)?(?:撰写|写)/.test(first)
    && /^另?一(?:个)?人(?:负责)?(?:复核|审核|审稿)/.test(second)) return true;
  if (/^have one (?:person|member) write\b.+? and another (?:review|check)\b/i.test(request)) return true;

  // Independent review is a second duty. Counts and repeated mentions aren't.
  const divided = duties !== request;
  if (divided && /^.+[，,；;。]\s*独立复核(?:后|[，,。！!]|$)/.test(duties)) return true;
  const sourceCheck = divided && /^(?:核对|调查)/.test(duties);
  const twoReaders = /^一(?:个)?人核对/.test(first) && /^另?一(?:个)?人核对/.test(second);
  if (!sourceCheck && !twoReaders) return false;

  // Only count named sources in the assignment, not the preview's default slots or later output names.
  const assignment = twoReaders ? [first, second].join(',') : first;
  if (!/\.md[。！!.]?\s*$/i.test(assignment)) return false;
  const sources = divisionSources(assignment);
  return sources.filter(source => /\.md$/i.test(source)).length >= 2;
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
