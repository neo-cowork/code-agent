import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message } from '../../../src/shared/contract';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import { BACKGROUND_TASK_PREANNOUNCE } from '../../../src/shared/constants/backgroundTaskPreannounce';
import { ConversationRuntime } from '../../../src/host/agent/runtime/conversationRuntime';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import {
  emitCommandCenterToolStart,
  finishCommandCenterPreannounce,
} from '../../../src/host/agent/runtime/contextAssembly/sessionCommandCenterPreannounce';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { languages } from '../../../src/renderer/i18n';
import { projectBackgroundReceipts } from '../../../src/renderer/utils/backgroundReceiptProjection';

const USER_PROMPT = '整理三篇网页成周报';
const PREVIEW = BACKGROUND_TASK_PREANNOUNCE.zh.named.replace('{title}', USER_PROMPT);

function createCancelHarness() {
  const events: AgentEvent[] = [];
  const persisted: Message[] = [];
  const messages: Message[] = [
    { id: 'user-1', role: 'user', content: USER_PROMPT, timestamp: 1 },
  ];
  const ctx = {
    messages,
    turn: new TurnState(),
    control: new ControlState(),
    toolExecutor: { getExecutionTopology: () => 'main' },
    historyVisibility: 'visible',
    workingDirectory: process.cwd(),
    sessionId: 'stopped-preannounce-session',
    persistMessage: vi.fn(async (message: Message) => { persisted.push(message); }),
    onEvent: (event: AgentEvent) => events.push(event),
  } as unknown as RuntimeContext;
  return { ctx, runtime: new ConversationRuntime(ctx), events, persisted, messages };
}

function emitProductionPreview(turn: TurnState): string {
  return emitCommandCenterToolStart({
    toolName: 'delegate_task',
    commandCenterEnabled: true,
    streamedContent: turn.lastStreamedContent,
    existingPreannounce: '',
    userMessage: USER_PROMPT,
    emitPreview: (preview) => turn.appendCommandCenterPreannounce(preview),
    emitToolStart: () => {},
  });
}

function assistantTextContent(projection: ReturnType<typeof projectTurns>): string[] {
  return projection.turns.flatMap((turn) => turn.nodes)
    .filter((node) => node.type === 'assistant_text')
    .map((node) => node.content);
}

