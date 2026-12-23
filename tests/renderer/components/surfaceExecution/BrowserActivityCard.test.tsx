// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraceTurn } from '../../../../src/shared/contract/trace';
import { TurnBrowserActivity } from '../../../../src/renderer/components/features/surfaceExecution/TurnBrowserActivity';
import { useSurfaceExecutionStore } from '../../../../src/renderer/stores/surfaceExecutionStore';
import { useSessionStore } from '../../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../../src/renderer/stores/appStore';
import { useBackgroundTaskStore } from '../../../../src/renderer/stores/backgroundTaskStore';
import { shouldRevealBackgroundActivity, openSurfaceForArtifact } from '../../../../src/renderer/services/surfaceIntentDispatcher';
import { browserIntent } from '../../../../src/renderer/utils/browserIntent';
import { useWorkbenchBrowserSession } from '../../../../src/renderer/hooks/useWorkbenchBrowserSession';
import { buildSurfaceExecutionProjectionV1, surfaceExecutionScopeKeyV1 } from '../../../../src/renderer/utils/surfaceExecutionProjection';
import { BACKGROUND_TASK_BROWSER_TAKEOVER } from '../../../../src/shared/constants';
import { surfaceSession } from './fixtures';
import { INLINE_REQUESTS, OTHER_REQUESTS, SHOW_REQUESTS } from './browserIntentCorpus';

const bridge = vi.hoisted(() => ({
  invokeDomain: vi.fn(), on: vi.fn(),
}));
vi.mock('../../../../src/renderer/services/ipcService', () => ({ default: bridge }));
const conversationId = 'conversation-1';
const turn: TraceTurn = { turnId: 't', turnNumber: 1, startTime: 500, status: 'streaming',
  nodes: [{ id: 'u', type: 'user', content: '核对订单', timestamp: 500 }] };
const view = <TurnBrowserActivity turn={turn} turns={[turn]} conversationId={conversationId} />;
function publish(...sessions: ReturnType<typeof surfaceSession>[]) {
  act(() => useSurfaceExecutionStore.setState({
    sessionsByScope: Object.fromEntries(sessions.map(s => [surfaceExecutionScopeKeyV1(s.scope), s])),
    nativeByConversation: { [conversationId]: { sessions, conversationId, mode: 'native', version: 1, updatedAt: Date.now() } },
  }));
}
let emit: (frame: unknown) => void;
function frame(data: string, tabRef = 'tab-orders', capturedAtMs = Date.now(), documentRevision = 'document-orders') {
  act(() => emit({ version: 1, conversationId, surfaceSessionId: 'surface-orders', tabRef, capturedAtMs, documentRevision,
    mimeType: 'image/jpeg', width: 400, height: 300, dataUrl: 'data:image/jpeg;base64,' + data }));
}
beforeEach(() => {
  useSurfaceExecutionStore.getState().reset();
  useSessionStore.setState({ currentSessionId: conversationId, messages: [] });
  useAppStore.setState({ language: 'zh', activeWorkbenchTab: 'preview:slides.pptx', workbenchCollapsed: false });
  useBackgroundTaskStore.setState({ tasks: [] });
  bridge.invokeDomain.mockReset().mockImplementation(async (_domain, action, payload) => ({
    version: 1, surfaceSessionId: payload.surfaceSessionId, streaming: action === 'startLiveStream', focused: true,
  }));
  bridge.on.mockImplementation((_channel, cb) => { emit = cb; return () => undefined; });
});
afterEach(cleanup);

function isBrowserTask(content: string) {
  return !shouldRevealBackgroundActivity({
    isHydratingSession: false, messages: [{ id: 'prompt', role: 'user', timestamp: 1, content }],
  });
}

it('waits for conversation hydration before acting on a background task', () => {
  expect(shouldRevealBackgroundActivity({ isHydratingSession: true, messages: [] })).toBe(false);
  expect(shouldRevealBackgroundActivity({ isHydratingSession: false, messages: [] })).toBe(true);
});

