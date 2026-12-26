import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Page } from 'playwright';
import type { ToolDefinition } from '../../../src/shared/contract';
import type { ToolResolver } from '../../../src/host/tools/dispatch/toolResolver';

const resolverState = vi.hoisted(() => ({
  definition: undefined as ToolDefinition | undefined,
  execute: vi.fn<ToolResolver['execute']>(),
}));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => {
  const definitions = () => (resolverState.definition ? [resolverState.definition] : []);
  const resolver: ToolResolver = {
    list: () => definitions().map(({ name }) => name),
    listDefinitions: definitions,
    getDefinition: (name) => definitions().find((definition) => definition.name === name),
    has: (name) => definitions().some((definition) => definition.name === name),
    execute: resolverState.execute,
  };
  return { getToolResolver: () => resolver };
});

import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { browserPool } from '../../../src/host/services/infra/browserPool';
import { browserService } from '../../../src/host/services/infra/browserService';
import {
  browserRelayService,
  BrowserRelayProtocolError,
} from '../../../src/host/services/infra/browserRelayService';
import {
  getRelayBrowserProviderAdapter,
  type RelayBindingView,
} from '../../../src/host/services/surfaceExecution/RelayBrowserProviderAdapter';
import { getManagedBrowserProviderAdapter } from '../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter';
import { browserActionModule } from '../../../src/host/plugins/builtin/browserControl/browserAction';
import { browserModule } from '../../../src/host/plugins/builtin/browserControl/browser';
import { buildCanUseToolFromLegacy, buildProtocolContext } from '../../../src/host/tools/dispatch/shadowAdapter';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { browserActionTool } from '../../../src/host/tools/vision/browserAction';
import { BrowserTool } from '../../../src/host/tools/vision/BrowserTool';
import { HostReasonCode } from '../../../src/shared/contract';

type CapturedPermissionRequest = Parameters<
  NonNullable<ConstructorParameters<typeof ToolExecutor>[0]['requestPermission']>
>[0];

const MANAGED_SITE = 'managed-other.example.test';
const MANAGED_BUTTON = 'Managed Secret Submit';
const RELAY_SITE = 'chrome-user.example.test';
const RELAY_ORIGIN = `https://${RELAY_SITE}`;

const OWNER = {
  sessionId: 'relay-perm-conv',
  runId: 'relay-perm-run',
  agentId: 'relay-perm-agent',
};

