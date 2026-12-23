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
  const question = /什么|有何|哪[些个里种]|(?:要|花|耗时|用时|需|得用|得等)\s*几|多少|怎么|为何|如何|是否|多久|多长时间|何时|能否|可否|能不能|会不会|[吗呢?？][。！!]*$/;
  const quantityQuestion = /几(?:\s*个)?\s*(?:人|步|次|(?:工作|自然|日历|交易)?(?:天|日|周|星期|礼拜|月|季度|年|小时|钟头|分钟|秒))/;
  if (fixedBatch.test(text) || question.test(text) || quantityQuestion.test(text)) return false;

  // A collection plus a repeated transformation can imply a batch without explicit batch wording.
  const collection = /(?:[0-9两二三四五六七八九十百千]\s*[个份项张条件页行篇封]|[这那一][些批组]|所有|全部|多个)/;
  // Match an instruction after the objects or at a clause boundary, not words in their names.
  const transform = /(?:[，,。；;：:\n]|文件|文档|图片|照片|合同|统一|全部|都)\s*(?:转换|转成|转为|转(?=\s*[a-z])|改成|改为|另存|保存为|存为|改名|重命名|压缩|缩小|放大|裁剪|替换|格式化|翻译|导出|加水印)/i;
  const uniformAction = /(?:统一|全部|都)\s*(?:处理|修改|调整|改写|删除|生成|提取)/;
  // A uniform operation on the input set remains a batch regardless of the output format.
  const uniformObjects = /(?:统一|全部|都)\s*[把将]/.test(text);
  const batchProcessing = /处理/.test(text) && uniformObjects;
  if (collection.test(text) && (transform.test(text) || uniformAction.test(text) || batchProcessing)) return false;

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
