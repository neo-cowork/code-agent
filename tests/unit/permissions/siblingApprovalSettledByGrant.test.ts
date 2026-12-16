// 并发弹出的同类卡：在一张上点「本次任务内允许」，其余被授权覆盖的卡自动放行（11-17 真机：连弹三张查看日程）。
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '../../../src/shared/contract';
import { PermissionRequestReason } from '../../../src/shared/contract/permission';

vi.unmock('better-sqlite3');
vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: vi.fn(() => fake), logger: fake, default: fake };
});
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));

import { EventEmitter } from 'node:events';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { registerRunGrantScopeForTurn } from '../../../src/host/permissions/runGrantScope';
import { bindToolGrantDatabase } from '../../../src/host/permissions/toolGrantStore';
import { applyToolGrantsSchema } from '../../../src/host/services/core/database/schemaToolGrants';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';
import type { TaskManager } from '../../../src/host/task/TaskManager';

const settings = (): AppSettings => ({
  permissions: { autoApprove: { read: false, write: false, execute: false, network: false }, blockedCommands: [], devModeAutoApprove: false },
} as unknown as AppSettings);

function island(onEvent = vi.fn()) {
  return new OrchestratorPermissionIsland({
    getSettings: settings, isDevModeAutoApproveEnabled: () => false, getExecutionTopology: () => 'main',
    hasApprovalUi: () => true, onEvent,
  } as never);
}
const ask = (i: OrchestratorPermissionIsland, sessionId: string, details: Record<string, unknown>, tool = 'calendar') =>
  i.requestPermission({ type: 'command', tool, details, sessionId, runId: 'test-run' } as never);
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => bindToolGrantDatabase(null, true));

