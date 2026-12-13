import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const resolverState = vi.hoisted(() => ({
  getDefinition: vi.fn(),
  execute: vi.fn(),
}));

const classificationState = vi.hoisted(() => ({
  resolveToolPermissionClassification: vi.fn(),
}));

vi.mock('../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: resolverState.getDefinition,
    execute: resolverState.execute,
  }),
}));

vi.mock('../../src/host/tools/toolPermissionClassification', async () => {
  const actual = await vi.importActual<typeof import('../../src/host/tools/toolPermissionClassification')>(
    '../../src/host/tools/toolPermissionClassification',
  );
  return {
    ...actual,
    resolveToolPermissionClassification: classificationState.resolveToolPermissionClassification,
  };
});

vi.mock('../../src/host/services/infra/toolCache', () => ({
  getToolCache: () => ({
    isCacheable: () => false,
    get: () => null,
    set: vi.fn(),
    invalidateForPath: vi.fn(),
    invalidateForWorkspace: vi.fn(),
  }),
}));

vi.mock('../../src/host/tools/middleware/fileCheckpointMiddleware', () => ({
  createFileCheckpointIfNeeded: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../src/host/services/infra/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
}));

import { resetGuardFabric } from '../../src/host/permissions';
import { getDecisionHistory, resetDecisionHistory } from '../../src/host/security/decisionHistory';
import {
  ExecPolicyStore,
  getExecPolicyStore,
  resetExecPolicyStore,
  type PolicyDecision,
} from '../../src/host/security/execPolicy';
import { ToolExecutor } from '../../src/host/tools/toolExecutor';
import type { PermissionRequestData, ToolExecutionResult } from '../../src/host/tools/types';

const CURL_COMMAND = 'curl -sL https://example.com';

