import { describe, expect, it } from 'vitest';

import { asksHelperToQuestionUser } from '../../../src/host/agent/helperQuestionIntent';

describe('asksHelperToQuestionUser', () => {
  it.each([
    '向用户问下列问题，等用户回复。',
    '给用户发一条消息：「明天团队聚餐。你能参加吗？」',
    '跟用户确认一下聚餐安排：「明天团队聚餐。你能参加吗？」',
    '请给用户发：「明天团队聚餐。你能参加吗？」等用户回答后再统计人数。',
    '请跟用户确认：「明天团队聚餐。你能参加吗？」等用户回答后再统计人数。',
    '跟用户确认『明天团队聚餐。几点到呢』',
    '请给用户发：「明天团队聚餐。你能参加吗？',
    '请向用户问一下通知要正式还是随意？等用户回答后再写。',
    '请给用户发：通知要正式还是随意？等用户回答后再写。',
    '向用户问午餐通知用哪种语气？',
    '给用户发送午餐时间合适吗？',
    '跟我确认午餐时间，等我回复再发通知。',
    '请给用户发：正式还是随意，等用户回答后再写。',
    '不要向用户问好。给用户发：几点开饭？',
    '请向用户提一个简短的问题：「通知要正式还是随意？」等用户回答后再写。',
    '请向用户提出以下问题：「通知要正式还是随意？」等用户回答后再写。',
    '向用户提几个问题再写。',
    '向用户提出如下问题：通知要正式还是随意？',
    '问用户这个问题：通知要正式还是随意？',
    '给用户发一个简短的问题，确认语气。',
    '向我提出下面的问题，再写通知。',
    '向用户提一个关于通知语气的问题。',
    '跟用户确认这个问题：通知用正式还是随意的语气。',
    '向用户抛出以下几个问题。',
    '给我提个小问题再写。',
    '向用户提出：「通知要正式还是随意？」',
    '向用户确认：通知用正式还是随意。',
    '向用户确认「通知要正式还是随意？」再写。',
    '给用户发「通知要正式还是随意？」再写。',
    '向用户询问语气偏好，再写通知。',
    '向用户发问，确认语气。',
    '先问我想要正式还是随意的语气，等我回答后再写通知。',
    'Put the following question to the user: formal or casual?',
    'Pose a short question to me about the tone, then draft.',
  ])('detects a request to question the user: %s', (task) => {
    expect(asksHelperToQuestionUser({ task })).toBe(true);
  });

  it.each([
    { label: 'r1 tool name in the task', helper: { task: 'Use the AskUserQuestion tool to confirm the tone, then draft.' } },
    { label: 'custom tools with the question tool', helper: { task: 'Draft the notice.', customTools: ['Read', 'AskUserQuestion'] } },
    { label: 'custom prompt naming the question tool', helper: { task: 'Draft the notice.', customPrompt: 'You MUST use the AskUserQuestion tool before drafting.' } },
    { label: 'Chinese custom prompt with a modifier', helper: { task: 'Draft the notice.', customPrompt: '起草前向用户提出以下问题：通知要正式还是随意？' } },
  ])('still detects $label', ({ helper }) => {
    expect(asksHelperToQuestionUser(helper)).toBe(true);
  });

  it.each([
    '不要向用户提问，直接写通知。',
    '不要向用户提一个简短的问题，直接写通知。',
    '无需向用户提出以下问题，直接写。',
    '别问用户，直接写。',
    'Do not use the AskUserQuestion tool. Pick the tone yourself.',
    "Don't pose any question to the user; pick the tone yourself.",
    '向用户确认：部署完成。',
    '给用户发：「部署完成。」需要归档吗？',
    '跟用户确认：「部署完成。」需要归档吗？',
    '给用户发：「部署还是失败了。」',
    '给用户发：「部署完成。\n需要归档吗？',
    '不要给用户发一条消息：「明天团队聚餐。你能参加吗？」',
    '给用户发一条消息：「明天团队聚餐。」',
    '给用户发一条通知：「部署完成。」需要归档吗？',
    '跟用户确认一下聚餐安排：「明天团队聚餐。」',
    '不要给用户发：「明天团队聚餐。你能参加吗？」直接统计人数。',
    '别跟用户确认：「明天团队聚餐。你能参加吗？」',
    '给用户发：午餐还是十二点，不用等待用户回复。',
    '向用户问好。通知要正式还是随意？',
    '给用户发：部署完成。需要归档吗？',
    '给用户发票，等用户回复。',
    '向用户提出建议：明天开会可以吗？',
    '向用户提出一个建议。',
    '向用户提出以下建议：通知用随意的语气。',
    '请问我为什么登录 401',
    '请问用户为什么登录返回 401。',
    '整理用户提出的问题。',
    '对用户提出的这个问题做个回复草稿。',
    '对用户询问的内容做汇总。',
    '给用户提供一个问题排查清单。',
    '给用户提醒一下这个问题。',
    '给用户发一条通知：部署完成。',
    '向用户问好，再写通知。',
    '整理给用户提供的问题列表。',
    'Explain how to put a question to the user.',
  ])('does not detect a question request: %s', (task) => {
    expect(asksHelperToQuestionUser({ task })).toBe(false);
  });
});
