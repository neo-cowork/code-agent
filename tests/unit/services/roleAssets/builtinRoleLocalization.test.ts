import * as path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition } from '../../../../src/shared/contract/cron';
import { ROLE_PROACTIVITY } from '../../../../src/shared/constants';
import { harness, mockSessionManager, mockSettings, readState, suggestionsBlock } from './roleFirstWakeHarness';

const mockCronState = vi.hoisted(() => ({
  jobs: [] as CronJobDefinition[],
  seq: 0,
  listJobs: vi.fn(),
  createJob: vi.fn(),
  updateJob: vi.fn(),
  deleteJob: vi.fn(),
}));

vi.mock('../../../../src/host/cron/cronService', () => ({
  getCronService: () => ({
    listJobs: mockCronState.listJobs,
    createJob: mockCronState.createJob,
    updateJob: mockCronState.updateJob,
    deleteJob: mockCronState.deleteJob,
  }),
}));

import { enqueueFirstWake } from '../../../../src/host/services/roleAssets/roleFirstWake';
import { syncCadenceJobs } from '../../../../src/host/services/roleAssets/roleProactivity';
import { ensureRoleAssetDirs } from '../../../../src/host/services/roleAssets/roleAssetService';
import { planSessionWorkDirectory } from '../../../../src/host/config/sessionWorkDirectory';

const HAN_PATTERN = /\p{Script=Han}/u;

const BUILTIN_EXPERTS = [
  { roleId: '牧之', zhDisplay: '牧之', enName: 'Muzhi' },
  { roleId: '岚析', zhDisplay: '岚析', enName: 'Lanxi' },
  { roleId: '映川', zhDisplay: '映川', enName: 'Yingchuan' },
  { roleId: '数据分析师', zhDisplay: '知微', enName: 'Zhiwei' },
] as const;

