// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { TraceTurn } from '../../../src/shared/contract/trace';
import { isContentHiddenBelow, revealTurnEnd, useSessionEntryScroll } from '../../../src/renderer/components/features/chat/useSessionEntryScroll';

const turns = (n: number) => Array.from({ length: n }, (_, i) => ({ turnId: `t${i}` })) as unknown as TraceTurn[];

function setup(sessionId: string, list: TraceTurn[], overrides: { streaming?: boolean; searchLanding?: boolean } = {}) {
  const scroller = document.createElement('div');
  Object.defineProperty(scroller, 'scrollHeight', { value: 1000, configurable: true });
  Object.defineProperty(scroller, 'clientHeight', { value: 1000, configurable: true });
  const projectionTurnsRef = { current: list };
  const props = {
    sessionId,
    turns: list,
    projectionTurnsRef,
    virtuosoRef: { current: { scrollToIndex: vi.fn() } as never },
    scrollerElementRef: { current: scroller },
    outputFollowStreamingRef: { current: Boolean(overrides.streaming) },
    keepActiveOutputVisibleRef: { current: true },
    activeDisplayScrollCancelRef: { current: null as (() => void) | null },
    sessionEntrySettlingRef: { current: false },
    userScrollLastInteractionAtRef: { current: 0 },
    setIsAtBottom: vi.fn(),
    searchLandingActive: Boolean(overrides.searchLanding),
  };
  return props;
}

