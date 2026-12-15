import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSettings, putSettings } from '../../../scripts/e2e-core/api';
import { CORE_FLOWS, CORE_FLOW_IDS } from '../../../scripts/e2e-core/flows';
import { f18 } from '../../../scripts/e2e-core/onboardingFlow';
import type { AttemptEnv, ServerInfo } from '../../../scripts/e2e-core/types';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(), spawn,
}));
vi.mock('../../../scripts/e2e-core/api', () => ({ getSettings: vi.fn(), putSettings: vi.fn() }));
vi.mock('../../../scripts/e2e-core/ui', () => ({ sleep: vi.fn() }));

describe('nightly F18 onboarding', () => {
  let server: ServerInfo;
  let completedAt: number;
  const forcedAfter = 1000;

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(forcedAfter);
    const dir = mkdtempSync(join(tmpdir(), 'f18-'));
    server = { dir, dataDir: dir } as ServerInfo;
    completedAt = 0;
    spawn.mockImplementation((_bin, [, command], options) => {
      const child = new EventEmitter();
      queueMicrotask(() => {
        // Restart writes a newer seed before the runner can open the page.
        if (command === 'restart') {
          completedAt = Number(options.env.CODE_AGENT_E2E_FORCE_MODEL_ONBOARDING_AFTER) + 1;
        }
        child.emit('exit', 0);
      });
      return child;
    });
    vi.mocked(putSettings).mockImplementation(async (_, patch) => {
      completedAt = (patch.onboarding as { completedAt: number }).completedAt;
    });
    vi.mocked(getSettings).mockImplementation(async () => ({ onboarding: { completedAt } }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    rmSync(server.dir, { recursive: true });
  });

  it('registers F18 for first run and clears the restart seed before reading it back', async () => {
    expect(CORE_FLOW_IDS).toContain('F18');
    const flow = CORE_FLOWS.find(({ id }) => id === 'F18');
    expect(flow).toBe(f18);
    expect(flow?.requiresFirstRun).toBe(true);
    await flow!.prepare!(server);
    expect(spawn).toHaveBeenCalledWith(process.execPath, [expect.any(String), 'restart', '--out', server.dir],
      expect.objectContaining({ env: expect.objectContaining({
        CODE_AGENT_E2E_FORCE_MODEL_ONBOARDING_AFTER: String(forcedAfter),
      }) }));
    expect(putSettings).toHaveBeenCalledWith(server, { onboarding: { completedAt: 0 } });
    expect(getSettings).toHaveBeenCalledWith(server);
    expect(putSettings).toHaveBeenCalledBefore(vi.mocked(getSettings));
    expect(completedAt).toBe(0);
  });

  it('fails in prepare when settings retain the restart seed', async () => {
    vi.mocked(putSettings).mockResolvedValueOnce(undefined);
    await expect(f18.prepare!(server)).rejects.toThrow(/F18 prepare.*completedAt=1001/);
  });

  it('F18 rejects a retained partial first answer with a failed terminal row', async () => {
    await f18.prepare!(server);
    writeFileSync(join(server.dir, 'config.json'), JSON.stringify({ onboarding: { completedAt: forcedAfter } }));
    const failed = { role: 'assistant', content: 'partial', metadata: JSON.stringify({ agentError: { code: 'RUN_FAILED' } }) };
    const messages = [
      { session_id: 'first', role: 'assistant', content: 'partial' },
      { session_id: 'first', ...failed },
      { session_id: 'older', ...failed },
    ];
    const env = {
      server, note: vi.fn(), sessionIds: ['first'],
      page: { reload: vi.fn(), getByTestId: () => ({ waitFor: vi.fn(), isVisible: async () => false }) },
      readDb: async () => ({ data: { messages } }),
    } as unknown as AttemptEnv;
    await expect(f18.steps[3].run(env)).rejects.toThrow(/RUN_FAILED/);
    messages.splice(1, 1);
    await expect(f18.steps[3].run(env)).resolves.toBeUndefined();
  });

  it('rejects a stale completion in step 4 and accepts the exact restart threshold', async () => {
    await f18.prepare!(server);
    const env = {
      server, note: vi.fn(), sessionIds: ['first'],
      page: {
        reload: vi.fn(),
        getByTestId: () => ({ waitFor: vi.fn(), isVisible: async () => false }),
      },
      readDb: async () => ({ data: { messages: [{ session_id: 'first', role: 'assistant', content: 'hello' }] } }),
    } as unknown as AttemptEnv;
    const check = (timestamp: number) => {
      writeFileSync(join(server.dir, 'config.json'), JSON.stringify({ onboarding: { completedAt: timestamp } }));
      return f18.steps[3].run(env);
    };
    await expect(check(forcedAfter - 1)).rejects.toThrow(/completedAt=999, forcedAfter=1000/);
    expect(env.page.reload).not.toHaveBeenCalled();
    await expect(check(forcedAfter)).resolves.toBeUndefined();
    expect(env.page.reload).toHaveBeenCalledOnce();
  });
});
