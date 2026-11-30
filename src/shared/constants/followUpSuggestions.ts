// 用户在确认卡上拒绝了某一步之后，建议条给的固定三条下一步。
// host 只发 id（text 留空），renderer 按 id 取当前界面语言的文案；不认识的 id 不上屏。
export const USER_DENIED_SUGGESTION_SOURCE = 'user_denied';

export const USER_DENIED_SUGGESTION_IDS = {
  anotherWay: 'user-denied-another-way',
  skipStep: 'user-denied-skip-step',
  explainWhy: 'user-denied-explain-why',
} as const;