it('reserves focus before a delegated browser starts, preserving other background tasks', () => {
  expect(isBrowserTask('请委派助手在后台用托管浏览器调研')).toBe(true);
  expect(isBrowserTask('Research https://example.org in the background')).toBe(true);
  expect(isBrowserTask('Prepare a presentation')).toBe(false);
  expect(isBrowserTask('分析本地文件')).toBe(false);
  expect(isBrowserTask('设计一个网站标志')).toBe(false);
});

it.each([true, false])('does not reveal task activity for delegated downloads and forms, collapsed=%s', collapsed => {
  useAppStore.setState({ workbenchCollapsed: collapsed, workbenchTabs: ['preview:slides.pptx'] });
  for (const content of ['请委派助手下载报表', '请帮我填写申请表', 'Download my report', 'Fill out the form', 'Use the Neo managed browser in the background']) {
    useAppStore.getState().syncTaskWorkbenchForActivity(conversationId, isBrowserTask(content) ? null : content);
    expect(useAppStore.getState().workbenchCollapsed).toBe(collapsed);
    expect(useAppStore.getState().activeWorkbenchTab).toBe('preview:slides.pptx');
    expect(isBrowserTask(content)).toBe(true);
  }
});

describe.each([true, false])('first delegated signal with collapsed=%s', collapsed => {
  beforeEach(() => useAppStore.setState({
    workbenchCollapsed: collapsed, workbenchCollapsedByUser: false,
    workbenchTabs: collapsed ? [] : ['preview:slides.pptx'],
    activeWorkbenchTab: collapsed ? null : 'preview:slides.pptx',
    taskWorkbenchActivityKeysBySession: {},
  }));

  it.each([
    ['Compare prices between the two websites', 'inline'],
    ['Compare subscription costs among the three sites', 'inline'],
    ['Compare the layouts of the two pages and their colors', 'show'],
    ['请对照分析这两个页面的布局和配色', 'show'],
    ['请对照分析这两个页面的布局有何不同', 'show'],
    ['请对照两个页面的配色和排版有何区别', 'show'],
    ['请比较两个页面的月费和年费有何不同', 'inline'],
    ['请并排看这两个页面', 'show'],
    ['请查看官网上的布局设计报告', 'inline'],
    ['请查看官网并整理一份报告', 'show'],
    ['请比较价格：这两个官网', 'inline'],
    ['请对照两个页面的布局，再整理成报告', 'show'],
    ['请对照这两个页面的价格，再整理报告', 'inline'],
    ['请去官网查看订单', 'inline'],
    ['请在官网查看我的订单', 'inline'],
    ['请在官网查看物流进度', 'inline'],
    ['请查看官网上的订单', 'inline'],
    ['请查看我的订单页面', 'show'],
    ['请打开官网的订单页', 'show'],
    ['请对照分析这两个页面的布局，再比较价格', 'show'],
    ['请先比较价格，再对照这两页的布局', 'show'],
    ['请对照这两个页面的布局并比较价格', 'show'],
    ['请对照两个页面的配送时间，只给我报告', 'inline'],
    ['请去官网查看订单，再把订单页面给我看', 'show'],
    ['请查看官网上的订单并给我看报告', 'inline'],
    ['View my orders on the official site', 'inline'],
    ['Show my order history on the website', 'inline'],
    ['Show me the order page', 'show'],
    ['Compare the layouts of these pages, then compare prices', 'show'],
    ['Compare prices and then compare the layouts of the two pages', 'show'],
    ['Compare delivery times on both pages and return a report', 'inline'],
    ['请对照价格：https://vercel.com 和 https://netlify.com，只给我报价表', 'inline'],
    ['请用托管浏览器调研三家供应商的官网并对照套餐价格，只给我报价表', 'inline'],
    ['请用托管浏览器调研三家供应商的官网并对照各家的月费，只给我报价表', 'inline'],
    ['请委派助手去官网修改通知设置', 'inline'],
    ['请委派助手在后台调研三家供应商的官网并整理报价', 'inline'],
    ['请把这两个页面并排对照给我看', 'show'],
    ['请打开管理后台页面让我验收', 'show'],
    ['请对照分析这两个页面给我看', 'show'],
    ['请对照两家供应商的官网', 'show'],
    ['请对照 https://vercel.com 和 https://netlify.com', 'inline'],
    ['请对照价格：Vercel 和 Netlify，只给我报价表', 'inline'],
    ['请在后台调研并把这两个页面并排给我看', 'show'],
    ['请对照两个官网，只给我表格', 'inline'],
    ['请在后台调研，打开两个页面让我看，再整理报价', 'show'],
    ['Compare prices: https://vercel.com and https://netlify.com', 'inline'],
    ['Please show these two pages side by side', 'show'],
    ['请在后台调研三家供应商的官网，整理成报告给我看', 'inline'],
    ['请在后台调研三家供应商的官网，把页面给我看', 'show'],
    ['请对照分析这两个套餐页面的布局', 'show'],
    ['请展示价格页面', 'show'],
    ['请展示定价页', 'show'],
    ['请展示页面上的价格', 'inline'],
    ['请对照这两个价格页面的月费', 'inline'],
    ['Show me the prices on these pages', 'inline'],
    ['Show me the two plan pages', 'show'],
    ['Compare the layouts of the two pricing pages', 'show'],
    ['Compare prices on the two pricing pages and show me a report', 'inline'],
    ...SHOW_REQUESTS.map(content => [content, 'show'] as const),
    ...INLINE_REQUESTS.map(content => [content, 'inline'] as const),
  ] as const)('routes first activity and managed startup for %s to %s', (content, expected) => {
    const id = `activity-${collapsed}-${content}`;
    useSessionStore.setState({ isHydratingSession: false, messages: [{ id, role: 'user', content, timestamp: 500 }] });
    const reveal = shouldRevealBackgroundActivity(useSessionStore.getState());
    useAppStore.getState().syncTaskWorkbenchForActivity(conversationId, reveal ? id : null);
    const initial = { workbenchCollapsed: collapsed, activeWorkbenchTab: collapsed ? null : 'preview:slides.pptx' };
    expect(useAppStore.getState()).toMatchObject(initial);

    publish(surfaceSession({ id: 'activity', title: 'Activity' }));
    const intent = { artifact: { kind: 'managed-browser' as const }, artifactSessionId: conversationId };
    const show = expected === 'show';
    expect(openSurfaceForArtifact(intent)).toEqual(show ? { view: 'browser' } : null);
    expect(openSurfaceForArtifact(intent)).toBeNull();
    expect(useAppStore.getState()).toMatchObject(show
      ? { workbenchCollapsed: false, activeWorkbenchTab: 'browser' } : initial);
    if (!show) {
      const current: TraceTurn = { ...turn, turnId: id, nodes: [{ id, type: 'user', content, timestamp: 500 }] };
      render(<TurnBrowserActivity turn={current} turns={[current]} conversationId={conversationId} />);
      expect(screen.getByTestId('browser-activity')).toBeTruthy();
    }
  });

  it.each([
    '请委派助手去官网修改通知设置',
    '请委派助手在后台调研三家供应商的官网并整理报价',
    '麻烦把管理后台的通知设置改成每周一次',
    '请在后台打开管理后台页面检查设置',
    '不要打开管理后台页面',
    'Research three suppliers on their official sites and compare prices',
    'Change notification settings on the official website',
  ])('keeps the current workbench for %s', content => {
    useAppStore.getState().syncTaskWorkbenchForActivity(conversationId, isBrowserTask(content) ? null : content);
    expect(useAppStore.getState().workbenchCollapsed).toBe(collapsed);
    expect(useAppStore.getState().activeWorkbenchTab).toBe(collapsed ? null : 'preview:slides.pptx');
  });

  it.each([
    '请用托管浏览器调研三家供应商的官网并对照月费，只给我报价表',
    '请用托管浏览器调研三家供应商的官网并对照套餐价格，只给我报价表',
    '请用托管浏览器调研三家供应商的官网并对照各家的月费，只给我报价表',
    '调研两家官网并对照售后条款',
    '请对照两家官网上的不同套餐',
    'Compare website subscription terms',
    'Compare subscription prices on the three websites',
  ])('keeps the workbench at delegation and managed startup for %s', content => {
    useSessionStore.setState({ messages: [{ id: `prices-${collapsed}-${content}`, role: 'user', content, timestamp: 1 }] });
    useAppStore.getState().syncTaskWorkbenchForActivity(conversationId, isBrowserTask(content) ? null : content);
    expect(useAppStore.getState().workbenchCollapsed).toBe(collapsed);
    expect(useAppStore.getState().activeWorkbenchTab).toBe(collapsed ? null : 'preview:slides.pptx');
    publish(surfaceSession({ id: 'prices', title: 'Prices' }));
    expect(openSurfaceForArtifact({ artifact: { kind: 'managed-browser' }, artifactSessionId: conversationId })).toBeNull();
    expect(useAppStore.getState().workbenchCollapsed).toBe(collapsed);
    expect(useAppStore.getState().activeWorkbenchTab).toBe(collapsed ? null : 'preview:slides.pptx');
  });

  it.each(['比较两个本地文件并输出报告', '请委派助手在后台整理本地表格', '设计一个官网标志', '请委派助手整理本地文件 deck.pptx', ...OTHER_REQUESTS])('reveals the ordinary task for %s', content => {
    useAppStore.getState().syncTaskWorkbenchForActivity(conversationId, isBrowserTask(content) ? null : content);
    expect(useAppStore.getState().activeWorkbenchTab).toBe('overview');
    expect(useAppStore.getState().workbenchCollapsed).toBe(false);
  });
});

