type Locale = 'zh' | 'en';

const COPY = {
  zh: {
    allMembersDoneHeading: '团队成员已完成，以下是各成员的要点整理：',
    partialMembersDoneHeading: '部分团队成员已完成，以下是已收集到的要点整理：',
    memberIncomplete: (roleName: string) => `${roleName}：本次未能完成。`,
    memberBlock: (roleName: string, body: string) => `${roleName}：\n${body}`,
    executionFailed: '本次团队协作未能顺利完成，暂时无法生成汇总。你可以稍后重试，或直接把目标发给我处理。',
    emptyOutput: '团队成员已完成，但没有返回可整理的内容。你可以稍后重试，或直接告诉我需要处理的目标。',
    leadEmptySummary: '团队成员已完成，但未能生成最终汇总。你可以在右侧「专家」面板查看各成员的产出，或直接告诉我需要怎么整理。',
  },
  en: {
    allMembersDoneHeading: 'All team members have finished. Here are their key points:',
    partialMembersDoneHeading: 'Some team members finished. Here are the key points collected so far:',
    memberIncomplete: (roleName: string) => `${roleName}: could not complete this step.`,
    memberBlock: (roleName: string, body: string) => `${roleName}:\n${body}`,
    executionFailed: 'The team collaboration could not finish, so no summary was generated. You can try again later or send the goal directly to me.',
    emptyOutput: 'The team members finished, but returned no content to summarize. You can try again later or tell me what you would like to work on.',
    leadEmptySummary: 'The team members finished, but a final summary could not be generated. You can review each member\'s output in the Specialists panel, or tell me how you would like it summarized.',
  },
} as const;

export function teamRecipeDeterministicHeading(locale: Locale, partialFailure: boolean): string {
  return partialFailure ? COPY[locale].partialMembersDoneHeading : COPY[locale].allMembersDoneHeading;
}

export function teamRecipeMemberIncompleteLine(locale: Locale, roleName: string): string {
  return COPY[locale].memberIncomplete(roleName);
}

export function teamRecipeMemberBlock(locale: Locale, roleName: string, body: string): string {
  return COPY[locale].memberBlock(roleName, body);
}

export function teamRecipeDeterministicFallback(
  locale: Locale,
  kind: 'execution_failed' | 'empty_output',
): string {
  return kind === 'execution_failed' ? COPY[locale].executionFailed : COPY[locale].emptyOutput;
}

export function teamRecipeLeadEmptySummaryFallback(locale: Locale): string {
  return COPY[locale].leadEmptySummary;
}
