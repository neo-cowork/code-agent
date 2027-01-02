// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { render as renderClient } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import type { AgentTreeNode } from '../../../src/shared/contract/agentTree';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { languages, type Language } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { mergeSnapshotWithLiveTail } from '../../../src/renderer/stores/sessionSnapshotMerge';
import { projectBackgroundReceipts } from '../../../src/renderer/utils/backgroundReceiptProjection';
import type { Message } from '../../../src/shared/contract';
import { getHeldBackgroundShellCopy } from '../../../src/shared/i18n/heldBackgroundShell';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';

const NOTE = '「百科摘要」：后台任务做到第 3 步（上限 3 步）就用完了步数，还没有得出最终结果。';
const messages: Message[] = [
  { id: 'u', role: 'user', content: '在后台查百度百科', timestamp: 1 },
  { id: 'a', role: 'assistant', content: '好的，我已经安排好了', timestamp: 2 },
  {
    id: 'stop', role: 'system', content: NOTE, timestamp: 3,
    metadata: { backgroundTaskStopped: { taskId: 't1', kind: 'step_cap' } },
  },
];

describe('backgroundTaskStopped after a finished foreground turn', () => {
  it('is its own trailing turn and renders as a plain conclusion row, not italic process noise', () => {
    const turns = projectTurns(messages, 'session', false).turns;
    const last = turns[turns.length - 1];
    expect(last.nodes.map((n) => n.id)).toEqual(['stop']);
    expect(turns.slice(0, -1).flatMap((t) => t.nodes).some((n) => n.id === 'stop')).toBe(false);
    const html = renderToStaticMarkup(<TraceNodeRenderer node={last.nodes[0]} />);
    expect(html).toContain(NOTE);
    expect(html).toContain('data-testid="background-task-stopped-note"');
    expect(html).not.toContain('italic');
  });

  it('keeps a stop note until the transcript has a terminal delegation receipt for that helper', () => {
    const agent: AgentTreeNode = {
      id: 'agent-1', backgroundAgentId: 't1', role: 'explore', background: true, status: 'failed', statusLabel: '',
      failureCode: AgentFailureCode.StepCapReached, children: [], worktreeState: { status: 'none' },
      budgetSummary: {}, evidenceRefs: [], sources: ['subagentContext'],
    };
    const dispatch: Message = {
      id: 'dispatch', role: 'assistant', content: '', timestamp: 2,
      toolCalls: [{
        id: 'spawn', name: 'spawn_agent', arguments: {},
        result: { toolCallId: 'spawn', success: true, metadata: { agentId: agent.id } },
      }],
    };
    const projection = projectTurns([messages[0], dispatch, messages[2]], 'session', false);
    const ids = (nodes: typeof projection) => nodes.turns.flatMap((turn) => turn.nodes.map((node) => node.id));
    expect(ids(projectBackgroundReceipts(projection, [], [{ ...agent, status: 'running' }], languages.zh))).toContain('stop');
    const visible = ids(projectBackgroundReceipts(projection, [], [agent], languages.zh));
    expect(visible).toContain('dispatch-tc-spawn');
    expect(visible).not.toContain('stop');
  });

  it('retracts the preannouncement when the user declines before creation', () => {
    const text = 'I’ll hand this to a background assistant.';
    const dispatch: Message = {
      id: 'request', role: 'assistant', timestamp: 2, content: text + '\nKeep this.',
      metadata: { backgroundTaskPreannounce: { text, toolCallId: 'review' } },
      toolCalls: [{
        id: 'review', name: 'delegate_task', arguments: {},
        result: { toolCallId: 'review', success: true, output: 'receipt',
          metadata: { sessionTask: { outcome: 'declined', shortName: 'Review', tasks: [] } } },
      }],
    };
    const projection = projectBackgroundReceipts(projectTurns([messages[0], dispatch], 'session', false), [], [], languages.en);
    const visible = projection.turns.flatMap(turn => turn.nodes.filter(n => n.type === 'assistant_text').map(n => n.content));
    expect(visible).toEqual(['Keep this.']);

    const echoed = { ...dispatch, content: languages.zh.backgroundPanel.preannounce.generic, metadata: undefined };
    const replay = (message: Message) => projectBackgroundReceipts(
      projectTurns([messages[0], message], 'session', false), [], [], languages.zh,
    ).turns.flatMap(turn => turn.nodes.filter(n => n.type === 'assistant_text').map(n => n.content)).join('');
    expect(replay(echoed)).toBe('');
    expect(replay({ ...echoed, toolCalls: undefined })).toBe(echoed.content);
    expect(replay({ ...echoed, content: 'Keep this.' })).toBe('Keep this.');
  });

  it.each([true, false])('retracts the promise only for the interrupted task (explicit link %s)', (linked) => {
    const text = 'I’ll hand this to a background assistant.';
    const dispatch = (id: string, taskId: string): Message => ({
      id, role: 'assistant', timestamp: 2, content: text + '\nI can keep helping here.',
      metadata: { backgroundTaskPreannounce: { text, ...(linked && { toolCallId: id + '-call' }) } },
      toolCalls: [{
        id: id + '-call', name: 'delegate_task', arguments: {},
        result: { toolCallId: id + '-call', success: true, metadata: { sessionTask: { tasks: [{ taskId }] } } },
      }],
    });
    const before = [messages[0], dispatch('first', 't1'), dispatch('second', 't2')];
    const interrupted: Message = {
      id: 'interrupt', role: 'system', content: 'Interrupted', timestamp: 3,
      metadata: { backgroundTaskInterrupted: { taskId: 't1' } },
    };
    const renderProjection = (entries: Message[]) => {
      const projection = projectBackgroundReceipts(projectTurns(entries, 'session', false), [], [], languages.en);
      return renderToStaticMarkup(<>{projection.turns.flatMap((turn) =>
        turn.nodes.filter((node) => node.type === 'assistant_text' || node.type === 'system')
          .map((node) => <TraceNodeRenderer key={node.id} node={node} />))}</>);
    };
    expect(renderProjection(before).match(/交给后台执行/g)).toHaveLength(2);
    const after = renderProjection([...before, interrupted]);
    expect(after.match(/交给后台执行/g)).toHaveLength(1);
    expect(after).toContain('I can keep helping here.');
    expect(after).toContain(languages.zh.backgroundPanel.interrupted);

    const failedTask: Task = {
      id: 't1', source: 'session_command_center', title: 'Summarize notes', status: 'failed',
      failure: { message: 'Interrupted', reason: 'session_command_task_interrupted_by_restart' },
      createdAt: 2, updatedAt: 3, events: [], outputRefs: [],
    };
    const withReceipt = projectBackgroundReceipts(
      projectTurns([...before, interrupted], 'session', false), [failedTask], [], languages.en,
    );
    expect(withReceipt.turns.flatMap((turn) => turn.nodes.map((node) => node.id))).not.toContain('interrupt');
  });
});

