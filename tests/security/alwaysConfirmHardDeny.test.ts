import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolExecutor } from '../../src/host/tools/toolExecutor';
import type { PermissionRequestData } from '../../src/host/tools/types';
import { resetPolicyEnforcer } from '../../src/host/security/policyEnforcer';
import { getDecisionHistory, resetDecisionHistory } from '../../src/host/security/decisionHistory';
import {
  getPermissionModeManager,
  resetPermissionModeManager,
} from '../../src/host/permissions/modes';
import { HostReasonCode } from '../../src/shared/contract/permission';

const { executeTool } = vi.hoisted(() => ({
  executeTool: vi.fn().mockResolvedValue({ success: true, output: '' }),
}));

vi.mock('../../src/host/tools/dispatch/toolResolver', () => {
  const defs: Record<string, unknown> = {
    bash: {
      name: 'bash',
      description: 'Execute bash commands',
      inputSchema: {
        type: 'object' as const,
        properties: { command: { type: 'string' as const } },
        required: ['command'],
      },
      requiresPermission: true,
      permissionLevel: 'execute' as const,
    },
  };
  const fakeResolver = {
    list: () => Object.keys(defs),
    getDefinition: (name: string) => defs[name],
    listDefinitions: () => Object.values(defs),
    has: (name: string) => name in defs,
    execute: executeTool,
  };
  return {
    getToolResolver: () => fakeResolver,
    resetToolResolver: () => {},
  };
});

vi.mock('../../src/host/security', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/host/security')>();
  return {
    ...original,
    getAuditLogger: () => ({
      logToolUsage: vi.fn(),
      logSecurityIncident: vi.fn(),
      log: vi.fn(),
    }),
    maskSensitiveData: (s: string) => s,
    getExecPolicyStore: () => ({
      match: () => null,
      learnFromApproval: () => false,
    }),
  };
});

vi.mock('../../src/host/services', () => ({
  getToolCache: () => ({
    isCacheable: () => false,
    get: () => null,
    set: vi.fn(),
  }),
}));

vi.mock('../../src/host/agent/confirmationGate', () => ({
  getConfirmationGate: () => ({
    buildPreview: () => null,
    assessRiskLevel: () => 'low',
    shouldConfirm: () => false,
  }),
}));

vi.mock('../../src/host/tools/middleware/fileCheckpointMiddleware', () => ({
  createFileCheckpointIfNeeded: vi.fn().mockResolvedValue([]),
}));

const HARD_DENY_RULE = 'B1: 危险权限变更';
const ALWAYS_CONFIRM_RULE = 'tools.always_confirm';