describe('built-in expert localization across firstWake, task folder planning, and cadence jobs', () => {
  beforeEach(() => {
    mockCronState.jobs = [];
    mockCronState.seq = 0;
    mockCronState.listJobs.mockReset().mockImplementation((filter?: { tags?: string[] }) => {
      if (!filter?.tags?.length) return [...mockCronState.jobs];
      return mockCronState.jobs.filter((job) => filter.tags!.every((tag) => job.tags?.includes(tag)));
    });
    mockCronState.createJob.mockReset().mockImplementation(async (input: Partial<CronJobDefinition>) => {
      mockCronState.seq += 1;
      const created: CronJobDefinition = {
        id: `cron-${mockCronState.seq}`,
        runsOn: 'local',
        name: input.name ?? '',
        description: input.description,
        scheduleType: input.scheduleType ?? 'cron',
        schedule: input.schedule ?? { type: 'cron', expression: ROLE_PROACTIVITY.DAILY_BRIEF_CRON },
        action: input.action as CronJobDefinition['action'],
        enabled: input.enabled ?? true,
        tags: input.tags,
        maxRetries: 0,
        createdAt: mockCronState.seq,
        updatedAt: mockCronState.seq,
      };
      mockCronState.jobs.push(created);
      return created;
    });
    mockCronState.updateJob.mockReset().mockImplementation(async (id: string, updates: Partial<CronJobDefinition>) => {
      const target = mockCronState.jobs.find((job) => job.id === id);
      if (!target) return null;
      Object.assign(target, updates);
      return target;
    });
    mockCronState.deleteJob.mockReset().mockImplementation(async (id: string) => {
      mockCronState.jobs = mockCronState.jobs.filter((job) => job.id !== id);
    });
  });

  it.each(BUILTIN_EXPERTS)(
    'enqueueFirstWake localizes title and planned folder for $roleId in en and keeps Chinese in zh',
    async ({ roleId, zhDisplay, enName }) => {
      const plannedCurrentDir = path.join(harness.configDir, 'workspace', 'Task_1011_existing');
      mockSessionManager.getCurrentSessionId.mockReturnValue('current-1');
      mockSessionManager.getSession.mockImplementation(async (id: string) => {
        if (id === 'current-1') {
          return {
            id: 'current-1',
            workingDirectory: plannedCurrentDir,
            modelConfig: { provider: 'test', model: 'test' },
            messages: [],
          };
        }
        return { id, workingDirectory: undefined, messages: [] };
      });

      const runner = async () => ({
        finalOutput: suggestionsBlock([{ title: 'Check status', prompt: 'Review recent deliverables' }]),
      });

      mockSettings.value = { ui: { language: 'en' } };
      expect(await enqueueFirstWake(roleId, { runner })).toEqual({ enqueued: true });
      await vi.waitFor(async () => {
        await expect(readState(roleId)).resolves.toMatchObject({ state: 'completed' });
      }, { timeout: 5000 });

      const enCall = mockSessionManager.createSession.mock.calls.at(-1)?.[0] as {
        title: string;
        workingDirectory?: string;
      };
      expect(enCall.title).toBe(`${enName} · First meeting`);
      expect(enCall.title).not.toMatch(HAN_PATTERN);
      expect(path.basename(enCall.workingDirectory ?? '')).toMatch(new RegExp(`^Task_\\d{4}_${enName}$`));
      expect(path.basename(enCall.workingDirectory ?? '')).not.toMatch(HAN_PATTERN);

      // Reset first-wake state by using a fresh role run under zh
      const { rm } = await import('fs/promises');
      await rm(path.join(harness.configDir, 'roles', roleId), { recursive: true, force: true });

      mockSettings.value = { ui: { language: 'zh' } };
      expect(await enqueueFirstWake(roleId, { runner })).toEqual({ enqueued: true });
      await vi.waitFor(async () => {
        await expect(readState(roleId)).resolves.toMatchObject({ state: 'completed' });
      }, { timeout: 5000 });

      const zhCall = mockSessionManager.createSession.mock.calls.at(-1)?.[0] as {
        title: string;
        workingDirectory?: string;
      };
      expect(zhCall.title).toBe(`${zhDisplay} · 初次见面`);
      expect(path.basename(zhCall.workingDirectory ?? '')).toMatch(new RegExp(`^任务_\\d{4}_${zhDisplay}$`));
    },
  );

  it('planSessionWorkDirectory plans Task_MMDD_<Pinyin> in en and keeps Chinese folder in zh', async () => {
    const fixedNow = new Date(2026, 9, 11, 9, 0).getTime();

    mockSettings.value = { ui: { language: 'en' } };
    for (const { roleId, enName } of BUILTIN_EXPERTS) {
      const dir = await planSessionWorkDirectory({
        sessionTitle: roleId,
        userMessage: 'Draft a one-page product brief for a weekly customer feedback digest and save it to brief.md',
        now: fixedNow,
      });
      expect(path.basename(dir)).toBe(`Task_1011_${enName}`);
      expect(path.basename(dir)).not.toMatch(HAN_PATTERN);
    }

    const aliasDir = await planSessionWorkDirectory({
      sessionTitle: '知微',
      userMessage: 'Summarize weekly revenue',
      now: new Date(2026, 9, 12, 9, 0).getTime(),
      language: 'en',
    });
    expect(path.basename(aliasDir)).toBe('Task_1012_Zhiwei');

    const customDir = await planSessionWorkDirectory({
      sessionTitle: '季度复盘助手',
      userMessage: 'Review Q3 goals',
      now: fixedNow,
      language: 'en',
    });
    expect(path.basename(customDir)).toBe('Task_1011_季度复盘助手');

    mockSettings.value = { ui: { language: 'zh' } };
    for (const { roleId } of BUILTIN_EXPERTS) {
      const dir = await planSessionWorkDirectory({
        sessionTitle: roleId,
        userMessage: '帮我写一份周报',
        now: fixedNow,
      });
      expect(path.basename(dir)).toBe(`任务_1011_${roleId}`);
    }
  });

  it('syncCadenceJobs creates localized jobs in en, keeps zh unchanged, and refreshes factory copy across language switches without clobbering custom descriptions', async () => {
    for (const { roleId } of BUILTIN_EXPERTS) {
      await ensureRoleAssetDirs(roleId);
    }
    mockSettings.value = {
      ui: { language: 'en' },
      roleAssets: { proactivity: { defaultLevel: 'daily' } },
    };

    const initial = await syncCadenceJobs();
    expect(initial.registered.sort()).toEqual(BUILTIN_EXPERTS.map((item) => item.roleId).sort());
    expect(mockCronState.jobs).toHaveLength(BUILTIN_EXPERTS.length);

    for (const { roleId, enName } of BUILTIN_EXPERTS) {
      const job = mockCronState.jobs.find((entry) => entry.action.type === 'role-wake' && entry.action.roleId === roleId);
      expect(job).toBeDefined();
      expect(job?.name).toBe(`[Cadence] ${enName}`);
      expect(job?.description).toBe(`${enName} checks in on schedule and tells you when something is worth knowing`);
      expect(job?.name).not.toMatch(HAN_PATTERN);
      expect(job?.description).not.toMatch(HAN_PATTERN);
      expect(job?.action).toEqual({ type: 'role-wake', roleId });
    }

    // Customize Lanxi's description before switching back to zh; Muzhi keeps factory description
    const lanxiJob = mockCronState.jobs.find((entry) => entry.action.type === 'role-wake' && entry.action.roleId === '岚析')!;
    lanxiJob.description = 'My custom growth check-in note';

    mockCronState.updateJob.mockClear();
    mockSettings.value = {
      ui: { language: 'zh' },
      roleAssets: { proactivity: { defaultLevel: 'daily' } },
    };

    const switchedToZh = await syncCadenceJobs();
    // Schedule did not change, so registered stays empty even though copy refreshed
    expect(switchedToZh.registered).toEqual([]);
    expect(mockCronState.updateJob).toHaveBeenCalledTimes(BUILTIN_EXPERTS.length);

    const muzhiZh = mockCronState.jobs.find((entry) => entry.action.type === 'role-wake' && entry.action.roleId === '牧之')!;
    expect(muzhiZh.name).toBe('[Cadence] 牧之');
    expect(muzhiZh.description).toBe('牧之 定时醒来巡检，有值得你知道的事再告诉你');

    // Lanxi's name updated to zh, custom description untouched
    expect(lanxiJob.name).toBe('[Cadence] 岚析');
    expect(lanxiJob.description).toBe('My custom growth check-in note');

    // Legacy description on Yingchuan refreshes when switching back to en
    const yingchuanJob = mockCronState.jobs.find((entry) => entry.action.type === 'role-wake' && entry.action.roleId === '映川')!;
    yingchuanJob.description = '角色主动性：映川 定时醒来巡检（内部文档）';

    mockCronState.updateJob.mockClear();
    mockSettings.value = {
      ui: { language: 'en' },
      roleAssets: {
        proactivity: {
          defaultLevel: 'daily',
          roles: { 牧之: { level: 'daily', cadence: '15 9 * * *' } },
        },
      },
    };

    const switchedToEn = await syncCadenceJobs();
    expect(switchedToEn.registered).toEqual(['牧之']);
    expect(muzhiZh.name).toBe('[Cadence] Muzhi');
    expect(muzhiZh.description).toBe('Muzhi checks in on schedule and tells you when something is worth knowing');
    expect(muzhiZh.schedule).toEqual({ type: 'cron', expression: '15 9 * * *' });
    expect(yingchuanJob.name).toBe('[Cadence] Yingchuan');
    expect(yingchuanJob.description).toBe('Yingchuan checks in on schedule and tells you when something is worth knowing');
    expect(lanxiJob.name).toBe('[Cadence] Lanxi');
    expect(lanxiJob.description).toBe('My custom growth check-in note');

    // User-renamed job name and prefix-prefixed custom description are preserved across language switches
    const zhiweiJob = mockCronState.jobs.find((entry) => entry.action.type === 'role-wake' && entry.action.roleId === '数据分析师')!;
    zhiweiJob.name = '[Cadence] 牧之周报';
    zhiweiJob.description = '只在工作日。数据分析师 定时醒来巡检，有值得你知道的事再告诉你';

    mockCronState.updateJob.mockClear();
    mockSettings.value = {
      ui: { language: 'zh' },
      roleAssets: {
        proactivity: {
          defaultLevel: 'daily',
          roles: { 牧之: { level: 'daily', cadence: '15 9 * * *' } },
        },
      },
    };
    await syncCadenceJobs();
    expect(zhiweiJob.name).toBe('[Cadence] 牧之周报');
    expect(zhiweiJob.description).toBe('只在工作日。数据分析师 定时醒来巡检，有值得你知道的事再告诉你');

    // Unconfigured ui.language does not overwrite existing localized cadence copy
    mockCronState.updateJob.mockClear();
    muzhiZh.name = '[Cadence] Muzhi';
    muzhiZh.description = 'Muzhi checks in on schedule and tells you when something is worth knowing';
    mockSettings.value = {
      roleAssets: {
        proactivity: {
          defaultLevel: 'daily',
          roles: { 牧之: { level: 'daily', cadence: '15 9 * * *' } },
        },
      },
    };
    await syncCadenceJobs();
    expect(mockCronState.updateJob).not.toHaveBeenCalled();
    expect(muzhiZh.name).toBe('[Cadence] Muzhi');
  });
});
