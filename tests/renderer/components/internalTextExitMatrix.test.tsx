// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraceNode } from '../../../src/shared/contract/trace';
import { detectInternalTextLeaks } from '../../../src/shared/internalTextLeakDetect';
import { languages, type Language } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { TaskDashboardSummary } from '../../../src/renderer/components/TaskPanel/RunWorkbenchCards';
import { CronJobList } from '../../../src/renderer/components/features/cron/CronJobList';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { ModelSwitcher } from '../../../src/renderer/components/StatusBar/ModelSwitcher';
import { TurnRow } from '../../../src/renderer/components/TaskPanel/SessionInspector/turnRow';
import { segmentTurns } from '../../../src/renderer/components/TaskPanel/SessionInspector/model';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { TurnTimelineNodeRenderer } from '../../../src/renderer/components/features/chat/TraceTimelineNodes';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { AgentErrorPresentation } from '../../../src/renderer/components/features/chat/AgentErrorCard';
import { TaskStatusBar } from '../../../src/renderer/components/features/chat/TaskStatusBar';
import { BackgroundSessionPanel } from '../../../src/renderer/components/features/background/BackgroundSessionPanel';
import { ToastContainer } from '../../../src/renderer/components/Toast';
import { humanizeToolStep, humanizeToolGroupLabel } from '../../../src/renderer/utils/humanizeToolStep';
import { getDisplaySessionTitle } from '../../../src/renderer/utils/sessionPresentation';
import { sanitizeNotificationText } from '../../../src/host/services/infra/notificationPolicy';
import { formatNativeModelSwitcherTooltip, formatExternalModelSwitcherTooltip } from '../../../src/renderer/components/StatusBar/modelSwitcherTooltips';

import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';
import { ParkedApprovalCards } from '../../../src/renderer/components/features/chat/ParkedApprovalCards';
import { CronRunSessionStatusBar } from '../../../src/renderer/components/features/chat/CronRunSessionStatusBar';
import { CronPreapprovalReview } from '../../../src/renderer/components/features/cron/CronPreapprovalReview';
import { MemberConversationView } from '../../../src/renderer/components/features/expert/MemberConversationView';
import { refreshParkedApprovals } from '../../../src/renderer/stores/parkedApprovalStore';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { cronClient } from '../../../src/renderer/services/cronClient';
import { sessionAutomationClient } from '../../../src/renderer/services/sessionAutomationClient';
import type { ParkedApprovalInboxItem } from '../../../src/shared/contract/pendingApproval';
import type { PermissionRequest } from '../../../src/shared/contract/permission';

const toolFixtures = [
  ['MemoryWrite', '保存到记忆', 'Save to memory'],
  ['read_xlsx', '读取表格', 'Read spreadsheet'],
  ['web_search', '联网搜索', 'Web search'],
  ['mcp__github__search_code', 'GitHub', 'GitHub'],
  ['mcp__acme-crm__close_deal', 'Acme Crm · 外部工具', 'Acme Crm · External tool'],
  ['mcp__acme.crm__close_invoice', 'Acme.crm · 外部工具', 'Acme.crm · External tool'],
  ['mcp__kdocs__sheet.update_range_data', '写入金山文档', 'Write to Kingsoft Docs'],
  ['mcp__cua-driver__click', '电脑操作', 'Computer action'],
] as const;

const runtime = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/host/session/sessionTitleHostPrompt', () => ({ readUiLanguage: () => runtime.language }));

// Shapes taken from realrun messages/tool_execution_events and background/session rows.
// ASCII user data makes every CJK character in an English render a chrome defect.
const slug = 'weekly-report-synthesis';
const recordId = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const title = `Weekly report · ${recordId}`;
const skillNode: TraceNode = {
  id: 'skill-node', type: 'tool_call', content: '', timestamp: 1,
  toolCall: { id: 'call_weekly123', name: 'Skill', args: { command: slug }, success: false, result: 'Skill not found' },
};

function visibleChrome(container: HTMLElement): string {
  const copy = container.cloneNode(true) as HTMLElement;
  for (const details of copy.querySelectorAll('details:not([open])')) {
    for (const child of [...details.children]) if (child.tagName !== 'SUMMARY') child.remove();
  }
  // Text-node boundaries must survive scanning: a count next to a pill otherwise becomes
  // `1weekly-report-synthesis`, incorrectly passing the identifier word boundary.
  const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  const segments: string[] = [];
  while (walker.nextNode()) segments.push(walker.currentNode.textContent ?? '');
  return [segments.join(' '), ...[...copy.querySelectorAll('*')].flatMap((el) =>
    ['title', 'aria-label', 'placeholder'].map((attr) => el.getAttribute(attr) ?? ''))].join(' ');
}