describe('tools.always_confirm with the production permission classifier', () => {
  let workspace: string;
  const requestPermission = vi.fn<(request: PermissionRequestData) => Promise<boolean>>().mockResolvedValue(true);

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'always-confirm-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(workspace, 'data'));
    resetPermissionModeManager();
    resetPolicyEnforcer();
    resetDecisionHistory();
    executeTool.mockClear();
    requestPermission.mockClear();
  });

  afterEach(async () => {
    resetPermissionModeManager();
    resetPolicyEnforcer();
    resetDecisionHistory();
    vi.unstubAllEnvs();
    await fs.rm(workspace, { recursive: true, force: true });
  });

  async function configureAlwaysConfirm(): Promise<void> {
    await fs.writeFile(path.join(workspace, 'code-agent-policy.toml'), '[tools]\nalways_confirm = ["bash"]\n');
  }

  function execute(command: string) {
    const executor = new ToolExecutor({ workingDirectory: workspace, requestPermission });
    executor.setAuditEnabled(false);
    return executor.execute('bash', { command }, { sessionId: 'always-confirm' });
  }

  it.each([
    ['always_confirm', true, false],
    ['no policy', false, false],
    ['always_confirm in bypassPermissions', true, true],
  ])('%s: chmod 777 is denied with the B1 reason and no approval request', async (_label, policy, bypass) => {
    if (policy) await configureAlwaysConfirm();
    if (bypass) {
      expect(getPermissionModeManager().setMode('bypassPermissions', true, 'user-ui')).toBe(true);
    }

    const target = path.join(workspace, 'shared');
    await fs.mkdir(target);
    const result = await execute(`chmod -R 777 "${target}"`);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Denied: 危险命令: 危险权限变更');
    expect(result.metadata?.hostReason).toMatchObject({ code: HostReasonCode.PermissionClassifierDenied });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(executeTool).not.toHaveBeenCalled();
    expect(getDecisionHistory().getAll().at(-1)).toMatchObject({
      outcome: 'classifier-deny',
      reason: '危险命令: 危险权限变更',
      decisionTrace: { steps: expect.arrayContaining([expect.objectContaining({ rule: HARD_DENY_RULE, result: 'deny' })]) },
    });
  });

  it.each(['default', 'bypassPermissions'] as const)(
    'always_confirm in %s mode: npm install requests exactly one policy approval',
    async (mode) => {
      await configureAlwaysConfirm();
      if (mode === 'bypassPermissions') {
        expect(getPermissionModeManager().setMode(mode, true, 'user-ui')).toBe(true);
      }

      expect((await execute('npm install')).success).toBe(true);
      expect(requestPermission).toHaveBeenCalledTimes(1);
      expect(requestPermission.mock.calls[0]?.[0].decisionTrace?.steps).toEqual(
        expect.arrayContaining([expect.objectContaining({ rule: ALWAYS_CONFIRM_RULE, result: 'ask' })]),
      );
    },
  );

  it('no policy: npm install requests the existing classifier approval', async () => {
    expect((await execute('npm install')).success).toBe(true);
    expect(requestPermission).toHaveBeenCalledTimes(1);
    const steps = requestPermission.mock.calls[0]?.[0].decisionTrace?.steps;
    expect(steps).toEqual(expect.arrayContaining([expect.objectContaining({
      layer: 'permission_classifier',
      rule: 'B3: package_manager',
      result: 'ask',
    })]));
    expect(steps?.map((step) => step.rule)).not.toContain(ALWAYS_CONFIRM_RULE);
  });
});

describe('async_agent Bash with the production permission classifier', () => {
  let workspace: string;
  const requestPermission = vi.fn<(request: PermissionRequestData) => Promise<boolean>>();

  beforeEach(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'async-agent-bash-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(workspace, 'data'));
    resetPermissionModeManager();
    resetPolicyEnforcer();
    resetDecisionHistory();
    executeTool.mockClear();
    requestPermission.mockReset().mockResolvedValue(false);
  });

  afterEach(async () => {
    resetPermissionModeManager();
    resetPolicyEnforcer();
    resetDecisionHistory();
    vi.unstubAllEnvs();
    await fs.rm(workspace, { recursive: true, force: true });
  });

  function execute(command: string) {
    const executor = new ToolExecutor({ workingDirectory: workspace, requestPermission });
    executor.setAuditEnabled(false);
    return executor.execute('bash', { command }, { sessionId: 'background-bash', executionTopology: 'async_agent' });
  }

  it('denies chmod 777 before requesting approval in async_agent', async () => {
    const target = path.join(workspace, 'shared');
    await fs.mkdir(target);
    const result = await execute(`chmod -R 777 "${target}"`);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Denied: 危险命令: 危险权限变更');
    expect(result.metadata?.hostReason).toMatchObject({ code: HostReasonCode.PermissionClassifierDenied });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(executeTool).not.toHaveBeenCalled();
    expect(getDecisionHistory().getAll().at(-1)).toMatchObject({
      outcome: 'classifier-deny',
      decisionTrace: { steps: expect.arrayContaining([expect.objectContaining({ rule: HARD_DENY_RULE, result: 'deny' })]) },
    });
  });

  it('asks exactly once for npm install and preserves the topology trace', async () => {
    expect((await execute('npm install')).success).toBe(false);
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(requestPermission).toHaveBeenCalledWith(expect.objectContaining({
      forceConfirm: true,
      decisionTrace: expect.objectContaining({
        steps: expect.arrayContaining([
          expect.objectContaining({ layer: 'guard_fabric', rule: 'topology: bash/async_agent', result: 'ask' }),
          expect.objectContaining({ layer: 'permission_classifier', rule: 'B3: package_manager', result: 'ask' }),
        ]),
      }),
    }));
    expect(executeTool).not.toHaveBeenCalled();
  });
});
