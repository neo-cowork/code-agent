// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import type { Message, ToolCall } from '../../../src/shared/contract';
import type { CloudBudgetBlock } from '../../../src/shared/contract/cloudBudget';
import type { TraceNode, TraceTurn } from '../../../src/shared/contract/trace';
import { cloudBudgetReason } from '../../../src/shared/i18n/cloudBudget';

vi.mock('../../../src/renderer/components/features/chat/TraceNodeRenderer', () => ({
  TraceNodeRenderer: ({ node }: { node: { type: string; content?: string } }) => (
    React.createElement('div', { 'data-testid': `trace-node-${node.type}` }, node.content || node.type)
  ),
}));
vi.mock('../../../src/renderer/components/features/chat/StreamingIndicator', () => ({
  StreamingIndicator: () => null,
  getRunningToolStartTime: () => undefined,
  getRunningSubagentCount: () => 0,
  getStreamingWaitingReason: () => undefined,
}));
vi.mock('../../../src/renderer/components/features/chat/MessageBubble/TurnDiffSummary', () => ({
  TurnDiffSummary: () => null,
}));
vi.mock('../../../src/renderer/components/features/chat/ToolStepGroup', () => ({
  ToolStepGroup: () => React.createElement('div', { 'data-testid': 'mock-tool-group' }, 'tool group'),
}));

import { useAppStore, type DisclosureLevel } from '../../../src/renderer/stores/appStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { terminalFactFromAgentEvent } from '../../../src/renderer/stores/backgroundTaskTerminalPatch';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';

const BASE_TIME = 1_800_000_000_000;
const SESSION_ID = 'session-thinking-steps';

const LEAKY_REASONING = [
  'I need to review the contract carefully before answering the user.',
  'Check lane_key, short_name, and submission_key for the background task.',
  'Also check attempt_completion, evidence.commands, test -s weekly-summary.md, and !open.',
].join('\n');

function makeToolNode(
  id: string,
  name: string,
  args: Record<string, unknown>,
  options: {
    success?: boolean;
    result?: string;
    metadata?: Record<string, unknown>;
    _streaming?: boolean;
    nodeMetadata?: TraceNode['metadata'];
    timestamp?: number;
  } = {},
): TraceNode {
  return {
    id,
    type: 'tool_call',
    content: '',
    timestamp: options.timestamp ?? BASE_TIME + 500,
    metadata: options.nodeMetadata,
    toolCall: {
      id: `${id}-call`,
      name,
      args,
      ...(options.success !== undefined ? { success: options.success } : {}),
      ...(options.result !== undefined ? { result: options.result } : {}),
      ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
      ...(options._streaming !== undefined ? { _streaming: options._streaming } : {}),
    },
  } as TraceNode;
}

function makeTurn(
  nodes: TraceNode[],
  options: {
    status?: TraceTurn['status'];
    userText?: string;
    endTime?: number;
  } = {},
): TraceTurn {
  const status = options.status ?? 'completed';
  return {
    turnNumber: 1,
    turnId: 'turn-steps-1',
    status,
    startTime: BASE_TIME,
    endTime: status === 'completed' ? (options.endTime ?? BASE_TIME + 3_000) : undefined,
    nodes: [
      { id: 'user-1', type: 'user', content: options.userText ?? '这份合同讲什么', timestamp: BASE_TIME } as TraceNode,
      ...nodes,
    ],
  };
}

type StepCall = Pick<ToolCall, 'name' | 'arguments'> & {
  result: { success: boolean; error?: string; output?: string; metadata?: Record<string, unknown> };
};

/** Real turn projection, so a failure followed by a success carries `recovered`. */
// Receipt of a task that was sent out, as delegate_task stores it.
const DISPATCHED = { sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'task-0', shortName: '后台任务', status: 'running' }] } };

function projectStepTurn(calls: StepCall[]): TraceTurn {
  const toolCalls = calls.map(({ name, arguments: args, result }, index) => ({
    id: `c-${index}`,
    name,
    arguments: args,
    result: { toolCallId: `c-${index}`, duration: 200, ...result },
  }));
  const messages: Message[] = [
    { id: 'u-1', role: 'user', content: '把两家保洁的报价记下来', timestamp: BASE_TIME },
    {
      id: 'a-1',
      role: 'assistant',
      content: '',
      reasoning: LEAKY_REASONING,
      timestamp: BASE_TIME + 500,
      toolCalls,
      contentParts: toolCalls.map(({ id }) => ({ type: 'tool_call' as const, toolCallId: id })),
    },
    { id: 'a-2', role: 'assistant', content: '报价已经记好。', timestamp: BASE_TIME + 3_000 },
  ];
  return projectTurns(messages, SESSION_ID, false).turns[0];
}

function openStepRows(turn: TraceTurn) {
  render(<TurnCard turn={turn} sessionId={SESSION_ID} defaultExpanded />);
  fireEvent.click(screen.getByTestId('thinking-digest').querySelector('button') as HTMLButtonElement);
  return screen.getAllByTestId('thinking-step-row').map((row) => ({
    state: row.getAttribute('data-step-state'),
    text: row.textContent ?? '',
  }));
}

function setupStore(language: 'zh' | 'en', disclosureLevel: DisclosureLevel = 'standard') {
  useAppStore.setState({
    language,
    disclosureLevel,
    processingSessionIds: new Set(),
    pendingPermissionRequest: null,
    pendingPermissionSessionId: null,
    queuedPermissionRequests: {},
    resolvedPermissionRequests: {},
  });
}

afterEach(() => {
  cleanup();
  setupStore('zh', 'standard');
  useSessionStore.setState({ messages: [] });
  useBackgroundTaskStore.setState({ tasks: [], settledByTaskId: {} });
  vi.useRealTimers();
});

