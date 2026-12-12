import express from 'express';
import http from 'node:http';
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';
import type { Message } from '../../../src/shared/contract';
import type { RunCancelReason } from '../../../src/host/runtime/runContext';
import { ConversationRuntime } from '../../../src/host/agent/runtime/conversationRuntime';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { saveStreamSnapshot, loadStreamSnapshot } from '../../../src/host/session/streamSnapshot';
import { AgentRunController } from '../../../src/web/routes/agentRunController';
import { setDaemonQuitIntent } from '../../../src/host/services/daemon/quitIntent';
import { registerAgentCancelRoute } from '../../../src/web/routes/registerAgentCancelRoute';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

async function setup(text = 'Weekly summary so far', snapshotText = text, beforePersist?: () => Promise<void>) {
  const workspace = mkdtempSync(path.join(tmpdir(), 'neo-disconnect-'));
  dirs.push(workspace);
  const registry = new RunRegistry();
  const handle = registry.start({ sessionId: 'session-1', runId: 'run-1', workspace });
  const { context } = handle;
  const control = new ControlState();
  const messages: Message[] = [];
  const file = path.join(workspace, 'messages.json');
  const runtime = new ConversationRuntime({
    workingDirectory: workspace, sessionId: context.sessionId, runId: context.runId, control, messages,
    turn: TurnState.forTest({ currentTurnId: 'turn-1', lastStreamedContent: text }),
    toolExecutor: {},
    onEvent: vi.fn(),
    persistMessage: async () => {
      await beforePersist?.();
      writeFileSync(file, JSON.stringify(messages));
    },
  } as unknown as RuntimeContext);
  const cancel = vi.fn(async (reason?: RunCancelReason) => {
    await runtime.cancel(reason);
    registry.unregister(context.runId, handle);
  });
  await handle.attach({ cancel });
  saveStreamSnapshot({ content: snapshotText, reasoning: 'Planning the reply', toolCalls: [], estimatedTokens: 1, timestamp: Date.now(), isFinal: false }, {
    workingDir: workspace, sessionId: context.sessionId, runId: context.runId, turnId: 'turn-1',
  });
  setDaemonQuitIntent('stop');
  const controller = new AgentRunController({
    res: { destroyed: true, writableEnded: false } as Response,
    runId: context.runId, sessionId: context.sessionId, runHandle: handle,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    tryGetSessionManager: async () => null,
  });
  return { registry, control, cancel, controller,
    hasPersistedInterruption: () => existsSync(file),
    persisted: () => JSON.parse(readFileSync(file, 'utf8')) as Message[],
    snapshot: () => loadStreamSnapshot({ workingDir: workspace, sessionId: context.sessionId }),
  };
}

describe('SSE disconnect through the production controller and real run handle/runtime', () => {
  it.each(['Weekly summary so far', ''])('keeps the runtime and snapshot active, including tool-only streams (%j)', async (text) => {
    const state = await setup(text);
    state.controller.cancelForDisconnect();
    await Promise.resolve();
    expect(state.cancel).not.toHaveBeenCalled();
    expect(state.control.isCancelled).toBe(false);
    expect(state.control.cancelReason).toBeUndefined();
    expect(state.controller.detached).toBe(true);
    expect(state.snapshot()).toMatchObject({ content: text, isFinal: false });
    expect(state.snapshot()?.interruptionReason).toBeUndefined();
    expect(state.hasPersistedInterruption()).toBe(false);
    state.controller.destroy();
  });

  it.each(['Weekly summary so far', ''])('POST /api/cancel updates an empty stale snapshot before persisting stopped text (%j)', async (text) => {
    const persistenceStarted = Promise.withResolvers<void>();
    const allowPersistence = Promise.withResolvers<void>();
    const state = await setup(text, '', () => {
      persistenceStarted.resolve();
      return allowPersistence.promise;
    });
    const app = express();
    app.use(express.json());
    const router = express.Router();
    registerAgentCancelRoute(router, state.registry);
    app.use('/api', router);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const addr = server.address() as { port: number };
      const response = fetch(`http://127.0.0.1:${addr.port}/api/cancel`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId: 'run-1' }),
      });
      await Promise.race([persistenceStarted.promise, response.then(() => { throw new Error('Stop returned before persistence'); })]);
      expect(state.snapshot()).toMatchObject({
        runId: 'run-1', turnId: 'turn-1', interruptionReason: 'user', content: text,
      });
      expect(state.hasPersistedInterruption()).toBe(false);
      allowPersistence.resolve();
      const res = await response;
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ message: 'Cancelled', runId: 'run-1', sessionId: 'session-1' });
      expect(state.cancel).toHaveBeenCalledExactlyOnceWith('user');
      expect(state.control.cancelReason).toBe('user');
      expect(state.snapshot()?.interruptionReason).toBe('user');
      expect(state.persisted()[0].content).toBe(text ? `${text}\n\n[cancelled]` : '[cancelled]');
      expect(state.persisted()[0].content).not.toContain('连接中断');
    } finally {
      allowPersistence.resolve();
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
      state.controller.destroy();
    }
  });
});
