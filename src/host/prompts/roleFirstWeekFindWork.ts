import { ROLE_PROACTIVITY } from '../../shared/constants';

export function formatFirstWeekFindWorkPrompt(topicPreferences: string, avoidTitles: readonly string[], language: 'zh' | 'en'): string {
  if (language === 'en') {
    return [
      'This is a first-week check-in. You have no prior work products and no connected sources.',
      'Use your responsibilities, user expectations and context to propose specific starter work such as drafting a recurring brief template.',
      'Wait for the user to choose. Do not execute proposals, change files, send messages or invent data sources.',
      topicPreferences,
      ...(avoidTitles.length ? [`Avoid repeating these proposals: ${JSON.stringify(avoidTitles)}`] : []),
      `Write titles, prompts and rationale in English. Offer up to ${ROLE_PROACTIVITY.MAX_PROPOSALS} concise cards in this format:`,
      '```wake_proposals',
      '[{"title":"Short title","prompt":"A first-person request to start with a draft or plan"}]',
      '```',
      'If feasible, end with <decision>suggest</decision> and <rationale>One sentence on the benefit</rationale>. Otherwise use <decision>silence</decision>.',
    ].filter(Boolean).join('\n');
  }
  return [
    '这是新角色首周的主动巡检。履历里没有经手过的产物，也没有可供巡检的外部数据源。',
    '根据你的职责、用户期望和已有上下文，提议用户现在可以委托的具体起步工作，例如拟定一份定期简报的模板。',
    '本轮只提出建议，等待用户选择。不要执行提议、修改文件、发送消息或编造数据来源。',
    topicPreferences,
    ...(avoidTitles.length ? [`不要重复这些提议：${JSON.stringify(avoidTitles)}`] : []),
    `用用户的语言给出最多 ${ROLE_PROACTIVITY.MAX_PROPOSALS} 张简短卡片，格式如下：`,
    '```wake_proposals',
    '[{"title":"一句话标题","prompt":"以第一人称写给自己的一条委托，从草稿或计划开始"}]',
    '```',
    '有可行提议时，用 <decision>suggest</decision> 和一句 <rationale>说明为什么值得做</rationale> 结束；否则用 <decision>silence</decision>。',
  ].filter(Boolean).join('\n');
}
