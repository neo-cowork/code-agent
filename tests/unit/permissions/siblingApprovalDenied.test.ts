// @vitest-environment jsdom
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentEvent, PermissionRequest } from '../../../src/shared/contract';
import { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import {
  attachEnvBlockedToolBatchOrigin, executeEnvBlockedToolBatch, withdrawEnvBlockedToolBatch,
} from '../../../src/host/agent/runtime/envBlockedToolBatch';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getDenialRegistry } from '../../../src/host/security/denialRegistry';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { notificationService } from '../../../src/host/services/infra/notificationService';

import { applyPermissionQueueEvent } from '../../../src/renderer/hooks/agent/effects/usePermissionQueueEffects';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { getSessionWaitingDetail } from '../../../src/renderer/utils/sessionNeedsInput';

vi.unmock('better-sqlite3');
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));

const sessionId = 'calendar-wake';
const runId = 'wake-run';
const toolCalls = ['get_status', 'list_calendars'].map(action => ({ id: action, name: 'calendar', arguments: { action } }));
const onEvent = vi.fn((event: AgentEvent) => {
  if (event.type !== 'permission_request') return;
  const state = useAppStore.getState();
  const request = event.data as PermissionRequest;
  applyPermissionQueueEvent({ ...event, sessionId: request.sessionId }, {
    ...state,
    debug: () => {}, getCurrentSessionId: () => sessionId,
    hasPermissionRequest: id => state.pendingPermissionRequest?.id === id
      || Object.values(state.queuedPermissionRequests).some(queue => queue.some(item => item.id === id)),
    getPendingPermissionRequest: () => state.pendingPermissionRequest,
    markSessionUnread: () => {}, now: Date.now, setLastEventAt: () => {},
  });
});
const waiting = () => getSessionWaitingDetail(sessionId, { permissionState: useAppStore.getState() });
let db: Database.Database;
let repo: PendingApprovalRepository;
let host: AgentOrchestrator;
beforeEach(() => {
  useAppStore.setState({
    resolvedPermissionRequests: {}, queuedPermissionRequests: {},
    pendingPermissionRequest: null, pendingPermissionSessionId: null,
  });
  db = new Database(':memory:');
  db.exec(`CREATE TABLE pending_approvals (
    id TEXT PRIMARY KEY, kind TEXT, agent_id TEXT, agent_name TEXT, coordinator_id TEXT,
    payload_json TEXT, status TEXT, submitted_at INTEGER, resolved_at INTEGER, feedback TEXT)`);
  repo = new PendingApprovalRepository(db);
  host = new AgentOrchestrator({
    configService: {
      getSettings: () => ({ permissions: { autoApprove: {} } }),
      isDevModeAutoApproveEnabled: () => false,
    } as never,
    pendingApprovalRepo: repo, hasApprovalUi: () => true, onEvent,
  });
});
afterEach(() => {
  for (const { id } of host.getPendingPermissionRequests()) host.cancelInteractiveToolPermission(id);
  getDenialRegistry().clearAll();
  resetPermissionModeManager();
  vi.clearAllMocks();
  db.close();
});

function firstWake() {
  const modes = getPermissionModeManager();
  modes.markUnattendedSession(sessionId);
  modes.markUnattendedApprovalDegrade(sessionId);
  modes.markFirstWakeSession(sessionId);
}

function ask(action: string, overrides: Partial<PermissionRequest> = {}) {
  const request: Omit<PermissionRequest, 'id' | 'timestamp'> = {
    sessionId, type: 'mcp', tool: 'calendar', parentToolUseId: action,
    details: { action }, forceConfirm: true, ...overrides,
  };
  attachEnvBlockedToolBatchOrigin(request, { runId, toolCallId: action });
  return getDenialRegistry().observeApproval({
    sessionId: request.sessionId, runId: request.runId ?? runId, sourceMessageId: request.sourceMessageId,
    toolName: request.tool, enabled: true, request,
    ask: async () => {
      const result = await host.requestInteractiveToolPermission(request);
      return { ...result, denialSource: result.denialSource };
    },
  });
}
const pending = () => repo.listByKindAndStatus('tool_approval', 'pending').map(row => row.id);
const live = () => host.getPendingPermissionRequests().map(request => request.id);
const resolved = () => onEvent.mock.calls.flatMap(([event]) => {
  if (event.type !== 'permission_request') return [];
  const { id, resolved, decision } = event.data as PermissionRequest;
  return resolved ? [{ type: event.type, id, resolved, decision }] : [];
});

