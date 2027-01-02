import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { takeUnattendedApprovalDenials, UNATTENDED_APPROVAL_TIMEOUT } from '../../../src/host/agent/unattendedApprovalTerminal';
import { clampUnattendedPermissionMode, getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { resetPolicyEngine } from '../../../src/host/permissions/policyEngine';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import type { PermissionRequest } from '../../../src/shared/contract';

vi.unmock('better-sqlite3');
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));

const sessionId = 'forced-write';
describe('Full access forced Write (real SQLite)', () => {
  let workspace: string;
  let outside: string;
  let db: Database.Database;
  let approvals: PendingApprovalRepository;
  let detached: boolean;
  let island: OrchestratorPermissionIsland;
  let raised: ReturnType<typeof Promise.withResolvers<PermissionRequest>>;
  let requests: number;

  beforeEach(() => {
    workspace = realpathSync(mkdtempSync(path.join(homedir(), '.neo-forced-write-')));
    outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'neo-forced-write-')));
    mkdirSync(path.join(workspace, '.git'));
    db = new Database(path.join(workspace, 'test.db'));
    applySchema(db, createLogger('ForcedWriteTest'));
    approvals = new PendingApprovalRepository(db);
    getProtocolRegistry();
    resetPolicyEngine();
    resetPermissionModeManager();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    detached = false;
    requests = 0;
    raised = Promise.withResolvers<PermissionRequest>();
    island = new OrchestratorPermissionIsland({
      getSettings: () => DEFAULT_SETTINGS,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'async_agent',
      isDetachedRun: () => detached,
      hasApprovalUi: () => !detached,
      injectedPendingApprovalRepo: approvals,
      onEvent: (event) => {
        if (event.type === 'permission_request' && !event.data.resolved) raised.resolve(event.data);
      },
    });
  });

  afterEach(() => {
    island.drainPendingPermissions();
    takeUnattendedApprovalDenials(sessionId);
    vi.useRealTimers();
    vi.clearAllMocks();
    resetPermissionModeManager();
    resetPolicyEngine();
    db.close();
    for (const dir of [workspace, outside]) rmSync(dir, { recursive: true, force: true });
  });

  function write(target: string) {
    const executor = new ToolExecutor({
      workingDirectory: workspace,
      permissionModeOverride: getPermissionModeManager().isUnattendedSession(sessionId)
        ? clampUnattendedPermissionMode('bypassPermissions') : 'bypassPermissions',
      requestPermission: (request) => {
        requests++;
        return island.requestPermission(request);
      },
    });
    executor.setAuditEnabled(false);
    return executor.execute('Write', { file_path: target, content: 'minutes' }, { sessionId });
  }

  function rows() {
    return db.prepare('SELECT id, status FROM pending_approvals').all();
  }

  it.each([
    { scenario: '(a) detached outside home', detachedAtStart: true, scheduled: false },
    { scenario: '(b) detach after card outside home', detachedAtStart: false, scheduled: false },
    { scenario: '(c) unattended protected settings', detachedAtStart: false, scheduled: true },
  ])('$scenario refuses after 30 minutes', async ({ detachedAtStart, scheduled }) => {
    detached = detachedAtStart;
    // The scheduled run is clamped to acceptEdits and does not supply a Full access reason.
    const reason = scheduled ? {} : { reasonCode: 'file_write_outside_home' };
    if (scheduled) {
      getPermissionModeManager().markUnattendedSession(sessionId);
      getPermissionModeManager().markUnattendedApprovalDegrade(sessionId);
    }
    const target = scheduled ? path.join(workspace, '.git', 'config') : path.join(outside, 'minutes.md');
    const execution = write(target);
    const request = await Promise.race([
      raised.promise,
      execution.then(result => { throw new Error(`Write finished before approval: success=${result.success}`); }),
    ]);
    const { id } = request;
    expect(request.parentToolUseId).toBeUndefined();
    expect(request).toMatchObject({ forceConfirm: true, ...reason });
    expect(rows()).toEqual([{ id, status: 'pending' }]);
    if (!detachedAtStart && !scheduled) {
      expect(notificationService.notifyNeedsInput).not.toHaveBeenCalled();
      detached = true;
      await vi.advanceTimersByTimeAsync(15_000);
    }
    expect(requests).toBe(1);
    expect(rows()).toEqual([{ id, status: 'pending' }]);
    const payload = JSON.parse(approvals.getById(id)!.payloadJson);
    expect(payload).toMatchObject({ sessionId, tool: 'Write', forceConfirm: true, ...reason });
    expect(payload).not.toHaveProperty('toolCallId');
    expect(notificationService.notifyNeedsInput).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId, tool: 'Write', dedupeKey: id }),
    );
    const limit = INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE;
    expect(limit).toBe(30 * 60_000);
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(rows()).toEqual([{ id, status: 'pending' }]);
    expect(existsSync(target)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(rows()).toEqual([{ id, status: 'rejected' }]);
    expect(approvals.getById(id)?.feedback).toContain(UNATTENDED_APPROVAL_TIMEOUT);
    expect(takeUnattendedApprovalDenials(sessionId)).toMatchObject([
      { approvalId: id, tool: 'Write', code: UNATTENDED_APPROVAL_TIMEOUT },
    ]);
    expect((await execution).success).toBe(false);
    expect(existsSync(target)).toBe(false);
  });

  it('(d) detached inside home writes without a request or row', async () => {
    detached = true;
    const target = path.join(workspace, 'minutes.md');
    expect((await write(target)).success).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('minutes');
    expect(requests).toBe(0);
    expect(rows()).toEqual([]);
    expect(notificationService.notifyNeedsInput).not.toHaveBeenCalled();
  });
});

describe('Permission and handoff evidence archive', () => {
  const archive = path.resolve(import.meta.dirname, '../../../docs/evidence/N-VERIFY-PERMISSIONS-AND-HANDOFF-EVIDENCE');
  const manifest = path.join(archive, 'sha256.txt');

  it.each([
    'baseline.txt', 'checks.txt', 'cloud.txt', 'deadline.txt', 'existing.txt',
    'fixed.txt', 'initial.txt', 'mutations.txt', 'outside.txt', 'restored.txt',
    'security.txt', 'settings-en.png', 'settings-zh.png', 'settings.txt',
  ])('matches the archived SHA-256 for %s', (name) => {
    expect(lstatSync(manifest).isFile()).toBe(true);
    const file = path.join(archive, name);
    expect(lstatSync(file).isFile()).toBe(true);
    const bytes = readFileSync(file);
    expect(bytes.length).toBeGreaterThan(0);
    const digest = createHash('sha256').update(bytes).digest('hex');
    const entries = readFileSync(manifest, 'utf8').split(/\r?\n/);
    expect(entries.filter(line => line.endsWith(`  ${name}`))).toEqual([`${digest}  ${name}`]);
  });
});
