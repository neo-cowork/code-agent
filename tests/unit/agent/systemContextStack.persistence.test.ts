import { homedir } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import {
  createChildRunTraceContext,
  createRunTraceContext,
  withRunTraceContext,
} from '../../../src/host/telemetry/runTraceContext';

const sessionManagerState = vi.hoisted(() => ({
  addMessage: vi.fn(),
  addMessageToSession: vi.fn(),
}));

const ledgerState = vi.hoisted(() => ({
  upsertEvents: vi.fn(),
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => sessionManagerState,
}));

vi.mock('../../../src/host/context/contextEventLedger', () => ({
  getContextEventLedger: () => ledgerState,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../../../src/host/agent/runtime/contextAssembly', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
  MAX_PERSISTENT_SYSTEM_CONTEXT_TOKENS: 8000,
  MAX_PERSISTENT_SYSTEM_CONTEXT_ITEMS: 20,
  MAX_PERSISTENT_SYSTEM_CONTEXT_ITEM_TOKENS: 1000,
  normalizePersistentSystemContextKey: (content: string) => content.trim().replace(/\s+/g, ' '),
}));

import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { createInferenceStream } from '../../../src/host/agent/runtime/contextAssembly/inferenceStream';
import { addAndPersistMessage, STREAM_BREAK_SEGMENT_MARKER } from '../../../src/host/agent/runtime/contextAssembly/systemContextStack';

function makeCtx(sessionId: string): any {
  return {
    runtime: {
      sessionId,
      agentId: 'agent-1',
      messages: [],
    },
    recordContextEventsForMessage: vi.fn(),
  };
}

