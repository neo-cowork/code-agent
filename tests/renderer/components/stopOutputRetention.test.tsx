// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { Message, StreamRecoverySnapshot } from '../../../src/shared/contract';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { mergeStreamSnapshotIntoMessages } from '../../../src/renderer/utils/streamRecoveryMessage';
import { mergeSnapshotWithLiveTail } from '../../../src/renderer/stores/sessionSnapshotMerge';
import { outcomeWordsZh } from '../../../src/renderer/i18n/outcomeWords';
import { BACKGROUND_TASK_PREANNOUNCE } from '../../../src/shared/constants/backgroundTaskPreannounce';
import { turnDiffZh } from '../../../src/renderer/i18n/turnDiff';

const user: Message = { id: 'u', role: 'user', content: '抓四个页面做汇总', timestamp: 1 };
const sentence = '我先把四个页面依次抓下来，再逐页总结。';
const cancelled = outcomeWordsZh.outcomeWords['cancelled-by-user'].timeline.label;
const preannounce = BACKGROUND_TASK_PREANNOUNCE.zh.generic;
const cancelledPlaceholder = '[no result: this tool call was cancelled before a result was recorded; do not assume it ran or succeeded]';
const editedOneFile = turnDiffZh.filesEdited.one.replace('{count}', '1');
afterEach(cleanup);

function writeStatusNoteMessage(): Message {
  return {
    id: 'write',
    role: 'assistant',
    content: '',
    timestamp: 2,
    metadata: { correlation: { turnId: 't' } },
    toolCalls: [{
      id: 'w',
      name: 'Write',
      arguments: { file_path: '/work/status-note.md', content: '18 of 24 workflows passed.\n' },
      result: { toolCallId: 'w', success: true, output: 'Created file: /work/status-note.md' },
    }],
  };
}

function listDirectoryMessage(): Message {
  return {
    id: 'listing',
    role: 'assistant',
    timestamp: 2,
    content: '',
    metadata: { correlation: { turnId: 't' } },
    toolCalls: [{
      id: 'list',
      name: 'ListDirectory',
      arguments: { path: '.' },
      result: { toolCallId: 'list', success: true, output: '项目周报.md\n\nnextOffset: null' },
    }],
  };
}

function sealedDispatchMessages(prefix: Message[], stopProse?: string): Message[] {
  const correlation = { turnId: 't' };
  const stopBody = stopProse ? `${stopProse}\n\n[cancelled]` : `${preannounce}\n\n[cancelled]`;
  return [
    ...prefix,
    {
      id: 'sealed',
      role: 'assistant',
      content: preannounce,
      timestamp: 3,
      metadata: { correlation, backgroundTaskPreannounce: { text: preannounce, toolCallId: 'call' } },
      toolCalls: [{
        id: 'call',
        name: 'delegate_task',
        arguments: { title: '周报摘要' },
        result: { toolCallId: 'call', success: false, error: cancelledPlaceholder },
      }],
    },
    {
      id: 'stop',
      role: 'assistant',
      content: stopBody,
      timestamp: 4,
      metadata: { correlation },
    },
  ];
}

function assertSingleCancelledDispatchNoActiveHandoff() {
  const rows = screen.getAllByTestId('tool-call-row-delegate_task');
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent).toContain(cancelled);
  expect(document.body.textContent).not.toContain('正在派出后台任务');
  expect(document.body.textContent).not.toContain('Starting a background task');
  expect(document.body.textContent).not.toContain(preannounce);
  expect(document.body.textContent).not.toContain('[cancelled]');
}

function snapshot(name: string, content: string): StreamRecoverySnapshot {
  return {
    sessionId: 's', turnId: 't', content, reasoning: '', timestamp: 3,
    toolCalls: [{ id: 'call', name, arguments: name === 'delegate_task' ? '{"title":"网页摘要"}' : '' }],
    estimatedTokens: 0, isFinal: false, streamStatus: 'incomplete', stableForExecution: false,
    incompleteToolCallIds: ['call'], interruptionReason: 'user',
  };
}

