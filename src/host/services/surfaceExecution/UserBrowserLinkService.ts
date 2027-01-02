import { DemoRuns } from './demoRuns';
import type { DemoAction } from '../../../shared/contract/demoObservation';
import type { DemoTrial } from '../../../shared/contract/demoDraft';
import { trialPendingDemo } from '../skills/skillDraftQueue';
import { replayDemo } from './demoTrial';
import { DemoObservations } from './demoObservation';
import { randomUUID } from 'node:crypto';
import type { SurfaceConversationSnapshotV1 } from '../../../shared/contract/surfaceExecution';
import { SURFACE_USER_BROWSER_AGENT_ID } from '../../../shared/contract/surfaceExecution';
import type {
  BrowserAreaInspectionResult,
  BrowserInspectedElement,
  BrowserInspectedElementRect,
  BrowserStylePreviewPatch,
  BrowserStylePreviewResult,
  ManagedBrowserSessionState,
} from '../../../shared/contract/desktop';
import {
  validateUserBrowserInputPayload,
  type UserBrowserInputPayload,
} from '../../../shared/utils/userBrowserInputPayload';
import { getApplicationRunRegistry } from '../../app/applicationRunRegistry';
import type { RunHandle } from '../../runtime/runContext';
import type { RunRegistry } from '../../runtime/runRegistry';
import { dispatchUserBrowserInputOnPage } from '../infra/browser/userBrowserInputDispatch';
import { browserPool } from '../infra/browserPool';
import type { BrowserService } from '../infra/browserService';
import { createLogger } from '../infra/logger';
import {
  getManagedBrowserProviderAdapter,
  type ManagedBrowserProviderAdapter,
} from './ManagedBrowserProviderAdapter';
import {
  getKeptBrowserRegistry,
  type KeptBrowserRegistry,
  type KeptResultPageSnapshot,
} from './keptBrowserRegistry';
import { waitForPanelBindingSetup } from './managedBrowserWindowLifecycle';
import {
  getSurfaceExecutionRuntime,
  type SurfaceExecutionRuntime,
  type SurfaceRuntimeIdentityV1,
} from './SurfaceExecutionRuntime';


const logger = createLogger('UserBrowserLinkService');

interface UserBrowserRun {
  browser?: BrowserService;
  inputTail: Promise<void>;
  handle: RunHandle;
  identity: SurfaceRuntimeIdentityV1;
}

export interface OpenUserBrowserLinkInput {
  conversationId: string;
  url: string;
  workspace: string;
}

export type UserBrowserHistoryAction = 'back' | 'forward' | 'reload';

export interface ControlUserBrowserHistoryInput {
  conversationId: string;
  workspace: string;
  action: UserBrowserHistoryAction;
}

export interface DispatchUserBrowserInputInput {
  conversationId: string;
  workspace: string;
  /** 原始 payload；服务端再走白名单校验，禁止任意 CDP 直通 */
  input: unknown;
}

export interface SetUserBrowserViewportInput {
  conversationId: string;
  workspace: string;
  width: number;
  height: number;
}

export interface UserBrowserLinkResult {
  conversationId: string;
  runId: string;
  surfaceSessionId: string;
  snapshot: SurfaceConversationSnapshotV1;
}

/** adopt 入参：认领本会话的 kept 结果页（不导航）。 */
export interface AdoptKeptResultPageInput {
  conversationId: string;
  workspace: string;
}

type UserBrowserTabAction = 'new' | 'switch' | 'close';

interface ControlUserBrowserTabInput {
  conversationId: string;
  workspace: string;
  action: UserBrowserTabAction;
  tabId?: string;
  url?: string;
}

interface ControlUserBrowserTabResult {
  snapshot: SurfaceConversationSnapshotV1;
  managedSession: ManagedBrowserSessionState;
}

type InspectBrowserElementInput =
  | {
    conversationId: string;
    workspace: string;
    mode: 'point';
    x: number;
    y: number;
  }
  | {
    conversationId: string;
    workspace: string;
    mode: 'rect';
    rect: BrowserInspectedElementRect;
  };

type InspectBrowserElementResult =
  | { mode: 'point'; element: BrowserInspectedElement | null }
  | { mode: 'rect'; area: BrowserAreaInspectionResult };

type ApplyBrowserStylePreviewInput =
  | {
    conversationId: string;
    workspace: string;
    action: 'apply';
    selector: string;
    patch: BrowserStylePreviewPatch;
  }
  | {
    conversationId: string;
    workspace: string;
    action: 'clear';
    selector?: string;
  };