it.each([
  ['请帮我打开这个链接，https://example.com', true],
  ['不要打开这个链接，https://example.com', false],
  ['请打开两个官网对照分析', true],
  ['请对照分析这两个官网', true],
  ['请对照两家供应商的官网', true],
  ['把这两个页面放在一起对照', true],
  ['请打开官网并对照套餐价格', true],
  ['Compare the two websites', true],
  ['Compare the two pricing pages', true],
  ['请对照分析这两个页面给我看', true],
  ['Compare monthly prices on the three websites', false],
  ['Please open this link, https://example.com', true],
  ['请打开管理后台页面让我验收', true],
  ['打开商家后台让我对照', true],
  ['打开教务后台页面让我标注', true],
  ['请打开管理后台页面让我验收。这次用 https://example.com 作为后台演示页', true],
  ['请在后台打开管理后台页面让我验收', false],
  ['不要打开管理后台页面让我验收', false],
  ['请后台打开网页检查订单', false],
  ['Delegate research on the official sites of three vendors and compare prices. Have the assistant operate the managed browser to visit Vercel, Netlify and Cloudflare and click through to pricing on each site to verify the monthly fees.', false],
  ['请对照价格。请用浏览器调研官网', false],
] as const)('routes the managed scene once according to %s', (content, show) => {
  publish(surfaceSession({ id: 'admin', title: 'Admin' }));
  useSessionStore.setState({ messages: [{ id: content, role: 'user', content, timestamp: 1 }] });
  const intent = { artifact: { kind: 'managed-browser' as const }, artifactSessionId: conversationId };
  expect(openSurfaceForArtifact(intent)).toEqual(show ? { view: 'browser' } : null);
  expect(useAppStore.getState().activeWorkbenchTab).toBe(show ? 'browser' : 'preview:slides.pptx');
  expect(useAppStore.getState().workbenchCollapsed).toBe(false);
  expect(openSurfaceForArtifact(intent)).toBeNull();
});

