// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Message } from '../../../src/shared/contract/message';
import { hydrateToolCallResults } from '../../../src/renderer/utils/messageHydration';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';

const dispatchMessage: Message = {
  id: 'voice-dispatch',
  role: 'user',
  content: '创建 12.md',
  timestamp: 1_000,
  metadata: { voiceDispatch: { title: '创建文件', workItemId: 'voice-work-1' } },
};

function resultMessage(withArtifacts = true): Message {
  return {
    id: 'voice-result',
    role: 'system',
    content: '[任务结果] 创建文件｜completed｜已完成',
    timestamp: 2_000,
    metadata: {
      source: 'voice',
      backgroundTaskResult: {
        source: 'agent-result',
        taskId: 'voice-work-1',
        shortName: '创建文件',
        status: 'completed',
        summary: '已完成',
        ...(withArtifacts ? {
          artifacts: [{
            artifactId: 'artifact-12-md',
            kind: 'document',
            role: 'deliverable',
            sourceTool: 'Write',
            label: '12.md',
            path: '/repo/12.md',
            sha256: 'a'.repeat(64),
          }],
        } : {}),
      },
      voiceWorkSettled: { workItemId: 'voice-work-1', title: '创建文件', outcome: 'done' },
    },
  };
}

describe('语音派单产物投影', () => {
  afterEach(() => cleanup());

  it('把结果消息的文件产物交给现有 FileArtifactCard 渲染为可点文件卡', () => {
    const projection = projectTurns([dispatchMessage, resultMessage()], 'session-1', false);
    const artifactNode = projection.turns
      .flatMap((turn) => turn.nodes)
      .find((node) => node.id === 'voice-result-artifact-ownership');

    expect(artifactNode?.turnTimeline?.artifactOwnership).toEqual([
      expect.objectContaining({ kind: 'file', label: '12.md', path: '/repo/12.md' }),
    ]);
    render(<TraceNodeRenderer node={artifactNode!} sessionId="session-1" />);
    const filename = screen.getByText('12.md');
    expect(filename.closest('[role="button"]')).toBeTruthy();
  });

  it('把唯一产物卡移到后续完成播报下，不在原任务卡重复渲染', () => {
    const messages: Message[] = [
      dispatchMessage,
      {
        id: 'voice-user-followup',
        role: 'user',
        content: '好的',
        timestamp: 1_500,
        metadata: { source: 'voice' },
      },
      resultMessage(),
      {
        id: 'voice-completion',
        role: 'assistant',
        content: '文件已经创建好了。',
        timestamp: 3_000,
        metadata: { source: 'voice' },
      },
    ];
    const projection = projectTurns(messages, 'session-1', false);
    const dispatchTurn = projection.turns.find((turn) => (
      turn.nodes.some((node) => node.metadata?.voiceDispatch)
    ));
    const completionTurn = projection.turns.find((turn) => (
      turn.nodes.some((node) => node.id === 'voice-completion-text')
    ));

    expect(dispatchTurn?.nodes.some((node) => node.id === 'voice-result-artifact-ownership')).toBe(false);
    expect(completionTurn?.nodes.filter((node) => node.id === 'voice-result-artifact-ownership')).toHaveLength(1);

    render(<TurnCard turn={completionTurn!} sessionId="session-1" />);
    const completion = screen.getByText('文件已经创建好了。');
    const card = screen.getByRole('button', { name: '打开文件预览: 12.md' });
    expect(completion.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByText('12.md')).toHaveLength(1);
  });

  it('终态字幕被 host 去重时，用任务结果真摘要补唯一完成锚点', () => {
    const hiddenConclusion: Message = {
      id: 'hidden-conclusion',
      role: 'assistant',
      content: '文件已经创建好了。',
      timestamp: 1_900,
      isMeta: true,
    };
    const projection = projectTurns([dispatchMessage, hiddenConclusion, resultMessage()], 'session-1', false);
    const dispatchTurn = projection.turns.find((turn) => (
      turn.nodes.some((node) => node.metadata?.voiceDispatch)
    ));

    render(<TurnCard turn={dispatchTurn!} sessionId="session-1" />);
    const completion = screen.getByText('已完成');
    const card = screen.getByRole('button', { name: '打开文件预览: 12.md' });
    expect(completion.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByText('已完成')).toHaveLength(1);
    expect(screen.getAllByText('12.md')).toHaveLength(1);
  });

  it.each([
    {
      name: '中文',
      answer: '周报已写入 summary.md，三个要点：\n\n1. 回归测试已通过 18/24 项。\n2. 还有六项待补测，补完前不能算测试收口。\n3. 上线前要先补完测试，并确认回滚说明。',
      summary: '周报已写入 summary.md，三个要点： 1.回归测试已通过 18/24 项。 2.…剩下的在屏幕上。',
      lastPoint: /并确认回滚说明/,
    },
    {
      name: 'English',
      answer: 'summary.md is saved. Three points:\n\n1. 18 of 24 regression checks passed.\n2. Six checks remain.\n3. Finish testing and confirm the rollback guidance before rollout.',
      summary: 'summary.md is saved. Three points: 1.18 of 24 regression checks passed. 2.…剩下的在屏幕上。',
      lastPoint: /confirm the rollback guidance before rollout/,
    },
  ])('$name 长答复只被口播截断，聊天里仍显示全文', ({ answer, summary, lastPoint }) => {
    const conclusion: Message = { id: 'full-answer', role: 'assistant', content: answer, timestamp: 1_900 };
    const result = resultMessage();
    Object.assign(result.metadata!.backgroundTaskResult!, { summary, conclusionMessageId: 'full-answer' });
    const projection = projectTurns([dispatchMessage, conclusion, result], 'session-1', false);
    const nodes = projection.turns.flatMap((turn) => turn.nodes);

    expect(nodes.filter((node) => node.id === 'voice-result-artifact-ownership')).toHaveLength(1);
    render(<TurnCard turn={projection.turns.find((turn) => (
      turn.nodes.some((node) => node.metadata?.voiceDispatch)
    ))!} sessionId="session-1" />);
    expect(screen.getByText(lastPoint)).toBeTruthy();
    expect(screen.queryByText(/剩下的在屏幕上/)).toBeNull();
    expect(screen.getAllByText('12.md')).toHaveLength(1);
  });

  it('纯问答结果不投影空产物卡', () => {
    const projection = projectTurns([dispatchMessage, resultMessage(false)], 'session-1', false);
    expect(projection.turns.flatMap((turn) => turn.nodes)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'voice-result-artifact-ownership' })]),
    );
  });
});