type ApplyBrowserStylePreviewResult =
  | { action: 'apply'; result: BrowserStylePreviewResult }
  | { action: 'clear'; cleared: boolean };

type UserBrowserRuntime = Pick<SurfaceExecutionRuntime, 'endRun' | 'snapshotConversation'>;
type UserBrowserAdapter = Pick<ManagedBrowserProviderAdapter, 'execute'>;

function requireHttpUrl(value: string): string {
  const parsed = new URL(value);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('User browser links only accept http(s) URLs.');
  }
  return parsed.href;
}

function browserActionForInput(payload: UserBrowserInputPayload): string {
  switch (payload.kind) {
    case 'click':
      return 'click';
    case 'wheel':
      return 'scroll';
    case 'key':
      return 'press_key';
    case 'insertText':
      return 'type';
    case 'drag':
      return 'drag';
    default: {
      const _exhaustive: never = payload;
      throw new Error(`Unsupported input kind: ${JSON.stringify(_exhaustive)}`);
    }
  }
}

function noteUserActivity(browserService: BrowserService): void {
  browserService.noteUserActivity();
  browserPool.touch(browserService);
}

export class UserBrowserLinkService {
  private readonly demos = new DemoObservations();

  private readonly formal = new DemoRuns();

  demoStartUrl(id: string) {
    return this.runs.get(id)?.browser?.getActiveTab()?.page.url();
  }

  demoSkills(id: string) {
    return this.formal.list(id, this.runs.get(id)?.browser?.getActiveTab()?.page);
  }

  demoRun(id: string, skill: string, values: string[][] = []) {
    const browser = this.runs.get(id)?.browser;
    return this.formal.start(id, skill, values, browser, () => {
      if (this.runs.get(id)?.browser !== browser || this.trials.has(id)) return 'DEMO_BUSY';
      const state = this.demo(id, 'state').state;
      return state === 'recording' || state === 'paused' ? 'DEMO_RECORDING' : undefined;
    });
  }

  demoRunState(id: string) { return this.formal.state(id); }
  demoRunStop(id: string) { return this.formal.stop(id); }

  private readonly trials = new Map<string, number>();

  demoTrialProgress(id: string) {
    return this.trials.get(id.trim()) ?? 0;
  }

  async demoTrial(id: string, draftId: string, values: string[][] = []): Promise<DemoTrial> {
    id = id.trim();
    const refuse = (error: DemoTrial['error']): DemoTrial => ({ passed: false, results: [], intercepted: 0, error });
    if (!id || typeof draftId !== 'string') return refuse('DEMO_UNAVAILABLE');
    if (this.trials.has(id) || this.formal.busy(id)) return refuse('DEMO_BUSY');
    this.trials.set(id, 0);
    try {
      return await trialPendingDemo(draftId, id, async (draft, dir) => {
        const state = this.demo(id, 'state').state;
        if (state === 'recording' || state === 'paused') return refuse('DEMO_RECORDING');
        const active = () => this.runs.get(id)?.browser?.getActiveTab()?.page;
        const page = active();
        if (!page || page.isClosed()) return refuse('DEMO_NO_TAB');
        if (new URL(page.url()).origin !== draft.siteOrigin) return refuse('DEMO_WRONG_SITE');
        return replayDemo(page, draft, dir, values, () => active() === page, n => this.trials.set(id, n),
          url => this.runs.get(id)?.browser?.isUrlAllowed(url) === true);
      });
    } catch {
      return refuse('DEMO_UNAVAILABLE');
    } finally {
      this.trials.delete(id);
    }
  }

  demo(conversationId: string, action: DemoAction) {
    const id = conversationId.trim();
    if (action === 'start' && (this.trials.has(id) || this.formal.busy(id))) throw new Error('DEMO_BUSY');
    return this.demos.control(id, action, this.runs.get(id)?.browser);
  }

  private readonly runs = new Map<string, UserBrowserRun>();
  private shellExitCleanup?: Promise<void>;

  constructor(
    private readonly registry: RunRegistry = getApplicationRunRegistry(),
    private readonly runtime: UserBrowserRuntime = getSurfaceExecutionRuntime(),
    private readonly adapter: UserBrowserAdapter = getManagedBrowserProviderAdapter(),
    private readonly keptRegistry: KeptBrowserRegistry = getKeptBrowserRegistry(),
  ) {}

