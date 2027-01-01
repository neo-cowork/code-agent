// Evidence class: hermetic-protocol (real SQLite DurableRunKernel, nativeRecoveryHost, envResumeWaiter, envAssist.ipc, photosConnector; stubbed native bridges).
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { AUTOMATION_BUNDLE_IDS } from '../../../../../src/shared/constants/envAssist';
import { ENV_RESUME_POLL_INTERVAL_MS } from '../../../../../src/shared/constants/envResume';
import type { Message } from '../../../../../src/shared/contract';
import type { EnvAssistActResult, EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';
import { IPC_DOMAINS } from '../../../../../src/shared/ipc/domains';
import {
  applyPhotosPassiveAutomationStatus,
  photosConnector,
  resetPhotosConnectorReadiness,
} from '../../../../../src/host/connectors/native/photos';
import { envResumeProbeFactory, registerEnvAssistHandlers } from '../../../../../src/host/ipc/envAssist.ipc';
import type { PassiveBridge, PromptingBridge } from '../../../../../src/host/permissions/envAssist/probes/types';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';
import { clearEnvResumeWaiter, registerEnvResumeContinuer } from '../../../../../src/host/runtime/envResumeWaiter';
import { databasePorts, harness } from '../../runtime/envResumeHarness';

vi.unmock('better-sqlite3');

const host = vi.hoisted(() => ({
  db: {} as Record<string, unknown>,
  notices: new Map<string, Message>(),
  shellPost: vi.fn(),
}));

vi.mock('../../../../../src/host/services/core/databaseService', () => ({ getDatabase: () => host.db }));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => {
      const rows = (host.db.getMessages as (id: string) => Message[])(sessionId);
      return [...rows, ...[...host.notices.values()].filter((card) => !rows.some((row) => row.id === card.id))];
    },
    addMessageToSession: async (_sessionId: string, message: Message) => {
      host.notices.set(message.id, structuredClone(message));
    },
  }),
}));
vi.mock('../../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({ emitExternalAgentEvent: vi.fn() }));
vi.mock('../../../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true, openEnvSettings: vi.fn() }));
vi.mock('../../../../../src/host/permissions/envAssist/shellBridge/client', async (importOriginal) => ({
  ...await importOriginal<object>(),
  canRequestEnvGrant: async () => true,
  resolveShellBridgeClientFromEnv: () => ({ post: host.shellPost }),
}));

type Fixture = Awaited<ReturnType<typeof harness>>;
let fixture: Fixture | undefined;
let workspace: string | undefined;
const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform')!;

afterEach(async () => {
  clearEnvResumeWaiter('env-run');
  await fixture?.resumeIdle();
  fixture?.close();
  fixture = undefined;
  registerEnvResumeContinuer(null);
  resetPhotosConnectorReadiness();
  Object.defineProperty(process, 'platform', platformDesc);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  host.notices.clear();
  host.db = {};
  if (workspace) rmSync(workspace, { recursive: true, force: true });
});

it('parks photo_archive write on denial, keeps replay forbidden (no blind write replay), syncs photosConnector cache to ready on grant, and completes resumed run', async () => {
  // Preload native better-sqlite3 binding under the real host OS before stubbing process.platform on Linux CI.
  new Database(':memory:').close();
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  vi.useFakeTimers();
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'photos-parked-write-')));

  // Pre-seed Photos connector with a cached -1743 refusal so we verify cache recovery end-to-end.
  resetPhotosConnectorReadiness();
  applyPhotosPassiveAutomationStatus('denied');
  expect(photosConnector.getCachedStatus?.()).toMatchObject({
    connected: false,
    readiness: 'failed',
    detailCode: 'photos_failed',
    errorCode: 'not_authorized',
  });

  let granted = false;
  const passiveBridge: PassiveBridge = {
    AXIsProcessTrusted: vi.fn(async () => true),
    CGPreflightScreenCaptureAccess: vi.fn(async () => true),
    IOHIDCheckAccess: vi.fn(async () => 1 as const),
    AEDeterminePermissionToAutomateTarget: vi.fn(async (_bundle: string, _ask: false): Promise<0 | -1744> =>
      (granted ? 0 : -1744)),
    EKAuthorizationStatusForEvents: vi.fn(async () => 3 as const),
  };
  const grantBridge: PromptingBridge = {
    requestAccessibility: vi.fn(async () => undefined),
    CGRequestScreenCaptureAccess: vi.fn(async () => undefined),
    IOHIDRequestAccess: vi.fn(async () => undefined),
    AEDeterminePermissionToAutomateTarget: vi.fn(async (_bundle: string, _ask: true) => {
      granted = true;
      fixture!.green();
    }),
    requestFullAccessToEvents: vi.fn(async () => undefined),
  };

  host.shellPost.mockImplementation(async (route: string, body?: { targetBundleId: string }) => {
    if (route === '/v1/passive/automation' && body) {
      return { code: await passiveBridge.AEDeterminePermissionToAutomateTarget(body.targetBundleId, false) };
    }
    throw new Error(`unexpected shell bridge route: ${route}`);
  });

  const f = fixture = await harness(
    workspace,
    ':memory:',
    false,
    false,
    false,
    undefined,
    undefined,
    { automation: { tool: 'photo_archive', code: 'not_authorized', write: true, args: { album: 'Fixture' } } },
  );
  host.db = databasePorts.current;
  f.wireFactory(envResumeProbeFactory);

  const { emitted } = await f.park();
  const card = emitted.find((event) => event.type === 'env_assist_notice')?.data as EnvAssistNotice | undefined;
  expect(card).toMatchObject({
    class: 'perm_automation',
    target: { id: 'photos' },
    phase: 'needs_user',
    parkedToolCallId: 'env-call',
    action: { kind: 'request_grant', labelKey: 'env.allow.photos', payload: { pane: 'automation' } },
  });
  const { runId, sessionId } = card!;
  expect(await f.repository.get(runId)).toMatchObject({
    runId,
    sessionId,
    status: 'waiting',
    interruptCause: 'env_blocked',
    envBlocked: { class: 'perm_automation', target: 'photos', toolCallId: 'env-call' },
  });
  const executionsBeforeResume = f.counts().executions;
  expect(executionsBeforeResume).toBe(1);

  let handler: HandlerFn | undefined;
  vi.spyOn(ipcHost, 'handle').mockImplementation((channel, fn) => {
    if (channel === IPC_DOMAINS.ENV_ASSIST) handler = fn;
  });
  registerEnvAssistHandlers({
    available: () => true,
    open: vi.fn(async () => true),
    findNotice: async (id) => host.notices.get(`env-assist:${id}`)?.metadata?.envAssist,
    passiveBridge,
    grantBridge,
    calendarGranted: async () => undefined,
  });

  const resumeSpy = vi.spyOn(f.tasks, 'resumeExistingDurableRun');
  const response = await handler!({} as never, {
    action: 'act',
    payload: { noticeId: card!.id, actionKind: 'request_grant', payload: { pane: 'automation' } },
  }) as { success: boolean; data: EnvAssistActResult };

  expect(response.success).toBe(true);
  expect(response.data).toMatchObject({
    status: 'checked',
    outcome: { status: 'granted' },
    notice: { phase: 'resolved', doneKey: 'env.done.photos' },
  });
  expect(grantBridge.AEDeterminePermissionToAutomateTarget).toHaveBeenCalledWith(AUTOMATION_BUNDLE_IDS.photos, true);
  // Cached connector readiness is synced to ready immediately on grant.
  expect(photosConnector.getCachedStatus?.()).toMatchObject({
    connected: true,
    readiness: 'ready',
    detailCode: 'ready',
  });

  await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
  await vi.waitFor(() => expect(resumeSpy).toHaveBeenCalledTimes(1));
  await f.resumeIdle();

  // Write replay protection stays enforced:
  // 1) The parked call ('env-call') is NOT blindly replayed — recovery interrupts it with ENV_BLOCKED_NOT_RUN.
  // 2) The resumed model turn re-issues a brand-new call that requires explicit user confirmation (forceConfirm: true).
  expect(f.counts().seenCalls.filter((id) => id === 'env-call')).toHaveLength(1);
  expect(f.approvalCardDetails().some((entry) => entry.tool === 'photo_archive' && entry.forceConfirm === true)).toBe(true);
  const storedMessages = (host.db.getMessages as (id: string) => Message[])(sessionId);
  const interruptedToolMsg = storedMessages.find((msg) => msg.role === 'tool'
    && msg.toolResults?.some((res) => res.toolCallId === 'env-call'));
  expect(interruptedToolMsg?.toolResults?.[0]).toMatchObject({
    toolCallId: 'env-call',
    success: false,
    metadata: { code: 'ENV_BLOCKED_NOT_RUN', executionStarted: false },
  });
  expect(f.counts().resumes).toBe(1);
  expect(f.counts().executions).toBe(2);
  expect(await f.repository.get(runId)).toMatchObject({ runId, sessionId, status: 'completed' });
});
