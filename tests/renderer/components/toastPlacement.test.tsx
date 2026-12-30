// @vitest-environment jsdom
// jsdom 没有布局：这里的用例锁「契约」（占位变量发布/清除、Footer 消费、贴底列表
// 随占位增长同帧钉底、锚定与点击穿透 class），真实几何（盒子不相交、elementFromPoint、
// 真滚动）由 web 构建的 Playwright 证据页证明（N-FIX-TOAST-COVERS-LAST-MESSAGE-ACTIONS ②）。
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastContainer } from '../../../src/renderer/components/Toast';
import { isDeniedNoticeExposed, setToastReserve } from '../../../src/renderer/components/toastReserve';
import { SaaSConnectorFeedback } from '../../../src/renderer/components/features/settings/sections/SaaSConnectorFeedback';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { Z_LAYERS } from '../../../src/renderer/styles/zLayers';

vi.mock('react-virtuoso', async () => {
  const ReactModule = await import('react');
  return {
    Virtuoso: ReactModule.forwardRef(function MockVirtuoso(props: Record<string, any>, ref) {
      ReactModule.useImperativeHandle(ref, () => ({ scrollToIndex: vi.fn() }));
      const scrollerRef = ReactModule.useRef<HTMLDivElement | null>(null);
      ReactModule.useEffect(() => {
        const el = scrollerRef.current;
        if (!el || typeof props.scrollerRef !== 'function') return;
        // jsdom 没有布局：喂出可判读的贴底几何（内容 600 / 视口 100 / 贴底 scrollTop 500）。
        Object.defineProperty(el, 'scrollHeight', { value: 600, configurable: true });
        Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true });
        Object.defineProperty(el, 'scrollTop', { value: 0, writable: true, configurable: true });
        props.scrollerRef(el);
      }, []);
      const items = props.data.map((turn: any, index: number) => ReactModule.createElement(
        ReactModule.Fragment,
        { key: turn.turnId },
        props.itemContent(props.firstItemIndex + index, turn),
      ));
      // Footer 是被测契约的一半（消费 --toast-reserve），mock 里必须真渲染出来。
      return ReactModule.createElement(
        'div',
        { 'data-testid': 'virtuoso-scroller', ref: (el: HTMLDivElement | null) => { scrollerRef.current = el; } },
        ...items,
        props.components?.Footer ? ReactModule.createElement(props.components.Footer) : null,
      );
    }),
  };
});

vi.mock('../../../src/renderer/stores/sessionStore', () => {
  const state = { currentSessionId: 'session-1', sessions: [], messages: [], runningSessionIds: new Set<string>() };
  const useSessionStore = (selector?: (value: typeof state) => unknown) => (
    selector ? selector(state) : state
  );
  useSessionStore.getState = () => state;
  return { useSessionStore };
});

vi.mock('../../../src/renderer/stores/messageActionStore', () => ({
  useMessageActionStore: (selector: (state: Record<string, unknown>) => unknown) => selector({
    createForkFromReply: vi.fn(),
    sendPrompt: vi.fn(),
  }),
}));

vi.mock('../../../src/renderer/components/PermissionDialog/PermissionCard', () => ({
  PermissionCard: () => null,
}));

import { TurnBasedTraceView } from '../../../src/renderer/components/features/chat/TurnBasedTraceView';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';

const RESERVE = '--toast-reserve';

function expectCorner(element: HTMLElement) {
  expect(element.classList.contains('fixed')).toBe(true);
  expect(element.classList.contains('top-14')).toBe(true);
  expect(element.classList.contains('right-4')).toBe(true);
  expect(element.classList.contains('overflow-y-auto')).toBe(true);
  expect(element.classList.contains('max-w-sm')).toBe(true);
  expect([...element.classList].filter((name) => /^(bottom|left)-/.test(name))).toEqual([]);
  expect(element.style.zIndex).toBe(String(Z_LAYERS.toast));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useToastStore.setState({ toasts: [] });
  document.documentElement.style.removeProperty(RESERVE);
});

