import { divisionSources } from '@shared/contract/taskDivision';
import { useTeamRecipeStore } from '../../../../stores/teamRecipeStore';
import { launchTeamRecipe } from '../../../../utils/launchTeamRecipe';
import { teamRecipeErrorText } from '../../../../utils/teamRecipeError';
import { launchRecipe } from '../../../../services/teamClient';
import { useComposerStore } from '../../../../stores/composerStore';
import { toast } from '../../../../hooks/useToast';
import type { Translations } from '../../../../i18n';

// Interrogatives are a closed class, unlike the verbs that can name a task.
const QUESTION = /[?？]|[吗呢么][。.！!]*$|什么|[怎哪谁啥]|(?<![任几])何|有多|多[久长少大]|(?<![这那前后近好十])几|[是能可会]否|(\p{Script=Han})[不没]\1|\b(?:how|what|why|which|whether)\b|(?:^|[,.;:]\s*)(?:is|are|do|does|did|can|could|should|would|will)\s/iu;
const FILE = String.raw`(?:[a-z0-9_-][a-z0-9._-]*|(?<=\s)[\p{L}\p{N}_-]+)\.md`;

// An English imperative is a request by its form. The team, or each member's own duty, must be its object.
const EN_TEAM = /^(?:set up|assemble|form|use) (?:a|the) team to (?!do (?!an? |the |this |my |our ))\S/i;
const EN_DUTIES = /^have one (?:person|member) (.+?),? and another (?:person |member )?(.+?)[.!]*$/i;
const EN_SOURCES = new RegExp(String.raw`^divide (?:this|the) task of checking (${FILE}(?:(?:, (?:and )?| and )${FILE})+)(?:\. (?:cite each source and )?independently review (?:the|each) \w+)?\.?$`, 'iu');

// The same Chinese clause can be the topic of a question or a remark, so only these openings make it a request.
const ASK = /^(?:请你?|麻烦你?|帮我)+\s*/;
// Forming a team is explicit. An existing team needs a stated job, because its name also starts nouns such as 团队负责人.
const TEAM = /^(?:组建?(?:一个|个)?团队(?:来|去)\s*\S|(?:使?用|让|组建?)(?:一个|个)?团队(?:来|去|负责|分工)\s*(?:做|写|撰写|起草|完成|整理|核对|调查|调研|研究|分析|比较|对比|评估|复核|审阅|准备|制作|设计|策划|处理|优化))/;
const DIVIDE = /^(?:(?:按任务)?分工|(?:安排|让)[两二2](?:个|位|名)?(?:人|成员)(?:分别|分工))[，,:：\s]*/;
const ASSIGN = /^(?:安排|让|由)/;
const DUTY = /^(?:另外?)?一(?:个|位|名)?(?:人|成员)(?:来|去)?(?:负责)?\s*(\S.*)$/;
// Checking is the whole clause. A second operation beside it makes the request something else.
const SOURCES = new RegExp(String.raw`^(?:核对|调查|调研)\s*(${FILE}(?:\s*(?:、|和|与|以?及)\s*${FILE})+)$`, 'iu');
const CHECK = /^(?:核对|调查|调研)[^并再后]+$/;
const REVIEW = /^独立复核(?:后(?:交|提交)[^并再]+)?$/;
const DELIVERY = /^(?:分别标注来源|以.+为准|(?:最后|再)?(?:交|提交)一份[^并再]+)$/;

const distinct = (sources: string) => divisionSources(sources).length > 1;

/** Ordinary send is the default. Only a request for a team, or for two distinct duties, opens the preview. */
function asksForTeam(text: string): boolean {
  if (QUESTION.test(text)) return false;
  const english = text.replace(/^please\s+/i, '');
  if (EN_TEAM.test(english)) return true;
  const pair = english.match(EN_DUTIES);
  if (pair) return pair[1] !== pair[2];
  const listed = english.match(EN_SOURCES);
  if (listed) return distinct(listed[1]);

  const split = (value: string) => value.split(/[，,；;。！!\n]|、(?=(?:另外?)?一(?:个|位|名)?(?:人|成员))/)
    .map(part => part.trim()).filter(Boolean);
  // Only the first request counts. A later one can be material the first one works on.
  const asked = split(text).find(part => ASK.test(part));
  if (asked && TEAM.test(asked.replace(ASK, ''))) return true;
  if (!ASK.test(text)) return false;

  const request = text.replace(ASK, '');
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
  if (work === request || !rest.every(finishes)) return false;
  const sources = first.match(SOURCES)?.[1];
  return sources ? distinct(sources) : CHECK.test(first) && rest.some(part => REVIEW.test(part));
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
