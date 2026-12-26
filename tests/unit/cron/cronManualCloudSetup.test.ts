import { afterEach, expect, it, vi } from 'vitest';
import { CronService } from '../../../src/host/cron/cronService';
import { CRON_CLOUD_NOT_CONFIGURED } from '../../../src/shared/constants/cronErrors';
import { CRON_CLOUD_UNAVAILABLE_MESSAGE_EN } from '../../../src/shared/utils/cronCloudUnavailable';

const fixture = vi.hoisted(() => ({
  settings: { baseUrl: '', token: '' },
  key: vi.fn<(service: string) => string | undefined>(),
  notify: vi.fn(),
}));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: 'en' }, cronCloud: fixture.settings }),
    getServiceApiKey: fixture.key,
  }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: fixture.notify },
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => ({
      prepare: (sql: string) => ({
        all: () => sql.includes('FROM cron_jobs') ? [{
          id: 'issues', name: 'Project issues', schedule_type: 'every',
          schedule: JSON.stringify({ type: 'every', interval: 12, unit: 'hours' }),
          action: JSON.stringify({ type: 'agent', agentType: 'default', prompt: 'Summarize project issues.' }),
          runs_on: 'cloud', cloud_job_id: 'remote', enabled: 1, max_retries: 0,
          created_at: Date.now(), updated_at: Date.now(), metadata: '{}',
        }] : [],
        get: () => undefined,
        run: () => ({ changes: 0 }),
      }),
    }),
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const address = ' https://scheduler.example.test ';
it.each([
  ['unset', '', '', undefined, false],
  ['address only', address, '', undefined, false],
  ['blank address', '  ', '', 'fixture', false],
  ['blank secure key', address, '', '  ', false],
  ['blank legacy key', address, '  ', undefined, false],
  ['secure key', address, '', ' fixture ', true],
  ['legacy key', address, ' fixture ', undefined, true],
] as const)('manual cloud trigger with %s', async (_, baseUrl, token, key, configured) => {
  const transport = vi.fn().mockRejectedValue(new Error('fetch failed'));
  vi.stubGlobal('fetch', transport);
  fixture.settings = { baseUrl: '', token: '' };
  fixture.key.mockReturnValue(undefined);
  const service = new CronService();
  try {
    await service.initialize();
    fixture.settings = { baseUrl, token };
    fixture.key.mockReturnValue(key);
    const run = await service.triggerJob('issues');
    expect(run).toMatchObject({
      status: 'failed',
      error: configured ? CRON_CLOUD_UNAVAILABLE_MESSAGE_EN : CRON_CLOUD_NOT_CONFIGURED,
    });
    expect(fixture.key).toHaveBeenCalledWith('neo-cron-cloud');
    expect(transport).toHaveBeenCalledTimes(configured ? 1 : 0);
    if (configured) {
      expect(transport).toHaveBeenCalledWith(address.trim() + '/api/cron/run', expect.objectContaining({
        method: 'POST', body: JSON.stringify({ id: 'remote', mode: 'force' }),
      }));
    }
    expect(fixture.notify).toHaveBeenCalledWith(expect.objectContaining({
      jobId: 'issues', failureKind: configured ? 'cloud_unavailable' : 'cloud_not_configured',
      summary: expect.not.stringContaining(CRON_CLOUD_NOT_CONFIGURED),
    }), expect.anything());
    expect(service.getJob('issues')?.enabled).toBe(true);
  } finally {
    await service.shutdown();
  }
});
