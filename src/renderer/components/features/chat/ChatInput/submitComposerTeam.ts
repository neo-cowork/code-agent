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
  // Two complementary duties count even without a named team.
  const duties = request.replace(/^(?:按任务分工|分工)[，,:：\s]*/, '');
  const clauses = duties.replace(/^(?:安排|让)/, '').split(/[，,；;。！？!?\n]/).map(part => part.trim()).filter(Boolean);
  const [first = '', second = ''] = clauses;
  // Account for the whole request. A trailing unknown clause can change its intent.
  const hasDeliveryTail = (start: number) => clauses.slice(start).every(part =>
    /^(?:分别标注来源|以.+为准|(?:交|提交)一份.+|独立复核(?:后(?:交|提交).+)?)$/.test(part));
  if (/^(?:组(?:建)?(?:一个|个)?团队|使用团队|让团队)(?:来|去|帮我|负责|分工)\s*\S/.test(first)
    || /^(?:set up|assemble|form|use) (?:a|the) team to \S/i.test(first)) return hasDeliveryTail(1);

  if (/^一(?:个)?人(?:负责)?(?:撰写|写)/.test(first)
    && /^另?一(?:个)?人(?:负责)?(?:复核|审核|审稿)$/.test(second)) return hasDeliveryTail(2);
  if (/^have one (?:person|member) write\b.+? and another (?:review|check)\b/i.test(request)) return true;

  // Independent review is a second duty. Counts and repeated mentions aren't.
  const divided = duties !== request;
  const sourceRequest = first.match(/^divide (?:this|the) task of checking (.+?)(?:\. (?:cite each source and )?independently review [^.]+\.?)?$/i);
  const twoReaders = /^一(?:个)?人核对/.test(first) && /^另?一(?:个)?人核对/.test(second);
  if (!hasDeliveryTail(twoReaders ? 2 : 1)) return false;
  if (divided && clauses.slice(1).some(part => part.startsWith('独立复核'))) return true;
  if (!sourceRequest && !twoReaders && !(divided && /^(?:核对|调查)/.test(first))) return false;

  // Only count named sources in the assignment, not the preview's default slots or later output names.
  const assignment = twoReaders ? [first, second].join(',') : sourceRequest?.[1] ?? first;
  if (!/\.md[.]?$/i.test(assignment)) return false;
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