function makeBinding(actionScopes: string[]): RelayBindingView {
  return {
    identity: {
      conversationId: OWNER.sessionId,
      runId: OWNER.runId,
      agentId: OWNER.agentId,
    },
    surfaceSessionId: 'surface-relay-session-1',
    hostLeaseId: 'host-lease-1',
    extensionLeaseId: 'ext-lease-1',
    target: {
      kind: 'browser',
      browserInstanceId: 'ext-instance-1',
      windowRef: 'agent-win-1',
      tabRef: 'tab-ref-1',
      origin: RELAY_ORIGIN,
      documentRevision: 'doc-rev-1',
    },
    providerGeneration: 'gen-1',
    predecessorStateId: 'state-1',
    lease: {
      version: 1,
      leaseId: 'host-lease-1',
      subject: {
        conversationId: OWNER.sessionId,
        sessionId: 'surface-relay-session-1',
        runId: OWNER.runId,
        agentId: OWNER.agentId,
      },
      browserInstanceId: 'ext-instance-1',
      tabRef: 'tab-ref-1',
      agentWindowRef: 'agent-win-1',
      originalPlacement: { windowRef: 'orig-win-1', index: 0, pinned: false },
      state: 'leased',
      domainScopes: [`origin:${RELAY_ORIGIN}`],
      actionScopes,
      returnPolicy: 'session_end_or_expiry',
      expiresAt: Date.now() + 60_000,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  };
}

describe('Relay browser click and Enter/Space approval through ToolExecutor', () => {
  let managedPage: Page;
  let managedTabId: string;
  const requests: CapturedPermissionRequest[] = [];
  let nextAllow = false;
  let executor: ToolExecutor;

  beforeAll(async () => {
    await browserService.launch({ mode: 'headless', profileMode: 'isolated', provider: 'playwright-bundled' });
    managedTabId = await browserService.newTab();
    const activeTab = browserService.getActiveTab();
    if (!activeTab) throw new Error('Managed browser tab did not launch');
    managedPage = activeTab.page;
    await managedPage.route(/https:\/\/managed-other\.example\.test\//u, (route) => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><meta charset="utf-8"><form method="post" action="/managed-submit"><input id="m-input"><button id="m-btn" type="submit">${MANAGED_BUTTON}</button></form>`,
    }));
  });

  afterAll(async () => {
    await browserService.close();
  });

  beforeEach(async () => {
    resetPermissionModeManager();
    vi.restoreAllMocks();
    requests.length = 0;
    nextAllow = false;
    resolverState.definition = browserActionTool;
    resolverState.execute.mockReset().mockResolvedValue({ success: true, output: 'executed' });
    await managedPage.goto(`https://${MANAGED_SITE}/page`);
    await managedPage.focus('#m-input');
    vi.spyOn(browserPool, 'peek').mockReturnValue(browserService);
    executor = new ToolExecutor({
      workingDirectory: '/test/workspace',
      requestPermission: async (req) => {
        requests.push(req);
        return nextAllow;
      },
    });
  });

  function stubRelayState(opts: {
    connected?: boolean;
    supportsInspect?: boolean;
    actionScopes?: string[];
    inspectImpl?: (input: { action: string; params: Record<string, unknown> }) => Promise<unknown>;
  }) {
    const connected = opts.connected ?? true;
    const supportsInspect = opts.supportsInspect ?? true;
    const actionScopes = opts.actionScopes ?? ['click', 'click_text', 'press_key', 'get_dom_snapshot'];
    const binding = makeBinding(actionScopes);
    vi.spyOn(browserRelayService, 'getState').mockReturnValue({
      enabled: true,
      status: connected ? 'connected' : 'listening',
      requiresExplicitAuthorization: true,
      reason: null,
      port: 23001,
      authToken: null,
      tokenHint: 'test',
      extensionPath: null,
      connectedTabCount: connected ? 1 : 0,
      attachedTabCount: connected ? 1 : 0,
      lastConnectedAtMs: Date.now(),
      lastError: null,
    });
    vi.spyOn(browserRelayService, 'supportsTargetInspect').mockReturnValue(supportsInspect);
    const adapter = getRelayBrowserProviderAdapter();
    vi.spyOn(adapter, 'hasReadyLease').mockReturnValue(connected);
    vi.spyOn(adapter, 'getBinding').mockReturnValue(connected ? binding : null);
    const inspectSpy = vi.spyOn(adapter, 'inspectTargetForApproval').mockImplementation(async (input) => {
      if (!actionScopes.includes(input.action)) {
        throw new BrowserRelayProtocolError({
          code: 'RELAY_ACTION_NOT_ALLOWED',
          message: `Relay lease does not cover ${input.action}`,
          retryable: false,
          delivery: 'not_attempted',
        });
      }
      if (opts.inspectImpl) return await opts.inspectImpl(input);
      return { status: 'unknown', cause: 'no stub' };
    });
    return { binding, inspectSpy };
  }

  function assertNoManagedLeak(request: CapturedPermissionRequest) {
    const serialized = JSON.stringify(request);
    expect(serialized).not.toContain(MANAGED_SITE);
    expect(serialized).not.toContain(MANAGED_BUTTON);
  }

  function previewDiff(request: CapturedPermissionRequest): string | undefined {
    const preview = request.details.preview;
    return preview && typeof preview === 'object' && 'diff' in preview && typeof preview.diff === 'string'
      ? preview.diff
      : undefined;
  }

  it.each([
    { label: 'old extension (click)', supportsInspect: false, action: { action: 'click', engine: 'relay', targetRef: { ref: 'node_1', tabRef: 'tab-ref-1', documentRevision: 'doc-rev-1' } }, expectedCause: 'old_extension' },
    { label: 'old extension (Enter)', supportsInspect: false, action: { action: 'press_key', engine: 'relay', key: 'Enter' }, expectedCause: 'old_extension' },
    { label: 'old extension (Space)', supportsInspect: false, action: { action: 'press_key', engine: 'relay', key: 'Space' }, expectedCause: 'old_extension' },
    { label: 'timed-out inspect (click)', supportsInspect: true, timeout: true, action: { action: 'click', engine: 'relay', selector: '#any' }, expectedCause: 'timeout' },
    { label: 'timed-out inspect (Enter)', supportsInspect: true, timeout: true, action: { action: 'press_key', engine: 'relay', key: 'Enter' }, expectedCause: 'timeout' },
    { label: 'unreadable target (click)', supportsInspect: true, unreadable: true, action: { action: 'click', engine: 'relay', selector: '#missing' }, expectedCause: 'unreadable' },
    { label: 'unreadable target (click_text)', supportsInspect: true, unreadable: true, action: { action: 'click_text', engine: 'relay', text: 'Next' }, expectedCause: 'unreadable' },
    { label: 'unreadable target (Enter)', supportsInspect: true, unreadable: true, action: { action: 'press_key', engine: 'relay', key: 'Enter' }, expectedCause: 'unreadable' },
    { label: 'unreadable target (omitted engine, desktop intent)', supportsInspect: true, unreadable: true, desktop: true, action: { action: 'press_key', key: 'Enter' }, expectedCause: 'unreadable' },
  ])('⑤ asks fail-closed without reading Neo managed page: $label', async (tc) => {
    const managedProbeSpy = vi.spyOn(browserService, 'probeSubmitClick');
    stubRelayState({
      supportsInspect: tc.supportsInspect,
      inspectImpl: async () => {
        if (tc.timeout) {
          throw new BrowserRelayProtocolError({
            code: 'RELAY_OPERATION_TIMEOUT',
            message: 'Browser relay command timed out: input.inspect_target',
            retryable: true,
            delivery: 'not_attempted',
          });
        }
        return { status: 'unknown', cause: 'frame cannot be read' };
      },
    });

    const result = await executor.execute('browser_action', tc.action, {
      ...OWNER,
      sourceMessageId: `msg-${tc.label}`,
      ...(tc.desktop ? { executionIntent: { browserSessionMode: 'desktop' } } : {}),
    });

    expect(result.success).toBe(false);
    expect(resolverState.execute).not.toHaveBeenCalled();
    expect(managedProbeSpy).not.toHaveBeenCalled();
    expect(requests).toHaveLength(1);
    const step = requests[0].decisionTrace?.steps.find((s) => s.rule === 'browser_computer_consequence');
    expect(step?.reason).toMatchObject({
      code: HostReasonCode.PermissionBrowserRelayTargetUnknownConfirmationRequired,
      metadata: { cause: tc.expectedCause },
    });
    assertNoManagedLeak(requests[0]);
  });

  it('⑥ checks explicit relay and omitted-engine desktop intent against the real relay target, and honors a click-only lease', async () => {
    const managedProbeSpy = vi.spyOn(browserService, 'probeSubmitClick');
    const { inspectSpy } = stubRelayState({
      actionScopes: ['click'],
      inspectImpl: async ({ params }) => {
        if (params.selector === '#next') {
          return {
            status: 'known',
            isSubmit: false,
            method: null,
            actionCrossOrigin: false,
            targetHost: null,
            pageHost: RELAY_SITE,
            controlLabel: '下一页',
            visibleText: '下一页',
            controlKind: 'script_button',
            isNonSubmittingControl: false,
          };
        }
        return {
          status: 'known',
          isSubmit: false,
          method: null,
          actionCrossOrigin: false,
          targetHost: null,
          pageHost: RELAY_SITE,
          controlLabel: '确认发布',
          visibleText: '确认发布',
          controlKind: 'script_button',
          isNonSubmittingControl: false,
        };
      },
    });

    // Click pagination under click-only lease: approved with 0 cards
    const pageRes = await executor.execute('browser_action', {
      action: 'click',
      engine: 'relay',
      selector: '#next',
    }, { ...OWNER, sourceMessageId: 'msg-page' });
    expect(pageRes.success).toBe(true);
    expect(requests).toHaveLength(0);
    expect(inspectSpy).toHaveBeenCalledTimes(1);

    // Omitted engine with desktop intent on 确认发布: asks naming relay site and button
    const omittedRes = await executor.execute('browser_action', {
      action: 'click',
      selector: '#publish',
    }, { ...OWNER, sourceMessageId: 'msg-omitted', executionIntent: { browserSessionMode: 'desktop' } });
    expect(omittedRes.success).toBe(false);
    expect(requests).toHaveLength(1);
    expect(previewDiff(requests[0])).toContain('确认发布');
    expect(requests[0].decisionTrace?.steps.find((s) => s.rule === 'browser_computer_consequence')?.reason).toMatchObject({
      code: HostReasonCode.PermissionBrowserSubmitClickConfirmationRequired,
      metadata: { site: RELAY_SITE },
    });
    assertNoManagedLeak(requests[0]);

    // Enter under a click-only lease cannot inspect under press_key -> fails closed to ask
    const enterRes = await executor.execute('browser_action', {
      action: 'press_key',
      engine: 'relay',
      key: 'Enter',
    }, { ...OWNER, sourceMessageId: 'msg-enter-click-only' });
    expect(enterRes.success).toBe(false);
    expect(requests).toHaveLength(2);
    expect(requests[1].decisionTrace?.steps.find((s) => s.rule === 'browser_computer_consequence')?.reason).toMatchObject({
      code: HostReasonCode.PermissionBrowserRelayTargetUnknownConfirmationRequired,
      metadata: { cause: 'unreadable' },
    });
    expect(managedProbeSpy).not.toHaveBeenCalled();
  });

  const FB_6199_ASK_LABELS = ['Confirm order', 'Buy now', '立即购买', '确认收货', 'Resend'] as const;
  const CARD_FREE_LABELS = [
    'Purchase history',
    'My purchase history',
    'View purchase',
    '购买记录',
    '我的购买记录',
    '购买记录查询',
    '已购买',
    '购买中',
    '购买失败',
    '购买须知',
  ] as const;

  it('⑥ asks on all five FB-6199 labels and stays card-free on noun/state names in BOTH managed and relay browsers', async () => {
    // 1. Relay browser
    stubRelayState({
      inspectImpl: async ({ params }) => ({
        status: 'known',
        isSubmit: false,
        method: null,
        actionCrossOrigin: false,
        targetHost: null,
        pageHost: RELAY_SITE,
        controlLabel: String(params.selector),
        visibleText: String(params.selector),
        controlKind: 'script_button',
        isNonSubmittingControl: false,
      }),
    });

    for (const label of FB_6199_ASK_LABELS) {
      requests.length = 0;
      const res = await executor.execute('browser_action', {
        action: 'click',
        engine: 'relay',
        selector: label,
      }, { ...OWNER, sourceMessageId: `relay-ask-${label}` });
      expect(res.success, `relay ask: ${label}`).toBe(false);
      expect(requests, `relay card shown: ${label}`).toHaveLength(1);
      expect(previewDiff(requests[0]), `relay card label: ${label}`).toContain(label);
    }

    for (const label of CARD_FREE_LABELS) {
      requests.length = 0;
      const res = await executor.execute('browser_action', {
        action: 'click',
        engine: 'relay',
        selector: label,
      }, { ...OWNER, sourceMessageId: `relay-free-${label}` });
      expect(res.success, `relay card-free: ${label}`).toBe(true);
      expect(requests, `relay 0 cards: ${label}`).toHaveLength(0);
    }

    // 2. Managed browser (real Playwright page)
    for (const label of FB_6199_ASK_LABELS) {
      requests.length = 0;
      await managedPage.setContent(`<!doctype html><button id="btn" type="button">${label}</button>`);
      const res = await executor.execute('browser_action', {
        action: 'click',
        engine: 'managed',
        selector: '#btn',
        tabId: managedTabId,
      }, { ...OWNER, sourceMessageId: `managed-ask-${label}` });
      expect(res.success, `managed ask: ${label}`).toBe(false);
      expect(requests, `managed card shown: ${label}`).toHaveLength(1);
      expect(previewDiff(requests[0]), `managed card label: ${label}`).toContain(label);
    }

    for (const label of CARD_FREE_LABELS) {
      requests.length = 0;
      await managedPage.setContent(`<!doctype html><button id="btn" type="button">${label}</button>`);
      const res = await executor.execute('browser_action', {
        action: 'click',
        engine: 'managed',
        selector: '#btn',
        tabId: managedTabId,
      }, { ...OWNER, sourceMessageId: `managed-free-${label}` });
      expect(res.success, `managed card-free: ${label}`).toBe(true);
      expect(requests, `managed 0 cards: ${label}`).toHaveLength(0);
    }
  });

  it('⑥ deny blocks execution, allow executes once, and the next submit asks again for both explicit relay and omitted-engine Enter/click', async () => {
    const managedProbeSpy = vi.spyOn(browserService, 'probeSubmitClick');
    stubRelayState({
      inspectImpl: async ({ action }) => (
        action === 'press_key'
          ? {
              status: 'known',
              isSubmit: true,
              method: 'POST',
              actionCrossOrigin: false,
              targetHost: RELAY_SITE,
              pageHost: RELAY_SITE,
              controlLabel: '提交报名',
              visibleText: '提交报名',
              controlKind: 'native_submit',
              isNonSubmittingControl: false,
            }
          : {
              status: 'known',
              isSubmit: false,
              method: null,
              actionCrossOrigin: false,
              targetHost: null,
              pageHost: RELAY_SITE,
              controlLabel: '确认发布',
              visibleText: '确认发布',
              controlKind: 'script_button',
              isNonSubmittingControl: false,
            }
      ),
    });

    // 1. Explicit relay click: deny -> 0 executions, allow -> 1 execution, next -> asks again
    nextAllow = false;
    const clickDenied = await executor.execute('browser_action', {
      action: 'click',
      engine: 'relay',
      targetRef: { ref: 'node_publish', tabRef: 'tab-ref-1', documentRevision: 'doc-rev-1' },
    }, { ...OWNER, sourceMessageId: 'msg-click-deny' });
    expect(clickDenied.success).toBe(false);
    expect(resolverState.execute).toHaveBeenCalledTimes(0);
    expect(requests).toHaveLength(1);
    expect(previewDiff(requests[0])).toContain('确认发布');
    assertNoManagedLeak(requests[0]);

    nextAllow = true;
    const clickAllowed = await executor.execute('browser_action', {
      action: 'click',
      engine: 'relay',
      targetRef: { ref: 'node_publish', tabRef: 'tab-ref-1', documentRevision: 'doc-rev-1' },
    }, { ...OWNER, sourceMessageId: 'msg-click-allow' });
    expect(clickAllowed.success).toBe(true);
    expect(resolverState.execute).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);

    nextAllow = false;
    const clickAgain = await executor.execute('browser_action', {
      action: 'click',
      engine: 'relay',
      targetRef: { ref: 'node_publish', tabRef: 'tab-ref-1', documentRevision: 'doc-rev-1' },
    }, { ...OWNER, sourceMessageId: 'msg-click-again' });
    expect(clickAgain.success).toBe(false);
    expect(resolverState.execute).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(3);

    // 2. Omitted-engine Enter routed via desktop intent: deny -> 0, allow -> 1, next -> asks again
    resolverState.execute.mockClear();
    requests.length = 0;

    nextAllow = false;
    const enterDenied = await executor.execute('browser_action', {
      action: 'press_key',
      key: 'Enter',
    }, { ...OWNER, sourceMessageId: 'msg-enter-deny', executionIntent: { browserSessionMode: 'desktop' } });
    expect(enterDenied.success).toBe(false);
    expect(resolverState.execute).toHaveBeenCalledTimes(0);
    expect(requests).toHaveLength(1);
    expect(previewDiff(requests[0])).toContain('提交报名');
    expect(requests[0].decisionTrace?.steps.find((s) => s.rule === 'browser_computer_consequence')?.reason).toMatchObject({
      code: HostReasonCode.PermissionBrowserKeySubmitConfirmationRequired,
      metadata: { site: RELAY_SITE, method: 'POST', crossOrigin: false },
    });
    assertNoManagedLeak(requests[0]);

    nextAllow = true;
    const enterAllowed = await executor.execute('browser_action', {
      action: 'press_key',
      key: 'Enter',
    }, { ...OWNER, sourceMessageId: 'msg-enter-allow', executionIntent: { browserSessionMode: 'desktop' } });
    expect(enterAllowed.success).toBe(true);
    expect(resolverState.execute).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);

    nextAllow = false;
    const enterAgain = await executor.execute('browser_action', {
      action: 'press_key',
      key: 'Enter',
    }, { ...OWNER, sourceMessageId: 'msg-enter-again', executionIntent: { browserSessionMode: 'desktop' } });
    expect(enterAgain.success).toBe(false);
    expect(resolverState.execute).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(3);
    expect(managedProbeSpy).not.toHaveBeenCalled();
  });

  it('④ raises 0 cards in relay for paging, expanding, searching, and read-only viewing', async () => {
    const managedProbeSpy = vi.spyOn(browserService, 'probeSubmitClick');
    stubRelayState({
      actionScopes: ['click', 'click_text', 'press_key', 'get_content', 'get_dom_snapshot'],
      inspectImpl: async ({ action, params }) => {
        if (action === 'press_key' || params.selector === '#search-btn') {
          return {
            status: 'known',
            isSubmit: true,
            method: 'GET',
            actionCrossOrigin: false,
            targetHost: RELAY_SITE,
            pageHost: RELAY_SITE,
            controlLabel: '搜索',
            visibleText: '搜索',
            controlKind: 'native_submit',
            isNonSubmittingControl: true,
          };
        }
        if (params.selector === '#expand') {
          return {
            status: 'known',
            isSubmit: false,
            method: null,
            actionCrossOrigin: false,
            targetHost: null,
            pageHost: RELAY_SITE,
            controlLabel: '展开详情',
            visibleText: '展开详情',
            controlKind: 'excluded',
            isNonSubmittingControl: true,
          };
        }
        return {
          status: 'known',
          isSubmit: false,
          method: null,
          actionCrossOrigin: false,
          targetHost: null,
          pageHost: RELAY_SITE,
          controlLabel: '下一页',
          visibleText: '下一页',
          controlKind: 'script_button',
          isNonSubmittingControl: false,
        };
      },
    });

    const cases = [
      { action: 'click', engine: 'relay', selector: '#next' },
      { action: 'click', engine: 'relay', selector: '#expand' },
      { action: 'click', engine: 'relay', selector: '#search-btn' },
      { action: 'press_key', engine: 'relay', key: 'Enter' },
      { action: 'get_content', engine: 'relay' },
      { action: 'get_dom_snapshot', engine: 'relay' },
    ];
    for (const [index, actionParams] of cases.entries()) {
      const res = await executor.execute('browser_action', actionParams, {
        ...OWNER,
        sourceMessageId: `msg-nocard-${index}`,
      });
      expect(res.success, `no-card case ${index}: ${JSON.stringify(actionParams)}`).toBe(true);
    }
    expect(requests).toHaveLength(0);
    expect(managedProbeSpy).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'enter', key: 'enter', expectedInput: 'enter' as const, expectedLabel: '提交报名' },
    { label: 'ENTER', key: 'ENTER', expectedInput: 'enter' as const, expectedLabel: '提交报名' },
    { label: 'shift+Enter', key: 'shift+Enter', expectedInput: 'enter' as const, expectedLabel: '提交报名' },
    { label: 'Shift + Enter', key: 'Shift + Enter', expectedInput: 'enter' as const, expectedLabel: '提交报名' },
    { label: 'Enter (trailing space)', key: 'Enter ', expectedInput: 'enter' as const, expectedLabel: '提交报名' },
    { label: 'space', key: 'space', expectedInput: 'space' as const, expectedLabel: '确认发布' },
  ])('⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: $label', async (tc) => {
    const managedProbeSpy = vi.spyOn(browserService, 'probeSubmitClick');
    const { inspectSpy } = stubRelayState({
      inspectImpl: async ({ params }) => (
        params.input === 'space'
          ? {
              status: 'known',
              isSubmit: false,
              method: null,
              actionCrossOrigin: false,
              targetHost: null,
              pageHost: RELAY_SITE,
              controlLabel: '确认发布',
              visibleText: '确认发布',
              controlKind: 'script_button',
              isNonSubmittingControl: false,
            }
          : {
              status: 'known',
              isSubmit: true,
              method: 'POST',
              actionCrossOrigin: false,
              targetHost: RELAY_SITE,
              pageHost: RELAY_SITE,
              controlLabel: '提交报名',
              visibleText: '提交报名',
              controlKind: 'native_submit',
              isNonSubmittingControl: false,
            }
      ),
    });

    const modes = [
      { name: 'explicit relay', engine: 'relay' as const, desktop: false },
      { name: 'omitted engine', engine: undefined, desktop: true },
    ] as const;

    for (const mode of modes) {
      resolverState.execute.mockClear();
      inspectSpy.mockClear();
      requests.length = 0;

      const actionParams: Record<string, unknown> = {
        action: 'press_key',
        key: tc.key,
        ...(mode.engine ? { engine: mode.engine } : {}),
      };
      const execContext = {
        ...OWNER,
        sourceMessageId: `msg-key-${mode.name}-${tc.label}`,
        ...(mode.desktop ? { executionIntent: { browserSessionMode: 'desktop' as const } } : {}),
      };

      nextAllow = false;
      const denied = await executor.execute('browser_action', actionParams, execContext);
      expect(denied.success, `${mode.name} deny (${JSON.stringify(tc.key)})`).toBe(false);
      expect(resolverState.execute, `${mode.name} deny exec count (${JSON.stringify(tc.key)})`).toHaveBeenCalledTimes(0);
      expect(requests, `${mode.name} deny card shown (${JSON.stringify(tc.key)})`).toHaveLength(1);
      expect(previewDiff(requests[0]), `${mode.name} card label (${JSON.stringify(tc.key)})`).toContain(tc.expectedLabel);
      expect(inspectSpy).toHaveBeenLastCalledWith(expect.objectContaining({
        action: 'press_key',
        params: { input: tc.expectedInput },
      }));
      assertNoManagedLeak(requests[0]);

      nextAllow = true;
      const allowed = await executor.execute('browser_action', actionParams, {
        ...execContext,
        sourceMessageId: `msg-key-allow-${mode.name}-${tc.label}`,
      });
      expect(allowed.success, `${mode.name} allow (${JSON.stringify(tc.key)})`).toBe(true);
      expect(resolverState.execute, `${mode.name} allow exec count (${JSON.stringify(tc.key)})`).toHaveBeenCalledTimes(1);
      expect(requests, `${mode.name} allow card shown (${JSON.stringify(tc.key)})`).toHaveLength(2);
    }

    expect(managedProbeSpy).not.toHaveBeenCalled();
  });

  it('⑥ keeps non-activating Ctrl/Alt/Meta + Enter/Space chords card-free in relay', async () => {
    const managedProbeSpy = vi.spyOn(browserService, 'probeSubmitClick');
    stubRelayState({});
    for (const nonActivatingKey of ['Control+Enter', 'ctrl + enter', 'Alt+Enter', 'option+enter', 'cmd+enter', 'Meta+Space']) {
      const res = await executor.execute('browser_action', {
        action: 'press_key',
        engine: 'relay',
        key: nonActivatingKey,
      }, { ...OWNER, sourceMessageId: `msg-non-activating-${nonActivatingKey}` });
      expect(res.success, `non-activating ${nonActivatingKey}`).toBe(true);
    }
    expect(requests).toHaveLength(0);
    expect(managedProbeSpy).not.toHaveBeenCalled();
  });

  // The approval check and the dispatcher each resolve the engine. These run the real tool body behind
  // the executor, so a lease that lapses between the two shows up as a POST from Neo's own page.
  describe('when the browser changes between the check and the click', () => {
    const LEASED_BUTTON = {
      status: 'known',
      isSubmit: false,
      method: null,
      actionCrossOrigin: false,
      targetHost: null,
      pageHost: RELAY_SITE,
      controlKind: 'script_button',
      isNonSubmittingControl: false,
    };
    const relayMethods: string[] = [];
    let managedPosts: string[] = [];
    let beforeToolBody: () => void = () => {};
    const onManagedRequest = (request: { method(): string; url(): string }) => {
      if (request.method() === 'POST') managedPosts.push(request.url());
    };

    beforeEach(() => {
      relayMethods.length = 0;
      managedPosts = [];
      beforeToolBody = () => {};
      managedPage.off('request', onManagedRequest);
      managedPage.on('request', onManagedRequest);
      const managedAdapter = getManagedBrowserProviderAdapter();
      vi.spyOn(managedAdapter, 'getBrowserService').mockReturnValue(browserService);
      vi.spyOn(managedAdapter, 'execute').mockImplementation(async (input) => (
        await input.executeProvider(new AbortController().signal, browserService)
      ));
      vi.spyOn(getRelayBrowserProviderAdapter(), 'execute').mockImplementation(async (input) => {
        relayMethods.push(input.action);
        return { success: true, output: `relay ${input.action}` };
      });
      resolverState.execute.mockImplementation(async (name, args, ctx) => {
        beforeToolBody();
        const module = name === 'Browser' ? browserModule : browserActionModule;
        const protocolContext = buildProtocolContext({
          runId: ctx.runId,
          sessionId: ctx.sessionId,
          workingDirectory: ctx.workingDirectory,
          legacyCtx: ctx,
        });
        const handler = await module.createHandler();
        const result = await handler.execute(args, protocolContext, buildCanUseToolFromLegacy(ctx, name));
        return result.ok
          ? { success: true, output: String(result.output), metadata: result.meta }
          : { success: false, error: result.error, metadata: result.meta };
      });
    });

    function loseLease() {
      const adapter = getRelayBrowserProviderAdapter();
      vi.mocked(adapter.hasReadyLease).mockReturnValue(false);
      vi.mocked(adapter.getBinding).mockReturnValue(null);
    }

    const DESKTOP = { ...OWNER, currentToolCallId: 'relay-perm-call', executionIntent: { browserSessionMode: 'desktop' as const } };

    it.each([
      { tool: 'browser_action', label: '下一页', cards: 0 },
      { tool: 'browser_action', label: '确认发布', cards: 1 },
      { tool: 'Browser', label: '下一页', cards: 0 },
    ])('does not reuse a relay approval on the managed page: $tool, $label', async ({ tool, label, cards }) => {
      resolverState.definition = tool === 'Browser' ? BrowserTool : browserActionTool;
      stubRelayState({ inspectImpl: async () => ({ ...LEASED_BUTTON, controlLabel: label, visibleText: label }) });
      nextAllow = true;
      beforeToolBody = loseLease;

      const result = await executor.execute(tool, { action: 'click', selector: '#m-btn' }, {
        ...DESKTOP, sourceMessageId: `msg-lapse-${tool}-${label}`,
      });

      expect(requests).toHaveLength(cards);
      await managedPage.waitForTimeout(200);
      expect(managedPosts).toEqual([]);
      expect(relayMethods).toEqual([]);
      expect(result.success).toBe(false);
      expect(result.metadata).toMatchObject({ code: 'SURFACE_STATE_STALE' });

      // Sent again, the click is judged on the managed page and its own submit button asks.
      beforeToolBody = () => {};
      nextAllow = false;
      const again = await executor.execute(tool, { action: 'click', selector: '#m-btn' }, {
        ...DESKTOP, sourceMessageId: `msg-lapse-again-${tool}-${label}`,
      });
      expect(again.success).toBe(false);
      expect(requests).toHaveLength(cards + 1);
      expect(previewDiff(requests[cards])).toContain(MANAGED_BUTTON);
      expect(managedPosts).toEqual([]);
    });

    it('does not reuse an approval on another lent tab', async () => {
      const { binding } = stubRelayState({
        inspectImpl: async () => ({ ...LEASED_BUTTON, controlLabel: '确认发布', visibleText: '确认发布' }),
      });
      nextAllow = true;
      beforeToolBody = () => {
        vi.mocked(getRelayBrowserProviderAdapter().getBinding).mockReturnValue({
          ...binding, hostLeaseId: 'host-lease-2', target: { ...binding.target, tabRef: 'tab-ref-2' },
        });
      };

      const result = await executor.execute('browser_action', { action: 'click', engine: 'relay', selector: '#publish' }, {
        ...OWNER, currentToolCallId: 'relay-perm-call', sourceMessageId: 'msg-other-tab',
      });

      expect(requests).toHaveLength(1);
      expect(relayMethods).toEqual([]);
      expect(result.success).toBe(false);
      expect(result.metadata).toMatchObject({ code: 'SURFACE_STATE_STALE' });
    });

    it('does not move a managed approval onto a tab lent after the check', async () => {
      stubRelayState({ connected: false });
      nextAllow = true;
      beforeToolBody = () => { stubRelayState({}); };

      const result = await executor.execute('browser_action', { action: 'click', selector: '#m-btn' }, {
        ...DESKTOP, sourceMessageId: 'msg-lent-late',
      });

      expect(requests).toHaveLength(1);
      expect(previewDiff(requests[0])).toContain(MANAGED_BUTTON);
      expect(relayMethods).toEqual([]);
      expect(managedPosts).toEqual([]);
      expect(result.metadata).toMatchObject({ code: 'SURFACE_STATE_STALE' });
    });

    it('still runs once where it was approved when nothing changed', async () => {
      stubRelayState({ inspectImpl: async () => ({ ...LEASED_BUTTON, controlLabel: '确认发布', visibleText: '确认发布' }) });
      nextAllow = true;

      const relayed = await executor.execute('browser_action', { action: 'click', selector: '#publish' }, {
        ...DESKTOP, sourceMessageId: 'msg-same-relay',
      });
      expect(relayed.success, relayed.error).toBe(true);
      expect(relayMethods).toEqual(['click']);
      expect(managedPosts).toEqual([]);

      const managed = await executor.execute('browser_action', { action: 'click', engine: 'managed', selector: '#m-btn' }, {
        ...DESKTOP, sourceMessageId: 'msg-same-managed',
      });
      expect(managed.success, managed.error).toBe(true);
      await expect.poll(() => managedPosts.length).toBe(1);
      expect(relayMethods).toEqual(['click']);
      expect(requests).toHaveLength(2);
    });
  });
});
