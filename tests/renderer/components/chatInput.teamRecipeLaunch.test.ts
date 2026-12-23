// @vitest-environment jsdom
// ============================================================================
// 预选团队 → 发第一句话即启动配方（这句话就是主题）
// ----------------------------------------------------------------------------
// 「＋ → 团队」选中只是预选（成员条先铺灰态名单），真正 launch 发生在发送那一刻。
// 这里钉三件事：走 launchRecipe 不走普通对话、预选态发完必须清、启动失败要把话还给用户。
// ============================================================================

import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  invokeDomain: vi.fn(),
  launchRecipe: vi.fn(),
  launchTeamRecipe: vi.fn(),
  toast: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({ invoke: mocks.invoke, default: { invokeDomain: mocks.invokeDomain } }));
vi.mock('../../../src/renderer/services/teamClient', () => ({ launchRecipe: mocks.launchRecipe, listRecipes: vi.fn() }));
vi.mock('../../../src/renderer/utils/launchTeamRecipe', () => ({ launchTeamRecipe: mocks.launchTeamRecipe }));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: mocks.toast }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' }) };
});

import { useChatInputSubmit, type UseChatInputSubmitParams } from '../../../src/renderer/components/features/chat/ChatInput/useChatInputSubmit';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useTeamRecipeStore } from '../../../src/renderer/stores/teamRecipeStore';

import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { AgentChip } from '../../../src/renderer/components/features/chat/ChatInput/AgentChip';
import { DivisionPreview } from '../../../src/renderer/components/features/chat/ChatInput/DivisionPreview';
import { InputAddMenu } from '../../../src/renderer/components/features/chat/ChatInput/InputAddMenu';
import { useChatInputAgentCommand } from '../../../src/renderer/components/features/chat/ChatInput/useChatInputAgentCommand';
import { useChatInputSlashCommands } from '../../../src/renderer/components/features/chat/ChatInput/useChatInputSlashCommands';
import { createAgentCandidates } from '../../../src/renderer/components/features/chat/ChatInput/slashPickerModel';
import { useChatInputEnvelope, type UseChatInputEnvelopeParams } from '../../../src/renderer/components/features/chat/ChatInput/useChatInputEnvelope';

vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityRegistry', () => ({
  useWorkbenchCapabilityRegistry: () => ({ skills: [], connectors: [], mcpServers: [], items: [] }),
}));

afterEach(cleanup);

const RECIPE = { id: 'r1', name: '上线评审', description: '', category: 'automation' as const, lead: { roleId: '牧之', briefTemplate: '汇总 {topic}' }, members: [{ roleId: '溯真', taskTemplate: '调研 {topic}' }, { roleId: '青禾', taskTemplate: '写作 {topic}' }] };

function makeParams(overrides: Partial<UseChatInputSubmitParams> = {}): UseChatInputSubmitParams {
  return {
    value: '帮我评审这次上线',
    attachments: [],
    voiceInputContext: null,
    pendingAppshot: null,
    pendingPromptCommand: null,
    pendingAgentSelection: null,
    currentSessionId: 'session-1',
    isProcessing: false,
    disabled: false,
    isUploading: false,
    onSend: vi.fn(),
    agentEntries: [],
    buildEnvelope: vi.fn(),
    openAgentCommand: vi.fn(),
    addToInputHistory: vi.fn(),
    clearAppshot: vi.fn(),
    inputAreaRef: { current: { focus: vi.fn() } } as React.RefObject<any>,
    setValue: vi.fn(),
    setAttachments: vi.fn(),
    setVoiceInputContext: vi.fn(),
    setPendingPromptCommand: vi.fn(),
    setPendingAgentSelection: vi.fn(),
    setScheduleComposerOpen: vi.fn(),
    openGoalConfirm: vi.fn(),
    closeGoalConfirm: vi.fn(),
    openSeedComposer: vi.fn(),
    setActiveAgentId: vi.fn(),
    ...overrides,
  };
}