  private ensureRun(conversationId: string, workspace: string): UserBrowserRun {
    let run = this.runs.get(conversationId);
    if (!run) {
      const handle = this.registry.startAuxiliary({
        runId: `user-browser-link:${randomUUID()}`,
        sessionId: conversationId,
        workspace,
      });
      run = {
        inputTail: Promise.resolve(),
        handle,
        identity: {
          conversationId,
          runId: handle.context.runId,
          agentId: SURFACE_USER_BROWSER_AGENT_ID,
        },
      };
      this.runs.set(conversationId, run);
    }
    return run;
  }

  async open(input: OpenUserBrowserLinkInput): Promise<UserBrowserLinkResult> {
    const conversationId = input.conversationId.trim();
    const workspace = input.workspace.trim();
    if (!conversationId || !workspace) {
      throw new Error('User browser navigation requires conversationId and workspace.');
    }
    const url = requireHttpUrl(input.url);
    const run = this.ensureRun(conversationId, workspace);

    let result;
    try {
      result = await this.adapter.execute({
        identity: run.identity,
        operationId: `user-browser-link:navigate:${randomUUID()}`,
        action: 'navigate',
        params: { action: 'navigate', url },
        async executeProvider(_signal, browserService) {
          run.browser = browserService;
          const activeTab = browserService.getActiveTab();
          if (activeTab) await browserService.navigate(url, activeTab.id);
          else await browserService.newTab(url);
          noteUserActivity(browserService);
          return { success: true, output: `Navigated to ${url}` };
        },
      });
    } catch (error) {
      await this.finish(conversationId, run, 'user').catch(() => undefined);
      throw error;
    }

    if (!result.success) {
      const message = result.error || 'User browser navigation failed.';
      await this.finish(conversationId, run, 'user').catch(() => undefined);
      throw new Error(message);
    }
    const surfaceSessionId = typeof result.metadata?.surfaceSessionId === 'string'
      ? result.metadata.surfaceSessionId
      : '';
    if (!surfaceSessionId) {
      await this.finish(conversationId, run, 'user').catch(() => undefined);
      throw new Error('User browser navigation did not create a Surface session.');
    }
    return {
      conversationId,
      runId: run.identity.runId,
      surfaceSessionId,
      snapshot: this.runtime.snapshotConversation(conversationId),
    };
  }

  async history(input: ControlUserBrowserHistoryInput): Promise<SurfaceConversationSnapshotV1> {
    const conversationId = input.conversationId.trim();
    const workspace = input.workspace.trim();
    if (!conversationId || !workspace) {
      throw new Error('User browser history control requires conversationId and workspace.');
    }
    const action = input.action;
    if (action !== 'back' && action !== 'forward' && action !== 'reload') {
      throw new Error(`Unsupported browser history action: ${String(action)}`);
    }

    const run = this.ensureRun(conversationId, workspace);

    const result = await this.adapter.execute({
      identity: run.identity,
      operationId: `user-browser-link:${action}:${randomUUID()}`,
      action,
      params: { action },
      async executeProvider(_signal, browserService) {
        const activeTab = browserService.getActiveTab();
        if (!activeTab) throw new Error('No active browser tab.');
        if (action === 'back') await browserService.goBack(activeTab.id);
        else if (action === 'forward') await browserService.goForward(activeTab.id);
        else await browserService.reload(activeTab.id);
        noteUserActivity(browserService);
        return { success: true, output: `Browser ${action}` };
      },
    });

    if (!result.success) {
      throw new Error(result.error || `User browser ${action} failed.`);
    }
    return this.runtime.snapshotConversation(conversationId);
  }

