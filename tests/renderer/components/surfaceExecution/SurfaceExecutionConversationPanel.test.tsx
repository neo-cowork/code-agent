// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SurfaceExecutionConversationPanel } from '../../../../src/renderer/components/features/surfaceExecution/SurfaceExecutionConversationPanel';
import { SurfaceExecutionCompactBar } from '../../../../src/renderer/components/features/surfaceExecution/SurfaceExecutionCompactBar';
import { getSurfaceExecutionTranslations, surfaceExecutionZh } from '../../../../src/renderer/i18n/surfaceExecution';
import type { SurfaceSessionStateV1 } from '../../../../src/shared/contract/surfaceExecution';
import { useAppStore } from '../../../../src/renderer/stores/appStore';
import { surfaceEvent, surfaceEvidence, surfaceScope, surfaceSession } from './fixtures';

beforeEach(() => {
  useAppStore.setState({ language: 'zh' });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
  vi.clearAllMocks();
});

describe('SurfaceExecutionConversationPanel', () => {
  it('keeps three concurrent sessions independently visible at conversation level', async () => {
    const managed = surfaceSession({
      id: 'managed',
      title: '旅行网站首页',
      state: 'waiting_permission',
      updatedAt: 9_000,
      evidence: [surfaceEvidence('shot-managed')],
      outputs: [{ ref: 'artifact-managed', kind: 'artifact', label: '旅行网站 HTML' }],
    });
    const relayScope = surfaceScope('relay');
    const relay = surfaceSession({
      id: 'relay',
      title: '订单确认页',
      provider: 'relay',
      state: 'waiting_human',
      updatedAt: 8_000,
      events: [surfaceEvent(relayScope, {
        provider: 'relay',
        sessionState: 'waiting_human',
        phase: 'human',
        status: 'waiting',
        userSummary: '请完成验证码后继续',
      })],
      outputs: [{ ref: 'download-relay', kind: 'download', label: '订单回执' }],
    });
    const computerScope = surfaceScope('computer');
    const computer = surfaceSession({
      id: 'computer',
      title: '预览窗口',
      surface: 'computer',
      provider: 'native-cua',
      state: 'failed',
      updatedAt: 7_000,
      events: [surfaceEvent(computerScope, {
        surface: 'computer',
        provider: 'native-cua',
        sessionState: 'failed',
        phase: 'recover',
        status: 'running',
        userSummary: '正在重新连接预览窗口',
      })],
      outputs: [{ ref: 'file-computer', kind: 'file', label: '最终截图 PNG' }],
    });
    const onControl = vi.fn().mockResolvedValue(undefined);

    const view = render(
      <SurfaceExecutionConversationPanel
        conversationId="conversation-1"
        sessions={[managed, relay, computer]}
        translations={surfaceExecutionZh}
        now={10_000}
        onControl={onControl}
      />,
    );

    expect(screen.getByTestId('surface-execution-conversation-panel').getAttribute('data-placement')).toBe('conversation');
    expect(screen.getAllByTestId('surface-execution-session')).toHaveLength(3);
    expect(screen.getByText('3 个执行会话')).toBeTruthy();
    expect(view.container.textContent).toContain('旅行网站首页');
    expect(view.container.textContent).toContain('订单确认页');
    expect(view.container.textContent).toContain('Preview · 预览窗口');
    expect(view.container.textContent).toContain('旅行网站 HTML');
    expect(view.container.textContent).toContain('订单回执');
    expect(view.container.textContent).toContain('最终截图 PNG');
    expect(screen.getByTestId('surface-human-takeover-card')).toBeTruthy();
    expect(screen.getByTestId('surface-recovery-card')).toBeTruthy();
    expect(screen.getAllByTestId('surface-evidence-list')[0].getAttribute('data-persistence')).toBe('conversation');
    expect(screen.getAllByTestId('surface-resources')[0].getAttribute('data-persistence')).toBe('conversation');

    const managedCard = screen.getByRole('heading', { level: 3, name: /旅行网站首页/ }).closest('article');
    expect(managedCard).not.toBeNull();
    fireEvent.click(within(managedCard!).getByRole('button', { name: /^暂停:/ }));
    await waitFor(() => expect(onControl).toHaveBeenCalledWith({
      version: 1,
      conversationId: 'conversation-1',
      surfaceSessionId: 'surface-managed',
      action: 'pause',
    }));
  });

  it.each([
    ['zh', '用时 3 秒', '已运行'],
    ['en', 'Ran for 3s', 'Running for'],
  ] as const)('stops the clock of an operation that ended, in %s', (language, ended, running) => {
    useAppStore.setState({ language });
    const panel = (state: SurfaceSessionStateV1) => render(
      <SurfaceExecutionConversationPanel
        conversationId="conversation-1"
        sessions={[surfaceSession({ id: 'desktop', surface: 'computer', state })]}
        now={3_601_000}
      />,
    ).container.textContent;

    expect(panel('running')).toContain(running);
    cleanup();
    for (const state of ['completed', 'failed'] as const) {
      const text = panel(state);
      expect(text).toContain(ended);
      expect(text).not.toContain(running);
      cleanup();
    }
  });

  it('forces compatibility projections to remain read-only even if controls are present', () => {
    const compatibility = surfaceSession({
      id: 'compat',
      title: '旧会话页面',
      source: 'compat',
      writable: false,
    });
    compatibility.availableControls = ['pause', 'takeover', 'stop'];
    compatibility.events[0].availableControls = ['pause', 'stop'];
    const onControl = vi.fn();

    render(
      <SurfaceExecutionConversationPanel
        conversationId="conversation-1"
        sessions={[compatibility]}
        translations={surfaceExecutionZh}
        onControl={onControl}
      />,
    );

    expect(screen.getByText('历史兼容记录')).toBeTruthy();
    expect(screen.getByTestId('surface-controls').getAttribute('data-readonly')).toBe('true');
    expect(screen.queryByRole('button', { name: /^暂停:/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^我来操作:/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^停止:/ })).toBeNull();
    expect(onControl).not.toHaveBeenCalled();
  });

  it('filters wrong-conversation sessions and wrong-owner events before rendering', () => {
    const owner = surfaceSession({ id: 'owner', title: 'Owner target', state: 'waiting_human' });
    const foreignScope = surfaceScope('foreign', 'conversation-2');
    owner.events.push(surfaceEvent(foreignScope, { userSummary: 'Foreign event must stay hidden' }));

    const { rerender } = render(
      <SurfaceExecutionConversationPanel
        conversationId="conversation-1"
        sessions={[owner, surfaceSession({ id: 'foreign', conversationId: 'conversation-2' })]}
        translations={surfaceExecutionZh}
      />,
    );

    expect(screen.getAllByTestId('surface-execution-session')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 3, name: /Owner target/ })).toBeTruthy();
    expect(screen.queryByText('Foreign event must stay hidden')).toBeNull();

    rerender(
      <SurfaceExecutionConversationPanel
        conversationId="conversation-1"
        projection={{
          version: 1,
          conversationId: 'conversation-2',
          sessions: [owner],
          mode: 'native',
          updatedAt: 10,
        }}
        translations={surfaceExecutionZh}
      />,
    );
    expect(screen.queryByTestId('surface-execution-conversation-panel')).toBeNull();
  });

  it('never renders internal refs, raw operations, selectors, grant ids, paths, or binary evidence', () => {
    const session = surfaceSession({
      id: 'safe',
      title: 'Safe target',
      state: 'waiting_human',
      provider: 'browser_action selector=#password',
      evidence: [surfaceEvidence('grant-raw-evidence', {
        assetRef: 'data:image/png;base64,surface-secret-canary-asset',
      })],
      outputs: [{ ref: '/Users/linchen/private/secret.png', kind: 'file', label: 'Safe result' }],
    });
    session.events[0].operation = {
      action: 'browser_action',
      risk: 'selector=#password',
      approvalScope: 'grantId=grant-raw',
      expectedOutcome: '{"selector":"#password"}',
    };
    Object.assign(session.events[0], { reasoning: 'private model chain of thought' });
    if (session.session.activeTarget?.kind === 'browser') {
      session.session.activeTarget.origin = 'https://surface-secret-canary-domain.example/private';
    }
    Object.assign(session.session, { grantId: 'grant-raw' });

    const view = render(
      <SurfaceExecutionConversationPanel
        conversationId="conversation-1"
        sessions={[session]}
        translations={surfaceExecutionZh}
      />,
    );
    const html = view.container.innerHTML;

    expect(view.container.textContent).toContain('Safe target');
    expect(view.container.textContent).toContain('Safe result');
    expect(html).not.toContain('browser_action');
    expect(html).not.toContain('#password');
    expect(html).not.toContain('grant-raw');
    expect(html).not.toContain('tab-safe');
    expect(html).not.toContain('/Users/linchen');
    expect(html).not.toContain('surface-secret-canary');
    expect(html).not.toContain('data:image');
    expect(html).not.toContain('private model chain of thought');
  });

  it('uses the standalone English surface-execution dictionary', () => {
    useAppStore.setState({ language: 'en' });
    render(
      <SurfaceExecutionConversationPanel
        conversationId="conversation-1"
        sessions={[surfaceSession({ id: 'english', title: 'Checkout page', state: 'waiting_human' })]}
      />,
    );

    expect(screen.getByRole('region', { name: 'Browser use' })).toBeTruthy();
    expect(screen.getByText('Live execution ledger')).toBeTruthy();
    expect(screen.getByText('Permission scope')).toBeTruthy();
    expect(screen.getByText('Execution timeline')).toBeTruthy();
  });

  // B1-R · R3：行内投影二分——常规态一行紧凑条，交互态保持完整卡
  describe('B1-R · R3 compact projection', () => {
    it('renders a one-line compact bar for routine running/completed browser sessions', () => {
      render(
        <SurfaceExecutionConversationPanel
          conversationId="conversation-1"
          sessions={[
            surfaceSession({ id: 'managed', title: '旅行网站首页' }),
            surfaceSession({ id: 'done', title: '结算页', state: 'completed', updatedAt: 6_000 }),
          ]}
          translations={surfaceExecutionZh}
        />,
      );

      const bars = screen.getAllByTestId('surface-execution-compact-bar');
      expect(bars).toHaveLength(2);
      expect(bars[0].getAttribute('data-state')).toBe('completed');
      expect(bars[0].textContent).toContain('浏览器 · 已结束');
      expect(bars[1].getAttribute('data-state')).toBe('running');
      expect(bars[1].textContent).toContain('浏览器 · 正在操作 managed.example.test');
      expect(screen.queryByTestId('surface-execution-session')).toBeNull();
      // 全部紧凑时连面板头（浏览器操作 / N 个执行会话 / 账本徽标）也一并省掉
      expect(screen.queryByText('浏览器操作')).toBeNull();
      expect(screen.queryByText('实时执行账本')).toBeNull();
    });

    it('keeps the full inline card when the session needs user interaction', () => {
      render(
        <SurfaceExecutionConversationPanel
          conversationId="conversation-1"
          sessions={[
            surfaceSession({ id: 'managed', title: '旅行网站首页' }),
            surfaceSession({ id: 'relay', title: '订单确认页', state: 'waiting_human', updatedAt: 6_000 }),
          ]}
          translations={surfaceExecutionZh}
        />,
      );

      // 交互态完整卡不动，常规态仍收敛为紧凑条，面板头因完整卡存在而保留
      expect(screen.getByTestId('surface-execution-session')).toBeTruthy();
      expect(screen.getByTestId('surface-human-takeover-card')).toBeTruthy();
      expect(screen.getAllByTestId('surface-execution-compact-bar')).toHaveLength(1);
      expect(screen.getByText('2 个执行会话')).toBeTruthy();
    });

    it('opens the workbench browser tab when the compact bar is clicked', () => {
      const original = useAppStore.getState().openWorkbenchTab;
      const openWorkbenchTab = vi.fn();
      useAppStore.setState({ openWorkbenchTab });
      try {
        render(
          <SurfaceExecutionConversationPanel
            conversationId="conversation-1"
            sessions={[surfaceSession({ id: 'managed', title: '旅行网站首页' })]}
            translations={surfaceExecutionZh}
          />,
        );

        fireEvent.click(screen.getByTestId('surface-execution-compact-bar'));
        expect(openWorkbenchTab).toHaveBeenCalledWith('browser', { source: 'user' });
      } finally {
        useAppStore.setState({ openWorkbenchTab: original });
      }
    });

    const SESSION_STATES: SurfaceSessionStateV1[] = [
      'preparing',
      'waiting_permission',
      'running',
      'waiting_human',
      'paused',
      'stopping',
      'completed',
      'failed',
    ];
    const WORKING_STATES = new Set<SurfaceSessionStateV1>(['preparing', 'running', 'stopping']);

    it.each(['zh', 'en'] as const)('maps every session state on the compact bar (%s)', (language) => {
      const copy = getSurfaceExecutionTranslations(language);
      const workingSentence = language === 'zh' ? '正在操作' : 'Working on';
      for (const state of SESSION_STATES) {
        const view = render(
          <SurfaceExecutionCompactBar
            session={surfaceSession({ id: 'page', title: 'Example', state })}
            copy={copy}
          />,
        );
        const bar = screen.getByTestId('surface-execution-compact-bar');
        expect(bar.getAttribute('data-state')).toBe(state);
        const text = bar.textContent ?? '';
        if (WORKING_STATES.has(state)) {
          expect(text).toContain(language === 'zh'
            ? '浏览器 · 正在操作 page.example.test'
            : 'Browser · Working on page.example.test');
          expect(bar.querySelector('.animate-spin')).not.toBeNull();
        } else {
          expect(text).not.toContain(workingSentence);
          expect(bar.querySelector('.animate-spin')).toBeNull();
        }
        if (state === 'completed') expect(text).toContain(language === 'zh' ? '浏览器 · 已结束' : 'Browser · Ended');
        if (state === 'failed') expect(text).toContain(language === 'zh' ? '浏览器 · 已失败' : "Browser · Didn't finish");
        if (state === 'paused') expect(text).toContain(language === 'zh' ? '浏览器 · 已暂停' : 'Browser · Paused');
        view.unmount();
      }
    });

    it.each(['zh', 'en'] as const)('panel bar stays off the working sentence for ended, failed, and paused sessions (%s)', (language) => {
      const copy = getSurfaceExecutionTranslations(language);
      const workingSentence = language === 'zh' ? '正在操作' : 'Working on';
      const { unmount } = render(
        <SurfaceExecutionConversationPanel
          conversationId="conversation-1"
          sessions={[
            surfaceSession({ id: 'prep', state: 'preparing', updatedAt: 9_000 }),
            surfaceSession({ id: 'run', state: 'running', updatedAt: 8_000 }),
            surfaceSession({ id: 'stop', state: 'stopping', updatedAt: 7_000 }),
            surfaceSession({ id: 'done', state: 'completed', updatedAt: 6_000 }),
            surfaceSession({ id: 'hold', state: 'paused', updatedAt: 5_000 }),
            surfaceSession({ id: 'bad', state: 'failed', updatedAt: 4_000 }),
          ]}
          translations={copy}
        />,
      );
      const bars = screen.getAllByTestId('surface-execution-compact-bar');
      const byState = new Map(bars.map((bar) => [bar.getAttribute('data-state'), bar.textContent ?? '']));
      expect(byState.get('preparing')).toContain(workingSentence);
      expect(byState.get('running')).toContain(workingSentence);
      expect(byState.get('stopping')).toContain(workingSentence);
      expect(byState.get('completed')).not.toContain(workingSentence);
      expect(byState.get('paused')).not.toContain(workingSentence);
      expect(byState.has('failed')).toBe(false);
      expect(screen.getByTestId('surface-execution-session').textContent ?? '').not.toContain(workingSentence);
      for (const state of ['preparing', 'running', 'stopping'] as const) {
        const bar = bars.find((candidate) => candidate.getAttribute('data-state') === state);
        expect(bar?.querySelector('.animate-spin')).not.toBeNull();
      }
      for (const state of ['completed', 'paused'] as const) {
        const bar = bars.find((candidate) => candidate.getAttribute('data-state') === state);
        expect(bar?.querySelector('.animate-spin')).toBeNull();
      }
      unmount();
    });
  });
});
