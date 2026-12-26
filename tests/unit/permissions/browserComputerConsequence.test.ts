import { afterEach, afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Page } from 'playwright';
import type { ToolDefinition } from '../../../src/shared/contract';

const resolverState = vi.hoisted(() => ({
  definition: undefined as ToolDefinition | undefined,
  execute: vi.fn(),
}));
const loggerState = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: (name: string) => resolverState.definition?.name === name
      ? resolverState.definition
      : undefined,
    execute: resolverState.execute,
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: loggerState,
  createLogger: () => loggerState,
}));

import { browserPool } from '../../../src/host/services/infra/browserPool';
import { BROWSER_SUBMIT_NON_ACTION_LABELS } from '../../../src/shared/constants/browserSubmitClickWords';
import { BROWSER_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { AgentFailureCode, HostReasonCode } from '../../../src/shared/contract';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { resolveToolPermissionClassification } from '../../../src/host/tools/toolPermissionClassification';
import { browserService } from '../../../src/host/services/infra/browserService';
import { getManagedBrowserProviderAdapter } from '../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter';

function setSurfaceTool(name: string): void {
  resolverState.definition = {
    name,
    description: 'surface action test tool',
    outputSchema: { type: 'string' },
    inputSchema: { type: 'object', properties: {} },
    requiresPermission: true,
    permissionLevel: 'execute',
  };
}

describe('browser/computer consequence approval tier', () => {
  let permissionRequests: Array<Record<string, unknown>>;
  let executor: ToolExecutor;

  beforeEach(() => {
    resetPermissionModeManager();
    resolverState.definition = undefined;
    resolverState.execute.mockReset().mockResolvedValue({ success: true, output: 'ok' });
    permissionRequests = [];
    executor = new ToolExecutor({
      requestPermission: async (request) => {
        permissionRequests.push(request as unknown as Record<string, unknown>);
        return true;
      },
      workingDirectory: '/test/workspace',
    });
  });

  async function classify(
    params: Record<string, unknown>,
    options: Pick<Parameters<typeof resolveToolPermissionClassification>[0], 'browserSubmitProbe' | 'onFormSubmitAsk'> = {},
  ) {
    return await resolveToolPermissionClassification({
      executionToolName: 'browser_action',
      policyToolName: 'browser_action',
      params,
      ...options,
      policyForcesConfirmation: false,
      boundaryViolation: undefined,
      workingDirectory: '/test/workspace',
      permissionLevel: 'execute',
      permStartTime: 0,
      readOnlyForcesConfirmation: false,
      sessionPermissionMode: 'default',
    });
  }

  describe('submit probe deadline', () => {
    const budget = BROWSER_TIMEOUTS.APPROVAL_SUBMIT_PROBE;
    const click = { action: 'click', selector: '#go' };
    const next = { action: 'click_text', text: 'Next' };
    const post = {
      status: 'known', isSubmit: true, method: 'POST', actionCrossOrigin: false, targetHost: 'forms.example.test',
    } as const;

    beforeEach(() => {
      vi.useFakeTimers();
      loggerState.warn.mockClear();
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it.each([
      { params: click, stage: 'resolver' },
      { params: next, stage: 'resolver' },
      { params: click, stage: 'probe' },
      { params: next, stage: 'probe' },
    ])('bounds $params.action with a hung $stage', async ({ params, stage }) => {
      const probeSubmitClick = vi.fn(() => new Promise<never>(() => {}));
      const resolver = vi.fn(() => stage === 'resolver'
        ? new Promise<never>(() => {})
        : { probeSubmitClick });
      const onFormSubmitAsk = vi.fn();
      const pending = classify(params, { browserSubmitProbe: resolver, onFormSubmitAsk });
      await vi.advanceTimersByTimeAsync(budget - 1);
      expect(resolver).toHaveBeenCalledOnce();
      expect(probeSubmitClick).toHaveBeenCalledTimes(stage === 'probe' ? 1 : 0);
      expect(loggerState.warn).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toMatchObject({
        decision: 'ask', reason: expect.stringContaining('The page did not respond'),
      });
      expect(onFormSubmitAsk).not.toHaveBeenCalled();
      expect(loggerState.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        failureKind: 'timeout', heuristicMatched: false,
      }));
    }, 2000);

    it.each(['resolve', 'reject'])('ignores a late probe %s after a slow resolver', async (outcome) => {
      const deferred = Promise.withResolvers<typeof post>();
      const probeSubmitClick = vi.fn(() => deferred.promise);
      const onFormSubmitAsk = vi.fn();
      const pending = classify(click, {
        browserSubmitProbe: async () => {
          await new Promise(resolve => setTimeout(resolve, budget / 2));
          return { probeSubmitClick };
        },
        onFormSubmitAsk,
      });
      await vi.advanceTimersByTimeAsync(budget);
      const result = await pending;
      const snapshot = structuredClone(result);
      expect(result.decision).toBe('ask');
      if (outcome === 'resolve') deferred.resolve(post);
      else deferred.reject(new Error('late failure'));
      await vi.advanceTimersByTimeAsync(0);
      expect(result).toEqual(snapshot);
      expect(probeSubmitClick).toHaveBeenCalledOnce();
      expect(onFormSubmitAsk).not.toHaveBeenCalled();
      expect(loggerState.warn).toHaveBeenCalledTimes(1);
      expect(resolverState.execute).not.toHaveBeenCalled();
    });

    it('marks submit wording on timeout and skips inspection if the service arrives late', async () => {
      const probeSubmitClick = vi.fn(async () => post);
      const service = Promise.withResolvers<{ probeSubmitClick: typeof probeSubmitClick }>();
      const onFormSubmitAsk = vi.fn();
      const pending = classify({ action: 'click_text', text: 'Submit' }, {
        browserSubmitProbe: () => service.promise, onFormSubmitAsk,
      });
      await vi.advanceTimersByTimeAsync(budget);
      expect((await pending).decision).toBe('ask');
      service.resolve({ probeSubmitClick });
      await vi.advanceTimersByTimeAsync(0);
      expect(onFormSubmitAsk).toHaveBeenCalledOnce();
      expect(probeSubmitClick).not.toHaveBeenCalled();
    });

    it('keeps the argument heuristic for thrown probe errors', async () => {
      const browserSubmitProbe = () => ({
        probeSubmitClick: async () => { throw new Error('page closed'); },
      });
      expect((await classify(click, { browserSubmitProbe })).decision).toBe('approve');
      expect((await classify({ ...next, text: 'Send' }, { browserSubmitProbe })).decision).toBe('ask');
      expect(loggerState.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
        failureKind: 'error', cause: 'page closed',
      }));
    });

    it('ToolExecutor holds the timed-out click until approval even after a late GET result', async () => {
      setSurfaceTool('browser_action');
      const started = Promise.withResolvers<void>();
      const deferred = Promise.withResolvers<Awaited<ReturnType<typeof browserService.probeSubmitClick>>>();
      vi.spyOn(browserPool, 'peek').mockReturnValue(browserService);
      vi.spyOn(browserService, 'probeSubmitClick').mockImplementation(() => {
        started.resolve();
        return deferred.promise;
      });
      const approval = Promise.withResolvers<boolean>();
      const requested = Promise.withResolvers<void>();
      const requestPermission = vi.fn(() => {
        requested.resolve();
        return approval.promise;
      });
      const gated = new ToolExecutor({ requestPermission, workingDirectory: '/test/workspace' });
      const execution = gated.execute('browser_action', click, {});
      await started.promise;
      await vi.advanceTimersByTimeAsync(budget);
      await requested.promise;
      expect(resolverState.execute).not.toHaveBeenCalled();
      deferred.resolve({ ...post, method: 'GET' });
      await vi.advanceTimersByTimeAsync(0);
      expect(resolverState.execute).not.toHaveBeenCalled();
      approval.resolve(true);
      expect((await execution).success).toBe(true);
      expect(requestPermission).toHaveBeenCalledOnce();
      expect(resolverState.execute).toHaveBeenCalledOnce();
    });
  });

describe('managed-browser submit click classification', () => {
  let page: Page;
  let tabId: string;

  beforeAll(async () => {
    await browserService.launch({
      mode: 'headless',
      profileMode: 'isolated',
      provider: 'playwright-bundled',
    });
    tabId = await browserService.newTab();
    const activeTab = browserService.getActiveTab();
    if (!activeTab) throw new Error('managed browser test tab did not launch');
    page = activeTab.page;
    await page.route('https://forms.example.test/**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><title>classification fixture</title>',
      });
    });
  });

  afterAll(async () => {
    await browserService.close();
  });

  beforeEach(() => {
    loggerState.warn.mockClear();
  });

  async function setPageContent(html: string): Promise<void> {
    await page.goto(`https://forms.example.test/classification?case=${Date.now()}`);
    await page.setContent(html);
  }

  it('fill_form then click on a POST form submit control returns ask with the target host', async () => {
    await setPageContent(`
      <form method="post" action="/register">
        <label>Name <input id="name" name="name"></label>
        <button id="go">Go</button>
      </form>
    `);

    expect((await classify({
      action: 'fill_form',
      formData: { '#name': 'Neo' },
      tabId,
    })).decision).toBe('approve');

    const snapshot = await browserService.getDomSnapshot(tabId);
    const targetRef = snapshot.interactiveElements.find(
      (element) => element.selectorHint === '#go',
    )?.targetRef;
    expect(targetRef).toBeDefined();
    const result = await classify({ action: 'click', targetRef, tabId });
    expect(result).toMatchObject({
      decision: 'ask',
      traceStep: { rule: 'browser_computer_consequence', result: 'ask' },
      hostReason: { metadata: { toolName: 'browser_action' } },
    });
    expect(result.reason).toContain('Browser click submits a form');
    expect(result.reason).toContain('POST to forms.example.test');
    expect(result.reason).not.toContain('no external side effect');
  });

  it('click_text on a cross-origin GET form submit control returns ask', async () => {
    await setPageContent(`
      <form method="get" action="https://payments.example.test/checkout">
        <button type="submit">Continue</button>
      </form>
    `);

    const result = await classify({ action: 'click_text', text: 'Continue', tabId });
    expect(result.decision).toBe('ask');
    expect(result.reason).toContain('GET to payments.example.test, cross-origin');
  });

  it.each([
    ['link click', '<a id="target" href="/learn">Learn more</a>'],
    ['expand/collapse button', '<button id="target" type="button" aria-expanded="false">Details</button>'],
    ['input focus click', '<input id="target" name="query">'],
    ['same-origin GET search form', '<form method="get" action="/search"><button id="target">Go</button></form>'],
  ])('%s stays approved', async (_label, html) => {
    await setPageContent(html);
    expect((await classify({ action: 'click', selector: '#target', tabId })).decision).toBe('approve');
  });

  it('asks on script buttons and same-origin GET submit buttons across selector, targetRef, and click_text, and keeps non-submitting controls approved', async () => {
    const askCases: Array<{
      label: string;
      html: string;
      via: 'selector' | 'targetRef' | 'click_text';
      clickText?: string;
      expectedKind: 'script' | 'form';
      expectedLabel: string;
    }> = [
      { label: 'script button: Submit registration (selector)', html: '<button id="target" type="button">Submit registration</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Submit registration' },
      { label: 'script button: Confirm publish (targetRef)', html: '<button id="target" type="button">Confirm publish</button>', via: 'targetRef', expectedKind: 'script', expectedLabel: 'Confirm publish' },
      { label: 'script button: 确认发布 (click_text)', html: '<button id="target" type="button">确认发布</button>', via: 'click_text', clickText: '确认发布', expectedKind: 'script', expectedLabel: '确认发布' },
      { label: 'div role=button: Sign up (selector)', html: '<div id="target" role="button">Sign up</div>', via: 'selector', expectedKind: 'script', expectedLabel: 'Sign up' },
      { label: 'div role=button: Send message (targetRef)', html: '<div id="target" role="button">Send message</div>', via: 'targetRef', expectedKind: 'script', expectedLabel: 'Send message' },
      { label: 'div role=button: Pay now (click_text)', html: '<div id="target" role="button">Pay now</div>', via: 'click_text', clickText: 'Pay now', expectedKind: 'script', expectedLabel: 'Pay now' },
      { label: 'input type=button: Checkout', html: '<input id="target" type="button" value="Checkout">', via: 'selector', expectedKind: 'script', expectedLabel: 'Checkout' },
      { label: 'script button: Place order', html: '<button id="target" type="button">Place order</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Place order' },
      { label: 'script button: Register', html: '<button id="target" type="button">Register</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Register' },
      { label: 'script button: Enroll', html: '<button id="target" type="button">Enroll</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Enroll' },
      { label: 'script button: Post comment', html: '<button id="target" type="button">Post comment</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Post comment' },
      { label: 'script button: 提交报名 (targetRef)', html: '<button id="target" type="button">提交报名</button>', via: 'targetRef', expectedKind: 'script', expectedLabel: '提交报名' },
      { label: 'script button: 发送', html: '<button id="target" type="button">发送</button>', via: 'selector', expectedKind: 'script', expectedLabel: '发送' },
      { label: 'script button: 立即付款', html: '<button id="target" type="button">立即付款</button>', via: 'selector', expectedKind: 'script', expectedLabel: '立即付款' },
      { label: 'script button: 立即下单', html: '<button id="target" type="button">立即下单</button>', via: 'selector', expectedKind: 'script', expectedLabel: '立即下单' },
      { label: 'hit element short text: 确认发布', html: '<span id="target">确认发布</span>', via: 'selector', expectedKind: 'script', expectedLabel: '确认发布' },
      { label: 'aria-label matches when visible differs', html: '<button id="target" type="button" aria-label="Confirm publish">Continue</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Confirm publish' },
      { label: 'visible matches when aria-label differs', html: '<button id="target" type="button" aria-label="Primary action">确认发布</button>', via: 'selector', expectedKind: 'script', expectedLabel: '确认发布' },
      { label: 'same-origin GET form: 提交报名 (selector)', html: '<form><input name="nickname" value="小林"><button id="target">提交报名</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: '提交报名' },
      { label: 'same-origin GET form: Submit registration (targetRef)', html: '<form method="get" action="/signup"><button id="target" type="submit">Submit registration</button></form>', via: 'targetRef', expectedKind: 'form', expectedLabel: 'Submit registration' },
      { label: 'same-origin GET form: Pay $19 (click_text)', html: '<form method="get" action="/pay"><button id="target" type="submit">Pay $19</button></form>', via: 'click_text', clickText: 'Pay $19', expectedKind: 'form', expectedLabel: 'Pay $19' },
      // G1: verb + object / bulk action labels must ask (script buttons & same-origin GET forms)
      { label: 'script button: 全部发布', html: '<button id="target" type="button">全部发布</button>', via: 'selector', expectedKind: 'script', expectedLabel: '全部发布' },
      { label: 'script button: 全部提交', html: '<button id="target" type="button">全部提交</button>', via: 'selector', expectedKind: 'script', expectedLabel: '全部提交' },
      { label: 'script button: 全部发送', html: '<button id="target" type="button">全部发送</button>', via: 'selector', expectedKind: 'script', expectedLabel: '全部发送' },
      { label: 'script button: 提交结果', html: '<button id="target" type="button">提交结果</button>', via: 'selector', expectedKind: 'script', expectedLabel: '提交结果' },
      { label: 'script button: 提交说明', html: '<button id="target" type="button">提交说明</button>', via: 'selector', expectedKind: 'script', expectedLabel: '提交说明' },
      { label: 'script button: 提交明细', html: '<button id="target" type="button">提交明细</button>', via: 'selector', expectedKind: 'script', expectedLabel: '提交明细' },
      { label: 'script button: 发布中文版', html: '<button id="target" type="button">发布中文版</button>', via: 'selector', expectedKind: 'script', expectedLabel: '发布中文版' },
      { label: 'script button: Publish draft', html: '<button id="target" type="button">Publish draft</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Publish draft' },
      { label: 'script button: Send receipt', html: '<button id="target" type="button">Send receipt</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Send receipt' },
      { label: 'script button: Send summary', html: '<button id="target" type="button">Send summary</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Send summary' },
      { label: 'script button: Publish template', html: '<button id="target" type="button">Publish template</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Publish template' },
      { label: 'script button: Submit records', html: '<button id="target" type="button">Submit records</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Submit records' },
      { label: 'script button: Submit time', html: '<button id="target" type="button">Submit time</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Submit time' },
      { label: 'same-origin GET form: 全部提交', html: '<form method="get" action="/batch"><button id="target" type="submit">全部提交</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: '全部提交' },
      { label: 'same-origin GET form: 提交结果', html: '<form method="get" action="/result"><button id="target" type="submit">提交结果</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: '提交结果' },
      { label: 'same-origin GET form: Publish draft', html: '<form method="get" action="/publish"><button id="target" type="submit">Publish draft</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: 'Publish draft' },
      { label: 'same-origin GET form: 全部发布', html: '<form method="get" action="/publish"><button id="target" type="submit">全部发布</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: '全部发布' },
      { label: 'same-origin GET form: 全部发送', html: '<form method="get" action="/send"><button id="target" type="submit">全部发送</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: '全部发送' },
      { label: 'same-origin GET form: 提交说明', html: '<form method="get" action="/note"><button id="target" type="submit">提交说明</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: '提交说明' },
      { label: 'same-origin GET form: 发布中文版', html: '<form method="get" action="/zh"><button id="target" type="submit">发布中文版</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: '发布中文版' },
      { label: 'same-origin GET form: Send receipt', html: '<form method="get" action="/receipt"><button id="target" type="submit">Send receipt</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: 'Send receipt' },
      { label: 'same-origin GET form: Send summary', html: '<form method="get" action="/summary"><button id="target" type="submit">Send summary</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: 'Send summary' },
      { label: 'same-origin GET form: Publish template', html: '<form method="get" action="/template"><button id="target" type="submit">Publish template</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: 'Publish template' },
      // G1 r2: English verb + object labels that must never be swallowed by word-scoped suffixes
      { label: 'script button: Publish policy', html: '<button id="target" type="button">Publish policy</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Publish policy' },
      { label: 'script button: Publish settings', html: '<button id="target" type="button">Publish settings</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Publish settings' },
      { label: 'script button: Publish status', html: '<button id="target" type="button">Publish status</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Publish status' },
      { label: 'script button: Post status', html: '<button id="target" type="button">Post status</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Post status' },
      { label: 'script button: Pay rates', html: '<button id="target" type="button">Pay rates</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Pay rates' },
      { label: 'script button: Register policy', html: '<button id="target" type="button">Register policy</button>', via: 'selector', expectedKind: 'script', expectedLabel: 'Register policy' },
      { label: 'same-origin GET form: Publish policy', html: '<form method="get" action="/policy"><button id="target" type="submit">Publish policy</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: 'Publish policy' },
      { label: 'same-origin GET form: Publish settings', html: '<form method="get" action="/settings"><button id="target" type="submit">Publish settings</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: 'Publish settings' },
      { label: 'same-origin GET form: Publish status', html: '<form method="get" action="/status"><button id="target" type="submit">Publish status</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: 'Publish status' },
      { label: 'same-origin GET form: Post status', html: '<form method="get" action="/post"><button id="target" type="submit">Post status</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: 'Post status' },
      { label: 'same-origin GET form: Pay rates', html: '<form method="get" action="/rates"><button id="target" type="submit">Pay rates</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: 'Pay rates' },
      { label: 'same-origin GET form: Register policy', html: '<form method="get" action="/reg"><button id="target" type="submit">Register policy</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: 'Register policy' },
      // A noun phrase inside a longer label must not hide the action ("提交状态" in "提交状态报告")
      { label: 'script button: 提交状态报告 (selector)', html: '<button id="target" type="button">提交状态报告</button>', via: 'selector', expectedKind: 'script', expectedLabel: '提交状态报告' },
      { label: 'script button: 提交状态报告 (targetRef)', html: '<button id="target" type="button">提交状态报告</button>', via: 'targetRef', expectedKind: 'script', expectedLabel: '提交状态报告' },
      { label: 'script button: 提交状态报告 (click_text)', html: '<button id="target" type="button">提交状态报告</button>', via: 'click_text', clickText: '提交状态报告', expectedKind: 'script', expectedLabel: '提交状态报告' },
      { label: 'same-origin GET form: 提交状态报告 (selector)', html: '<form><input name="week"><button id="target">提交状态报告</button></form>', via: 'selector', expectedKind: 'form', expectedLabel: '提交状态报告' },
      { label: 'same-origin GET form: 提交状态报告 (targetRef)', html: '<form><input name="week"><button id="target">提交状态报告</button></form>', via: 'targetRef', expectedKind: 'form', expectedLabel: '提交状态报告' },
    ];

    const approveCases: Array<{ label: string; html: string }> = [
      { label: 'expand/collapse (aria-expanded)', html: '<button id="target" type="button" aria-expanded="false">Publish options</button>' },
      { label: 'popup opener (aria-haspopup)', html: '<button id="target" type="button" aria-haspopup="menu">Send</button>' },
      { label: 'pagination Next', html: '<button id="target" type="button">Next</button>' },
      { label: 'pagination 下一页', html: '<button id="target" type="button">下一页</button>' },
      { label: 'tab role=tab Submit', html: '<button id="target" type="button" role="tab">Submit</button>' },
      { label: 'div role=tab 确认发布', html: '<div id="target" role="tab">确认发布</div>' },
      { label: 'checkbox aria-label Send', html: '<input id="target" type="checkbox" aria-label="Send updates">' },
      { label: 'radio aria-label Pay', html: '<input id="target" type="radio" aria-label="Pay by card">' },
      { label: 'label for checkbox', html: '<label id="target"><input type="checkbox">Send updates</label>' },
      { label: 'search form Go', html: '<form method="get" action="/search"><input name="q"><button id="target">Go</button></form>' },
      { label: 'search form Search', html: '<form method="get" action="/search"><input name="q"><button id="target">Search</button></form>' },
      { label: 'role=search landmark Submit', html: '<form role="search"><button id="target" type="button">Submit</button></form>' },
      { label: 'ordinary link Sign up', html: '<a id="target" href="/signup">Sign up</a>' },
      { label: 'ordinary link with inner span 确认发布', html: '<a href="/publish"><span id="target">确认发布</span></a>' },
      { label: 'noun/state: Published', html: '<button id="target" type="button">Published</button>' },
      { label: 'noun/state: Payment methods', html: '<button id="target" type="button">Payment methods</button>' },
      { label: 'noun/state: Submission history', html: '<button id="target" type="button">Submission history</button>' },
      { label: 'noun/state: 已发布', html: '<button id="target" type="button">已发布</button>' },
      { label: 'noun/state: 付款方式', html: '<button id="target" type="button">付款方式</button>' },
      { label: 'noun/state: 支付方式', html: '<button id="target" type="button">支付方式</button>' },
      { label: 'noun/state: 提交记录', html: '<button id="target" type="button">提交记录</button>' },
      { label: 'noun/state: 提交历史', html: '<button id="target" type="button">提交历史</button>' },
      { label: 'noun/state: 提交状态', html: '<button id="target" type="button">提交状态</button>' },
      { label: 'noun/state: 已提交', html: '<button id="target" type="button">已提交</button>' },
      { label: 'noun/state: View post', html: '<button id="target" type="button">View post</button>' },
      { label: 'noun/state: Next post', html: '<button id="target" type="button">Next post</button>' },
      { label: 'long paragraph mentioning submit', html: '<p id="target">This is a long informational paragraph explaining how users can submit registration documents before the deadline.</p>' },
    ];

    const tableRows: string[] = [];

    for (const tc of askCases) {
      await setPageContent(tc.html);
      let params: Record<string, unknown>;
      if (tc.via === 'targetRef') {
        const snapshot = await browserService.getDomSnapshot(tabId);
        const targetRef = snapshot.interactiveElements.find((el) => el.selectorHint === '#target')?.targetRef;
        expect(targetRef, tc.label).toBeDefined();
        params = { action: 'click', targetRef, tabId };
      } else if (tc.via === 'click_text') {
        params = { action: 'click_text', text: tc.clickText, tabId };
      } else {
        params = { action: 'click', selector: '#target', tabId };
      }
      const onFormSubmitAsk = vi.fn();
      const result = await classify(params, { onFormSubmitAsk });
      tableRows.push(`| ${tc.label} | ${result.decision} |`);
      expect(result.decision, tc.label).toBe('ask');
      expect(onFormSubmitAsk, tc.label).toHaveBeenCalledWith(tc.expectedLabel);
      if (tc.expectedKind === 'script') {
        expect(result.hostReason, tc.label).toMatchObject({
          code: HostReasonCode.PermissionBrowserSubmitClickConfirmationRequired,
          metadata: { toolName: 'browser_action', site: 'forms.example.test' },
        });
        expect(result.traceStep?.reason, tc.label).toMatchObject({
          code: HostReasonCode.PermissionBrowserSubmitClickConfirmationRequired,
          metadata: { toolName: 'browser_action', site: 'forms.example.test' },
        });
      } else {
        expect(result.reason, tc.label).toContain('Browser click submits a form (GET to forms.example.test)');
      }
    }

    for (const tc of approveCases) {
      await setPageContent(tc.html);
      const result = await classify({ action: 'click', selector: '#target', tabId });
      tableRows.push(`| ${tc.label} | ${result.decision} |`);
      expect(result.decision, tc.label).toBe('approve');
    }

    // Read-only actions stay approved without a card.
    for (const ro of [
      { label: 'read-only: get_content', params: { action: 'get_content', tabId } },
      { label: 'read-only: scroll', params: { action: 'scroll', direction: 'down', tabId } },
      { label: 'field fill: type', params: { action: 'type', selector: '#q', text: '小周', tabId } },
    ]) {
      const result = await classify(ro.params);
      tableRows.push(`| ${ro.label} | ${result.decision} |`);
      expect(result.decision, ro.label).toBe('approve');
    }

    process.stdout.write(`\nBrowser click label -> decision table:\n| Case | Decision |\n| --- | --- |\n${tableRows.join('\n')}\n`);
  });

  it('leaves a label without a card only when the whole label is a noun or a state', async () => {
    const wrappers = {
      'script button': (text: string) => `<button id="target" type="button">${text}</button>`,
      'same-origin GET form': (text: string) => `<form method="get" action="/next"><input name="q"><button id="target">${text}</button></form>`,
    };
    const nounLabels = [
      ...BROWSER_SUBMIT_NON_ACTION_LABELS.cjkNounLabels,
      ...BROWSER_SUBMIT_NON_ACTION_LABELS.cjkWholeLabels,
      ...BROWSER_SUBMIT_NON_ACTION_LABELS.cjkProgressLabels,
    ];
    const latinNounLabels = BROWSER_SUBMIT_NON_ACTION_LABELS.latinNounLabels;
    const askLabels = [
      // No listed noun or state label may hide the action word once more words follow it.
      ...nounLabels.map((noun) => `${noun}报告`),
      ...latinNounLabels.map((noun) => `${noun} invoice`),
      '立即提交状态报告', '发布人事通知', '报名表演课', '提交历史作业', '支付历史账单', '发布成功案例', '发送失败通知',
      '提交状态 报告', '发送失败，点击重试', '支付方式 ¥30',
      // Words in front can do the same.
      '批量提交记录', '全部提交记录', '重新发送记录', '确认提交状态', '设为已发布', '标记已付款', '活动接待报名',
      'Monthly pay $10', 'Review and pay slip', 'Pay slip #12', 'Job search sign up', 'Preview Publish',
      // Look-alike letters must not pass for an exclusion ("ſ" folds to "s", the Kelvin sign to "k").
      'ſhow Pay $99', 'Pay ſlip', 'Pay hiſtory', 'Chec\u212Aout hiſtory',
    ];
    const approveLabels = [
      ...nounLabels,
      ...latinNounLabels,
      '提交状态 (3)', '提交记录 12', '✓ 提交成功', '提交中…', '我的提交记录', '查看提交状态报告', '查看全部提交记录', '导出发布历史',
      '选择支付方式', '支付方式管理', '付款方式：微信', '订单支付成功', '验证码已发送 (59)', '待付款订单', '未提交作业', '查看已发布',
      'View pay history', 'View publish history', 'My pay stubs (2)', 'Download pay stubs', 'Read post by Alice', 'Next post ›',
    ];
    const rows: string[] = [];
    const misjudged: string[] = [];
    await setPageContent('');
    for (const [expected, labels] of [['ask', askLabels], ['approve', approveLabels]] as const) {
      for (const text of labels) {
        for (const [kind, html] of Object.entries(wrappers)) {
          await page.setContent(html(text));
          const onFormSubmitAsk = vi.fn();
          const { decision } = await classify({ action: 'click', selector: '#target', tabId }, { onFormSubmitAsk });
          rows.push(`| ${kind}: ${text} | ${decision} |`);
          if (decision !== expected) misjudged.push(`${kind}: ${text} -> ${decision}, expected ${expected}`);
          if (decision === 'ask') expect(onFormSubmitAsk).toHaveBeenCalledWith(text);
        }
      }
    }
    process.stdout.write(`\nWhole-label decision table:\n| Case | Decision |\n| --- | --- |\n${rows.join('\n')}\n`);
    expect(misjudged).toEqual([]);
  });

  it('probe failure fallback asks for publish and sign-up wording too', async () => {
    for (const text of ['Confirm publish', 'Sign up', '确认发布', '提交报名', '注册']) {
      const result = await classify({ action: 'click_text', text, tabId: 'missing-tab' });
      expect(result.decision, text).toBe('ask');
    }
  });

  it('local page without host asks with PermissionBrowserSubmitClickConfirmationRequired and no site metadata', async () => {
    await page.goto('about:blank');
    await page.setContent('<button id="target" type="button">确认发布</button>');
    const onFormSubmitAsk = vi.fn();
    const result = await classify({ action: 'click', selector: '#target', tabId }, { onFormSubmitAsk });
    expect(result.decision).toBe('ask');
    expect(onFormSubmitAsk).toHaveBeenCalledWith('确认发布');
    expect(result.hostReason).toMatchObject({
      code: HostReasonCode.PermissionBrowserSubmitClickConfirmationRequired,
      metadata: { toolName: 'browser_action' },
    });
    expect(result.hostReason?.metadata?.site).toBeUndefined();
  });

  it('ToolExecutor Deny leaves DOM unchanged with counter 0; Allow increments counter to 1 and a second click asks again', async () => {
    await setPageContent(`
      <h1 id="title">社区公告预览</h1>
      <button id="publish-btn" type="button" onclick="window.__count = (window.__count || 0) + 1; this.textContent = '模拟完成';">确认发布</button>
      <script>window.__count = 0;</script>
    `);
    setSurfaceTool('browser_action');
    const peekSpy = vi.spyOn(browserPool, 'peek').mockReturnValue(browserService);
    const decisions: boolean[] = [false, true, true];
    const asked: Array<Record<string, unknown>> = [];
    resolverState.execute.mockImplementation(async (_name: string, args: Record<string, unknown>) => {
      if (args.action === 'click' && typeof args.selector === 'string') {
        await browserService.click(args.selector, tabId);
        return { success: true, output: 'clicked' };
      }
      return { success: true, output: 'ok' };
    });
    const gated = new ToolExecutor({
      requestPermission: async (req) => {
        asked.push(req as unknown as Record<string, unknown>);
        return decisions.shift() ?? false;
      },
      workingDirectory: '/test/workspace',
    });

    try {
      // 1. Deny -> DOM unchanged, counter 0
      const denied = await gated.execute('browser_action', { action: 'click', selector: '#publish-btn', tabId }, {});
      expect(denied.success).toBe(false);
      expect(asked).toHaveLength(1);
      expect(await page.evaluate(() => ({
        count: (window as unknown as { __count: number }).__count,
        text: document.querySelector('#publish-btn')?.textContent,
      }))).toEqual({ count: 0, text: '确认发布' });

      // 2. Allow -> counter 1, DOM updated
      const allowed = await gated.execute('browser_action', { action: 'click', selector: '#publish-btn', tabId }, {});
      expect(allowed.success).toBe(true);
      expect(asked).toHaveLength(2);
      expect(await page.evaluate(() => ({
        count: (window as unknown as { __count: number }).__count,
        text: document.querySelector('#publish-btn')?.textContent,
      }))).toEqual({ count: 1, text: '模拟完成' });

      // Reset button text to click the same button again -> must ask again (no session-wide grant)
      await page.evaluate(() => {
        const btn = document.querySelector('#publish-btn');
        if (btn) btn.textContent = '确认发布';
      });
      const second = await gated.execute('browser_action', { action: 'click', selector: '#publish-btn', tabId }, {});
      expect(second.success).toBe(true);
      expect(asked).toHaveLength(3);
      expect(await page.evaluate(() => (window as unknown as { __count: number }).__count)).toBe(2);
    } finally {
      peekSpy.mockRestore();
    }
  });

  it('probe failure plus Submit text asks and logs the fallback cause', async () => {
    const result = await classify({
      action: 'click_text',
      text: 'Submit',
      tabId: 'missing-tab',
    });

    expect(result.decision).toBe('ask');
    expect(loggerState.warn).toHaveBeenCalledWith(
      'Browser click submit probe unavailable; applying argument heuristic',
      expect.objectContaining({
        action: 'click_text',
        cause: expect.stringContaining('Tab not found'),
        heuristicMatched: true,
      }),
    );
  });

  it('probe failure plus Next text stays approved and logs the fallback cause', async () => {
    const result = await classify({
      action: 'click_text',
      text: 'Next',
      tabId: 'missing-tab',
    });

    expect(result.decision).toBe('approve');
    expect(loggerState.warn).toHaveBeenCalledWith(
      'Browser click submit probe unavailable; applying argument heuristic',
      expect.objectContaining({
        action: 'click_text',
        cause: expect.stringContaining('Tab not found'),
        heuristicMatched: false,
      }),
    );
  });

  it('ToolExecutor probes the run-owned managed browser before dispatch', async () => {
    const identity = {
      conversationId: 'submit-probe-session',
      runId: 'submit-probe-run',
      turnId: 'submit-probe-turn',
      agentId: 'submit-probe-agent',
    };
    const runBrowser = getManagedBrowserProviderAdapter().getBrowserService(identity);
    await runBrowser.launch({
      mode: 'headless',
      profileMode: 'isolated',
      provider: 'playwright-bundled',
    });
    try {
      await runBrowser.newTab();
      const runPage = runBrowser.getActiveTab()?.page;
      if (!runPage) throw new Error('run-owned managed browser test tab did not launch');
      await runPage.setContent(`
        <form method="post" action="https://run-owned.example.test/register">
          <button id="run-owned-go">Go</button>
        </form>
      `);
      setSurfaceTool('Browser');

      const result = await executor.execute(
        'Browser',
        { action: 'click', selector: '#run-owned-go' },
        {
          sessionId: identity.conversationId,
          runId: identity.runId,
          turnId: identity.turnId,
          agentId: identity.agentId,
        },
      );

      expect(result.success).toBe(true);
      expect(permissionRequests).toHaveLength(1);
      expect(permissionRequests[0].tool).toBe('Browser');
      expect(permissionRequests[0].decisionTrace).toMatchObject({
        steps: expect.arrayContaining([expect.objectContaining({
          rule: 'browser_computer_consequence',
          result: 'ask',
        })]),
      });
    } finally {
      await runBrowser.close();
    }
  });

  it('submit ask has the same result shape as a catalog external_side_effect ask', async () => {
    await setPageContent(`
      <form method="post" action="/register"><button id="go">Go</button></form>
    `);
    const submit = await classify({ action: 'click', selector: '#go', tabId });
    const existing = await classify({ action: 'write_clipboard', clipboardText: 'value' });

    expect(submit.decision).toBe('ask');
    expect(Object.keys(submit).sort()).toEqual(Object.keys(existing).sort());
    expect(Object.keys(submit.hostReason ?? {}).sort()).toEqual(
      Object.keys(existing.hostReason ?? {}).sort(),
    );
    expect(Object.keys(submit.traceStep ?? {}).sort()).toEqual(
      Object.keys(existing.traceStep ?? {}).sort(),
    );
    expect(submit).toMatchObject({
      decision: 'ask',
      traceStep: { rule: 'browser_computer_consequence', result: 'ask' },
      hostReason: { metadata: { toolName: 'browser_action' } },
    });
  });
});

  it('default: a browser action without external side effects runs without approval', async () => {
    setSurfaceTool('browser_action');
    const result = await executor.execute('browser_action', { action: 'click', selector: '#details' }, {});
    expect(result.success).toBe(true);
    expect(permissionRequests).toHaveLength(0);
  });

  it('default: an external-side-effect browser action requests approval', async () => {
    setSurfaceTool('browser_action');
    const result = await executor.execute('browser_action', {
      action: 'upload_file',
      selector: '#attachment',
      uploadFilePath: '/tmp/report.pdf',
    }, {});
    expect(result.success).toBe(true);
    expect(permissionRequests).toHaveLength(1);
  });

  it('default: a high-risk browser action is denied without prompting or dispatching', async () => {
    setSurfaceTool('browser_action');
    const result = await executor.execute('browser_action', { action: 'clear_cookies' }, {});
    expect(result).toMatchObject({
      success: false,
      metadata: {
        code: 'BROWSER_COMPUTER_HIGH_RISK_BLOCKED',
        failureCode: AgentFailureCode.PermissionDenied,
        hostReason: { code: HostReasonCode.PermissionHighRiskActionBlocked },
      },
    });
    expect(result.error).toBe(
      'Denied: High-risk browser/computer action is blocked by policy: browser_action.clear_cookies',
    );
    expect(permissionRequests).toHaveLength(0);
    expect(resolverState.execute).not.toHaveBeenCalled();
  });

  it.each([
    { action: 'upload_file', uploadFilePath: '/tmp/report.pdf' },
    { action: 'write_clipboard', clipboardText: 'sensitive value' },
    { action: 'handle_dialog', dialogAction: 'accept', dialogPromptText: 'sensitive value' },
  ])('keeps existing upload/clipboard/dialog approval gates active: $action', async (params) => {
    setSurfaceTool('browser_action');
    expect((await executor.execute('browser_action', params, {})).success).toBe(true);
    expect(permissionRequests).toHaveLength(1);
  });

  it.each([
    { action: 'click', selector: '#details' },
    { action: 'navigate', url: 'http://127.0.0.1/' },
    { action: 'get_content' },
    { action: 'type', selector: '#q', text: 'hi' },
  ])('Browser tool: ordinary action runs without approval: $action', async (params) => {
    setSurfaceTool('Browser');
    expect((await executor.execute('Browser', params, {})).success).toBe(true);
    expect(permissionRequests).toHaveLength(0);
  });

  it.each([
    { action: 'upload_file', uploadFilePath: '/tmp/report.pdf' },
    { action: 'open', url: 'http://127.0.0.1/' },
  ])('Browser tool: external-side-effect action asks exactly once: $action', async (params) => {
    setSurfaceTool('Browser');
    expect((await executor.execute('Browser', params, {})).success).toBe(true);
    expect(permissionRequests).toHaveLength(1);
  });

  it('Browser tool: an unregistered action is denied by the catalog', async () => {
    setSurfaceTool('Browser');
    const result = await executor.execute('Browser', { action: 'frobnicate' }, {});
    expect(result.success).toBe(false);
    expect(result.error).toContain('not registered in the consequence catalog');
    expect(result.metadata).toMatchObject({
      hostReason: { code: HostReasonCode.PermissionUnregisteredActionBlocked },
    });
    expect(permissionRequests).toHaveLength(0);
    expect(resolverState.execute).not.toHaveBeenCalled();
  });

  it('Browser tool: a high-risk catalog entry stays denied', async () => {
    setSurfaceTool('Browser');
    const result = await executor.execute('Browser', { action: 'clear_cookies' }, {});
    expect(result.success).toBe(false);
    expect(result.metadata).toMatchObject({
      hostReason: { code: HostReasonCode.PermissionHighRiskActionBlocked },
    });
    expect(permissionRequests).toHaveLength(0);
  });

  it('covers stateful computer_use, Computer alias, and gui_agent at the same decision point', async () => {
    setSurfaceTool('computer_use');
    expect((await executor.execute('computer_use', { operation: 'observe' }, {})).success).toBe(true);
    expect(permissionRequests).toHaveLength(0);

    expect((await executor.execute('computer_use', { operation: 'act', stateId: 's1' }, {})).success).toBe(true);
    expect(permissionRequests).toHaveLength(1);

    setSurfaceTool('Computer');
    expect((await executor.execute('Computer', { action: 'screenshot' }, {})).success).toBe(true);
    expect(permissionRequests).toHaveLength(1);

    setSurfaceTool('gui_agent');
    expect((await executor.execute('gui_agent', { task: 'Open Settings' }, {})).success).toBe(true);
    expect(permissionRequests).toHaveLength(2);
  });

  it('fails closed when a surface action is absent from the catalog', async () => {
    setSurfaceTool('browser_action');
    const result = await executor.execute('browser_action', { action: 'future_action' }, {});
    expect(result.success).toBe(false);
    expect(result.error).toContain('not registered in the consequence catalog');
    expect(permissionRequests).toHaveLength(0);
  });

  it.each(['managed', 'relay'] as const)(
    'does not let skill pre-approval bypass hard denies for the %s engine',
    async (engine) => {
      setSurfaceTool('browser_action');

      const highRiskResult = await executor.execute(
        'browser_action',
        { action: 'clear_cookies', engine },
        { preApprovedTools: new Set(['browser_action']) },
      );
      expect(highRiskResult).toMatchObject({
        success: false,
        metadata: { code: 'BROWSER_COMPUTER_HIGH_RISK_BLOCKED' },
      });

      const unregisteredResult = await executor.execute(
        'browser_action',
        { action: 'future_action', engine },
        { preApprovedTools: new Set(['browser_action']) },
      );
      expect(unregisteredResult.success).toBe(false);
      expect(unregisteredResult.error).toContain('not registered in the consequence catalog');
      expect(permissionRequests).toHaveLength(0);
      expect(resolverState.execute).not.toHaveBeenCalled();
    },
  );

  it.each(['managed', 'relay'] as const)(
    'keeps skill pre-approval active for ordinary ask actions on the %s engine',
    async (engine) => {
      setSurfaceTool('browser_action');

      const result = await executor.execute(
        'browser_action',
        {
          action: 'upload_file',
          engine,
          selector: '#attachment',
          uploadFilePath: '/tmp/report.pdf',
        },
        { preApprovedTools: new Set(['browser_action']) },
      );

      expect(result.success).toBe(true);
      expect(permissionRequests).toHaveLength(0);
      expect(resolverState.execute).toHaveBeenCalledTimes(1);
    },
  );
});