it('leaves the deck alone for research, search and fetch, opens only for page viewing intent', () => {
  render(view);
  expect(screen.queryByTestId('browser-activity')).toBeNull();
  publish(surfaceSession({ id: 'research', title: 'Research' }));
  for (const content of ['搜索航班', '抓取正文', '请在后台打开网页查订单', 'Check my orders', '下载报表', '不要打开网页', 'Do not open the page', 'Open the site in the background']) {
    useSessionStore.setState({ messages: [{ id: 'm', role: 'user', content, timestamp: 1 }] });
    expect(openSurfaceForArtifact({ artifact: { kind: 'managed-browser' }, artifactSessionId: conversationId })).toBeNull();
    expect(useAppStore.getState().activeWorkbenchTab).toBe('preview:slides.pptx');
  }
  for (const content of ['打开网页', '标注这个页面', '对照分析两个网站', '验收首页', 'Show the website', '打开网页让我验收，不要提交', 'Open the page but do not submit']) {
    useSessionStore.setState({ messages: [{ id: content, role: 'user', content, timestamp: 1 }] });
    const intent = { artifact: { kind: 'managed-browser' as const }, artifactSessionId: conversationId };
    act(() => {
      expect(openSurfaceForArtifact(intent)).toEqual({ view: 'browser' });
      expect(openSurfaceForArtifact(intent)).toBeNull();
    });
    expect(useAppStore.getState().activeWorkbenchTab).toBe('browser');
  }
});

