import { afterEach, expect, it, vi } from 'vitest';

const language = vi.hoisted(() => ({ value: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: language.value } }) }),
}));
vi.mock('../../../src/host/services/infra/notificationHeldStore', () => ({
  readHeldFile: () => [], writeHeldFile: () => undefined,
}));
afterEach(() => { vi.unstubAllEnvs(); });

it.each([
  ['zh', 'oc_0123456789abcdef0123456789abcdef', '任务完成 - [渠道] Neo'],
  ['en', 'Weekly · Team', 'Task completed - [Channel] Weekly · Team'],
] as const)('formats channel completion titles in %s', async (locale, group, expected) => {
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  language.value = locale;
  vi.resetModules();
  const { notificationService } = await import('../../../src/host/services/infra/notificationService');
  notificationService.notifyTaskComplete({
    sessionId: locale, sessionTitle: `[Channel] Neo · ${group}`, summary: '', toolsUsed: [],
  }, { force: true });
  expect(notificationService.getRecentNotifications().at(-1)?.title).toBe(expected);
});
