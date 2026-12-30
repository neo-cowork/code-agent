import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { AgentOrchestrator } from '../../../../src/host/agent/agentOrchestrator';
import type { Message } from '../../../../src/shared/contract';
import type { TaskManager } from '../../../../src/host/task/TaskManager';
import { resolveBackgroundRunCompletion } from '../../../../src/host/task/backgroundRunFinish';
import { SessionCommandCenter } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';

const { persist, broadcast } = vi.hoisted(() => ({
  persist: vi.fn(async (_session: string, _message: Message) => undefined),
  broadcast: vi.fn(),
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ addMessageToSession: persist }),
}));
vi.mock('../../../../src/host/task/TaskManager', () => ({
  getTaskManager: () => ({ broadcastPersistedMessage: broadcast }),
}));

const zh = '屏幕上的标记没有显示出来。请在窗口左上方找到「Sign in」，自己点一下。Neo 没有点击，也没有移动鼠标。';
const en = 'The mark did not appear on your screen. Find “Sign in” in the upper left of the window and click it yourself. Neo did not click or move the mouse.';

it.each([
  ['请在屏幕上指给我看该点哪里登录。不要替我点击。', '「Sign in」在左上方。我没有点击。', '', zh],
  ['请指给我看。', '我已经帮你标好了。请看屏幕上的红点。', '备忘录已打开。', zh],
  ['Show me where to sign in.', 'I placed a marker on the button.', 'Notes is open.', en],
])('projects installed-zh3 once through SessionCommandCenter without a wake for %s', async (prompt, account, note, report) => {
  persist.mockClear();
  broadcast.mockClear();
  const root = mkdtempSync(join(tmpdir(), 'neo-mark-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', root);
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  const sessionId = 'screen-mark';

  const messages: Message[] = [
    { id: 'u', role: 'user', content: prompt, timestamp: 1 },
    { id: 'a', role: 'assistant', content: '', timestamp: 2, toolCalls: [
      { id: 'look', name: 'mcp__cua-driver__get_window_state', arguments: {} },
      { id: 'point', name: 'point_on_screen', arguments: {} },
    ] },
    { id: 't', role: 'tool', content: '', timestamp: 3, toolResults: [
      { toolCallId: 'look', success: true, output: 'Sign in' },
      { toolCallId: 'point', success: false, metadata: { code: 'SCREEN_ANNOTATION_UNAVAILABLE' },
        error: 'The mark was not shown. Target (untrusted screen text): "Sign in", upper left of the window.' },
    ] },
    { id: 'f', role: 'assistant', timestamp: 4, content: '__NEO_TASK_OUTCOME__{"status":"done"}\n' + note + '\n' + account },
  ];
  const manager = Object.assign(new EventEmitter(), {
    startBackgroundTask: vi.fn(async () => undefined),
    getSessionState: () => ({ status: 'idle' }), hasActivePrimaryRun: () => false,
  });
  const wakeForegroundBrain = vi.fn(async () => undefined);
  const center = new SessionCommandCenter(manager as unknown as TaskManager, { wakeForegroundBrain });
  try {
    const spawned = await center.spawn({
      sessionId, title: 'Notes', shortName: 'Notes', laneKey: 'notes', submissionKey: 'notes', prompt,
      workspaceScope: createWorkspaceScope(sessionId, [{ sourceId: 'primary', path: root, role: 'primary', access: 'read_write' }]),
      parentTurnId: 'turn-notes',
    });
    if (spawned.outcome === 'requires_choice') throw new Error('Unexpected admission result');
    const taskId = spawned.task.id;
    const completion = resolveBackgroundRunCompletion({ getMessages: () => messages } as AgentOrchestrator, new Set(), undefined);
    manager.emit(completion.type, { type: completion.type, sessionId, data: { taskId, ...completion.data } });
    await vi.waitFor(() => expect(broadcast).toHaveBeenCalled());
    const rows = persist.mock.calls.map(([, row]) => row);
    for (const row of rows) {
      expect(row.content).toContain(report);
      // The separate stop notice carries only the summary.
      if (note && (row.role === 'assistant' || row.id === 'session-task-result-' + taskId)) {
        expect(row.content).toContain(note);
      }
      expect(row.content).not.toMatch(/标好了|红点|placed a marker/iu);
    }
    expect(rows.find(row => row.id === 'session-task-result-' + taskId)?.content).toContain(report);
    expect(rows.filter(row => row.role === 'assistant')).toEqual([
      expect.objectContaining({ id: 'session-task-sensitive-step-' + taskId, content: expect.stringContaining(report) }),
    ]);
    expect(wakeForegroundBrain).not.toHaveBeenCalled();
  } finally {
    center.dispose();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