  /**
   * N-BROWSER-KEEP-RESULT-PAGE: 用户从聊天里认领（adopt）本会话的 kept 结果页。
   * 绑定 user run 到 kept 服务但不导航——画面停留在模型留下的那一页（提交状态原样），
   * 用户接着看/滚动/编辑。服务在 user run 结束后仍保持 kept（直到闲置回收/驱逐/显式关闭）。
   */
  async adopt(input: AdoptKeptResultPageInput): Promise<UserBrowserLinkResult> {
    const conversationId = input.conversationId.trim();
    const workspace = input.workspace.trim();
    if (!conversationId || !workspace) {
      throw new Error('Kept result page adoption requires conversationId and workspace.');
    }
    const kept = this.keptRegistry.getAlive(conversationId);
    if (!kept) {
      throw new Error('No kept result page is open for this conversation.');
    }

    const run = this.ensureRun(conversationId, workspace);
    let result;
    try {
      result = await this.adapter.execute({
        identity: run.identity,
        operationId: `user-browser-link:adopt:${randomUUID()}`,
        action: 'list_tabs',
        params: { action: 'list_tabs' },
        async executeProvider(_signal, browserService) {
          run.browser = browserService;
          const tabs = browserService.listTabs();
          noteUserActivity(browserService);
          return {
            success: true,
            output: `Attached to kept result page (${tabs.length} tab(s)): ${kept.url}`,
          };
        },
      });
    } catch (error) {
      await this.finish(conversationId, run, 'user').catch(() => undefined);
      throw error;
    }

    if (!result.success) {
      const message = result.error || 'Kept result page adoption failed.';
      await this.finish(conversationId, run, 'user').catch(() => undefined);
      throw new Error(message);
    }
    const surfaceSessionId = typeof result.metadata?.surfaceSessionId === 'string'
      ? result.metadata.surfaceSessionId
      : '';
    if (!surfaceSessionId) {
      await this.finish(conversationId, run, 'user').catch(() => undefined);
      throw new Error('Kept result page adoption did not create a Surface session.');
    }
    return {
      conversationId,
      runId: run.identity.runId,
      surfaceSessionId,
      snapshot: this.runtime.snapshotConversation(conversationId),
    };
  }

  /** kept 结果页三态。includeSnapshot 才附带 HTML；30 秒轮询不带。 */
  keptState(conversationId: string, options?: { includeSnapshot?: boolean }): KeptResultPageSnapshot {
    return this.keptRegistry.snapshot(conversationId.trim(), options);
  }

  /**
   * 面板 stage CSS 尺寸上报 → 托管浏览器 setViewport（R4 视口跟随，根治 letterbox）。
   */
  async setViewport(
    input: SetUserBrowserViewportInput,
  ): Promise<SurfaceConversationSnapshotV1> {
    const conversationId = input.conversationId.trim();
    const workspace = input.workspace.trim();
    if (!conversationId || !workspace) {
      throw new Error('User browser viewport requires conversationId and workspace.');
    }
    const width = Number(input.width);
    const height = Number(input.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
      throw new Error('User browser viewport requires positive finite width/height.');
    }
    const run = this.ensureRun(conversationId, workspace);
    const result = await this.adapter.execute({
      identity: run.identity,
      operationId: `user-browser-link:set_viewport:${randomUUID()}`,
      action: 'set_viewport',
      params: { action: 'set_viewport', width, height },
      async executeProvider(_signal, browserService) {
        await browserService.setViewport(width, height);
        return { success: true, output: `Viewport ${Math.round(width)}x${Math.round(height)}` };
      },
    });
    if (!result.success) {
      throw new Error(result.error || 'User browser setViewport failed.');
    }
    return this.runtime.snapshotConversation(conversationId);
  }

  /**
   * Browser Workbench 2.0: multi-tab management (new / switch / close user tab).
   */
  async controlTab(input: ControlUserBrowserTabInput): Promise<ControlUserBrowserTabResult> {
    const conversationId = input.conversationId.trim();
    const workspace = input.workspace.trim();
    if (!conversationId || !workspace) {
      throw new Error('User browser tab control requires conversationId and workspace.');
    }
    const action = input.action;
    if (action !== 'new' && action !== 'switch' && action !== 'close') {
      throw new Error(`Unsupported browser tab action: ${String(action)}`);
    }
    const tabId = input.tabId?.trim();
    if ((action === 'switch' || action === 'close') && !tabId) {
      throw new Error(`User browser tab ${action} requires tabId.`);
    }
    const url = input.url?.trim() ? requireHttpUrl(input.url.trim()) : undefined;
    const run = this.ensureRun(conversationId, workspace);
    const providerAction = action === 'new' ? 'new_tab' : action === 'switch' ? 'switch_tab' : 'close_tab';
    let managedSession: ManagedBrowserSessionState | null = null;

    const result = await this.adapter.execute({
      identity: run.identity,
      operationId: `user-browser-link:${providerAction}:${randomUUID()}`,
      action: providerAction,
      params: { action: providerAction, ...(tabId ? { tabId } : {}), ...(url ? { url } : {}) },
      async executeProvider(_signal, browserService) {
        run.browser = browserService;
        if (action === 'new') {
          await browserService.newTab(url, { agentControlled: false });
        } else if (action === 'switch' && tabId) {
          await browserService.switchTab(tabId);
        } else if (tabId) {
          const targetTab = browserService.getSessionState().tabs?.find((tab) => tab.id === tabId);
          if (targetTab?.agentControlled) {
            throw new Error('Cannot close a tab currently controlled by Neo.');
          }
          await browserService.closeTab(tabId);
        }
        noteUserActivity(browserService);
        managedSession = browserService.getSessionState();
        return { success: true, output: `Browser ${providerAction}` };
      },
    });

    if (!result.success || !managedSession) {
      throw new Error(result.error || `User browser ${providerAction} failed.`);
    }
    return {
      snapshot: this.runtime.snapshotConversation(conversationId),
      managedSession,
    };
  }

