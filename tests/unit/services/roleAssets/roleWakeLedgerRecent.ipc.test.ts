import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IPCRequest, IPCResponse } from '../../../../src/shared/ipc';
import type { RoleProactivityConfig, RoleWakeFunnel } from '../../../../src/shared/contract/roleAssets';
import { registerRolesHandlers } from '../../../../src/host/ipc/roles.ipc';
import { getConfigService } from '../../../../src/host/services/core/configService';
import { getRoleWakeLedgerPath } from '../../../../src/host/services/roleAssets/roleAssetPaths';
import { recordWakeDecision } from '../../../../src/host/services/roleAssets/roleWakeLedger';

const previousDataDir = process.env.CODE_AGENT_DATA_DIR;
let dataDir = '';
let handler: ((event: unknown, request: IPCRequest) => Promise<IPCResponse>) | undefined;

// Keeps the real config service away from the machine keychain.
vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');
afterAll(() => { vi.unstubAllEnvs(); });

async function storeProactivity(roleId: string, config: RoleProactivityConfig): Promise<void> {
  const service = getConfigService() as unknown as { configPath: string; initialize: () => Promise<void> };
  service.configPath = path.join(dataDir, 'config.json');
  await service.initialize();
  await getConfigService().updateSettings({ roleAssets: { proactivity: { roles: { [roleId]: config } } } });
  await mkdir(path.dirname(getRoleWakeLedgerPath(roleId)), { recursive: true });
}

beforeAll(() => {
  registerRolesHandlers({
    handle: (_channel: string, fn: (event: unknown, request: IPCRequest) => Promise<IPCResponse>) => {
      handler = fn;
    },
  } as never);
});

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'wake-ledger-recent-'));
  process.env.CODE_AGENT_DATA_DIR = dataDir;
});

afterEach(async () => {
  vi.useRealTimers();
  if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
  else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
  await rm(dataDir, { recursive: true, force: true });
});

