// @vitest-environment jsdom
// FB-2336：后台任务结束后的隐藏汇报轮里，模型先试了这一轮工具面以外的命令（host 封口并标 backgroundWake），
// 随即用只读查看核对成品并给出答案——「有一条命令没有执行」整行不再出现（连折叠行也没有）。
// 没有后续成功查看、没有答案、不是汇报轮、或任务真没做完时，照旧可见。
// 消息按落库形状（assistant.toolCalls + 独立 tool 消息）经生产 hydrateToolCallResults → useTurnProjection → TurnCard。
import React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, renderHook } from '@testing-library/react';
import type { Message, ToolResult } from '../../../src/shared/contract';
import type { TraceNode } from '../../../src/shared/contract/trace';
import { useTurnProjection } from '../../../src/renderer/hooks/useTurnProjection';
import { hydrateToolCallResults } from '../../../src/renderer/utils/messageHydration';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

const SESSION = 'wake-bounce-session';
const SKIPPED_COPY = /有一条命令没有执行|条命令没有执行|条未执行|A command did not run|commands did not run|not run/;
const DENIAL_GUIDANCE = '未执行的动作请遵守以下五条回复规则，使用用户正在使用的语言：……';
const DENIAL_USER_MESSAGE = '命令没有运行，相关内容没有改动。我可以先帮你查看要处理的内容，或交给后台任务，操作前会先问你。';
const ANSWER = '两份成品都在「成品」文件夹里：季度销售分析_管理层汇报.pptx（10 页）和 产品季度复盘会议_会议纪要.docx。';

type Step =
  | { kind: 'bounce'; flagged: boolean; batchSkippedRead?: boolean }
  | { kind: 'read'; tool: 'ListDirectory' | 'Read'; ok: boolean }
  | { kind: 'answer'; text: string }
  | { kind: 'wakeInput'; status: '完成' | '失败' };

let seq = 0;
function call(name: string, args: Record<string, unknown>, result: Omit<ToolResult, 'toolCallId'>, at: number): Message[] {
  const id = `call-${++seq}`;
  return [
    { id: `a-${id}`, role: 'assistant', content: '', timestamp: at, toolCalls: [{ id, name, arguments: args }] },
    { id: `t-${id}`, role: 'tool', content: '', timestamp: at + 1, toolResults: [{ toolCallId: id, ...result }] },
  ];
}

function steps(list: Step[], start: number): Message[] {
  return list.flatMap((step, index): Message[] => {
    const at = start + index * 10;
    if (step.kind === 'wakeInput') {
      return [{
        id: `wake-in-${at}`, role: 'user', isMeta: true, timestamp: at,
        content: `后台任务 演示稿和纪要 已${step.status}，结果摘要：两份文件已保存到 成品/。`,
        metadata: { relayedInput: { source: 'background-wake', taskId: 'task-1', title: '演示稿和纪要' } },
      }];
    }
    if (step.kind === 'answer') return [{ id: `answer-${at}`, role: 'assistant', content: step.text, timestamp: at }];
    if (step.kind === 'read') {
      const args = step.tool === 'ListDirectory' ? { path: '成品' } : { file_path: '成品/产品季度复盘会议_会议纪要.md' };
      return call(step.tool, args, step.ok
        ? { success: true, output: '季度销售分析_管理层汇报.pptx\n产品季度复盘会议_会议纪要.docx', duration: 3 }
        : { success: false, error: 'File not found: 成品/产品季度复盘会议_会议纪要.md', duration: 3 }, at);
    }
    const meta = (code: string) => ({ skipped: true, bounced: true, code, ...(step.flagged ? { backgroundWake: true } : {}) });
    const id = `call-${++seq}`;
    const sibling = `call-${++seq}`;
    return [
      {
        id: `a-${id}`, role: 'assistant', content: '', timestamp: at,
        toolCalls: [
          { id, name: 'Bash', arguments: { command: 'ls -la 成品/', description: '确认成品目录下的文件' } },
          ...(step.batchSkippedRead ? [{ id: sibling, name: 'ListDirectory', arguments: { path: '成品' } }] : []),
        ],
      },
      {
        id: `t-${id}`, role: 'tool', content: '', timestamp: at + 1,
        toolResults: [
          { toolCallId: id, success: false, error: DENIAL_GUIDANCE, userMessage: DENIAL_USER_MESSAGE, duration: 0, metadata: meta('TOOL_DISABLED_FOR_RUN') },
          ...(step.batchSkippedRead ? [{ toolCallId: sibling, success: false, error: DENIAL_GUIDANCE, userMessage: DENIAL_USER_MESSAGE, duration: 0, metadata: meta('TOOL_BATCH_SKIPPED') }] : []),
        ],
      },
    ];
  });
}

