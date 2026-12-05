import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { registerProtocolTool, unregisterProtocolTool } from '../../../src/host/tools/protocolToolRegistration';
import { mailSendSchema } from '../../../src/host/tools/modules/connectors/mailSend.schema';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { resolveToolPermissionClassification } from '../../../src/host/tools/toolPermissionClassification';
import type { PermissionMode } from '../../../src/host/permissions/modes';
import { PermissionRequestReason, permissionReasonText } from '../../../src/shared/contract/permission';

vi.mock('../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: async () => null,
}));

describe('Full access on the ToolExecutor permission path', () => {
  let homeFixture: string;
  let workspace: string;
  let outsideHome: string;
  const resolver = getToolResolver();
  let registeredMailSend = false;

  beforeAll(async () => {
    // Linux CI omits the native connector. Register its real definition only for this fixture.
    if (!getProtocolRegistry().has(mailSendSchema.name)) {
      registerProtocolTool(mailSendSchema, async () =>
        (await import('../../../src/host/tools/modules/connectors/mailSend')).mailSendModule);
      registeredMailSend = true;
    }
    homeFixture = await fs.mkdtemp(path.join(os.homedir(), '.neo-full-access-test-'));
    outsideHome = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-full-access-test-'));
    workspace = path.join(homeFixture, 'workspace');
    await fs.mkdir(path.join(workspace, '.git'), { recursive: true });
    await fs.symlink(outsideHome, path.join(homeFixture, 'outside-link'), 'dir');
    await fs.writeFile(path.join(homeFixture, 'settings-backup.txt'), 'ordinary file');
    await fs.symlink(path.join(homeFixture, 'settings-backup.txt'), path.join(workspace, '.gitconfig'));
  });

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    if (registeredMailSend) unregisterProtocolTool(mailSendSchema.name);
    await Promise.all([homeFixture, outsideHome].map((folder) => fs.rm(folder, { recursive: true, force: true })));
  });

  async function check(
    toolName: string,
    params: Record<string, unknown>,
    mode: PermissionMode,
    expectedReason?: PermissionRequestReason,
    preapproved = false,
  ) {
    const definition = resolver.getDefinition(toolName);
    if (!definition) throw new Error(`Missing tool definition for ${toolName}`);
    const result = await resolveToolPermissionClassification({
      executionToolName: toolName,
      policyToolName: toolName,
      toolDefinition: definition,
      params,
      permissionLevel: definition.permissionLevel,
      sessionPermissionMode: mode,
      workingDirectory: workspace,
      workspaceRoot: workspace,
      policyForcesConfirmation: false,
      readOnlyForcesConfirmation: false,
      boundaryViolation: undefined,
      permStartTime: Date.now(),
    });
    expect(result.decision).toBe(expectedReason ? 'ask' : 'approve');
    if (mode === 'bypassPermissions' && expectedReason) expect(result.reasonCode).toBe(expectedReason);

    // Keep the real definitions, policy, and request construction. Stub only the final side effect.
    const dispatch = vi.spyOn(resolver, 'execute').mockResolvedValue({ success: true, output: 'done' });
    const requestPermission = vi.fn().mockResolvedValue(false);
    const executor = new ToolExecutor({ workingDirectory: workspace, permissionModeOverride: mode, requestPermission });
    executor.setAuditEnabled(false);
    const executed = await executor.execute(toolName, params, {
      preApprovedTools: preapproved ? new Set([toolName]) : undefined,
    });
    if (expectedReason) {
      expect(requestPermission).toHaveBeenCalledTimes(1);
      expect(requestPermission.mock.calls[0]?.[0]).toMatchObject({ reasonCode: expectedReason, forceConfirm: true });
      if (mode === 'bypassPermissions') {
        expect(requestPermission.mock.calls[0]?.[0].reason).toBe(permissionReasonText(expectedReason));
      }
      expect(dispatch).not.toHaveBeenCalled();
      expect(executed.success).toBe(false);
    } else {
      expect(requestPermission).not.toHaveBeenCalled();
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(executed.success).toBe(true);
    }
  }

  it('releases spawn_agent', () =>
    check('spawn_agent', { role: 'coder', task: 'Summarize the meeting notes' }, 'bypassPermissions'));

  it.each(['pip install requests', 'python3 -m venv .venv'])('releases Bash %s', (command) =>
    check('Bash', { command }, 'bypassPermissions'));

  it('releases Write outside the workspace but inside home', () =>
    check('Write', { file_path: path.join(homeFixture, 'minutes.md'), content: 'Meeting notes' }, 'bypassPermissions'));

  it('keeps protected .git/config confirmation ahead of preapproval', () =>
    check('Write', { file_path: path.join(workspace, '.git', 'config'), content: 'Test content' },
      'bypassPermissions', PermissionRequestReason.ProtectedSettingsWrite, true));

  it('keeps protection when an atomic Write would replace a protected symlink', () =>
    check('Write', { file_path: path.join(workspace, '.gitconfig'), content: 'Test content' },
      'bypassPermissions', PermissionRequestReason.ProtectedSettingsWrite));

  it('keeps Write outside home confirmation ahead of preapproval', () =>
    check('Write', { file_path: path.join(outsideHome, 'minutes.md'), content: 'Meeting notes' },
      'bypassPermissions', PermissionRequestReason.FileWriteOutsideHome, true));

  it('keeps Write through a symlink that resolves outside home', () =>
    check('Write', { file_path: path.join(homeFixture, 'outside-link', 'minutes.md'), content: 'Meeting notes' },
      'bypassPermissions', PermissionRequestReason.FileWriteOutsideHome));

  it('keeps confirmation if one of several Bash write destinations is outside home', () =>
    check('Bash', { command: `tee ${JSON.stringify(path.join(homeFixture, 'minutes.md'))} ${JSON.stringify(path.join(outsideHome, 'minutes.md'))} < /dev/null` },
      'bypassPermissions', PermissionRequestReason.FileWriteOutsideHome));

  it('keeps mail_send confirmation ahead of preapproval', () =>
    check('mail_send', { to: ['recipient@example.com'], subject: 'Meeting notes', body: 'Meeting notes' },
      'bypassPermissions', PermissionRequestReason.OutboundSend, true));

  it('keeps the default workspace boundary for an in-home Write', () =>
    check('Write', { file_path: path.join(homeFixture, 'minutes.md'), content: 'Meeting notes' },
      'default', PermissionRequestReason.FileWriteOutsideWorkspace));

  it('preserves acceptEdits auto-approval for an ordinary out-of-workspace Write', () =>
    check('Write', { file_path: path.join(homeFixture, 'minutes.md'), content: 'Meeting notes' }, 'acceptEdits'));
});