  /**
   * Browser Workbench 2.0: whitelisted DOM element / area inspection.
   * Reuses the already-bound managed browser directly for low-latency hover inspection.
   */
  async inspectElement(input: InspectBrowserElementInput): Promise<InspectBrowserElementResult> {
    const conversationId = input.conversationId.trim();
    const workspace = input.workspace.trim();
    if (!conversationId || !workspace) {
      throw new Error('Browser element inspection requires conversationId and workspace.');
    }
    const run = this.ensureRun(conversationId, workspace);

    const runOnBrowser = async (browserService: BrowserService): Promise<InspectBrowserElementResult> => {
      if (input.mode === 'point') {
        const element = await browserService.inspectElementAtPoint(input.x, input.y);
        return { mode: 'point', element };
      }
      const area = await browserService.inspectElementsInRect(input.rect);
      return { mode: 'rect', area };
    };

    if (run.browser?.isRunning() && run.browser.getActiveTab()) {
      return runOnBrowser(run.browser);
    }

    let inspected: InspectBrowserElementResult | null = null;
    const result = await this.adapter.execute({
      identity: run.identity,
      operationId: `user-browser-link:inspect:${randomUUID()}`,
      action: 'get_elements',
      params: { action: 'get_elements', mode: input.mode },
      async executeProvider(_signal, browserService) {
        run.browser = browserService;
        inspected = await runOnBrowser(browserService);
        return { success: true, output: `Inspected browser ${input.mode}` };
      },
    });
    if (!result.success || !inspected) {
      throw new Error(result.error || 'Browser element inspection failed.');
    }
    return inspected;
  }

  /**
   * Browser Workbench 2.0: reversible live CSS style preview (Design Mode).
   * Always routes through adapter.execute so ownership, lease, and disposal fences apply.
   */
  async applyStylePreview(input: ApplyBrowserStylePreviewInput): Promise<ApplyBrowserStylePreviewResult> {
    const conversationId = input.conversationId.trim();
    const workspace = input.workspace.trim();
    if (!conversationId || !workspace) {
      throw new Error('Browser style preview requires conversationId and workspace.');
    }
    const run = this.ensureRun(conversationId, workspace);

    let previewOutput: ApplyBrowserStylePreviewResult | null = null;
    const result = await this.adapter.execute({
      identity: run.identity,
      operationId: `user-browser-link:style_preview:${randomUUID()}`,
      action: 'get_elements',
      params: { action: 'get_elements', previewAction: input.action },
      async executeProvider(_signal, browserService) {
        run.browser = browserService;
        if (input.action === 'clear') {
          const { cleared } = await browserService.clearStylePreview(input.selector);
          noteUserActivity(browserService);
          previewOutput = { action: 'clear', cleared };
        } else {
          const previewResult = await browserService.applyStylePreview(input.selector, input.patch);
          noteUserActivity(browserService);
          previewOutput = { action: 'apply', result: previewResult };
        }
        return { success: true, output: `Style preview ${input.action}` };
      },
    });
    if (!result.success || !previewOutput) {
      throw new Error(result.error || 'Browser style preview failed.');
    }
    return previewOutput;
  }

