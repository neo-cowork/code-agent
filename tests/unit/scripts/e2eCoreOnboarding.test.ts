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

  it('retires the isolated service without restarting the custom route under the nightly pin', async () => {
    const flow = CORE_FLOWS.find(({ id }) => id === 'F18')!;
    expect(flow.freshServerPerAttempt).toBe(true);
    server.evalRealRoot = join(server.dir, 'source');
    await flow.prepare!(server);
    expect(spawn.mock.calls[1][2].env.CODE_AGENT_EVAL_REAL_ROOT).toBe(server.evalRealRoot);
    await flow.cleanup?.(server, {} as AttemptEnv);
    expect(spawn.mock.calls.map(([, args]) => args[1])).toEqual(['kill9', 'restart']);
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

  it('distinguishes an empty-content first-turn terminal agentError from missing reply and redacts secrets', async () => {
    await f18.prepare!(server);
    writeFileSync(join(server.dir, 'config.json'), JSON.stringify({ onboarding: { completedAt: forcedAfter + 6050 } }));
    const syntheticBearer = ['sk', 'fixture', 'credential'].join('-');
    const messages: Array<Record<string, unknown>> = [
      { session_id: 'first', role: 'user', content: '你好，用一句话说说你能帮我做什么', metadata: null },
      { session_id: 'first', role: 'assistant', content: '', metadata: '{broken' },
      {
        session_id: 'first',
        role: 'assistant',
        content: '',
        metadata: JSON.stringify({
          agentError: {
            code: 'RUN_FAILED',
            rawMessage: `first-byte timeout Authorization=Bearer ${syntheticBearer}`,
            modelId: 'neohorse-1.5-flash-preview',
            provider: 'custom',
            category: 'network',
          },
        }),
      },
    ];
    const note = vi.fn();
    const env = {
      server,
      note,
      sessionIds: ['first'],
      page: { reload: vi.fn(), getByTestId: () => ({ waitFor: vi.fn(), isVisible: async () => false }) },
      readDb: async () => ({ data: { messages } }),
    } as unknown as AttemptEnv;

    let thrownMessage = '';
    try {
      await f18.steps[3].run(env);
    } catch (err) {
      thrownMessage = (err as Error).message;
    }
    expect(thrownMessage).toMatch(/首条消息终态报错.*RUN_FAILED/);
    expect(thrownMessage).toContain('provider=custom');
    expect(thrownMessage).toContain('model=neohorse-1.5-flash-preview');
    expect(thrownMessage).toContain('category=network');
    expect(thrownMessage).toContain('first-byte timeout');
    expect(thrownMessage).not.toContain('完成引导后第一条消息没有收到回复');
    expect(thrownMessage).not.toContain('credential');
    expect(note).toHaveBeenCalledWith(`config.json onboarding.completedAt=${forcedAfter + 6050}, forcedAfter=${forcedAfter}`);
    expect(note).toHaveBeenCalledWith('重开后引导未再出现');

    // Without agentError and without assistant content, the original no-reply assertion still fires
    messages.splice(2, 1);
    await expect(f18.steps[3].run(env)).rejects.toThrow('完成引导后第一条消息没有收到回复');
  });

  it('rejects unparseable assistant metadata and truthy non-object agentError when retained partial text exists without exposing raw metadata', async () => {
    await f18.prepare!(server);
    writeFileSync(join(server.dir, 'config.json'), JSON.stringify({ onboarding: { completedAt: forcedAfter + 10 } }));
    const rawSecret = ['raw', 'meta', 'secret'].join('-');
    const messages: Array<Record<string, unknown>> = [
      { session_id: 'first', role: 'assistant', content: 'retained partial reply', metadata: `{broken:${rawSecret}` },
    ];
    const env = {
      server,
      note: vi.fn(),
      sessionIds: ['first'],
      page: { reload: vi.fn(), getByTestId: () => ({ waitFor: vi.fn(), isVisible: async () => false }) },
      readDb: async () => ({ data: { messages } }),
    } as unknown as AttemptEnv;

    let malformedErr = '';
    try {
      await f18.steps[3].run(env);
    } catch (err) {
      malformedErr = (err as Error).message;
    }
    expect(malformedErr).toMatch(/助手元数据损坏/);
    expect(malformedErr).not.toContain(rawSecret);

    messages[0] = {
      session_id: 'first',
      role: 'assistant',
      content: 'retained partial reply',
      metadata: JSON.stringify({ agentError: `non-object-${rawSecret}` }),
    };
    let nonObjectErr = '';
    try {
      await f18.steps[3].run(env);
    } catch (err) {
      nonObjectErr = (err as Error).message;
    }
    expect(nonObjectErr).toMatch(/首条消息终态报错.*unknown/);
    expect(nonObjectErr).not.toContain(rawSecret);
  });
});
