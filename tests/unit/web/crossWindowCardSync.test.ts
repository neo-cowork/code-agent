// ============================================================================
// 同一会话开着两个窗口：一边答了，另一边的 SSE 必须收到收卡事件。
// 生产入口：USER_QUESTION_RESPONSE、installPermissionResponseHandler、
// 团队启动闸门的 approve/reject。窗口 send 走真实 renderer bus，再由与
// webServer 相同的 onRendererPush → broadcastSSE 桥接到两个订阅者。
// ============================================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

const dbState = vi.hoisted(() => ({
  approvals: null as unknown,
  messages: [] as unknown[],
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getPendingApprovalRepo: () => {
      if (!dbState.approvals) throw new Error('database not ready');
      return dbState.approvals;
    },
    getMessages: () => dbState.messages,
    getSession: () => null,
    addMessage: () => {},
    getDurableRunRepository: () => {
      throw new Error('durable run repository unused');
    },
  }),
}));

const injected = vi.hoisted(() => ({ ports: null as unknown }));
vi.mock('../../../src/host/agent/parkedApprovalResume', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/agent/parkedApprovalResume')>();
  return {
    ...actual,
    resumeSurvivingParkedApproval: (
      input: Parameters<typeof actual.resumeSurvivingParkedApproval>[0],
    ) => actual.resumeSurvivingParkedApproval(
      injected.ports ? { ...input, ports: injected.ports as never } : input,
    ),
  };
});

import '../../../src/host/ipc/swarm.ipc';
import { AppWindow, ipcHost, setBrowserWindowInteractionProbe } from '../../../src/host/platform';
import { broadcastToRenderer, onRendererPush } from '../../../src/host/platform/windowBridge';
import {
  __resetSSEReplayBufferForTests,
  broadcastSSE,
  getSSEStreamCursor,
  registerSSEClient,
  replayFromCursor,
  sseClients,
} from '../../../src/web/helpers/sse';
import { installPermissionResponseHandler } from '../../../src/web/webPermissionResponseHandler';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { promptUserInChat } from '../../../src/host/tools/utils/userQuestionPrompt';
import { getSwarmLaunchApprovalGate } from '../../../src/host/agent/swarmLaunchApproval';
import { listLaunchApprovalsBySession } from '../../../src/host/services/sessionAutomation/launchApprovalsBySession';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import type { ParkedApprovalResumePorts } from '../../../src/host/agent/parkedApprovalResume';
import type { Message, UserQuestion, UserQuestionResponse } from '../../../src/shared/contract';
import type { HandlerFn } from '../../../src/host/platform';

type Frame = { channel: string; args: Record<string, unknown> };

const ipcHandlers = new Map<string, HandlerFn>();
const QUESTION: UserQuestion[] = [{
  question: 'Which title do you prefer for this week\'s report?',
  header: 'Title',
  options: [
    { label: 'Weekly recap', description: 'Short' },
    { label: 'This week at a glance', description: 'Glance' },
  ],
}];

function sseClient(): { res: Response; frames: string[] } {
  const frames: string[] = [];
  const res = {
    writableEnded: false,
    destroyed: false,
    write: (chunk: string) => { frames.push(chunk); return true; },
    once: () => {},
    removeListener: () => {},
  } as unknown as Response;
  registerSSEClient(res, true);
  return { res, frames };
}

function parsed(frames: string[]): Frame[] {
  return frames
    .flatMap((frame) => frame.split('\n').filter((line) => line.startsWith('data: ')))
    .map((line) => JSON.parse(line.slice('data: '.length)) as Frame);
}