describe('useSessionEntryScroll · 入场隐藏', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it('有 turns 的会话在入场结算收敛前隐藏列表，收敛后揭示', async () => {
    const props = setup('s1', turns(45));
    const { result } = renderHook(() => useSessionEntryScroll(props));
    expect(result.current.entryHidden).toBe(true);

    act(() => { result.current.noteRange(); });
    // 首个 range 回报后仍在结算中：不能让用户看到预估高度下的中段
    await act(async () => { await vi.advanceTimersByTimeAsync(40); });
    expect(result.current.entryHidden).toBe(true);

    // 结算 60 帧上限 / 16 帧稳定后揭示
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(result.current.entryHidden).toBe(false);
  });

  it('用户在结算期滚动取消结算时也会揭示（不会永久空白）', async () => {
    const props = setup('s1', turns(45));
    const { result } = renderHook(() => useSessionEntryScroll(props));
    act(() => { result.current.noteRange(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(40); });
    expect(result.current.entryHidden).toBe(true);
    props.userScrollLastInteractionAtRef.current = 123;
    await act(async () => { await vi.advanceTimersByTimeAsync(60); });
    expect(result.current.entryHidden).toBe(false);
  });

  it('流式中进入的会话不走结算，range 回报即揭示', () => {
    const props = setup('s1', turns(3), { streaming: true });
    const { result } = renderHook(() => useSessionEntryScroll(props));
    expect(result.current.entryHidden).toBe(true);
    act(() => { result.current.noteRange(); });
    expect(result.current.entryHidden).toBe(false);
  });

  it('range 一直不回报时兜底定时器揭示', async () => {
    const props = setup('s1', turns(45));
    const { result } = renderHook(() => useSessionEntryScroll(props));
    expect(result.current.entryHidden).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(result.current.entryHidden).toBe(false);
  });

  it('单轮会话（新会话首条消息/刚点停止）不隐藏列表，避免消息区空白', () => {
    const props = setup('s1', turns(1));
    const { result } = renderHook(() => useSessionEntryScroll(props));
    expect(result.current.entryHidden).toBe(false);
  });

  it('空会话不隐藏；切换到新会话重新隐藏', () => {
    const props = setup('s1', []);
    const { result, rerender } = renderHook((p) => useSessionEntryScroll(p), { initialProps: props });
    expect(result.current.entryHidden).toBe(false);
    rerender({ ...props, sessionId: 's2', turns: turns(10), projectionTurnsRef: { current: turns(10) } });
    expect(result.current.entryHidden).toBe(true);
  });

  it('有激活搜索命中时入场不落底：range 回报即揭示，不 scrollToIndex(end)、不起落底结算', async () => {
    const props = setup('s1', turns(45), { searchLanding: true });
    const scrollToIndex = vi.fn();
    props.virtuosoRef.current = { scrollToIndex } as never;
    const { result } = renderHook(() => useSessionEntryScroll(props));
    expect(result.current.entryHidden).toBe(true);
    act(() => { result.current.noteRange(); });
    expect(result.current.entryHidden).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(scrollToIndex).not.toHaveBeenCalled();
    expect(props.activeDisplayScrollCancelRef.current).toBeNull();
  });

  it('range 回报后、落底前才出现的搜索命中也让入场放弃落底', async () => {
    const props = setup('s1', turns(45));
    const scrollToIndex = vi.fn();
    props.virtuosoRef.current = { scrollToIndex } as never;
    const { result, rerender } = renderHook((p) => useSessionEntryScroll(p), { initialProps: props });
    act(() => { result.current.noteRange(); });
    rerender({ ...props, searchLandingActive: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(scrollToIndex).not.toHaveBeenCalled();
    expect(result.current.entryHidden).toBe(false);
  });

  it('pending 期间用户滚轮取消入场（main #3091 路径）时也揭示', async () => {
    const props = setup('s1', turns(45));
    document.body.appendChild(props.scrollerElementRef.current);
    const { result } = renderHook(() => useSessionEntryScroll(props));
    expect(result.current.entryHidden).toBe(true);
    await act(async () => { props.scrollerElementRef.current.dispatchEvent(new Event('wheel')); });
    expect(result.current.entryHidden).toBe(false);
  });
});

describe('useSessionEntryScroll · 隐藏期滚轮', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

  // jsdom 造不出 isTrusted=true 的事件：截下挂在 scroller 上的 capture 滚轮监听，直接喂真实滚轮的形状。
  function captureAbsorber(scroller: HTMLElement) {
    const absorbers: Array<(event: WheelEvent) => void> = [];
    const add = scroller.addEventListener.bind(scroller);
    vi.spyOn(scroller, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'wheel' && typeof options === 'object' && options.capture) absorbers.push(listener as (event: WheelEvent) => void);
      add(type, listener, options);
    });
    return absorbers;
  }

  it.each([
    { streaming: false, tall: false, expected: 3020 },
    { streaming: true, tall: false, expected: 3000 },
    { streaming: false, tall: true, expected: 3000 },
  ])('换窗只补偿落点上方新行，不追视口内或底部增长 streaming=$streaming tall=$tall', async ({ streaming, expected, tall }) => {
    const props = setup('s1', turns(45));
    const scroller = props.scrollerElementRef.current;
    Object.defineProperty(scroller, 'scrollHeight', { value: 5000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 800 });
    const list = document.createElement('div');
    list.dataset.testid = 'virtuoso-item-list';
    scroller.append(list);
    const row = (index: number, top: number, height: number, estimate = 100) => {
      const element = document.createElement('div');
      element.dataset.index = String(index);
      element.dataset.knownSize = String(estimate);
      element.getBoundingClientRect = () => ({ top, height }) as DOMRect;
      return element;
    };
    list.append(row(35, 0, 100));
    scroller.style.paddingTop = '12px';
    document.body.append(scroller);
    expect(getComputedStyle(scroller).paddingTop).toBe('12px');
    const listeners: Array<(event: WheelEvent) => void> = [];
    const add = scroller.addEventListener.bind(scroller);
    vi.spyOn(scroller, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'wheel' && typeof options === 'object' && options.passive && !options.capture) {
        listeners.push(listener as (event: WheelEvent) => void);
      }
      add(type, listener, options);
    });
    const { result } = renderHook(() => useSessionEntryScroll(props));
    act(() => { result.current.noteRange(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(result.current.entryHidden).toBe(false);
    scroller.scrollTop = 3000;
    listeners.forEach(listener => listener({
      isTrusted: true, ctrlKey: false, deltaMode: 0, deltaY: -1200,
    } as WheelEvent));
    if (tall) {
      // Both estimates end above the padded edge (12), but the first card
      // crosses it and the second is already visible.
      list.replaceChildren(row(22, -160, 320, 80), row(23, 160, 240, 80));
    } else {
      const above = row(22, -96, 100);
      list.replaceChildren(above, row(23, 24, 240));
      await Promise.resolve(); // The virtual window mounts before the final row height is known.
      above.getBoundingClientRect = () => ({ top: -96, height: 120 }) as DOMRect;
    }
    props.outputFollowStreamingRef.current = streaming;
    Object.defineProperty(scroller, 'scrollHeight', { value: 5400 });
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    scroller.remove();
    expect(scroller.scrollTop).toBe(expected);
  });

  it('列表隐藏、落底没收敛时的真实上翻不取消落底，收敛后相对底部补上、停止跟随并揭示', async () => {
    const props = setup('s1', turns(45));
    const scroller = props.scrollerElementRef.current;
    let scrollTop = 0;
    Object.defineProperty(scroller, 'scrollHeight', { value: 5000, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: 800, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = Math.max(0, Math.min(value, 5000 - 800)); },
    });
    // Virtuoso 的结构：viewport > [Header, item list]；结束在途重试时偏移要扣掉它按 Math.round 量的 Header 高。
    const header = document.createElement('div');
    const list = document.createElement('div');
    list.setAttribute('data-testid', 'virtuoso-item-list');
    const viewport = document.createElement('div');
    viewport.append(header, list);
    scroller.append(viewport);
    header.getBoundingClientRect = () => ({ height: 43.6 }) as DOMRect;
    const absorbers = captureAbsorber(scroller);
    const scrollToIndex = vi.fn();
    props.virtuosoRef.current = { scrollToIndex } as never;
    const { result } = renderHook(() => useSessionEntryScroll(props));
    expect(absorbers).toHaveLength(1);

    const wheel = { isTrusted: true, cancelable: true, ctrlKey: false, deltaY: -1200, deltaMode: 0, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    act(() => { absorbers[0](wheel as unknown as WheelEvent); });
    expect(wheel.preventDefault).toHaveBeenCalled();
    expect(wheel.stopImmediatePropagation).toHaveBeenCalled();
    expect(result.current.entryHidden).toBe(true);

    act(() => { result.current.noteRange(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(result.current.entryHidden).toBe(false);
    expect(scrollTop).toBe(5000 - 800 - 1200);
    expect(props.keepActiveOutputVisibleRef.current).toBe(false);
    expect(props.setIsAtBottom).toHaveBeenLastCalledWith(false);
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 0, align: 'start', offset: 5000 - 800 - 44, behavior: 'smooth' });
  });

  it('脚本派发的滚轮（isTrusted=false）不吸收，照旧当作用户接管取消入场', async () => {
    const props = setup('s1', turns(45));
    const absorbers = captureAbsorber(props.scrollerElementRef.current);
    const { result } = renderHook(() => useSessionEntryScroll(props));
    const wheel = { isTrusted: false, cancelable: true, ctrlKey: false, deltaY: -1200, deltaMode: 0, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    act(() => { absorbers[0](wheel as unknown as WheelEvent); });
    expect(wheel.preventDefault).not.toHaveBeenCalled();
    expect(wheel.stopImmediatePropagation).not.toHaveBeenCalled();
    expect(result.current.entryHidden).toBe(true);
  });

  // jsdom 造不出 isTrusted=true。直接喂 capture 吸收器；它没调用 stopImmediatePropagation 时，
  // 再把事件派发给冒泡监听——这就是 TurnBasedTraceView 的 handleWheel / handleTouchMove
  // （markUserScrollInteraction + 上翻则 stopFollowing）和本钩子的 cancelPending。
  function captureEntryAbsorbers(scroller: HTMLElement) {
    const wheel: Array<(event: WheelEvent) => void> = [];
    const touch: Array<(event: TouchEvent) => void> = [];
    const add = scroller.addEventListener.bind(scroller);
    vi.spyOn(scroller, 'addEventListener').mockImplementation((type, listener, options) => {
      if (typeof options === 'object' && options?.capture) {
        if (type === 'wheel') wheel.push(listener as (event: WheelEvent) => void);
        if (type === 'touchmove') touch.push(listener as (event: TouchEvent) => void);
      }
      add(type, listener, options);
    });
    return { wheel, touch };
  }

  function armBubbleTakeover(scroller: HTMLElement, props: ReturnType<typeof setup>) {
    const onWheel = (event: WheelEvent) => {
      props.userScrollLastInteractionAtRef.current = 999;
      if (event.deltaY < 0) props.keepActiveOutputVisibleRef.current = false;
    };
    const onTouchMove = () => {
      props.userScrollLastInteractionAtRef.current = 999;
      props.keepActiveOutputVisibleRef.current = false;
    };
    scroller.addEventListener('wheel', onWheel);
    scroller.addEventListener('touchmove', onTouchMove);
  }

  function deliverTrusted(
    absorbers: Array<(event: WheelEvent) => void> | Array<(event: TouchEvent) => void>,
    event: { stopImmediatePropagation: ReturnType<typeof vi.fn> },
    dispatch: () => void,
  ) {
    for (const absorb of absorbers) absorb(event as never);
    if (event.stopImmediatePropagation.mock.calls.length > 0) return;
    dispatch();
  }

  function withScrollGeometry(props: ReturnType<typeof setup>) {
    const scroller = props.scrollerElementRef.current;
    let scrollTop = 0;
    const scrollHeight = 5000;
    const clientHeight = 800;
    Object.defineProperty(scroller, 'scrollHeight', { value: scrollHeight, configurable: true });
    Object.defineProperty(scroller, 'clientHeight', { value: clientHeight, configurable: true });
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = Math.max(0, Math.min(value, scrollHeight - clientHeight)); },
    });
    return { scroller, bottom: scrollHeight - clientHeight };
  }

  it.each([
    ['ctrl 滚轮', { ctrlKey: true, deltaY: -80, deltaX: 0 }],
    ['纯水平滚轮', { ctrlKey: false, deltaY: 0, deltaX: -40 }],
  ])('隐藏期 %s：不取消尚未收敛的落底，也不关掉跟随', async (_label, init) => {
    const props = setup('s1', turns(45));
    const { scroller, bottom } = withScrollGeometry(props);
    const absorbers = captureEntryAbsorbers(scroller);
    const { result } = renderHook(() => useSessionEntryScroll(props));
    armBubbleTakeover(scroller, props);
    expect(absorbers.wheel).toHaveLength(1);

    const wheel = () => ({
      isTrusted: true, cancelable: true, deltaMode: 0, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), ...init,
    });
    const first = wheel();
    act(() => {
      deliverTrusted(absorbers.wheel, first, () => {
        scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }));
      });
    });
    expect(first.stopImmediatePropagation).toHaveBeenCalled();
    expect(result.current.entryHidden).toBe(true);
    expect(props.userScrollLastInteractionAtRef.current).toBe(0);
    expect(props.keepActiveOutputVisibleRef.current).toBe(true);

    act(() => { result.current.noteRange(); });
    const duringSettle = wheel();
    act(() => {
      deliverTrusted(absorbers.wheel, duringSettle, () => {
        scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init }));
      });
    });
    expect(duringSettle.stopImmediatePropagation).toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(result.current.entryHidden).toBe(false);
    expect(props.keepActiveOutputVisibleRef.current).toBe(true);
    expect(props.userScrollLastInteractionAtRef.current).toBe(0);
    expect(scroller.scrollTop).toBe(bottom);
    expect(props.setIsAtBottom).toHaveBeenLastCalledWith(true);
  });

  it('隐藏期向上的 touchmove 不取消尚未收敛的落底，也不关掉跟随', async () => {
    const props = setup('s1', turns(45));
    const { scroller, bottom } = withScrollGeometry(props);
    const absorbers = captureEntryAbsorbers(scroller);
    const { result } = renderHook(() => useSessionEntryScroll(props));
    armBubbleTakeover(scroller, props);
    expect(absorbers.touch).toHaveLength(1);

    const touch = () => ({
      isTrusted: true, cancelable: true, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(),
    });
    const first = touch();
    act(() => {
      deliverTrusted(absorbers.touch, first, () => {
        scroller.dispatchEvent(new Event('touchmove', { bubbles: true }));
      });
    });
    expect(first.stopImmediatePropagation).toHaveBeenCalled();
    expect(first.preventDefault).toHaveBeenCalled();
    expect(result.current.entryHidden).toBe(true);
    expect(props.userScrollLastInteractionAtRef.current).toBe(0);
    expect(props.keepActiveOutputVisibleRef.current).toBe(true);

    act(() => { result.current.noteRange(); });
    const duringSettle = touch();
    act(() => {
      deliverTrusted(absorbers.touch, duringSettle, () => {
        scroller.dispatchEvent(new Event('touchmove', { bubbles: true }));
      });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(result.current.entryHidden).toBe(false);
    expect(props.keepActiveOutputVisibleRef.current).toBe(true);
    expect(props.userScrollLastInteractionAtRef.current).toBe(0);
    expect(scroller.scrollTop).toBe(bottom);
    expect(props.setIsAtBottom).toHaveBeenLastCalledWith(true);
  });

  it('脚本派发的 touchmove（isTrusted=false）不吸收，照旧当作用户接管取消入场', async () => {
    const props = setup('s1', turns(45));
    const absorbers = captureEntryAbsorbers(props.scrollerElementRef.current);
    const { result } = renderHook(() => useSessionEntryScroll(props));
    const touch = { isTrusted: false, cancelable: true, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    act(() => { absorbers.touch[0](touch as unknown as TouchEvent); });
    expect(touch.preventDefault).not.toHaveBeenCalled();
    expect(touch.stopImmediatePropagation).not.toHaveBeenCalled();
    expect(result.current.entryHidden).toBe(true);
    act(() => { props.scrollerElementRef.current.dispatchEvent(new Event('touchmove')); });
    expect(result.current.entryHidden).toBe(false);
  });
});

describe('revealTurnEnd', () => {
  it('末轮落到真实底部（含 Footer），非末轮仍按 turn 末尾对齐', () => {
    const scrollToIndex = vi.fn();
    const scroller = { scrollTop: 100, scrollHeight: 2400 };
    revealTurnEnd({ scrollToIndex }, scroller, 4, 5);
    expect(scroller.scrollTop).toBe(2400);
    expect(scrollToIndex).not.toHaveBeenCalled();

    revealTurnEnd({ scrollToIndex }, scroller, 2, 5);
    expect(scrollToIndex).toHaveBeenCalledWith({ index: 2, align: 'end', behavior: 'auto' });
  });
});

describe('isContentHiddenBelow', () => {
  it('阈值内也要报「下面还有」：离底 60px（卡底和按钮被裁）算被挡，Footer 呼吸带内不算', () => {
    expect(isContentHiddenBelow({ scrollHeight: 2000, clientHeight: 600, scrollTop: 2000 - 600 - 60 })).toBe(true);
    expect(isContentHiddenBelow({ scrollHeight: 2000, clientHeight: 600, scrollTop: 2000 - 600 - 20 })).toBe(false);
  });
});