describe('toast placement keeps page-header actions clear', () => {
  it('anchors the global stack below headers and lets clicks pass through gaps', () => {
    const undo = vi.fn();
    render(<ToastContainer />);
    act(() => {
      useToastStore.getState().addToast('success', 'Expert deleted', 0, { label: 'Undo', onClick: undo });
      useToastStore.getState().addToast('error', 'Could not save changes', 0);
    });

    const cards = screen.getAllByRole('alert');
    const container = cards[0].parentElement!;
    expectCorner(container);
    expect(container.classList.contains('pointer-events-none')).toBe(true);
    expect(cards.map((card) => card.textContent)).toEqual(['Expert deletedUndo', 'Could not save changes']);
    for (const card of cards) {
      expect(card.parentElement).toBe(container);
      expect(card.classList.contains('pointer-events-auto')).toBe(true);
    }

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undo).toHaveBeenCalledOnce();
    expect(screen.queryByText('Expert deleted')).toBeNull();
    expect(screen.getByText('Could not save changes')).toBeTruthy();
  });

  it.each(['info', 'success'] as const)('anchors connector %s feedback in the same position', (kind) => {
    useToastStore.getState().addToast('info', 'Meeting', 0);
    const { rerender } = render(<><ToastContainer /><SaaSConnectorFeedback
      receipt={{ kind, text: 'Connection updated' }} error="Offline" /></>);
    const status = screen.getByRole('status');
    const stack = screen.getByText('Meeting').closest('[role=alert]')!.parentElement!;
    expectCorner(stack);
    expect(status.parentElement).toBe(stack);
    expect(Boolean(status.querySelector('.animate-spin'))).toBe(kind === 'info');
    expect(stack.contains(screen.getByText('Offline'))).toBe(false);
    rerender(<ToastContainer />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Meeting')).toBeTruthy();
  });

  it.each([true, false])('clears both toolbar buttons after shifting left (refresh first: %s)', (refreshFirst) => {
    vi.stubGlobal('innerWidth', 1440);
    vi.stubGlobal('innerHeight', 900);
    const boxes = [new DOMRect(1018.61, 121, 281.22, 28), new DOMRect(1307.83, 121, 116, 28)];
    boxes.push(new DOMRect(1272, 288, 128, 28));
    if (!refreshFirst) boxes.reverse();
    render(<><button>First</button><button>Second</button><button>Next row</button><ToastContainer /></>);
    screen.getAllByRole('button').forEach((button, i) => {
      vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(boxes[i]);
    });
    act(() => { useToastStore.getState().addToast('info', 'Meeting', 0); });
    const stack = screen.getByRole('alert').parentElement!;
    for (const height of [220, 152]) {
      Object.defineProperty(stack, 'scrollHeight', { configurable: true, value: height });
      fireEvent.resize(window);
      const right = innerWidth - parseFloat(stack.style.right);
      const top = parseFloat(stack.style.top);
      expect(right - 384).toBeGreaterThanOrEqual(16);
      expect(top + height).toBeLessThanOrEqual(innerHeight / 2);
      for (const box of boxes) {
        expect(right <= box.left - 8 || right - 384 >= box.right + 8 || top >= box.bottom + 8
          || top + height + 8 <= box.top).toBe(true);
      }
    }
  });

  it('keeps both meeting and denied warning unclipped when a wide textarea crosses y=150', () => {
    vi.stubGlobal('innerWidth', 1200);
    vi.stubGlobal('innerHeight', 800);
    render(
      <>
        <textarea aria-label="Rule editor" />
        <ToastContainer />
      </>,
    );
    const editor = screen.getByRole('textbox', { name: 'Rule editor' });
    vi.spyOn(editor, 'getBoundingClientRect').mockReturnValue(new DOMRect(120, 150, 1020, 180));
    act(() => {
      useToastStore.getState().addToast('info', 'Meeting reminder', 0);
      useToastStore.getState().addToast('error', 'Notifications off', 10_000, undefined, 'notification-denied');
    });
    const stack = screen.getAllByRole('alert')[0].parentElement!;
    Object.defineProperty(stack, 'offsetWidth', { value: 384 });
    fireEvent.resize(window);
    expect(parseFloat(stack.style.top)).toBe(56);
    // Meeting (82px) + 8px gap + deniedNotice (62px) = 152px; must never collapse to 86px / 48px.
    expect(parseFloat(stack.style.maxHeight)).toBeGreaterThanOrEqual(200);
    // Verify exposure reporter accurately detects clipped vs exposed deniedNotice cards.
    const deniedCard = stack.querySelector<HTMLElement>('[data-toast-key="notification-denied"]')!;
    vi.spyOn(stack, 'getBoundingClientRect').mockReturnValue(new DOMRect(800, 56, 384, 90));
    const cardRect = vi.spyOn(deniedCard, 'getBoundingClientRect');
    cardRect.mockReturnValue(new DOMRect(800, 150, 384, 62));
    fireEvent.resize(window);
    expect(isDeniedNoticeExposed()).toBe(false);
    vi.spyOn(stack, 'getBoundingClientRect').mockReturnValue(new DOMRect(800, 56, 384, 344));
    fireEvent.resize(window);
    expect(isDeniedNoticeExposed()).toBe(true);
  });

  it('narrows into the right lane at 1000x670 so clickable Run history rows stay unobstructed', () => {
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 670);
    render(
      <>
        <table><tbody><tr className="cursor-pointer"><td>Weekly report digest #1</td></tr></tbody></table>
        <ToastContainer />
      </>,
    );
    const row = screen.getByRole('row');
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(25, 220, 622, 43));
    act(() => {
      useToastStore.getState().addToast('info', 'Weekly team meeting', 0);
      useToastStore.getState().addToast('error', 'Notifications off', 10_000, undefined, 'notification-denied');
    });
    const stack = screen.getAllByRole('alert')[0].parentElement!;
    Object.defineProperty(stack, 'offsetWidth', { value: 384, configurable: true });
    fireEvent.resize(window);
    const rightPx = parseFloat(stack.style.right);
    const maxWidthPx = parseFloat(stack.style.maxWidth);
    expect(Number.isFinite(maxWidthPx)).toBe(true);
    // Stack left edge must clear row.right (25 + 622 = 647) by at least the 8px gap.
    expect(1000 - rightPx - maxWidthPx).toBeGreaterThanOrEqual(647 + 8);
  });

  it('restores a clipped warning through mounted ToastContainer when space frees without a focus event', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const values = new Map<string, string>();
    const storage = {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => values.set(k, v),
      removeItem: (k: string) => values.delete(k),
    };
    vi.stubGlobal('localStorage', storage);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const invoke = vi.fn(async (cmd: string) => {
      if (cmd === 'plugin:window|is_focused') return true;
      if (cmd === 'post_system_notification') {
        return { backend: 'unc', ok: false, reason: 'UNUserNotificationCenter authorization denied' };
      }
      if (cmd === 'desktop_get_permission_status') {
        return { platform: 'macos', permissions: [{ kind: 'notifications', status: 'denied' }] };
      }
      return null;
    });
    Object.assign(window, {
      __TAURI_INTERNALS__: { invoke, metadata: { currentWindow: { label: 'main' } } },
      domainAPI: { invoke: vi.fn(async () => ({ success: true, data: null })) },
    });
    try {
      const { ToastContainer: MountedToast } = await import('../../../src/renderer/components/Toast');
      const { postOsNotification } = await import('../../../src/renderer/utils/osNotification');
      const { useToastStore: liveStore } = await import('../../../src/renderer/hooks/useToast');
      render(<MountedToast />);
      await act(async () => {
        await postOsNotification({ title: 'Calendar', body: 'Weekly team meeting' }, { urgent: true });
      });
      const alerts = screen.getAllByRole('alert');
      expect(alerts).toHaveLength(2);
      const stack = alerts[0].parentElement!;
      const deniedCard = stack.querySelector<HTMLElement>('[data-toast-key="notification-denied"]')!;
      vi.stubGlobal('innerHeight', 472);
      let clipped = true;
      const contentHeight = () => (clipped ? 180 : 82)
        + (stack.querySelector('[data-toast-key="notification-denied"]') ? 70 : 0);
      vi.spyOn(stack, 'getBoundingClientRect').mockImplementation(() => new DOMRect(800, 56, 384, Math.min(contentHeight(), parseFloat(stack.style.maxHeight))));
      Object.defineProperty(stack, 'scrollHeight', { get: contentHeight, configurable: true });
      vi.spyOn(deniedCard, 'getBoundingClientRect').mockImplementation(() => new DOMRect(800, clipped ? 244 : 146, 384, 62));
      // Trigger layout measurement while clipped.
      fireEvent.resize(window);
      // Let 10s elapse while continuously focused and clipped -> card expires, MUST NOT persist mute.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(storage.getItem('neo.notifications.deniedMuted')).toBeNull();
      expect(liveStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
      fireEvent.resize(window);
      expect(screen.getAllByRole('alert')).toEqual([alerts[0]]);
      expect(stack.getBoundingClientRect().height).toBe(stack.scrollHeight);
      expect(storage.getItem('neo.notifications.deniedMuted')).toBeNull();
      // Now free space (resize / stack height grows) WITHOUT any focus or blur event.
      clipped = false;
      vi.stubGlobal('innerHeight', 800);
      expect(stack.getBoundingClientRect().height).toBe(82);
      expect(stack.scrollHeight).toBe(82);
      fireEvent.resize(window);
      expect(parseFloat(stack.style.maxHeight)).toBe(344);
      // Production flow must restore ONE actionable warning card automatically.
      const restored = liveStore.getState().toasts.filter((t) => t.type === 'error');
      expect(restored).toHaveLength(1);
      // Give the newly mounted restored card its unclipped box in the freed stack and re-measure.
      const restoredCard = stack.querySelector<HTMLElement>('[data-toast-key="notification-denied"]')!;
      expect(screen.getAllByRole('alert')).toEqual([alerts[0], restoredCard]);
      expect(restoredCard.querySelectorAll('button:enabled')).toHaveLength(2);
      vi.spyOn(restoredCard, 'getBoundingClientRect').mockReturnValue(new DOMRect(800, 146, 384, 62));
      fireEvent.resize(window);
      // Once exposed in the freed space, a full 10s visible window expires into persisted mute.
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      await vi.waitFor(() => expect(storage.getItem('neo.notifications.deniedMuted')).toBe('1'));
      expect(liveStore.getState().toasts.some((t) => t.type === 'error')).toBe(false);
    } finally {
      vi.useRealTimers();
      Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
      Reflect.deleteProperty(window, 'domainAPI');
    }
  });
});