async function submit(params: UseChatInputSubmitParams) {
  const { result } = renderHook(() => useChatInputSubmit(params));
  await act(async () => {
    await result.current.handleSubmit({ preventDefault: vi.fn() } as any);
  });
}

describe('预选团队配方的发送链路', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({ activeAgentId: null });
    mocks.launchRecipe.mockResolvedValue({ ok: true });
    mocks.launchTeamRecipe.mockResolvedValue({ ok: true });
    useTeamRecipeStore.setState({ recipes: [RECIPE], isLoaded: true });
    useComposerStore.getState().setSelectedTeamRecipeId('r1');
  });

  it.each(['+', '@', '/agent', 'select-agent'])('%s 选专家后取消待命，普通消息交给所选专家', async (entry) => {
    const expert = { id: '青禾', name: '青禾', description: '写作', source: 'builtin' as const, isRole: true, modelTier: 'balanced', readonly: false, tools: [] };
    const agentEntries = [expert];
    useAgentRegistryStore.setState({ entries: agentEntries, isLoaded: true });
    useComposerStore.getState().setStandbyExcludedMemberKeys(['青禾']);
    const onSend = vi.fn().mockResolvedValue(true);
    const params = makeParams({ agentEntries, onSend });
    const { result } = renderHook(() => {
      const [pendingAgentSelection, setPendingAgentSelection] = React.useState(params.pendingAgentSelection);
      const common = {
        value: entry === '@' ? '@青禾' : '/agent ',
        setActiveAgentId: useAppStore.getState().setActiveAgentId,
        setPendingAgentSelection, setValue: vi.fn(), setShowSlashPopover: vi.fn(),
        setSlashFilter: vi.fn(), focusComposer: vi.fn(),
      };
      const picker = useChatInputAgentCommand({
        ...common, agentEntries, swarmAgents: [], inputAreaRef: params.inputAreaRef, dismissAtMention: vi.fn(),
      });
      const slash = useChatInputSlashCommands({
        ...common, currentSessionId: params.currentSessionId, skillRecommendations: [], capabilityItems: [],
        mountRecommendedSkill: vi.fn(), installRecommendedSkill: vi.fn(), openAgentCommand: vi.fn(),
        insertInlineChip: vi.fn(), setPendingPromptCommand: vi.fn(), openSeedComposer: vi.fn(),
      });
      const activeAgentId = useAppStore((state) => state.activeAgentId);
      const buildEnvelope = useChatInputEnvelope({
        ...params, agentEntries, pendingAgentSelection, activeAgentId, swarmAgents: [],
        browserSession: {} as UseChatInputEnvelopeParams['browserSession'],
        buildContext: useComposerStore.getState().buildContext,
      });
      return { picker, slash, ...useChatInputSubmit({ ...params, pendingAgentSelection, buildEnvelope }) };
    });

    if (entry === '+') {
      render(React.createElement(InputAddMenu, { onFileSelect: vi.fn(), onSelectCapability: vi.fn() }));
      fireEvent.click(screen.getByRole('button', { name: '更多输入选项' }));
      fireEvent.click(screen.getByRole('button', { name: /专家/ }));
      fireEvent.click(screen.getByText(expert.name));
    } else {
      act(() => {
        const { picker, slash } = result.current;
        if (entry === '@') picker.handleAgentMentionSelect(picker.agentMentionAutocomplete!.matches[0].id);
        if (entry === '/agent') picker.handleAgentCommandOptionSelect(0);
        if (entry === 'select-agent') slash.handleSlashCommandSelect({
          ...createAgentCandidates(agentEntries, undefined, 'zh')[0], icon: null, action: vi.fn(),
        });
      });
    }

    render(React.createElement(AgentChip, { onOpenAgentCommand: vi.fn() }));
    expect(screen.getByTestId('chat-input-agent-chip').textContent).toContain(expert.name);
    expect(useComposerStore.getState().selectedTeamRecipeId).toBeNull();
    expect(useComposerStore.getState().standbyExcludedMemberKeys).toEqual([]);
    await act(async () => {
      await result.current.handleSubmit();
    });
    expect(mocks.launchRecipe).not.toHaveBeenCalled();
    expect(mocks.launchTeamRecipe).not.toHaveBeenCalled();
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({
      context: expect.objectContaining({ preferredAgentId: expert.id }),
    }));
  });

  const goal = '请分工核对 metrics.md 和 rules.md，分别标注来源，独立复核后交一份中文简报。';
  it('explicit request and team menu both open the editable one-run preview', async () => {
    const store = useComposerStore.getState();
    const onStarted = vi.fn();
    const onSend = vi.fn();
    store.setSelectedTeamRecipeId(null);
    render(React.createElement(DivisionPreview, { sessionId: 'session-1', disabled: false, onStarted }));
    await submit(makeParams({ value: goal, onSend }));
    expect(screen.getByDisplayValue(goal)).toBeTruthy();
    fireEvent.click(screen.getByText('取消'));
    expect(mocks.invokeDomain).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    act(() => {
      useAppStore.setState({ activeAgentId: '青禾' });
      store.setSelectedTeamRecipeId('r1');
    });
    render(React.createElement(InputAddMenu, { draft: goal, onFileSelect: vi.fn(), onSelectCapability: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: '更多输入选项' }));
    fireEvent.click(screen.getByRole('button', { name: '团队' }));
    fireEvent.click(screen.getByText('按任务分工'));
    expect(useComposerStore.getState().selectedTeamRecipeId).toBeNull();
    expect(screen.getByText('调研员 2')).toBeTruthy();
    fireEvent.click(screen.getAllByText('移除')[0]);
    fireEvent.click(screen.getAllByText('移除')[1]);
    expect(screen.getByRole('alert').textContent).toContain('缺少独立复核人');
    fireEvent.click(screen.getByText('发起分工'));
    expect(mocks.invokeDomain).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByText('恢复')[1]);
    expect(screen.getByText('审阅员 2')).toBeTruthy();
    mocks.invokeDomain.mockResolvedValueOnce({ ok: true });
    await act(async () => { fireEvent.click(screen.getByText('发起分工')); });
    expect(mocks.invokeDomain).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'launchDivision', {
      sessionId: 'session-1', plan: { goal, lines: [1], review: true, saveBrief: true },
    });
    expect(onStarted).toHaveBeenCalledWith(goal);
    expect(mocks.launchRecipe).not.toHaveBeenCalled();
  });

  it.each([
    goal,
    '请分工核对metrics.md和rules.md，以metrics.md为准',
    '请组一个团队来撰写中文简报。',
    'Please set up a team to research the proposal.',
    '请安排一人负责撰写简报，另一人负责复核。',
    'Please have one person write the brief and another review it.',
    '请让一人核对 metrics.md，另一人核对 rules.md',
    '请分工，一人写简报，一人复核。',
    'Divide the task of checking metrics.md and rules.md. Cite each source and independently review the brief.',
    '请分工核对两份翻译稿，分别标注来源，独立复核后交一份中文简报。',
    '请分工调查两份压缩包的来源，独立复核后提交报告。',
    '请组一个团队来整理这几份材料，周五前给我一份报告', '帮我组一个团队来调研竞品', '请分工核对 指标.md 和 规则.md',
    '请用团队来完成这份报告', '请让团队分工完成报告', '请让团队去调研竞品', '请组一个团队来优化官网',
    '请组一个团队来调研竞品。重点看定价，周五前给我一份报告。谢谢。', '请组一个团队来完成以下工作：调研竞品、写一份报告',
    'Set up a team to write the report. Focus on pricing.',
    '目标是写完竞品调研。请组一个团队来完成。',
    'Set up a team to compare the two proposals, then give me one brief.',
    '请安排一人查资料、一人写报告',
    '请让两位成员分别核对 metrics.md 和 rules.md',
    'Have one member check metrics.md and another check rules.md.',
  ])('keeps the material under review in the preview goal: %s', async value => {
    useComposerStore.getState().setSelectedTeamRecipeId(null);
    const onSend = vi.fn();
    render(React.createElement(DivisionPreview, { sessionId: 'session-1', disabled: false, onStarted: vi.fn() }));
    await submit(makeParams({ value, onSend, buildEnvelope: vi.fn(() => ({ content: value })) as never }));
    expect(screen.getByDisplayValue(value)).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
    expect(mocks.invokeDomain).not.toHaveBeenCalled();
    expect(mocks.launchRecipe).not.toHaveBeenCalled();
    expect(mocks.launchTeamRecipe).not.toHaveBeenCalled();
  });

  it('keeps the plan editable when the session has no folder for named sources', async () => {
    useComposerStore.getState().previewDivision(goal);
    mocks.invokeDomain.mockResolvedValueOnce({ ok: false, error: 'TEAM_SOURCE_FOLDER_REQUIRED' });
    const onStarted = vi.fn();
    render(React.createElement(DivisionPreview, { sessionId: 'session-1', disabled: false, onStarted }));
    await act(async () => { fireEvent.click(screen.getByText('发起分工')); });
    expect(mocks.toast.error).toHaveBeenCalledWith('请先选择工作文件夹。');
    expect(screen.getByDisplayValue(goal)).toBeTruthy();
    expect(onStarted).not.toHaveBeenCalled();
  });

  it('allows manual division even for a uniform operation', () => {
    const draft = '请分工处理这 10 份文档，统一转换成 PDF';
    useComposerStore.getState().setSelectedTeamRecipeId(null);
    render(React.createElement(InputAddMenu, { draft, onFileSelect: vi.fn(), onSelectCapability: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: '更多输入选项' }));
    fireEvent.click(screen.getByRole('button', { name: '团队' }));
    fireEvent.click(screen.getByText('按任务分工'));
    expect(useComposerStore.getState().divisionGoal).toBe(draft);
    render(React.createElement(DivisionPreview, { sessionId: 'session-1', disabled: false, onStarted: vi.fn() }));
    expect(screen.getByDisplayValue(draft)).toBeTruthy();
    expect(mocks.launchRecipe).not.toHaveBeenCalled();
    expect(mocks.launchTeamRecipe).not.toHaveBeenCalled();
    expect(mocks.invokeDomain).not.toHaveBeenCalled();
  });

  it('sends an unchanged draft normally once after cancelling an automatic preview', async () => {
    const value = '请分工核对 a.md、b.md 和 c.md，交一份简报';
    const onSend = vi.fn().mockResolvedValue(true);
    const params = makeParams({ value, onSend, buildEnvelope: vi.fn(() => ({ content: value })) as never });
    useComposerStore.getState().setSelectedTeamRecipeId(null);
    render(React.createElement(DivisionPreview, { sessionId: 'session-1', disabled: false, onStarted: vi.fn() }));
    await submit(params);
    fireEvent.click(screen.getByText('取消'));
    expect(onSend).not.toHaveBeenCalled();
    await submit(params);
    expect(onSend).toHaveBeenCalledOnce();
    expect(useComposerStore.getState().divisionGoal).toBeNull();
    expect(mocks.invokeDomain).not.toHaveBeenCalled();
    await submit(params);
    expect(useComposerStore.getState().divisionGoal).toBe(value);
  });

  it.each([true, false])('keeps project edits until the host accepts the plan: %s', async ok => {
    const edited = goal + '保留出处。';
    const originalId = useSessionStore.getState().currentSessionId;
    const close = vi.spyOn(useAppStore.getState(), 'closeSecondaryPages');
    const create = vi.spyOn(useSessionStore.getState(), 'createSession').mockImplementation(async (_, options) => {
      if (!options?.preserveSecondaryPages) useComposerStore.getState().hydrateFromSession('new', null);
      useSessionStore.setState({ currentSessionId: 'new' });
      return { id: 'new' } as never;
    });
    try {
      useComposerStore.getState().previewDivision(goal);
      mocks.invokeDomain.mockResolvedValueOnce({ ok });
      render(React.createElement(DivisionPreview, { sessionId: null, scopeProjectId: 'project', disabled: false, onStarted: vi.fn() }));
      fireEvent.change(screen.getByDisplayValue(goal), { target: { value: edited } });
      fireEvent.click(screen.getAllByText('移除')[0]);
      fireEvent.click(screen.getByRole('switch'));
      await act(async () => { fireEvent.click(screen.getByText('发起分工')); });
      expect(create).toHaveBeenCalledWith('按任务分工', expect.objectContaining({ preserveSecondaryPages: true }));
      expect(mocks.invokeDomain).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'launchDivision', {
        sessionId: 'new', plan: { goal: edited, lines: [1], review: true, saveBrief: false },
      });
      expect(close).toHaveBeenCalledTimes(ok ? 1 : 0);
      if (!ok) {
        expect(screen.getByDisplayValue(edited)).toBeTruthy();
        expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
        expect(screen.getByText('恢复')).toBeTruthy();
      }
    } finally {
      close.mockRestore();
      create.mockRestore();
      useSessionStore.setState({ currentSessionId: originalId });
    }
  });

  it('creates a session in the originating project before launch', async () => {
    const createSession = vi.spyOn(useSessionStore.getState(), 'createSession').mockResolvedValue({ id: 'new' } as never);
    try {
      useComposerStore.getState().previewDivision(goal);
      mocks.invokeDomain.mockResolvedValueOnce({ ok: true });
      render(React.createElement(DivisionPreview, { sessionId: null, scopeProjectId: 'project', disabled: false, onStarted: vi.fn() }));
      await act(async () => { fireEvent.click(screen.getByText('发起分工')); });
      expect(createSession).toHaveBeenCalledWith('按任务分工', expect.objectContaining({ projectId: 'project' }));
      expect(mocks.invokeDomain).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'launchDivision', expect.objectContaining({ sessionId: 'new' }));
    } finally { createSession.mockRestore(); }
  });

  it('splits two unspaced Chinese source mentions once each', async () => {
    useComposerStore.getState().setSelectedTeamRecipeId(null);
    render(React.createElement(DivisionPreview, { sessionId: 'session-1', disabled: false, onStarted: vi.fn() }));
    await submit(makeParams({ value: '请分工核对metrics.md和rules.md，以metrics.md为准' }));
    expect(screen.getAllByText(/只读调查/).map(el => el.textContent)).toEqual([
      '只读调查，注明来源 · metrics.md', '只读调查，注明来源 · rules.md',
    ]);
  });

  it.each([
    '请分工整理这 10 份文档，统一把它们转成 PDF',
    ...['归档', '翻译', '压缩', '重命名'].flatMap(verb => [
      `请分工${verb}这 10 份文档，统一把它们转成 PDF`,
      `请分工${verb}这 10 份文档，把它们转成 PDF`,
    ]),
    '分工调研大概得花多久', '团队分工有什么好处',
    'Please split the work between members and convert all 10 documents to PDF',
    'How long does it take to divide this task?',
    'What are the benefits of splitting work?',
    '请分工整理这 10 份文档', '请分工核对 a.md 和 a.md',
    '请分工核对 a.md 和 b.md 有什么好处',
    '请分工把 a.md 和 b.md 转成 PDF',
    '请分工核对 a.md，交付 b.md', '分工', 'Divide this task', 'Split the work between members',
    '分工核对 a.md 和 b.md 需要多久', '分工调查两份材料，独立复核通常要多久',
    '分工核对 a.md 和 b.md，需要多久', '分工核对 a.md 和 b.md，统一输出为 PDF',
    '组一个团队来做报告，需要多久', 'Divide the task of checking 10 files.',
    '按任务分工有哪些好处', '组个团队要多久', '帮我组个团队建设活动方案', '按任务分工是什么意思',
    '组个团队需要几个人', '平均值是多少？', '请分工核对每个文件，批量改名', '请批量处理 10 份文档',
    '请分工处理这 10 份文档，统一转 PDF', '请分工处理这些照片，都转 JPG',
    '请分工处理这批扫描件，统一把扫描结果输出为 PDF',
    '分工调查一般要几个星期', '请分工处理这 10 份文档，统一将它们另存为 PDF',
    '分工调查通常得花几个礼拜', '请分工处理这 10 份文档，统一将其保存为 PDF',
    '分工调查一般要几个工作日', '请分工处理这 10 份文档，统一把它们转成 PDF',
    '分工调研得花几个自然日', '请分工处理这些扫描件，全部将原件转换为 PDF',
    '分工调查一般要几天', '请分工处理这 10 份文档，统一转换成 PDF',
    '分工调研通常要几个小时', '请分工处理这十张图片，都缩小',
    '请分工处理这批照片，全部压缩', '请分工处理这十份合同，转成 PDF',
    '分工调查与独立调查有什么区别', '请分工处理这 10 份文件，按顺序逐份转成 PDF',
    '分工核对和单人核对有何不同', '请分工处理这些图片，逐张缩小',
    'Please divide this task: convert each document to PDF',
    '组一个团队来做报告需要多久', '组一个团队来做报告要多长时间', '组一个团队来做报告好不好', '组一个团队来做报告太贵了',
    'Have one person write the brief and another review it, roughly how long would that take',
    '一个人说涨价，另一个人说降价，帮我写个回复', '请帮我写个故事：一个人住在海边，另一个人住在山里',
    '请安排一人核对，另一人核对', '请分工把这 10 份文档转成 PDF，独立复核', '请分工翻译 a.md 和 b.md',
    '不要组一个团队来做报告', '请让一人核对 a.md，再转成 PDF',
    '请分工核对并统一转换成 PDF：a.md 和 b.md', '请分工核对并统一转换成 a.md 和 b.md', '请分工核对后批量改名 a.md 和 b.md',
    '请分工核对并统一转换成 PDF，独立复核', '请分工核对 a.md 和 b.md，交一份简报并统一转成 PDF',
    'Divide the task of checking and converting a.md and b.md.',
    '组一个团队来做报告有多难', '组一个团队来做报告很费劲', '组一个团队来做报告的成本', '让一人写稿，另一人审稿更合理',
    '请问组一个团队来做报告难不难', '帮我组一个团队来做报告有多难',
    '请让团队负责人审批合同', '请让团队负责人看一下这份文档', '请用团队分工表更新排期', '请用团队分工的方法写一份总结',
    '帮我用团队分工这个词造句', '请用团队来访记录写总结', '请让团队来信改得客气一点', '请让团队去年的数据做成图表',
    '请组建团队分工表', '请翻译这句话。请组一个团队来做报告', 'Set up a team to do list',
    '把下面三句话逐句翻译成英文：\n请组一个团队来做报告。\n请周五前交稿。\n谢谢。',
    '翻译成英文\n请组一个团队来做报告', '任务是逐句翻译。请组一个团队来做报告。', '目标是译好这两句。请组一个团队来做报告。请周五前交稿。',
    '请组一个团队来做报告。\n请周五前交稿。\n把上面两句翻译成英文。', '请组一个团队来做报告，把这句话翻译成英文',
    'Set up a team to write the report. Translate this into Chinese.',
    'Have one person write the brief and another review it. Translate this into Chinese.',
  ])('keeps ordinary and fixed requests in chat: %s', async value => {
    useComposerStore.getState().setSelectedTeamRecipeId(null);
    const onSend = vi.fn().mockResolvedValue(true);
    await submit(makeParams({ value, onSend, buildEnvelope: vi.fn(() => ({ content: value })) as never }));
    expect(onSend).toHaveBeenCalledOnce();
    expect(useComposerStore.getState().divisionGoal).toBeNull();
    expect(mocks.invokeDomain).not.toHaveBeenCalled();
    expect(mocks.launchRecipe).not.toHaveBeenCalled();
    expect(mocks.launchTeamRecipe).not.toHaveBeenCalled();
  });

  it('last explicit expert owns submit even when the message asks for division', async () => {
    const expert = { id: '青禾', name: '青禾', description: '写作', source: 'builtin' as const, isRole: true, modelTier: 'balanced', readonly: false, tools: [] };
    useAgentRegistryStore.setState({ entries: [expert], isLoaded: true });
    const store = useComposerStore.getState();
    store.previewDivision(goal);
    store.setSelectedTeamRecipeId('r1');
    render(React.createElement(InputAddMenu, { onFileSelect: vi.fn(), onSelectCapability: vi.fn() }));
    fireEvent.click(screen.getByRole('button', { name: '更多输入选项' }));
    fireEvent.click(screen.getByRole('button', { name: /专家/ }));
    fireEvent.click(screen.getByText(expert.name));
    const onSend = vi.fn().mockResolvedValue(true);
    await submit(makeParams({ value: goal, onSend, buildEnvelope: vi.fn(() => ({ content: goal })) as never }));
    expect(mocks.launchRecipe).not.toHaveBeenCalled();
    expect(onSend).toHaveBeenCalledOnce();
    expect(useComposerStore.getState().divisionGoal).toBeNull();
  });

  it('已有会话时用这句话当主题启动配方，不走普通对话', async () => {
    const onSend = vi.fn();
    await submit(makeParams({ onSend }));

    expect(mocks.launchRecipe).toHaveBeenCalledWith('session-1', 'r1', '帮我评审这次上线', []);
    expect(onSend).not.toHaveBeenCalled();
    expect(useComposerStore.getState().selectedTeamRecipeId).toBeNull();
  });

  it('成员条上 × 掉的待命成员随启动传给 host，且预选复位时排除标记一并清掉', async () => {
    useComposerStore.setState({ standbyExcludedMemberKeys: ['溯真'] });
    const onSend = vi.fn();
    await submit(makeParams({ onSend }));
    expect(onSend).not.toHaveBeenCalled();
    expect(useComposerStore.getState().selectedTeamRecipeId).toBeNull();

    expect(mocks.launchRecipe).toHaveBeenCalledWith('session-1', 'r1', '帮我评审这次上线', ['溯真']);
    expect(useComposerStore.getState().standbyExcludedMemberKeys).toEqual([]);
  });

  it('还没有会话时先建会话再启动', async () => {
    await submit(makeParams({ currentSessionId: null }));

    expect(mocks.launchTeamRecipe).toHaveBeenCalledWith('r1', '上线评审', '帮我评审这次上线', []);
    expect(mocks.launchRecipe).not.toHaveBeenCalled();
  });

  it('启动失败要把话还回输入框并报错，不能静默吞掉', async () => {
    mocks.launchRecipe.mockResolvedValue({ ok: false, error: '成员缺失' });
    const setValue = vi.fn();
    await submit(makeParams({ setValue }));

    expect(setValue).toHaveBeenCalledWith('帮我评审这次上线');
    expect(mocks.toast.error).toHaveBeenCalledWith('成员缺失');
  });

  it('去掉复核成员导致启动被拒时说人话，不露错误代码', async () => {
    mocks.launchRecipe.mockResolvedValue({ ok: false, error: 'INVALID_TEAM_CHECK_GRAPH' });
    await submit(makeParams());

    expect(mocks.toast.error).toHaveBeenCalledWith(expect.stringContaining('独立复核'));
    expect(mocks.toast.error).not.toHaveBeenCalledWith(expect.stringContaining('INVALID_TEAM_CHECK_GRAPH'));
  });

  it('配方已被删掉时清掉预选，这句话按普通消息发出去', async () => {
    useTeamRecipeStore.setState({ recipes: [], isLoaded: true });
    const onSend = vi.fn().mockResolvedValue(true);
    await submit(makeParams({ onSend, buildEnvelope: vi.fn(() => ({ content: '帮我评审这次上线' })) as never }));

    expect(mocks.launchRecipe).not.toHaveBeenCalled();
    expect(useComposerStore.getState().selectedTeamRecipeId).toBeNull();
    expect(onSend).toHaveBeenCalled();
  });
});