/** 用户把两件事交给后台：delegate_task 被接受，回一句已交接；之后落 [任务结果] 行。 */
function handoffTurn(status: 'completed' | 'failed'): Message[] {
  return [
    { id: 'u1', role: 'user', content: '把 季度销售.xlsx 做成 10 页管理层演示稿，再把 会议逐字稿.txt 整理成会议纪要，放到 成品 文件夹，交给后台做', timestamp: 100 },
    ...call('delegate_task', { title: '演示稿和纪要', prompt: '生成演示稿与会议纪要' },
      { success: true, output: '已交给后台任务', duration: 5, metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'task-1' }] } } }, 110),
    { id: 'ack', role: 'assistant', content: '已交给后台处理，做完会在这里告诉你。', timestamp: 130 },
    {
      id: 'result-task-1', role: 'system', timestamp: 900,
      content: `[任务结果] 演示稿和纪要｜${status === 'completed' ? '已完成' : '已失败'}｜两份文件已保存到 成品/。`,
      metadata: { backgroundTaskResult: { source: 'agent-result', taskId: 'task-1', shortName: '演示稿和纪要', status, summary: '两份文件已保存到 成品/。' } },
    },
  ];
}

function project(messages: Message[]) {
  const { result } = renderHook(() => useTurnProjection(hydrateToolCallResults(messages), SESSION, false));
  return result.current;
}

function toolNodes(messages: Message[]): TraceNode[] {
  return project(messages).turns.flatMap((turn) => turn.nodes).filter((node) => node.type === 'tool_call');
}

/** 整个会话按真实 TurnCard 渲染（折叠 + 展开两种），返回可见文本。 */
function visibleText(messages: Message[], expanded: boolean): string {
  const projection = project(messages);
  const { container, unmount } = render(<>{projection.turns.map((turn) => (
    <TurnCard key={turn.turnId} turn={turn} sessionId={SESSION} defaultExpanded={expanded} forceExpanded={expanded} />
  ))}</>);
  const text = container.textContent ?? '';
  unmount();
  return text;
}