describe('toast reserve contract (toast yields to the chat list)', () => {
  it('remeasures header clearance on resize without moving the footer or leaking the stack', () => {
    vi.stubGlobal('innerHeight', 768);
    vi.stubGlobal('innerWidth', 1000);
    render(<><button>History</button><ToastContainer /></>);
    const header = screen.getByRole('button');
    const box = vi.spyOn(header, 'getBoundingClientRect');
    box.mockReturnValue(new DOMRect(900, 52, 80, 44));
    act(() => { useToastStore.getState().addToast('warning', 'Slow', 0); });
    const stack = screen.getByRole('alert').parentElement!;
    Object.defineProperty(stack, 'offsetWidth', { value: 384 });
    fireEvent.resize(window);
    expect(stack.style.top).toBe('104px');
    expect(stack.style.maxHeight).toBe('280px');
    box.mockReturnValue(new DOMRect(900, 24, 80, 24));
    fireEvent.resize(window);
    expect(stack.style.top).toBe('56px');
    expect(document.documentElement.style.getPropertyValue(RESERVE)).toBe('0px');
    act(() => { useToastStore.setState({ toasts: [] }); });
    expect(stack.isConnected).toBe(false);
    expect(document.documentElement.style.getPropertyValue(RESERVE)).toBe('0px');
    act(() => { useToastStore.getState().addToast('info', 'Still here', 0); });
    cleanup();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.documentElement.style.getPropertyValue(RESERVE)).toBe('0px');
  });

  it('the chat list Footer consumes the reserve on top of its breathing space', () => {
    const projection = projectTurns([
      { id: 'u1', role: 'user', content: '帮我总结一下', timestamp: 1_000 },
      { id: 'a1', role: 'assistant', content: '这是总结内容。', timestamp: 2_000 },
    ], 'session-1', false);
    render(<TurnBasedTraceView projection={projection} />);

    const scroller = screen.getByTestId('virtuoso-scroller');
    const footer = scroller.lastElementChild as HTMLElement;
    expect(footer.getAttribute('aria-hidden')).toBe('true');
    expect(footer.getAttribute('style')).toContain('calc(1.5rem + var(--toast-reserve, 0px))');
    // 变量发布后 Footer 不需要 React 参与：同一 DOM 节点的高度表达式由 CSS 解析
    const other = scroller.querySelector('[data-trace-turn-id]');
    expect(other).not.toBeNull();
  });

  it('re-pins the list to the bottom in the same frame when the reserve grows while it is at bottom', () => {
    const projection = projectTurns([
      { id: 'u1', role: 'user', content: '写一篇长文', timestamp: 1_000 },
      { id: 'a1', role: 'assistant', content: '（长回复，超出视口，列表贴底时操作行紧贴 composer 上缘）', timestamp: 2_000 },
    ], 'session-1', false);
    render(<TurnBasedTraceView projection={projection} />);
    const scroller = screen.getByTestId('virtuoso-scroller') as HTMLElement;

    // 贴底：内容 600 / 视口 100 / scrollTop 500。toast 出现（占位 0 → 200）必须
    // 同帧把长出的让位带滚出视口，末条消息的操作行才会升到 toast 上缘之上。
    scroller.scrollTop = 500;
    act(() => { setToastReserve(200); });
    expect(scroller.scrollTop).toBe(600);

    // 再叠一条 toast（占位继续增长）：仍贴底 → 继续钉住。
    act(() => { setToastReserve(320); });
    expect(scroller.scrollTop).toBe(600);

    // 用户上滚阅读（离底 380 > 增量+容差）：占位变化不许拖拽视口。
    scroller.scrollTop = 120;
    act(() => { setToastReserve(400); });
    expect(scroller.scrollTop).toBe(120);

    // toast 消失（回落）：用户已上滚（离底 380），钩子不得把视口拽回底部。
    act(() => { setToastReserve(0); });
    expect(scroller.scrollTop).toBe(120);
  });

  it('guards the bottom through the dismissal shrink so the last row is not left below the fold', async () => {
    const projection = projectTurns([
      { id: 'u1', role: 'user', content: '写一篇长文', timestamp: 1_000 },
      { id: 'a1', role: 'assistant', content: '（长回复）', timestamp: 2_000 },
    ], 'session-1', false);
    render(<TurnBasedTraceView projection={projection} />);
    const scroller = screen.getByTestId('virtuoso-scroller') as HTMLElement;
    // 贴底 + toast：钉到底（600）。
    scroller.scrollTop = 500;
    act(() => { setToastReserve(200); });
    expect(scroller.scrollTop).toBe(600);
    // toast 消失：Footer 收缩（600 → 400）。真浏览器此刻把 scrollTop 钳到新底
    // （jsdom 桩不钳，手动落一次模拟钳后状态），Virtuoso 随后的补偿由帧循环守回。
    Object.defineProperty(scroller, 'scrollHeight', { value: 400, configurable: true });
    scroller.scrollTop = 300;
    act(() => { setToastReserve(0); });
    // rAF 帧循环逐帧落底，稳定后停（jsdom 的 rAF 按定时器走，等够帧数）。
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(scroller.scrollTop).toBe(400);
  });

  it('still pins when the toast arrives together with a viewport shrink (composer grows)', () => {
    const projection = projectTurns([
      { id: 'u1', role: 'user', content: '写一篇长文', timestamp: 1_000 },
      { id: 'a1', role: 'assistant', content: '（长回复）', timestamp: 2_000 },
    ], 'session-1', false);
    render(<TurnBasedTraceView projection={projection} />);
    const scroller = screen.getByTestId('virtuoso-scroller') as HTMLElement;
    // 上传失败 toast 到来的真实形态：Footer 长出的同时 composer 因失败 chip 变高、
    // 列表视口变矮——离底距离 = 增量 + 收缩量（100 + 46 = 146），只认增量会误判
    // 成「用户已上滚」而放弃钉底。内容 700 / 视口收缩到 54 / scrollTop 500。
    Object.defineProperty(scroller, 'scrollHeight', { value: 700, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 54, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', { value: 500, writable: true, configurable: true });
    act(() => { setToastReserve(100); });
    expect(scroller.scrollTop).toBe(700);
  });

  it('starts the delta from the reserve already published when the list mounts mid-toast', async () => {
    const projection = projectTurns([
      { id: 'u1', role: 'user', content: '写一篇长文', timestamp: 1_000 },
      { id: 'a1', role: 'assistant', content: '（长回复）', timestamp: 2_000 },
    ], 'session-1', false);
    // toast 先显示（占位 200），列表之后才挂上。
    setToastReserve(200);
    const { unmount } = render(<TurnBasedTraceView projection={projection} />);
    const scroller = screen.getByTestId('virtuoso-scroller') as HTMLElement;
    // 用户上滚阅读（离底 380）：占位 200 → 400 真实增量只有 200，不得被当成 400 而拽到底。
    scroller.scrollTop = 120;
    act(() => { setToastReserve(400); });
    expect(scroller.scrollTop).toBe(120);
    unmount();

    // toast 消失必须被识别为回落（200 → 0）并守底，而不是 delta 0 被跳过。
    setToastReserve(200);
    render(<TurnBasedTraceView projection={projection} />);
    const next = screen.getByTestId('virtuoso-scroller') as HTMLElement;
    Object.defineProperty(next, 'scrollHeight', { value: 400, configurable: true });
    next.scrollTop = 300;
    act(() => { setToastReserve(0); });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(next.scrollTop).toBe(400);
  });
});