describe('授权覆盖同时弹出的兄弟卡', () => {
  it('本次任务内允许：同会话同工具、grantEligible 的卡自动放行并撤卡；其余不动', async () => {
    const onEvent = vi.fn();
    const i = island(onEvent);
    const first = ask(i, 's1', { grantEligible: true });
    const sibling = ask(i, 's1', { grantEligible: true });
    const forced = ask(i, 's1', {});                              // 询问时有强制确认（未标 grantEligible）
    const otherTool = ask(i, 's1', { grantEligible: true }, 'calendar_create_event');
    const otherSession = ask(i, 's2', { grantEligible: true });
    await tick();
    const [r1, r2, r3, r4, r5] = i.listPendingRequests();
    expect(i.handlePermissionResponse(r1.id, 'allow_run')).toBe('delivered');
    await expect(first).resolves.toMatchObject({ approved: true });
    await expect(sibling).resolves.toMatchObject({ approved: true });
    expect(onEvent).toHaveBeenCalledWith({ type: 'permission_request', data: expect.objectContaining({ id: r2.id, resolved: true }) });
    expect(i.listPendingRequests().map((r) => r.id)).toEqual([r3.id, r4.id, r5.id]);
    i.drainPendingPermissions();
    await Promise.all([forced, otherTool, otherSession]);
  });

  it('始终允许某个文件夹里的下载：同文件夹的卡一起放行，别的文件夹照旧等人', async () => {
    const db = new Database(':memory:');
    applyToolGrantsSchema(db, { info() {}, warn() {}, debug() {}, error() {} } as never);
    bindToolGrantDatabase(db, true);
    const i = island();
    const card = (folderGrant: string) => i.requestPermission({ type: 'command', tool: 'Bash', forceConfirm: true, details: { folderGrant }, sessionId: 's1', runId: 'test-run' } as never);
    const first = card('/w/a');
    const same = card('/w/a');
    const other = card('/w/b');
    await tick();
    const [r1, , r3] = i.listPendingRequests();
    i.handlePermissionResponse(r1.id, 'allow_standing');
    await expect(first).resolves.toMatchObject({ approved: true });
    await expect(same).resolves.toMatchObject({ approved: true });
    expect(i.listPendingRequests().map((r) => r.id)).toEqual([r3.id]);
    i.drainPendingPermissions();
    await other;
    bindToolGrantDatabase(null, true);
    db.close();
  });

  it('允许一次不铸权，兄弟卡照旧等人', async () => {
    const i = island();
    const first = ask(i, 's1', { grantEligible: true });
    const sibling = ask(i, 's1', { grantEligible: true });
    await tick();
    const [r1, r2] = i.listPendingRequests();
    i.handlePermissionResponse(r1.id, 'allow');
    await first;
    expect(i.listPendingRequests().map((r) => r.id)).toEqual([r2.id]);
    i.drainPendingPermissions();
    await sibling;
  });

  it('ADR-093 ③：同指令作用域的兄弟卡自动放行，另一句用户指令的挂起卡保持等待', async () => {
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    const manager = new (class extends EventEmitter {
      startBackgroundTask = vi.fn().mockResolvedValue(undefined);
      cancelBackgroundTask = vi.fn().mockResolvedValue(true);
      observeAgentEvents = vi.fn(() => () => undefined);
    })();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
    });
    const scope = createWorkspaceScope('s1', [{
      sourceId: 'src-s1', path: '/tmp/sibling-scope', role: 'primary', access: 'read_write',
    }]);
    registerRunGrantScopeForTurn({ sessionId: 's1', runId: 'fg-sent-1', messages: [{ id: 'msg-1', role: 'user' }] });
    const bg1 = await center.spawn({
      sessionId: 's1', title: '任务1', shortName: '任务1', laneKey: 'l1', submissionKey: 'k1',
      prompt: 'p1', workspaceScope: scope, parentRunId: 'fg-sent-1',
    });
    const bg2 = await center.spawn({
      sessionId: 's1', title: '任务2', shortName: '任务2', laneKey: 'l2', submissionKey: 'k2',
      prompt: 'p2', workspaceScope: scope, parentRunId: 'fg-sent-1',
    });
    if (bg1.outcome === 'requires_choice' || bg2.outcome === 'requires_choice') throw new Error('unexpected choice');

    const onEvent = vi.fn();
    const i = island(onEvent);
    const sameScopeFirst = i.requestPermission({
      type: 'command', tool: 'Bash', reasonCode: PermissionRequestReason.ShellHighRisk,
      details: { grantEligible: true, command: 'curl https://example.com' },
      sessionId: 's1', runId: bg1.task.id, turnOrigin: [{ senderKind: 'orchestrator', sessionId: 's1', runId: bg1.task.id }],
    } as never);
    const sameScopeSibling = i.requestPermission({
      type: 'command', tool: 'Bash', reasonCode: PermissionRequestReason.ShellHighRisk,
      details: { grantEligible: true, command: 'curl https://example.org' },
      sessionId: 's1', runId: bg2.task.id, turnOrigin: [{ senderKind: 'orchestrator', sessionId: 's1', runId: bg2.task.id }],
    } as never);
    const otherSentence = i.requestPermission({
      type: 'command', tool: 'Bash', reasonCode: PermissionRequestReason.ShellHighRisk,
      details: { grantEligible: true, command: 'curl https://example.net' },
      sessionId: 's1', runId: 'fg-sent-2', turnOrigin: [{ senderKind: 'user', sessionId: 's1', runId: 'fg-sent-2' }],
    } as never);
    await tick();

    const [r1, r2, r3] = i.listPendingRequests();
    expect(i.handlePermissionResponse(r1.id, 'allow_run')).toBe('delivered');
    await expect(sameScopeFirst).resolves.toMatchObject({ approved: true });
    await expect(sameScopeSibling).resolves.toMatchObject({ approved: true });
    expect(onEvent).toHaveBeenCalledWith({ type: 'permission_request', data: expect.objectContaining({ id: r2.id, resolved: true }) });
    expect(i.listPendingRequests().map((r) => r.id)).toEqual([r3.id]);

    i.drainPendingPermissions();
    await otherSentence;
    center.dispose();
  });
});