describe('ToolExecutor exec-policy forbidden across topologies', () => {
  const originalDataDir = process.env.CODE_AGENT_DATA_DIR;
  let tempRoot = '';
  let dataDir = '';
  let workspaceDir = '';

  function writeExecPolicy(decision: PolicyDecision): void {
    fs.writeFileSync(
      path.join(dataDir, 'exec-policy.json'),
      JSON.stringify({
        version: 1,
        rules: [
          {
            pattern: ['curl'],
            decision,
            createdAt: 0,
            source: 'user',
          },
        ],
      }),
      'utf8',
    );
    resetExecPolicyStore();
    expect(getExecPolicyStore()).toBeInstanceOf(ExecPolicyStore);
  }

  function defineBash(): void {
    resolverState.getDefinition.mockImplementation((name: string) => {
      if (name !== 'Bash' && name !== 'bash') return undefined;
      return {
        name: 'Bash',
        description: 'Execute shell command',
        inputSchema: {
          type: 'object',
          properties: { command: { type: 'string' } },
          required: ['command'],
        },
        requiresPermission: true,
        permissionLevel: 'execute',
      };
    });
  }

  function makeExecutor(
    requestPermission: (request: PermissionRequestData) => Promise<boolean> = vi.fn(async () => true),
  ): ToolExecutor {
    const executor = new ToolExecutor({
      requestPermission,
      workingDirectory: workspaceDir,
    });
    executor.setAuditEnabled(false);
    return executor;
  }

  function assertForbiddenHardDenied(
    result: ToolExecutionResult,
    requestPermission: ReturnType<typeof vi.fn>,
  ): void {
    expect(result.success).toBe(false);
    expect(result.error?.startsWith('Blocked by exec policy:')).toBe(true);
    expect(requestPermission).not.toHaveBeenCalled();
    expect(resolverState.execute).not.toHaveBeenCalled();
    const entries = getDecisionHistory().getRecent(5);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      outcome: 'policy-deny',
      reason: 'exec-policy',
    });
  }

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'exec-policy-forbidden-topology-'));
    dataDir = path.join(tempRoot, 'data');
    workspaceDir = path.join(tempRoot, 'workspace');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
    process.env.CODE_AGENT_DATA_DIR = dataDir;

    resetDecisionHistory();
    resetGuardFabric();
    resetExecPolicyStore();
    resolverState.getDefinition.mockReset();
    resolverState.execute.mockReset();
    classificationState.resolveToolPermissionClassification.mockReset();
    resolverState.execute.mockResolvedValue({ success: true, output: 'ok' });
    classificationState.resolveToolPermissionClassification.mockResolvedValue({
      decision: 'ask',
      reason: 'test classifier ask',
      confidence: 0.5,
      cached: false,
      traceStep: {
        layer: 'permission_classifier',
        rule: 'test-ask',
        result: 'ask',
        reason: 'test classifier ask',
        durationMs: 0,
        timestamp: Date.now(),
      },
    });
    defineBash();
    writeExecPolicy('forbidden');
  });

  afterEach(() => {
    resetExecPolicyStore();
    if (originalDataDir === undefined) {
      delete process.env.CODE_AGENT_DATA_DIR;
    } else {
      process.env.CODE_AGENT_DATA_DIR = originalDataDir;
    }
    if (tempRoot) {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('(a) background helper (spawnAgent.ts): hard-denies forbidden Bash under per-call executionTopology async_agent', async () => {
    const requestPermission = vi.fn(async (_request: PermissionRequestData) => true);
    const executor = makeExecutor(requestPermission);

    const result = await executor.execute(
      'Bash',
      { command: CURL_COMMAND },
      { sessionId: 's-background-helper', executionTopology: 'async_agent' },
    );

    assertForbiddenHardDenied(result, requestPermission);
  });

  it('(b) cron (cronAgentAction.ts): hard-denies forbidden Bash after setExecutionTopology async_agent', async () => {
    const requestPermission = vi.fn(async (_request: PermissionRequestData) => true);
    const executor = makeExecutor(requestPermission);
    executor.setExecutionTopology('async_agent');

    const result = await executor.execute(
      'Bash',
      { command: CURL_COMMAND },
      { sessionId: 's-cron' },
    );

    assertForbiddenHardDenied(result, requestPermission);
  });

  it('(c) wake (wakeService.ts): hard-denies forbidden Bash after setExecutionTopology async_agent', async () => {
    const requestPermission = vi.fn(async (_request: PermissionRequestData) => true);
    const executor = makeExecutor(requestPermission);
    executor.setExecutionTopology('async_agent');

    const result = await executor.execute(
      'Bash',
      { command: CURL_COMMAND },
      { sessionId: 's-wake' },
    );

    assertForbiddenHardDenied(result, requestPermission);
  });

  it('(d) role proactivity (roleProactivity.ts): hard-denies forbidden Bash after setExecutionTopology async_agent', async () => {
    const requestPermission = vi.fn(async (_request: PermissionRequestData) => true);
    const executor = makeExecutor(requestPermission);
    executor.setExecutionTopology('async_agent');

    const result = await executor.execute(
      'Bash',
      { command: CURL_COMMAND },
      { sessionId: 's-role-proactivity' },
    );

    assertForbiddenHardDenied(result, requestPermission);
  });

  it('(e) main topology: still hard-denies forbidden Bash', async () => {
    const requestPermission = vi.fn(async (_request: PermissionRequestData) => true);
    const executor = makeExecutor(requestPermission);

    const result = await executor.execute(
      'Bash',
      { command: CURL_COMMAND },
      { sessionId: 's-main-forbidden' },
    );

    assertForbiddenHardDenied(result, requestPermission);
  });

  it('(f) async_agent + exec-policy allow rule: still calls requestPermission with forceConfirm true', async () => {
    writeExecPolicy('allow');
    const requestPermission = vi.fn(async (request: PermissionRequestData) => request.forceConfirm === true);
    const executor = makeExecutor(requestPermission);

    const result = await executor.execute(
      'Bash',
      { command: CURL_COMMAND },
      { sessionId: 's-async-allow', executionTopology: 'async_agent' },
    );

    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(requestPermission).toHaveBeenCalledWith(expect.objectContaining({
      forceConfirm: true,
    }));
    expect(result).toMatchObject({ success: true, output: 'ok' });
    expect(resolverState.execute).toHaveBeenCalledTimes(1);
  });

  it('(g) main topology + exec-policy allow rule: still auto-approves without a card', async () => {
    writeExecPolicy('allow');
    const requestPermission = vi.fn(async (_request: PermissionRequestData) => true);
    const executor = makeExecutor(requestPermission);

    const result = await executor.execute(
      'Bash',
      { command: CURL_COMMAND },
      { sessionId: 's-main-allow' },
    );

    expect(result).toMatchObject({ success: true, output: 'ok' });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(resolverState.execute).toHaveBeenCalledTimes(1);
    expect(getDecisionHistory().getRecent(1)[0]).toMatchObject({
      outcome: 'policy-allow',
      reason: 'exec-policy',
    });
  });

  it('(h) skill pre-approved (preApprovedTools containing Bash) + forbidden: still hard-denied', async () => {
    const requestPermission = vi.fn(async (_request: PermissionRequestData) => true);
    const executor = makeExecutor(requestPermission);

    const result = await executor.execute(
      'Bash',
      { command: CURL_COMMAND },
      { sessionId: 's-skill-preapproved', preApprovedTools: new Set(['Bash']) },
    );

    assertForbiddenHardDenied(result, requestPermission);
  });
});