it.each([
  ['请在 Chrome 里把这两个页面并排展示给我', '请把这两个页面并排展示给我'],
  ['请用我的 Chrome 对照分析这两个页面的异同', '请对照分析这两个页面的异同'],
  ['请用我的 Chrome 去官网查看订单', '请去官网查看订单'],
  ['请用我的 Chrome 对照这两个页面，我继续看 PPT', '请对照这两个页面，我继续看 PPT'],
])('judges %s like the managed request and never opens a substitute page for the Chrome tab', async (content, managedRequest) => {
  expect(browserIntent(content)).toBe(browserIntent(managedRequest));
  useSessionStore.setState({ isHydratingSession: false, messages: [{ id: content, role: 'user', content, timestamp: 500 }] });
  useAppStore.getState().syncTaskWorkbenchForActivity(conversationId, isBrowserTask(content) ? null : content);
  publish(surfaceSession({ id: 'tab', title: 'Plans', provider: 'browser-relay' }));
  renderHook(() => useWorkbenchBrowserSession());
  const current: TraceTurn = { ...turn, turnId: content, nodes: [{ id: content, type: 'user', content, timestamp: 500 }] };
  render(<TurnBrowserActivity turn={current} turns={[current]} conversationId={conversationId} />);
  expect(useAppStore.getState()).toMatchObject({ workbenchCollapsed: false, activeWorkbenchTab: 'preview:slides.pptx' });
  expect(screen.getByTestId('browser-activity').textContent).toContain('你的 Chrome');
  // The user approved this tab inside Chrome. Neo brings it forward only on request.
  expect(bridge.invokeDomain.mock.calls.some(call => call[1] === 'focusRelayTab')).toBe(false);
  fireEvent.click(screen.getByText('定位原标签页'));
  await waitFor(() => expect(bridge.invokeDomain).toHaveBeenCalledWith(expect.anything(), 'focusRelayTab',
    { version: 1, conversationId, surfaceSessionId: 'surface-tab' }));
});

it('updates the original card, discards stale and foreign frames and hands off to the rail', async () => {
  const task = surfaceSession({ id: 'orders', title: 'Orders' });
  publish(task);
  render(view);
  const article = screen.getByTestId('browser-activity');
  expect(article.textContent).toContain('核对订单');
  expect(article.textContent).not.toContain('hidden');
  frame('OLD', 'tab-orders', 1);
  expect(screen.getByText(/画面已过期/)).toBeTruthy();
  frame('WRONG', 'other');
  expect(screen.queryByRole('img')).toBeNull();
  frame('ONE');
  expect(screen.getByRole('img').getAttribute('src')).toContain('ONE');
  const next = { ...task, events: [{ ...task.events[0], userSummary: '正在核对日期', startedAt: Date.now() + 1 }] };
  publish(next);
  expect(screen.queryByRole('img')).toBeNull();
  frame('TWO', 'tab-orders', Date.now() + 10);
  expect(screen.getByRole('img').getAttribute('src')).toContain('TWO');
  expect(screen.getByTestId('browser-activity')).toBe(article);
  expect(article.textContent).toContain('正在核对日期');
  fireEvent.click(screen.getByText('展开'));
  fireEvent.click(await screen.findByTestId('browser-activity-folded'));
  expect(screen.getByTestId('browser-activity')).toBeTruthy();
  expect(bridge.invokeDomain.mock.calls.filter(c => c[1] === 'control')).toHaveLength(0);
  publish(surfaceSession({ id: 'orders', title: 'Login', state: 'waiting_human' }));
  expect(screen.getByText(/已隐藏预览/)).toBeTruthy();
  expect(screen.queryByRole('img')).toBeNull();
  expect(useSurfaceExecutionStore.getState().frameByScope).toEqual({});
  expect(bridge.invokeDomain.mock.calls.some(c => c[1] === 'persistTerminalFrame')).toBe(false);
  publish(surfaceSession({ id: 'orders', title: 'Orders', state: 'completed' }));
  expect(screen.getByTestId('browser-activity-ended').hasAttribute('open')).toBe(false);
});