describe('background handoff ended note', () => {
  const marker: Message = {
    id: 'restart', role: 'system', content: 'Interrupted', timestamp: 3,
    metadata: { backgroundTaskInterrupted: { taskId: 't1' } },
  };
  const task = (status: Task['status'], id = 't1', interrupted = false): Task => ({
    id, status, source: 'session_command_center', title: 'Weekly report',
    ...(interrupted ? { failure: { message: 'Interrupted', reason: 'session_command_task_interrupted_by_restart' } } : {}),
    createdAt: 2, updatedAt: 3, events: [], outputRefs: [],
  });
  const delegate = (taskId: string): NonNullable<Message['toolCalls']>[number] => ({
    id: `call-${taskId}`, name: 'delegate_task', arguments: {},
    result: {
      toolCallId: `call-${taskId}`, success: true, metadata: { sessionTask: { tasks: [{ taskId }] } },
    },
  });
  const promise = 'I handed this to a background task and will tell you the result when it finishes.';
  const reply: Message = {
    id: 'reply', role: 'assistant', timestamp: 2, content: promise, toolCalls: [delegate('t1')],
  };
  const testId = 'data-testid="background-handoff-ended-note"';

  function render(entries: Message[], tasks: Task[], language: Language = 'en') {
    const previousLanguage = useAppStore.getState().language;
    useAppStore.setState({ language });
    try {
      const projection = projectBackgroundReceipts(projectTurns(entries, 'session', false), tasks, [], languages[language]);
      const nodes = projection.turns.flatMap((turn) => turn.nodes).filter((node) => node.type === 'assistant_text');
      const view = renderClient(<>{nodes.map((node) => <TraceNodeRenderer key={node.id} node={node} />)}</>);
      const html = view.container.innerHTML;
      view.unmount();
      return html;
    } finally {
      useAppStore.setState({ language: previousLanguage });
    }
  }

  it.each([
    ['zh', '后台任务已中断，结果不会再送达。'],
    ['en', 'The background task was interrupted, so no result will follow.'],
  ] as const)('appends the %s interrupted copy below the unedited reply', (language, interrupted) => {
    const running = [messages[0], reply];
    for (const [html, copy] of [
      [render([...running, marker], [], language), interrupted],
      [render(running, [task('failed', 't1', true)], language), interrupted],
    ]) {
      expect(html.split(testId)).toHaveLength(2);
      expect(html).toContain(copy);
      expect(html.indexOf(promise)).toBeGreaterThanOrEqual(0);
      expect(html.indexOf(promise)).toBeLessThan(html.indexOf(testId));
    }
  });

  it('leaves an ordinary failure without a note because the foreground is still woken with the outcome', () => {
    const html = render([messages[0], reply], [task('failed')]);
    expect(html).toContain(promise);
    expect(html).not.toContain(testId);
  });

  it('leaves the handoff open when a sibling delegate in the same message is not interrupted', () => {
    const combined: Message = { ...reply, toolCalls: [delegate('t1'), delegate('t2')] };
    for (const sibling of [task('running', 't2'), task('completed', 't2'), task('failed', 't2')]) {
      expect(render([messages[0], combined, marker], [sibling])).not.toContain(testId);
    }
  });

  it.each(['completed', 'running', 'cancelled'] as const)('leaves a %s task without a note', (status) => {
    const text = 'I am sending this to the background.';
    const withPreview = { ...reply, content: text + '\n' + promise, metadata: { backgroundTaskPreannounce: { text } } };
    const html = render([messages[0], withPreview], [task(status)]);
    expect(html).toContain(promise);
    expect(html).not.toContain(testId);
  });

  it('renders once under the last text segment when every delegate was interrupted', () => {
    const combined: Message = {
      ...reply,
      toolCalls: [delegate('t1'), delegate('t2')],
      contentParts: [
        { type: 'text', text: 'I have split the work into two tasks.' },
        { type: 'tool_call', toolCallId: 'call-t1' },
        { type: 'text', text: promise },
        { type: 'tool_call', toolCallId: 'call-t2' },
      ],
    };
    const html = render([messages[0], combined, marker], [task('failed', 't2', true)]);
    expect(html.split(testId)).toHaveLength(2);
    expect(html).toContain('The background task was interrupted, so no result will follow.');
    expect(html.indexOf(promise)).toBeGreaterThanOrEqual(0);
    expect(html.indexOf(promise)).toBeLessThan(html.indexOf(testId));
  });

  it('replays the interruption from persisted messages without saving derived metadata', () => {
    const entries = [messages[0], reply, marker];
    const html = render(entries, []);
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain('backgroundHandoffEnded');
    expect(html).toContain(testId);
    expect(render(JSON.parse(serialized), [])).toEqual(html);
  });

  it('does not attach the note to another reply when the calling message has no text', () => {
    const toolOnly = { ...reply, content: '', reasoning: 'Planning' };
    const otherReply: Message = { ...reply, id: 'other', toolCalls: [] };
    expect(render([messages[0], toolOnly, otherReply, marker], [])).not.toContain(testId);
  });

  it('puts the note under the acknowledgement when the dispatch only had a system preview', () => {
    const text = 'I am sending this to the background.';
    const dispatch = {
      ...reply, content: text, metadata: {
        backgroundTaskPreannounce: { text, toolCallId: 'call-t1' },
        correlation: { traceId: 'foreground-run', turnId: 'dispatch-turn' },
      },
    };
    const acknowledgement = {
      ...reply, id: 'acknowledgement', toolCalls: [],
      metadata: { correlation: { traceId: 'foreground-run', turnId: 'reply-turn' } },
    };
    const html = render([messages[0], dispatch, acknowledgement, marker], []);
    expect(html.split(testId)).toHaveLength(2);
    expect(html).not.toContain(text);
    expect(html.indexOf(promise)).toBeGreaterThanOrEqual(0);
    expect(html.indexOf(promise)).toBeLessThan(html.indexOf(testId));
    const unrelated = { ...acknowledgement, metadata: { correlation: { traceId: 'other-run', turnId: 'other-turn' } } };
    expect(render([messages[0], dispatch, unrelated, marker], [])).not.toContain(testId);
  });

  it('shows an interrupted handoff note under the live acknowledgement after merging the snapshot', () => {
    const text = 'I am sending this to the background.';
    const dispatch: Message = {
      ...reply, content: text, metadata: {
        backgroundTaskPreannounce: { text, toolCallId: 'call-t1' },
        correlation: { turnId: 'dispatch-turn', traceId: 'foreground-run' },
      },
    };
    const acknowledgement: Message = {
      ...reply, id: 'acknowledgement', toolCalls: [],
      metadata: { correlation: { turnId: 'reply-turn', traceId: 'foreground-run' } },
    };
    const live: Message[] = [messages[0], ...[dispatch, acknowledgement].map((message, index) => ({
      ...message, id: index === 0 ? 'dispatch-turn' : 'reply-turn',
      metadata: { correlation: { turnId: index === 0 ? 'dispatch-turn' : 'reply-turn' } },
    }))];
    const failed: Task = {
      ...task('failed', 't1', true),
    };
    const snapshot = [messages[0], dispatch, acknowledgement];
    const merged = mergeSnapshotWithLiveTail(snapshot, live);
    const html = render(merged.messages, [failed], 'zh');
    expect(html.split(testId)).toHaveLength(2);
    expect(html).toContain('后台任务已中断，结果不会再送达。');
    expect(html.indexOf(promise)).toBeGreaterThanOrEqual(0);
    expect(html.indexOf(promise)).toBeLessThan(html.indexOf(testId));

    const unrelated = {
      ...acknowledgement,
      metadata: { correlation: { turnId: 'reply-turn', traceId: 'other-run' } },
    };
    expect(render(mergeSnapshotWithLiveTail([messages[0], dispatch, unrelated], live).messages, [failed], 'zh'))
      .not.toContain(testId);
  });
});