  /**
   * 用户在实时画面上的点击/滚轮/键盘/拖拽透传。
   * 会话归属：必须带 conversationId + workspace；与 history 同链路走 user-browser-link run，
   * 与 agent 共享物理窗（ManagedBrowserProviderAdapter ensureBinding 共享语义）。
   */
  async dispatchUserInput(
    input: DispatchUserBrowserInputInput,
  ): Promise<SurfaceConversationSnapshotV1> {
    const conversationId = input.conversationId.trim();
    const workspace = input.workspace.trim();
    if (!conversationId || !workspace) {
      throw new Error('User browser input requires conversationId and workspace.');
    }

    if (this.trials.has(conversationId)) throw new Error('DEMO_BUSY');
    const validated = validateUserBrowserInputPayload(input.input);
    if (!validated.ok) {
      throw new Error(validated.error);
    }
    const payload = validated.payload;
    const action = browserActionForInput(payload);
    const run = this.ensureRun(conversationId, workspace);

    // Serialize per-run input so concurrent Surface operations do not supersede keystrokes,
    // and drop queued input once the run ends or is replaced.
    const demos = this.demos;
    const observe = demos.inputObserver(conversationId);
    const current = () => this.runs.get(conversationId) === run;
    const pending = run.inputTail.then(async () => {
      if (this.runs.get(conversationId) !== run) throw new Error('USER_BROWSER_RUN_ENDED');
      const result = await this.adapter.execute({
        identity: run.identity,
        operationId: `user-browser-link:input:${payload.kind}:${randomUUID()}`,
        action,
        // 只传白名单字段摘要给 runtime 记账；真正执行走 dispatch 白名单实现，无 CDP 方法字段。
        params: { action, kind: payload.kind },
        async executeProvider(_signal, browserService) {
          run.browser = browserService;
          const activeTab = browserService.getActiveTab();
          if (!activeTab) throw new Error('No active browser tab.');
          const viewport = browserService.getSessionState().viewport;
          // 二次校验：用真实视口收紧坐标上界（防渲染层伪造超大坐标）
          const again = validateUserBrowserInputPayload(payload, {
            viewportWidth: viewport?.width,
            viewportHeight: viewport?.height,
          });
          if (!again.ok) throw new Error(again.error);
          const after = current() ? await observe?.(activeTab.page, again.payload) : undefined;
          await dispatchUserBrowserInputOnPage(activeTab.page, again.payload);
          await after?.();
          noteUserActivity(browserService);
          return { success: true, output: `User browser ${payload.kind}` };
        },
      });

      if (!result.success) {
        throw new Error(result.error || 'User browser input failed.');
      }
      return this.runtime.snapshotConversation(conversationId);
    });
    run.inputTail = pending.then(() => undefined, (error: unknown) => {
      if (current() && error instanceof Error && error.message.includes('USER_BROWSER_RUN_ENDED')) {
        demos.interrupt(conversationId);
      }
    });
    return pending;
  }

  async end(
    conversationId: string,
    reason: 'user' | 'session-switch' = 'user',
  ): Promise<SurfaceConversationSnapshotV1 | null> {
    const normalized = conversationId.trim();
    const run = this.runs.get(normalized);
    if (!run) return null;
    await this.finish(normalized, run, reason);
    return this.runtime.snapshotConversation(normalized);
  }

  endAll(reason: 'shell-exit'): Promise<void> {
    // Each daemon has one shell pipe. Join cleanup on later residency signals and
    // preserve links opened by a viewer that reattaches to the resident daemon.
    return this.shellExitCleanup ??= Promise.all(
      Array.from(this.runs, ([conversationId, run]) => this.finish(conversationId, run, reason).catch((error: unknown) => {
        logger.warn('Failed to end browser panel on shell exit', {
          error,
        });
      })),
    ).then(() => undefined);
  }

  private async finish(
    conversationId: string,
    run: UserBrowserRun,
    reason: 'user' | 'session-switch' | 'shell-exit',
  ): Promise<void> {
    if (this.runs.get(conversationId) !== run) return;
    this.formal.stop(conversationId);
    this.demos.interrupt(conversationId);
    this.runs.delete(conversationId);
    let cancellationError: unknown;
    try {
      await run.handle.cancel(reason === 'shell-exit' ? 'client-disconnect' : reason);
    } catch (error) {
      cancellationError = error;
    }
    try {
      // Daemon idle rechecks must still see this run while CDP setup can create a child.
      if (reason === 'shell-exit') await waitForPanelBindingSetup(run.identity);
      await this.runtime.endRun(run.identity, reason === 'shell-exit' ? 'surface-shell-exit' : undefined);
    } finally {
      this.registry.unregister(run.identity.runId, run.handle);
    }
    if (cancellationError) throw cancellationError;
  }
}

let userBrowserLinkService: UserBrowserLinkService | null = null;

export function getUserBrowserLinkService(): UserBrowserLinkService {
  userBrowserLinkService ??= new UserBrowserLinkService();
  return userBrowserLinkService;
}

export function resetUserBrowserLinkServiceForTests(): void {
  userBrowserLinkService = null;
}