it('keeps a control reachable when its turn is unloaded and removes the extra placement once loaded', () => {
  publish(surfaceSession({ id: 'orders', title: 'Orders' }));
  const { rerender } = render(<TurnBrowserActivity conversationId={conversationId} turns={[]} />);
  expect(screen.getByText('暂停')).toBeTruthy();
  rerender(<TurnBrowserActivity conversationId={conversationId} turns={[turn]} />);
  expect(screen.queryByText('暂停')).toBeNull();
});

it('keeps the managed preview subscribed across observations of one loaded page', () => {
  const observe = (documentRevision: string, captureRevision: string) => {
    const task = surfaceSession({ id: 'orders', title: 'Orders' });
    if (task.session.activeTarget?.kind === 'browser') {
      Object.assign(task.session.activeTarget, { documentRevision, captureRevision });
    }
    const projection = buildSurfaceExecutionProjectionV1({
      conversationId, nativeSnapshot: { version: 1, conversationId, sessions: [task] },
    });
    publish(...projection.sessions);
  };
  observe('snapshot-1', 'load-1');
  render(view);
  const send = (captureRevision: string) => act(() => emit({
    version: 1, conversationId, surfaceSessionId: 'surface-orders', tabRef: 'tab-orders',
    capturedAtMs: Date.now(), documentRevision: 'snapshot-1', captureRevision,
    mimeType: 'image/jpeg', width: 400, height: 300, dataUrl: 'data:image/jpeg;base64,AAAA',
  }));
  send('load-1');
  expect(screen.getByRole('img')).toBeTruthy();
  observe('snapshot-2', 'load-1');
  expect(bridge.invokeDomain).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('img')).toBeTruthy();
  observe('snapshot-3', 'load-2');
  send('load-1');
  expect(screen.queryByRole('img')).toBeNull();
});

it('rejects a late previous document on the same tab after the action started', () => {
  const task = surfaceSession({ id: 'orders', title: 'Orders' });
  publish(task);
  render(view);
  frame('FIRST');
  const second = surfaceSession({ id: 'orders', title: 'Second' });
  if (second.session.activeTarget?.kind === 'browser') second.session.activeTarget.documentRevision = 'second';
  publish(second);
  frame('LATE', 'tab-orders', Date.now() + 5);
  expect(screen.queryByRole('img')).toBeNull();
  frame('CURRENT', 'tab-orders', Date.now() + 10, 'second');
  expect(screen.getByRole('img').getAttribute('src')).toContain('CURRENT');
});

