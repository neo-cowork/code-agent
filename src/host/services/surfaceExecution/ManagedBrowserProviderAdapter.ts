import { createHash, randomUUID } from 'node:crypto';
import { takeHostDomSnapshot } from '../infra/browser/domSnapshotHandoff';
import { withManagedBrowserActivity } from '../infra/browser/managedBrowserActivity';
import type { ToolContext, ToolExecutionResult } from '../../tools/types';
import { BrowserPoolBusyError, browserPool, getBrowserService } from '../infra/browserPool';
import type { BrowserDomSnapshot, BrowserService } from '../infra/browserService';
import type { ManagedBrowserProfileMode, ManagedBrowserSessionState } from '../../../shared/contract/desktop';
import {
  SURFACE_USER_BROWSER_AGENT_ID,
  type SurfaceExecutionErrorV1,
  type SurfaceObservationV1,
  type SurfaceTargetRefV1,
} from '../../../shared/contract/surfaceExecution';
import { createLogger } from '../infra/logger';

const organicNavLogger = createLogger('ManagedBrowserOrganicNav');
import {
  getSurfaceExecutionRuntime,
  type SurfaceExecutionRuntime,
  type SurfaceRuntimeIdentityV1,
} from './SurfaceExecutionRuntime';
import { SurfaceExecutionRuntimeError } from './SurfaceExecutionRuntimeError';
import { assertBrowserSurfaceSessionReady, waitForBrowserHumanTakeoverRelease } from './browserHumanTakeoverWait';
import { SecureBrowserResumeStateStore, type BrowserResumeStateStore } from './BrowserResumeStateStore';
import { SecureBrowserLastPageStore, type BrowserLastPageStore } from './browserLastPageStore';
import { BrowserResumeStateError, installManagedBrowserLaunchResume } from './browserLaunchResume';
import { importBrowserStorageStateForOrigin } from './CronBrowserLoginState';
import { MANAGED_BROWSER_DEFAULT_LEASE_TTL_MS } from '../infra/browser/managedBrowserHelpers';
import { getKeptBrowserRegistry, type KeptBrowserRegistry } from './keptBrowserRegistry';
import { captureKeptResultSnapshot } from './keptResultSnapshot';
import { releaseManagedBrowserWindow, trackPanelBindingSetup, withTakeoverHandoffNote } from './managedBrowserWindowLifecycle';
import { compactSurfaceExecutionMetadata } from '../../../shared/utils/surfaceExecutionProjection';

const DEFAULT_PROVIDER = 'system-chrome-cdp';
const SURFACE_PROFILE_TTL_MS = 30 * 60_000;
const CRON_LOGIN_STATE_EXPORT_LEASE_OWNER = 'cron-login-state-export';
interface BrowserResumeLogger {
  info?(message: string, metadata?: unknown): void;
  warn?(message: string, metadata?: unknown): void;
  error(message: string, metadata?: unknown): void;
}

/**
 * User-driven browser (address bar / takeover) reuses the pool default service so
 * login state lands in the shared personal profile directory
 * (`MANAGED_BROWSER_PERSISTENT_PROFILE_ID` / `managed-browser-profile`).
 * Agent batch tasks keep run-scoped isolated service keys.
 * Keep as a string literal (not re-export from browserPool) so partial mocks of
 * browserPool in unit tests do not break adapter module load.
 */
export const MANAGED_BROWSER_USER_PERSONAL_SERVICE_KEY = '__default__';

interface ManagedBrowserBinding {
  identity: SurfaceRuntimeIdentityV1;
  serviceKey: string;
  profileMode: ManagedBrowserProfileMode;
  browserService: BrowserService;
  provider: string;
  providerGeneration: string;
  surfaceSessionId: string;
  predecessorStateId: string;
  target: Extract<SurfaceTargetRefV1, { kind: 'browser' }>;
  abortShutdown?: Promise<void>;
  /** 本 binding 认领了 takeover 停靠窗：首个动作结果附 get_dom_snapshot 提示（一次性）。 */
  claimedTakeoverPark?: boolean;
}

export interface ManagedBrowserActionInput {
  identity: SurfaceRuntimeIdentityV1;
  operationId: string;
  action: string;
  params: Record<string, unknown>;
  abortSignal?: AbortSignal;
  executeProvider(signal: AbortSignal, browserService: BrowserService): Promise<ToolExecutionResult>;
}

