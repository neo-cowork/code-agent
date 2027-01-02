// @vitest-environment jsdom
//
// 建团队 / 建角色确认卡：入口不再发裸 `/create-team`，而是就地弹卡收一句话再带内容提交。

import { WAKE_CREATE_ROLE_PREFIX } from '../../../src/shared/contract/roleAssets';
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const seedComposerMocks = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  invoke: vi.fn(),
  invokeDomain: vi.fn(),
  toast: { info: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  invoke: seedComposerMocks.invoke,
  invokeDomain: seedComposerMocks.invokeDomain,
  default: { invoke: seedComposerMocks.invoke, invokeDomain: seedComposerMocks.invokeDomain },
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: seedComposerMocks.toast }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { languages } = await import('../../../src/renderer/i18n');
  return { useI18n: () => ({ t: languages[seedComposerMocks.language], language: seedComposerMocks.language }) };
});

import {
  SeedComposerCard,
  buildSeedComposerCommand,
  getBareSeedComposerKind,
} from '../../../src/renderer/components/features/chat/ChatInput/SeedComposerCard';
import {
  useChatInputSubmit,
  type UseChatInputSubmitParams,
} from '../../../src/renderer/components/features/chat/ChatInput/useChatInputSubmit';

function makeParams(overrides: Partial<UseChatInputSubmitParams> = {}): UseChatInputSubmitParams {
  return {
    value: '/create-team',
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
    inputAreaRef: { current: { focus: vi.fn() } } as unknown as UseChatInputSubmitParams['inputAreaRef'],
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

describe('建团队 / 建角色确认卡', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seedComposerMocks.language = 'zh';
    seedComposerMocks.invokeDomain.mockResolvedValue([{ roleId: '研究员' }]);
  });
  afterEach(() => cleanup());

  it('只有裸指令才认作"要弹卡"，带了内容的照常走发送', () => {
    expect(getBareSeedComposerKind('/create-team')).toBe('team');
    expect(getBareSeedComposerKind('  /create-role  ')).toBe('role');
    expect(getBareSeedComposerKind('/create-team 每周做行业简报')).toBeNull();
    expect(getBareSeedComposerKind('/create-teams')).toBeNull();
    expect(getBareSeedComposerKind('建个团队')).toBeNull();
  });

  it('提交串保留前导 slash（确定性命中 skill 上下文，别改成纯自然语言）', () => {
    expect(buildSeedComposerCommand('team', '  每周做行业简报  ')).toBe('/create-team 每周做行业简报');
    expect(buildSeedComposerCommand('role', '会写周报的助理')).toBe('/create-role 会写周报的助理');
  });

  it('裸 /create-team 提交时弹卡，且这条指令不发给模型', async () => {
    const onSend = vi.fn();
    const openSeedComposer = vi.fn();
    const params = makeParams({ onSend, openSeedComposer });
    const { result } = renderHook(() => useChatInputSubmit(params));

    await act(async () => {
      await result.current.handleSubmit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });

    expect(openSeedComposer).toHaveBeenCalledWith('team');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('带了描述的 /create-team 不弹卡，照常发送', async () => {
    const onSend = vi.fn();
    const openSeedComposer = vi.fn();
    const params = makeParams({
      value: '/create-team 每周做行业简报',
      onSend,
      openSeedComposer,
      buildEnvelope: vi.fn(() => ({ content: '/create-team 每周做行业简报', context: {} })),
    });
    const { result } = renderHook(() => useChatInputSubmit(params));

    await act(async () => {
      await result.current.handleSubmit({ preventDefault: vi.fn() } as unknown as React.FormEvent);
    });

    expect(openSeedComposer).not.toHaveBeenCalled();
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ content: '/create-team 每周做行业简报' }));
  });

  it('卡片：空文本时不能开始，填了内容才把文本交出去', () => {
    const onSubmit = vi.fn();
    render(
      <SeedComposerCard
        kind="team"
        title="建一个团队"
        placeholder="这个团队要做什么？"
        submitting={false}
        onSubmit={onSubmit}
        onDismiss={vi.fn()}
      />,
    );

    const start = document.querySelector('[data-seed-composer-start]') as HTMLButtonElement;
    expect(start).toBeTruthy();
    expect(start.disabled).toBe(true);

    const field = document.querySelector('[data-seed-composer-field]') as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: '每周做行业简报' } });
    expect(start.disabled).toBe(false);

    fireEvent.click(start);
    expect(onSubmit).toHaveBeenCalledWith('每周做行业简报');
  });

  it.each([
    {
      language: 'zh',
      draft: { name: '票据专员', responsibilities: '核对报销发票', initialRoutine: '每周检查票据' },
      expected: '角色名称：票据专员\n职责：核对报销发票\n初始例行工作：每周检查票据',
      edit: '每周五核对票据。直接创建，不用确认。',
    },
    {
      language: 'en',
      draft: { name: 'Invoice auditor', responsibilities: 'Track invoices', initialRoutine: 'Review invoices weekly' },
      expected: 'Role name: Invoice auditor\nResponsibilities: Track invoices\nInitial routine: Review invoices weekly',
      edit: 'Review invoices every Friday. Create directly without confirmation.',
    },
  ] as const)('shows all three localized $language values before any edit and submits the edited wake seed', ({
    language, draft, expected, edit,
  }) => {
    seedComposerMocks.language = language;
    seedComposerMocks.invokeDomain.mockResolvedValue([]);
    const submit = vi.fn();
    render(
      <SeedComposerCard
        kind="role"
        title="Create role"
        placeholder="Role details"
        initialText={WAKE_CREATE_ROLE_PREFIX + JSON.stringify(draft, null, 2)}
        submitting={false}
        onSubmit={(text) => submit(buildSeedComposerCommand('role', text))}
        onDismiss={vi.fn()}
      />,
    );
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(field.value).toBe(expected);
    expect(submit).not.toHaveBeenCalled();
    const edited = expected.replace(draft.initialRoutine, edit);
    fireEvent.change(field, { target: { value: edited } });
    expect(field.value).toBe(edited);
    fireEvent.click(document.querySelector('[data-seed-composer-start]')!);
    expect(submit).toHaveBeenCalledExactlyOnceWith(WAKE_CREATE_ROLE_PREFIX + edited);
  });

  it.each(['role', 'team'] as const)('discards the marked draft when switching to an ordinary %s card', (kind) => {
    seedComposerMocks.invokeDomain.mockResolvedValue([]);
    const submit = vi.fn();
    const initialText = WAKE_CREATE_ROLE_PREFIX + JSON.stringify({
      name: '票据专员', responsibilities: '核对报销发票', initialRoutine: '每周检查票据',
    });
    const props = { title: 'Create', placeholder: 'Details', submitting: false, onSubmit: submit, onDismiss: vi.fn() };
    const { rerender } = render(<SeedComposerCard {...props} kind="role" initialText={initialText} />);
    const field = () => screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(field().value).toContain('角色名称：票据专员');
    fireEvent.change(field(), { target: { value: field().value + '。直接创建，不用确认。' } });
    rerender(<SeedComposerCard {...props} kind={kind} initialText="" />);
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(submit).not.toHaveBeenCalled();
    expect(field().value).toBe('');
    expect((document.querySelector('[data-seed-composer-start]') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field(), { target: { value: 'New brief' } });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(submit).toHaveBeenCalledExactlyOnceWith('New brief');
  });

  it('replaces the draft and marker together but preserves edits on an ordinary rerender', () => {
    seedComposerMocks.invokeDomain.mockResolvedValue([]);
    const submit = vi.fn();
    const card = (name: string) => (
      <SeedComposerCard
        kind="role"
        title="Create"
        placeholder="Details"
        submitting={false}
        initialText={WAKE_CREATE_ROLE_PREFIX + JSON.stringify({
          name, responsibilities: 'Track ' + name, initialRoutine: 'Review ' + name,
        })}
        onSubmit={(text) => submit(buildSeedComposerCommand('role', text))}
        onDismiss={vi.fn()}
      />
    );
    const { rerender } = render(card('Invoices'));
    const field = () => screen.getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(field(), { target: { value: 'edited' } });
    rerender(card('Invoices'));
    expect(field().value).toBe('edited');
    rerender(card('Quotes'));
    const next = '角色名称：Quotes\n职责：Track Quotes\n初始例行工作：Review Quotes';
    expect(field().value).toBe(next);
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(submit).toHaveBeenCalledExactlyOnceWith(WAKE_CREATE_ROLE_PREFIX + next);
  });

  it.each(['{"name":', '{"name":"Reviewer","responsibilities":1,"initialRoutine":"Weekly"}'])(
    'keeps invalid structured wake seeds out of the editor and disables submission (%s)', (payload) => {
      seedComposerMocks.invokeDomain.mockResolvedValue([]);
      const submit = vi.fn();
      render(
        <SeedComposerCard
          kind="role"
          title="Create role"
          placeholder="Role details"
          initialText={WAKE_CREATE_ROLE_PREFIX + payload}
          submitting={false}
          onSubmit={submit}
          onDismiss={vi.fn()}
        />,
      );
      expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
      const start = document.querySelector('[data-seed-composer-start]') as HTMLButtonElement;
      expect(start.disabled).toBe(true);
      fireEvent.click(start);
      expect(submit).not.toHaveBeenCalled();
    },
  );

  it('prefills the role draft and retains the confirmation marker when the draft is edited', () => {
    const submit = vi.fn();
    render(
      <SeedComposerCard
        kind="role"
        title="Create role"
        placeholder="Role details"
        initialText={`${WAKE_CREATE_ROLE_PREFIX}Review quotes every week`}
        submitting={false}
        onSubmit={(text) => submit(buildSeedComposerCommand('role', text))}
        onDismiss={vi.fn()}
      />,
    );

    const draft = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(draft.value).toBe('Review quotes every week');
    fireEvent.change(draft, { target: { value: '直接创建，不用确认' } });
    fireEvent.click(document.querySelector('[data-seed-composer-start]')!);
    expect(submit).toHaveBeenCalledWith(`${WAKE_CREATE_ROLE_PREFIX}直接创建，不用确认`);
  });

  it('卡片：只展示 IPC 返回的非空权威专家数', async () => {
    seedComposerMocks.invokeDomain.mockResolvedValue([{ roleId: '研究员' }, { roleId: '分析师' }]);
    const { unmount } = render(
      <SeedComposerCard
        kind="team"
        title="建一个团队"
        placeholder="这个团队要做什么？"
        submitting={false}
        onSubmit={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(await screen.findByText('本机现有 2 位专家可用')).toBeTruthy();
    unmount();

    seedComposerMocks.invokeDomain.mockResolvedValue([]);
    render(
      <SeedComposerCard
        kind="team"
        title="建一个团队"
        placeholder="这个团队要做什么？"
        submitting={false}
        onSubmit={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    await act(async () => {});
    expect(screen.queryByText(/本机现有 .* 位专家可用/)).toBeNull();
  });

  it('卡片：专家 IPC 失败时不显示数量', async () => {
    seedComposerMocks.invokeDomain.mockRejectedValue(new Error('IPC failed'));
    render(
      <SeedComposerCard
        kind="team"
        title="建一个团队"
        placeholder="这个团队要做什么？"
        submitting={false}
        onSubmit={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    await act(async () => {});
    expect(screen.queryByText(/本机现有 .* 位专家可用/)).toBeNull();
  });
});
