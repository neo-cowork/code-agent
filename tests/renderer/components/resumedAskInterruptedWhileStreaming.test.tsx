// @vitest-environment jsdom
// 崩溃后续跑：旧 AskUserQuestion 已有清算占位结果，新的提问还在流。
// 生产链：mergeSnapshotWithLiveTail（含水合）→ projectTurns → TurnCard → ToolStepGroup → ToolCallDisplay。
// 不手装终态。消息形状来自 REPRO 场景 B：call_5293ae8bc169438988258fee 的 tool 结果是崩溃占位，
// 续跑的新调用没有结果。续跑消息带一段思考，所以两个提问各成一组（复现里是两行「运行中」）。
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { mergeSnapshotWithLiveTail } from '../../../src/renderer/stores/sessionSnapshotMerge';

const SESSION = 'web-session-aa486884-4339-4612-baef-81cffdccc97b';
const OLD_CALL = 'call_5293ae8bc169438988258fee';
const NEW_CALL = 'call_9e47fb866b1245a697a388f4';
const CRASH_ERROR = 'interrupted: process crashed before a result was recorded; do not assume it ran or succeeded';

function persistedThenLive(): { snapshot: Message[]; live: Message[] } {
  const questions = [{ header: '发布日期', question: '新版本发布日期两份纪要不一致：周一写「12 月 5 日」，周三写「12 月 7 日」。保留哪一天？' }];
  return {
    snapshot: [
      { id: 'user-1', role: 'user', content: 'Merge these two meeting notes into summary.md; if the dates disagree, ask me which one to keep first.', timestamp: 1_000 },
      { id: 'assistant-old', role: 'assistant', content: '', timestamp: 2_000,
        toolCalls: [{ id: OLD_CALL, name: 'AskUserQuestion', arguments: { questions } }] },
      { id: 'tool-old', role: 'tool', content: '', timestamp: 3_000,
        toolResults: [{ toolCallId: OLD_CALL, success: false, error: CRASH_ERROR, duration: 0 }] },
    ],
    live: [
      { id: 'assistant-new', role: 'assistant', content: '', timestamp: 4_000, reasoning: 'dates disagree',
        toolCalls: [{ id: NEW_CALL, name: 'AskUserQuestion', arguments: { questions }, _streaming: true }] },
    ],
  };
}

function renderResumedTurn(language: 'zh' | 'en') {
  useAppStore.setState({
    language,
    disclosureLevel: 'simple',
    isProcessing: true,
    processingSessionIds: new Set([SESSION]),
  });
  useSessionStore.setState({ currentSessionId: SESSION, messages: [] });
  const { snapshot, live } = persistedThenLive();
  const { messages } = mergeSnapshotWithLiveTail(snapshot, live);
  const projection = projectTurns(messages, SESSION, true);
  const turn = projection.turns[projection.turns.length - 1];
  const toolIndexes = turn.nodes.flatMap((node, index) => (node.toolCall ? [index] : []));
  expect(turn.status).toBe('streaming');
  expect(turn.nodes.map(node => node.toolCall?.id).filter(Boolean)).toEqual([OLD_CALL, NEW_CALL]);
  expect(toolIndexes).toHaveLength(2);
  expect(turn.nodes.slice(toolIndexes[0] + 1, toolIndexes[1]).some(node => node.type !== 'tool_call')).toBe(true);
  render(<TurnCard turn={turn} sessionId={SESSION} isActiveTurn isSessionProcessing />);
  const rows = screen.getAllByTestId('tool-call-row-AskUserQuestion');
  expect(rows).toHaveLength(2);
  return { oldRow: rows[0], newRow: rows[1] };
}

describe('resumed streaming turn keeps a crash-closed question interrupted', () => {
  afterEach(() => {
    cleanup();
    useSessionStore.setState({ currentSessionId: null, messages: [], sessions: [] });
    useAppStore.setState({ language: 'zh', isProcessing: false, processingSessionIds: new Set() });
  });

  it('旧提问行和它的状态词是已中断，新提问仍在等待', () => {
    const { oldRow, newRow } = renderResumedTurn('zh');
    expect(oldRow.textContent).not.toContain('正在等待你的回答');
    expect(oldRow.textContent).not.toContain('等待回答');
    expect(oldRow.textContent).toContain('已中断');
    expect(oldRow.textContent).toContain('向你提问');
    expect(screen.getByTestId('interrupt-timeline-step').textContent).toContain('已中断');
    expect(newRow.textContent).toContain('正在等待你的回答');
    expect(screen.getByTestId('tool-group-head-label').textContent).toContain('正在等待你的回答');
  });

  it('the old question row says Interrupted and does not say Waiting for your answer', () => {
    const { oldRow, newRow } = renderResumedTurn('en');
    expect(oldRow.textContent).not.toContain('Waiting for your answer');
    expect(oldRow.textContent).not.toContain('Waiting for answer');
    expect(oldRow.textContent).toContain('Interrupted');
    expect(screen.getByTestId('interrupt-timeline-step').textContent).toContain('Interrupted');
    expect(newRow.textContent).toContain('Waiting for your answer');
  });
});