function hashIdentity(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function originFromUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

async function cronLoginGatedSiteOrigin(
  identity: SurfaceRuntimeIdentityV1,
  resumeLogger: Pick<BrowserResumeLogger, 'warn'>,
): Promise<string | undefined> {
  if (isUserBrowserSurfaceIdentity(identity)) return undefined;
  try {
    const { getSessionManager } = await import('../infra/sessionManager');
    const session = await getSessionManager().getSession(identity.conversationId);
    const origin = session?.origin;
    if (origin?.kind !== 'cron' && origin?.kind !== 'heartbeat') return undefined;
    // Only explicit renderer consent grants unattended pass-through. The
    // loginGatedSiteOrigin field is a create/edit warning candidate and is not
    // an authorization to import personal browser state.
    const candidate = origin.metadata?.loginPassThroughOrigin;
    return typeof candidate === 'string' ? originFromUrl(candidate) : undefined;
  } catch (error) {
    // A missing/invalid session record should be diagnosable without making a
    // degraded run fail; the login-state pass-through below remains best effort.
    resumeLogger.warn?.('Failed to read cron login-gated site origin', {
      conversationIdHash: hashIdentity([identity.conversationId]),
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

function evidenceRefsFromResult(result: ToolExecutionResult): string[] {
  const metadata = result.metadata || {};
  return Array.from(new Set([
    stringField(metadata.path),
    stringField(metadata.imagePath),
    stringField(metadata.outputPath),
  ].filter((value): value is string => Boolean(value))));
}

function artifactRefsFromResult(result: ToolExecutionResult): string[] {
  const metadata = result.metadata || {};
  const candidates = [metadata.browserArtifact, metadata.artifact];
  return Array.from(new Set(candidates.flatMap((candidate) => {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return [];
    const id = stringField((candidate as Record<string, unknown>).artifactId)
      || stringField((candidate as Record<string, unknown>).id);
    return id ? [id] : [];
  })));
}

function domSnapshotFromResult(result: ToolExecutionResult): BrowserDomSnapshot | null {
  const raw = result.metadata?.domSnapshot;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  // browser_action keeps only a summary in metadata; the full record is parked host-side by snapshotId.
  const summaryId = (raw as { snapshotId?: unknown }).snapshotId;
  const candidate = (typeof summaryId === 'string' ? takeHostDomSnapshot(summaryId) : null) ?? raw;
  const snapshot = candidate as Partial<BrowserDomSnapshot>;
  if (typeof snapshot.snapshotId !== 'string'
    || typeof snapshot.tabId !== 'string'
    || typeof snapshot.capturedAtMs !== 'number'
    || typeof snapshot.url !== 'string'
    || typeof snapshot.title !== 'string'
    || !Array.isArray(snapshot.headings)
    || !Array.isArray(snapshot.interactiveElements)) return null;
  return snapshot as BrowserDomSnapshot;
}

export function surfaceIdentityFromToolContext(
  context: ToolContext,
): SurfaceRuntimeIdentityV1 | null {
  const conversationId = context.sessionId?.trim();
  const runId = context.runId?.trim();
  const agentId = context.agentId?.trim();
  if (!conversationId || !runId || !agentId) return null;
  return {
    conversationId,
    runId,
    ...(context.turnId?.trim() ? { turnId: context.turnId.trim() } : {}),
    agentId,
    ...(context.emit
      ? { emitSurfaceEvent: (event) => context.emit?.('surface_execution', event) }
      : {}),
  };
}

/** True when this surface identity is the user-driven browser link (not an agent run). */
export function isUserBrowserSurfaceIdentity(
  identity: Pick<SurfaceRuntimeIdentityV1, 'agentId'>,
): boolean {
  return identity.agentId === SURFACE_USER_BROWSER_AGENT_ID;
}

/**
 * Pool key for BrowserService acquisition.
 * - User browse → shared personal service (default pool key → persistent profile dir)
 * - Agent task → run-scoped isolation key (`surface-<hash>`)
 */
export function managedBrowserServiceKey(identity: SurfaceRuntimeIdentityV1): string {
  if (isUserBrowserSurfaceIdentity(identity)) {
    return MANAGED_BROWSER_USER_PERSONAL_SERVICE_KEY;
  }
  return `surface-${hashIdentity([
    identity.conversationId,
    identity.runId,
    identity.agentId,
  ])}`;
}

/** Profile mode for a new binding of this identity (sharing may reuse an existing mode). */
export function managedBrowserProfileModeForIdentity(
  identity: Pick<SurfaceRuntimeIdentityV1, 'agentId'>,
): ManagedBrowserProfileMode {
  return isUserBrowserSurfaceIdentity(identity) ? 'persistent' : 'isolated';
}

const ORGANIC_NAV_REASONS = new Set([
  'page_load',
  'navigate',
  'history',
  'reload',
]);

export class ManagedBrowserProviderAdapter {
  private readonly bindings = new Map<string, ManagedBrowserBinding>();
  /** 每个物理 BrowserService 只挂一条有机导航钩子 */
  private readonly organicNavUnsubs = new WeakMap<BrowserService, () => void>();

  constructor(
    private readonly runtime: SurfaceExecutionRuntime = getSurfaceExecutionRuntime(),
    private readonly acquireBrowser: (serviceKey: string | null) => BrowserService = getBrowserService,
    private readonly releaseBrowser: (serviceKey: string) => Promise<void> = (serviceKey) => (
      browserPool.releaseAgent(serviceKey)
    ),
    private readonly resumeStateStore: BrowserResumeStateStore = new SecureBrowserResumeStateStore(),
    private readonly resumeLogger: BrowserResumeLogger = createLogger('ManagedBrowserResume'),
    private readonly keptRegistry: KeptBrowserRegistry = getKeptBrowserRegistry(),
    private readonly lastPageStore: BrowserLastPageStore = new SecureBrowserLastPageStore({
      ephemeral: !(resumeStateStore instanceof SecureBrowserResumeStateStore),
    }),
  ) {
    installManagedBrowserLaunchResume({
      resumeStateStore,
      lastPageStore,
      logger: resumeLogger,
    });
  }

  getBrowserService(identity: SurfaceRuntimeIdentityV1, options?: { forBinding: boolean }): BrowserService {
    return this.findBrowserService(identity, this.acquireBrowser, options?.forBinding) ?? this.acquireBrowser(this.poolKey(identity));
  }

  probeBrowserService(identity: SurfaceRuntimeIdentityV1): BrowserService | undefined {
    return this.findBrowserService(identity, (key) => browserPool.peek(key), true) ?? browserPool.peek(this.poolKey(identity));
  }

  private poolKey(identity: SurfaceRuntimeIdentityV1): string | null {
    const key = managedBrowserServiceKey(identity);
    return key === MANAGED_BROWSER_USER_PERSONAL_SERVICE_KEY ? null : key;
  }

  private findBrowserService(identity: SurfaceRuntimeIdentityV1, lookup: (key: string) => BrowserService | undefined, forBinding = false) {
    const binding = this.findLiveBinding(identity, forBinding);
    if (binding) return binding.browserService;
    const kept = forBinding || !isUserBrowserSurfaceIdentity(identity) ? this.findLivePark(identity) : null;
    return kept ? lookup(kept.serviceKey) : undefined;
  }

  private findLiveBinding(identity: SurfaceRuntimeIdentityV1, includeShared = true): ManagedBrowserBinding | undefined {
    const live = (binding: ManagedBrowserBinding) => binding.browserService.isRunning() && binding.browserService.getActiveTab();
    const own = this.bindings.get(this.ownerKey(identity));
    if (own && live(own)) return own;
    return includeShared ? Array.from(this.bindings.values()).find((binding) => (
      binding.identity.conversationId === identity.conversationId
      && (isUserBrowserSurfaceIdentity(identity) || isUserBrowserSurfaceIdentity(binding.identity))
      && live(binding)
    )) : undefined;
  }

  private findLivePark(identity: SurfaceRuntimeIdentityV1) {
    const conversationId = identity.conversationId;
    return isUserBrowserSurfaceIdentity(identity)
      ? this.keptRegistry.getAlive(conversationId)
      : this.keptRegistry.getTakeoverParkAlive(conversationId) ?? this.keptRegistry.getParkedAlive(conversationId);
  }

  getBinding(identity: SurfaceRuntimeIdentityV1): Readonly<ManagedBrowserBinding> | null {
    const binding = this.bindings.get(this.ownerKey(identity));
    return binding ? { ...binding, identity: { ...binding.identity }, target: { ...binding.target } } : null;
  }

  getLeaseBindingKinds(service: BrowserService): Array<'panel' | 'agent'> { return [...new Set(Array.from(this.bindings.values()).filter((binding) => binding.browserService === service).map((binding) => isUserBrowserSurfaceIdentity(binding.identity) ? 'panel' as const : 'agent' as const))]; }
  async clearConversationResumeState(conversationId: string, opts: { keepLastPage?: boolean } = {}): Promise<void> {
    await Promise.all([this.resumeStateStore.clearConversation(conversationId), opts.keepLastPage ? undefined : this.lastPageStore.clearConversation(conversationId)]);
  }

  activateConversationResumeState(conversationId: string): void {
    this.resumeStateStore.activateConversation(conversationId);
    this.lastPageStore.activateConversation(conversationId);
  }

  /**
   * 按 surface 会话 id 反查绑定（B1-R·R1 实时画面流用）。调用方拿到的是同一个
   * BrowserService 引用（要用它的活 page 开 CDP screencast），不是拷贝。
   */
  findBindingBySurfaceSessionId(surfaceSessionId: string): Readonly<ManagedBrowserBinding> | null {
    for (const binding of this.bindings.values()) {
      if (binding.surfaceSessionId === surfaceSessionId) return binding;
    }
    return null;
  }

  /**
   * UI/IPC 用的「当前画面那扇窗」会话状态。
   * user-browser-link / agent surface 走独立 BrowserService，不是默认单例；
   * getManagedBrowserSession 必须优先读绑定实例，否则地址栏/canGoBack 会卡在空单例上。
   */
  getPreferredUiSessionState(conversationId?: string): ManagedBrowserSessionState | null {
    return this.getPreferredUiBrowser(conversationId)?.browserService.getSessionState() ?? null;
  }

  async closePreferredUiBrowser(conversationId?: string): Promise<boolean> {
    const target = this.getPreferredUiBrowser(conversationId);
    if (!target || target.serviceKey === MANAGED_BROWSER_USER_PERSONAL_SERVICE_KEY) return false;
    const { browserService, serviceKey } = target;
    const bindings = [...this.bindings].filter(([, binding]) => binding.browserService === browserService);
    for (const [, binding] of bindings) {
      await this.exportResumeStateOnNormalRelease(binding);
    }
    // Release removes the pool entry before closing the physical window. The registry's
    // close listener can then retire the kept record without trying to close it again.
    await this.releaseBrowser(serviceKey);
    this.keptRegistry.markClosed(target.conversationId, serviceKey);
    for (const [key, binding] of bindings) {
      if (this.bindings.get(key) === binding) await this.releaseBinding(key, binding);
    }
    return true;
  }

  private getPreferredUiBrowser(conversationId?: string) {
    let fallback: ManagedBrowserBinding | undefined;
    for (const binding of this.bindings.values()) {
      if (conversationId && binding.identity.conversationId !== conversationId) continue;
      if (!binding.browserService.isRunning() || !binding.browserService.getActiveTab()) continue;
      if (binding.identity.agentId === SURFACE_USER_BROWSER_AGENT_ID) {
        return { ...binding, conversationId: binding.identity.conversationId };
      }
      fallback = binding;
    }
    if (fallback) return { ...fallback, conversationId: fallback.identity.conversationId };
    if (!conversationId) return null;
    const kept = this.keptRegistry.getAlive(conversationId);
    if (!kept) return null;
    const browserService = browserPool.peek(kept.serviceKey);
    return browserService?.getActiveTab() ? { browserService, serviceKey: kept.serviceKey, conversationId } : null;
  }

  private async waitWhileUserHoldsBrowser(
    binding: ManagedBrowserBinding,
    input: ManagedBrowserActionInput,
  ): Promise<void> {
    const subject = this.subject(binding);
    const readSession = () => this.runtime.sessions.requireOwned(binding.surfaceSessionId, subject);
    if (readSession().state !== 'waiting_human') return;
    await waitForBrowserHumanTakeoverRelease({
      readSession,
      operationId: input.operationId,
      ...(input.abortSignal ? { parentSignal: input.abortSignal } : {}),
    });
  }

  async execute(input: ManagedBrowserActionInput): Promise<ToolExecutionResult> {
    try {
      const binding = await trackPanelBindingSetup(input.identity, () => this.ensureBinding(input.identity));
      const takeoverHandoffNote = binding.claimedTakeoverPark === true;
      if (takeoverHandoffNote && input.action !== 'get_dom_snapshot') {
        return withTakeoverHandoffNote({ success: false }, true);
      }
      const descriptor = this.runtime.capabilities.resolve(
        'browser_action',
        input.action,
        input.params,
      );
      if (!descriptor.mutation) {
        // Read-only actions must not observe the pre-fill page while the user still holds the browser.
        await this.waitWhileUserHoldsBrowser(binding, input);
        const result = await this.dispatchWithAbort(binding, input);
        const providerSnapshot = input.action === 'get_dom_snapshot'
          ? domSnapshotFromResult(result)
          : null;
        if (input.action === 'get_dom_snapshot' && !providerSnapshot) {
          throw new SurfaceExecutionRuntimeError({
            code: 'SURFACE_STATE_STALE',
            message: 'Managed browser DOM snapshot did not include a Host-verifiable snapshot.',
            phase: 'observe',
            retryable: true,
            recommendedAction: 'Capture a fresh managed browser DOM snapshot before using element refs.',
            surface: 'browser',
            provider: binding.provider,
            sessionId: binding.surfaceSessionId,
            targetRef: binding.target,
            operationId: input.operationId,
          });
        }
        const observation = await this.captureObservation(binding, {
          evidenceAssetIds: evidenceRefsFromResult(result),
          userSummary: `Observed managed browser after ${input.action}`,
          ...(providerSnapshot ? { snapshot: providerSnapshot } : {}),
        });
        if (result.success && providerSnapshot) binding.claimedTakeoverPark = false;
        return withTakeoverHandoffNote(this.attachSurfaceMetadata(result, binding, {
          observation: observation.observation,
          events: observation.events,
          session: observation.session,
        }), takeoverHandoffNote);
      }

      if (input.action === 'keep_result_page') {
        const current = this.runtime.sessions.requireOwned(binding.surfaceSessionId, this.subject(binding));
        if (current.state === 'waiting_human') assertBrowserSurfaceSessionReady(current, input.operationId);
      }

      // 观测默认 30s TTL，而一扇窗的 binding 跟着整个 conversation 长活。对**不依赖上一帧
      // 元素引用**的变更（navigate / new_tab 这类：目标是 URL，不是某个 refId），观测过期
      // 不该让这次动作失败——用户看完一个页面过一分钟再点下一个链接是常态。真机实测：
      // 成功点击后静置 45s 再点必失败，且失败对用户完全隐形（渲染层只 logger.error）。
      // 带 targetRef 的动作不走这条路：那种场景下「观测过期」正是这道闸该拦的东西。
      if (!input.params.targetRef && !this.isPredecessorFresh(binding)) {
        await this.captureObservation(binding, {
          userSummary: `Refreshed a stale managed browser observation before ${input.action}`,
        });
      }

      const wrapped = await this.runtime.executeBrowserAction<ToolExecutionResult>({
        identity: input.identity,
        surfaceSessionId: binding.surfaceSessionId,
        predecessorStateId: binding.predecessorStateId,
        provider: binding.provider,
        operationId: input.operationId,
        action: input.action,
        arguments: input.params,
        ...(input.abortSignal ? { parentSignal: input.abortSignal } : {}),
        dispatch: async (signal) => {
          const result = await this.dispatchWithAbort(binding, input, signal);
          let successorFailure: SurfaceExecutionErrorV1 | undefined;
          const successor = result.success && input.action !== 'close'
            ? await this.captureObservation(binding, {
                evidenceAssetIds: evidenceRefsFromResult(result),
                userSummary: `Observed managed browser after ${input.action}`,
              }).catch((error) => {
                successorFailure = this.successorObservationError(binding, input.operationId, error);
                return null;
              })
            : null;
          return {
            providerResult: result,
            outcome: {
              delivery: result.success ? 'confirmed' : 'rejected',
              verification: successorFailure ? 'inconclusive' : 'not_requested',
              overall: successorFailure
                ? 'ambiguous'
                : result.success ? 'delivered_unverified' : 'failed',
              ...(successor ? { successorObservation: successor.observation } : {}),
              evidenceRefs: evidenceRefsFromResult(result),
              artifactRefs: artifactRefsFromResult(result),
              ...(successorFailure ? { error: successorFailure } : {}),
            },
          };
        },
      });

      let session = wrapped.session;
      if (input.action === 'close') {
        await this.runtime.control(this.subject(binding), 'end_session');
        session = this.runtime.sessions.requireOwned(binding.surfaceSessionId, this.subject(binding));
        this.bindings.delete(this.ownerKey(input.identity));
      }
      let providerResult = wrapped.providerResult;
      // Must run after the operation ended: takeover aborts every in-flight operation of this run+agent.
      if (
        providerResult.metadata?.code === 'SECRET_REF_ORIGIN_MISMATCH'
        && !isUserBrowserSurfaceIdentity(input.identity)
      ) {
        try {
          await this.runtime.control(this.subject(binding), 'takeover', {
            reason: 'Sign-in needs you: this site is not allowed for the secret',
          });
          session = this.runtime.sessions.requireOwned(binding.surfaceSessionId, this.subject(binding));
          // The guard's mismatch text is neutral on purpose (paths without a takeover
          // return it as-is); only here, with waiting_human real, promise the handover.
          providerResult = {
            ...providerResult,
            metadata: { ...providerResult.metadata, surfaceSessionState: session.state },
            error: `${providerResult.error ?? ''} The browser now belongs to the user: do not retry or route around it. `
              + 'Your next browser action waits until the user presses Continue, and after that you must call get_dom_snapshot '
              + 'before acting (takeover invalidates earlier observations).',
          };
        } catch (error) {
          this.resumeLogger.warn?.('secretRef origin mismatch: browser handover to the user failed', {
            cause: error instanceof Error ? error.message : String(error),
            sessionId: binding.surfaceSessionId,
          });
          providerResult = {
            ...providerResult,
            error: `${providerResult.error ?? ''} (The browser handover could not be started; the user has not been given the browser.)`,
          };
        }
      }
      return withTakeoverHandoffNote(this.attachSurfaceMetadata(providerResult, binding, {
        actionResult: wrapped.surfaceResult,
        events: wrapped.events,
        session,
      }), takeoverHandoffNote);
    } catch (error) {
      return this.failure(error);
    }
  }

  /** 认领停靠后的首个动作结果附 get_dom_snapshot 提示（成功挂 output、失败挂 error 尾部）。 */
  private async ensureBinding(identity: SurfaceRuntimeIdentityV1): Promise<ManagedBrowserBinding> {
    const key = this.ownerKey(identity);
    const shared = this.findLiveBinding(identity);
    if (shared === this.bindings.get(key) && shared) return shared;

    const isUserRun = isUserBrowserSurfaceIdentity;
    let keptService: BrowserService | null = null;
    let keptServiceKey: string | null = null;
    let claimedTakeoverPark = false;
    if (!shared) {
      const kept = this.findLivePark(identity);
      if (kept) {
        const candidate = this.acquireBrowser(kept.serviceKey);
        if (candidate.isProcessAlive() && candidate.getActiveTab()) {
          keptService = candidate;
          keptServiceKey = kept.serviceKey;
          if (!isUserRun(identity) && kept.reason === 'takeover') {
            claimedTakeoverPark = true;
          } else if (!isUserRun(identity)) {
            this.keptRegistry.unpark(identity.conversationId);
            this.resumeLogger.info?.('Parked browser window claimed', { conversationId: identity.conversationId });
          }
        } else {
          this.keptRegistry.markClosed(identity.conversationId, kept.serviceKey);
        }
      }
    }
    const serviceKey = shared?.serviceKey || keptServiceKey || managedBrowserServiceKey(identity);
    const profileMode = shared?.profileMode || managedBrowserProfileModeForIdentity(identity);
    const browserService = shared?.browserService
      || keptService
      || this.acquireBrowser(this.poolKey(identity));
    const leaseOwner = isUserRun(identity)
      ? 'user-personal-browser'
      : `surface:${identity.runId}`;
    const passConversation = !isUserRun(identity)
      && serviceKey !== MANAGED_BROWSER_USER_PERSONAL_SERVICE_KEY;
    return withManagedBrowserActivity(browserService, async () => {
      // Do not force profileMode when reusing a live shared window — switching while
      // running throws in BrowserService.launch.
      try {
        await browserService.ensureSession('about:blank', {
          ...((shared || keptService) ? {} : { profileMode }),
          leaseOwner,
          leaseTtlMs: SURFACE_PROFILE_TTL_MS,
          ...(passConversation ? { conversationId: identity.conversationId } : {}),
        });
      } catch (error) {
        if (error instanceof BrowserResumeStateError && !shared) {
          this.resumeLogger.error('Failed to restore managed browser login state', {
            conversationIdHash: hashIdentity([identity.conversationId]),
            error: error.message,
          });
          await browserService.close().catch((closeError) => {
            this.resumeLogger.error('Failed to close managed browser after resume import failure', {
              error: closeError instanceof Error ? closeError.message : String(closeError),
            });
          });
          await this.releaseBrowser(serviceKey).catch((releaseError) => {
            this.resumeLogger.error('Failed to release managed browser after resume import failure', {
              error: releaseError instanceof Error ? releaseError.message : String(releaseError),
            });
          });
        }
        throw error;
      }
      const loginGatedSiteOrigin = await cronLoginGatedSiteOrigin(identity, this.resumeLogger);
      if (loginGatedSiteOrigin && !isUserRun(identity)) {
        const personalBrowser = this.acquireBrowser(null);
        await withManagedBrowserActivity(personalBrowser, async () => {
          const personalBrowserWasRunning = personalBrowser.isRunning();
          try {
            // Export an already-running personal profile in place so we do not
            // renew the user's lease under a different owner. If it is stopped,
            // use a hidden/headless lease for the one export and release it below.
            if (!personalBrowserWasRunning) {
              await personalBrowser.ensureSession('about:blank', {
                mode: 'headless',
                profileMode: 'persistent',
                leaseOwner: CRON_LOGIN_STATE_EXPORT_LEASE_OWNER,
                leaseTtlMs: MANAGED_BROWSER_DEFAULT_LEASE_TTL_MS,
              });
            }
            await importBrowserStorageStateForOrigin(
              personalBrowser,
              browserService,
              loginGatedSiteOrigin,
            );
          } catch (error) {
            this.resumeLogger.error('Failed to pass through cron site login state', {
              conversationIdHash: hashIdentity([identity.conversationId]),
              siteOrigin: loginGatedSiteOrigin,
              error: error instanceof Error ? error.message : String(error),
            });
          } finally {
            if (!personalBrowserWasRunning) {
              // A user can open the personal browser while the export is in flight.
              // Only close the session while our temporary lease is still active;
              // a different owner means the browser was taken over and must remain open.
              const lease = personalBrowser.getSessionState().lease;
              if (lease?.status === 'active' && lease.owner === CRON_LOGIN_STATE_EXPORT_LEASE_OWNER) {
                await personalBrowser.close().catch((error) => {
                  this.resumeLogger.error('Failed to close personal browser after cron login state export', {
                    error: error instanceof Error ? error.message : String(error),
                  });
                });
              }
              await this.releaseBrowser(MANAGED_BROWSER_USER_PERSONAL_SERVICE_KEY).catch((error) => {
                this.resumeLogger.error('Failed to release personal browser after cron login state export', {
                  error: error instanceof Error ? error.message : String(error),
                });
              });
            }
          }
        });
      }
      const state = browserService.getSessionState();
      const provider = state.provider || DEFAULT_PROVIDER;
      const prepared = this.runtime.prepareBrowserSession({ identity, provider });
      const binding: ManagedBrowserBinding = {
        identity: { ...identity },
        serviceKey,
        profileMode: (state.profileMode as ManagedBrowserProfileMode | undefined) || profileMode,
        browserService,
        provider,
        providerGeneration: `managed-generation:${hashIdentity([
          state.sessionId,
          state.profileId,
          provider,
        ])}`,
        surfaceSessionId: prepared.session.sessionId,
        predecessorStateId: '',
        target: {
          kind: 'browser',
          browserInstanceId: `managed-browser:${hashIdentity([serviceKey, state.sessionId])}`,
          windowRef: `managed-window:${hashIdentity([serviceKey])}`,
          tabRef: browserService.getActiveTab()?.id || 'unbound',
          documentRevision: 'unobserved',
        },
      };
      const sharedPark = shared && this.keptRegistry.getAlive(identity.conversationId);
      binding.claimedTakeoverPark = claimedTakeoverPark || Boolean(
        !isUserRun(identity) && sharedPark?.reason === 'takeover' && sharedPark.serviceKey === serviceKey);
      this.bindings.set(key, binding);
      if (binding.claimedTakeoverPark) this.keptRegistry.consumeTakeoverPark(identity.conversationId, serviceKey);
      if (binding.serviceKey !== MANAGED_BROWSER_USER_PERSONAL_SERVICE_KEY) {
        browserPool.setInUse(binding.serviceKey, true);
      }
      // Lease expiry is independent of the pool: pin it for every key, personal included.
      browserService.setLeaseInUse(true);
      this.ensureOrganicNavHook(browserService);
      try {
        const observed = await this.captureObservation(binding, {
          userSummary: binding.profileMode === 'persistent'
            ? 'Prepared a personal managed Browser Surface session'
            : 'Prepared an isolated managed Browser Surface session',
        });
        this.runtime.registerCleanup(prepared.subject, async () => {
          await this.releaseBinding(key, binding);
        });
        binding.predecessorStateId = observed.observation.stateId;
        return binding;
      } catch (error) {
        await this.releaseBinding(key, binding).catch(() => undefined);
        throw error;
      }
    });
  }

  /**
   * 有机跳转（用户透传点击/表单/重定向）不经 adapter.execute，但 page load 会
   * emitSessionChanged。这里把 surface activeTarget（origin/title）与 tab 元数据对齐，
   * 与 agent 显式 navigate 同源。
   */
  private ensureOrganicNavHook(browserService: BrowserService): void {
    if (this.organicNavUnsubs.has(browserService)) return;
    if (typeof browserService.onSessionChanged !== 'function') return;
    // A redirect can change the capture revision while the previous snapshot is pending.
    // Coalesce bursts per browser and observe the latest page before going idle.
    let refreshing = false;
    let pending: string | undefined;
    const refresh = async (reason: string): Promise<void> => {
      refreshing = true;
      try {
        await this.refreshBindingsAfterOrganicNav(browserService, reason);
      } catch (error) {
        organicNavLogger.warn(`Organic nav surface refresh failed (${reason}): ${error}`);
      } finally {
        refreshing = false;
        const next = pending;
        pending = undefined;
        if (next) void refresh(next);
      }
    };
    const unsub = browserService.onSessionChanged((reason) => {
      if (!ORGANIC_NAV_REASONS.has(reason)) return;
      if (refreshing) pending = reason;
      else void refresh(reason);
    });
    this.organicNavUnsubs.set(browserService, unsub);
  }

  private async refreshBindingsAfterOrganicNav(
    browserService: BrowserService,
    reason: string,
  ): Promise<void> {
    const targets = Array.from(this.bindings.values()).filter(
      (binding) => binding.browserService === browserService,
    );
    for (const binding of targets) {
      await this.captureObservation(binding, {
        userSummary: `Observed managed browser after organic ${reason}`,
      });
    }
  }

  private isPredecessorFresh(binding: ManagedBrowserBinding): boolean {
    const observation = this.runtime.observations.getOwned(
      binding.predecessorStateId,
      this.subject(binding),
    );
    if (!observation) return false;
    return observation.lifecycle === 'fresh' && observation.expiresAt > Date.now();
  }

  private async releaseBinding(key: string, binding: ManagedBrowserBinding): Promise<void> {
    let abortShutdownError: unknown;
    try {
      await binding.abortShutdown;
    } catch (error) {
      abortShutdownError = error;
    }
    if (this.bindings.get(key) === binding) this.bindings.delete(key);
    const stillShared = Array.from(this.bindings.values()).some((candidate) => (
      candidate.serviceKey === binding.serviceKey
      && candidate.browserService === binding.browserService
    ));
    if (!stillShared) binding.browserService.setLeaseInUse(false);
    await this.exportResumeStateOnNormalRelease(binding);
    await releaseManagedBrowserWindow({
      binding,
      stillShared,
      parkForTakeover: this.runtime.interrupts.shouldParkAfterRunEnd(this.subject(binding)),
      personalServiceKey: MANAGED_BROWSER_USER_PERSONAL_SERVICE_KEY,
      keptRegistry: this.keptRegistry,
      releaseBrowser: this.releaseBrowser,
      lastPageStore: this.lastPageStore,
      onLastPageRecordError: (error) => this.resumeLogger.warn?.('Failed to record managed browser last page', {
        reason: 'last_page_record_failed', conversationIdHash: hashIdentity([binding.identity.conversationId]), error: error instanceof Error ? error.message : String(error),
      }),
    });
    if (abortShutdownError) throw abortShutdownError;
  }

  /**
   * N-BROWSER-KEEP-RESULT-PAGE: 模型显式把当前 binding 的活跃页标记为会话的
   * kept 结果页（keep_result_page 动作处理器调用）。
   * 个人档案（与用户共用 __default__ 的 run）没有「留给用户的结果窗」语义，拒绝。
   */
  markResultPageKept(
    identity: SurfaceRuntimeIdentityV1,
    target: { url: string; title: string },
  ): { ok: true; serviceKey: string } | { ok: false; reason: string } {
    const binding = this.bindings.get(this.ownerKey(identity));
    if (!binding) {
      return {
        ok: false,
        reason: 'No managed browser session is bound to this run. Open the result page with browser_action first.',
      };
    }
    if (binding.serviceKey === MANAGED_BROWSER_USER_PERSONAL_SERVICE_KEY) {
      return {
        ok: false,
        reason: 'This run shares the personal browser profile, so its window cannot be kept as a result page. Finish the task and give the user the result URL instead.',
      };
    }
    this.keptRegistry.register({
      conversationId: identity.conversationId,
      serviceKey: binding.serviceKey,
      url: target.url,
      title: target.title,
      browserService: binding.browserService,
    });
    void captureKeptResultSnapshot({
      registry: this.keptRegistry,
      conversationId: identity.conversationId,
      serviceKey: binding.serviceKey,
      getPageHTML: () => binding.browserService.getPageHTML(),
      phase: 'keep',
    });
    return { ok: true, serviceKey: binding.serviceKey };
  }

  private async captureObservation(
    binding: ManagedBrowserBinding,
    input: { evidenceAssetIds?: string[]; userSummary: string; snapshot?: BrowserDomSnapshot },
  ) {
    const snapshot = input.snapshot || await binding.browserService.getDomSnapshot();
    const target = this.targetFromSnapshot(binding, snapshot);
    const elements = snapshot.interactiveElements.flatMap((element) => {
      const backendNodeId = element.backendNodeId ?? element.targetRef.backendNodeId;
      if (!Number.isSafeInteger(backendNodeId)) return [];
      return [{
        kind: 'browser-element' as const,
        ref: element.targetRef.refId,
        tabRef: target.tabRef,
        ...(element.targetRef.frameId ? { frameRef: element.targetRef.frameId } : {}),
        documentRevision: element.targetRef.documentRevision || target.documentRevision,
        backendNodeId: backendNodeId as number,
        ...(element.role ? { role: element.role } : {}),
        ...(element.ariaLabel || element.text
          ? { name: element.ariaLabel || element.text }
          : {}),
        bounds: element.rect,
        selectorFallback: element.selectorHint,
      }];
    });
    const recorded = this.runtime.recordBrowserObservation({
      identity: binding.identity,
      surfaceSessionId: binding.surfaceSessionId,
      provider: binding.provider,
      target,
      providerGeneration: binding.providerGeneration,
      elements,
      evidenceAssetIds: input.evidenceAssetIds || [],
      userSummary: input.userSummary,
    });
    binding.target = target;
    binding.predecessorStateId = recorded.observation.stateId;
    return recorded;
  }

  private targetFromSnapshot(
    binding: ManagedBrowserBinding,
    snapshot: BrowserDomSnapshot,
  ): Extract<SurfaceTargetRefV1, { kind: 'browser' }> {
    return {
      kind: 'browser',
      ...(snapshot.captureRevision ? { captureRevision: snapshot.captureRevision } : {}),
      browserInstanceId: binding.target.browserInstanceId,
      windowRef: binding.target.windowRef,
      tabRef: snapshot.tabId,
      ...(originFromUrl(snapshot.url) ? { origin: originFromUrl(snapshot.url) } : {}),
      documentRevision: hashIdentity([
        binding.providerGeneration,
        snapshot.snapshotId,
        snapshot.tabId,
        snapshot.url,
      ]),
      ...(snapshot.title ? { title: snapshot.title.slice(0, 200) } : {}),
    };
  }

  private async dispatchWithAbort(
    binding: ManagedBrowserBinding,
    input: ManagedBrowserActionInput,
    runtimeSignal?: AbortSignal,
  ): Promise<ToolExecutionResult> {
    const signal = runtimeSignal || input.abortSignal || new AbortController().signal;
    if (signal.aborted) throw this.cancelledError(binding, input.operationId, signal.reason);
    const closeOnAbort = () => {
      if (binding.abortShutdown) return;
      // Takeover and detached panel shutdown abort the action but leave the shared window
      // open. SurfaceInterruptService.abortActive passes this reason through
      // the operation coordinator onto this signal. Every other reason still
      // exports login state and closes.
      if (signal.reason === 'surface-human-takeover' || (signal.reason === 'surface-shell-exit' && isUserBrowserSurfaceIdentity(binding.identity))) return;
      binding.abortShutdown = this.exportResumeStateAndClose(binding);
      // releaseBinding / dispatch finally await the same promise and rethrow it. Attach a
      // handler immediately as the Surface coordinator may reject on abort before cleanup runs.
      void binding.abortShutdown.catch(() => undefined);
    };
    signal.addEventListener('abort', closeOnAbort, { once: true });
    try {
      const result = await input.executeProvider(signal, binding.browserService);
      if (signal.aborted) throw this.cancelledError(binding, input.operationId, signal.reason);
      return result;
    } finally {
      signal.removeEventListener('abort', closeOnAbort);
      await binding.abortShutdown;
    }
  }

  /**
   * Normal run end saves login state through the same store as the abort path, so the
   * next turn of this conversation is still signed in. Same exclusions as the last page
   * record: personal-profile and user-browser runs never write conversation state. An
   * aborted run already exported and closed its window (not running here), so it is skipped.
   */
  private async exportResumeStateOnNormalRelease(binding: ManagedBrowserBinding): Promise<void> {
    const { identity, serviceKey, browserService } = binding;
    if (identity.agentId === SURFACE_USER_BROWSER_AGENT_ID || serviceKey === MANAGED_BROWSER_USER_PERSONAL_SERVICE_KEY) return;
    if (!browserService.isRunning()) return;
    try {
      await this.resumeStateStore.exportForConversation(identity.conversationId, browserService);
    } catch (error) {
      this.resumeLogger.warn?.('Failed to save managed browser login state at run end; next turn starts signed out', {
        reason: 'resume_state_export_on_release_failed',
        conversationIdHash: hashIdentity([identity.conversationId]),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async exportResumeStateAndClose(binding: ManagedBrowserBinding): Promise<void> {
    let exportError: unknown;
    try {
      await this.resumeStateStore.exportForConversation(
        binding.identity.conversationId,
        binding.browserService,
      );
    } catch (error) {
      exportError = error;
      this.resumeLogger.error('Failed to save managed browser login state before close', {
        conversationIdHash: hashIdentity([binding.identity.conversationId]),
        error: error instanceof Error ? error.message : String(error),
      });
    }

    let closeError: unknown;
    try {
      await binding.browserService.close();
    } catch (error) {
      closeError = error;
      this.resumeLogger.error('Failed to close managed browser after abort', {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    if (exportError) {
      throw new BrowserResumeStateError(
        'BROWSER_RESUME_STATE_EXPORT_FAILED',
        'Browser login state could not be saved before the browser closed. The next run may require login again.',
        { cause: exportError },
      );
    }
    if (closeError) throw closeError;
  }

  private attachSurfaceMetadata(
    result: ToolExecutionResult,
    binding: ManagedBrowserBinding,
    surface: {
      session: unknown;
      events: unknown[];
      observation?: SurfaceObservationV1;
      actionResult?: unknown;
    },
  ): ToolExecutionResult {
    const metadata = compactSurfaceExecutionMetadata({
      ...(result.metadata || {}),
      provider: binding.provider,
      engine: 'managed',
      surfaceSessionId: binding.surfaceSessionId,
      surfaceExecutionSessionV1: surface.session,
      ...(surface.observation ? { surfaceObservationV1: surface.observation } : {}),
      ...(surface.actionResult ? { surfaceExecutionActionResultV1: surface.actionResult } : {}),
      surfaceExecutionEventsV1: surface.events,
      managedProfileMode: binding.profileMode,
    });
    return {
      ...result,
      metadata,
    };
  }

  private failure(error: unknown): ToolExecutionResult {
    if (error instanceof BrowserPoolBusyError) return error.toToolResult();
    if (error instanceof BrowserResumeStateError) {
      return {
        success: false,
        error: error.message,
        metadata: { provider: DEFAULT_PROVIDER, engine: 'managed', code: error.code },
      };
    }
    if (error instanceof SurfaceExecutionRuntimeError) {
      return {
        success: false,
        error: error.message,
        metadata: {
          provider: error.surfaceError.provider,
          engine: 'managed',
          surfaceExecutionErrorV1: error.surfaceError,
        },
      };
    }
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
      metadata: { provider: DEFAULT_PROVIDER, engine: 'managed' },
    };
  }

  private cancelledError(
    binding: ManagedBrowserBinding,
    operationId: string,
    reason: unknown,
  ): SurfaceExecutionRuntimeError {
    return new SurfaceExecutionRuntimeError({
      code: 'SURFACE_REQUEST_CANCELLED',
      message: typeof reason === 'string' ? reason : 'Managed browser operation was cancelled.',
      phase: 'act',
      retryable: true,
      recommendedAction: 'Capture a fresh browser observation before retrying.',
      surface: 'browser',
      provider: binding.provider,
      sessionId: binding.surfaceSessionId,
      targetRef: binding.target,
      operationId,
    });
  }

  private successorObservationError(
    binding: ManagedBrowserBinding,
    operationId: string,
    cause: unknown,
  ): SurfaceExecutionErrorV1 {
    return new SurfaceExecutionRuntimeError({
      code: 'SURFACE_POSTCONDITION_FAILED',
      message: 'Managed browser mutation was delivered, but its successor state could not be observed.',
      phase: 'verify',
      retryable: true,
      recommendedAction: 'Capture a fresh observation before deciding whether to retry; do not replay the mutation automatically.',
      surface: 'browser',
      provider: binding.provider,
      sessionId: binding.surfaceSessionId,
      targetRef: binding.target,
      operationId,
      detailsSafe: {
        cause: cause instanceof Error ? cause.name : 'unknown',
      },
    }).surfaceError;
  }

  private subject(binding: ManagedBrowserBinding) {
    return {
      sessionId: binding.surfaceSessionId,
      runId: binding.identity.runId,
      agentId: binding.identity.agentId,
    };
  }

  private ownerKey(identity: SurfaceRuntimeIdentityV1): string {
    return JSON.stringify([identity.conversationId, identity.runId, identity.agentId]);
  }
}

let managedBrowserProviderAdapter: ManagedBrowserProviderAdapter | null = null;

export function getManagedBrowserProviderAdapter(): ManagedBrowserProviderAdapter {
  managedBrowserProviderAdapter ??= new ManagedBrowserProviderAdapter();
  return managedBrowserProviderAdapter;
}

export function resetManagedBrowserProviderAdapterForTests(): void {
  managedBrowserProviderAdapter = null;
}

export function createManagedBrowserOperationId(context: ToolContext, action: string): string {
  return context.currentToolCallId?.trim()
    || `managed-browser:${action}:${randomUUID()}`;
}