it.each(['parked', 'interactive'])('%s calendar reject closes only the matching sibling', async lane => {
  if (lane === 'parked') firstWake();
  await executeEnvBlockedToolBatch({ runId, toolCalls, execute: async () => {
    const pair = toolCalls.map(call => ask(call.id));
    const [first, sibling] = live();
    expect(pending().sort()).toEqual([first, sibling].sort());
    expect(vi.mocked(notificationService.notifyNeedsInput).mock.calls.length).toBe(lane === 'parked' ? 2 : 0);
    expect(waiting()).toEqual({ kind: 'permission' });
    const [clicked] = host.getPendingPermissionRequests();
    expect(host.handlePermissionResponse(first, 'deny')).toBe('delivered');
    // PermissionCard records exactly the delivered local click.
    useAppStore.getState().recordPermissionDecision(clicked, 'deny', sessionId);
    const history = useAppStore.getState().resolvedPermissionRequests[sessionId];
    expect(history).toMatchObject([{ id: first, decision: 'deny' }]);
    expect(waiting()).toBeUndefined();
    expect(live()).toEqual([]);
    expect(pending()).toEqual([]);
    const answers = await Promise.all(pair);
    expect(answers.map(answer => answer.denialSource)).toEqual(['user', 'goal-sticky-host']);
    expect(repo.getById(first)).toMatchObject({ status: 'rejected', feedback: null });
    const row = db.prepare('SELECT id, status, feedback FROM pending_approvals WHERE id = ?').get(sibling);
    expect(row).toEqual({ id: sibling, status: 'rejected', feedback: 'goal-sticky-host-sibling' });
    expect(resolved()).toEqual([{ type: 'permission_request', id: sibling, resolved: true, decision: undefined }]);
    expect(notificationService.retractNeedsInput).toHaveBeenCalledWith(sibling);
    process.stdout.write('CALENDAR_EVIDENCE ' + JSON.stringify({ lane, first, sibling, row, events: resolved(),
      sidebar: waiting() ?? null, conclusions: history.map(item => item.decision),
      sources: answers.map(({ denialSource }) => ({ denialSource })), pending: pending(), live: live() }) + '\n');
    const tomorrow = ask('next', { runId: 'next-run' });
    expect(live()).toHaveLength(1);
    host.cancelInteractiveToolPermission(live()[0]);
    await tomorrow;
  } });
});

it('native denial withdraws parked batch siblings', async () => {
  firstWake();
  await executeEnvBlockedToolBatch({ runId, toolCalls, execute: async () => {
    const result = ask('list_calendars');
    const [id] = live();
    expect(withdrawEnvBlockedToolBatch({ runId, toolCallId: 'get_status' })).toBe(1);
    expect(live()).toEqual([]);
    expect(pending()).toEqual([]);
    expect(repo.getById(id)).toMatchObject({ status: 'rejected', feedback: 'env-blocked-sibling' });
    expect(resolved()).toEqual([{ type: 'permission_request', id, resolved: true, decision: undefined }]);
    expect(notificationService.retractNeedsInput).toHaveBeenCalledWith(id);
    await expect(result).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });
  } });
});

it('reminders_create rejection leaves calendar_create_event and mail_draft pending', async () => {
  firstWake();
  const tools = ['reminders_create', 'calendar_create_event', 'mail_draft'];
  await executeEnvBlockedToolBatch({ runId, toolCalls: tools.map(id => ({ id })), execute: async () => {
    const asks = tools.map(tool => ask(tool, { tool, type: 'file_write', boundary: { id: 'connector.external_write' } }));
    await vi.waitFor(() => expect(live()).toHaveLength(3));
    const [first, ...others] = host.getPendingPermissionRequests();
    expect(first.tool).toBe(tools[0]);
    expect(host.handlePermissionResponse(first.id, 'deny')).toBe('delivered');
    await asks[0];
    expect(others.map(request => request.tool)).toEqual(tools.slice(1));
    expect(live()).toEqual(others.map(request => request.id));
    expect(pending().sort()).toEqual(live().sort());
    for (const id of live()) host.cancelInteractiveToolPermission(id);
    await Promise.all(asks);
  } });
});