describe('roles IPC wakeLedgerRecent', () => {
  it('reads a ledger written by recordWakeDecision and counts new mail and calendar items', async () => {
    const roleId = '晨巡秘书';
    await mkdir(path.dirname(getRoleWakeLedgerPath(roleId)), { recursive: true });
    const t0 = 1_700_000_000_000;
    const t1 = t0 + 60_000;
    const t2 = t1 + 60_000;
    const t3 = t2 + 60_000;
    const report = (at: number, basis: string, rationale: string) => recordWakeDecision(roleId, 'cadence', undefined, at, {
      decision: 'report',
      rationale,
      finalOutput: `<decision>report</decision><rationale>${rationale}</rationale><basis>${basis}</basis>`,
    });
    expect(await report(t0, 'mail:11,calendar:evt-a', '今早有一封旧邮件。')).toBe('report');
    expect(await report(t1, 'mail:11,mail:12,mail:13,calendar:evt-a,calendar:evt-b', '今早有两封新邮件。')).toBe('report');
    expect(await report(t2, 'mail:11,mail:12,mail:13,calendar:evt-a,calendar:evt-b', '还是那两封邮件。')).toBe('silence');
    expect(await recordWakeDecision(roleId, 'cadence', undefined, t3, {
      decision: 'silence',
      silenceReason: 'no_products',
    })).toBe('silence');

    const raw = await readFile(getRoleWakeLedgerPath(roleId), 'utf8');
    expect(raw).toContain('"decision":"suppressed_duplicate"');
    const response = await handler!(null, { action: 'wakeLedgerRecent', payload: { roleId } } as IPCRequest);
    expect(response.success).toBe(true);
    const body = JSON.stringify(response.data);
    expect(body).not.toContain('mail:');
    expect(body).not.toContain('calendar:');
    expect(body).not.toContain('evt-a');
    expect(response.data).toEqual([
      {
        at: t0,
        wakeSource: 'schedule',
        decision: 'report',
        reason: '今早有一封旧邮件。',
        newBasis: { mail: 0, calendar: 0 },
      },
      {
        at: t1,
        wakeSource: 'schedule',
        decision: 'report',
        reason: '今早有两封新邮件。',
        newBasis: { mail: 2, calendar: 1 },
      },
      {
        at: t2,
        wakeSource: 'schedule',
        decision: 'suppressed_duplicate',
        reason: 'previously_reported',
        newBasis: { mail: 0, calendar: 0 },
        firstReportedAt: t0,
      },
      {
        at: t3,
        wakeSource: 'schedule',
        decision: 'silent',
        reason: 'no_products',
        newBasis: { mail: 0, calendar: 0 },
      },
    ]);
  });

  it('summarizes only weekly idle decisions and preserves all source types alongside legacy rows', async () => {
    const roleId = 'weekly';
    const file = getRoleWakeLedgerPath(roleId);
    await mkdir(path.dirname(file), { recursive: true });
    const now = Date.now();
    const cutoff = now - 7 * 24 * 60 * 60 * 1000;
    await writeFile(file, JSON.stringify({
      id: 'legacy', at: now - 60, trigger: 'cadence', workspaceKey: null,
      decision: 'silent', reason: 'no_action_needed', basisIds: [],
    }) + '\n');
    const delegated = { kind: 'role', roleId: 'researcher' } as const;
    await recordWakeDecision(roleId, 'cadence', undefined, cutoff - 1000, { decision: 'silence' });
    await recordWakeDecision(roleId, 'cadence', undefined, now - 50, { decision: 'silence' });
    await recordWakeDecision(roleId, 'event', undefined, now - 40, { decision: 'silence' });
    await recordWakeDecision(roleId, 'event', undefined, now - 30, { decision: 'silence' }, { wakeSource: delegated });
    await recordWakeDecision(roleId, 'event', undefined, now - 20, { decision: 'silence' }, { wakeSource: delegated });
    await recordWakeDecision(roleId, 'cadence', undefined, now - 10, { decision: 'silence', silenceReason: 'no_delta' });
    await recordWakeDecision(roleId, 'cadence', undefined, now, { decision: 'report' });

    const request = (action: string) => handler!(null, { action, payload: { roleId } } as IPCRequest);
    const raw = (await readFile(file, 'utf8')).trim().split('\n').map((row) => JSON.parse(row));
    expect(raw.map((row) => row.wakeSource)).toEqual([
      undefined, 'schedule', 'schedule', 'event', delegated, delegated, 'schedule', 'schedule',
    ]);
    const recent = await request('wakeLedgerRecent');
    expect(recent.data).toEqual(expect.arrayContaining([
      { at: now - 60, decision: 'silent', reason: 'no_action_needed', newBasis: { mail: 0, calendar: 0 } },
      expect.objectContaining({ at: now - 20, wakeSource: delegated }),
    ]));
    expect((await request('wakeLedgerGet')).data).toMatchObject({
      idleWakes: { count: 5, topSource: delegated },
    });
  });

  it.each([
    // A limited window: sixteen equal gaps in a row, eighteen scheduled times in the whole day.
    ['limited hours', { level: 'realtime', cadence: '0 */30 9-17 * * *' }, true],
    ['every three hours', { level: 'realtime', cadence: '0 0 */3 * * *' }, true],
    ['twice a day at uneven gaps', { level: 'realtime', cadence: '0 0 9,17 * * *' }, true],
    ['five fields', { level: 'realtime', cadence: '*/30 9-17 * * *' }, true],
    ['quiet hours still leave several', { level: 'realtime', cadence: '0 0 */3 * * *', quietHours: { start: '22:15', end: '07:45' } }, true],
    ['quiet hours leave one', { level: 'realtime', cadence: '0 0 9,23 * * *', quietHours: { start: '22:15', end: '07:45' } }, undefined],
    ['once a day', { level: 'daily', cadence: '0 0 9 * * *' }, undefined],
    ['weekdays only', { level: 'realtime', cadence: '0 */30 9-17 * * 1-5' }, undefined],
    ['one day a month', { level: 'realtime', cadence: '0 0 9,17 1 * *' }, undefined],
    ['invalid expression', { level: 'realtime', cadence: '0 0 99 * * *' }, undefined],
  ] as const)('establishes repeated daily wakes from the complete schedule at any time of day: %s', async (_label, config, repeated) => {
    const roleId = 'planned';
    await storeProactivity(roleId, config);
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const [hour, minute] of [[0, 30], [13, 10], [23, 50]]) {
      vi.setSystemTime(new Date(2026, 11, 28, hour, minute));
      await recordWakeDecision(roleId, 'cadence', undefined, Date.now(), { decision: 'silence' });
      const { data } = await handler!(null, { action: 'wakeLedgerGet', payload: { roleId } } as IPCRequest);
      const { idleWakes } = data as RoleWakeFunnel;
      expect(idleWakes).toMatchObject({ topSource: 'schedule', currentLevel: config.level, currentCadence: config.cadence });
      expect(idleWakes?.wakesRepeatDaily).toBe(repeated);
    }
  });

  it.each([
    ['silent keeps its stored schedule out of the plan', { level: 'silent', cadence: '0 0 */3 * * *' }, { currentLevel: 'silent' }],
    ['a level without its own schedule follows the daily brief', { level: 'realtime' }, { currentLevel: 'realtime', currentCadence: '0 0 9 * * *' }],
  ] as const)('describes the schedule in effect: %s', async (_label, config, plan) => {
    const roleId = 'effective';
    await storeProactivity(roleId, config);
    await recordWakeDecision(roleId, 'cadence', undefined, Date.now(), { decision: 'silence' });
    const { data } = await handler!(null, { action: 'wakeLedgerGet', payload: { roleId } } as IPCRequest);
    expect((data as RoleWakeFunnel).idleWakes).toEqual({ count: 1, topSource: 'schedule', ...plan });
  });

  it('returns no idle summary for a role with no decisions', async () => {
    const response = await handler!(null, { action: 'wakeLedgerGet', payload: { roleId: 'empty' } } as IPCRequest);
    expect(response.success).toBe(true);
    expect(response.data).not.toHaveProperty('idleWakes');
  });

  it('rejects an unsafe role id', async () => {
    const response = await handler!(null, { action: 'wakeLedgerRecent', payload: { roleId: '../secret' } } as IPCRequest);
    expect(response).toEqual({ success: false, error: { code: 'INVALID_ARGS', message: 'a safe roleId is required' } });
  });
});