describe('stopped turn background delegate preannounce', () => {
  it('case A: cancel after the preview but before delegation persists only the Stop marker', async () => {
    const { ctx, runtime, persisted } = createCancelHarness();
    ctx.turn.beginTurn('turn-before-delegation', 'span-before-delegation');
    ctx.turn.appendStreamedContent('\n\n');
    expect(emitProductionPreview(ctx.turn)).toBe(PREVIEW);

    await runtime.cancel('user');

    const assistant = persisted.find((message) => message.role === 'assistant');
    expect(assistant?.content).toBe('[cancelled]');
    expect(assistant?.metadata?.workbench?.runCancellation).toMatchObject({
      status: 'cancelled',
      reason: 'user_cancelled',
      userMessageId: 'user-1',
    });
    expect(assistant?.metadata?.correlation?.turnId).toBe('turn-before-delegation');
  });

  it('case A with model text: cancel keeps the streamed model text but drops only the preview', async () => {
    const { ctx, runtime, persisted } = createCancelHarness();
    ctx.turn.beginTurn('turn-preview-then-text', 'span-preview-then-text');
    emitProductionPreview(ctx.turn);
    ctx.turn.appendStreamedContent('我先整理网页要点。');

    await runtime.cancel('user');

    const assistant = persisted.find((message) => message.role === 'assistant');
    expect(assistant?.content).toBe('我先整理网页要点。\n\n[cancelled]');
    expect(assistant?.content).not.toContain(PREVIEW);
  });

  it('clears the recorded preview when the inference stream accumulator resets', async () => {
    const { ctx, runtime, persisted } = createCancelHarness();
    ctx.turn.beginTurn('turn-reset-stream', 'span-reset-stream');
    emitProductionPreview(ctx.turn);
    ctx.turn.resetStreamedContent();
    ctx.turn.appendStreamedContent('重新流出的正文。');

    await runtime.cancel('user');

    expect(persisted.find((message) => message.role === 'assistant')?.content).toBe('重新流出的正文。\n\n[cancelled]');
  });

  it('case B: cancel after delegate_task execution leaves the host cancellation output unchanged', async () => {
    const { ctx, runtime, persisted } = createCancelHarness();
    ctx.turn.beginTurn('turn-delegate-executed', 'span-delegate-executed');
    emitProductionPreview(ctx.turn);
    ctx.turn.recordToolUse('delegate_task');

    await runtime.cancel('user');

    const assistant = persisted.find((message) => message.role === 'assistant');
    expect(assistant?.content).toBe(`${PREVIEW}\n\n[cancelled]`);
    expect(assistant?.metadata?.workbench?.runCancellation).toBeUndefined();
  });

  it('case B renderer projection: the existing receipt strip removes the preview after delegation fails', () => {
    const dispatch: Message = {
      id: 'dispatch-1',
      role: 'assistant',
      content: `${PREVIEW}\n我会在这里继续跟进。`,
      timestamp: 2,
      metadata: { backgroundTaskPreannounce: { text: PREVIEW, title: USER_PROMPT, toolCallId: 'delegate-call-1' } },
      toolCalls: [{
        id: 'delegate-call-1',
        name: 'delegate_task',
        arguments: {},
        result: {
          toolCallId: 'delegate-call-1',
          success: true,
          metadata: { sessionTask: { tasks: [{ taskId: 'task-1' }] } },
        },
      }],
    };
    const failedTask: Task = {
      id: 'task-1',
      source: 'session_command_center',
      title: USER_PROMPT,
      status: 'failed',
      failure: { message: 'Interrupted', reason: 'session_command_task_interrupted_by_restart' },
      createdAt: 2,
      updatedAt: 3,
      events: [],
      outputRefs: [],
    };

    const projection = projectBackgroundReceipts(
      projectTurns([{ id: 'user-1', role: 'user', content: USER_PROMPT, timestamp: 1 }, dispatch], 'session', false),
      [failedTask],
      [],
      languages.zh,
    );

    expect(assistantTextContent(projection)).toEqual(['我会在这里继续跟进。']);
  });

  it('case C: normal delegation keeps the preview and produces backgroundTaskPreannounce metadata', async () => {
    const turn = new TurnState();
    const preview = emitProductionPreview(turn);
    const response = await finishCommandCenterPreannounce({
      type: 'tool_use',
      content: '',
      toolCalls: [{ id: 'delegate-call-1', name: 'delegate_task', arguments: { goal: USER_PROMPT } }],
    }, preview, USER_PROMPT, {
      submissionCommandCenterPreannouncePublished: false,
      markSubmissionCommandCenterPreannouncePublished() {},
    }, []);

    expect(response.content).toBe(preview);
    expect(response.backgroundTaskPreannounce).toEqual({
      text: preview,
      title: USER_PROMPT,
      toolCallId: 'delegate-call-1',
    });
    expect(turn.lastStreamedContent).toBe(preview);
  });

  it('item 4 window finding: a saved preannounce before delegate execution still projects the preview', () => {
    const dispatch: Message = {
      id: 'dispatch-window',
      role: 'assistant',
      content: PREVIEW,
      timestamp: 2,
      metadata: { backgroundTaskPreannounce: { text: PREVIEW, title: USER_PROMPT, toolCallId: 'delegate-call-window' } },
      toolCalls: [{ id: 'delegate-call-window', name: 'delegate_task', arguments: {} }],
    };

    const projection = projectBackgroundReceipts(
      projectTurns([{ id: 'user-1', role: 'user', content: USER_PROMPT, timestamp: 1 }, dispatch], 'session', false),
      [],
      [],
      languages.zh,
    );

    expect(assistantTextContent(projection)).toEqual([PREVIEW]);
  });
});
