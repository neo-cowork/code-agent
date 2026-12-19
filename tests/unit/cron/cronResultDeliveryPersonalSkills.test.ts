import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CRON_MAIL_SYNC_FAILED_NOTICE_EN } from '../../../src/host/cron/cronAgentPrompt';
import { withCronMailSyncPushNotice } from '../../../src/host/cron/cronMailSyncGate';
import { deliverCronResultToChannel } from '../../../src/host/cron/cronResultDelivery';
import { sourceChatUnavailableNoticeFor, withCronSourceChatUnavailablePushNotice } from '../../../src/host/cron/cronSourceChatContext';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';

const { sendMessage } = vi.hoisted(() => ({ sendMessage: vi.fn() }));
vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => ({
    getAllAccounts: () => [{ id: 'account-1', name: 'Test channel', type: 'feishu', status: 'connected' }],
    sendMessage,
  }),
}));

const rawChat = 'The velvet compass sleeps under the lemon stairs.';
const plainBody = `Morning report\n> ${rawChat}`;
const digest = 'The studio group needs a decision today to keep the rehearsal on schedule.';
const summary = `<cron_summary>\nurgency: must_today\n  > ${rawChat}\n${digest}\noutcome: done\n</cron_summary>`;
const internalBlocks = `<cron_snapshot>${rawChat}</cron_snapshot>\n<cron_event_decision id="1" action="ignore">${rawChat}</cron_event_decision>`;

function deliver(result: string, prompt = 'Summarize my WeChat messages.', allowedPersonalSkillIds = [' wechat-local-query ']) {
  const definition: CronJobDefinition = {
    id: 'morning',
    name: 'Morning Triage',
    runsOn: 'local',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * *' },
    action: {
      type: 'agent', agentType: 'default', prompt,
      ...(allowedPersonalSkillIds.length ? { allowedPersonalSkillIds } : {}),
    },
    resultChannel: 'feishu:oc_test',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
  };
  return deliverCronResultToChannel(definition, result, new Map(), undefined, {
    getLatestDefinition: () => definition,
    persistAction: async () => undefined,
  });
}

beforeEach(() => {
  sendMessage.mockReset().mockResolvedValue({ success: true });
});

describe('cron result delivery with personal skills', () => {
  it.each([
    ['summary fallback', `${plainBody}\n${summary}\n${internalBlocks}`, digest],
    ['alert priority', `${plainBody}\n${summary}\n<cron_alert>\n  > ${rawChat}\nPlease confirm the rehearsal today.\n</cron_alert>`, 'Please confirm the rehearsal today.'],
    ['quote-only alert', `${plainBody}\n<cron_alert>\n> ${rawChat}\n</cron_alert>\n${summary}`, digest],
  ])('sends the stripped digest for %s', async (_case, result, expected) => {
    await expect(deliver(result)).resolves.toMatchObject({ delivered: true, pushedBody: expected });
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith('account-1', 'oc_test', expected);
  });

  it.each([
    ['Summarize my WeChat messages.', 'The task has finished. Open Agent Neo to view the item summary.'],
    ['请汇总我的微信消息', '任务已结束。请打开 Agent Neo 查看事项摘要。'],
  ])('sends only the localized notice without a digest (%s)', async (prompt, notice) => {
    await expect(deliver(`${plainBody}\n${internalBlocks}`, prompt)).resolves.toMatchObject({ delivered: true, pushedBody: notice });
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith('account-1', 'oc_test', notice);
  });

  it.each([
    ['summary', `${plainBody}\n${summary}`, `${CRON_MAIL_SYNC_FAILED_NOTICE_EN}\n\n${digest}`],
    ['alert', `${plainBody}\n<cron_alert>\n> ${rawChat}\n${digest}\n</cron_alert>`, `${CRON_MAIL_SYNC_FAILED_NOTICE_EN}\n\n${digest}`],
    ['no usable tag', `${plainBody}\n${internalBlocks}`, 'The task has finished. Open Agent Neo to view the item summary.'],
  ])('handles a mail sync failure with %s', async (_case, result, expected) => {
    const prompt = 'Summarize my WeChat messages.';
    const pushText = withCronMailSyncPushNotice(result, { prompt, allowedPersonalSkillIds: ['wechat-local-query'] }, { state: 'failed', entries: [], unconfirmedSubjects: [] });
    await expect(deliver(pushText, prompt)).resolves.toMatchObject({ delivered: true, pushedBody: expected });
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith('account-1', 'oc_test', expected);
  });

  it('preserves both warnings and only the digest when the source chat is unavailable', async () => {
    const action = { prompt: 'Summarize my WeChat messages.', allowedPersonalSkillIds: ['wechat-local-query'] };
    const mailText = withCronMailSyncPushNotice(`${plainBody}\n${summary}`, action, { state: 'failed', entries: [], unconfirmedSubjects: [] });
    await deliver(withCronSourceChatUnavailablePushNotice(mailText, action));
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith('account-1', 'oc_test',
      `${sourceChatUnavailableNoticeFor(action.prompt)}\n\n${CRON_MAIL_SYNC_FAILED_NOTICE_EN}\n\n${digest}`);
  });

  it('never promotes untagged prose to a digest when the source chat is unavailable', async () => {
    const action = { prompt: 'Summarize my WeChat messages.', allowedPersonalSkillIds: ['wechat-local-query'] };
    await deliver(withCronSourceChatUnavailablePushNotice(plainBody, action));
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith('account-1', 'oc_test',
      'The task has finished. Open Agent Neo to view the item summary.');
  });

  it('sends the notice if both tags contain only blockquotes or metadata', async () => {
    const result = `<cron_alert>\n> ${rawChat}\n</cron_alert>\n<cron_summary>\nurgency: fyi\noutcome: done\n > ${rawChat}\n</cron_summary>`;
    await deliver(result);
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith('account-1', 'oc_test',
      'The task has finished. Open Agent Neo to view the item summary.');
  });

  it('stays quiet for snapshot and decision data alone', async () => {
    await expect(deliver(internalBlocks)).resolves.toMatchObject({ delivered: false, note: 'empty-body' });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each([{ ids: [] }, { ids: ['../invalid'] }])('leaves plain prose and quotes byte-identical without valid opt-in ($ids)', async ({ ids }) => {
    await deliver(`${plainBody}\n${summary}\n${internalBlocks}`, undefined, ids);
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith('account-1', 'oc_test', plainBody);
  });
});