describe('ThinkingDigestBanner — steps mode (Acceptance ①②③)', () => {
  it.each(['zh', 'en'] as const)(
    '① strips folder parts for upload/absolute/relative/write paths, shows PDF page count, distinguishes all 6 states, fixes Glob non-done wording and missing failure reason (%s)',
    (language) => {
      setupStore(language, 'standard');
      useAppStore.setState({
        pendingPermissionSessionId: SESSION_ID,
        pendingPermissionRequest: {
          id: 'perm-wait-1',
          parentToolUseId: 't-wait-call',
          type: 'file_read',
          tool: 'Glob',
          details: {},
          timestamp: BASE_TIME + 1_200,
        },
      });

      const turn = makeTurn(
        [
          { id: 'r-1', type: 'assistant_text', content: '', timestamp: BASE_TIME + 100, reasoning: LEAKY_REASONING } as TraceNode,
          makeToolNode('t-upload', 'Read', { file_path: '/Users/alice/.code-agent/uploads/u42/合同.pdf' }, { success: true, result: 'ok', metadata: { pageCount: 3 } }),
          makeToolNode('t-abs', 'Read', { file_path: '/Users/alice/Documents/机密目录/附件.pdf' }, { success: true, result: 'ok' }),
          makeToolNode('t-rel', 'Read', { file_path: '合同/条款.md' }, { success: true, result: 'ok' }),
          makeToolNode('t-write', 'Write', { file_path: '/Users/alice/任务_1224_整理/合同要点.md' }, { success: true, result: 'ok' }),
          makeToolNode('t-run', 'Read', { file_path: '合同/补充协议.pdf' }),
          makeToolNode('t-wait', 'Glob', { pattern: '**/*.pdf' }),
          makeToolNode('t-notrun', 'Write', { file_path: '任务_1224_整理/草稿.md' }, {
            success: false,
            result: '',
            metadata: { executionStarted: false, failureCode: AgentFailureCode.PermissionDenied },
          }),
          makeToolNode('t-fail-glob', 'Glob', { pattern: '**/*.pdf' }, { success: false, result: '' }),
          makeToolNode('t-interrupted', 'Read', { file_path: '合同/中断文件.pdf' }, {
            success: false,
            result: 'No result was recorded because the process crashed',
          }),
        ],
        { status: 'streaming' },
      );

      render(<TurnCard turn={turn} sessionId={SESSION_ID} isSessionProcessing />);

      // Rows are rendered only while the list is open.
      expect(screen.queryByTestId('thinking-steps-list')).toBeNull();
      const toggle = screen.getByTestId('thinking-digest').querySelector('button') as HTMLButtonElement;
      expect(toggle).not.toBeNull();

      fireEvent.click(toggle);
      const list = screen.getByTestId('thinking-steps-list');
      const rows = Array.from(list.querySelectorAll('[data-testid="thinking-step-row"]'));
      expect(rows).toHaveLength(9);

      const states = rows.map((row) => row.getAttribute('data-step-state'));
      expect(states).toEqual([
        'done',
        'done',
        'done',
        'done',
        'running',
        'waiting-approval',
        'not-run',
        'failed',
        'interrupted',
      ]);

      const texts = rows.map((row) => row.textContent ?? '');
      const fullText = texts.join('\n');

      // File names only, no folder parts or internal paths.
      expect(texts[0]).toContain('合同.pdf');
      expect(texts[0]).toContain(language === 'zh' ? '共 3 页' : '3 pages');
      expect(texts[1]).toContain('附件.pdf');
      expect(texts[2]).toContain('条款.md');
      expect(texts[3]).toContain('合同要点.md');
      expect(fullText).not.toMatch(/\/Users\/|\/uploads\/|\.code-agent|机密目录|任务_1224_整理|合同\//);

      // Each of the six states has its own wording.
      const distinctStateWordings = new Set([
        texts[1], // done
        texts[4], // running
        texts[5], // waiting-approval
        texts[6], // not-run
        texts[7], // failed
        texts[8], // interrupted
      ]);
      expect(distinctStateWordings.size).toBe(6);

      // Waiting and failed Glob must not read as done.
      const doneGlobPhrase = language === 'zh' ? '查找了 .pdf 文件' : 'Looked for .pdf files';
      expect(texts[5]).not.toContain(doneGlobPhrase);
      expect(texts[7]).not.toContain(doneGlobPhrase);
      expect(texts[5]).toContain(language === 'zh' ? '请求查找 .pdf 文件' : 'Request to look for .pdf files');
      expect(texts[7]).toContain(language === 'zh' ? '查找 .pdf 文件未成功' : 'Could not look for .pdf files');

      // Missing failure reason uses the new sentence, not "expand the details".
      expect(texts[7]).toContain(language === 'zh' ? '没有拿到原因' : 'No reason was given');
      expect(fullText).not.toMatch(/展开详情|expand the details/i);

      // Interrupted row reads as interrupted, not done.
      expect(texts[8]).toContain(language === 'zh' ? '已中断' : 'Interrupted');
    },
  );

  it('② hides all leaky reasoning tokens at simple (streaming) and standard, skips internal/hidden/superseded calls, and keeps user/reply text unchanged', () => {
    const forbidden = [
      'lane_key',
      'short_name',
      'submission_key',
      'attempt_completion',
      'evidence.commands',
      'test -s weekly-summary.md',
      '!open',
    ];

    const streamingSimpleTurn = makeTurn(
      [
        { id: 'r-1', type: 'assistant_text', content: '', timestamp: BASE_TIME + 100, reasoning: LEAKY_REASONING } as TraceNode,
        makeToolNode('t-read', 'Read', { file_path: '合同/合同.pdf' }),
      ],
      { status: 'streaming', userText: '请检查这份合同' },
    );

    // Simple while streaming: shows running step wording and expands to steps, never raw reasoning.
    setupStore('zh', 'simple');
    const simpleView = render(<TurnCard turn={streamingSimpleTurn} sessionId={SESSION_ID} isSessionProcessing />);
    const simpleToggle = screen.getByTestId('thinking-digest').querySelector('button') as HTMLButtonElement;
    expect(simpleToggle.textContent).toContain('正在读取 合同.pdf');
    fireEvent.click(simpleToggle);
    const simpleText = screen.getByTestId('thinking-digest').textContent ?? '';
    for (const token of forbidden) {
      expect(simpleText).not.toContain(token);
    }
    simpleView.unmount();

    // Standard completed: skips attempt_completion (internal), ToolSearch (internal),
    // _streaming placeholder (hidden), and superseded env-parked call.
    setupStore('zh', 'standard');
    const completedTurn = makeTurn(
      [
        { id: 'r-1', type: 'assistant_text', content: '', timestamp: BASE_TIME + 100, reasoning: LEAKY_REASONING } as TraceNode,
        makeToolNode('t-search', 'ToolSearch', { query: 'pdf' }, { success: true, result: 'ok' }),
        makeToolNode('t-parked', 'calendar', { action: 'list_events', calendar: 'Work' }),
        {
          id: 'env-1',
          type: 'system',
          content: '',
          timestamp: BASE_TIME + 400,
          metadata: { envAssist: { parkedToolCallId: 't-parked-call', phase: 'resolved' } },
        } as TraceNode,
        makeToolNode('t-cal-ok', 'calendar', { action: 'list_events', calendar: 'Work' }, { success: true, result: 'ok', timestamp: BASE_TIME + 600 }),
        makeToolNode('t-delegate', 'delegate_task', {
          description: '整理合同要点',
          short_name: 'contract_lane',
          lane_key: 'lane_1',
          submission_key: 'sub_1',
        }, { success: true, result: 'ok', metadata: DISPATCHED }),
        makeToolNode('t-hidden', 'Read', { file_path: 'ghost.pdf' }, { _streaming: true }),
        makeToolNode('t-done', 'attempt_completion', { summary: 'done' }, { success: true, result: 'ok' }),
        { id: 'a-final', type: 'assistant_text', content: '合同共 3 页，已整理完成。', timestamp: BASE_TIME + 2_500 } as TraceNode,
      ],
      { status: 'completed', userText: '请检查这份合同' },
    );

    render(<TurnCard turn={completedTurn} sessionId={SESSION_ID} defaultExpanded />);
    const toggle = screen.getByTestId('thinking-digest').querySelector('button') as HTMLButtonElement;
    expect(toggle.textContent).toBe('执行过程 · 2 步');
    fireEvent.click(toggle);

    const rows = screen.getAllByTestId('thinking-step-row');
    expect(rows).toHaveLength(2);
    const digestText = screen.getByTestId('thinking-digest').textContent ?? '';
    for (const token of forbidden) {
      expect(digestText).not.toContain(token);
    }
    expect(digestText).not.toContain('contract_lane');
    expect(digestText).not.toContain('ghost.pdf');
    expect(screen.getByText('请检查这份合同')).toBeTruthy();
    expect(screen.getByText('合同共 3 页，已整理完成。')).toBeTruthy();
  });

  it.each(['zh', 'en'] as const)(
    '② turns with no tool call or only attempt_completion show seconds only, no button, no arrow, and no English-reasoning note (%s)',
    (language) => {
      setupStore(language, 'standard');
      const onlyInternal = makeTurn(
        [
          { id: 'r-1', type: 'assistant_text', content: '', timestamp: BASE_TIME, reasoning: LEAKY_REASONING } as TraceNode,
          makeToolNode('t-internal', 'attempt_completion', {}, { success: true, result: 'ok', timestamp: BASE_TIME + 2_800 }),
          { id: 'a-1', type: 'assistant_text', content: 'OK', timestamp: BASE_TIME + 3_000 } as TraceNode,
        ],
        { status: 'completed', endTime: BASE_TIME + 3_000 },
      );

      const first = render(<TurnCard turn={onlyInternal} />);
      const banner1 = screen.getByTestId('thinking-digest');
      expect(banner1.querySelector('button')).toBeNull();
      expect(banner1.querySelector('svg.lucide-chevron-right, svg.lucide-chevron-down')).toBeNull();
      expect(banner1.textContent).toBe(language === 'zh' ? '已思考 3 秒' : 'Thought for 3s');
      expect(banner1.textContent).not.toContain('推理原文为英文');
      first.unmount();

      const noCalls = makeTurn(
        [
          { id: 'r-1', type: 'assistant_text', content: 'Hi!', timestamp: BASE_TIME, reasoning: LEAKY_REASONING } as TraceNode,
        ],
        { status: 'completed', endTime: BASE_TIME + 3_000 },
      );

      render(<TurnCard turn={noCalls} />);
      const banner2 = screen.getByTestId('thinking-digest');
      expect(banner2.querySelector('button')).toBeNull();
      expect(banner2.querySelector('svg.lucide-chevron-right, svg.lucide-chevron-down')).toBeNull();
      expect(banner2.textContent).toBe(language === 'zh' ? '已思考 3 秒' : 'Thought for 3s');
    },
  );

  it('③ keeps raw reasoning at advanced/expert and switches live on an open turn without reload', () => {
    setupStore('zh', 'standard');
    const turn = makeTurn(
      [
        { id: 'r-1', type: 'assistant_text', content: '', timestamp: BASE_TIME, reasoning: '先核对合同核心条款。' } as TraceNode,
        makeToolNode('t-read', 'Read', { file_path: '合同/合同.pdf' }, {
          success: true,
          result: 'ok',
          metadata: { pageCount: 3 },
          timestamp: BASE_TIME + 2_000,
        }),
        { id: 'a-1', type: 'assistant_text', content: '合同要点如下。', timestamp: BASE_TIME + 3_000 } as TraceNode,
      ],
      { status: 'completed', endTime: BASE_TIME + 3_000 },
    );

    render(<TurnCard turn={turn} />);

    // Open at standard -> steps list
    const toggle = () => screen.getByTestId('thinking-digest').querySelector('button') as HTMLButtonElement;
    expect(toggle().textContent).toBe('执行过程 · 1 步');
    fireEvent.click(toggle());
    expect(screen.getByTestId('thinking-steps-list').textContent).toContain('读取了 合同.pdf，共 3 页');
    expect(screen.queryByText('先核对合同核心条款。')).toBeNull();

    // Switch live to advanced without remounting -> raw reasoning appears immediately while staying open
    act(() => {
      useAppStore.setState({ disclosureLevel: 'advanced' });
    });
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(toggle().textContent).toBe('思考 2s · 1 段');
    expect(screen.queryByTestId('thinking-steps-list')).toBeNull();
    expect(screen.getByText('先核对合同核心条款。')).toBeTruthy();

    // Expert also shows raw reasoning
    act(() => {
      useAppStore.setState({ disclosureLevel: 'expert' });
    });
    expect(toggle().textContent).toBe('思考 2s · 1 段');
    expect(screen.getByText('先核对合同核心条款。')).toBeTruthy();

    // Switch back to standard -> steps list returns immediately without reload
    act(() => {
      useAppStore.setState({ disclosureLevel: 'standard' });
    });
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(toggle().textContent).toBe('执行过程 · 1 步');
    expect(screen.getByTestId('thinking-steps-list').textContent).toContain('读取了 合同.pdf，共 3 页');
    expect(screen.queryByText('先核对合同核心条款。')).toBeNull();
  });

  it.each(['zh', 'en'] as const)(
    '① sanitizes raw error stacks and paths on failed steps (%s)',
    (language) => {
      setupStore(language, 'standard');
      const turn = makeTurn(
        [
          { id: 'r-err', type: 'assistant_text', content: '', timestamp: BASE_TIME + 100, reasoning: LEAKY_REASONING } as TraceNode,
          makeToolNode(
            't-err',
            'Read',
            { file_path: '/Users/alice/.code-agent/uploads/u99/missing-report.pdf' },
            {
              success: false,
              result: "ENOENT: no such file or directory, open '/Users/alice/.code-agent/uploads/u99/missing-report.pdf'\n    at Object.openSync (node:fs:581:18)",
            },
          ),
        ],
        { status: 'completed' },
      );

      render(<TurnCard turn={turn} sessionId={SESSION_ID} />);
      fireEvent.click(screen.getByTestId('thinking-digest').querySelector('button') as HTMLButtonElement);
      const rowText = screen.getByTestId('thinking-step-row').textContent ?? '';
      expect(rowText).toContain('missing-report.pdf');
      expect(rowText).not.toMatch(/\/Users\/|\/uploads\/|\.code-agent|openSync|node:fs|ENOENT/);
      if (language === 'en') {
        expect(rowText).not.toMatch(/[\u4e00-\u9fff]/);
      }
    },
  );

  it.each(['zh', 'en'] as const)(
    '① G1: failure reasons never tell the user to expand details; keeps known causes (TIMEOUT, COMMAND_FAILED, ENOENT) and uses no-reason fallback for unknown causes (%s)',
    (language) => {
      setupStore(language, 'standard');
      const turn = makeTurn(
        [
          { id: 'r-g1', type: 'assistant_text', content: '', timestamp: BASE_TIME + 100, reasoning: LEAKY_REASONING } as TraceNode,
          makeToolNode(
            't-timeout',
            'ReadDocument',
            { file_path: '/Users/alice/.code-agent/uploads/u1/合同.pdf' },
            { success: false, result: 'pdftotext timed out', metadata: { code: 'TIMEOUT' } },
          ),
          makeToolNode(
            't-neterr',
            'ReadDocument',
            { file_path: '/Users/alice/.code-agent/uploads/u1/合同.pdf' },
            { success: false, result: '读取 PDF 失败', metadata: { code: 'NETWORK_ERROR' } },
          ),
          makeToolNode(
            't-cmdfail',
            'Bash',
            { command: 'false' },
            { success: false, result: 'exit 1', metadata: { code: 'COMMAND_FAILED' } },
          ),
          makeToolNode(
            't-unreg',
            'Read',
            { file_path: '合同/附件.pdf' },
            { success: false, result: 'unknown backend failure', metadata: { code: 'UNREGISTERED_VENDOR_CODE' } },
          ),
          makeToolNode(
            't-delegate-reject',
            'delegate_session',
            { target: 'helper' },
            { success: false, result: 'rejected', metadata: { code: 'unknown_rejection_reason' } },
          ),
          makeToolNode(
            't-enoent',
            'Read',
            { file_path: '合同/不存在.pdf' },
            { success: false, result: 'ENOENT', metadata: { code: 'ENOENT' } },
          ),
        ],
        { status: 'completed' },
      );

      render(<TurnCard turn={turn} sessionId={SESSION_ID} />);
      fireEvent.click(screen.getByTestId('thinking-digest').querySelector('button') as HTMLButtonElement);
      const rows = screen.getAllByTestId('thinking-step-row').map((el) => el.textContent ?? '');
      expect(rows).toHaveLength(6);

      // No row in this list may tell the user to expand details.
      for (const row of rows) {
        expect(row).not.toMatch(/展开|expand/i);
      }

      // 1. ReadDocument TIMEOUT keeps a plain timeout reason.
      expect(rows[0]).toContain('合同.pdf');
      expect(rows[0]).toContain(language === 'zh' ? '超时' : 'timed out');

      // 2. ReadDocument NETWORK_ERROR (general PDF read failure) uses no-reason fallback.
      expect(rows[1]).toContain('合同.pdf');
      expect(rows[1]).toContain(language === 'zh' ? '没有拿到原因' : 'No reason was given');

      // 3. Bash COMMAND_FAILED keeps plain command-failed reason without expand hint.
      expect(rows[2]).toContain(language === 'zh' ? '命令运行失败' : 'The command failed to run');

      // 4. Unregistered code uses no-reason fallback.
      expect(rows[3]).toContain('附件.pdf');
      expect(rows[3]).toContain(language === 'zh' ? '没有拿到原因' : 'No reason was given');

      // 5. Delegation rejection fallback has no expand hint.
      expect(rows[4]).toContain(language === 'zh' ? '这次交接没有成功' : 'This hand-off did not go through');

      // 6. ENOENT keeps its existing specific reason.
      expect(rows[5]).toContain('不存在.pdf');
      expect(rows[5]).toContain(language === 'zh' ? '找不到这个文件或目录' : 'Could not find that file or folder');
    },
  );

  it.each(['zh', 'en'] as const)(
    '① r2: local paths inside free text (URL, search text, task title, browser target, failure reason) show the file name only (%s)',
    (language) => {
      setupStore(language, 'standard');
      const uploadDir = '/Users/someone/.code-agent/uploads/u1';
      const turn = makeTurn(
        [
          { id: 'r-r2', type: 'assistant_text', content: '', timestamp: BASE_TIME + 100, reasoning: LEAKY_REASONING } as TraceNode,
          makeToolNode('t-browser-fail', 'browser_action', { action: 'navigate', url: `file://${uploadDir}/周报.html` }, { success: false, result: '' }),
          makeToolNode('t-browser-run', 'browser_action', { action: 'navigate', url: `file://${uploadDir}/周报.html` }),
          makeToolNode('t-fetch-fail', 'WebFetch', { url: `file://${uploadDir}/周报.html` }, { success: false, result: '' }),
          makeToolNode('t-grep', 'Grep', { pattern: `${uploadDir}/合同.pdf` }, { success: true, result: 'ok' }),
          makeToolNode('t-delegate', 'delegate_task', { description: `整理 ${uploadDir}/合同.pdf 的要点` }, { success: true, result: 'ok', metadata: DISPATCHED }),
          makeToolNode('t-fetch-interrupted', 'WebFetch', { url: 'file:///Users/someone/.code-agent/uploads/u1/%E9%A1%B9%E7%9B%AE%20%E5%91%A8%E6%8A%A5.pdf' }, {
            success: false,
            result: 'No result was recorded because the process crashed',
          }),
          makeToolNode('t-home', 'delegate_task', { description: '整理 ~/Downloads/资料 2026/项目 周报.pdf 的要点' }, { success: true, result: 'ok', metadata: DISPATCHED }),
          makeToolNode('t-win', 'Grep', { pattern: 'C:\\Users\\someone\\My Docs\\报价单.xlsx' }, { success: true, result: 'ok' }),
          makeToolNode('t-reason', 'WebFetch', { url: 'https://example.com/a' }, {
            success: false,
            result: `ENOENT: no such file or directory, open '${uploadDir}/附件.pdf'`,
            metadata: { code: 'ENOENT' },
          }),
        ],
        { status: 'streaming' },
      );

      render(<TurnCard turn={turn} sessionId={SESSION_ID} isSessionProcessing />);
      fireEvent.click(screen.getByTestId('thinking-digest').querySelector('button') as HTMLButtonElement);
      const rowEls = screen.getAllByTestId('thinking-step-row');
      expect(rowEls.map((el) => el.getAttribute('data-step-state'))).toEqual([
        'failed',
        'running',
        'failed',
        'done',
        'done',
        'interrupted',
        'done',
        'done',
        'failed',
      ]);
      const rows = rowEls.map((el) => el.textContent ?? '');

      expect(rows[0]).toContain('周报.html');
      expect(rows[0]).toContain(language === 'zh' ? '没有拿到原因' : 'No reason was given');
      expect(rows[1]).toContain('周报.html');
      expect(rows[2]).toContain('周报.html');
      expect(rows[2]).toContain(language === 'zh' ? '没有拿到原因' : 'No reason was given');
      expect(rows[3]).toContain('合同.pdf');
      expect(rows[4]).toContain('合同.pdf');
      expect(rows[4]).toContain('整理 合同.pdf 的要点');
      expect(rows[5]).toContain('项目 周报.pdf');
      expect(rows[5]).toContain(language === 'zh' ? '已中断' : 'Interrupted');
      expect(rows[6]).toContain('整理 项目 周报.pdf 的要点');
      expect(rows[7]).toContain('报价单.xlsx');
      expect(rows[8]).not.toContain('附件.pdf/');

      for (const row of rows) {
        for (const leak of ['/Users/', 'file://', '/uploads/', '.code-agent', 'C:\\', 'Downloads', '资料 2026', 'My Docs', '%E9']) {
          expect(row).not.toContain(leak);
        }
      }
    },
  );

  it.each(['zh', 'en'] as const)(
    '① r4: a local path right after Chinese text or a colon is reduced and the words around it stay (%s)',
    (language) => {
      setupStore(language, 'standard');
      const cases: Array<[string, string]> = [
        ['整理/Users/someone/Documents 的文件', '整理Documents 的文件'],
        ['路径:/Users/someone/Documents', '路径:Documents'],
        ['整理/Users/someone/.code-agent/uploads/u1/合同.pdf 的要点', '整理合同.pdf 的要点'],
        ['读取~/Downloads/合同.pdf', '读取合同.pdf'],
        ['看 /Users/someone/合同.pdf，核对 和/或 附件', '看 合同.pdf，核对 和/或 附件'],
        ['看（/Users/someone/Docs/合同.pdf）和 资料/条款.md', '看（合同.pdf）和 条款.md'],
        ['file:///Users/someone/My Docs/合同.pdf', '合同.pdf'],
        ['比例 10/12.5', '比例 10/12.5'],
      ];
      const turn = makeTurn(
        [
          { id: 'r-r4', type: 'assistant_text', content: '', timestamp: BASE_TIME + 100, reasoning: LEAKY_REASONING } as TraceNode,
          ...cases.map(([description], index) => (
            makeToolNode(`t-r4-${index}`, 'delegate_task', { description }, { success: true, result: 'ok', metadata: DISPATCHED })
          )),
        ],
        { status: 'completed' },
      );

      render(<TurnCard turn={turn} sessionId={SESSION_ID} />);
      fireEvent.click(screen.getByTestId('thinking-digest').querySelector('button') as HTMLButtonElement);
      const rows = screen.getAllByTestId('thinking-step-row').map((el) => el.textContent ?? '');
      const prefix = language === 'zh' ? '派出后台任务：' : 'Started background task: ';
      expect(rows).toEqual(cases.map(([, shown]) => `${prefix}${shown}`));
    },
  );

  it.each(['zh', 'en'] as const)(
    '① r2: http(s) web addresses and ordinary text with a slash stay readable (%s)',
    (language) => {
      setupStore(language, 'standard');
      const turn = makeTurn(
        [
          { id: 'r-r2-web', type: 'assistant_text', content: '', timestamp: BASE_TIME + 100, reasoning: LEAKY_REASONING } as TraceNode,
          makeToolNode('t-web', 'WebFetch', { url: 'https://example.com/docs/a.pdf' }, { success: true, result: 'ok' }),
          makeToolNode('t-and-or', 'delegate_task', { description: '核对合同 和/或 附件' }, { success: true, result: 'ok', metadata: DISPATCHED }),
        ],
        { status: 'completed' },
      );

      render(<TurnCard turn={turn} sessionId={SESSION_ID} />);
      fireEvent.click(screen.getByTestId('thinking-digest').querySelector('button') as HTMLButtonElement);
      const rows = screen.getAllByTestId('thinking-step-row').map((el) => el.textContent ?? '');
      expect(rows).toHaveLength(2);
      expect(rows[0]).toContain('https://example.com/docs/a.pdf');
      expect(rows[1]).toContain('核对合同 和/或 附件');
    },
  );

  const pageUrl = 'https://www.example.com/cleaning-prices';
  const editArgs = { file_path: '/Users/someone/家政/保洁报价.md', old_text: '40 元', new_text: '45 元' };
  const failedFetch = (error: string, metadata?: Record<string, unknown>, url = pageUrl): StepCall => (
    { name: 'WebFetch', arguments: { url }, result: { success: false, error, ...(metadata ? { metadata } : {}) } }
  );
  const failedEdit = (code: string): StepCall => (
    { name: 'Edit', arguments: editArgs, result: { success: false, error: code, metadata: { code } } }
  );
  const secondFetch: StepCall = { name: 'WebFetch', arguments: { url: 'https://www.example.org/home-cleaning' }, result: { success: true, output: 'ok' } };
  const sameEdit: StepCall = { name: 'Edit', arguments: editArgs, result: { success: true, output: 'ok' } };
  const laterWrite: StepCall = { name: 'Write', arguments: { file_path: '/Users/someone/家政/合同要点.md', content: '要点' }, result: { success: true, output: 'ok' } };
  const languages = ['zh', 'en'] as const;
  type RecoveredCase = { name: string; calls: [StepCall, StepCall]; zh: string; en: string };

  const failedCases: RecoveredCase[] = [
    {
      name: 'WebFetch timeout, then another page',
      calls: [failedFetch('Failed to fetch URL: Request timed out after 30000ms'), secondFetch],
      zh: `打开 ${pageUrl} 未成功 · 这一步超时了`,
      en: `Could not open ${pageUrl} · This step timed out`,
    },
    {
      name: 'WebFetch missing page, then another page',
      calls: [failedFetch('Failed to fetch URL: HTTP 404 Not Found', { code: 'NETWORK_ERROR' }), secondFetch],
      zh: `打开 ${pageUrl} 未成功 · 错误码 HTTP 404`,
      en: `Could not open ${pageUrl} · Error code HTTP 404`,
    },
    {
      name: 'WebFetch without a connection, then another page',
      calls: [failedFetch('Failed to fetch URL: fetch failed'), secondFetch],
      zh: `打开 ${pageUrl} 未成功 · 网络异常，连接失败`,
      en: `Could not open ${pageUrl} · Network error: connection failed`,
    },
    {
      name: 'file:// WebFetch, then a Write',
      calls: [
        failedFetch(
          'Failed to fetch URL: web_fetch blocked: only http/https URLs are allowed, got file:.',
          { code: 'NETWORK_ERROR' },
          'file:///Users/someone/.code-agent/uploads/u1/周报.html',
        ),
        laterWrite,
      ],
      zh: '打开 周报.html 未成功 · 这个地址不能作为网页打开',
      en: 'Could not open 周报.html · This address cannot be opened as a web page',
    },
    {
      // The search tool appends setup advice that names quota; it is not the cause.
      name: 'web search, then another search',
      calls: [
        {
          name: 'WebSearch',
          arguments: { query: '保洁报价' },
          result: { success: false, error: '保洁报价: Search failed\n\nquota / insufficient_quota', metadata: { code: 'NETWORK_ERROR' } },
        },
        { name: 'WebSearch', arguments: { query: '家政保洁报价' }, result: { success: true, output: 'ok' } },
      ],
      zh: '联网搜索 保洁报价 未成功 · 网络连接出错',
      en: 'Could not search the web for 保洁报价 · Network request failed',
    },
    {
      name: 'Edit on a missing file, then the same Edit',
      calls: [failedEdit('ENOENT'), sameEdit],
      zh: '编辑 保洁报价.md 未成功 · 找不到这个文件或目录，请确认路径是否正确',
      en: 'Could not edit 保洁报价.md · Could not find that file or folder; check the path',
    },
    {
      name: 'Edit on a changed file, then the same Edit',
      calls: [failedEdit('STALE_FILE'), sameEdit],
      zh: '编辑 保洁报价.md 未成功 · 文件在 Neo 读取之后被改动过，这次没有写入',
      en: 'Could not edit 保洁报价.md · The file changed after Neo read it, so nothing was written',
    },
    {
      name: 'Edit before reading, then the same Edit',
      calls: [failedEdit('NOT_READ'), sameEdit],
      zh: '未修改 · 保洁报价.md · 需要先读取文档，才能修改。',
      en: 'Not modified · 保洁报价.md · Read the document before modifying it.',
    },
    {
      name: 'Edit with an unknown cause, then the same Edit',
      calls: [failedEdit('NOT_FOUND'), sameEdit],
      zh: '编辑 保洁报价.md 未成功 · 没有拿到原因',
      en: 'Could not edit 保洁报价.md · No reason was given',
    },
    {
      name: 'gate-bounced command that did run, then a page',
      calls: [
        { name: 'Bash', arguments: { command: 'wc -l 报价.md' }, result: { success: false, error: 'exit code 1', metadata: { bounced: true, executed: true } } },
        secondFetch,
      ],
      zh: '运行命令未成功 · 错误码 1',
      en: 'Could not run a command · Error code 1',
    },
  ];

  it.each(failedCases.flatMap((entry) => languages.map((language) => ({ ...entry, language }))))(
    '① r5: a failed call stays failed after a later success ($language): $name',
    ({ calls, language, ...expected }) => {
      setupStore(language, 'standard');
      const turn = projectStepTurn(calls);
      // The projection marks this failure as recovered; without that the case proves nothing.
      expect(turn.nodes.flatMap((node) => (node.toolCall ? [node.toolCall.recovered] : []))).toEqual([true, undefined]);

      const rows = openStepRows(turn);
      expect(rows.map((row) => row.state)).toEqual(['failed', 'done']);
      expect(rows[0].text).toBe(expected[language]);
      expect(rows[0].text).not.toMatch(/打开了|Opened|搜索了|Searched|编辑了|Edited|运行了|Ran /);
    },
  );

  const denied = { executionStarted: false, failureCode: AgentFailureCode.PermissionDenied };
  const keptCases: Array<RecoveredCase & { state: string }> = [
    {
      name: 'gate-bounced page that never ran',
      calls: [failedFetch('x', { skipped: true, bounced: true, code: 'TOOL_DISABLED_FOR_RUN' }), secondFetch],
      state: 'not-run',
      zh: `未执行 · 请求打开 ${pageUrl} · 请在新消息里再告诉 Neo 你想做什么（比如具体的时间或内容），它会重新发起。`,
      en: `Not run · Request to open ${pageUrl} · Tell Neo again in a new message what you want (for example the exact time or details) and it will retry.`,
    },
    {
      name: 'page refused before it started',
      calls: [failedFetch('denied', denied), secondFetch],
      state: 'not-run',
      zh: `未执行 · 打开 ${pageUrl} 未成功 · 审批被拒绝`,
      en: `Not run · Could not open ${pageUrl} · The approval was denied`,
    },
    {
      name: 'page handed to a background task',
      calls: [failedFetch('HANDED_OFF_TO_BACKGROUND', { skipped: true, bounced: true, code: 'HANDED_OFF_TO_BACKGROUND' }), secondFetch],
      state: 'done',
      zh: '这一步已交给后台任务去做',
      en: 'Handed to a background task',
    },
    {
      name: 'page interrupted by a crash',
      calls: [failedFetch('No result was recorded because the process crashed'), secondFetch],
      state: 'interrupted',
      zh: `已中断 · 打开 ${pageUrl}`,
      en: `Interrupted · open ${pageUrl}`,
    },
  ];

  it.each(keptCases.flatMap((entry) => languages.map((language) => ({ ...entry, language }))))(
    '① r5: a recovered call that did not run and fail keeps its row ($language): $name',
    ({ calls, language, state, ...expected }) => {
      setupStore(language, 'standard');
      const turn = projectStepTurn(calls);
      expect(turn.nodes.flatMap((node) => (node.toolCall ? [node.toolCall.recovered] : []))).toEqual([true, undefined]);

      const rows = openStepRows(turn);
      expect(rows.map((row) => row.state)).toEqual([state, 'done']);
      expect(rows[0].text).toBe(expected[language]);
    },
  );

  // The host answers a call to a tool that is not loaded yet with a record that asks the
  // model to call again, and skips the rest of that batch. Nothing in it has run.
  const autoLoad = { autoLoadedTools: 'WebFetch', autoLoaded: true };
  const autoLoadRecord = failedFetch('Tool WebFetch was not loaded yet and has now been auto-loaded. Call it again with the correct arguments.', autoLoad);
  const skippedPeer: StepCall = {
    name: 'Write',
    arguments: { file_path: '/Users/someone/家政/保洁报价.md', content: '报价' },
    result: { success: false, error: 'Skipped because the same model response included not-yet-loaded tools.', metadata: autoLoad },
  };

  it.each(languages)('② r6: an auto-load record and the calls skipped with it are not steps, the retry is (%s)', (language) => {
    setupStore(language, 'standard');
    for (const calls of [[autoLoadRecord, secondFetch], [autoLoadRecord, skippedPeer, secondFetch]]) {
      const rows = openStepRows(projectStepTurn(calls));
      const url = 'https://www.example.org/home-cleaning';
      expect(rows).toEqual([{ state: 'done', text: language === 'zh' ? `打开了 ${url}` : `Opened ${url}` }]);
      expect(screen.getByTestId('thinking-digest').querySelector('button')?.textContent)
        .toBe(language === 'zh' ? '执行过程 · 1 步' : 'Steps · 1');
      cleanup();
    }
  });

  // The host answers these calls with success, although it started or changed nothing.
  // Receipt shapes: sessionCommandCenter.ts and delegateSession.ts.
  const taskArgs = { title: '整理 /Users/someone/.code-agent/uploads/u1/合同.pdf 的要点', short_name: '整理合同', lane_key: 'l', submission_key: 's', prompt: 'p' };
  const noChange = (name: string, args: Record<string, unknown>, sessionTask: Record<string, unknown>): StepCall => (
    { name, arguments: args, result: { success: true, output: 'opaque receipt', metadata: { sessionTask: { ...sessionTask, tasks: [] } } } }
  );
  const accepted: StepCall = {
    name: 'delegate_task',
    arguments: taskArgs,
    result: { success: true, output: 'opaque receipt', metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'task-1', shortName: '整理合同', status: 'running' }] } } },
  };
  const budgetBlock = { code: 'CLOUD_BUDGET_REACHED', limit: 5, resetAt: null };
  const unchangedCases: Array<{ name: string; call: StepCall; state: string; zh: string; en: string }> = [
    {
      name: 'the user declined the background task',
      call: noChange('delegate_task', taskArgs, { outcome: 'declined', shortName: '整理合同' }),
      state: 'not-run',
      zh: '未创建后台任务：整理合同 · 你选择了暂不创建，这项任务未加入排队。',
      en: 'Background task not created: 整理合同 · You chose Not now. This task was not queued.',
    },
    {
      name: 'a declined task named after a local file',
      call: noChange('delegate_task', taskArgs, { outcome: 'declined', shortName: '/Users/someone/My Docs/合同.pdf' }),
      state: 'not-run',
      zh: '未创建后台任务：合同.pdf · 你选择了暂不创建，这项任务未加入排队。',
      en: 'Background task not created: 合同.pdf · You chose Not now. This task was not queued.',
    },
    {
      name: 'the full-queue card got no usable answer',
      call: noChange('delegate_task', taskArgs, { outcome: 'not_created', shortName: '整理合同' }),
      state: 'not-run',
      zh: '未创建后台任务：整理合同 · 后台同时能做的任务已经满了，也没有加入排队',
      en: 'Background task not created: 整理合同 · Background work is already full, and this task was not queued',
    },
    {
      name: 'no task to cancel',
      call: noChange('cancel_task', { target: '1' }, { outcome: 'missing' }),
      state: 'not-run',
      zh: '没有取消后台任务 · 没有找到对应的进行中任务',
      en: 'No background task was cancelled · No matching task is in progress',
    },
    {
      name: 'several tasks match the one to adjust',
      call: noChange('steer_task', { target: '整理', instruction: 'x' }, { outcome: 'ambiguous' }),
      state: 'not-run',
      zh: '没有调整后台任务 · 符合的任务不止一个，要先说明是哪一个',
      en: 'No background task was adjusted · More than one task matches, so say which one',
    },
    {
      name: 'the cloud budget stopped a cross-conversation task',
      call: {
        name: 'delegate_session',
        arguments: { action: 'delegate_existing' },
        result: { success: true, output: JSON.stringify({ delegationId: 'd-1', target: '周报整理', status: 'aborted' }), metadata: { budgetBlock } },
      },
      state: 'failed',
      zh: `把任务交给另一个对话未成功 · ${cloudBudgetReason(budgetBlock as CloudBudgetBlock, 'zh')}`,
      en: `Could not send the task to another conversation · ${cloudBudgetReason(budgetBlock as CloudBudgetBlock, 'en')}`,
    },
  ];

  it.each(unchangedCases.flatMap((entry) => languages.map((language) => ({ ...entry, language }))))(
    '① r7: a successful receipt that changed nothing is not listed as done ($language): $name',
    ({ call, language, state, ...expected }) => {
      setupStore(language, 'standard');
      // The dispatch that did start a task keeps its row.
      const rows = openStepRows(projectStepTurn([call, accepted]));
      expect(rows).toEqual([
        { state, text: expected[language] },
        { state: 'done', text: language === 'zh' ? '派出后台任务：整理 合同.pdf 的要点' : 'Started background task: 整理 合同.pdf 的要点' },
      ]);
      expect(screen.getByTestId('thinking-digest').querySelector('button')?.textContent)
        .toBe(language === 'zh' ? '执行过程 · 2 步' : 'Steps · 2');
    },
  );

  const taskCall = (name: string, args: Record<string, unknown>, sessionTask?: Record<string, unknown>): StepCall => (
    { name, arguments: args, result: { success: true, output: 'opaque receipt', ...(sessionTask ? { metadata: { sessionTask } } : {}) } }
  );
  const cancelling = taskCall('cancel_task', { target: '1' }, { outcome: 'cancelling', taskId: 'task-1', shortName: '整理合同', tasks: [] });
  const listed = (status: string) => [{ taskId: 'task-1', shortName: '整理合同', status }];
  const progressCases: Array<{ name: string; call: StepCall; later?: 'completed' | 'failed' | 'cancelled'; state: string; zh: string; en: string }> = [
    {
      name: 'a task put in the queue',
      call: taskCall('delegate_task', taskArgs, { outcome: 'queued', tasks: listed('queued') }),
      state: 'done',
      zh: '后台任务已加入排队：整理 合同.pdf 的要点',
      en: 'Queued a background task: 整理 合同.pdf 的要点',
    },
    {
      name: 'a repeated request for a running task',
      call: taskCall('delegate_task', taskArgs, { outcome: 'reused', tasks: listed('running') }),
      state: 'not-run',
      zh: '没有重复派出后台任务：整理 合同.pdf 的要点 · 同一项任务已经在进行',
      en: 'Background task not started again: 整理 合同.pdf 的要点 · The same task is already in progress',
    },
    {
      name: 'a repeated request for a queued task',
      call: taskCall('delegate_task', taskArgs, { outcome: 'reused', tasks: listed('queued') }),
      state: 'not-run',
      zh: '没有重复派出后台任务：整理 合同.pdf 的要点 · 同一项任务已经在排队',
      en: 'Background task not started again: 整理 合同.pdf 的要点 · The same task is already queued',
    },
    {
      name: 'a repeated request for a finished task',
      call: taskCall('delegate_task', taskArgs, { outcome: 'reused', tasks: listed('completed') }),
      state: 'not-run',
      zh: '没有重复派出后台任务：整理 合同.pdf 的要点 · 同一项任务之前已经做完',
      en: 'Background task not started again: 整理 合同.pdf 的要点 · The same task was already finished',
    },
    {
      name: 'a running task that was only asked to stop',
      call: cancelling,
      state: 'done',
      zh: '已要求取消后台任务：整理合同 · 还在等它停下',
      en: 'Asked to cancel a background task: 整理合同 · Waiting for it to stop',
    },
    {
      name: 'a stop that the task result confirmed later',
      call: cancelling,
      later: 'cancelled',
      state: 'done',
      zh: '取消了后台任务：整理合同',
      en: 'Cancelled a background task: 整理合同',
    },
    {
      name: 'a task that finished before it could stop',
      call: cancelling,
      later: 'completed',
      state: 'done',
      zh: '已要求取消后台任务：整理合同 · 停下之前它已经做完',
      en: 'Asked to cancel a background task: 整理合同 · It finished before it could stop',
    },
    {
      name: 'a task that failed before it could stop',
      call: cancelling,
      later: 'failed',
      state: 'done',
      zh: '已要求取消后台任务：整理合同 · 停下之前它已经结束',
      en: 'Asked to cancel a background task: 整理合同 · It ended before it could stop',
    },
    {
      name: 'a queued task cancelled before it started',
      call: taskCall('cancel_task', { target: '1' }, { outcome: 'cancelled', taskId: 'task-1', shortName: '整理合同', tasks: [] }),
      state: 'done',
      zh: '取消了后台任务：整理合同',
      en: 'Cancelled a background task: 整理合同',
    },
    {
      name: 'an old dispatch without a recorded result',
      call: taskCall('delegate_task', taskArgs),
      state: 'done',
      zh: '已要求派出后台任务：整理 合同.pdf 的要点',
      en: 'Asked to start a background task: 整理 合同.pdf 的要点',
    },
    {
      name: 'an old cancellation without a recorded result',
      call: taskCall('cancel_task', { target: '1' }),
      state: 'done',
      zh: '已要求取消后台任务',
      en: 'Asked to cancel a background task',
    },
    {
      name: 'new instructions for a task',
      call: taskCall('steer_task', { target: '1', instruction: 'x' }),
      state: 'done',
      zh: '已要求调整后台任务',
      en: 'Asked to adjust a background task',
    },
  ];

  it.each(progressCases.flatMap((entry) => languages.map((language) => ({ ...entry, language }))))(
    '① r7: a task command shows how far it got ($language): $name',
    ({ call, later, language, state, ...expected }) => {
      setupStore(language, 'standard');
      const result = (taskId: string, status: 'completed' | 'failed' | 'cancelled'): Message => ({
        id: `r-${taskId}`, role: 'system', content: '', timestamp: BASE_TIME + 9_000,
        metadata: { backgroundTaskResult: { source: 'agent-result', taskId, shortName: '整理合同', status, summary: '' } },
      });
      // Another task with the same name ended as well. Its result must not be used.
      useSessionStore.setState({ messages: [result('task-other', 'cancelled'), ...(later ? [result('task-1', later)] : [])] });
      expect(openStepRows(projectStepTurn([call, accepted]))).toEqual([
        { state, text: expected[language] },
        { state: 'done', text: language === 'zh' ? '派出后台任务：整理 合同.pdf 的要点' : 'Started background task: 整理 合同.pdf 的要点' },
      ]);
    },
  );

  // The stored result is not sent to an open page. These two events are.
  const stopNote = (taskId: string) => ({
    type: 'message',
    data: { id: `stop-${taskId}`, role: 'system', content: '', timestamp: BASE_TIME + 9_000, metadata: { backgroundTaskStopped: { taskId, kind: 'cancelled' } } },
  });
  const ledgerChange = (taskId: string, status: string) => ({
    type: 'background_task_ledger_changed', data: { taskId, status, updatedAt: BASE_TIME + 9_000 },
  });
  const liveEndings = [
    { name: 'the stop is confirmed', event: stopNote('task-1'), other: stopNote('task-other'), zh: '取消了后台任务：整理合同', en: 'Cancelled a background task: 整理合同' },
    {
      name: 'the task finished first', event: ledgerChange('task-1', 'completed'), other: ledgerChange('task-1', 'running'),
      zh: '已要求取消后台任务：整理合同 · 停下之前它已经做完', en: 'Asked to cancel a background task: 整理合同 · It finished before it could stop',
    },
  ];

  it.each(liveEndings.flatMap((entry) => languages.map((language) => ({ ...entry, language }))))(
    '① r7: an open list follows a task that is stopping without a reload ($language): $name',
    ({ event, other, language, ...expected }) => {
      setupStore(language, 'standard');
      const deliver = (agentEvent: { type: string; data: unknown }) => act(() => {
        const fact = terminalFactFromAgentEvent(agentEvent);
        if (fact) useBackgroundTaskStore.getState().noteTaskSettled(fact);
      });
      const text = () => screen.getAllByTestId('thinking-step-row').map((row) => row.textContent);
      const waiting = language === 'zh' ? '已要求取消后台任务：整理合同 · 还在等它停下' : 'Asked to cancel a background task: 整理合同 · Waiting for it to stop';
      openStepRows(projectStepTurn([cancelling]));
      expect(text()).toEqual([waiting]);
      deliver(other);
      expect(text()).toEqual([waiting]);
      deliver(event);
      expect(text()).toEqual([expected[language]]);
    },
  );

  it.each(languages)('② r6: a retry that fails keeps its own failure (%s)', (language) => {
    setupStore(language, 'standard');
    const rows = openStepRows(projectStepTurn([autoLoadRecord, failedFetch('Failed to fetch URL: HTTP 404 Not Found')]));
    expect(rows).toEqual([{
      state: 'failed',
      text: language === 'zh' ? `打开 ${pageUrl} 未成功 · 错误码 HTTP 404` : `Could not open ${pageUrl} · Error code HTTP 404`,
    }]);
  });

  it.each(languages)('② r6: a turn with only auto-load records shows the seconds and no button (%s)', (language) => {
    setupStore(language, 'standard');
    render(<TurnCard turn={projectStepTurn([autoLoadRecord, skippedPeer])} sessionId={SESSION_ID} defaultExpanded />);
    const banner = screen.getByTestId('thinking-digest');
    expect(banner.querySelector('button')).toBeNull();
    expect(banner.textContent).toMatch(language === 'zh' ? /^已思考 \d+ 秒$/ : /^Thought for \d+s$/);
  });
});