function stopped(messages: Message[], recovery: StreamRecoverySnapshot, live: boolean) {
  const row: Message = {
    id: 'db', role: 'assistant', timestamp: 4,
    content: recovery.content + (recovery.content ? '\n\n' : '') + '[cancelled]',
    metadata: { correlation: { turnId: recovery.turnId } },
  };
  const loaded = mergeStreamSnapshotIntoMessages([...messages, row], recovery);
  const draft: Message = {
    ...row, id: recovery.turnId,
    toolCalls: recovery.toolCalls.map(({ id, name }) => ({ id, name, arguments: {}, _streaming: true })),
  };
  const source = live ? mergeSnapshotWithLiveTail(loaded, [...messages, draft]).messages : loaded;
  render(<TurnCard turn={projectTurns(source, 's', false).turns[0]} sessionId="s" isLastTurn />);
}

it.each([true, false])('keeps one sentence beside cancelled Bash after Stop (live=%s)', async (live) => {
  await act(async () => stopped([user], snapshot('Bash', '\n\n' + sentence + '\n\n'), live));
  expect(document.body.textContent?.split(sentence)).toHaveLength(2);
  expect(document.body.textContent).not.toContain('[cancelled]');
  expect(screen.getByTestId('tool-call-row-Bash').textContent).toContain(cancelled);
});

it.each([true, false])('keeps cancelled delegate_task outside folded ListDirectory (live=%s)', async (live) => {
  await act(async () => stopped([user, {
    id: 'listing', role: 'assistant', timestamp: 2, content: '',
    toolCalls: [{ id: 'list', name: 'ListDirectory', arguments: { path: '.' },
      result: { toolCallId: 'list', success: true, output: '(empty page)\n\nnextOffset: null' } }],
  }], snapshot('delegate_task', ''), live));
  const row = screen.getByTestId('tool-call-row-delegate_task');
  expect(row.textContent).toContain(cancelled);
  expect(row.textContent).not.toContain('未成功');
  if (!live) expect(row.textContent).toContain('网页摘要');
  expect(screen.queryByTestId('tool-call-row-ListDirectory')).toBeNull();
  const group = screen.getByTestId('tool-group-head-label');
  expect(group.textContent).toContain('查看了当前工作目录');
  expect(group.closest('button')?.getAttribute('aria-expanded')).toBe('false');
  expect(group.closest('button')?.parentElement?.contains(row)).toBe(false);
});

it('does not replay a sealed handoff preview in the Stop partial', () => {
  const text = '我先把这项任务交给后台执行，完成后回到这里交付结果。';
  const correlation = { turnId: 't' };
  const { turns } = projectTurns([user, {
    id: 'sealed', role: 'assistant', content: text, timestamp: 2,
    metadata: { correlation, backgroundTaskPreannounce: { text, toolCallId: 'call' } },
    toolCalls: [{ id: 'call', name: 'delegate_task', arguments: {} }],
  }, {
    id: 'stop', role: 'assistant', content: '\n\n\n' + text + '\n\n[cancelled]', timestamp: 3,
    metadata: { correlation },
  }], 's', false);
  expect(turns[0].nodes.filter(n => n.type === 'assistant_text').map(n => n.messageId)).toEqual(['sealed']);
});

it('restores the cancelled dispatch from parallel sealed calls and retracts the promised delivery', async () => {
  const text = '我先把这项任务交给后台执行，完成后回到这里交付结果。';
  const correlation = { turnId: 't' };
  const error = '[no result: this tool call was cancelled before a result was recorded; do not assume it ran or succeeded]';
  const messages: Message[] = [user, {
    id: 'sealed', role: 'assistant', content: text, timestamp: 2,
    metadata: { correlation, backgroundTaskPreannounce: { text, toolCallId: 'call' } },
    contentParts: [{ type: 'text', text }, { type: 'tool_call', toolCallId: 'list' }, { type: 'tool_call', toolCallId: 'call' }],
    toolCalls: [
      { id: 'list', name: 'ListDirectory', arguments: { path: '.' }, result: { toolCallId: 'list', success: false, error } },
      { id: 'call', name: 'delegate_task', arguments: { title: '网页摘要' }, result: { toolCallId: 'call', success: false, error } },
    ],
  }, {
    id: 'stop', role: 'assistant', content: '\n\n\n' + text + '\n\n[cancelled]', timestamp: 3,
    metadata: { correlation },
  }];
  await act(async () => { render(<TurnCard turn={projectTurns(messages, 's', false).turns[0]} isLastTurn />); });
  expect(screen.getByTestId('tool-call-row-delegate_task').textContent).toContain(cancelled);
  expect(document.body.textContent).not.toContain(text);
});

