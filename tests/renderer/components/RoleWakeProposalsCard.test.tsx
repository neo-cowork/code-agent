// ============================================================================
// RoleWakeProposalsCard Tests — ③ 两条卡渲染；accept 走 seed 路径并消失（不碰
// skipFirstWake）；dismiss 移除
// ============================================================================
// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WAKE_CREATE_ROLE_PREFIX, type RoleWakeProposal } from '../../../src/shared/contract/roleAssets';
import { DomainInvokeError } from '../../../src/renderer/services/ipcService';

const listWakeProposals = vi.fn<(roleId: string) => Promise<RoleWakeProposal[]>>();
const acceptWakeProposal = vi.fn<(roleId: string, title: string) => Promise<{ prompt: string } | null>>();
const dismissWakeProposal = vi.fn<(roleId: string, title: string) => Promise<{ success: boolean }>>();
const skipFirstWake = vi.fn();
const goToExpertThread = vi.fn<(roleId: string, options?: { seed?: string }) => Promise<void>>();
const prepareExpertThread = vi.fn<(roleId: string) => Promise<((options?: { seed?: string }) => Promise<void>) | undefined>>();
// 2026-11-05 返修：提议卡现在先问 first wake（failed 时不渲染），mock 需覆盖 getFirstWake
const getFirstWake = vi.fn<(roleId: string) => Promise<unknown>>();

vi.mock('../../../src/renderer/services/rolesClient', () => ({
  listWakeProposals: (roleId: string) => listWakeProposals(roleId),
  acceptWakeProposal: (roleId: string, title: string) => acceptWakeProposal(roleId, title),
  dismissWakeProposal: (roleId: string, title: string) => dismissWakeProposal(roleId, title),
  skipFirstWake: (...args: unknown[]) => skipFirstWake(...args),
  getFirstWake: (roleId: string) => getFirstWake(roleId),
}));
vi.mock('../../../src/renderer/utils/inviteExpert', () => ({
  prepareExpertThread: (roleId: string) => prepareExpertThread(roleId),
  goToExpertThread: (...args: unknown[]) => goToExpertThread(...(args as [string, { seed?: string }?])),
}));

import { RoleWakeProposalsCard } from '../../../src/renderer/components/features/chat/RoleWakeProposalsCard';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { languages } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

const PROPOSALS: RoleWakeProposal[] = [
  { title: '改期 14:00 的会', prompt: '拟一封把 14:00 会议改期的邮件草稿', createdAt: '2026-10-26T01:00:00.000Z' },
  { title: '催一下报价', prompt: '起草跟进报价的邮件草稿', createdAt: '2026-10-26T01:00:00.000Z' },
];

const ROLE_PROPOSAL: RoleWakeProposal = {
  kind: 'create_role',
  title: 'Track recurring quote follow-ups',
  draft: {
    name: 'Supplier Follow-up Specialist',
    responsibilities: 'Track quotes and delivery promises',
    initialRoutine: 'Review outstanding quotes weekly',
  },
};

const ROLE_PROMPT = `${WAKE_CREATE_ROLE_PREFIX}${JSON.stringify(ROLE_PROPOSAL.draft)}`;

// The real create-role handoff runs against a fake session list, so these cover
// what the user ends up with: which chat is open and what the composer received.
const createSession = vi.fn<(title?: string) => Promise<{ id: string } | null>>();
const switchSession = vi.fn<(sessionId: string) => Promise<void>>();
const deleteSession = vi.fn<(sessionId: string) => Promise<void>>();
const composerSeeds: unknown[] = [];
const recordSeed = (event: Event) => { composerSeeds.push((event as CustomEvent).detail); };

