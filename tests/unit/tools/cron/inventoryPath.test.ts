import { describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '../../../../src/host/tools/registry';
import { registerMigratedTools } from '../../../../src/host/tools/modules';
import { BUILTIN_MAINTENANCE_JOB_TAGS } from '../../../../src/shared/constants/memory';

const { listJobs, listAllAgents } = vi.hoisted(() => ({ listJobs: vi.fn(), listAllAgents: vi.fn() }));
vi.mock('../../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => 'en' }));
vi.mock('../../../../src/host/cron/cronService', () => ({ getCronService: () => ({ listJobs, isInventoryAvailable: true }) }));
vi.mock('../../../../src/host/agent/agentRegistry', () => ({ listAllAgents }));

const registry = new ToolRegistry();
registerMigratedTools(registry);
const emit = vi.fn();

async function query(args: Record<string, unknown>) {
  const handler = await registry.resolve('list_scheduled_tasks');
  expect(handler.schema).toMatchObject({ readOnly: true, permissionLevel: 'read', requiresPermission: false });
  return handler.execute(args, {
    sessionId: 'inventory', workingDir: '.', abortSignal: new AbortController().signal, emit,
    logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }, async () => ({ allow: true }));
}

describe('scheduled inventory path', () => {
  const designer = { id: 'art', name: 'Designer', displayName: '设计师' };
  const analyst = { id: 'finance', name: '分析师' };
  const weekly = (expression: string) => ({ type: 'cron', expression });
  const design = { name: 'Design review', enabled: true, nextRunAt: 123456, schedule: weekly('0 10 * * 2'), action: { type: 'agent', roleId: ' art ', prompt: 'private' } };
  const asset = { name: 'Asset review', enabled: false, schedule: weekly('0 11 * * 5'), action: { type: 'role-wake', roleId: 'art' } };
  const revenue = { name: 'Revenue check', enabled: true, schedule: { type: 'every', interval: 2, unit: 'hours' }, action: { type: 'agent', roleId: 'finance' } };
  const jobs = [design, asset, revenue, ...Object.values(BUILTIN_MAINTENANCE_JOB_TAGS).map(tag => ({ ...design, tags: [tag] }))];

  it('filters both binding types, strips definitions and refreshes after deletion', async () => {
    listAllAgents.mockReturnValue([designer, analyst]);
    listJobs.mockReturnValue(jobs);
    const paused = { name: asset.name, role: '设计师', enabled: false, schedule: 'Weekly on Friday at 11:00', nextRunAt: null, nextRunLocal: null };
    const active = { name: design.name, role: '设计师', enabled: true, schedule: 'Weekly on Tuesday at 10:00', nextRunAt: 123456, nextRunLocal: new Date(123456).toString() };
    for (const role of ['设计师', 'designer', 'art']) {
      expect(await query({ role })).toEqual({ ok: true, output: JSON.stringify([active, paused]) });
    }
    expect(await query({})).toEqual({ ok: true, output: JSON.stringify([active, paused,
      { name: revenue.name, role: '分析师', enabled: true, schedule: 'Every 2 hours', nextRunAt: null, nextRunLocal: null }]) });
    listJobs.mockReturnValue([{ ...asset, name: '[Cadence] Designer' }]);
    expect(await query({ role: 'art' })).toEqual({ ok: true, output: JSON.stringify([
      { ...paused, name: 'Scheduled wake-up · Designer' },
    ]) });
    listJobs.mockReturnValue([asset, revenue]);
    expect(await query({ role: '设计师' })).toEqual({ ok: true, output: JSON.stringify([paused]) });
    expect(emit).not.toHaveBeenCalled();
  });

  it('matches a built-in expert by the English name shown in the English UI and labels it that way', async () => {
    listAllAgents.mockReturnValue([{ id: '牧之', name: '牧之' }, designer]);
    listJobs.mockReturnValue([{ ...revenue, action: { type: 'agent', roleId: '牧之' } }, design]);
    const muzhi = { name: revenue.name, role: 'Muzhi', enabled: true, schedule: 'Every 2 hours', nextRunAt: null, nextRunLocal: null };
    for (const role of ['Muzhi', 'muzhi', '牧之']) {
      expect(await query({ role })).toEqual({ ok: true, output: JSON.stringify([muzhi]) });
    }
    expect(emit).not.toHaveBeenCalled();
  });

  it('reports the center\'s sign-in pause and lost mail access instead of a plain enabled state', async () => {
    listAllAgents.mockReturnValue([designer, analyst]);
    const loginWallPause = { reason: 'login_wall', siteOrigin: 'https://news.example.com', pausedAt: 1 };
    listJobs.mockReturnValue([
      { ...design, metadata: { loginWallPause } },
      { ...revenue, nextRunAt: 654321, mailSourceIssue: 'not-authorized' },
      { ...revenue, name: 'Order check', mailSourceIssue: 'authorization-pending' },
    ]);
    expect(await query({})).toEqual({ ok: true, output: JSON.stringify([
      { name: design.name, role: '设计师', enabled: false, pausedUntilSignIn: 'https://news.example.com', schedule: 'Weekly on Tuesday at 10:00', nextRunAt: null, nextRunLocal: null },
      { name: revenue.name, role: '分析师', enabled: true, mailAccessLost: true, schedule: 'Every 2 hours', nextRunAt: 654321, nextRunLocal: new Date(654321).toString() },
      { name: 'Order check', role: '分析师', enabled: true, mailAccessPending: true, schedule: 'Every 2 hours', nextRunAt: null, nextRunLocal: null },
    ]) });
    expect(emit).not.toHaveBeenCalled();
  });

  it('distinguishes ambiguous, unknown, empty and unavailable without widening or writing', async () => {
    listAllAgents.mockReturnValue([designer, { ...analyst, displayName: '设计师' }]);
    listJobs.mockReturnValue([]);
    expect(await query({ role: '设计师' })).toMatchObject({ ok: false, code: 'AMBIGUOUS_ROLE' });
    expect(await query({ role: 'missing' })).toMatchObject({ ok: false, code: 'UNKNOWN_ROLE' });
    expect(await query({ role: ' ' })).toMatchObject({ ok: false, code: 'INVALID_ARGS' });
    expect(await query({ action: 'delete', name: design.name })).toMatchObject({ ok: false, code: 'INVALID_ARGS' });
    expect(await query({})).toEqual({ ok: true, output: '[]' });
    listJobs.mockImplementationOnce(() => { throw new Error('private'); });
    expect(await query({})).toMatchObject({ ok: false, code: 'INVENTORY_UNAVAILABLE', error: expect.stringContaining('unavailable') });
    expect(emit).not.toHaveBeenCalled();
  });
});
