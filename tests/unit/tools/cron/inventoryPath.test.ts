import { describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '../../../../src/host/tools/registry';
import { registerMigratedTools } from '../../../../src/host/tools/modules';
import { BUILTIN_MAINTENANCE_JOB_TAGS } from '../../../../src/shared/constants/memory';

const { listJobs, listAllAgents } = vi.hoisted(() => ({ listJobs: vi.fn(), listAllAgents: vi.fn() }));
vi.mock('../../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => 'en' }));
vi.mock('../../../../src/host/cron/cronService', () => ({ getCronService: () => ({ listJobs }) }));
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
  const design = { name: 'Design review', enabled: true, nextRunAt: 123456, action: { type: 'agent', roleId: ' art ', prompt: 'private' } };
  const asset = { name: 'Asset review', enabled: false, action: { type: 'role-wake', roleId: 'art' } };
  const revenue = { name: 'Revenue check', enabled: true, action: { type: 'agent', roleId: 'finance' } };
  const jobs = [design, asset, revenue, ...Object.values(BUILTIN_MAINTENANCE_JOB_TAGS).map(tag => ({ ...design, tags: [tag] }))];

  it('filters both binding types, strips definitions and refreshes after deletion', async () => {
    listAllAgents.mockReturnValue([designer, analyst]);
    listJobs.mockReturnValue(jobs);
    const paused = { name: asset.name, role: '设计师', enabled: false, nextRunAt: null, nextRunLocal: null };
    const active = { name: design.name, role: '设计师', enabled: true, nextRunAt: 123456, nextRunLocal: new Date(123456).toString() };
    for (const role of ['设计师', 'designer', 'art']) {
      expect(await query({ role })).toEqual({ ok: true, output: JSON.stringify([active, paused]) });
    }
    expect(await query({})).toEqual({ ok: true, output: JSON.stringify([active, paused,
      { name: revenue.name, role: '分析师', enabled: true, nextRunAt: null, nextRunLocal: null }]) });
    listJobs.mockReturnValue([{ ...asset, name: '[Cadence] Designer' }]);
    expect(await query({ role: 'art' })).toEqual({ ok: true, output: JSON.stringify([
      { ...paused, name: 'Scheduled wake-up · Designer' },
    ]) });
    listJobs.mockReturnValue([asset, revenue]);
    expect(await query({ role: '设计师' })).toEqual({ ok: true, output: JSON.stringify([paused]) });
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
