// @vitest-environment jsdom
import { DEFAULT_MODELS, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import Database from 'better-sqlite3';
import type { AgentEvent, Message, Session, ToolCall } from '../../../src/shared/contract';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { blobModule } from '../../../src/host/tools/modules/file/blob';
import { appendModule } from '../../../src/host/tools/modules/file/append';
import { useTurnProjection } from '../../../src/renderer/hooks/useTurnProjection';
import { collectMessageFileArtifacts } from '../../../src/renderer/utils/workspaceFileItems';

vi.unmock('better-sqlite3');
const host = vi.hoisted(() => ({
  root: '',
  repo: undefined as unknown as SessionRepository,
  steps: [] as string[],
  file: '',
  completedTools: [] as string[],
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../../src/host/services/infra/logger', () => ({ logger: host.logger, createLogger: () => host.logger }));
vi.mock('../../../src/host/platform', () => ({
  app: { getPath: () => '/tmp' }, AppWindow: { getAllWindows: () => [] }, hasInteractiveUi: () => false,
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase: () => ({ isReady: false }) }));
vi.mock('../../../src/host/task/backgroundTaskSessionContext', () => ({
  getBackgroundTaskSessionContext: () => ({ workingDirectory: host.root, messages: [] }),
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: (id: string, message: Message) => host.repo.addMessage(id, message),
    getMessages: (id: string) => host.repo.getMessages(id),
  }),
}));
vi.mock('../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    constructor(private options: { onEvent(event: AgentEvent): Promise<void> }) {}
    setSessionId = vi.fn();
    setWorkingDirectory = vi.fn();
    setWorkspaceScopeAuthority = vi.fn();
    setMessages = vi.fn();
    messages: Message[] = [];
    getMessages = () => this.messages;
    async sendMessage(prompt: string) {
      this.messages.push({ id: 'prompt', role: 'user', content: prompt, timestamp: Date.now() });
      for (const [index, step] of host.steps.entries()) {
        const tool = step === 'read' ? blobModule : appendModule;
        const args = step === 'read' ? { file_path: host.file, action: 'stat' }
          : { file_path: host.file, content: 'Total,42\n', final: true };
        const call = { id: String(index), name: tool.schema.name, arguments: args };
        await this.options.onEvent({ type: 'tool_call_start', data: call });
        const handler = await tool.createHandler();
        const result = await handler.execute(args, {
          workingDir: host.root, sessionId, agentId: 'worker', abortSignal: new AbortController().signal,
          logger: host.logger, emit: vi.fn(),
        }, async () => ({ allow: true }));
        if (!result.ok) throw new Error(result.error);
        const data = { toolCallId: call.id, success: true, output: result.output, metadata: result.meta };
        await this.options.onEvent({ type: 'tool_call_end', data });
        host.completedTools.push(call.name);
        this.messages.push(
          { id: 'call-' + index, role: 'assistant', content: '', toolCalls: [call], timestamp: Date.now() },
          { id: 'result-' + index, role: 'tool', content: '', toolResults: [data], timestamp: Date.now() },
        );
      }
      if (!host.steps.includes('write')) throw new Error('speech model missing');
      this.messages.push({ id: 'final', role: 'assistant', content: 'Added the total.', timestamp: Date.now() });
    }
  },
}));

const sessionId = 'upload-session';
let db: Database.Database;
let center: SessionCommandCenter;
beforeEach(() => {
  host.root = mkdtempSync(join(tmpdir(), 'bg-blob-'));
  db = new Database(':memory:');
  applySchema(db, host.logger as never);
  applySessionsMigrations(db, host.logger as never);
  host.repo = new SessionRepository(db);
  host.repo.createSession({ id: sessionId, title: 'Upload', workingDirectory: host.root,
    createdAt: 1, updatedAt: 1, status: 'running', modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODELS.chat } } as Session);
  const manager = new TaskManager({ maxConcurrentTasks: 1 });
  manager.initialize({ configService: {} as never, onAgentEvent: vi.fn() });
  center = new SessionCommandCenter(manager, { wakeForegroundBrain: vi.fn(), persistMemberInput: vi.fn() });
});
afterEach(() => {
  center?.dispose();
  db.close();
  rmSync(host.root, { recursive: true, force: true });
});

it.each([
  ['failed Blob read of uploaded audio', ['read'], 'failed'],
  ['in-place append', ['write'], 'completed'],
  ['read before rewrite', ['read', 'write'], 'completed'],
  ['read after rewrite', ['write', 'read'], 'completed'],
] as const)('%s', async (_, steps, status) => {
  host.steps = [...steps];
  host.completedTools = [];
  const written = status === 'completed';
  host.file = join(host.root, written ? 'sales.dat' : 'upload.wav');
  writeFileSync(host.file, written ? 'Sales,42\n' : 'RIFF');
  const prompt = written ? 'Append a total to sales.dat in place.' : 'Transcribe upload.wav locally.';
  const spawned = await center.spawn({
    sessionId, title: prompt, shortName: 'File', laneKey: 'upload', submissionKey: 'upload', prompt,
    workspaceScope: createWorkspaceScope('project', [{ sourceId: 'primary', path: host.root, role: 'primary', access: 'read_write' }]),
    toolCallId: 'delegate',
  });
  if (spawned.outcome === 'requires_choice') throw new Error('Unexpected admission');
  const taskId = spawned.task.id;
  const rowId = 'session-task-result-' + taskId;
  await vi.waitFor(() => expect(host.repo.getMessages(sessionId).some(m => m.id === rowId)).toBe(true));
  const rows = host.repo.getMessages(sessionId);
  const result = rows.find(m => m.id === rowId)?.metadata?.backgroundTaskResult;
  expect(host.completedTools).toEqual(host.steps.map(step => step === 'read' ? 'Blob' : 'Append'));
  expect(result?.status).toBe(status);
  if (written) expect(readFileSync(host.file, 'utf8')).toBe('Sales,42\nTotal,42\n');
  const expected = written ? [host.file] : [];
  expect.soft(result?.artifacts?.map(a => a.path) ?? []).toEqual(expected);
  if (written) expect(result?.artifacts?.[0].sourceTool).toBe('Append');
  const delegate: ToolCall = { id: 'delegate', name: 'delegate_task', arguments: { description: prompt },
    result: { toolCallId: 'delegate', success: true, output: 'accepted', metadata: { sessionTask: { tasks: [{ taskId }] } } } };
  const transcript: Message[] = [
    {
      id: 'user', role: 'user', content: prompt, timestamp: 1,
      attachments: [{
        id: 'attachment', name: basename(host.file), path: host.file, type: 'file',
        category: written ? 'data' : 'audio', mimeType: written ? 'application/octet-stream' : 'audio/wav',
        size: written ? 9 : 4,
      }],
    },
    { id: 'delegate-message', role: 'assistant', content: '', timestamp: 2, toolCalls: [delegate] },
    ...rows,
  ];
  const hook = renderHook(() => useTurnProjection(transcript, sessionId, false));
  const cards = hook.result.current.turns.flatMap(turn => turn.nodes.flatMap(node => node.turnTimeline?.artifactOwnership ?? []));
  expect.soft(cards.map(card => card.path)).toEqual(expected);
  expect.soft(collectMessageFileArtifacts(transcript).map(item => item.path)).toEqual(expected);
  hook.unmount();
});