it('isolates foreign runs, messages, sessions and background lanes', async () => {
  await executeEnvBlockedToolBatch({ runId, toolCalls, execute: async () => {
    const first = ask('get_status');
    const rest = [
      ask('list_calendars', { runId: 'foreign' }),
      ask('list_calendars', { sourceMessageId: 'other' }),
      ask('list_calendars', { sessionId: 'other' }),
      ask('list_calendars', { backgroundLane: true }),
      ask('list_calendars', { agentId: 'subagent' }),
    ];
    const [id, ...others] = live();
    expect(others).toHaveLength(rest.length);
    host.handlePermissionResponse(id, 'deny');
    await first;
    expect(live()).toEqual(others);
    for (const other of others) host.cancelInteractiveToolPermission(other);
    await Promise.all(rest);
  } });
});

it('a lost parked answer cannot withdraw another pending request', async () => {
  firstWake();
  await executeEnvBlockedToolBatch({ runId, toolCalls, execute: async () => {
    const pair = toolCalls.map(call => ask(call.id));
    const [first, sibling] = live();
    repo.resolve({ id: first, status: 'approved', feedback: null, resolvedAt: Date.now() });
    expect(host.handlePermissionResponse(first, 'deny')).toBe('unknown_request');
    expect(pending()).toEqual([sibling]);
    expect(live()).toEqual([first, sibling]);
    for (const id of live()) host.cancelInteractiveToolPermission(id);
    await Promise.all(pair);
  } });
});

it.each(['Edit', 'Write'] as const)('keeps independent %s in the same batch answerable after Write denial', async tool => {
  await executeEnvBlockedToolBatch({ runId, toolCalls: [{ id: 'write' }, { id: 'other' }], execute: async () => {
    const first = ask('write', { tool: 'Write', type: 'file_write', details: { filePath: 'a.txt' } });
    const second = ask('other', { tool, type: tool === 'Edit' ? 'file_edit' : 'file_write', details: { filePath: 'b.txt' } });
    const [clicked, other] = live();
    expect(host.handlePermissionResponse(clicked, 'deny')).toBe('delivered');
    await first;
    expect(live()).toEqual([other]);
    expect(pending()).toEqual([other]);
    process.stdout.write('INDEPENDENT_ACTION ' + JSON.stringify({ tool, clicked, other, live: live(), pending: pending() }) + '\n');
    expect(host.handlePermissionResponse(other, 'allow')).toBe('delivered');
    await expect(second).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
    expect(repo.getById(other)?.status).toBe('approved');
  } });
});

it('does not infer a shared batch from missing provenance', async () => {
  const pair = toolCalls.map(call => ask(call.id));
  const [first, other] = live();
  expect(host.handlePermissionResponse(first, 'deny')).toBe('delivered');
  expect(live()).toEqual([other]);
  expect(pending()).toEqual([other]);
  expect(host.handlePermissionResponse(other, 'deny')).toBe('delivered');
  await Promise.all(pair);
});

it('retains cross-tool file effect refusal for a fresh ask after a user denial', async () => {
  const sourceMessageId = 'edit-request';
  const writes = ask('write', { tool: 'Write', type: 'file_write', sourceMessageId });
  expect(host.handlePermissionResponse(live()[0], 'deny')).toBe('delivered');
  await writes;
  const edits = ask('edit', { tool: 'Edit', type: 'file_edit', sourceMessageId });
  await expect(edits).resolves.toMatchObject({ denialSource: 'goal-sticky-host' });
  expect(live()).toEqual([]);
  const reads = ask('read', { tool: 'Bash', type: 'command', details: { command: 'pwd' }, sourceMessageId });
  expect(live()).toHaveLength(1);
  host.cancelInteractiveToolPermission(live()[0]);
  await reads;
});