describe('cancelled backgroundTaskStopped closing line under a terminal delegation receipt', () => {
  const wrapUp = '抓取 example.org 的 curl 命令被拒绝，未执行，文件也没有生成。';
  const noteTestId = 'data-testid="background-task-stopped-note"';

  function renderNotes(persisted: Message[], tasks: Task[], agents: AgentTreeNode[] = []) {
    const projection = projectBackgroundReceipts(
      projectTurns(persisted, 'session-cancelled', false),
      tasks,
      agents,
      languages.zh,
    );
    const systemNodes = projection.turns.flatMap((turn) => turn.nodes).filter((node) => node.type === 'system' || node.type === 'assistant_text');
    return renderToStaticMarkup(<>{systemNodes.map((node) => <TraceNodeRenderer key={node.id} node={node} />)}</>);
  }

  it('keeps exactly one cancelled stop note with the declined wrap-up across live and reloaded renders', () => {
    const taskId = 'session-work-declined-1';
    const persisted: Message[] = [
      { id: 'u1', role: 'user', content: '用 curl 抓取 https://example.org', timestamp: 1 },
      {
        id: 'dispatch-1', role: 'assistant', content: '我先把这项任务交给后台执行。', timestamp: 2,
        toolCalls: [{
          id: 'call-delegate-1', name: 'delegate_task', arguments: { title: '用 curl 抓取 example.org' },
          result: { toolCallId: 'call-delegate-1', success: true, metadata: { sessionTask: { tasks: [{ taskId }] } } },
        }],
      },
      { id: 'meta-wrapup-1', role: 'assistant', isMeta: true, content: wrapUp, timestamp: 3 },
      {
        id: `background-task-stopped-${taskId}`, role: 'system', isMeta: false, timestamp: 4,
        content: `「用 curl 抓取 example.org」：${wrapUp}`,
        metadata: { backgroundTaskStopped: { taskId, kind: 'cancelled' } },
      },
    ];
    const cancelledTask: Task = {
      id: taskId, source: 'session_command_center', title: '用 curl 抓取 example.org', status: 'cancelled',
      createdAt: 2, updatedAt: 4, events: [], outputRefs: [],
    };

    const firstHtml = renderNotes(persisted, [cancelledTask]);
    expect(firstHtml.split(noteTestId)).toHaveLength(2);
    expect(firstHtml).toContain(`「用 curl 抓取 example.org」：${wrapUp}`);
    expect(firstHtml.split(wrapUp)).toHaveLength(2);

    const reloaded = JSON.parse(JSON.stringify(persisted)) as Message[];
    const secondHtml = renderNotes(reloaded, [cancelledTask]);
    expect(secondHtml).toBe(firstHtml);
  });

  it.each(['cancelled', 'completed', 'failed'] as const)('says below a report that calls the command still running that the time limit has ended it since (%s)', (status) => {
    const taskId = 'session-work-left-1';
    const limit = getHeldBackgroundShellCopy('zh').timeout(30);
    const html = renderNotes([
      { id: 'u1', role: 'user', content: '在后台备份项目文件', timestamp: 1 },
      {
        id: 'dispatch-1', role: 'assistant', content: '我先把这项任务交给后台执行。', timestamp: 2,
        toolCalls: [{
          id: 'call-delegate-1', name: 'delegate_task', arguments: { title: '备份项目文件' },
          result: { toolCallId: 'call-delegate-1', success: true, metadata: { sessionTask: { tasks: [{ taskId }] } } },
        }],
      },
      { id: 'reply-1', role: 'assistant', content: '备份仍在运行中。', timestamp: 3 },
      {
        id: `background-task-stopped-${taskId}-limit`, role: 'system', timestamp: 4, content: `「备份项目文件」：${limit}`,
        metadata: { backgroundTaskStopped: { taskId, kind: status === 'cancelled' ? 'cancelled' : 'error', keepInTranscript: true } },
      },
    ], [{
      id: taskId, source: 'session_command_center', title: '备份项目文件', status,
      createdAt: 2, updatedAt: 4, events: [], outputRefs: [],
    }]);
    expect(html.split(noteTestId)).toHaveLength(2);
    expect(html.indexOf(limit)).toBeGreaterThan(html.indexOf('仍在运行中'));
  });

  it('suppresses the redundant generic cancelled closing line when a terminal receipt exists, and keeps it as fallback without a receipt', () => {
    const taskId = 'session-work-manual-cancel-1';
    const closing = '「周报整理」：这个后台任务已取消。';
    const persisted: Message[] = [
      { id: 'u2', role: 'user', content: '在后台整理周报', timestamp: 1 },
      {
        id: 'dispatch-2', role: 'assistant', content: '已交给后台。', timestamp: 2,
        toolCalls: [{
          id: 'call-delegate-2', name: 'delegate_task', arguments: { title: '周报整理' },
          result: { toolCallId: 'call-delegate-2', success: true, metadata: { sessionTask: { tasks: [{ taskId }] } } },
        }],
      },
      {
        id: `background-task-stopped-${taskId}`, role: 'system', timestamp: 3, content: closing,
        metadata: { backgroundTaskStopped: { taskId, kind: 'cancelled' } },
      },
    ];
    const cancelledTask: Task = {
      id: taskId, source: 'session_command_center', title: '周报整理', status: 'cancelled',
      createdAt: 2, updatedAt: 3, events: [], outputRefs: [],
    };

    const withReceiptHtml = renderNotes(persisted, [cancelledTask]);
    expect(withReceiptHtml).not.toContain(noteTestId);
    expect(withReceiptHtml).not.toContain(closing);

    const withoutReceiptMessages: Message[] = [persisted[0], persisted[2]];
    const fallbackHtml = renderNotes(withoutReceiptMessages, [cancelledTask]);
    expect(fallbackHtml.split(noteTestId)).toHaveLength(2);
    expect(fallbackHtml).toContain(closing);
  });
});
