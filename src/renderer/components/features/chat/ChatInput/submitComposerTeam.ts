import { divisionSources } from '@shared/contract/taskDivision';
import { useTeamRecipeStore } from '../../../../stores/teamRecipeStore';
import { launchTeamRecipe } from '../../../../utils/launchTeamRecipe';
import { teamRecipeErrorText } from '../../../../utils/teamRecipeError';
import { launchRecipe } from '../../../../services/teamClient';
import { useComposerStore } from '../../../../stores/composerStore';
import { toast } from '../../../../hooks/useToast';
import type { Translations } from '../../../../i18n';

// Questions and remarks. Interrogatives are a closed class, unlike the verbs that can name a task.
const NOT_A_REQUEST = /[?？]|[吗呢么了][。.！!]*$|什么|[怎哪谁啥]|(?<![任几])何|多[久长少大]|(?<![这那前后近好十])几|[是能可会]否|(\p{Script=Han})[不没]\1|\b(?:how|what|why|which|whether)\b|(?:^|[,.;:]\s*)(?:is|are|do|does|did|can|could|should|would|will)\s/iu;
const ASK = /^(?:请你?|麻烦你?|帮我|please\s+)+\s*/i;
// The team itself is the object of the request.
const USE_TEAM = /^(?:组建?(?:一个|个)?|使?用(?:一个|个)?|让)团队(?:来|去|帮我|负责|分工)\s*\S|^(?:set up|assemble|form|use) (?:a|the) team to \S/i;
const DIVIDE = /^(?:(?:按任务)?分工|(?:安排|让)[两二2](?:个|位|名)?(?:人|成员)(?:分别|分工))[，,:：\s]*/;
const ASSIGN = /^(?:安排|让|由)/;
const DUTY = /^(?:另外?)?一(?:个|位|名)?(?:人|成员)(?:来|去)?(?:负责)?\s*(\S.*)$/;
const EN_DUTIES = /^have one (?:person|member) (.+?),? and another (?:person |member )?(.+?)[.!]*$/i;
const CHECK = /^(?:核对|调查|调研)/;
const EN_CHECK = /^divide (?:this|the) task of checking (.+?)(?:\. (?:cite each source and )?independently review [^.]+)?[.]?$/i;
const REVIEW = /^独立复核(?:后(?:交|提交).+)?$/;
// Ways to finish the same assignment. Any other trailing clause may turn it into a batch, so it stays in chat.
const DELIVERY = /^(?:分别标注来源|以.+为准|(?:最后|再)?(?:交|提交)一份.+)$/;

const namesTwoSources = (work: string) =>
  /\.md$/i.test(work) && divisionSources(work).filter(source => /\.md$/i.test(source)).length >= 2;

/** Ordinary send is the default. Only a request for a team, or for two distinct duties, opens the preview. */
function asksForTeam(text: string): boolean {
  if (NOT_A_REQUEST.test(text)) return false;
  const split = (value: string) => value.split(/[，,；;。！!\n]|、(?=(?:另外?)?一(?:个|位|名)?(?:人|成员))/)
    .map(part => part.trim()).filter(Boolean);
  if (split(text).some((part, i) => (i === 0 || ASK.test(part)) && USE_TEAM.test(part.replace(ASK, '')))) return true;

  const request = text.replace(ASK, '');
  const pair = request.match(EN_DUTIES);
  if (pair) return pair[1] !== pair[2];
  const sources = request.match(EN_CHECK)?.[1];
  if (sources) return namesTwoSources(sources);

  const work = request.replace(DIVIDE, '');
  const clauses = split(work.replace(ASSIGN, ''));
  const finishes = (part: string) => DELIVERY.test(part) || REVIEW.test(part);
  // One member does this, another does that.
  const duties = clauses.flatMap(part => part.match(DUTY)?.[1] ?? []);
  if (duties.length) {
    return (work !== request || ASSIGN.test(work)) && new Set(duties).size > 1
      && clauses.every(part => DUTY.test(part) || finishes(part));
  }
  // Divided checking needs two named sources, or an independent reviewer as the second role.
  const [first = '', ...rest] = clauses;
  return work !== request && CHECK.test(first) && rest.every(finishes)
    && (namesTwoSources(first) || rest.some(part => REVIEW.test(part)));
}

export function shouldPreviewDivision(text: string) {
  const { dismissedDivision, selectionRevision } = useComposerStore.getState();
  if (dismissedDivision) {
    useComposerStore.setState({ dismissedDivision: undefined });
    if (dismissedDivision.revision === selectionRevision && dismissedDivision.goal === text) return false;
  }
  return asksForTeam(text);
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
