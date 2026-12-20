import { demoText } from '@shared/demoDraftText';

export const draftCopy = {
  zh: {
    ...demoText.zh,
    make: '生成技能草稿', edit: '编辑步骤', badge: '来自示范', save: '保存草稿', saved: '已保存，原始记录已清除。后续修改自动保存。',
    savedEdit: '修改已保存', saving: '正在保存', retry: '重试', error: '无法打开或保存草稿，请重试。',
    trial: '请先换份样例试跑，再采纳这份草稿。', complete: '已补齐，下一步换份样例试跑。',
    left: '还有 {n} 项待选，补齐后才能试跑', one: '还有 1 项待选，补齐后才能试跑',
    periodQuestion: '下次用哪段时间？', remove: '删除', step: '步骤', start: '开始日期', end: '结束日期',
    empty: '没有步骤，无法试跑。', loading: '正在整理步骤', clear: '保存后清除原始记录。', close: '关闭',
  },
  en: {
    ...demoText.en,
    make: 'Make a skill draft', edit: 'Edit steps', badge: 'Demonstration', save: 'Save draft', saved: 'Saved and recording cleared. Further edits save automatically.',
    savedEdit: 'Changes saved', saving: 'Saving', retry: 'Retry', error: 'Couldn’t open or save this draft. Please try again.',
    trial: 'Try another sample before adopting this draft.', complete: 'Complete. Next, try a run on another sample.',
    left: '{n} choices left before a trial run', one: '1 choice left before a trial run',
    periodQuestion: 'Which period should I use next time?', remove: 'Delete', step: 'Step', start: 'Start date', end: 'End date',
    empty: 'No steps left. A trial run needs steps.', loading: 'Organizing steps', clear: 'Saving clears the original recording.', close: 'Close',
  },
};

export function demoCopy(language: string) {
  return language === 'en' ? draftCopy.en : draftCopy.zh;
}