describe('systemContextStack.addAndPersistMessage', () => {
  beforeEach(() => {
    delete process.env.CODE_AGENT_CLI_MODE;
    sessionManagerState.addMessage.mockReset();
    sessionManagerState.addMessageToSession.mockReset();
    ledgerState.upsertEvents.mockReset();
  });

  it('holds split wake drafts out of deltas, cancellation partials and reconnect snapshots until clean publication', async () => {
    const ctx = makeCtx('wake-stream');
    const onEvent = vi.fn();
    const turn = new TurnState();
    Object.assign(ctx.runtime, { workingDirectory: '/trip', runId: 'wake', control: {}, turn, onEvent });
    ctx.runtime.messages.push({
      role: 'user', content: 'Report',
      metadata: { relayedInput: { source: 'background-wake', taskId: 'trip' } },
    });
    const stream = createInferenceStream(ctx, [], new AbortController());
    const content = '/trip/out.md [Next](!send) [Save](!add) [Task](!ticket)\n\n';
    await stream.streamCallback('/tri');
    await stream.streamCallback({ type: 'text', content: 'p/out.md [Next](!se' });
    await stream.streamCallback({ type: 'text', content: content.slice(content.indexOf('nd)')) });
    await stream.streamCallback({ type: 'reasoning', content });
    const response = await stream.finish({ type: 'text', content });
    stream.settle(true);
    expect(onEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'message_delta' }));
    expect(turn.lastStreamedContent).toBe('');
    expect(stream.onSnapshot).toBeUndefined();
    const reply: Message = { id: 'result', role: 'assistant', timestamp: 1, thinking: content, content: response.content ?? '' };
    await addAndPersistMessage(ctx, reply);
    expect(reply.thinking?.trim()).toBe('out.md Next Save Task');
    expect(reply.content.trim()).toBe('out.md Next Save Task');

    ctx.runtime.messages.push({ role: 'user', content: 'Report' });
    const foreground = createInferenceStream(ctx, [], new AbortController());
    await foreground.streamCallback(content);
    await foreground.finish({ type: 'text', content });
    foreground.settle(true);
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message_delta', data: expect.objectContaining({ path: 'content', text: expect.stringContaining('[Next](!send)') }),
    }));
  });

  it('publishes and saves only the clean wake segment before B2 resumes, retaining a clean partial on error', async () => {
    const ctx = makeCtx('wake-break');
    const onEvent = vi.fn();
    const turn = new TurnState();
    ctx.generateId = () => 'partial';
    Object.assign(ctx.runtime, { workingDirectory: '/trip', control: {}, turn, onEvent });
    ctx.runtime.messages.push({
      role: 'user', content: 'Report',
      metadata: { relayedInput: { source: 'background-wake', taskId: 'trip' } },
    });
    const stream = createInferenceStream(ctx, [], new AbortController());
    await stream.streamCallback('/trip/out.md [Next](!se');
    await stream.streamCallback({ type: 'reconnecting', segment: 'b1', attempt: 1 });
    await stream.streamCallback('nd)');
    await stream.streamCallback({ type: 'reconnecting', segment: 'b2', attempt: 2 });
    await stream.streamCallback({ type: 'stream_break' });
    expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual([
      'stream_reconnecting', 'message_delta', 'stream_reconnecting',
    ]);
    expect(onEvent.mock.calls[1][0].data.text).toBe('out.md Next');
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith('wake-break', expect.objectContaining({
      content: 'out.md Next' + STREAM_BREAK_SEGMENT_MARKER,
    }));
    expect(turn.lastStreamedContent).toBe('');
    await stream.streamCallback('/trip/more.md [Save](!add)');
    stream.settle(false);
    expect(turn.lastStreamedContent).toBe('more.md Save');
    expect(onEvent).toHaveBeenCalledTimes(3);
  });

  it('cleans wake narration around tool calls without rewriting tool arguments or order', async () => {
    const ctx = makeCtx('wake-tools');
    ctx.runtime.workingDirectory = '/trip';
    ctx.runtime.messages.push({
      role: 'user', content: 'Report',
      metadata: { relayedInput: { source: 'background-wake', taskId: 'trip' } },
    });
    const reply: Message = {
      id: 'intermediate', role: 'assistant', timestamp: 1, content: '/trip/out.md [Next](!send)',
      toolCalls: [{ id: 'read', name: 'read_file', arguments: { path: '/trip/out.md' } }],
      contentParts: [
        { type: 'text', text: '/trip/out.md ' },
        { type: 'tool_call', toolCallId: 'read' },
        { type: 'text', text: '[Next](!send)' },
      ],
    };
    await addAndPersistMessage(ctx, reply);
    expect(reply.content).toBe('out.md Next');
    expect(reply.contentParts).toEqual([
      { type: 'text', text: 'out.md ' },
      { type: 'tool_call', toolCallId: 'read' },
      { type: 'text', text: 'Next' },
    ]);
    expect(reply.toolCalls?.[0].arguments.path).toBe('/trip/out.md');
  });

  it('cleans regenerated background wake replies before persistence and leaves later foreground replies alone', async () => {
    const ctx = makeCtx('wake-session');
    ctx.runtime.workingDirectory = '/trip';
    ctx.runtime.messages.push({
      role: 'user', content: '后台任务 行程 已完成，结果摘要：trip-summary.md',
      metadata: { relayedInput: { source: 'background-wake' } },
    });
    const content = `/trip/trip-summary.md ${homedir()}/Documents/x.md [Next](!send)`;
    const reply: Message = {
      id: 'reply', role: 'assistant', timestamp: 123, content, contentParts: [{ type: 'text', text: content }],
    };
    await addAndPersistMessage(ctx, reply);
    const clean = 'trip-summary.md ~/Documents/x.md Next';
    expect(reply.content).toBe(clean);
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith('wake-session', expect.objectContaining({
      content: clean, contentParts: [{ type: 'text', text: clean }],
    }));

    ctx.runtime.messages.push({ role: 'user', content: 'What next?' });
    const ordinary: Message = { id: 'ordinary', role: 'assistant', timestamp: 125, content };
    await addAndPersistMessage(ctx, ordinary);
    expect(ordinary.content).toBe(content);
  });

  it('keeps only the chosen PPT sample compose link clickable in a packaged preview wake', async () => {
    const ctx = makeCtx('ppt-wake-compose');
    ctx.generateId = () => 'ppt-partial';
    const onEvent = vi.fn();
    const turn = new TurnState();
    Object.assign(ctx.runtime, { workingDirectory: '/trip', runId: 'ppt-wake', control: {}, turn, onEvent });
    ctx.runtime.messages.push(
      {
        role: 'user',
        content: '后台任务 样张 已完成',
        metadata: { relayedInput: { source: 'background-wake', taskId: 'ppt-task' }, pptSampleComposeChoice: true },
      },
      {
        id: 'ask',
        role: 'assistant',
        timestamp: 1,
        content: '',
        toolCalls: [{
          id: 'style',
          name: 'AskUserQuestion',
          arguments: { questions: [{ header: '风格', question: '选风格', options: [{ label: 'corporate' }, { label: 'minimal' }, { label: 'bold-editorial' }] }] },
        }],
      },
      {
        id: 'answer',
        role: 'tool',
        timestamp: 2,
        content: '',
        toolResults: [{ toolCallId: 'style', success: true, output: 'User responses:\n[风格]: minimal(推荐)' }],
      },
    );

    const content = '已选定 minimal 风格，/trip/out.md [用 minimal 合成整套 PPT](!send) [用 corporate 合成整套 PPT](!send) [Next](!send)';
    const expected = '已选定 minimal 风格，out.md [用 minimal 合成整套 PPT](!send) 用 corporate 合成整套 PPT Next';
    const stream = createInferenceStream(ctx, [], new AbortController());
    await stream.streamCallback('已选定 minimal 风格，/trip/out.md [用 minimal 合成整套 PPT](!se');
    await stream.streamCallback({ type: 'reconnecting', segment: 'b1', attempt: 1 });
    await stream.streamCallback({ type: 'text', content: 'nd) [用 corporate 合成整套 PPT](!send) [Next](!send)' });
    await stream.streamCallback({ type: 'reconnecting', segment: 'b2', attempt: 2 });
    await stream.streamCallback({ type: 'stream_break' });
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message_delta', data: expect.objectContaining({ path: 'content', text: expected }),
    }));
    const reply: Message = {
      id: 'ppt-choice-reply', role: 'assistant', timestamp: 3, thinking: content, content,
      contentParts: [{ type: 'text', text: content }],
    };
    await addAndPersistMessage(ctx, reply);
    expect(reply.content).toBe(expected);
    expect(reply.contentParts).toEqual([{ type: 'text', text: expected }]);
    expect(reply.thinking).toBe('已选定 minimal 风格，out.md 用 minimal 合成整套 PPT 用 corporate 合成整套 PPT Next');

    // Without pptSampleComposeChoice, even the identical compose link text stays unwrapped.
    const otherCtx = makeCtx('other-wake-compose');
    otherCtx.generateId = () => 'other-partial';
    const otherOnEvent = vi.fn();
    Object.assign(otherCtx.runtime, { workingDirectory: '/trip', runId: 'other-wake', control: {}, turn: new TurnState(), onEvent: otherOnEvent });
    otherCtx.runtime.messages.push({
      role: 'user',
      content: '后台任务 其他 已完成',
      metadata: { relayedInput: { source: 'background-wake', taskId: 'other-task' } },
    });
    const otherStream = createInferenceStream(otherCtx, [], new AbortController());
    await otherStream.streamCallback('[用 minimal 合成整套 PPT](!send)');
    await otherStream.streamCallback({ type: 'reconnecting', segment: 'b1', attempt: 1 });
    await otherStream.streamCallback({ type: 'stream_break' });
    expect(otherOnEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'message_delta', data: expect.objectContaining({ path: 'content', text: '用 minimal 合成整套 PPT' }),
    }));
    const otherReply: Message = { id: 'other-reply', role: 'assistant', timestamp: 4, content: '[用 minimal 合成整套 PPT](!send)' };
    await addAndPersistMessage(otherCtx, otherReply);
    expect(otherReply.content).toBe('用 minimal 合成整套 PPT');
  });

  it('persists to ctx.runtime.sessionId instead of the global current session', async () => {
    const ctx = makeCtx('runtime-session-1');
    const message: Message = {
      id: 'message-1',
      role: 'assistant',
      content: 'hello',
      timestamp: 123,
    };

    await addAndPersistMessage(ctx, message);

    expect(ctx.runtime.messages).toEqual([message]);
    expect(ctx.recordContextEventsForMessage).toHaveBeenCalledWith(message);
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith('runtime-session-1', message);
    expect(sessionManagerState.addMessage).not.toHaveBeenCalled();
  });

  it('marks messages as meta when the run is hidden from user history', async () => {
    const ctx = makeCtx('runtime-session-1');
    ctx.runtime.historyVisibility = 'meta';
    const message: Message = {
      id: 'message-1',
      role: 'assistant',
      content: 'loop reply',
      timestamp: 123,
    };

    await addAndPersistMessage(ctx, message);

    expect(message.isMeta).toBe(true);
    expect(ctx.runtime.messages).toEqual([message]);
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith('runtime-session-1', message);
  });

  describe('converted background Bash that fails (meta run)', () => {
    // 与落库层同口径：按 id 幂等写（重复写 = 更新），回放时只取非 meta 行。
    function makeLedgerCtx() {
      const ledger = new Map<string, Message>();
      const ctx = makeCtx('runtime-session-1');
      ctx.runtime.historyVisibility = 'meta';
      ctx.runtime.persistMessage = async (message: Message) => {
        ledger.set(message.id, { ...message });
      };
      const visibleReplay = () => [...ledger.values()].filter((message) => !message.isMeta);
      return { ctx, visibleReplay };
    }
    const delegatedPrompt: Message = { id: 'delegated-prompt', role: 'user', content: 'run check.sh and report', timestamp: 1 };
    const bashCall: Message = {
      id: 'assistant-bash',
      role: 'assistant',
      content: '',
      timestamp: 2,
      toolCalls: [{ id: 'call-1', name: 'Bash', arguments: { command: './check.sh' } }],
    };

    it('keeps the failed command line visible in the restored replay', async () => {
      const { ctx, visibleReplay } = makeLedgerCtx();
      await addAndPersistMessage(ctx, { ...delegatedPrompt });
      await addAndPersistMessage(ctx, { ...bashCall });
      await addAndPersistMessage(ctx, {
        id: 'tool-result',
        role: 'tool',
        content: '',
        timestamp: 3,
        toolResults: [{ toolCallId: 'call-1', success: false, error: 'exit 3', metadata: { code: 'COMMAND_FAILED', output: 'missing: brief.pdf' } }],
      });

      const visible = visibleReplay();
      expect(visible.map((message) => message.id)).toEqual(['assistant-bash', 'tool-result']);
      expect(visible[0].toolCalls?.[0].arguments).toEqual({ command: './check.sh' });
    });

    it('does not leak the background run narration next to the failed command', async () => {
      const { ctx, visibleReplay } = makeLedgerCtx();
      await addAndPersistMessage(ctx, { ...bashCall, content: 'The blocked call used command substitution; rerunning in plain form.' });
      await addAndPersistMessage(ctx, {
        id: 'tool-result',
        role: 'tool',
        content: '',
        timestamp: 3,
        toolResults: [{ toolCallId: 'call-1', success: false, error: 'exit 3', metadata: { code: 'COMMAND_FAILED', output: 'missing: brief.pdf' } }],
      });

      const visible = visibleReplay();
      expect(visible[0].toolCalls?.[0].arguments).toEqual({ command: './check.sh' });
      expect(JSON.stringify(visible)).not.toContain('rerunning in plain form');
    });

    it('keeps the delegated prompt and a successful probe hidden', async () => {
      const { ctx, visibleReplay } = makeLedgerCtx();
      await addAndPersistMessage(ctx, { ...delegatedPrompt });
      await addAndPersistMessage(ctx, { ...bashCall });
      await addAndPersistMessage(ctx, {
        id: 'tool-result',
        role: 'tool',
        content: '',
        timestamp: 3,
        toolResults: [{ toolCallId: 'call-1', success: true, output: 'ok' }],
      });

      expect(visibleReplay()).toEqual([]);
    });
  });

  it('fills correlation.turnId from runtime turn when ALS has no turnId', async () => {
    const ctx = makeCtx('runtime-session-1');
    ctx.runtime.turn = { currentTurnId: 'turn-from-ctx' };
    const message: Message = {
      id: 'message-assistant-1',
      role: 'assistant',
      content: 'hello',
      timestamp: 123,
    };

    await addAndPersistMessage(ctx, message);

    expect(message.metadata).toMatchObject({
      correlation: { turnId: 'turn-from-ctx' },
    });
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith(
      'runtime-session-1',
      expect.objectContaining({ metadata: message.metadata }),
    );
  });

  it('persists actual turn and trace correlation with tool messages', async () => {
    const ctx = makeCtx('runtime-session-1');
    const message: Message = {
      id: 'message-tool-1',
      role: 'tool',
      content: '[{"toolCallId":"tool-1","success":true}]',
      timestamp: 123,
      toolResults: [{ toolCallId: 'tool-1', success: true }],
    };
    const run = createRunTraceContext({
      runId: 'run-1',
      sessionId: 'runtime-session-1',
      attempt: 1,
      ownerEpoch: 1,
      engine: 'native',
      workspace: '/tmp/context-stack',
      processInstanceId: 'process-1',
    });
    const turn = createChildRunTraceContext(run, { turnId: 'turn-1' });

    await withRunTraceContext(turn, () => addAndPersistMessage(ctx, message));

    expect(message.metadata).toMatchObject({
      correlation: { turnId: 'turn-1', traceId: run.traceId },
    });
    expect(sessionManagerState.addMessageToSession).toHaveBeenCalledWith(
      'runtime-session-1',
      expect.objectContaining({ metadata: message.metadata }),
    );
  });

  // T-016 fail-closed：磁盘满 / DB 锁竞争时不能带着「记录里不存在的消息」继续跑，
  // 否则紧接着 dispatch 的那批工具会留下无从追溯的副作用。
  describe('落库失败时 fail-closed', () => {
    const message = (): Message => ({
      id: 'message-1',
      role: 'assistant',
      content: 'about to call tools',
      timestamp: 123,
    });

    it('两条写入路径都失败时抛，且给的是人话不是堆栈', async () => {
      const ctx = makeCtx('runtime-session-1');
      ctx.runtime.persistMessage = vi.fn().mockRejectedValue(new Error('SQLITE_BUSY'));
      sessionManagerState.addMessageToSession.mockRejectedValue(new Error('ENOSPC: no space left on device'));

      const error = await addAndPersistMessage(ctx, message()).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).name).toBe('MessagePersistenceError');
      expect((error as Error).message).toContain('对话记录写入失败');
      expect((error as Error).message).not.toContain('SQLITE_BUSY');
      expect((error as Error).message).not.toContain('ENOSPC');
      // 两条路径都真的试过了才算「都失败」
      expect(ctx.runtime.persistMessage).toHaveBeenCalledTimes(1);
      expect(sessionManagerState.addMessageToSession).toHaveBeenCalledTimes(1);
    });

    it('只有 callback 失败、降级路径成功时照常返回（现有降级行为不变）', async () => {
      const ctx = makeCtx('runtime-session-1');
      ctx.runtime.persistMessage = vi.fn().mockRejectedValue(new Error('callback down'));
      sessionManagerState.addMessageToSession.mockResolvedValue(undefined);

      await expect(addAndPersistMessage(ctx, message())).resolves.toBeUndefined();
      expect(sessionManagerState.addMessageToSession).toHaveBeenCalledTimes(1);
    });

    it('正常落库时不抛（正例）', async () => {
      const ctx = makeCtx('runtime-session-1');
      ctx.runtime.persistMessage = vi.fn().mockResolvedValue(undefined);

      await expect(addAndPersistMessage(ctx, message())).resolves.toBeUndefined();
      // callback 成功就不该再走降级
      expect(sessionManagerState.addMessageToSession).not.toHaveBeenCalled();
    });

    it('无 callback 且无 sessionId 的运行时不抛——它压根没打算写库，不是故障', async () => {
      const ctx = makeCtx('');

      await expect(addAndPersistMessage(ctx, message())).resolves.toBeUndefined();
      expect(sessionManagerState.addMessageToSession).not.toHaveBeenCalled();
    });
  });
});
