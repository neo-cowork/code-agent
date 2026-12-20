// @vitest-environment jsdom
import * as projectClient from '../../../src/renderer/services/projectClient';
import { tagClient } from '../../../src/renderer/services/tagClient';
import { useNeoWorkCardContinuationSend } from '../../../src/renderer/components/features/chat/useNeoWorkCardContinuationSend';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  CreateNeoWorkCardDraftRequest,
  CreateNeoWorkCardDraftResult,
  NeoWorkCardDelta,
  NeoWorkCardDetail,
  NeoWorkCardPriority,
  NeoWorkCardStatus,
} from '../../../src/shared/contract/tag';
import { ProjectCollaborationPanel } from '../../../src/renderer/components/features/projectCollaboration/ProjectCollaborationPanel';
import { ProjectCollaborationDetailPane } from '../../../src/renderer/components/features/projectCollaboration/ProjectCollaborationDetailPane';
import { ProjectCollaborationPage } from '../../../src/renderer/components/features/projectCollaboration/ProjectCollaborationPage';
import {
  compareNeoTopicsByDueAt,
  compareNeoTopicsByPriority,
  formatRequesterLabel,
} from '../../../src/renderer/components/features/projectCollaboration/projectCollaborationData';
import { useNeoWorkCardStore, NEO_WORK_CARD_LIVE_REFRESH_MS } from '../../../src/renderer/stores/neoWorkCardStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useToastStore } from '../../../src/renderer/hooks/useToast';

const defaultCreateAndRun = useNeoWorkCardStore.getState().createAndRun;
const defaultLoadForProject = useNeoWorkCardStore.getState().loadForProject;
const defaultSwitchSession = useSessionStore.getState().switchSession;
const defaultCreateSession = useSessionStore.getState().createSession;
const defaultDeleteSession = useSessionStore.getState().deleteSession;

afterEach(() => {
  cleanup();
  useNeoWorkCardStore.setState({
    detailsById: {},
    loadingProjectIds: {},
    lastErrorByProjectId: {},
    continuationTarget: null,
    createAndRun: defaultCreateAndRun,
    loadForProject: defaultLoadForProject,
  });
  useSessionStore.setState({
    currentSessionId: null,
    sessions: [],
    runningSessionIds: new Set<string>(),
    messages: [],
    switchSession: defaultSwitchSession,
    createSession: defaultCreateSession,
    deleteSession: defaultDeleteSession,
  });
  useToastStore.setState({ toasts: [] });
});

function makeDelta(over: Partial<NeoWorkCardDelta> = {}): NeoWorkCardDelta {
  return {
    id: over.id ?? 'delta-1',
    workCardId: over.workCardId ?? 'card-1',
    runId: over.runId ?? 'run-1',
    conversationId: over.conversationId,
    completed: over.completed ?? [],
    changedFiles: over.changedFiles ?? [],
    decisions: over.decisions ?? [],
    openQuestions: over.openQuestions ?? [],
    risks: over.risks ?? [],
    memoryCandidates: over.memoryCandidates ?? [],
    nextStep: over.nextStep,
    createdAt: over.createdAt ?? 130,
  };
}

function makeDetail(input: {
  id: string;
  title?: string;
  status?: NeoWorkCardStatus;
  requesterUserId?: string;
  updatedAt?: number;
  priority?: NeoWorkCardPriority;
  dueAt?: number | null;
  blockedReason?: string | null;
  deltas?: NeoWorkCardDelta[];
  memoryPending?: boolean;
}): NeoWorkCardDetail {
  return {
    workCard: {
      id: input.id,
      projectId: 'project-1',
      sourceConversationId: 'session-1',
      sourceTurnId: `turn-${input.id}`,
      requesterUserId: input.requesterUserId ?? 'user-1',
      title: input.title ?? `topic ${input.id}`,
      status: input.status ?? 'working',
      priority: input.priority,
      dueAt: input.dueAt ?? null,
      blockedReason: input.blockedReason ?? null,
      currentRevisionId: `rev-${input.id}`,
      approvedRevisionId: null,
      createdAt: 100,
      updatedAt: input.updatedAt ?? 120,
    },
    currentRevision: {
      id: `rev-${input.id}`,
      workCardId: input.id,
      revisionNumber: 1,
      intent: 'implement',
      taskSummary: `${input.title ?? input.id} 的任务`,
      readScope: {
        mode: 'selected_context', projectId: 'project-1', conversationIds: [], messageIds: [],
        artifactIds: [], fileGlobs: [], memoryEntryIds: [], notes: [],
      },
      writeScope: {
        mode: 'none', projectId: 'project-1', allowedPaths: [], canCreateFiles: false,
        canModifyFiles: false, canWriteProjectMemory: false, externalDestinations: [], notes: [],
      },
      modelIntent: { mode: 'inherit_current' },
      memoryPlan: { mode: 'none', entries: [], notes: [] },
      expectedOutputs: [], risks: [], assumptions: [],
      createdByUserId: input.requesterUserId ?? 'user-1',
      createdAt: 100,
    },
    approvedRevision: null,
    revisions: [],
    approvals: [],
    deltas: input.deltas ?? [],
    resultReviews: [],
    memoryCandidates: input.memoryPending ? [{
      id: 'mem-1', workCardId: input.id, projectId: 'project-1', revisionId: `rev-${input.id}`,
      deltaId: 'delta-1', kind: 'workflow_convention', text: '记忆候选X', source: 'result_review',
      status: 'pending', createdAt: 130, decidedByUserId: null, decidedAt: null,
      rejectionReason: null, writtenAt: null, writtenMemoryKey: null,
    }] : [],
  };
}

describe('formatRequesterLabel', () => {
  it('shows the current user as 我, others as their id', () => {
    expect(formatRequesterLabel('user-1', { id: 'user-1', name: '产品负责人' })).toBe('我 · 产品负责人');
    expect(formatRequesterLabel('user-1', { id: 'user-1' })).toBe('我');
    expect(formatRequesterLabel('user-2', { id: 'user-1', name: '产品负责人' })).toBe('user-2');
    expect(formatRequesterLabel('user-2', null)).toBe('user-2');
  });
});

