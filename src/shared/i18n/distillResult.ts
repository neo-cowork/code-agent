export const distillResult = {
  zh: {
    empty: '没有发现重复出现的做法，所以没有生成技能草稿。',
    covered: (name: string) => `已有的「${name}」可以处理这项工作，所以没有生成技能草稿。`,
  },
  en: {
    empty: 'No recurring workflow was found, so no skill draft was created.',
    covered: (name: string) => `“${name}” already covers this workflow, so no skill draft was created.`,
  },
};