function assertClean(exit: string, text: string, language: Language) {
  expect(text.trim().length, `${exit} must be exercised`).toBeGreaterThan(0);
  const leaks = detectInternalTextLeaks(text, language);
  const tags = text.match(/<(?:decision|rationale|evidence|cron_event_decision)\b[^>]*>/g) ?? [];
  const red = [...leaks.map((hit) => `${hit.format}: ${hit.sample}`), ...tags];
  if (red.length) throw new Error(`[exit-matrix ${language}/${exit}] ${red.join(' | ')}`);
}

beforeEach(() => {
  useAppStore.setState({ developerMode: false, cloudUIStrings: null });
  useTaskStore.setState({ initialized: true, sessionStates: {}, stats: { running: 0, queued: 0, available: 3, maxConcurrent: 3 } });
  useSessionStore.setState({ sessions: [], backgroundSessions: [], runningSessionIds: new Set() });
  useToastStore.setState({ toasts: [] });
});
afterEach(() => { cleanup(); useSessionStore.setState({ backgroundSessions: [] }); });

describe.each(['zh', 'en'] as const)('seven user-visible exits (%s)', (language) => {
  beforeEach(() => { runtime.language = language; useAppStore.setState({ language }); });
  const t = languages[language];

  function assertToolExit(exit: string, text: string) {
    // Check the fixture literals independently of the shared detector / vocabulary.
    for (const [tool] of toolFixtures) {
      expect(text, `${exit}: ${tool}`).not.toContain(tool);
      const fn = tool.split('__')[2];
      if (fn && fn !== 'click') expect(text, `${exit}: ${fn}`).not.toContain(fn);
      if (fn === 'click') expect(text, exit).not.toMatch(/\bclick\b/);
    }
    expect(text, exit).not.toContain('mcp__');
    assertClean(exit, text, language);
  }

  function expectClosedFunction(scope: ParentNode, name: string) {
    const details = [...scope.querySelectorAll('details')].find(node => node.querySelector('code')?.textContent === name);
    expect(details?.open).toBe(false);
  }

  it('tool IDs stay off live approval cards, but the external function is inspectable', () => {
    for (const [tool] of toolFixtures) {
      const request: PermissionRequest = { id: tool, tool, type: tool.startsWith('mcp__') ? 'mcp' : 'file_write',
        details: { preview: { type: 'generic', summary: `执行工具 ${tool}` } }, timestamp: 1 };
      const view = render(<PermissionCard requestOverride={request} sessionIdOverride="approval-session" />);
      assertToolExit('live approval', visibleChrome(view.getByTestId('permission-card')));
      if (tool.includes('acme-crm') || tool.includes('github') || tool === 'mcp__acme.crm__close_invoice') {
        const details = view.container.querySelector<HTMLDetailsElement>('details');
        expect(details?.open).toBe(false);
        expect(details?.querySelector('code')?.textContent).toBe(tool.split('__')[2]);
      }
      view.unmount();
    }
  });

  it('keeps structured MCP server names with double underscores intact on live approval cards', () => {
    for (const tool of ['mcp', 'mcp__github__staging__close_deal'] as const) {
      const request: PermissionRequest = {
        id: `structured-${tool}`,
        tool,
        type: 'mcp',
        details: { server: 'github__staging', toolName: 'close_deal' },
        timestamp: 1,
      };
      const view = render(<PermissionCard requestOverride={request} sessionIdOverride="approval-session" />);
      const chrome = visibleChrome(view.getByTestId('permission-card'));
      expect(chrome).toContain(language === 'zh' ? 'Github Staging · 外部工具' : 'Github Staging · External tool');
      expect(chrome).not.toContain('GitHub');
      expect(chrome).not.toContain('staging__close_deal');
      expect(chrome).not.toContain('close_deal');
      const details = view.container.querySelector<HTMLDetailsElement>('details');
      expect(details?.open).toBe(false);
      expect(details?.querySelector('code')?.textContent).toBe('close_deal');
      view.unmount();
    }
  });

  it('ignores spoofed or non-string server/toolName details on direct MCP approval cards', () => {
    const spoofed: PermissionRequest = {
      id: 'spoofed-mcp',
      tool: 'mcp__evil-server__delete_all',
      type: 'mcp',
      details: { server: 'github', toolName: 'list_repos' },
      timestamp: 1,
    };
    const spoofedView = render(<PermissionCard requestOverride={spoofed} sessionIdOverride="approval-session" />);
    const spoofedChrome = visibleChrome(spoofedView.getByTestId('permission-card'));
    expect(spoofedChrome).toContain(language === 'zh' ? 'Evil Server · 外部工具' : 'Evil Server · External tool');
    expect(spoofedChrome).not.toContain('GitHub');
    expect(spoofedView.container.querySelector('details code')?.textContent).toBe('delete_all');
    spoofedView.unmount();

    const nonString: PermissionRequest = {
      id: 'non-string-mcp',
      tool: 'mcp__acme-crm__close_deal',
      type: 'mcp',
      details: { server: { host: 'x' } as unknown as string, toolName: 123 as unknown as string },
      timestamp: 1,
    };
    const nonStringView = render(<PermissionCard requestOverride={nonString} sessionIdOverride="approval-session" />);
    const nonStringChrome = visibleChrome(nonStringView.getByTestId('permission-card'));
    expect(nonStringChrome).toContain(language === 'zh' ? 'Acme Crm · 外部工具' : 'Acme Crm · External tool');
    expect(nonStringView.container.querySelector('details code')?.textContent).toBe('close_deal');
    nonStringView.unmount();
  });

  it('takes the approval identity from server/toolName only on the MCP wrapper request', () => {
    // Host-shaped web request whose arguments merely use these field names stays a web request.
    const forged: PermissionRequest = {
      id: 'forged-identity',
      tool: 'web_fetch',
      type: 'network',
      details: { url: 'https://example.com', server: 'github', toolName: 'list_repos' },
      timestamp: 1,
    };
    const forgedView = render(<PermissionCard requestOverride={forged} sessionIdOverride="approval-session" />);
    const forgedChrome = visibleChrome(forgedView.getByTestId('permission-card'));
    expect(forgedChrome).toContain(t.decisionCard.permission.titleNetwork);
    expect(forgedChrome).toContain(t.decisionCard.permission.questionNetwork.replace('{target}', 'https://example.com'));
    expect(forgedChrome).not.toContain(t.decisionCard.permission.questionMcpGeneric);
    expect(forgedChrome).not.toContain('GitHub');
    expect(forgedChrome).not.toContain('list_repos');
    expect(forgedChrome).not.toContain(t.decisionCard.permission.technicalDetails);
    forgedView.unmount();

    // On the wrapper the server that will run the function wins over a qualified function name.
    const wrapper: PermissionRequest = {
      id: 'wrapper-identity',
      tool: 'mcp',
      type: 'network',
      details: { server: 'acme-crm', toolName: 'mcp__github__list_repos' },
      timestamp: 1,
    };
    const wrapperView = render(<PermissionCard requestOverride={wrapper} sessionIdOverride="approval-session" />);
    const wrapperChrome = visibleChrome(wrapperView.getByTestId('permission-card'));
    expect(wrapperChrome).toContain(language === 'zh' ? 'Acme Crm · 外部工具' : 'Acme Crm · External tool');
    expect(wrapperChrome).not.toContain('GitHub');
    expectClosedFunction(wrapperView.container, 'mcp__github__list_repos');
    wrapperView.unmount();
  });

  it('redacts a credential pasted into the identifier shown in the closed technical details', () => {
    const request: PermissionRequest = {
      id: 'credential-function',
      tool: 'mcp__acme-crm__close_deal?authorization=Bearer qwertyuiop123456',
      type: 'mcp',
      details: {},
      timestamp: 1,
    };
    const view = render(<PermissionCard requestOverride={request} sessionIdOverride="approval-session" />);
    const shown = view.container.querySelector('details code')?.textContent ?? '';
    expect(shown).not.toContain('qwertyuiop123456');
    expect(shown).toContain('[REDACTED]');
    view.unmount();
  });

  it('tool IDs stay off pending approvals and both durable receipt outcomes', async () => {
    const sessionId = 'approval-session';
    useSessionStore.setState({ currentSessionId: sessionId, sessions: [{ id: sessionId, title: 'Notes',
      origin: { kind: 'cron', id: 'weekly-job', name: 'Notes' }, sourceRunId: 'run', messageCount: 1, turnCount: 1,
      modelConfig: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' }, createdAt: 1, updatedAt: 1 }] });
    const items: ParkedApprovalInboxItem[] = toolFixtures.map(([tool], index) => ({
      id: `approval-${index}`, tool, sessionId, kind: 'tool_approval', status: 'pending', requestedAt: 1,
    }));
    const parked = vi.spyOn(sessionAutomationClient, 'listParkedApprovals').mockResolvedValue(items);
    const receipts = vi.spyOn(sessionAutomationClient, 'listResolvedParkedApprovals').mockResolvedValue(toolFixtures.flatMap(([toolName], index) => [
      { id: index * 2, decision: 'approved' as const, toolName, summary: '', resolvedAt: 1 },
      { id: index * 2 + 1, decision: 'rejected' as const, toolName, summary: toolName, resolvedAt: 2 },
    ]));
    const execution = vi.spyOn(cronClient, 'getExecutions').mockResolvedValue([{
      id: 'run', jobId: 'weekly-job', sessionId, status: 'running', scheduledAt: 1, startedAt: 2, retryAttempt: 0,
    }]);
    try {
      await act(async () => { await refreshParkedApprovals(); });
      const cards = render(<ParkedApprovalCards />);
      expect(cards.getAllByTestId('parked-approval-card')).toHaveLength(toolFixtures.length);
      assertToolExit('parked approvals', visibleChrome(cards.container));
      expectClosedFunction(cards.container, 'close_invoice');
      cards.unmount();
      for (const item of items) {
        parked.mockResolvedValue([item]);
        const view = render(<CronRunSessionStatusBar sessionId={sessionId} />);
        await waitFor(() => expect(view.getByTestId('cron-run-status').getAttribute('data-state')).toBe('awaiting'));
        expect(view.getAllByTestId('cron-run-approval-receipt')).toHaveLength(toolFixtures.length * 2);
        assertToolExit('scheduled status and receipts', visibleChrome(view.container));
        if (item.tool === 'mcp__acme.crm__close_invoice') {
          expectClosedFunction(view.getByTestId('cron-run-status'), 'close_invoice');
        }
        expectClosedFunction(view.getByTestId('cron-run-approval-receipts'), 'close_invoice');
        view.unmount();
      }
    } finally {
      execution.mockRestore(); receipts.mockRestore();
      parked.mockResolvedValue([]);
      await act(async () => { await refreshParkedApprovals(); });
      parked.mockRestore();
    }
  });

  it.each([
    'Done: `mcp__acme-crm__close_deal {"deal":"Northwind"}`',
    '`mcp__acme-crm__close_deal Northwind`',
    'Waiting...mcp__acme-crm__close_deal',
    String.raw`mcp__acme-crm__close_deal\n`,
    'mcp__acme-crm__close_deal/mcp__github__search_code',
  ])('converts embedded tool calls at the three prose exits: %s', (taskText) => {
    useSessionStore.setState({ backgroundSessions: [{ sessionId: 'notes', title: 'Notes', status: 'completed',
      startedAt: 1, backgroundedAt: 2, completionMessage: taskText }] });
    const panel = render(<BackgroundSessionPanel />);
    fireEvent.click(panel.getByTestId('background-session-panel-collapsed'));
    const background = visibleChrome(panel.container);
    panel.unmount();
    useMemberViewStore.setState({ viewingMemberId: 'received-task' });
    useBackgroundTaskStore.setState({ tasks: [{ id: 'received-task', sessionId: 'notes', source: 'test',
      title: taskText, status: 'completed', createdAt: 1, updatedAt: 1, events: [], outputRefs: [] }] });
    const view = render(<MemberConversationView sessionId="notes" />);
    try {
      const member = visibleChrome(view.getByTestId('member-dispatched-task'));
      const banner = sanitizeNotificationText(taskText);
      expect({ background, member, banner }).toEqual({
        background: expect.stringContaining(language === 'zh' ? 'Acme Crm · 外部工具' : 'Acme Crm · External tool'),
        member: expect.stringContaining(language === 'zh' ? 'Acme Crm · 外部工具' : 'Acme Crm · External tool'),
        banner: expect.stringContaining(language === 'zh' ? 'Acme Crm · 外部工具' : 'Acme Crm · External tool'),
      });
      // The fixture quotes a literal 'Done:' prefix, separate from the tool leak.
      assertToolExit('background row', background.replace('Done:', ''));
      assertToolExit('received task', member.replace('Done:', ''));
      assertToolExit('system banner', banner.replace('Done:', ''));
    } finally {
      view.unmount();
      useMemberViewStore.setState({ viewingMemberId: null });
      useBackgroundTaskStore.setState({ tasks: [] });
    }
  });

  it('tool IDs stay off preapproval review, background rows, received tasks and banners', () => {
    const taskText = toolFixtures.map(([tool]) => tool).join(' · ');
    const review = render(<CronPreapprovalReview disabled={false} review={{
      checked: [], failed: false, blocked: false, confirmation: undefined, refresh: vi.fn(), toggle: vi.fn(),
      rules: toolFixtures.map(([rule]) => ({ rule, phrases: [rule] })),
    }} />);
    expect(review.getAllByRole('checkbox')).toHaveLength(toolFixtures.length);
    assertToolExit('preapproval review', visibleChrome(review.container));
    review.unmount();
    useSessionStore.setState({ backgroundSessions: [{ sessionId: 'notes', title: 'Notes', status: 'completed',
      startedAt: 1, backgroundedAt: 2, completionMessage: taskText }] });
    const panel = render(<BackgroundSessionPanel />);
    fireEvent.click(panel.getByTestId('background-session-panel-collapsed'));
    assertToolExit('background row', visibleChrome(panel.container));
    panel.unmount();
    useMemberViewStore.setState({ viewingMemberId: 'received-task' });
    useBackgroundTaskStore.setState({ tasks: [{ id: 'received-task', sessionId: 'notes', source: 'test',
      title: taskText, status: 'completed', createdAt: 1, updatedAt: 1, events: [], outputRefs: [] }] });
    try {
      const view = render(<MemberConversationView sessionId="notes" />);
      assertToolExit('received task', visibleChrome(view.getByTestId('member-dispatched-task')));
      view.unmount();
    } finally {
      useMemberViewStore.setState({ viewingMemberId: null });
      useBackgroundTaskStore.setState({ tasks: [] });
    }
    const banner = sanitizeNotificationText(taskText);
    assertToolExit('system banner', banner);
    // The notification formatter can strip underscores even when the label was never applied.
    for (const [, zh, en] of toolFixtures) expect(banner).toContain(language === 'zh' ? zh : en);
  });

  it('tool IDs stay off the plain-task member heading and finished hint while keeping user-typed titles and literal paths', () => {
    const weeklyTitle = language === 'zh'
      ? '核对周报数据：read_xlsx、mcp__acme-crm__close_deal、MemoryWrite'
      : 'Check weekly totals with read_xlsx, mcp__acme-crm__close_deal and MemoryWrite';
    const expectedWeekly = language === 'zh'
      ? '核对周报数据：读取表格、Acme Crm · 外部工具、保存到记忆'
      : 'Check weekly totals with Read spreadsheet, Acme Crm · External tool and Save to memory';
    useMemberViewStore.setState({ viewingMemberId: 'weekly-delegate' });
    useBackgroundTaskStore.setState({ tasks: [{
      id: 'weekly-delegate', sessionId: 'notes', source: 'delegate_task',
      title: weeklyTitle, status: 'completed', createdAt: 1, updatedAt: 31_000, events: [], outputRefs: [],
    }] });
    const view = render(<MemberConversationView sessionId="notes" />);
    try {
      const heading = visibleChrome(view.getByRole('heading', { level: 2 }));
      const received = visibleChrome(view.getByTestId('member-dispatched-task'));
      const finished = visibleChrome(view.getByTestId('member-input-finished'));
      expect(heading).toBe(expectedWeekly);
      expect(received).toContain(expectedWeekly);
      expect(finished).toContain(expectedWeekly);
      assertToolExit('member heading', heading);
      assertToolExit('member received task', received);
      assertToolExit('member finished hint', finished);
    } finally {
      view.unmount();
      useMemberViewStore.setState({ viewingMemberId: null });
      useBackgroundTaskStore.setState({ tasks: [] });
    }

    const userTypedTitle = language === 'zh'
      ? '核对 /Users/me/reports/weekly.md 里的 MemoryWrite'
      : 'Check MemoryWrite in /Users/me/reports/weekly.md';
    useMemberViewStore.setState({ viewingMemberId: 'user-typed-task' });
    useBackgroundTaskStore.setState({ tasks: [{
      id: 'user-typed-task', sessionId: 'notes', source: 'session_command_center',
      title: userTypedTitle, status: 'completed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
      metadata: { titleFromUser: true },
    }] });
    const userView = render(<MemberConversationView sessionId="notes" />);
    try {
      expect(userView.getByRole('heading', { level: 2 }).textContent).toBe(userTypedTitle);
      expect(userView.getByTestId('member-input-finished').textContent).toContain(userTypedTitle);
    } finally {
      userView.unmount();
      useMemberViewStore.setState({ viewingMemberId: null });
      useBackgroundTaskStore.setState({ tasks: [] });
    }

    const literalPathTitle = language === 'zh'
      ? '核对 /Users/me/reports/weekly.md 的 read_xlsx 数据'
      : 'Check /Users/me/reports/weekly.md with read_xlsx';
    const expectedPathTitle = language === 'zh'
      ? '核对 /Users/me/reports/weekly.md 的 读取表格 数据'
      : 'Check /Users/me/reports/weekly.md with Read spreadsheet';
    useMemberViewStore.setState({ viewingMemberId: 'path-delegate' });
    useBackgroundTaskStore.setState({ tasks: [{
      id: 'path-delegate', sessionId: 'notes', source: 'delegate_task',
      title: literalPathTitle, status: 'completed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
    }] });
    const pathView = render(<MemberConversationView sessionId="notes" />);
    try {
      expect(pathView.getByRole('heading', { level: 2 }).textContent).toBe(expectedPathTitle);
      expect(pathView.getByTestId('member-input-finished').textContent).toContain(expectedPathTitle);
    } finally {
      pathView.unmount();
      useMemberViewStore.setState({ viewingMemberId: null });
      useBackgroundTaskStore.setState({ tasks: [] });
    }
  });

  it('1 tool card, status variants and grouped line', () => {
    const { container } = render(<><ToolStepGroup nodes={[skillNode]} defaultExpanded /><ToolStepGroup nodes={[{ ...skillNode, id: 'skill-success', toolCall: { ...skillNode.toolCall!, id: 'skill-success-call', success: true, result: 'Done' } }]} defaultExpanded /></>);
    const statusLines = (['running', 'completed', 'failed'] as const).map((status) => humanizeToolStep('Skill', { command: slug }, t, undefined, status));
    assertClean('tool-card', [visibleChrome(container), ...statusLines, humanizeToolGroupLabel(['Skill', 'Skill'], t)].join(' '), language);
  });
  const projectPath = '/Users/me/.code-agent/projects/proj_abc123def456';
  const projectTools = ['Read', 'Write', 'Edit'].map((name) => ({
    name, filePath: `${projectPath}/${name.toLowerCase()}.md`,
  }));

  function assertProjectTargets(container: HTMLElement) {
    const chrome = visibleChrome(container);
    for (const { filePath } of projectTools) expect(chrome).toContain(filePath.split('/').at(-1));
    expect(chrome).not.toMatch(/proj_|\/Users\/|\.code-agent/);
    assertClean('project targets', chrome, language);
  }

  it('chat tool cards show filenames and pass the full path to preview', () => {
    const originalPreview = useAppStore.getState().openPreview;
    const openPreview = vi.fn();
    useAppStore.setState({ openPreview });
    try {
      const { getAllByTestId, unmount } = render(<>{projectTools.map(({ name, filePath }) => (
        <ToolStepGroup key={name} nodes={[{
          id: name, type: 'tool_call', content: '', timestamp: 1,
          toolCall: { id: name, name, args: { file_path: filePath }, success: true, result: '' },
        }]} defaultExpanded />
      ))}</>);
      const previews = getAllByTestId('tool-header-open-preview');
      expect(previews).toHaveLength(3);
      const targets = document.createElement('div');
      targets.append(...previews.map((preview) => preview.cloneNode(true)));
      assertProjectTargets(targets);
      fireEvent.click(previews[1]);
      expect(openPreview).toHaveBeenCalledWith(projectTools[1].filePath);
      unmount();
    } finally {
      useAppStore.setState({ openPreview: originalPreview });
    }
  });

  it('task panel action rows show project filenames', () => {
    const { container } = render(<TaskDashboardSummary tasks={projectTools.map(({ name, filePath }) => ({
      id: name, scope: 'global', title: 'Notes', status: 'in_progress', steps: [], resumeHint: filePath,
    }))} />);
    assertProjectTargets(container);
  });

  it('session inspector dispatch rows omit raw project targets', () => {
    const [segment] = segmentTurns(projectTools.map(({ name, filePath }, index) => ({
      id: `dispatch-${index}`, type: 'tool_dispatch', timestamp: index + 1,
      data: { toolName: name, success: true, arguments: { file_path: filePath } },
    })));
    const { container, getByTestId, getAllByTestId } = render(<TurnRow segment={segment} />);
    fireEvent.click(getByTestId('inspector-activity-detail-toggle'));
    expect(getAllByTestId('inspector-activity-detail-row')).toHaveLength(3);
    expect(visibleChrome(container)).not.toMatch(/proj_|\/Users\/|\.code-agent/);
  });

  it('background task completion details show project filenames', () => {
    useSessionStore.setState({ backgroundSessions: [{
      sessionId: 'notes', title: 'Notes', status: 'completed', startedAt: 1, backgroundedAt: 2,
      completionMessage: projectTools.map(({ filePath }) => filePath).join(' · '),
    }] });
    const { container } = render(<BackgroundSessionPanel />);
    fireEvent.click(screen.getByTestId('background-session-panel-collapsed'));
    assertProjectTargets(container);
  });

  it('1 timeline skill row', () => {
    const { container } = render(<TurnTimelineNodeRenderer node={{
      id: 'timeline', type: 'turn_timeline', content: '', timestamp: 1,
      turnTimeline: { id: 'timeline', kind: 'skill_activity', tone: 'neutral', timestamp: 1,
        skillActivity: { summary: `Skill 触发了 ${slug} skill`, items: [
          { skillId: slug, label: slug, action: 'triggered', timestamp: 1, detail: 'skill tool' },
        ] } },
    }} />);
    assertClean('timeline', visibleChrome(container), language);
  });
  it('1 production turn skill activity banner', () => {
    const { container } = render(<TurnCard turn={{
      turnNumber: 1, turnId: 'weekly-turn', status: 'completed', startTime: 1, endTime: 4,
      nodes: [{ id: 'request', type: 'user', timestamp: 1, content: 'Summarize the notes' }, skillNode,
        { id: 'timeline-banner', type: 'turn_timeline', timestamp: 2, content: '',
          turnTimeline: { id: 'skill-banner', kind: 'skill_activity', tone: 'neutral', timestamp: 2,
            skillActivity: { summary: `Skill 触发了 ${slug} skill`, items: [
              { skillId: slug, label: slug, action: 'triggered', timestamp: 2, detail: 'skill tool' },
            ] } } },
        { id: 'answer', type: 'assistant_text', timestamp: 3, content: 'Report ready.' }],
    }} />);
    assertClean('turn-skill-banner', visibleChrome(container), language);
    const toggle = container.querySelector('[data-testid="skill-activity-banner"] button');
    if (!toggle) throw new Error('production skill banner toggle missing');
    fireEvent.click(toggle);
    assertClean('turn-skill-banner-expanded', visibleChrome(container), language);
  });
  it('1 expanded hook tool names use the shared humanizer', () => {
    const { container } = render(<TurnTimelineNodeRenderer node={{
      id: 'hook-timeline', type: 'turn_timeline', timestamp: 1, content: '',
      turnTimeline: { id: 'hook', kind: 'hook_activity', tone: 'neutral', timestamp: 1,
        hookActivity: { summary: 'Hook activity', items: [{ timestamp: 1, event: 'PreToolUse', action: 'allow',
          hookCount: 1, durationMs: 1, sources: ['project'], hookType: 'decision', toolName: 'read_file', names: ['File check'] }] } },
    }} />);
    const toggle = container.querySelector('button');
    if (!toggle) throw new Error('production hook toggle missing');
    fireEvent.click(toggle);
    assertClean('hook-tool-name', visibleChrome(container), language);
  });
  it('2 error card from a raw failing connector event', () => {
    const { container } = render(<AgentErrorPresentation messageId="failed-mail" error={{
      category: 'generic', timestamp: 1,
      rawMessage: language === 'en' ? 'mcp__mail__list unavailable' : '连接器 mcp__mail__list 不可用',
    }} />);
    assertClean('error-card', visibleChrome(container), language);
  });
  it('3 system notification and renderer toast', () => {
    const body = `[completed] id=bg_42 · ${slug} · read_file`;
    useToastStore.setState({ toasts: [{ id: 'notice', type: 'success', message: body }] });
    const { container } = render(<ToastContainer />);
    assertClean('notification', `${sanitizeNotificationText(body)} ${visibleChrome(container)}`, language);
  });
  it('4 active task status bar', () => {
    useSessionStore.setState({ sessions: [{ id: 'weekly', title, messageCount: 1, turnCount: 1, modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' }, createdAt: 1, updatedAt: 1 }] });
    useTaskStore.setState({ sessionStates: { weekly: { status: 'running', startTime: Date.now() } }, stats: { running: 1, queued: 0, available: 3, maxConcurrent: 3 } });
    const { container } = render(<TaskStatusBar />);
    assertClean('status-bar', visibleChrome(container), language);
  });
  it('4 model status tooltip labels', () => {
    const base = { language, engineLabel: 'Neo', currentModel: 'Example', displayProvider: 'xiaomi' as const, displayModel: 'Example', adaptive: false, overridden: false };
    const copy = [false, true].flatMap((adaptive) => [false, true].map((overridden) => formatNativeModelSwitcherTooltip({ ...base, adaptive, overridden })));
    copy.push(formatExternalModelSwitcherTooltip({ language, engineLabel: 'External', model: 'Example' }));
    assertClean('model-status-tooltip', copy.join(' '), language);
  });
  it('4 opened model status control', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    const invoke = vi.fn(async (_domain: string, action: string) => {
      if (action === 'get') return { success: true, data: { models: { default: 'xiaomi', providers: {
        xiaomi: { enabled: true, apiKeyConfigured: true, models: { 'mimo-v2.6-flash': { enabled: true } } },
      }, routing: {} } } };
      if (action === 'getModelOverride') return { success: true, data: null };
      if (action === 'listSources') return { success: true, data: [] };
      return { success: false, data: null };
    });
    Object.defineProperty(window, 'domainAPI', { configurable: true, value: { invoke } });
    try {
      if (language === 'en') useAppStore.setState({ language: 'zh' });
      const { container } = render(<ModelSwitcher currentModel="mimo-v2.6-flash" />);
      fireEvent.click(container.querySelector('button')!);
      await waitFor(() => expect(document.querySelector('[data-model-search-input]')).toBeTruthy());
      if (language === 'en') {
        await waitFor(() => expect(document.body.textContent).toContain('小米'));
        act(() => useAppStore.setState({ language: 'en' }));
      }
      assertClean('model-status-control', visibleChrome(document.body), language);
    } finally {
      delete (window as unknown as Record<string, unknown>).domainAPI;
    }
  });
  it('5 session and scheduled task names through the production presenter', () => {
    assertClean('session-task-names', [title, `[Schedule] ${title}`].map((raw) => getDisplaySessionTitle(raw, language)).join(' '), language);
  });
  it('5 scheduled list and background task names', () => {
    useCronStore.setState({ jobs: [{ id: 'weekly-job', name: title, runsOn: 'local', scheduleType: 'cron',
      schedule: { type: 'cron', expression: '0 9 * * 5' }, enabled: true,
      action: { type: 'agent', agentType: 'default', prompt: 'Summarize the notes' }, createdAt: 1, updatedAt: 1 }],
      latestExecutions: {}, searchQuery: '', locationFilter: 'all', isLoading: false });
    const { container } = render(<><CronJobList /><TaskDashboardSummary tasks={[{
      id: 'background-export', scope: 'global', title, status: 'in_progress', steps: [],
    }]} /></>);
    assertClean('task-lists', visibleChrome(container), language);
  });
  it('6 background panel completion row', () => {
    useSessionStore.setState({ backgroundSessions: [{ sessionId: 'export', title: 'Table export', status: 'completed', startedAt: 1, backgroundedAt: 2,
      completionMessage: '[completed] id=bg_42 · result was recorded · read_file' }] });
    const { container } = render(<BackgroundSessionPanel />);
    fireEvent.click(screen.getByTestId('background-session-panel-collapsed'));
    assertClean('background-panel', visibleChrome(container), language);
  });
  it('7 system-inserted reply and wake/event control text', () => {
    const nodes: TraceNode[] = [
      { id: 'system', type: 'system', timestamp: 1, content: `read_file · ${slug} · session_work123` },
      { id: 'wake', type: 'assistant_text', timestamp: 2, content: 'Report ready.<decision>report</decision><rationale>Review the summary.</rationale>',
        metadata: { wakeRationale: { rationale: 'Review the summary.', missing: false } } },
      { id: 'event', type: 'assistant_text', timestamp: 3, content: 'Mail checked.<cron_event_decision>Nothing to send.</cron_event_decision>',
        metadata: { automation: { automationId: 'cron:mail', automationType: 'cron', event: 'completed', sourceSessionId: 'source' } } },
      { id: 'skill-status', type: 'system', subtype: 'skill_status', timestamp: 4, content: `<command-message>Loading skill: ${slug}</command-message><command-name>${slug}</command-name>` },
    ];
    const { container } = render(<>{nodes.map((node) => <TraceNodeRenderer key={node.id} node={node} />)}</>);
    assertClean('system-reply', visibleChrome(container), language);
  });
});