describe('background task completion source', () => {
  afterEach(cleanup);

  function renderCompletion(messages: Message[]) {
    const { turns } = projectTurns(hydrateToolCallResults(messages), 'session-1', false);
    const nodes = turns.flatMap((turn) => turn.nodes);
    const completions = nodes.filter((node) => node.id.endsWith('-artifact-ownership-completion'));
    expect(completions).toHaveLength(1);
    render(<TraceNodeRenderer node={completions[0]} sessionId="session-1" />);
    return completions[0];
  }

  it('renders a delegated text summary without a voice badge', () => {
    const taskId = 'session-work-1';
    const shortName = 'Weekly Summary';
    const summary = 'Saved weekly-summary.md';
    const completion = renderCompletion([
      { id: 'request', role: 'user', content: 'Summarize the meeting notes', timestamp: 1 },
      {
        id: 'dispatch', role: 'assistant', content: '', timestamp: 2,
        toolCalls: [{ id: 'call-1', name: 'delegate_task', arguments: { title: shortName } }],
      },
      {
        id: 'receipt', role: 'tool', content: '', timestamp: 3,
        toolResults: [{
          toolCallId: 'call-1', success: true, output: 'Started',
          metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId, shortName, status: 'running' }] } },
        }],
      },
      {
        id: 'result', role: 'system', content: '[任务结果] Weekly Summary｜已完成｜Saved weekly-summary.md', timestamp: 4,
        metadata: {
          backgroundTaskResult: {
            source: 'agent-result', taskId, shortName, status: 'completed', summary,
            artifacts: [{
              artifactId: 'summary', kind: 'text', role: 'deliverable', sourceTool: 'Write',
              label: 'weekly-summary.md', path: '/repo/weekly-summary.md',
            }],
          },
        },
      },
    ]);

    expect(completion.content).toBe(summary);
    expect(screen.queryByTestId('voice-source-badge')).toBeNull();
    expect(completion.metadata?.source).toBeUndefined();
  });

  it('renders exactly one voice badge for a voice work completion', () => {
    const completion = renderCompletion([dispatchMessage, resultMessage()]);
    expect(completion.metadata?.source).toBe('voice');
    expect(screen.getAllByTestId('voice-source-badge')).toHaveLength(1);
  });
});
