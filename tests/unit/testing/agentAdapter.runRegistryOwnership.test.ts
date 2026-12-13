import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const loopBehavior = vi.hoisted(() => ({
  onRun: undefined as ((loop: { config: Record<string, unknown>; ctx: { runId: string; sessionId: string } }) => Promise<void> | void) | undefined,
}));

vi.mock('../../../src/host/tools/toolExecutor', () => ({
  ToolExecutor: class ToolExecutor {
    readonly config: Record<string, unknown>;
    constructor(config: Record<string, unknown>) {
      this.config = config;
    }
  },
}));

vi.mock('../../../src/host/agent/agentLoop', () => ({
  AgentLoop: class AgentLoop {
    readonly config: Record<string, unknown>;
    readonly ctx: { runId: string; sessionId: string };
    constructor(config: Record<string, unknown>) {
      this.config = config;
      const runId = typeof config.runId === 'string' && config.runId
        ? config.runId
        : 'run-loop-self-generated';
      const sessionId = typeof config.sessionId === 'string' ? config.sessionId : 'session-unknown';
      this.ctx = { runId, sessionId };
    }
    async run(): Promise<void> {
      await loopBehavior.onRun?.(this);
    }
  },
}));

vi.mock('../../../src/host/prompts/builder', () => ({
  SYSTEM_PROMPT: 'test system prompt',
}));

vi.mock('../../../src/host/telemetry', () => ({
  getTelemetryCollector: () => ({
    startSession: vi.fn(),
    endSession: vi.fn(),
    handleEvent: vi.fn(),
    createAdapter: vi.fn(() => ({})),
    systemPromptCache: undefined,
  }),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ isReady: false }),
}));

import {
  getApplicationRunRegistry,
  resetApplicationRunRegistryForTests,
} from '../../../src/host/app/applicationRunRegistry';
import { assertSurfaceRunOwner } from '../../../src/host/services/surfaceExecution/surfaceRunOwnership';
import { StandaloneAgentAdapter } from '../../../src/host/testing/agentAdapter';

describe('StandaloneAgentAdapter RunRegistry surface ownership', () => {
  let dataDir: string;
  let sandbox: string;
  const cleanupRoots: string[] = [];
  let previousDataDir: string | undefined;

  beforeEach(async () => {
    resetApplicationRunRegistryForTests();
    loopBehavior.onRun = undefined;
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'adapter-runreg-')));
    cleanupRoots.push(root);
    dataDir = path.join(root, 'data');
    sandbox = path.join(root, 'sandbox');
    await fs.mkdir(dataDir);
    await fs.mkdir(sandbox);
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    process.env.CODE_AGENT_DATA_DIR = dataDir;
  });

  afterEach(async () => {
    loopBehavior.onRun = undefined;
    resetApplicationRunRegistryForTests();
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    for (const root of cleanupRoots.splice(0)) {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('registers the active turn runId in ApplicationRunRegistry during sendMessage and releases it afterwards', async () => {
    let observedRunId = '';
    let observedSessionId = '';
    loopBehavior.onRun = ({ config, ctx }) => {
      observedRunId = ctx.runId;
      observedSessionId = ctx.sessionId;
      const executor = config.toolExecutor as { config: { runContext?: { runId: string; sessionId: string } } };
      expect(executor.config.runContext?.runId).toBe(observedRunId);
      expect(executor.config.runContext?.sessionId).toBe(observedSessionId);
      expect(getApplicationRunRegistry().resolve({ runId: observedRunId, sessionId: observedSessionId })).toBeDefined();
      expect(() =>
        assertSurfaceRunOwner({
          runRegistry: getApplicationRunRegistry(),
          identity: {
            conversationId: observedSessionId,
            runId: observedRunId,
            agentId: 'primary',
          },
          surface: 'browser',
          provider: 'system-chrome-cdp',
          access: 'active',
        }),
      ).not.toThrow();
    };

    const adapter = new StandaloneAgentAdapter({
      workingDirectory: sandbox,
      modelConfig: { provider: 'mock', model: 'mock-model' },
    });
    const result = await adapter.sendMessage('navigate data fixture');
    expect(result.errors).toEqual([]);
    expect(observedRunId).not.toBe('');
    expect(getApplicationRunRegistry().resolve({ runId: observedRunId, sessionId: observedSessionId })).toBeUndefined();
  });

  it('unregisters the RunRegistry handle even when loop.run throws', async () => {
    let observedRunId = '';
    let observedSessionId = '';
    loopBehavior.onRun = ({ ctx }) => {
      observedRunId = ctx.runId;
      observedSessionId = ctx.sessionId;
      expect(getApplicationRunRegistry().resolve({ runId: observedRunId, sessionId: observedSessionId })).toBeDefined();
      throw new Error('simulated turn failure');
    };

    const adapter = new StandaloneAgentAdapter({
      workingDirectory: sandbox,
      modelConfig: { provider: 'mock', model: 'mock-model' },
    });
    const result = await adapter.sendMessage('boom');
    expect(result.errors).toContain('simulated turn failure');
    expect(getApplicationRunRegistry().resolve({ runId: observedRunId, sessionId: observedSessionId })).toBeUndefined();
  });

  it('keeps restrictWritesToWorkspace=false loop wiring intact while still registering loop.ctx.runId', async () => {
    let observedRunId = '';
    let observedSessionId = '';
    loopBehavior.onRun = ({ config, ctx }) => {
      expect('runId' in config).toBe(false);
      observedRunId = ctx.runId;
      observedSessionId = ctx.sessionId;
      expect(() =>
        assertSurfaceRunOwner({
          runRegistry: getApplicationRunRegistry(),
          identity: {
            conversationId: observedSessionId,
            runId: observedRunId,
            agentId: 'primary',
          },
          surface: 'browser',
          provider: 'system-chrome-cdp',
          access: 'active',
        }),
      ).not.toThrow();
    };

    const adapter = new StandaloneAgentAdapter({
      workingDirectory: sandbox,
      restrictWritesToWorkspace: false,
      modelConfig: { provider: 'mock', model: 'mock-model' },
    });
    const result = await adapter.sendMessage('off mode');
    expect(result.errors).toEqual([]);
    expect(observedRunId).toBe('run-loop-self-generated');
    expect(getApplicationRunRegistry().resolve({ runId: observedRunId, sessionId: observedSessionId })).toBeUndefined();
  });
});
