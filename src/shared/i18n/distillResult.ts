const zhName = '整理常用流程';
const enName = 'Capture recurring workflows';

export const distillResult = {
  zh: {
    displayName: zhName,
    empty: `「${zhName}」没有发现重复出现的做法，所以没有生成技能草稿。`,
    covered: (name: string) => `已有的「${name}」可以处理这项工作，所以没有生成技能草稿。`,
  },
  en: {
    displayName: enName,
    empty: `“${enName}” found no recurring workflow, so no skill draft was created.`,
    covered: (name: string) => `“${name}” already covers this workflow, so no skill draft was created.`,
  },
};