describe('RoleWakeProposalsCard', () => {
  beforeEach(() => {
    composerSeeds.length = 0;
    window.addEventListener('app:openSeedComposer', recordSeed);
    useToastStore.setState({ toasts: [] });
    createSession.mockReset().mockImplementation(async () => {
      useSessionStore.setState({ currentSessionId: 'new-role-chat' });
      return { id: 'new-role-chat' };
    });
    switchSession.mockReset().mockImplementation(async (id) => { useSessionStore.setState({ currentSessionId: id }); });
    deleteSession.mockReset().mockResolvedValue(undefined);
    useSessionStore.setState({ currentSessionId: 'expert-chat', createSession, switchSession, deleteSession } as never);
    listWakeProposals.mockReset();
    acceptWakeProposal.mockReset();
    dismissWakeProposal.mockReset();
    skipFirstWake.mockReset();
    getFirstWake.mockReset().mockResolvedValue({ state: 'skipped', sourcesMode: 'connected', suggestions: [] });
    goToExpertThread.mockReset().mockResolvedValue(undefined);
    prepareExpertThread.mockReset().mockImplementation(async roleId => goToExpertThread.bind(null, roleId));
  });
  afterEach(() => {
    cleanup();
    window.removeEventListener('app:openSeedComposer', recordSeed);
    useAppStore.setState({ language: 'zh' });
  });

  it('两条提议各渲染成卡（标题按钮 + 先不按钮）', async () => {
    listWakeProposals.mockResolvedValue(PROPOSALS);
    render(<RoleWakeProposalsCard roleId="role-1" />);
    await waitFor(() => { expect(screen.getByTestId('role-wake-proposals-card')).toBeTruthy(); });
    expect(screen.getByText('改期 14:00 的会')).toBeTruthy();
    expect(screen.getByText('催一下报价')).toBeTruthy();
    expect(screen.getAllByText('先不')).toHaveLength(2);
  });

  it('无提议 / 拉取失败：不渲染', async () => {
    listWakeProposals.mockResolvedValue([]);
    const { container } = render(<RoleWakeProposalsCard roleId="role-1" />);
    await waitFor(() => { expect(listWakeProposals).toHaveBeenCalled(); });
    expect(container.querySelector('[data-testid="role-wake-proposals-card"]')).toBeNull();
  });

  it('keeps the suggestion when home selection is cancelled', async () => {
    listWakeProposals.mockResolvedValue(PROPOSALS);
    prepareExpertThread.mockResolvedValueOnce(undefined);
    render(<RoleWakeProposalsCard roleId="role-1" />);
    fireEvent.click(await screen.findByText('改期 14:00 的会'));
    await waitFor(() => expect(prepareExpertThread).toHaveBeenCalledWith('role-1'));
    expect(acceptWakeProposal).not.toHaveBeenCalled();
    expect(goToExpertThread).not.toHaveBeenCalled();
    expect(screen.getByText('改期 14:00 的会')).toBeTruthy();
  });

  it('accept：以返回的 prompt 走 goToExpertThread seed 路径，卡片消失，不调 skipFirstWake', async () => {
    listWakeProposals.mockResolvedValue(PROPOSALS);
    acceptWakeProposal.mockResolvedValue({ prompt: '拟一封把 14:00 会议改期的邮件草稿' });
    render(<RoleWakeProposalsCard roleId="role-1" />);
    await waitFor(() => { expect(screen.getByText('改期 14:00 的会')).toBeTruthy(); });
    fireEvent.click(screen.getByText('改期 14:00 的会'));
    await waitFor(() => { expect(goToExpertThread).toHaveBeenCalledWith('role-1', { seed: '拟一封把 14:00 会议改期的邮件草稿' }); });
    await waitFor(() => { expect(screen.queryByText('改期 14:00 的会')).toBeNull(); });
    expect(skipFirstWake).not.toHaveBeenCalled();
    // 另一张卡还在（只移除被点的那张）
    expect(screen.getByText('催一下报价')).toBeTruthy();
  });

  it('shows the role draft and hands the accepted slash prefill to role authoring', async () => {
    listWakeProposals.mockResolvedValue([ROLE_PROPOSAL]);
    acceptWakeProposal.mockResolvedValue({ prompt: ROLE_PROMPT });
    render(<RoleWakeProposalsCard roleId="role-1" />);

    expect(await screen.findByText('创建新角色 · Supplier Follow-up Specialist')).toBeTruthy();
    expect(screen.getByText('职责 Track quotes and delivery promises')).toBeTruthy();
    expect(screen.getByText('初始例行工作 Review outstanding quotes weekly')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '接受' }));
    await waitFor(() => expect(composerSeeds).toEqual([{ kind: 'role', initialText: ROLE_PROMPT }]));
    expect(acceptWakeProposal).toHaveBeenCalledExactlyOnceWith('role-1', ROLE_PROPOSAL.title);
    expect(createSession).toHaveBeenCalledExactlyOnceWith('新建角色');
    expect(createSession.mock.invocationCallOrder[0]).toBeLessThan(acceptWakeProposal.mock.invocationCallOrder[0]);
    expect(deleteSession).not.toHaveBeenCalled();
    expect(prepareExpertThread).not.toHaveBeenCalled();
    expect(goToExpertThread).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId('role-wake-proposals-card')).toBeNull());
  });

  it.each(['zh', 'en'] as const)('%s keeps the role draft when no session opens and prefills it once on retry', async (language) => {
    useAppStore.setState({ language });
    const accept = languages[language].roleWakeProposals.accept;
    listWakeProposals.mockResolvedValue([ROLE_PROPOSAL]);
    acceptWakeProposal.mockResolvedValue({ prompt: ROLE_PROMPT });
    createSession.mockResolvedValueOnce(null);
    render(<RoleWakeProposalsCard roleId="role-1" />);

    fireEvent.click(await screen.findByRole('button', { name: accept }));
    await waitFor(() => expect(createSession).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((screen.getByRole('button', { name: accept }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByText(new RegExp(ROLE_PROPOSAL.draft.initialRoutine))).toBeTruthy();
    expect(acceptWakeProposal).not.toHaveBeenCalled();
    expect(composerSeeds).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: accept }));
    await waitFor(() => expect(screen.queryByTestId('role-wake-proposals-card')).toBeNull());
    expect(acceptWakeProposal).toHaveBeenCalledTimes(1);
    expect(composerSeeds).toEqual([{ kind: 'role', initialText: ROLE_PROMPT }]);
    expect(useSessionStore.getState().currentSessionId).toBe('new-role-chat');
  });

  it('removes a role draft handled elsewhere without opening a session', async () => {
    listWakeProposals.mockResolvedValueOnce([ROLE_PROPOSAL]).mockResolvedValue([]);
    render(<RoleWakeProposalsCard roleId="role-1" />);
    fireEvent.click(await screen.findByRole('button', { name: '接受' }));
    await waitFor(() => expect(screen.queryByTestId('role-wake-proposals-card')).toBeNull());
    expect(createSession).not.toHaveBeenCalled();
    expect(acceptWakeProposal).not.toHaveBeenCalled();
    expect(composerSeeds).toEqual([]);
  });

  it('returns to the expert chat when another window takes the draft while the session opens', async () => {
    listWakeProposals.mockResolvedValue([ROLE_PROPOSAL]);
    acceptWakeProposal.mockRejectedValue(new DomainInvokeError('NOT_FOUND', 'proposal not found'));
    render(<RoleWakeProposalsCard roleId="role-1" />);
    fireEvent.click(await screen.findByRole('button', { name: '接受' }));
    await waitFor(() => expect(screen.queryByTestId('role-wake-proposals-card')).toBeNull());
    expect(deleteSession).toHaveBeenCalledExactlyOnceWith('new-role-chat');
    expect(useSessionStore.getState().currentSessionId).toBe('expert-chat');
    expect(composerSeeds).toEqual([]);
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  it('keeps the draft and explains when the host cannot hand it over, then accepts a retry', async () => {
    listWakeProposals.mockResolvedValue([ROLE_PROPOSAL]);
    acceptWakeProposal.mockRejectedValueOnce(new DomainInvokeError('INTERNAL_ERROR', 'write failed'))
      .mockResolvedValue({ prompt: ROLE_PROMPT });
    render(<RoleWakeProposalsCard roleId="role-1" />);
    fireEvent.click(await screen.findByRole('button', { name: '接受' }));
    await waitFor(() => expect(useToastStore.getState().toasts).toMatchObject([
      { type: 'error', message: languages.zh.roleWakeProposals.openFailed },
    ]));
    expect(deleteSession).toHaveBeenCalledExactlyOnceWith('new-role-chat');
    expect(useSessionStore.getState().currentSessionId).toBe('expert-chat');
    expect(composerSeeds).toEqual([]);

    await waitFor(() => expect((screen.getByRole('button', { name: '接受' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: '接受' }));
    await waitFor(() => expect(composerSeeds).toEqual([{ kind: 'role', initialText: ROLE_PROMPT }]));
    expect(deleteSession).toHaveBeenCalledTimes(1);
  });

  it('dismisses a role draft without entering the create-role workflow', async () => {
    listWakeProposals.mockResolvedValue([ROLE_PROPOSAL]);
    dismissWakeProposal.mockResolvedValue({ success: true });
    render(<RoleWakeProposalsCard roleId="role-1" />);

    fireEvent.click(await screen.findByRole('button', { name: '先不' }));
    await waitFor(() => expect(screen.queryByTestId('role-wake-proposals-card')).toBeNull());
    expect(dismissWakeProposal).toHaveBeenCalledWith('role-1', ROLE_PROPOSAL.title);
    expect(acceptWakeProposal).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    expect(composerSeeds).toEqual([]);
  });

  it('accept 返回 null（已不在 pending）：本地移除，不走路由', async () => {
    listWakeProposals.mockResolvedValue([PROPOSALS[0]]);
    acceptWakeProposal.mockResolvedValue(null);
    render(<RoleWakeProposalsCard roleId="role-1" />);
    await waitFor(() => { expect(screen.getByText('改期 14:00 的会')).toBeTruthy(); });
    fireEvent.click(screen.getByText('改期 14:00 的会'));
    await waitFor(() => { expect(screen.queryByText('改期 14:00 的会')).toBeNull(); });
    expect(goToExpertThread).not.toHaveBeenCalled();
  });

  it('accept 被宿主 NOT_FOUND 拒绝：卡片消失，不走路由，不留下未处理拒绝', async () => {
    listWakeProposals.mockResolvedValue([PROPOSALS[0]]);
    acceptWakeProposal.mockRejectedValue(new DomainInvokeError('NOT_FOUND', 'proposal not found'));
    render(<RoleWakeProposalsCard roleId="role-1" />);
    await waitFor(() => { expect(screen.getByText('改期 14:00 的会')).toBeTruthy(); });
    fireEvent.click(screen.getByText('改期 14:00 的会'));
    await waitFor(() => { expect(screen.queryByText('改期 14:00 的会')).toBeNull(); });
    expect(goToExpertThread).not.toHaveBeenCalled();
    expect(skipFirstWake).not.toHaveBeenCalled();
  });

  it('dismiss：调 dismissWakeProposal 并移除该卡', async () => {
    listWakeProposals.mockResolvedValue(PROPOSALS);
    dismissWakeProposal.mockResolvedValue({ success: true });
    render(<RoleWakeProposalsCard roleId="role-1" />);
    await waitFor(() => { expect(screen.getByText('催一下报价')).toBeTruthy(); });
    fireEvent.click(screen.getAllByText('先不')[1]);
    await waitFor(() => { expect(dismissWakeProposal).toHaveBeenCalledWith('role-1', '催一下报价'); });
    await waitFor(() => { expect(screen.queryByText('催一下报价')).toBeNull(); });
    expect(screen.getByText('改期 14:00 的会')).toBeTruthy();
  });
});
