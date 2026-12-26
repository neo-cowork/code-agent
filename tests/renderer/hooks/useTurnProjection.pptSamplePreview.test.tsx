// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { pptComposedReplyId } from '../../../src/shared/constants/sessionCommandCenter';
import { hydrateToolCallResults } from '../../../src/renderer/utils/messageHydration';
import { showPptSamples } from '../../../src/host/services/commandCenter/pptSample';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';

// Message shapes saved by a real run of the packaged PPT preview (chat model, background worker, wake reply).
const taskId = 'session-work-1798164540064-zptm3k';
const shortName = '风格样张';
const themes = ['corporate', 'minimal', 'bold-editorial'];
const files = themes.map((theme) => `/work/Q3 report/slides-65b6bff4b082/theme-samples/${theme}.png`);
const images = themes.map((theme, i) => `![${theme}](<${files[i]}>)`).join('\n\n');
const workerReport = `三种风格的第 2 页样张如下，供你挑选：\n\n${images}\n\n三种风格分别是：商务风、极简风、杂志编辑风。选定风格后告诉我，即可生成完整 8 页 PPTX。`;
const wakeReply = `三种风格的第 2 页样张如下（同一页内容，只有视觉风格不同）：\n\n${images}\n\n三者的差别：corporate 是浅色底配深蓝主色；minimal 是纯白底；bold-editorial 是深色底配琥珀色强调。`;

const dispatch: Message[] = [
  { id: 'request', role: 'user', content: '先给我看 3 种不同风格的样张图', timestamp: 1 },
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
  { id: 'started', role: 'assistant', content: '样张生成已在后台进行中。', timestamp: 4 },
];

function taskResult(pptSamples?: string[]): Message {
  return {
    id: `session-task-result-${taskId}`, role: 'system', timestamp: 10,
    content: `[任务结果] ${shortName}｜已完成｜${workerReport}`,
    metadata: {
      backgroundTaskResult: {
        source: 'agent-result', taskId, shortName, status: 'completed', summary: workerReport,
        ...(pptSamples ? { pptSamples } : {}),
        artifacts: files.map((path, i) => ({
          artifactId: `sample-${i}`, kind: 'image' as const, role: 'deliverable' as const, sourceTool: 'Bash',
          label: `${themes[i]}.png`, path, mimeType: 'image/png',
        })),
      },
    },
  };
}

const wakePrompt: Message = {
  id: 'wake', role: 'user', isMeta: true, content: `后台任务 ${shortName} 已完成，结果摘要：${workerReport}`, timestamp: 11,
  metadata: { relayedInput: { source: 'background-wake', taskId }, pptSamples: files },
};
const reply: Message = {
  id: 'reply', role: 'assistant', content: wakeReply, timestamp: 12,
  toolCalls: [{ id: 'style', name: 'AskUserQuestion', arguments: { questions: [{ question: '请选择 PPT 风格', options: themes.map((label) => ({ label })) }] } }],
};
const choice: Message[] = [
  { id: 'answer', role: 'tool', content: '', timestamp: 13, toolResults: [{ toolCallId: 'style', success: true, output: 'User responses:\n[风格]: minimal' }] },
  { id: 'chosen', role: 'assistant', content: '已选 minimal 极简风。\n\n[用 minimal 合成整套 PPT](!send)', timestamp: 14 },
];

function project(messages: Message[]) {
  const { turns } = projectTurns(hydrateToolCallResults(messages), 'session-1', false);
  const nodes = turns.flatMap((turn) => turn.nodes);
  const texts = nodes.filter((node) => node.type === 'assistant_text');
  return {
    turns,
    withSamples: texts.filter((node) => files.some((file) => node.content.includes(file))).map((node) => node.id),
    textAsks: texts.filter((node) => node.content.includes('选定风格后告诉我')).map((node) => node.id),
    questions: nodes.filter((node) => node.toolCall?.name === 'AskUserQuestion').length,
    fileCards: nodes.flatMap((node) => node.turnTimeline?.artifactOwnership ?? []).map((item) => item.label),
  };
}

const copyId = `session-task-result-${taskId}-artifact-ownership-completion`;