it('does not show a startup frame, sign-in challenge or private frame as the target page', () => {
  const task = surfaceSession({ id: 'orders', title: 'Orders' });
  const startup = surfaceSession({ id: 'orders', title: 'Blank' });
  if (startup.session.activeTarget?.kind === 'browser') delete startup.session.activeTarget.origin;
  publish(startup);
  render(view);
  expect(bridge.invokeDomain).not.toHaveBeenCalled();
  publish(task);
  frame('READY');
  expect(screen.getByRole('img')).toBeTruthy();
  act(() => emit({ version: 1, conversationId, surfaceSessionId: 'surface-orders', tabRef: 'tab-orders',
    documentRevision: 'document-orders', privatePage: true, capturedAtMs: Date.now(), width: 400, height: 300,
    mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,PRIVATE' }));
  expect(screen.queryByRole('img')).toBeNull();
  for (const title of ['扫码', '验证码', 'Sign in', 'Two-factor verification']) {
    publish(surfaceSession({ id: 'orders', title }));
    expect(screen.getByText(/登录或验证身份/)).toBeTruthy();
    expect(screen.getByText(/已隐藏预览/)).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  }
});

it('pins the selected parallel task and keeps controls bound when the other task advances', async () => {
  const a = surfaceSession({ id: 'orders', title: 'Orders', updatedAt: 2000 });
  const b = surfaceSession({ id: 'news', title: 'News', updatedAt: 3000 });
  publish(a, b);
  render(view);
  fireEvent.click(screen.getAllByText('展开')[1]);
  publish(a, { ...b, updatedAt: 4000 });
  expect(screen.getByTestId('browser-activity-folded').textContent).toContain('orders.example.test');
  fireEvent.click(screen.getByRole('button', { name: /^暂停:/ }));
  await waitFor(() => expect(bridge.invokeDomain).toHaveBeenCalledWith(expect.anything(), 'control', {
    version: 1, conversationId, surfaceSessionId: 'surface-news', action: 'pause',
  }));
});

it('offers one hand-back action when the site asks for a manual sign-in check', () => {
  const task = surfaceSession({ id: 'orders', title: 'Sign in', state: 'waiting_human' });
  task.availableControls = ['resume', 'stop', 'end_session'];
  task.events = [{ ...task.events[0], phase: 'human', status: 'waiting',
    operation: { action: 'wait_for_user', risk: 'control' }, availableControls: task.availableControls }];
  publish(task);
  render(view);
  expect(screen.getByTestId('surface-human-takeover-done')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^继续:/ })).toBeNull();
  expect(screen.getByText('停止')).toBeTruthy();
});

it('reports a failed navigation even if closing the browser succeeded', () => {
  const task = surfaceSession({ id: 'offline', title: 'Offline', state: 'completed' });
  task.events = [
    { ...task.events[0], phase: 'act', status: 'failed', userSummary: 'navigate failed', operation: { action: 'navigate', risk: 'read' } },
    { ...task.events[0], phase: 'cleanup', status: 'succeeded', operation: { action: 'end_session', risk: 'control' } },
  ];
  publish(task);
  render(view);
  expect(screen.getByTestId('browser-activity-ended').querySelector('summary')?.textContent).toContain('页面未能加载');
  expect(bridge.invokeDomain).not.toHaveBeenCalled();
});

it('keeps approval separate, focuses only the leased Chrome tab, isolates concurrent turns and failures', async () => {
  const relay = surfaceSession({ id: 'tab', title: 'Tab', provider: 'browser-relay', state: 'waiting_permission' });
  const failed = surfaceSession({ id: 'fail', title: 'Offline', state: 'failed' });
  failed.events[0].userSummary = '页面无法连接';
  failed.events[0].status = 'failed';
  publish(relay, failed, surfaceSession({ id: 'orders', title: 'Orders' }));
  render(view);
  expect(screen.getAllByTestId('browser-activity')).toHaveLength(2);
  expect(screen.getByTestId('browser-activity-ended').textContent).toContain('页面无法连接');
  expect(screen.getByText(/单独决定/)).toBeTruthy();
  fireEvent.click(screen.getByText('定位原标签页'));
  await waitFor(() => expect(bridge.invokeDomain).toHaveBeenCalledWith(expect.anything(), 'focusRelayTab',
    { version: 1, conversationId, surfaceSessionId: 'surface-tab' }));
  expect(bridge.invokeDomain.mock.calls.some(c => c[1] === 'control' || c[1] === 'openLinkInRail')).toBe(false);
  act(() => useSessionStore.setState({ currentSessionId: 'other' }));
  frame('FOREIGN');
  expect(screen.queryByRole('img')).toBeNull();
});

describe('names the goal of the delegated task behind each browser', () => {
  const request = {
    zh: '请用 delegate_task 分别委派两个后台任务，都用 Neo 托管浏览器调研，不用搜索或抓正文代替。任务一核对 Vercel 官网 https://vercel.com/pricing 各套餐的月费，任务二核对 Netlify 官网 https://www.netlify.com/pricing/ 各套餐的月费。',
    en: 'Use delegate_task to start two separate background tasks. Both research with the Neo managed browser instead of search or text fetch. Task one checks the monthly fees of every plan at https://vercel.com/pricing and task two checks the monthly fees at https://www.netlify.com/pricing/ .',
  };
  const titles = {
    zh: { vercel: '用浏览器核对 Vercel 官网各套餐月费', netlify: '用浏览器核对 Netlify 官网各套餐月费' },
    en: { vercel: 'Check monthly fees of every Vercel plan via browser', netlify: 'Check monthly fees of every Netlify plan via browser' },
  };
  const sites = ['vercel', 'netlify'] as const;
  const browser = (site: typeof sites[number], state: 'running' | 'completed' = 'running') => surfaceSession({ id: site, title: site, state });
  const show = (language: 'zh' | 'en', calls: Partial<Record<string, string>>) => {
    useAppStore.setState({ language });
    const current: TraceTurn = { ...turn, nodes: [
      { id: 'u', type: 'user', content: request[language], timestamp: 500 },
      ...Object.entries(calls).map(([site, title]) => ({
        id: `call-${site}`, type: 'tool_call' as const, content: '', timestamp: 600,
        toolCall: { id: `call-${site}`, name: 'delegate_task', args: { title }, success: true, result: 'started',
          metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: `run-${site}`, shortName: site, status: 'running' }] } } },
      })),
    ] };
    render(<TurnBrowserActivity turn={current} turns={[current]} conversationId={conversationId} />);
  };
  const goals = () => screen.getAllByRole('heading', { level: 3 }).map(item => item.textContent).sort();

  it.each(['zh', 'en'] as const)('while both run and once one has ended (%s)', language => {
    publish(...sites.map(site => browser(site)));
    show(language, titles[language]);
    expect(goals()).toEqual(Object.values(titles[language]).sort());
    publish(browser('vercel', 'completed'), browser('netlify'));
    const ended = screen.getByTestId('browser-activity-ended');
    expect(ended.querySelector('summary')?.textContent).toContain(titles[language].vercel);
    expect(goals()).toEqual([titles[language].netlify]);
    expect(document.body.textContent).not.toContain('delegate_task');
  });

  it.each([
    ['still running after the user ended its browser', 'zh', { status: 'running' }, '已结束'],
    ['still running after the user ended its browser', 'en', { status: 'running' }, 'Ended'],
    ['interrupted', 'zh', { status: 'failed', failure: { message: '', reason: 'app_restarted' } }, '没有完成'],
    ['interrupted', 'en', { status: 'failed', failure: { message: '', reason: 'app_restarted' } }, "Didn't finish"],
    ['stopped by the user', 'zh', { status: 'cancelled' }, '已取消'],
    ['stopped by the user', 'en', { status: 'cancelled' }, 'Cancelled'],
    ['waiting for the user to take over', 'zh', { status: 'failed', failure: { message: '', reason: BACKGROUND_TASK_BROWSER_TAKEOVER } }, '已结束'],
    ['no longer on record', 'zh', undefined, '已结束'],
    ['done', 'zh', { status: 'completed' }, '已完成'],
    ['done', 'en', { status: 'completed' }, 'Completed'],
  ] as const)('and does not call an ended browser a finished task: %s (%s)', (_name, language, record, label) => {
    useBackgroundTaskStore.setState({ tasks: record ? [{ id: 'run-vercel', source: 'session_command_center',
      title: titles[language].vercel, createdAt: 1, updatedAt: 1, events: [], outputRefs: [], ...record }] : [] });
    publish(browser('vercel', 'completed'));
    show(language, titles[language]);
    const summary = screen.getByTestId('browser-activity-ended').querySelector('summary')?.textContent;
    expect(summary).toMatch(new RegExp(`${label}${titles[language].vercel}$`));
  });

  it('from the task list when no call in the conversation started the task, as after a retry', () => {
    useBackgroundTaskStore.setState({ tasks: sites.map(site => ({ id: `run-${site}`, source: 'session_command_center',
      title: titles.zh[site], status: 'running', createdAt: 1, updatedAt: 1, events: [], outputRefs: [] })) });
    publish(...sites.map(site => browser(site)));
    show('zh', {});
    expect(goals()).toEqual(Object.values(titles.zh).sort());
  });

  it('with a plain goal when the task title is in the other language', () => {
    publish(browser('vercel'));
    show('en', { vercel: titles.zh.vercel });
    expect(goals()).toEqual(['Review the page']);
  });

  it('with the user’s own words when the browser belongs to the turn itself', () => {
    publish(browser('vercel'));
    render(view);
    expect(goals()).toEqual(['核对订单']);
  });
});
