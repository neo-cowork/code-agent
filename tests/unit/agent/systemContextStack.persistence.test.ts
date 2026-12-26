import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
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

  describe('one language per wake report: file-link labels', () => {
    // 真跑里出过：用户存了中文回复偏好、这次写明 Reply in English，汇报正文是英文，末尾却是「[打开 trip-summary.md](!open:…)」。
    // 通知里点名链接文字的语言只能降低比例（50 次真跑仍有 1 次），所以落库前再兜一次：正文没有中文时，中文链接文字换成文件名。
    const wakeReply = async (content: string, wake = true) => {
      const dir = mkdtempSync(join(tmpdir(), 'wake-link-label-'));
      try {
        writeFileSync(join(dir, 'trip-summary.md'), '# Trip Summary\n');
        writeFileSync(join(dir, '季度报告.md'), '# 季度报告\n');
        const ctx = makeCtx('wake-link-label');
        ctx.runtime.workingDirectory = dir;
        ctx.runtime.messages.push(wake
          ? { role: 'user', content: '后台任务 Trip Summary 已完成，结果摘要：done', metadata: { relayedInput: { source: 'background-wake' } } }
          : { role: 'user', content: 'Reply in English. Where is the summary?' });
        const reply: Message = { id: 'reply', role: 'assistant', timestamp: 1, content, contentParts: [{ type: 'text', text: content }] };
        await addAndPersistMessage(ctx, reply);
        expect(reply.contentParts).toEqual([{ type: 'text', text: reply.content }]);
        expect(sessionManagerState.addMessageToSession).toHaveBeenLastCalledWith('wake-link-label', expect.objectContaining({ content: reply.content }));
        return reply.content;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    const englishReport = 'Done — `trip-summary.md` is written in the workspace with three bullets.\n\nI read the file back to confirm the content matches.\n\n';

    it('relabels a Chinese file-link label under an English report with the file name', async () => {
      const clean = await wakeReply(`${englishReport}[打开 trip-summary.md](!open:trip-summary.md)`);
      expect(clean).toBe(`${englishReport}[trip-summary.md](!open:trip-summary.md)`);
      expect(clean).not.toMatch(/\p{Script=Han}/u);
    });

    it('relabels a Chinese preview label and a label that carries no file name', async () => {
      expect(await wakeReply(`${englishReport}[打开预览](!preview:trip-summary.md) or [查看文件](!open:trip-summary.md)`))
        .toBe(`${englishReport}[trip-summary.md](!preview:trip-summary.md) or [trip-summary.md](!open:trip-summary.md)`);
    });

    it('keeps a Chinese file name, and only drops the Chinese words around it', async () => {
      expect(await wakeReply(`${englishReport}[季度报告.md](!open:季度报告.md)`)).toBe(`${englishReport}[季度报告.md](!open:季度报告.md)`);
      expect(await wakeReply(`${englishReport}[打开 季度报告.md](!open:季度报告.md)`)).toBe(`${englishReport}[季度报告.md](!open:季度报告.md)`);
    });

    it('leaves Chinese reports, English labels and code untouched', async () => {
      const chinese = '摘要已写好，三条要点确认无误。\n\n[打开 trip-summary.md](!open:trip-summary.md)';
      expect(await wakeReply(chinese)).toBe(chinese);
      const english = `${englishReport}[Open trip-summary.md](!open:trip-summary.md)`;
      expect(await wakeReply(english)).toBe(english);
      const code = `${englishReport}Use \`[打开 trip-summary.md](!open:trip-summary.md)\` as the link form.\n\n\`\`\`md\n[打开 trip-summary.md](!open:trip-summary.md)\n\`\`\``;
      expect(await wakeReply(code)).toBe(code);
    });

    it('does not touch ordinary foreground replies', async () => {
      const content = `${englishReport}[打开 trip-summary.md](!open:trip-summary.md)`;
      expect(await wakeReply(content, false)).toBe(content);
    });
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
