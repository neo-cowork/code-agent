import { describe, expect, it, vi } from 'vitest';
import { HookManager, type TriggerHistoryEntry } from '../../../src/host/hooks/hookManager';
import { loadAllHooksConfig } from '../../../src/host/hooks/configParser';

vi.mock('../../../src/host/hooks/configParser', () => ({ loadAllHooksConfig: vi.fn() }));
vi.mock('../../../src/host/hooks/builtinHookExecutor', () => ({
  getBuiltinHookExecutor: () => ({ executeForEvent: async () => [] }),
}));

describe('HookManager failure details', () => {
  it.each([true, false])('pairs only failed checks with their original source (parallel=%s)', async (parallel) => {
    const group = { event: 'SessionEnd', matcher: null, parallel, hookType: 'observer' } as const;
    vi.mocked(loadAllHooksConfig).mockResolvedValueOnce([
      { ...group, source: 'project', hooks: [
        { type: 'command', command: '/nonexistent/neo-check.sh' },
        { type: 'command', command: '/nonexistent/private', name: 'private' },
        { type: 'command', command: "/bin/sh -c 'exit 4'", name: "sh -c 'exit 4'" },
        { type: 'command', command: 'exec sleep 1', timeout: 40, name: 'private.sh' },
      ] },
      { ...group, source: 'global', hooks: [
        { type: 'command', command: 'true', name: 'Weekly report format check' },
        { type: 'command', command: "echo private-stderr >&2; exit 3", name: 'Weekly report format check' },
      ] },
    ]);
    const entries: TriggerHistoryEntry[] = [];
    const manager = new HookManager({ workingDirectory: process.cwd(), onTrigger: entry => entries.push(entry) });
    await manager.initialize();
    await manager.triggerSessionEnd('example');
    expect(entries[0].errorCount).toBe(5);
    expect(entries[0].failures).toStrictEqual([
      { kind: 'exit_error', source: 'global', name: 'Weekly report format check' },
      { kind: 'not_found', source: 'project' },
      { kind: 'not_found', source: 'project' },
      { kind: 'exit_error', source: 'project' },
      { kind: 'timeout', source: 'project' },
    ]);
    expect(JSON.stringify(entries[0].failures)).not.toMatch(/private|nonexistent|sleep|neo-check|exit 3/);
  });
});

describe('HTTP rule failures', () => {
  async function trigger(url: string) {
    vi.mocked(loadAllHooksConfig).mockResolvedValueOnce([{
      event: 'SessionEnd', matcher: null, parallel: false, hookType: 'observer', source: 'project',
      hooks: [{ type: 'http', url, name: 'Report delivery check' }],
    }]);
    const manager = new HookManager({ workingDirectory: process.cwd() });
    await manager.initialize();
    await manager.triggerSessionEnd('example');
    return manager.getTriggerHistory().at(-1)?.failures;
  }

  it('treats a malformed address as configuration trouble without exposing it', async () => {
    expect(await trigger('https://')).toStrictEqual([
      { kind: 'invalid_config', source: 'project', name: 'Report delivery check' },
    ]);
  });

  it.each([
    [401, 'access_denied'],
    [403, 'access_denied'],
    [404, 'request_rejected'],
    [429, 'request_failed'],
    [503, 'request_failed'],
  ] as const)('reports HTTP %i without forwarding the response', async (status, kind) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('private body', { status, statusText: 'private status' }),
    );
    try {
      expect(await trigger('https://example.invalid/private')).toStrictEqual([
        { kind, source: 'project', name: 'Report delivery check' },
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('keeps request advice for a temporary connection failure', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('connection reset'));
    try {
      expect(await trigger('https://example.invalid/check')).toStrictEqual([
        { kind: 'request_failed', source: 'project', name: 'Report delivery check' },
      ]);
      expect(fetchSpy).toHaveBeenCalledOnce();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
