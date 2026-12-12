import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import * as snapshot from '../../../src/host/permissions/runPolicySnapshot';
import { isKnownSafeCommand } from '../../../src/host/security/commandSafety';
import { PolicyEnforcer } from '../../../src/host/security/policyEnforcer';
import { createDefaultPolicy } from '../../../src/host/security/policyFile';
import { getToolCache } from '../../../src/host/services/infra/toolCache';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import * as probe from '../../../src/host/tools/readOnlyProbeHook';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import * as trace from '../../../src/host/tools/toolExecutorDecisionTrace';
import type { PermissionRequestData } from '../../../src/host/tools/types';

vi.mock('../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: async () => null,
}));

describe('ToolExecutor approval shortcuts', () => {
  let dir: string;
  let requests: PermissionRequestData[];

  beforeAll(() => { getProtocolRegistry(); });
  beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'shortcut-')));
    requests = [];
    resetPolicyEngine();
    getToolCache().clear();
    vi.spyOn(trace, 'recordDecision');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetPolicyEngine();
    await fs.rm(dir, { recursive: true, force: true });
  });

  function executor(mode: 'default' | 'readOnly' = 'default') {
    const instance = new ToolExecutor({
      workingDirectory: dir,
      permissionModeOverride: mode,
      requestPermission: async request => {
        requests.push(request);
        return false;
      },
    });
    instance.setAuditEnabled(false);
    return instance;
  }

  function alwaysConfirm(tool: string) {
    const policy = createDefaultPolicy();
    policy.tools.always_confirm = [tool];
    vi.spyOn(snapshot, 'resolveEffectivePolicyEnforcer').mockReturnValue(
      PolicyEnforcer.fromState({ projectDir: dir, active: true, policy }),
    );
  }

  function checkBash(reason: string) {
    const approvals = vi.mocked(trace.recordDecision).mock.calls
      .filter(call => call[2] === 'auto-approve').map(call => call[3]);
    expect(approvals).not.toContain(reason);
    expect(requests.map(request => request.tool)).toEqual(['Bash']);
  }

  it.each(['default', 'readOnly'] as const)('skill preapproval respects %s with policy or read-only mode', async mode => {
    if (mode === 'default') alwaysConfirm('Bash');
    await executor(mode).execute('Bash', { command: 'pwd' }, {
      sessionId: 'skill-' + mode, preApprovedTools: new Set(['Bash']),
    });
    checkBash('pre-approved');
  });

  it.each(['readOnly', 'default'] as const)('known-safe commands respect %s with read-only mode or user ask', async mode => {
    expect(isKnownSafeCommand('pwd')).toBe(true);
    if (mode === 'default') getPolicyEngine().loadUserRules({ nlRules: [{ behavior: 'ask', rule: 'Bash' }] });
    await executor(mode).execute('Bash', { command: 'pwd' }, { sessionId: 'safe-' + mode });
    checkBash('safe-command');
  });

  it('user ask stops the probe before its internal rule recheck', async () => {
    const command = 'command -v ls; echo "EXIT_OK"';
    expect(isKnownSafeCommand(command)).toBe(false);
    expect(await probe.tryReadOnlyProbe({ command, workingDirectory: dir })).toBeTruthy();
    const attempt = vi.spyOn(probe, 'tryReadOnlyProbe');
    getPolicyEngine().loadUserRules({ nlRules: [{ behavior: 'ask', rule: 'Bash' }] });
    const result = await executor().execute('Bash', { command }, { sessionId: 'probe-ask' });
    expect(result.success).toBe(false);
    checkBash('readonly-probe-plan');
    expect(attempt).not.toHaveBeenCalled();
  });

  it('always_confirm forces a Write request independently of the boundary', async () => {
    alwaysConfirm('Write');
    await executor().execute('Write', {
      file_path: path.join(dir, 'weekly-summary.md'), content: 'Summary',
    }, { sessionId: 'policy-write' });
    expect(requests).toHaveLength(1);
    expect(requests[0].tool).toBe('Write');
    expect(requests[0].forceConfirm).toBe(true);
    expect(requests[0].forceConfirmBoundaryOnly).not.toBe(true);
  });
});