// 12-15 审查：派发行的取消标记曾让整轮被当成断流，同轮已写成的文件没有改动卡，也没有撤销入口。
it('keeps the file change card when only the dispatch was stopped, and keeps reasoning on the retracted preview', async () => {
  const text = '我先把这项任务交给后台执行，完成后回到这里交付结果。';
  const correlation = { turnId: 't' };
  const error = '[no result: this tool call was cancelled before a result was recorded; do not assume it ran or succeeded]';
  const messages: Message[] = [user, {
    id: 'write', role: 'assistant', content: '', timestamp: 2, metadata: { correlation },
    toolCalls: [{ id: 'w', name: 'Write', arguments: { file_path: '/work/周报.md', content: '本周完成三项\n' },
      result: { toolCallId: 'w', success: true, output: 'Created file: /work/周报.md' } }],
  }, {
    id: 'sealed', role: 'assistant', content: text, reasoning: '先写周报再派后台', timestamp: 3,
    metadata: { correlation, backgroundTaskPreannounce: { text, toolCallId: 'call' } },
    toolCalls: [{ id: 'call', name: 'delegate_task', arguments: { title: '网页摘要' }, result: { toolCallId: 'call', success: false, error } }],
  }, {
    id: 'stop', role: 'assistant', content: text + '\n\n[cancelled]', timestamp: 4, metadata: { correlation },
  }];
  const turn = projectTurns(messages, 's', false).turns[0];
  expect(turn.nodes.some(n => n.reasoning === '先写周报再派后台')).toBe(true);
  await act(async () => { render(<TurnCard turn={turn} sessionId="s" isLastTurn />); });
  expect(screen.getByTestId('tool-call-row-delegate_task').textContent).toContain(cancelled);
  expect(document.body.textContent).toContain('周报.md');
  expect(document.body.textContent).not.toContain(text);
});

it.each([true, false])('keeps the second call when Stop interrupts a parallel listing and dispatch (live=%s)', async (live) => {
  const recovery = snapshot('delegate_task', '\n\n\n');
  recovery.toolCalls.unshift({ id: 'list', name: 'ListDirectory', arguments: '{"path":"."}' });
  recovery.incompleteToolCallIds.unshift('list');
  await act(async () => stopped([user], recovery, live));
  expect(screen.getByTestId('tool-call-row-delegate_task').textContent).toContain(cancelled);
  expect(screen.getByTestId('tool-call-row-ListDirectory').textContent).toContain(cancelled);
});

it.each([true, false])('direct delegate recovery keeps one cancelled row and no active handoff copy (live=%s)', async (live) => {
  await act(async () => stopped([user], snapshot('delegate_task', ''), live));
  assertSingleCancelledDispatchNoActiveHandoff();
});

it('direct delegate sealed keeps one cancelled row and retracts the delivery promise', async () => {
  const turn = projectTurns(sealedDispatchMessages([user]), 's', false).turns[0];
  await act(async () => { render(<TurnCard turn={turn} sessionId="s" isLastTurn />); });
  assertSingleCancelledDispatchNoActiveHandoff();
});

it.each([true, false])('inspect-then-delegate recovery keeps Stop prose and one cancelled row (live=%s)', async (live) => {
  const prose = '已确认项目周报存在，接下来转入后台总结。';
  await act(async () => stopped([user, listDirectoryMessage()], snapshot('delegate_task', prose), live));
  assertSingleCancelledDispatchNoActiveHandoff();
  expect(document.body.textContent?.split(prose)).toHaveLength(2);
});

it('inspect-then-delegate sealed keeps Stop prose, retracts preannounce, and shows one cancelled row', async () => {
  const prose = '已确认项目周报存在，接下来转入后台总结。';
  const turn = projectTurns(sealedDispatchMessages([user, listDirectoryMessage()], prose), 's', false).turns[0];
  await act(async () => { render(<TurnCard turn={turn} sessionId="s" isLastTurn />); });
  assertSingleCancelledDispatchNoActiveHandoff();
  expect(document.body.textContent?.split(prose)).toHaveLength(2);
});

it.each([true, false])('write-then-delegate recovery keeps status-note.md file change card and one cancelled row (live=%s)', async (live) => {
  await act(async () => stopped([user, writeStatusNoteMessage()], snapshot('delegate_task', ''), live));
  assertSingleCancelledDispatchNoActiveHandoff();
  expect(document.body.textContent).toContain(editedOneFile);
  expect(document.body.textContent).toContain('status-note.md');
  expect(document.body.textContent).toContain('+1');
  expect(document.body.textContent).toContain(turnDiffZh.undo);
});

