const unfinished = '评审没有做完，这次没有得出结论：';

export const goalReviewCopy = {
  quota: '评审没能运行：评审用的模型额度不足，请检查模型设置或稍后再试。',
  access: '评审没能运行：评审用的模型没有通过账号验证，请检查模型设置里的密钥。',
  timeout: unfinished + '等太久没有回应。',
  limit: unfinished + '用完了允许的步数或用量。',
  stopped: unfinished + '中途被停止。',
  failed: unfinished + '评审过程出错。',
  empty: '评审没有给出内容。',
} as const;