describe.each(['zh', 'en'] as const)('hidden wake turn: self-corrected off-face command (%s UI)', (language) => {
  beforeEach(() => {
    seq = 0;
    useAppStore.setState({ language, processingSessionIds: new Set(), disclosureLevel: 'simple' });
    useSessionStore.setState({ currentSessionId: SESSION, runningSessionIds: new Set() });
  });
  afterEach(cleanup);

  it('hides the bounce (and its batch-skipped sibling) once a read succeeded and the report was given', () => {
    const messages = [
      ...handoffTurn('completed'),
      ...steps([
        { kind: 'wakeInput', status: '完成' },
        { kind: 'bounce', flagged: true, batchSkippedRead: true },
        { kind: 'read', tool: 'ListDirectory', ok: true },
        { kind: 'read', tool: 'Read', ok: true },
        { kind: 'answer', text: ANSWER },
      ], 1000),
    ];
    const tools = toolNodes(messages);
    expect(tools.map((node) => node.toolCall?.name)).toEqual(['delegate_task', 'ListDirectory', 'Read']);
    expect(tools.every((node) => node.toolCall?.success === true)).toBe(true);
    for (const expanded of [false, true]) {
      const text = visibleText(messages, expanded);
      expect(text).toContain(ANSWER);
      expect(text).not.toMatch(SKIPPED_COPY);
      expect(text).not.toContain(DENIAL_USER_MESSAGE);
    }
  });

  it.each([
    ['the model answered without checking', [{ kind: 'answer', text: ANSWER }]],
    ['the check succeeded but no report followed', [{ kind: 'read', tool: 'ListDirectory', ok: true }]],
    ['the check itself failed', [{ kind: 'read', tool: 'ListDirectory', ok: false }, { kind: 'answer', text: ANSWER }]],
    ['the report came before the check', [{ kind: 'answer', text: ANSWER }, { kind: 'read', tool: 'ListDirectory', ok: true }]],
  ] as Array<[string, Step[]]>)('keeps the bounce row when %s', (_case, after) => {
    const messages = [
      ...handoffTurn('completed'),
      ...steps([{ kind: 'wakeInput', status: '完成' }, { kind: 'bounce', flagged: true }, ...after], 1000),
    ];
    const bounce = toolNodes(messages).find((node) => node.toolCall?.name === 'Bash');
    expect(bounce?.toolCall).toMatchObject({ success: false, metadata: { backgroundWake: true, code: 'TOOL_DISABLED_FOR_RUN' } });
    expect(visibleText(messages, true)).toMatch(SKIPPED_COPY);
  });

  it('keeps today\'s recovered row for the same bounce outside a wake turn (no backgroundWake flag)', () => {
    const messages = [
      { id: 'u1', role: 'user', content: '看看 成品 文件夹里有什么', timestamp: 100 } satisfies Message,
      ...steps([
        { kind: 'bounce', flagged: false },
        { kind: 'read', tool: 'ListDirectory', ok: true },
        { kind: 'answer', text: ANSWER },
      ], 200),
    ];
    const bounce = toolNodes(messages).find((node) => node.toolCall?.name === 'Bash');
    expect(bounce?.toolCall).toMatchObject({ success: false, recovered: true });
    expect(visibleText(messages, true)).toMatch(SKIPPED_COPY);
  });

  it('does not let a later wake turn vouch for an earlier wake turn that never checked', () => {
    const messages = [
      ...handoffTurn('completed'),
      ...steps([
        { kind: 'wakeInput', status: '完成' },
        { kind: 'bounce', flagged: true },
        { kind: 'answer', text: '演示稿做好了。' },
        { kind: 'wakeInput', status: '完成' },
        { kind: 'read', tool: 'ListDirectory', ok: true },
        { kind: 'answer', text: ANSWER },
      ], 1000),
    ];
    expect(toolNodes(messages).map((node) => node.toolCall?.name)).toEqual(['delegate_task', 'Bash', 'ListDirectory']);
    expect(visibleText(messages, true)).toMatch(SKIPPED_COPY);
  });

  it('a task that really failed still shows its failure: the failed check row and the report stay visible', () => {
    const failureReport = '会议纪要没有做出来：后台任务失败了，「成品」文件夹里只有演示稿。需要我重新做纪要吗？';
    const messages = [
      ...handoffTurn('failed'),
      ...steps([
        { kind: 'wakeInput', status: '失败' },
        { kind: 'bounce', flagged: true },
        { kind: 'read', tool: 'ListDirectory', ok: true },
        { kind: 'read', tool: 'Read', ok: false },
        { kind: 'answer', text: failureReport },
      ], 1000),
    ];
    const tools = toolNodes(messages);
    expect(tools.map((node) => node.toolCall?.name)).toEqual(['delegate_task', 'ListDirectory', 'Read']);
    const failedRead = tools.find((node) => node.toolCall?.name === 'Read');
    expect(failedRead?.toolCall).toMatchObject({ success: false });
    expect(failedRead?.toolCall?.recovered).toBeUndefined();
    const text = visibleText(messages, true);
    expect(text).toContain(failureReport);
    expect(text).not.toMatch(SKIPPED_COPY);
  });
});