describe('projectTurns · packaged PPT sample preview', () => {
  afterEach(() => {
    cleanup();
    useAppStore.setState({ disclosureLevel: 'standard', language: 'zh' });
  });

  it('keeps the samples visible in a folded turn that the host handed to the background itself', async () => {
    useAppStore.setState({ disclosureLevel: 'standard', language: 'en' });
    // No delegate_task receipt: the bounced command is all the turn has.
    const handedOff: Message[] = [
      dispatch[0],
      { id: 'bounced', role: 'assistant', content: '', timestamp: 2, toolCalls: [{ id: 'bash', name: 'Bash', arguments: { command: 'node theme-samples.mjs' } }] },
      {
        id: 'sealed', role: 'tool', content: '', timestamp: 3,
        toolResults: [{
          toolCallId: 'bash', success: false, error: 'HANDED_OFF_TO_BACKGROUND', duration: 0,
          metadata: { skipped: true, bounced: true, code: 'HANDED_OFF_TO_BACKGROUND', handoffTaskToolCallId: 'host-handoff:turn', pptSampleStage: 'preview' },
        }],
      },
      dispatch[3],
    ];
    const { turns, withSamples, questions } = project([...handedOff, taskResult(files), wakePrompt, reply, ...choice]);
    expect(withSamples).toHaveLength(1);
    expect(questions).toBe(1);
    const { container } = render(<TurnCard turn={turns[0]} defaultExpanded={false} />);
    const samples = () => [...container.querySelectorAll('img')].filter((img) => themes.includes(img.alt));
    await waitFor(() => expect(samples().map((img) => img.alt)).toEqual(themes), { timeout: 5_000 });
    expect(new Set(samples().map((img) => img.closest('[data-trace-node-type="assistant_text"]'))).size).toBe(1);
  });

  it.each(['simple', 'standard'] as const)('keeps the samples in one message when a reopened session folds the turn (%s)', async (disclosureLevel) => {
    useAppStore.setState({ disclosureLevel, language: 'zh' });
    const { turns } = project([...dispatch, taskResult(files), wakePrompt, reply, ...choice]);
    const { container } = render(<TurnCard turn={turns[0]} defaultExpanded={false} />);
    const sampleMessages = () => [...container.querySelectorAll('[data-trace-node-type="assistant_text"]')]
      .filter((node) => themes.every((theme) => node.querySelector(`img[alt="${theme}"]`)));
    const fold = screen.getByRole('button', { name: /用时/ });

    expect(fold.getAttribute('aria-expanded')).toBe('false');
    // Markdown renders after its lazy chunk loads.
    await waitFor(() => expect(sampleMessages()).toHaveLength(1), { timeout: 5_000 });
    expect(container.textContent).not.toContain('样张生成已在后台进行中');
    expect(container.textContent).toContain('已选 minimal 极简风');
    fireEvent.click(fold);
    expect(sampleMessages()).toHaveLength(1);
    expect(container.textContent).toContain('样张生成已在后台进行中');
  });

  it.each([
    ['while the style question is open', []],
    ['after the style is chosen', choice],
  ])('shows the samples and the style question once %s', (_when, after) => {
    const { withSamples, textAsks, questions, fileCards } = project([...dispatch, taskResult(files), wakePrompt, reply, ...after]);

    expect(withSamples).toHaveLength(1);
    expect(withSamples[0]).toContain('reply');
    expect(textAsks).toEqual([]);
    expect(questions).toBe(1);
    expect(fileCards).toEqual(['corporate.png', 'minimal.png', 'bold-editorial.png']);
  });

  it.each([
    ['no text', ''],
    ['text but no images', 'The style samples are ready. Pick the one you like.'],
    ['two of the three images', images.replace(`![corporate](<${files[0]}>)`, '')],
  ])('shows one message with three samples and one question, live and reopened folded, when the model asked with %s', async (_what, content) => {
    useAppStore.setState({ disclosureLevel: 'standard', language: 'en' });
    const asked: Message = {
      ...reply, content, contentParts: [...(content ? [{ type: 'text' as const, text: content }] : []), { type: 'tool_call', toolCallId: 'style' }],
    };
    // The host step every wake reply passes before it is saved and sent to the chat.
    showPptSamples([...dispatch, wakePrompt], asked);

    const live = project([...dispatch, taskResult(files), wakePrompt, asked]);
    expect(live.withSamples).toHaveLength(1);
    expect(live.withSamples[0]).toContain('reply');
    expect(live.textAsks).toEqual([]);
    expect(live.questions).toBe(1);

    const saved = JSON.parse(JSON.stringify([...dispatch, taskResult(files), wakePrompt, asked, ...choice])) as Message[];
    const { turns, questions } = project(saved);
    expect(questions).toBe(1);
    const { container } = render(<TurnCard turn={turns[0]} defaultExpanded={false} />);
    // Inline samples only; the file cards below the reply have their own thumbnails.
    const samples = () => [...container.querySelectorAll('img')].filter((img) => themes.includes(img.alt));
    await waitFor(() => expect(samples().map((img) => img.alt)).toEqual(themes), { timeout: 5_000 });
    expect(new Set(samples().map((img) => img.closest('[data-trace-node-type="assistant_text"]'))).size).toBe(1);
  });

  it('keeps the file cards with the reply when the user wrote something in between', () => {
    const followUp: Message = { id: 'follow-up', role: 'user', content: '好的', timestamp: 5 };
    const { turns, withSamples } = project([...dispatch, followUp, taskResult(files), wakePrompt, reply]);

    expect(withSamples).toHaveLength(1);
    const cardTurn = turns.find((turn) => turn.nodes.some((node) => node.turnTimeline?.artifactOwnership));
    expect(cardTurn?.nodes.some((node) => node.id === withSamples[0])).toBe(true);
  });

  it.each([
    ['the foreground never replied', []],
    ['the reply left a sample out', [{ ...reply, content: wakeReply.replace(files[1], '') }]],
  ])('keeps the task report visible when %s', (_when, replies) => {
    expect(project([...dispatch, taskResult(files), wakePrompt, ...replies]).withSamples).toContain(copyId);
  });

  it.each([
    ['the link alone', '[PPTX](</work/Q3 report/deck.pptx>)'],
    ['a link without angle brackets', '[PPTX](/work/Q3 report/deck.pptx)'],
    ['a report in its own words', 'Your full 8-slide deck is built.\n\n[PPTX](</work/Q3 report/deck.pptx>)\n\n- 8 slides: cover, summary, revenue'],
  ])('shows the delivered deck link once when the helper reported %s', (_what, summary) => {
    const delivered = taskResult();
    Object.assign(delivered.metadata!.backgroundTaskResult!, { summary, artifacts: [{ artifactId: 'deck', kind: 'file', role: 'deliverable', sourceTool: 'Bash', label: 'deck.pptx', path: '/work/Q3 report/deck.pptx' }] });
    const report: Message = { id: pptComposedReplyId(taskId), role: 'assistant', timestamp: 12, content: 'The 8-slide deck is ready in the minimal style.\n\n[PPTX](</work/Q3 report/deck.pptx>)' };
    const { turns } = project([...dispatch, delivered, report]);
    const links = turns.flatMap((turn) => turn.nodes).filter((node) => node.type === 'assistant_text' && node.content.includes('[PPTX]'));
    expect(links.map((node) => node.content)).toEqual([report.content]);
    // The reply about another task does not stand in for this one's report.
    const other = project([...dispatch, delivered, { ...report, id: pptComposedReplyId('another-task'), content: 'Ready.' }]);
    expect(other.turns.flatMap((turn) => turn.nodes).some((node) => node.type === 'assistant_text' && node.content === summary)).toBe(true);
  });

  it('does not take an earlier message with the same samples for the reply of a new preview', () => {
    const { withSamples } = project([...dispatch, { ...reply, timestamp: 5, toolCalls: undefined }, taskResult(files), wakePrompt]);
    expect(withSamples).toContain(copyId);
  });

  it('keeps the completion copy of an ordinary background task that produced images', () => {
    const { withSamples, fileCards } = project([...dispatch, taskResult(), wakePrompt, reply]);
    expect(withSamples).toHaveLength(2);
    expect(withSamples).toContain(copyId);
    expect(fileCards).toHaveLength(3);
  });
});