describe('ProjectCollaborationPanel = @neo topic 目录', () => {
  it('renders a flat topic list with phase + requester, not the old status-grouped dashboard', () => {
    const details = [
      makeDetail({ id: 'a', title: '做落地页', status: 'working', requesterUserId: 'user-1', updatedAt: 200 }),
      makeDetail({ id: 'b', title: '改配色', status: 'in_result_review', requesterUserId: 'user-2', updatedAt: 300 }),
    ];
    const html = renderToStaticMarkup(<ProjectCollaborationPanel projectId="project-1" details={details} />);

    expect(html).toContain('data-testid="neo-topic-directory"');
    expect(html).toContain('data-testid="neo-topic-row-a"');
    expect(html).toContain('data-testid="neo-topic-row-b"');
    expect(html).toContain('做落地页');
    expect(html).toContain('改配色');
    // 每条带发起人
    expect(html).toContain('user-2');
    // 相位标签，非旧 status 分组仪表盘
    expect(html).toContain('运行中');
    expect(html).toContain('已完成');
    // 退役的旧仪表盘区块彻底消失
    expect(html).not.toContain('data-testid="project-collab-section-overview"');
    expect(html).not.toContain('data-testid="project-collab-section-decisions"');
    expect(html).not.toContain('data-testid="project-collab-section-context-audit"');
    expect(html).not.toContain('上下文审计');
    expect(html).not.toContain('批准');
    expect(html).not.toContain('拒绝');
  });

  it('sorts topics by most recent activity (updatedAt desc)', () => {
    const details = [
      makeDetail({ id: 'old', title: '旧的', updatedAt: 100 }),
      makeDetail({ id: 'new', title: '新的', updatedAt: 900 }),
    ];
    const html = renderToStaticMarkup(<ProjectCollaborationPanel projectId="project-1" details={details} />);
    expect(html.indexOf('neo-topic-row-new')).toBeLessThan(html.indexOf('neo-topic-row-old'));
  });

  it('opens a topic detail with the inline checklist + memory candidate when a row is clicked', () => {
    const details = [
      makeDetail({
        id: 'a',
        title: '做落地页',
        status: 'in_result_review',
        deltas: [makeDelta({ completed: ['接好清单入口', 'Local Neo runtime run finished.'], changedFiles: ['src/x.tsx'] })],
        memoryPending: true,
      }),
    ];
    render(<ProjectCollaborationPanel projectId="project-1" details={details} />);
    fireEvent.click(screen.getByTestId('neo-topic-row-a'));

    const detail = screen.getByTestId('neo-topic-detail');
    expect(detail).toBeTruthy();
    expect(screen.getByTestId('neo-topic-detail-checklist').textContent).toContain('接好清单入口');
    // 内部生命周期标记不进清单
    expect(screen.getByTestId('neo-topic-detail-checklist').textContent).not.toContain('Local Neo runtime run finished');
    expect(screen.getByTestId('neo-topic-detail-memory').textContent).toContain('记忆候选X');
    // 无审批/范围/上下文审计区块
    expect(screen.queryByTestId('project-collab-detail-scope')).toBeNull();
    expect(detail.textContent).not.toContain('读取范围');
    expect(detail.textContent).not.toContain('接受结果');
  });

  it('filters topics by phase', () => {
    const details = [
      makeDetail({ id: 'run', title: '在跑的', status: 'working' }),
      makeDetail({ id: 'done', title: '完成的', status: 'completed' }),
    ];
    render(<ProjectCollaborationPanel projectId="project-1" details={details} />);
    fireEvent.click(screen.getByTestId('neo-topic-filter-done'));

    expect(screen.queryByTestId('neo-topic-row-done')).toBeTruthy();
    expect(screen.queryByTestId('neo-topic-row-run')).toBeNull();
  });

  it('shows an empty state when there are no topics', () => {
    const html = renderToStaticMarkup(<ProjectCollaborationPanel projectId="project-1" details={[]} />);
    expect(html).toContain('data-testid="neo-topic-empty"');
  });

  it('does not surface internal runtime bookkeeping as the topic row snippet', () => {
    const details = [
      makeDetail({
        id: 'noisy',
        title: '只有内部记账的 topic',
        deltas: [makeDelta({
          completed: ['Queued approved revision nwcr_1', 'Local Neo runtime run finished.'],
          nextStep: 'Review the result and accept, revise, or archive the work card.',
        })],
      }),
    ];
    const html = renderToStaticMarkup(<ProjectCollaborationPanel projectId="project-1" details={details} />);
    expect(html).not.toContain('Review the result and accept');
    expect(html).not.toContain('Local Neo runtime run finished');
  });

  it('opens the topic detail with multi-round results and a jump-to-conversation entry', () => {
    const details = [makeDetail({ id: 'a', title: '做落地页', status: 'in_result_review' })];
    const sourceMessages = [
      { id: 'u1', role: 'user' as const, content: '@neo 做落地页', timestamp: 1, metadata: { neoTag: { workCardId: 'a' } } },
      { id: 'a1', role: 'assistant' as const, content: '落地页做好了，入口在首页。', timestamp: 2 },
    ];
    const calls: string[] = [];
    render(
      <ProjectCollaborationPanel
        projectId="project-1"
        details={details}
        sourceMessagesByConversation={{ 'session-1': sourceMessages }}
        onOpenConversation={(sessionId) => { calls.push(sessionId); }}
      />,
    );
    fireEvent.click(screen.getByTestId('neo-topic-row-a'));

    const rounds = screen.getByTestId('neo-topic-detail-rounds');
    expect(rounds.textContent).toContain('@neo 做落地页');
    expect(rounds.textContent).toContain('落地页做好了，入口在首页。');

    fireEvent.click(screen.getByTestId('neo-topic-detail-open-conversation'));
    expect(calls).toEqual(['session-1']);
  });

  it('lists every topic from the store when no project is bound (projectId=null → 全局目录, BUG2)', () => {
    // @neo 兜底建的卡挂在各自 projectId（如 proj_unsorted）下；无绑定项目入口必须仍能列出它们
    const a = makeDetail({ id: 'a', title: '无项目 topic A', updatedAt: 300 });
    const b = { ...makeDetail({ id: 'b', title: '另一项目 topic B', updatedAt: 200 }) };
    b.workCard = { ...b.workCard, projectId: 'proj_unsorted' };
    useNeoWorkCardStore.setState({ detailsById: { a, b } });

    render(<ProjectCollaborationPanel projectId={null} />);

    expect(screen.queryByTestId('neo-topic-row-a')).toBeTruthy();
    expect(screen.queryByTestId('neo-topic-row-b')).toBeTruthy();
    // 不再出现"还没有绑定项目"的挡路文案
    expect(screen.queryByText(/还没有绑定项目/)).toBeNull();
  });

  it('page wrapper keeps its testid so the workbench boundary stays intact', () => {
    const html = renderToStaticMarkup(<ProjectCollaborationPage projectId="project-1" onClose={() => {}} />);
    expect(html).toContain('data-testid="project-collaboration-page"');
  });

  const openForm = () => fireEvent.click(screen.getByTestId('neo-new-work-card'));
  const taskField = () => screen.getByTestId<HTMLTextAreaElement>('neo-new-work-card-task');
  const fileField = () => screen.getByLabelText<HTMLInputElement>('项目内文件名（选填）');
  const consent = () => screen.getByRole<HTMLInputElement>('checkbox', { name: /允许 Neo/ });
  const escape = () => fireEvent.keyDown(document, { key: 'Escape' });
  const discardTitle = '放弃这张工作卡的内容？';
  const panel = (projectId = 'project-1') => (
    <ProjectCollaborationPanel projectId={projectId} details={[]} sourceMessagesByConversation={{}} />
  );

  it.each([
    ['backdrop', () => fireEvent.click(screen.getByRole('dialog').previousElementSibling!)],
    ['Escape', escape],
    ['header close', () => fireEvent.click(screen.getByRole('button', { name: '关闭' }))],
    ['Cancel', () => fireEvent.click(screen.getByRole('button', { name: '取消' }))],
  ] as const)('protects a draft on %s and closes directly when empty', (_, close) => {
    render(panel());
    openForm();
    const draft = '整理本周进度'.repeat(12).concat('\n').repeat(20).slice(0, 1458);
    fireEvent.change(taskField(), { target: { value: draft } });
    close();
    expect(screen.getByRole('dialog', { name: discardTitle })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
    expect(document.activeElement).toBe(taskField());
    expect(taskField().value).toBe(draft);

    close();
    expect(screen.getByRole('dialog', { name: discardTitle })).toBeTruthy();
    escape();
    expect(screen.queryByText(discardTitle)).toBeNull();
    expect(document.activeElement).toBe(taskField());
    expect(taskField().value).toBe(draft);

    close();
    fireEvent.click(screen.getByRole('button', { name: '放弃' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    openForm();
    expect(taskField().value).toBe('');
    fireEvent.change(taskField(), { target: { value: '  ' } });
    close();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('protects a file-only edit and resets the whole form when switching projects', () => {
    const { rerender } = render(panel());
    openForm();
    fireEvent.change(fileField(), { target: { value: 'report.md' } });
    fireEvent.click(consent());
    escape();
    expect(screen.getByRole('dialog', { name: discardTitle }).textContent)
      .toContain('你填写的文件名还没提交，放弃后不能找回。');
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
    expect(fileField().value).toBe('report.md');
    expect(consent().checked).toBe(true);
    fireEvent.change(taskField(), { target: { value: '整理周报' } });
    escape();
    expect(screen.getByText(discardTitle)).toBeTruthy();
    expect(screen.getByText('「要 Neo 做什么」里还有没提交的内容，放弃后不能找回。')).toBeTruthy();
    rerender(panel('project-2'));
    expect(screen.queryByRole('dialog')).toBeNull();
    openForm();
    expect(taskField().value).toBe('');
    expect(fileField().value).toBe('');
    fireEvent.change(fileField(), { target: { value: 'report.md' } });
    expect(consent().checked).toBe(false);
  });

  it('creates a work card from the explicit project entry using the active session', async () => {
    const createAndRun = vi.fn(async (_request: CreateNeoWorkCardDraftRequest): Promise<CreateNeoWorkCardDraftResult> => ({
      detail: makeDetail({ id: 'created', title: '整理竞品' }),
      sourceTurnId: 'source-created',
    }));
    useNeoWorkCardStore.setState({ createAndRun });
    const switchSession = vi.fn(async (sessionId: string) => {
      useSessionStore.setState({ currentSessionId: sessionId });
    });
    useSessionStore.setState({
      currentSessionId: 'session-other-project',
      messages: [],
      switchSession,
      sessions: [
        { id: 'session-other-project', projectId: 'project-2', workingDirectory: '/project-b' } as never,
        { id: 'session-1', projectId: 'project-1', workingDirectory: '/project-a' } as never,
      ],
    });

    render(<ProjectCollaborationPanel projectId="project-1" projectWorkspacePath="/project-a" details={[]} sourceMessagesByConversation={{}} />);
    fireEvent.click(screen.getByTestId('neo-new-work-card'));
    expect(screen.getByRole('dialog', { name: '让 Neo 开始一件新工作' })).toBeTruthy();
    fireEvent.change(screen.getByTestId('neo-new-work-card-task'), { target: { value: '整理竞品' } });
    fireEvent.click(screen.getByRole('button', { name: '开始执行' }));

    await waitFor(() => expect(createAndRun).toHaveBeenCalledTimes(1));
    expect(createAndRun.mock.calls[0]?.[0]).toMatchObject({
      projectId: 'project-1',
      sourceConversationId: 'session-1',
      workspacePath: '/project-a',
      requesterUserId: 'local-user',
      userText: '整理竞品',
      title: '整理竞品',
      revision: {
        taskSummary: '整理竞品',
        readScope: {
          projectId: 'project-1',
          conversationIds: ['session-1'],
          notes: ['Seeded from the Neo collaboration work-card entry.'],
        },
        writeScope: { projectId: 'project-1', mode: 'none' },
      },
    });
    expect(switchSession).not.toHaveBeenCalled();
    expect(useSessionStore.getState().currentSessionId).toBe('session-other-project');
    expect(useSessionStore.getState().messages).toEqual([]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '让 Neo 开始一件新工作' })).toBeNull());
    openForm();
    expect(taskField().value).toBe('');
  });

  it('does not expose new-card creation from the global read-only directory', () => {
    render(<ProjectCollaborationPanel projectId={null} details={[]} sourceMessagesByConversation={{}} />);
    expect(screen.queryByTestId('neo-new-work-card')).toBeNull();
  });

  it('skips busy project sessions and uses an idle project session', async () => {
    const createAndRun = vi.fn(async (_request: CreateNeoWorkCardDraftRequest): Promise<CreateNeoWorkCardDraftResult> => ({
      detail: makeDetail({ id: 'created-idle', title: '整理项目资料' }),
      sourceTurnId: 'source-idle',
    }));
    useNeoWorkCardStore.setState({ createAndRun });
    useSessionStore.setState({
      currentSessionId: 'session-running',
      runningSessionIds: new Set(['session-live']),
      sessions: [
        { id: 'session-running', projectId: 'project-1', workingDirectory: '/project-a', status: 'running' } as never,
        { id: 'session-live', projectId: 'project-1', workingDirectory: '/project-a', status: 'idle' } as never,
        { id: 'session-idle', projectId: 'project-1', workingDirectory: '/project-a', status: 'idle' } as never,
      ],
      switchSession: vi.fn(async (sessionId: string) => {
        useSessionStore.setState({ currentSessionId: sessionId });
      }),
    });

    render(<ProjectCollaborationPanel projectId="project-1" projectWorkspacePath="/project-a" details={[]} sourceMessagesByConversation={{}} />);
    fireEvent.click(screen.getByTestId('neo-new-work-card'));
    fireEvent.change(screen.getByTestId('neo-new-work-card-task'), { target: { value: '整理项目资料' } });
    fireEvent.click(screen.getByRole('button', { name: '开始执行' }));

    await waitFor(() => expect(createAndRun).toHaveBeenCalledTimes(1));
    expect(createAndRun.mock.calls[0]?.[0]).toMatchObject({ sourceConversationId: 'session-idle' });
  });

  it('creates a project session when the project has no usable session', async () => {
    const createAndRun = vi.fn(async (_request: CreateNeoWorkCardDraftRequest): Promise<CreateNeoWorkCardDraftResult> => ({
      detail: makeDetail({ id: 'created-with-session', title: '整理项目资料' }),
      sourceTurnId: 'source-created-with-session',
    }));
    const createSession = vi.fn(async () => ({
      id: 'session-created',
      projectId: 'project-1',
      workingDirectory: '/project-a',
    } as never));
    useNeoWorkCardStore.setState({ createAndRun });
    useSessionStore.setState({
      currentSessionId: 'session-other-project',
      sessions: [{ id: 'session-other-project', projectId: 'project-2', workingDirectory: '/project-b' } as never],
      createSession,
    });

    render(
      <ProjectCollaborationPanel
        projectId="project-1"
        projectWorkspacePath="/project-a"
        details={[]}
        sourceMessagesByConversation={{}}
      />,
    );
    fireEvent.click(screen.getByTestId('neo-new-work-card'));
    fireEvent.change(screen.getByTestId('neo-new-work-card-task'), { target: { value: '整理项目资料' } });
    fireEvent.click(screen.getByRole('button', { name: '开始执行' }));

    await waitFor(() => expect(createAndRun).toHaveBeenCalledTimes(1));
    expect(createSession).toHaveBeenCalledWith('让 Neo 开始一件新工作', {
      workingDirectory: '/project-a',
      projectId: 'project-1',
      preserveSecondaryPages: true,
    });
    expect(createAndRun.mock.calls[0]?.[0]).toMatchObject({ sourceConversationId: 'session-created', workspacePath: '/project-a' });
    expect(useSessionStore.getState().currentSessionId).toBe('session-other-project');
  });

  it('creates a folderless project session and does not delete it', async () => {
    const createSession = vi.fn(async () => ({
      id: 'session-folderless',
      projectId: 'project-1',
      workingDirectory: null,
    } as never));
    const deleteSession = vi.fn(async () => {});
    const createAndRun = vi.fn(async (_request: CreateNeoWorkCardDraftRequest): Promise<CreateNeoWorkCardDraftResult> => ({
      detail: makeDetail({ id: 'created-folderless', title: '整理周报' }),
      sourceTurnId: 'source-folderless',
    }));
    useNeoWorkCardStore.setState({ createAndRun });
    useSessionStore.setState({
      currentSessionId: 'session-other-project',
      sessions: [{ id: 'session-other-project', projectId: 'project-2', workingDirectory: '/project-b' } as never],
      createSession,
      deleteSession,
    });

    render(<ProjectCollaborationPanel projectId="project-1" details={[]} sourceMessagesByConversation={{}} />);
    fireEvent.click(screen.getByTestId('neo-new-work-card'));
    fireEvent.change(screen.getByTestId('neo-new-work-card-task'), { target: { value: '整理周报' } });
    fireEvent.click(screen.getByRole('button', { name: '开始执行' }));

    await waitFor(() => expect(createAndRun).toHaveBeenCalledTimes(1));
    expect(createSession).toHaveBeenCalledWith('让 Neo 开始一件新工作', {
      workingDirectory: null,
      projectId: 'project-1',
      preserveSecondaryPages: true,
    });
    expect(createAndRun.mock.calls[0]?.[0]).toMatchObject({
      sourceConversationId: 'session-folderless',
      projectId: 'project-1',
    });
    expect(deleteSession).not.toHaveBeenCalled();
  });

  it('surfaces work-card execution failures through a toast after session creation', async () => {
    const deleteSession = vi.fn(async () => {});
    useNeoWorkCardStore.setState({
      createAndRun: vi.fn(async () => {
        throw new Error('模型配置不可用');
      }),
    });
    useSessionStore.setState({
      currentSessionId: 'session-other-project',
      sessions: [{ id: 'session-other-project', projectId: 'project-2', workingDirectory: '/project-b' } as never],
      createSession: vi.fn(async () => ({
        id: 'session-created',
        projectId: 'project-1',
        workingDirectory: '/project-a',
      } as never)),
      deleteSession,
    });

    render(<ProjectCollaborationPanel projectId="project-1" projectWorkspacePath="/project-a" details={[]} sourceMessagesByConversation={{}} />);
    fireEvent.click(screen.getByTestId('neo-new-work-card'));
    fireEvent.change(screen.getByTestId('neo-new-work-card-task'), { target: { value: '执行失败也要提示' } });
    fireEvent.change(fileField(), { target: { value: 'report.md' } });
    fireEvent.click(consent());
    fireEvent.click(screen.getByRole('button', { name: '开始执行' }));

    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toContain('模型配置不可用'));
    expect(deleteSession).toHaveBeenCalledWith('session-created');
    expect(screen.getByTestId('neo-new-work-card-error').textContent).toContain('模型配置不可用');
    expect(taskField().value).toBe('执行失败也要提示');
    expect(fileField().value).toBe('report.md');
    expect(consent().checked).toBe(true);
  });

  it('offers new-card creation for a folderless project', () => {
    render(<ProjectCollaborationPanel projectId="project-1" details={[]} sourceMessagesByConversation={{}} />);
    expect(screen.getByTestId('neo-new-work-card')).toBeTruthy();
    expect(screen.getByTestId('neo-topic-empty').textContent).toBe('这个项目还没有工作卡。点击“新建工作卡”开始。');
  });

  it('exposes new-card creation from the embedded project-space directory', () => {
    render(<ProjectCollaborationPanel projectId="project-1" projectWorkspacePath="/project-a" embedded details={[]} sourceMessagesByConversation={{}} />);
    expect(screen.getByTestId('neo-new-work-card')).toBeTruthy();
  });
});

describe('topic 详情跨会话聚合（ADR-035）', () => {
  it('aggregates rounds from every topic conversation with per-round 打开会话', () => {
    const details = [makeDetail({
      id: 'a',
      title: '整理竞品报告',
      status: 'completed',
      deltas: [
        makeDelta({ id: 'd1', workCardId: 'a', runId: 'r1', conversationId: 'session-1' }),
        makeDelta({ id: 'd2', workCardId: 'a', runId: 'r2', conversationId: 'session-2' }),
      ],
    })];
    const calls: string[] = [];
    render(
      <ProjectCollaborationPanel
        projectId="project-1"
        details={details}
        sourceMessagesByConversation={{
          'session-1': [
            { id: 'u1', role: 'user' as const, content: '@neo 整理竞品', timestamp: 1, metadata: { neoTag: { workCardId: 'a' } } },
            { id: 'a1', role: 'assistant' as const, content: '第一轮结论', timestamp: 2 },
          ],
          'session-2': [
            { id: 'u2', role: 'user' as const, content: '补上定价维度', timestamp: 3, metadata: { neoTag: { workCardId: 'a' } } },
            { id: 'a2', role: 'assistant' as const, content: '第二轮结论', timestamp: 4 },
          ],
        }}
        onOpenConversation={(sessionId) => { calls.push(sessionId); }}
      />,
    );
    fireEvent.click(screen.getByTestId('neo-topic-row-a'));

    const rounds = screen.getByTestId('neo-topic-detail-rounds');
    expect(rounds.textContent).toContain('第一轮结论');
    expect(rounds.textContent).toContain('第二轮结论');

    // 轮级打开会话：分别跳该轮真正发生的会话
    fireEvent.click(screen.getByTestId('neo-topic-round-open-0'));
    fireEvent.click(screen.getByTestId('neo-topic-round-open-1'));
    expect(calls).toEqual(['session-1', 'session-2']);
  });

  it('detail follow-up input sends continueAndRun targeting the latest round conversation', async () => {
    const continueAndRun = vi.fn(async () => ({
      detail: makeDetail({ id: 'a' }),
      roundTurnId: 'turn_x',
    }));
    useNeoWorkCardStore.setState({ continueAndRun });

    const details = [makeDetail({
      id: 'a',
      status: 'completed',
      deltas: [makeDelta({ id: 'd2', workCardId: 'a', runId: 'r2', conversationId: 'session-2' })],
    })];
    render(
      <ProjectCollaborationPanel
        projectId="project-1"
        details={details}
        sourceMessagesByConversation={{
          'session-2': [
            { id: 'u2', role: 'user' as const, content: '第二轮', timestamp: 3, metadata: { neoTag: { workCardId: 'a' } } },
          ],
        }}
      />,
    );
    fireEvent.click(screen.getByTestId('neo-topic-row-a'));

    fireEvent.change(screen.getByTestId('neo-topic-detail-followup-input'), { target: { value: '再补渠道对比' } });
    fireEvent.click(screen.getByTestId('neo-topic-detail-followup-send'));

    await vi.waitFor(() => {
      expect(continueAndRun).toHaveBeenCalledWith(expect.objectContaining({
        workCardId: 'a',
        userText: '再补渠道对比',
        conversationId: 'session-2',
      }));
    });
  });
});

describe('topic 详情右侧抽屉（目录-详情分离，非模态）', () => {
  it('opens the detail in a right-side drawer on row click (no drawer before selection)', () => {
    const details = [makeDetail({ id: 'a', title: '抽屉topic' })];
    render(<ProjectCollaborationPanel projectId="project-1" details={details} sourceMessagesByConversation={{}} />);

    expect(screen.queryByTestId('neo-topic-drawer')).toBeNull();
    fireEvent.click(screen.getByTestId('neo-topic-row-a'));

    expect(screen.getByTestId('neo-topic-drawer')).toBeTruthy();
    expect(screen.getByTestId('neo-topic-detail')).toBeTruthy();
  });

  it('closes the drawer via close button and Escape', () => {
    const details = [makeDetail({ id: 'a', title: '抽屉topic' })];
    render(<ProjectCollaborationPanel projectId="project-1" details={details} sourceMessagesByConversation={{}} />);

    // 关闭按钮关
    fireEvent.click(screen.getByTestId('neo-topic-row-a'));
    fireEvent.click(screen.getByTestId('neo-topic-drawer-close'));
    expect(screen.queryByTestId('neo-topic-drawer')).toBeNull();

    // Esc 关
    fireEvent.click(screen.getByTestId('neo-topic-row-a'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('neo-topic-drawer')).toBeNull();
  });

  it('switches drawer content when another row is clicked (list stays interactive, 非模态)', () => {
    const details = [
      makeDetail({ id: 'a', title: '第一个topic' }),
      makeDetail({ id: 'b', title: '第二个topic' }),
    ];
    render(<ProjectCollaborationPanel projectId="project-1" details={details} sourceMessagesByConversation={{}} />);

    fireEvent.click(screen.getByTestId('neo-topic-row-a'));
    expect(screen.getByTestId('neo-topic-detail').textContent).toContain('第一个topic');
    fireEvent.click(screen.getByTestId('neo-topic-row-b'));
    expect(screen.getByTestId('neo-topic-detail').textContent).toContain('第二个topic');
  });
});

// ============================================================================
// @neo tag 升级 S1：排序比较器 + priority/dueAt/blockedReason 展示 + 「接着做」
// ============================================================================

describe('neo topic 排序比较器（S1）', () => {
  it('priority: urgent>high>medium(含 undefined)>low，同级按 updatedAt 降序', () => {
    const urgent = makeDetail({ id: 'u', priority: 'urgent', updatedAt: 100 });
    const high = makeDetail({ id: 'h', priority: 'high', updatedAt: 100 });
    const plain = makeDetail({ id: 'm', updatedAt: 200 });
    const medium = makeDetail({ id: 'mm', priority: 'medium', updatedAt: 300 });
    const low = makeDetail({ id: 'l', priority: 'low', updatedAt: 999 });
    const sorted = [low, plain, urgent, medium, high].sort(compareNeoTopicsByPriority);
    expect(sorted.map((detail) => detail.workCard.id)).toEqual(['u', 'h', 'mm', 'm', 'l']);
  });

  it('dueAt: 有截止的升序在前（最紧最上），无截止的按 updatedAt 降序垫底', () => {
    const soon = makeDetail({ id: 'soon', dueAt: 1000 });
    const later = makeDetail({ id: 'later', dueAt: 2000 });
    const noDueNew = makeDetail({ id: 'nd2', updatedAt: 900 });
    const noDueOld = makeDetail({ id: 'nd1', updatedAt: 100 });
    const sorted = [noDueOld, later, noDueNew, soon].sort(compareNeoTopicsByDueAt);
    expect(sorted.map((detail) => detail.workCard.id)).toEqual(['soon', 'later', 'nd2', 'nd1']);
  });
});

describe('topic 元数据展示（S1）', () => {
  it('shows priority chip only for non-medium priority, and marks overdue due in red', () => {
    const yesterday = Date.now() - 86400000;
    const tomorrow = Date.now() + 86400000;
    const details = [
      makeDetail({ id: 'u', title: '紧急topic', status: 'working', priority: 'urgent', dueAt: yesterday }),
      makeDetail({ id: 'n', title: '普通topic', status: 'working', dueAt: tomorrow }),
      makeDetail({ id: 'd', title: '完成topic', status: 'completed', dueAt: yesterday }),
    ];
    render(<ProjectCollaborationPanel projectId="project-1" details={details} />);

    // urgent chip 出现；medium/undefined 不出 chip
    expect(screen.getByTestId('neo-topic-priority-u').textContent).toBe('紧急');
    expect(screen.queryByTestId('neo-topic-priority-n')).toBeNull();
    expect(screen.queryByTestId('neo-topic-priority-d')).toBeNull();

    // 过期且未到终态 → 标红；未过期 / 已到终态 → 不标红
    expect(screen.getByTestId('neo-topic-due-u').className).toContain('text-badge-danger');
    expect(screen.getByTestId('neo-topic-due-n').className ?? '').not.toContain('text-badge-danger');
    expect(screen.getByTestId('neo-topic-due-d').className ?? '').not.toContain('text-badge-danger');
  });

  it('detail shows blockedReason instead of guessing from delta risks', () => {
    const details = [makeDetail({
      id: 'f',
      title: '失败topic',
      status: 'failed',
      blockedReason: 'provider 凭证失效',
      deltas: [makeDelta({ risks: ['delta 里的旧风险文案'] })],
    })];
    render(<ProjectCollaborationPanel projectId="project-1" details={details} />);
    fireEvent.click(screen.getByTestId('neo-topic-row-f'));

    const failedBlock = screen.getByTestId('neo-topic-detail-failed');
    expect(failedBlock.textContent).toContain('provider 凭证失效');
    expect(failedBlock.textContent).not.toContain('delta 里的旧风险文案');
  });

  it('waiting 态的内部记账串 blockedReason 不进用户视野，openQuestions 优先', () => {
    // runtime 给 waiting_for_user 写的是英文生命周期串，isInternalRuntimeText 已收录；
    // 详情必须展示真问题（openQuestions），不能被记账串挤掉
    const details = [makeDetail({
      id: 'w',
      title: '等确认topic',
      status: 'waiting_for_user',
      blockedReason: 'Runtime paused for user input or approval.',
      deltas: [makeDelta({ openQuestions: ['要不要保留旧配色？'] })],
    })];
    render(<ProjectCollaborationPanel projectId="project-1" details={details} />);
    fireEvent.click(screen.getByTestId('neo-topic-row-w'));

    const detailPane = screen.getByTestId('neo-topic-detail');
    expect(detailPane.textContent).toContain('要不要保留旧配色？');
    expect(detailPane.textContent).not.toContain('Runtime paused for user input');
  });

  it('falls back to delta risks when blockedReason is empty', () => {
    const details = [makeDetail({
      id: 'f',
      title: '失败topic',
      status: 'failed',
      deltas: [makeDelta({ risks: ['delta 里的旧风险文案'] })],
    })];
    render(<ProjectCollaborationPanel projectId="project-1" details={details} />);
    fireEvent.click(screen.getByTestId('neo-topic-row-f'));

    expect(screen.getByTestId('neo-topic-detail-failed').textContent).toContain('delta 里的旧风险文案');
  });

  it('嵌入模式：隐藏面板自带标题头，裸 project id 不出现在 DOM', () => {
    const details = [makeDetail({ id: 'a', title: '甲topic', status: 'completed' })];
    const { container } = render(
      <ProjectCollaborationPanel projectId="proj_raw_id_should_hide" details={details} sourceMessagesByConversation={{}} embedded />,
    );
    expect(container.textContent).not.toContain('Neo 协同');
    expect(container.textContent).not.toContain('proj_raw_id_should_hide');
    // 列表本体照常渲染
    expect(screen.getByTestId('neo-topic-row-a')).toBeTruthy();
  });

  it('外部点击收起抽屉；点别的 topic 行仍直接切换详情', () => {
    const details = [
      makeDetail({ id: 'a', title: '甲topic', status: 'completed' }),
      makeDetail({ id: 'b', title: '乙topic', status: 'completed' }),
    ];
    render(<ProjectCollaborationPanel projectId="project-1" details={details} sourceMessagesByConversation={{}} />);

    fireEvent.click(screen.getByTestId('neo-topic-row-a'));
    expect(screen.getByTestId('neo-topic-drawer')).toBeTruthy();

    // 外部（面板空白处）pointerdown → 收起
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('neo-topic-drawer')).toBeNull();

    // 重新打开 a，再点 b 行：pointerdown 先关、click 随后开 b 的详情（切换不中断）
    fireEvent.click(screen.getByTestId('neo-topic-row-a'));
    const rowB = screen.getByTestId('neo-topic-row-b');
    fireEvent.pointerDown(rowB);
    fireEvent.click(rowB);
    expect(screen.getByTestId('neo-topic-drawer').textContent).toContain('乙topic');

    // 抽屉内部点击不收起
    fireEvent.pointerDown(screen.getByTestId('neo-topic-drawer'));
    expect(screen.getByTestId('neo-topic-drawer')).toBeTruthy();
  });

  it('接着做 writes continuationTarget and opens the primary (latest-round) conversation', () => {
    const details = [makeDetail({
      id: 'a',
      status: 'completed',
      deltas: [
        makeDelta({ id: 'd1', workCardId: 'a', runId: 'r1', conversationId: 'session-1' }),
        makeDelta({ id: 'd2', workCardId: 'a', runId: 'r2', conversationId: 'session-2' }),
      ],
    })];
    const calls: string[] = [];
    render(
      <ProjectCollaborationPanel
        projectId="project-1"
        details={details}
        sourceMessagesByConversation={{}}
        onOpenConversation={(sessionId) => { calls.push(sessionId); }}
      />,
    );
    fireEvent.click(screen.getByTestId('neo-topic-row-a'));
    fireEvent.click(screen.getByTestId('neo-topic-detail-followup-chat'));

    expect(useNeoWorkCardStore.getState().continuationTarget).toEqual({
      workCardId: 'a',
      title: 'topic a',
      conversationId: 'session-2',
    });
    // ② 主会话规则：主入口 = 最近一轮落点会话（session-2），不是源会话
    expect(calls).toEqual(['session-2']);
  });

  it('打开会话 jumps to the primary conversation; 源会话 secondary button appears when it differs', () => {
    const details = [makeDetail({
      id: 'a',
      status: 'completed',
      deltas: [makeDelta({ id: 'd2', workCardId: 'a', runId: 'r2', conversationId: 'session-2' })],
    })];
    const calls: string[] = [];
    render(
      <ProjectCollaborationPanel
        projectId="project-1"
        details={details}
        sourceMessagesByConversation={{}}
        onOpenConversation={(sessionId) => { calls.push(sessionId); }}
      />,
    );
    fireEvent.click(screen.getByTestId('neo-topic-row-a'));

    fireEvent.click(screen.getByTestId('neo-topic-detail-open-conversation'));
    fireEvent.click(screen.getByTestId('neo-topic-detail-open-source'));
    expect(calls).toEqual(['session-2', 'session-1']);
  });
});

// N-FIX-UI-ENGLISH-JARGON-SWEEP-CHAT-MISC：neoTopics 里带 topic 的八条中文改成产品术语「工作卡」。
// 逐条走生产组件 ProjectCollaborationPanel / DetailPane 渲染，中英各核一遍。
describe('协作目录文案：搜索、加载、失败提示与详情无障碍名', () => {
  const copy = {
    zh: {
      search: '搜索工作卡 / 步骤 / 文件',
      detailAria: '工作卡详情',
      loading: '正在加载工作卡',
      loadFailed: '加载 Neo 工作卡失败',
      refreshFailed: '刷新 Neo 工作卡失败',
      cancelFailed: '取消工作卡失败',
      archiveFailed: '归档工作卡失败',
      updateMetaFailed: '更新工作卡失败',
    },
    en: {
      search: 'Search topics / steps / files',
      detailAria: 'Topic details',
      loading: 'Loading topics',
      loadFailed: 'Could not load Neo topics',
      refreshFailed: 'Could not refresh Neo topics',
      cancelFailed: 'Could not cancel the topic',
      archiveFailed: 'Could not archive the topic',
      updateMetaFailed: 'Failed to update topic',
    },
  } as const;
  const languages = ['zh', 'en'] as const;
  const details = [
    makeDetail({ id: 'a', title: '整理本周交接', updatedAt: 200 }),
    makeDetail({ id: 'done', title: '写本周回顾', status: 'completed', updatedAt: 300 }),
  ];
  const lastToast = () => useToastStore.getState().toasts.at(-1)?.message;

  afterEach(() => {
    useAppStore.setState({ language: 'zh' });
    vi.useRealTimers();
  });

  it.each([
    ['zh', 'Neo 协同', '所有工作卡', '选择一张工作卡，查看每轮执行结果和产物。'],
    ['en', 'Neo collaboration', 'All work cards', 'Select a work card to see the results and deliverables from each turn.'],
  ] as const)('localizes the standalone directory and empty detail in %s', (language, title, subtitle, empty) => {
    useAppStore.setState({ language });
    render(<ProjectCollaborationPage onClose={() => {}} />);
    expect(screen.getByText(title)).toBeTruthy();
    expect(screen.getByText(subtitle)).toBeTruthy();
    render(<ProjectCollaborationDetailPane detail={null} />);
    expect(screen.getByTestId('neo-topic-detail-empty').textContent).toBe(empty);
  });

  it.each(languages)('%s：搜索框占位符、加载态、详情抽屉的无障碍名', (language) => {
    useAppStore.setState({ language });
    useNeoWorkCardStore.setState({ loadingProjectIds: { 'project-1': true } });
    render(<ProjectCollaborationPanel projectId="project-1" details={details} />);

    expect(screen.getByTestId('neo-topic-search').getAttribute('placeholder')).toBe(copy[language].search);
    expect(screen.getByTestId('neo-topic-directory').textContent).toContain(copy[language].loading);

    fireEvent.click(screen.getByTestId('neo-topic-row-a'));
    expect(screen.getByTestId('neo-topic-drawer').getAttribute('aria-label')).toBe(copy[language].detailAria);

    if (language === 'zh') {
      // 中文界面的目录与详情抽屉里不再出现 topic
      expect(screen.getByTestId('neo-topic-directory').textContent).not.toMatch(/topic/i);
      expect(screen.getByTestId('neo-topic-drawer').textContent).not.toMatch(/topic/i);
    }
  });

  it.each(languages)('%s：目录加载失败时的提示', async (language) => {
    useAppStore.setState({ language });
    useNeoWorkCardStore.setState({ loadForProject: async () => { throw 'network down'; } });
    render(<ProjectCollaborationPanel projectId="project-1" />);

    await waitFor(() => expect(lastToast()).toBe(copy[language].loadFailed));
  });

  it.each(languages)('%s：自动刷新失败时的提示', async (language) => {
    useAppStore.setState({ language });
    vi.useFakeTimers();
    useNeoWorkCardStore.setState({
      // 还有卡在运行才会起定时刷新
      detailsById: { a: details[0] },
      loadForProject: async () => { throw 'network down'; },
    });
    render(<ProjectCollaborationPanel projectId="project-1" />);
    await vi.advanceTimersByTimeAsync(NEO_WORK_CARD_LIVE_REFRESH_MS + 1);

    expect(useToastStore.getState().toasts.map((toast) => toast.message))
      .toEqual([copy[language].loadFailed, copy[language].refreshFailed]);
  });

  it.each(languages)('%s：取消与归档失败时的提示', async (language) => {
    useAppStore.setState({ language });
    const fail = async (): Promise<void> => { throw 'network down'; };
    render(
      <ProjectCollaborationPanel projectId="project-1" details={details} onCancel={fail} onArchive={fail} />,
    );

    fireEvent.click(screen.getByTestId('neo-topic-row-a'));
    fireEvent.click(screen.getByTestId('neo-topic-detail-cancel'));
    await waitFor(() => expect(lastToast()).toBe(copy[language].cancelFailed));

    fireEvent.click(screen.getByTestId('neo-topic-row-done'));
    fireEvent.click(screen.getByTestId('neo-topic-detail-archive'));
    await waitFor(() => expect(lastToast()).toBe(copy[language].archiveFailed));
  });

  it.each(languages)('%s：改优先级失败时的提示', async (language) => {
    useAppStore.setState({ language });
    useNeoWorkCardStore.setState({ updateMeta: async () => { throw 'network down'; } });
    render(<ProjectCollaborationPanel projectId="project-1" details={details} />);

    fireEvent.click(screen.getByTestId('neo-topic-row-a'));
    fireEvent.change(screen.getByTestId('neo-topic-detail-priority'), { target: { value: 'urgent' } });

    await waitFor(() => expect(lastToast()).toBe(copy[language].updateMetaFailed));
  });
});

describe('file consent in the work card detail', () => {
  const original = useNeoWorkCardStore.getState();
  afterEach(() => {
    vi.restoreAllMocks();
    useNeoWorkCardStore.setState(original);
  });

  function setup() {
    const detail = makeDetail({ id: 'card', status: 'failed', blockedReason: 'WORK_CARD_FILE_NOT_AUTHORIZED' });
    const path = 'packing-list.md';
    const revision = detail.currentRevision!;
    revision.expectedOutputs = [{ kind: 'artifact', title: path, projectRelativePath: path }];
    detail.approvedRevision = revision;
    const approved = { ...revision, id: 'allowed', writeScope: {
      ...revision.writeScope, allowedPaths: [path],
      fileGrant: { absolutePath: '/project/' + path, projectRoot: '/project', requesterUserId: 'user-1' },
    } };
    const granted = { ...detail, currentRevision: approved, approvedRevision: approved };
    vi.spyOn(projectClient, 'getProjectDetail').mockResolvedValue({
      project: { id: 'project-1', name: 'Weekend', status: 'active', createdAt: 1, updatedAt: 1 },
      goals: [], roles: [], sources: [], sessionIds: [],
    });
    const grantFile = vi.spyOn(tagClient, 'grantFile').mockResolvedValue(granted);
    const continueAndRun = vi.fn().mockResolvedValue({ roundTurnId: 'round-two' });
    useNeoWorkCardStore.setState({ continueAndRun, detailsById: { card: detail } });
    const messages = { 'session-1': [
      { id: 'request', role: 'user' as const, content: 'Pack', timestamp: 1, metadata: { neoTag: { workCardId: 'card' } } },
      { id: 'reply', role: 'assistant' as const, content: 'Not saved.\n\n```markdown\n# Packing\n```', timestamp: 2 },
    ] };
    function Pane() {
      const current = useNeoWorkCardStore(state => state.detailsById.card);
      return <ProjectCollaborationDetailPane detail={current} onOpenConversation={vi.fn()} messagesByConversation={messages} />;
    }
    render(<Pane />);
    fireEvent.click(screen.getByTestId('neo-topic-detail-file-grant'));
    return { grantFile, continueAndRun, path };
  }

  it.each(['chat', 'inline'])('grants only on confirm and continues the original card via %s', async (entry) => {
    const { grantFile, continueAndRun, path } = setup();
    const confirm = await screen.findByTestId('neo-topic-detail-file-grant-confirm');
    expect(screen.getByTestId('neo-topic-detail-failed').textContent).toContain('Weekend');
    expect(screen.getByTestId('neo-topic-detail-failed').textContent).toContain(path);
    expect(await screen.findByRole('heading', { name: 'Packing' })).toBeTruthy();
    expect(grantFile).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByTestId('neo-topic-detail-failed')).toBeNull());
    expect(grantFile).toHaveBeenCalledWith({ workCardId: 'card', path });
    expect(continueAndRun).not.toHaveBeenCalled();
    if (entry === 'inline') {
      fireEvent.change(screen.getByTestId('neo-topic-detail-followup-input'), { target: { value: 'Save' } });
      fireEvent.click(screen.getByTestId('neo-topic-detail-followup-send'));
    } else {
      fireEvent.click(screen.getByTestId('neo-topic-detail-followup-chat'));
      useSessionStore.setState({ currentSessionId: 'session-1' });
      const { result } = renderHook(() => useNeoWorkCardContinuationSend(vi.fn()));
      await act(async () => { await result.current({ content: 'Save' }); });
    }
    expect(continueAndRun).toHaveBeenCalledWith(expect.objectContaining({
      workCardId: 'card', conversationId: 'session-1', userText: 'Save',
    }));
  });

  it('cancels without granting and keeps the action available after denial', async () => {
    const { grantFile, continueAndRun } = setup();
    fireEvent.click(await screen.findByTestId('neo-topic-detail-file-grant-cancel'));
    expect(grantFile).not.toHaveBeenCalled();
    grantFile.mockRejectedValueOnce(new Error('WORK_CARD_FILE_SCOPE_UNAVAILABLE'));
    fireEvent.click(screen.getByTestId('neo-topic-detail-file-grant'));
    fireEvent.click(await screen.findByTestId('neo-topic-detail-file-grant-confirm'));
    expect((await screen.findByRole('alert')).textContent).not.toContain('WORK_CARD');
    expect(continueAndRun).not.toHaveBeenCalled();
    expect(screen.getByTestId('neo-topic-detail-file-grant-cancel')).toBeTruthy();
  });
});