it('write-then-delegate sealed keeps status-note.md file change card and one cancelled row', async () => {
  const turn = projectTurns(sealedDispatchMessages([user, writeStatusNoteMessage()]), 's', false).turns[0];
  await act(async () => { render(<TurnCard turn={turn} sessionId="s" isLastTurn />); });
  assertSingleCancelledDispatchNoActiveHandoff();
  expect(document.body.textContent).toContain(editedOneFile);
  expect(document.body.textContent).toContain('status-note.md');
  expect(document.body.textContent).toContain('+1');
  expect(document.body.textContent).toContain(turnDiffZh.undo);
});

it.each(['app-restart', 'stream-break'] as const)(
  'keeps file change card hidden on non-user stream interruption (%s)',
  async (reason) => {
    const recovery: StreamRecoverySnapshot = {
      ...snapshot('delegate_task', ''),
      interruptionReason: reason,
    };
    const loaded = mergeStreamSnapshotIntoMessages([user, writeStatusNoteMessage()], recovery);
    const turn = projectTurns(loaded, 's', false).turns[0];
    await act(async () => { render(<TurnCard turn={turn} sessionId="s" isLastTurn />); });
    expect(document.body.textContent).not.toContain(editedOneFile);
    expect(document.body.textContent).not.toContain('status-note.md');
  },
);

it.each([true, false])('keeps the completed change card beside a stopped streaming dispatch (live=%s)', async (live) => {
  await act(async () => stopped([user, {
    id: 'write', role: 'assistant', content: '', timestamp: 2, metadata: { correlation: { turnId: 'previous' } },
    toolCalls: [{ id: 'w', name: 'Write', arguments: { file_path: 'status-note.md', content: '18 of 24 workflows passed.' },
      result: { toolCallId: 'w', success: true, output: 'Created file: status-note.md' } }],
  }], snapshot('delegate_task', ''), live));
  expect(screen.getByTestId('tool-call-row-delegate_task').textContent).toContain(cancelled);
  expect(screen.getByText('status-note.md')).toBeTruthy();
  expect(screen.getByText('撤销')).toBeTruthy();
});

it.each([true, false])('keeps inspection facts without an active handoff after Stop (live=%s)', async (live) => {
  const fact = 'Report is here (659B).';
  const preview = 'Handing the summary to a background task now.';
  await act(async () => stopped([user], snapshot('delegate_task', fact + ' ' + preview), live));
  expect(screen.getByTestId('tool-call-row-delegate_task').textContent).toContain(cancelled);
  expect(document.body.textContent).toContain(fact);
  expect(document.body.textContent).not.toContain(preview);
});

it('only retracts the trailing handoff for a matching cancelled dispatch', async () => {
  const fact = '周报在这里。';
  const handoff = '我正在把摘要交给后台处理。';
  await act(async () => stopped([user], snapshot('delegate_task', fact + handoff), false));
  expect(document.body.textContent).toContain(fact);
  expect(document.body.textContent).not.toContain(handoff);
  cleanup();
  await act(async () => stopped([user], snapshot('Bash', fact + handoff), false));
  expect(document.body.textContent).toContain(fact + handoff);
});

it('shows the live direct dispatch cancelled before snapshot reload and retracts only its promise', async () => {
  const promise = 'I’ll work on this task in the background and bring the result back here when it’s done.';
  const correlation = { turnId: 'draft' };
  const messages: Message[] = [user, {
    id: 'draft', role: 'assistant', content: promise + '\n\n', timestamp: 2, metadata: { correlation },
    toolCalls: [{ id: 'live', name: 'delegate_task', arguments: {}, _streaming: true }],
  }, {
    id: 'stop', role: 'assistant', content: '[cancelled]', timestamp: 3, metadata: { correlation },
  }];
  await act(async () => { render(<TurnCard turn={projectTurns(messages, 's', false).turns[0]} isLastTurn />); });
  expect(screen.getByTestId('tool-call-row-delegate_task').textContent).toContain(cancelled);
  expect(document.body.textContent).not.toContain(promise);
  const unrelated = projectTurns([...messages.slice(0, 2), {
    ...messages[2], metadata: { correlation: { turnId: 'other' } },
  }], 's', false).turns[0];
  expect(unrelated.nodes.some(n => n.content.trim() === promise)).toBe(true);
  expect(unrelated.nodes.find(n => n.toolCall?.id === 'live')?.metadata?.streamInterruptionReason).toBeUndefined();
});