describe('两个窗口里答一张卡，另一边收到收口', () => {
  let tmpDir: string;
  let db: BetterSqlite3.Database;
  let approvals: PendingApprovalRepository;
  let detachBridge: (() => void) | undefined;

  beforeAll(() => {
    detachBridge = onRendererPush((channel, data) => broadcastSSE(channel, data));
  });

  afterAll(() => {
    detachBridge?.();
    setBrowserWindowInteractionProbe(null);
  });

  beforeEach(() => {
    resetPermissionModeManager();
    setBrowserWindowInteractionProbe(() => true);
    vi.spyOn(AppWindow, 'getAllWindows').mockReturnValue([{
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, payload: unknown) => broadcastToRenderer(channel, payload),
      },
    } as unknown as AppWindow]);
    vi.spyOn(ipcHost, 'handle').mockImplementation((channel, handler) => {
      ipcHandlers.set(channel, handler as HandlerFn);
    });
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cross-window-sync-'));
    db = new Database(path.join(tmpDir, 'code-agent.db'));
    applyTestSessionSchema(db);
    approvals = new PendingApprovalRepository(db);
    getSwarmLaunchApprovalGate().attachPersistence(approvals);
    dbState.approvals = approvals;
    dbState.messages = [];
    injected.ports = null;
    sseClients.clear();
    __resetSSEReplayBufferForTests();
  });

  afterEach(() => {
    getSwarmLaunchApprovalGate().cancelAll('test teardown');
    vi.restoreAllMocks();
    dbState.approvals = null;
    dbState.messages = [];
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    sseClients.clear();
    __resetSSEReplayBufferForTests();
  });

  it('前台提问：窗口 A 经 USER_QUESTION_RESPONSE 作答后，窗口 B 收到 user-question:closed，载荷只有问题 id', async () => {
    const windowB = sseClient();
    const abort = new AbortController();
    const pending = promptUserInChat(QUESTION, { sessionId: 'sess-question', abortSignal: abort.signal });
    try {
      await vi.waitFor(() => {
        expect(parsed(windowB.frames).some((frame) => frame.channel === IPC_CHANNELS.USER_QUESTION_ASK)).toBe(true);
      });
      const asked = parsed(windowB.frames).find((frame) => frame.channel === IPC_CHANNELS.USER_QUESTION_ASK);
      const requestId = asked?.args.id;
      expect(typeof requestId).toBe('string');
      if (typeof requestId !== 'string') throw new Error('question id missing');

      await ipcHandlers.get(IPC_CHANNELS.USER_QUESTION_RESPONSE)!(null, {
        requestId,
        answers: { Title: 'Weekly recap' },
      } satisfies UserQuestionResponse);

      await expect(pending).resolves.toMatchObject({ status: 'answered' });
      const closed = parsed(windowB.frames).filter((frame) => frame.channel === IPC_CHANNELS.USER_QUESTION_CLOSED);
      expect(closed).toHaveLength(1);
      expect(closed[0].args).toEqual({ id: requestId, sessionId: 'sess-question' });
      expect(closed[0].args).not.toHaveProperty('answers');
    } finally {
      abort.abort();
    }
  });

  it('团队启动：窗口 A 批准后窗口 B 收到 swarm:launch:approved；后连上的窗口仍读到当前 pending', async () => {
    const windowB = sseClient();
    const sessionId = 'sess-team-sync';
    const decision = getSwarmLaunchApprovalGate().requestApproval({
      scope: { sessionId, runId: 'run-team-sync', treeId: 'tree-team-sync' },
      tasks: [{ id: 'writer', role: 'coder', task: 'Write the weekly summary', tools: ['Write'], writeAccess: true }],
    });
    await vi.waitFor(() => {
      expect(parsed(windowB.frames).some((frame) => frame.channel === 'swarm:event' && frame.args.type === 'swarm:launch:requested')).toBe(true);
    });
    const requestId = getSwarmLaunchApprovalGate().getPendingRequests()[0]?.id;
    expect(requestId).toBeTruthy();

    const late = sseClient();
    replayFromCursor(late.res, { ...getSSEStreamCursor(), seq: 0 });
    expect(parsed(late.frames).some((frame) => frame.channel === 'swarm:event' && frame.args.type === 'swarm:launch:requested')).toBe(true);
    expect(listLaunchApprovalsBySession(sessionId)).toEqual([
      expect.objectContaining({ id: requestId, sessionId, status: 'pending' }),
    ]);

    const deliver = installPermissionResponseHandler({
      handlers: new Map(),
      pendingDevPermissions: new Map(),
      getCurrentSessionId: () => null,
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    await expect(deliver(requestId!, 'allow', sessionId)).resolves.toMatchObject({
      success: true,
      data: { source: 'team-launch-approval', decision: 'approved' },
    });
    await expect(decision).resolves.toMatchObject({ approved: true });

    const approved = parsed(windowB.frames).filter((frame) => frame.channel === 'swarm:event' && frame.args.type === 'swarm:launch:approved');
    expect(approved).toHaveLength(1);
    expect(approved[0].args.data).toMatchObject({ launchRequest: { id: requestId, status: 'approved' } });
  });

  it('团队启动被拒绝：窗口 B 收到 swarm:launch:rejected', async () => {
    const windowB = sseClient();
    const sessionId = 'sess-team-reject';
    const decision = getSwarmLaunchApprovalGate().requestApproval({
      scope: { sessionId, runId: 'run-team-reject', treeId: 'tree-team-reject' },
      tasks: [{ id: 'writer', role: 'coder', task: 'Write the weekly summary', tools: ['Write'], writeAccess: true }],
    });
    await vi.waitFor(() => {
      expect(parsed(windowB.frames).some((frame) => frame.args.type === 'swarm:launch:requested')).toBe(true);
    });
    const requestId = getSwarmLaunchApprovalGate().getPendingRequests()[0]!.id;
    const deliver = installPermissionResponseHandler({
      handlers: new Map(),
      pendingDevPermissions: new Map(),
      getCurrentSessionId: () => sessionId,
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    await expect(deliver(requestId, 'deny', sessionId)).resolves.toMatchObject({
      success: true,
      data: { source: 'team-launch-approval', decision: 'rejected' },
    });
    await expect(decision).resolves.toMatchObject({ approved: false });
    expect(parsed(windowB.frames).some((frame) => frame.channel === 'swarm:event' && frame.args.type === 'swarm:launch:rejected')).toBe(true);
  });

  it('停车审批恢复执行后，另一窗口收到同 id 的 resolved，且不带 decision', async () => {
    const sessionId = 'sess-parked-resume';
    const requestId = 'appr-parked-resume';
    const toolCallId = 'call-parked-resume';
    const args = { command: 'echo weekly >> progress.md' };
    const survival = computeLedgerArgsSurvival('Bash', args);
    approvals.insert({
      id: requestId,
      kind: 'tool_approval',
      agentId: null,
      agentName: null,
      coordinatorId: sessionId,
      payload: {
        sessionId,
        toolCallId,
        tool: 'Bash',
        type: 'command',
        permissionLevel: 'medium',
        requestedAt: Date.now() - 60_000,
        argsRef: { sessionId, toolCallId },
        argsFingerprint: survival.argsFingerprint,
        ledgerFaithful: true,
      },
      submittedAt: Date.now() - 60_000,
    });
    const messages = [
      { id: 'user-1', role: 'user', content: '补一行周报', timestamp: 1 },
      {
        id: 'assistant-1', role: 'assistant', content: '', timestamp: 2,
        toolCalls: [{ id: toolCallId, name: 'Bash', arguments: args }],
      },
    ] as Message[];
    dbState.messages = messages;
    injected.ports = {
      repo: approvals,
      loadMessages: () => messages,
      resolveWorkingDirectory: () => '/work/report',
      executeTool: async () => ({ success: true, output: 'ok', metadata: { executionStarted: true } }),
      async persistToolMessage(_sessionId: string, message: Message) {
        messages.push(message);
      },
      now: () => Date.now(),
    } satisfies ParkedApprovalResumePorts;

    const windowB = sseClient();
    const deliver = installPermissionResponseHandler({
      handlers: new Map(),
      pendingDevPermissions: new Map(),
      getCurrentSessionId: () => null,
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    await expect(deliver(requestId, 'allow', sessionId)).resolves.toMatchObject({
      success: true,
      data: { requestId, resumed: 'executed' },
    });
    const resolved = parsed(windowB.frames).filter((frame) => frame.channel === IPC_CHANNELS.PERMISSION_SYNC);
    expect(resolved).toHaveLength(1);
    expect(resolved[0].args.request).toMatchObject({ id: requestId, resolved: true });
    expect(resolved[0].args.request).not.toHaveProperty('decision');
  });

  it('停车死行收口后，另一窗口收到同 id 的 resolved', async () => {
    const sessionId = 'sess-parked-dead';
    const requestId = 'appr-parked-dead';
    approvals.insert({
      id: requestId,
      kind: 'tool_approval',
      agentId: null,
      agentName: null,
      coordinatorId: sessionId,
      payload: { sessionId, tool: 'Write' },
      submittedAt: Date.now() - 60_000,
    });
    const windowB = sseClient();
    const deliver = installPermissionResponseHandler({
      handlers: new Map(),
      pendingDevPermissions: new Map(),
      getCurrentSessionId: () => null,
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    await expect(deliver(requestId, 'deny', sessionId)).resolves.toMatchObject({
      success: true,
      data: { requestId, closed: true },
    });
    const resolved = parsed(windowB.frames).filter((frame) => frame.channel === IPC_CHANNELS.PERMISSION_SYNC);
    expect(resolved).toHaveLength(1);
    expect(resolved[0].args.request).toMatchObject({ id: requestId, resolved: true });
    expect(resolved[0].args.request).not.toHaveProperty('decision');
  });
});
