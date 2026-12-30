// Evidence class: hermetic-protocol (production envAssist, bypass gate, photos connector, and refresh logic; stubbed native boundaries).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTOMATION_BUNDLE_IDS, ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS } from '../../../../../src/shared/constants/envAssist';
import type { EnvAssistActResult, EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';
import { IPC_DOMAINS } from '../../../../../src/shared/ipc/domains';

const seam = vi.hoisted(() => ({
  automation: {
    'com.apple.Photos': -1743 as 0 | -1743 | -1744 | -600,
    'com.apple.mail': -1743 as 0 | -1743 | -1744 | -600,
    'com.apple.reminders': -1743 as 0 | -1743 | -1744 | -600,
  } as Record<string, 0 | -1743 | -1744 | -600>,
  remindersDataStatus: 3 as 0 | 1 | 2 | 3,
  enabledNative: ['photos', 'mail', 'reminders'] as string[],
  language: 'zh' as 'zh' | 'en',
  execFile: vi.fn(),
  passiveCalls: [] as string[],
  passiveHook: null as null | ((target: string) => Promise<0 | -1743 | -1744 | -600>),
  canRequestGrant: true,
  notices: new Map<string, EnvAssistNotice>(),
  runRegistry: null as unknown,
}));

vi.mock('child_process', async (load) => ({
  ...await load<typeof import('child_process')>(),
  execFile: seam.execFile,
}));

vi.mock('../../../../../src/host/permissions/envAssist/shellBridge/client', async (load) => ({
  ...await load<typeof import('../../../../../src/host/permissions/envAssist/shellBridge/client')>(),
  canRequestEnvGrant: async () => seam.canRequestGrant,
  resolveShellBridgeClientFromEnv: () => ({
    post: async (route: string, body?: { targetBundleId?: string }) => {
      if (route === '/v1/passive/automation') {
        const target = String(body?.targetBundleId ?? '');
        seam.passiveCalls.push(target);
        if (seam.passiveHook) return { code: await seam.passiveHook(target) };
        return { code: seam.automation[target] ?? -600 };
      }
      if (route === '/v1/passive/reminders') return { status: seam.remindersDataStatus };
      throw new Error(`Unexpected shell bridge route: ${route}`);
    },
  }),
}));

vi.mock('../../../../../src/host/permissions/envAssist/settingsPane', () => ({
  canOpenEnvSettings: () => true,
  openEnvSettings: vi.fn(async () => true),
}));

vi.mock('../../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({
      ui: { language: seam.language },
      connectors: { enabledNative: seam.enabledNative },
    }),
  }),
}));

vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => [...seam.notices.values()]
      .filter((n) => n.sessionId === sessionId)
      .map((envAssist) => ({ id: `env-assist:${envAssist.id}`, role: 'assistant', content: '', timestamp: 1, metadata: { envAssist } })),
    addMessageToSession: async (_sessionId: string, msg: { metadata?: { envAssist?: EnvAssistNotice } }) => {
      if (msg.metadata?.envAssist) seam.notices.set(msg.metadata.envAssist.id, msg.metadata.envAssist);
    },
  }),
}));

vi.mock('../../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({
  emitExternalAgentEvent: vi.fn(),
}));

vi.mock('../../../../../src/host/app/applicationRunRegistry', () => ({
  getConfiguredApplicationRunRegistry: () => seam.runRegistry,
  getApplicationRunRegistry: () => seam.runRegistry,
}));

import { envBlockForToolFailure } from '../../../../../src/host/agent/runtime/envBlockedTurn';
import { buildWorkbenchToolScope, resolveConnectorRequiredForTurn } from '../../../../../src/host/app/workbenchTurnContext';
import { NATIVE_RECOVERY_SCHEMA_VERSION } from '../../../../../src/host/runtime/nativeRecoveryHost';
import * as photosModule from '../../../../../src/host/connectors/native/photos';
import { mailConnector, resetMailConnectorReadiness } from '../../../../../src/host/connectors/native/mail';
import { isDataAccessRefused, readPassiveAutomationStatus, resetPassiveAutomationBridge } from '../../../../../src/host/connectors/native/passiveAutomation';
import { remindersConnector, resetRemindersConnectorReadiness } from '../../../../../src/host/connectors/native/reminders';
import { refreshDeniedNativeConnectors } from '../../../../../src/host/connectors/refreshDeniedNativeConnectors';
import { getConnectorRegistry } from '../../../../../src/host/connectors/registry';
import { envResumeProbeFactory, registerEnvAssistHandlers } from '../../../../../src/host/ipc/envAssist.ipc';
import { EnvBlockedError } from '../../../../../src/host/permissions/envAssist/EnvBlockedError';
import {
  clearFreshNativeRefusals,
  isNativeAutomationFailure,
  isNativeAutomationTarget,
  nativePermissionPane,
  nativeToolPermissionTarget,
} from '../../../../../src/host/permissions/envAssist/nativeToolPermission';
import type { PassiveBridge, PromptingBridge } from '../../../../../src/host/permissions/envAssist/probes/types';
import { publishEnvAssistToolNotice } from '../../../../../src/host/permissions/envAssist/toolNotice';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';
import { checkConnectorScriptBypass } from '../../../../../src/host/tools/connectorScriptBypassGate';

const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform')!;
let cwd = '';

function makeParkableRegistry(runId: string) {
  const descriptor = {
    schemaVersion: NATIVE_RECOVERY_SCHEMA_VERSION,
    kind: 'native',
    sourceMessageId: 'msg-1',
    provider: 'openai',
    model: 'gpt-test',
    logicalOperationId: 'op-1',
    operationId: 'tool:call-1',
    checkpointSequence: 1,
    workspace: { root: '/tmp', cwd: '/tmp', fingerprint: 'fp' },
  };
  return {
    hasDurableOwner: (id: string) => id === runId,
    get: (id: string) => (id === runId ? { runId, sessionId: 's-photos' } : undefined),
    getDurableEnvelope: (id: string) => (id === runId ? { runId, sessionId: 's-photos', status: 'running' } : undefined),
    getDurableCheckpointState: (id: string) => (id === runId ? descriptor : undefined),
    findRecoveredWaitingRun: () => undefined,
  };
}

function appleEventsDeniedError(app: string): Error {
  const stderr = `0:5: execution error: ${app} got an error: Not authorized to send Apple events to ${app}. (-1743)`;
  return Object.assign(new Error(`Command failed: osascript -e ...\n${stderr}`), { code: 1, stderr });
}

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  cwd = mkdtempSync(join(tmpdir(), 'photos-s1-1-'));
  seam.automation = {
    [AUTOMATION_BUNDLE_IDS.photos]: -1743,
    [AUTOMATION_BUNDLE_IDS.mail]: -1743,
    [AUTOMATION_BUNDLE_IDS.reminders]: -1743,
  };
  seam.remindersDataStatus = 3;
  seam.enabledNative = ['photos', 'mail', 'reminders'];
  seam.language = 'zh';
  seam.canRequestGrant = true;
  seam.passiveCalls = [];
  seam.passiveHook = null;
  seam.notices.clear();
  seam.execFile.mockReset();
  resetPassiveAutomationBridge();
  photosModule.resetPhotosConnectorReadiness();
  resetMailConnectorReadiness();
  resetRemindersConnectorReadiness();
  getConnectorRegistry().configure(['photos', 'mail', 'reminders']);
  clearFreshNativeRefusals('run-photos-1');
  clearFreshNativeRefusals('run-mail-1');
});

afterEach(() => {
  seam.runRegistry = null;
  getConnectorRegistry().configure([]);
  Object.defineProperty(process, 'platform', platformDesc);
  vi.restoreAllMocks();
  rmSync(cwd, { recursive: true, force: true });
});

describe('S1-1 Photos permission card, bypass gate, IPC grant/resume, and cache-busting retry', () => {
  it('maps photo_archive -> photos and throws EnvBlockedError on denial instead of falling back to raw error', () => {
    seam.runRegistry = makeParkableRegistry('run-photos-1');

    expect(nativeToolPermissionTarget('photo_archive')).toBe('photos');
    expect(isNativeAutomationTarget('photos')).toBe(true);

    const block = envBlockForToolFailure({
      toolName: 'photo_archive',
      code: 'not_authorized',
      runId: 'run-photos-1',
      toolCallId: 'call-photos-1',
    });

    expect(block).toBeInstanceOf(EnvBlockedError);
    expect(block).toMatchObject({
      class: 'perm_automation',
      target: 'photos',
      toolCallId: 'call-photos-1',
      permissionCode: 'not_authorized',
    });

    // Adjacent control: mail & reminders remain unaffected.
    seam.runRegistry = makeParkableRegistry('run-mail-1');
    expect(envBlockForToolFailure({
      toolName: 'mail',
      code: 'not_authorized',
      runId: 'run-mail-1',
      toolCallId: 'call-mail-1',
    })).toMatchObject({ class: 'perm_automation', target: 'mail' });
    expect(envBlockForToolFailure({
      toolName: 'reminders',
      code: 'not_authorized',
      runId: 'run-mail-1',
      toolCallId: 'call-rem-1',
    })).toMatchObject({ class: 'perm_automation', target: 'reminders' });
  });

  it('publishes native EnvAssistCard for photo_archive refusal and supports grant + resume probe in envAssist.ipc', async () => {
    seam.runRegistry = makeParkableRegistry('run-photos-1');
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -1744; // undecided
    const events: unknown[] = [];
    const result = { success: false, error: 'denied', metadata: { code: 'not_authorized' } as Record<string, unknown> };
    const notice = await publishEnvAssistToolNotice({
      toolName: 'photo_archive',
      result,
      sessionId: 's-photos',
      runId: 'run-photos-1',
      parkedToolCallId: 'call-photos-1',
      onEvent: (event) => events.push(event),
    });

    expect(notice).not.toBeNull();
    expect(notice).toMatchObject({
      class: 'perm_automation',
      target: { id: 'photos', labelKey: 'env.target.photos' },
      sentenceKey: 'env.sentence.photos',
      action: { kind: 'request_grant', labelKey: 'env.allow.photos', payload: { pane: 'automation' } },
    });
    expect(nativePermissionPane(notice!)).toBe('automation');
    expect(result.metadata.envAssist).toMatchObject({ class: 'perm_automation', target: { id: 'photos' } });

    // Resume probe must recognize photos instead of falling into unsupported_target -> unavailable.
    const probe = envResumeProbeFactory({
      class: 'perm_automation',
      target: 'photos',
      toolCallId: 'call-photos-1',
    });
    expect(await probe()).toBe('red');

    // IPC act(request_grant) invokes AEDeterminePermissionToAutomateTarget for com.apple.Photos and resolves the card.
    let granted = false;
    const passiveBridge: PassiveBridge = {
      AXIsProcessTrusted: vi.fn(async () => true),
      CGPreflightScreenCaptureAccess: vi.fn(async () => true),
      IOHIDCheckAccess: vi.fn(async () => 1 as const),
      AEDeterminePermissionToAutomateTarget: vi.fn(async () => (granted ? 0 : -1744) as 0 | -1744),
      EKAuthorizationStatusForEvents: vi.fn(async () => 3 as const),
    };
    const grantBridge: PromptingBridge = {
      requestAccessibility: vi.fn(async () => {}),
      CGRequestScreenCaptureAccess: vi.fn(async () => {}),
      IOHIDRequestAccess: vi.fn(async () => {}),
      AEDeterminePermissionToAutomateTarget: vi.fn(async () => {
        granted = true;
        seam.automation[AUTOMATION_BUNDLE_IDS.photos] = 0;
      }),
      requestFullAccessToEvents: vi.fn(async () => {}),
    };

    let handler: HandlerFn | undefined;
    vi.spyOn(ipcHost, 'handle').mockImplementation((channel, fn) => {
      if (channel === IPC_DOMAINS.ENV_ASSIST) handler = fn;
    });
    registerEnvAssistHandlers({
      available: () => true,
      open: vi.fn(async () => true),
      findNotice: async (id) => seam.notices.get(id),
      passiveBridge,
      grantBridge,
      calendarGranted: async () => undefined,
    });

    const response = await handler!({} as never, {
      action: 'act',
      payload: { noticeId: notice!.id, actionKind: 'request_grant', payload: { pane: 'automation' } },
    }) as { success: boolean; data: EnvAssistActResult };

    expect(response.success).toBe(true);
    expect(response.data).toMatchObject({
      status: 'checked',
      outcome: { status: 'granted' },
      notice: { phase: 'resolved', doneKey: 'env.done.photos' },
    });
    expect(grantBridge.AEDeterminePermissionToAutomateTarget).toHaveBeenCalledWith(AUTOMATION_BUNDLE_IDS.photos, true);
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });
    expect(await probe()).toBe('green');
  });

  it('syncs photosConnector cached readiness across IPC recheck and envResumeProbeFactory without spawning osascript', async () => {
    seam.runRegistry = makeParkableRegistry('run-photos-1');

    // Seed cached -1743 failure first.
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -1743;
    seam.execFile.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      cb(appleEventsDeniedError('Photos'), '', 'Not authorized to send Apple events to Photos. (-1743)');
      return {};
    });
    await photosModule.photosConnector.execute('probe_access', {});
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'photos_failed',
      errorCode: 'not_authorized',
    });

    // Publish card while denied, then simulate user granting in System Settings.
    const notice = await publishEnvAssistToolNotice({
      toolName: 'photo_archive',
      result: { success: false, error: 'denied', metadata: { code: 'not_authorized' } },
      sessionId: 's-photos',
      runId: 'run-photos-1',
      parkedToolCallId: 'call-photos-1',
      onEvent: () => undefined,
    });
    expect(notice).not.toBeNull();

    let handler: HandlerFn | undefined;
    vi.spyOn(ipcHost, 'handle').mockImplementation((channel, fn) => {
      if (channel === IPC_DOMAINS.ENV_ASSIST) handler = fn;
    });
    let passiveCode: 0 | -1743 = 0;
    const passiveBridge: PassiveBridge = {
      AXIsProcessTrusted: vi.fn(async () => true),
      CGPreflightScreenCaptureAccess: vi.fn(async () => true),
      IOHIDCheckAccess: vi.fn(async () => 1 as const),
      AEDeterminePermissionToAutomateTarget: vi.fn(async () => passiveCode),
      EKAuthorizationStatusForEvents: vi.fn(async () => 3 as const),
    };
    registerEnvAssistHandlers({
      available: () => true,
      open: vi.fn(async () => true),
      findNotice: async (id) => seam.notices.get(id),
      passiveBridge,
      calendarGranted: async () => undefined,
    });

    const execCountBeforeRecheck = seam.execFile.mock.calls.length;
    const recheck = await handler!({} as never, {
      action: 'recheck',
      payload: { noticeId: notice!.id },
    }) as { success: boolean; data: EnvAssistActResult };

    expect(recheck.success).toBe(true);
    expect(recheck.data).toMatchObject({
      status: 'checked',
      outcome: { status: 'granted' },
      notice: { phase: 'resolved', doneKey: 'env.done.photos' },
    });
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });
    expect(seam.execFile.mock.calls.length).toBe(execCountBeforeRecheck);

    // Now test envResumeProbeFactory path: denied cache -> grant in Settings -> probe returns green AND updates cached status.
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -1743;
    seam.execFile.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      cb(appleEventsDeniedError('Photos'), '', 'Not authorized to send Apple events to Photos. (-1743)');
      return {};
    });
    await photosModule.photosConnector.execute('probe_access', {});
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      readiness: 'failed',
      errorCode: 'not_authorized',
    });

    const execCountBeforeResume = seam.execFile.mock.calls.length;
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = 0;
    const probe = envResumeProbeFactory({
      class: 'perm_automation',
      target: 'photos',
      toolCallId: 'call-photos-1',
    });
    expect(await probe()).toBe('green');
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });
    expect(seam.execFile.mock.calls.length).toBe(execCountBeforeResume);

    // Revoking again via passive recheck flips cached status back to failed/not_authorized.
    passiveCode = -1743;
    const deniedNotice: EnvAssistNotice = { ...notice!, id: 'run-photos-2|perm_automation|photos', phase: 'needs_user' };
    seam.notices.set(deniedNotice.id, deniedNotice);
    const recheckDenied = await handler!({} as never, {
      action: 'recheck',
      payload: { noticeId: deniedNotice.id },
    }) as { success: boolean; data: EnvAssistActResult };
    expect(recheckDenied.data.outcome).toEqual({ status: 'denied' });
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'photos_failed',
      errorCode: 'not_authorized',
    });
  });

  it('blocks Bash osascript bypass targeting Photos when Photos access is denied', async () => {
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -1743;
    const refusal = await checkConnectorScriptBypass(
      'Bash',
      { command: `osascript -e 'tell application "Photos" to count every album'` },
      cwd,
      's-photos',
    );
    expect(refusal).toMatchObject({
      success: false,
      metadata: { code: 'CONNECTOR_SCRIPT_BLOCKED', connectorTarget: 'photos' },
    });
  });

  it('bypasses stale cached failure on refreshDeniedNativeConnectors and probe_access once permission is granted', async () => {
    // Step 1: initial probe fails with -1743 and caches denial with errorCode: 'not_authorized'.
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -1743;
    seam.execFile.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      cb(appleEventsDeniedError('Photos'), '', 'Not authorized to send Apple events to Photos. (-1743)');
      return {};
    });

    await photosModule.photosConnector.execute('probe_access', {});
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'photos_failed',
      errorCode: 'not_authorized',
    });

    // Step 2: user enables Photos in System Settings -> refreshDeniedNativeConnectors busts stale cache.
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = 0;
    seam.passiveCalls = [];
    await refreshDeniedNativeConnectors('帮我整理相册里的照片');

    expect(seam.passiveCalls).toContain(AUTOMATION_BUNDLE_IDS.photos);
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });
    expect(photosModule.photosConnector.getCachedStatus?.()?.errorCode).toBeUndefined();

    // Step 3: even a generic "重试" prompt refreshes cached denied Photos.
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -1743;
    seam.execFile.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      cb(appleEventsDeniedError('Photos'), '', 'Not authorized to send Apple events to Photos. (-1743)');
      return {};
    });
    await photosModule.photosConnector.execute('probe_access', {});
    expect(photosModule.photosConnector.getCachedStatus?.()?.readiness).toBe('failed');

    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = 0;
    await refreshDeniedNativeConnectors('重试');
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });

    // Step 4: cached awaiting_permission -> user grants -> chat "retry" refreshes cached status to ready.
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -1744;
    seam.execFile.mockImplementationOnce((_cmd, _args, options, cb) => {
      cb(Object.assign(new Error('Command failed: osascript'), {
        stderr: '',
        killed: true,
        signal: 'SIGTERM',
        code: 'ETIMEDOUT',
      }), '', '');
      void options;
      return {};
    });
    await photosModule.photosConnector.execute('probe_access', {});
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'awaiting_permission',
    });

    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = 0;
    await refreshDeniedNativeConnectors('retry');
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });

    // Step 5: refreshDeniedNativeConnectors is 100% passive (zero osascript for ANY prompt, including
    // "rank the best jazz albums", "Do not open Photos", bare "retry", or explicit Photos retry).
    // When Photos is not running (-600), retry clears stale failed cache back to unchecked so the tool call
    // or explicit probe_access/probe_access runs a fresh probe without prematurely launching Photos.app.
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -1743;
    seam.execFile.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      cb(appleEventsDeniedError('Photos'), '', 'Not authorized to send Apple events to Photos. (-1743)');
      return {};
    });
    await photosModule.photosConnector.execute('probe_access', {});
    expect(photosModule.photosConnector.getCachedStatus?.()?.readiness).toBe('failed');

    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -600;
    seam.passiveCalls = [];
    const callsBeforeChatRefresh = seam.execFile.mock.calls.length;
    for (const unrelated of [
      'continue writing my report',
      'check my mail again',
      'what is allowed in this document?',
    ]) {
      await refreshDeniedNativeConnectors(unrelated);
    }
    expect(seam.passiveCalls).not.toContain(AUTOMATION_BUNDLE_IDS.photos);
    expect(seam.execFile.mock.calls.length).toBe(callsBeforeChatRefresh);

    // Even natural-language prompts containing "albums" / "Photos" never spawn osascript during pre-turn refresh.
    for (const mentionsPhotos of ['rank the best jazz albums', 'Do not open Photos']) {
      photosModule.applyPhotosPassiveAutomationStatus('denied');
      await refreshDeniedNativeConnectors(mentionsPhotos);
      expect(seam.execFile.mock.calls.length).toBe(callsBeforeChatRefresh);
      expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
        connected: false,
        readiness: 'unchecked',
        detailCode: 'unchecked',
      });
    }

    // Bare "retry" under -600 also clears stale failed cache back to unchecked with zero osascript.
    photosModule.applyPhotosPassiveAutomationStatus('denied');
    await refreshDeniedNativeConnectors('retry');
    expect(seam.execFile.mock.calls.length).toBe(callsBeforeChatRefresh);
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: false,
      readiness: 'unchecked',
      detailCode: 'unchecked',
    });

    // Explicit probe_access clears cache and runs a fresh osascript probe -> ready.
    seam.execFile.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      seam.automation[AUTOMATION_BUNDLE_IDS.photos] = 0;
      cb(null, { stdout: '5', stderr: '' });
      return {};
    });
    const refreshed = (await photosModule.photosConnector.execute('probe_access', {})).data;
    expect(seam.execFile.mock.calls.length).toBe(callsBeforeChatRefresh + 1);
    expect(refreshed).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });
  });

  it('settles act(request_grant) immediately without re-prompting when Photos is already granted before click', async () => {
    seam.runRegistry = makeParkableRegistry('run-photos-1');
    // Pre-seed stale denied cache, then user grants in System Settings before clicking card button.
    photosModule.applyPhotosPassiveAutomationStatus('denied');
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      readiness: 'failed',
      errorCode: 'not_authorized',
    });

    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -1744;
    const notice = await publishEnvAssistToolNotice({
      toolName: 'photo_archive',
      result: { success: false, error: 'denied', metadata: { code: 'not_authorized' } },
      sessionId: 's-photos',
      runId: 'run-photos-1',
      parkedToolCallId: 'call-photos-1',
      onEvent: () => undefined,
    });
    expect(notice).not.toBeNull();

    const passiveBridge: PassiveBridge = {
      AXIsProcessTrusted: vi.fn(async () => true),
      CGPreflightScreenCaptureAccess: vi.fn(async () => true),
      IOHIDCheckAccess: vi.fn(async () => 1 as const),
      AEDeterminePermissionToAutomateTarget: vi.fn(async () => 0 as const),
      EKAuthorizationStatusForEvents: vi.fn(async () => 3 as const),
    };
    const grantBridge: PromptingBridge = {
      requestAccessibility: vi.fn(async () => {}),
      CGRequestScreenCaptureAccess: vi.fn(async () => {}),
      IOHIDRequestAccess: vi.fn(async () => {}),
      AEDeterminePermissionToAutomateTarget: vi.fn(async () => {
        throw new Error('must not prompt when already granted');
      }),
      requestFullAccessToEvents: vi.fn(async () => {}),
    };

    let handler: HandlerFn | undefined;
    vi.spyOn(ipcHost, 'handle').mockImplementation((channel, fn) => {
      if (channel === IPC_DOMAINS.ENV_ASSIST) handler = fn;
    });
    registerEnvAssistHandlers({
      available: () => true,
      open: vi.fn(async () => true),
      findNotice: async (id) => seam.notices.get(id),
      passiveBridge,
      grantBridge,
      calendarGranted: async () => undefined,
    });

    const response = await handler!({} as never, {
      action: 'act',
      payload: { noticeId: notice!.id, actionKind: 'request_grant', payload: { pane: 'automation' } },
    }) as { success: boolean; data: EnvAssistActResult };

    expect(response.success).toBe(true);
    expect(response.data).toMatchObject({
      status: 'checked',
      outcome: { status: 'granted' },
      notice: { phase: 'resolved', doneKey: 'env.done.photos' },
    });
    expect(grantBridge.AEDeterminePermissionToAutomateTarget).not.toHaveBeenCalled();
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });
  });

  it('ignores late timed-out refresh and superseded active probe so newer ready status is never overwritten or followed by late osascript', async () => {
    // Part A: passive check hangs past 2s timeout, newer recheck sets ready, late passive -600 resolves afterwards.
    vi.useFakeTimers();
    try {
      photosModule.applyPhotosPassiveAutomationStatus('denied');
      let resolveSlowPassive!: (code: 0 | -1743 | -1744 | -600) => void;
      seam.passiveHook = () => new Promise((resolve) => { resolveSlowPassive = resolve; });

      const callsBefore = seam.execFile.mock.calls.length;
      const refreshPromise = refreshDeniedNativeConnectors('retry photos');
      await vi.advanceTimersByTimeAsync(ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS + 50);
      await refreshPromise;

      // Newer IPC recheck resolves grant -> ready.
      photosModule.applyPhotosPassiveAutomationStatus('granted', { promoteUnchecked: true });
      expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
        connected: true,
        readiness: 'ready',
        detailCode: 'ready',
      });

      // Stale passive response finally settles with -600: must neither launch osascript nor clobber ready.
      resolveSlowPassive(-600);
      await Promise.resolve();
      await Promise.resolve();

      expect(seam.execFile.mock.calls.length).toBe(callsBefore);
      expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
        connected: true,
        readiness: 'ready',
        detailCode: 'ready',
      });
    } finally {
      seam.passiveHook = null;
      vi.useRealTimers();
    }

    // Part B: in-flight probe_access osascript fails late after a newer grant already moved cache to ready.
    photosModule.applyPhotosPassiveAutomationStatus('denied');
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -600;
    let finishLateScript!: () => void;
    seam.execFile.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      finishLateScript = () => cb(appleEventsDeniedError('Photos'), '', 'Not authorized to send Apple events to Photos. (-1743)');
      return {};
    });

    const inFlight = photosModule.photosConnector.execute('probe_access', {});
    // Wait until osascript has been launched.
    await vi.waitFor(() => expect(finishLateScript).toBeTypeOf('function'));
    // Newer grant updates state to ready while the old probe is still running.
    photosModule.applyPhotosPassiveAutomationStatus('granted', { promoteUnchecked: true });
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });

    // Old osascript fails late: must NOT overwrite ready back to failed.
    finishLateScript();
    await inFlight;
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });

    // Part C: late envResumeProbeFactory passive poll (with scope + awaiting_permission) returning -1743
    // must NOT regress newer ready cache AND must NOT emit stale 'declined' to envResumeWaiter.
    photosModule.applyPhotosPassiveAutomationStatus('denied');
    let resolveLateResumePoll!: (code: 0 | -1743 | -1744 | -600) => void;
    seam.passiveHook = () => new Promise((resolve) => { resolveLateResumePoll = resolve; });
    try {
      const resumeProbe = envResumeProbeFactory({
        class: 'perm_automation',
        target: 'photos',
        toolCallId: 'call-photos-late',
        permissionCode: 'awaiting_permission',
      }, { runId: 'run-photos-1', sessionId: 's-photos' });
      const pendingPoll = resumeProbe();
      await vi.waitFor(() => expect(resolveLateResumePoll).toBeTypeOf('function'));
      // Newer grant advances epoch -> ready before old poll resolves.
      photosModule.applyPhotosPassiveAutomationStatus('granted', { promoteUnchecked: true });
      resolveLateResumePoll(-1743);
      const stalePollOutcome = await pendingPoll;
      expect(stalePollOutcome).toEqual({ status: 'green', settleAutomationNotice: true });
      expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
        connected: true,
        readiness: 'ready',
        detailCode: 'ready',
      });

      // When a newer update moved cache to unchecked (undecided), a stale -1743 poll returns 'red', never 'declined'.
      let resolveLatePollUndecided!: (code: 0 | -1743 | -1744 | -600) => void;
      seam.passiveHook = () => new Promise((resolve) => { resolveLatePollUndecided = resolve; });
      const pendingPoll2 = resumeProbe();
      await vi.waitFor(() => expect(resolveLatePollUndecided).toBeTypeOf('function'));
      photosModule.applyPhotosPassiveAutomationStatus('undecided');
      resolveLatePollUndecided(-1743);
      expect(await pendingPoll2).toBe('red');
    } finally {
      seam.passiveHook = null;
    }

    // Part D: ready -> ready re-confirmation advances epoch so earlier in-flight list_albums -1743 cannot clobber ready.
    photosModule.applyPhotosPassiveAutomationStatus('granted', { promoteUnchecked: true });
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });
    const epochBeforeReconfirm = photosModule.getPhotosStateEpoch();
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = 0;
    let rejectLateListAlbums!: () => void;
    seam.execFile.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      rejectLateListAlbums = () => cb(appleEventsDeniedError('Photos'), '', 'Not authorized to send Apple events to Photos. (-1743)');
      return {};
    });
    const pendingList = photosModule.photosConnector.execute('list_albums', {}).catch(() => 'failed');
    await vi.waitFor(() => expect(rejectLateListAlbums).toBeTypeOf('function'));
    // Re-confirming already-ready state must still advance the epoch.
    expect(photosModule.applyPhotosPassiveAutomationStatus('granted', { promoteUnchecked: true })).toBe(true);
    expect(photosModule.getPhotosStateEpoch()).toBeGreaterThan(epochBeforeReconfirm);
    rejectLateListAlbums();
    expect(await pendingList).toBe('failed');
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });

    // Part E: stale recheck returning granted after a newer denial must NOT overwrite denied cache or resolve the card.
    seam.runRegistry = makeParkableRegistry('run-photos-1');
    photosModule.applyPhotosPassiveAutomationStatus('denied');
    const staleNotice: EnvAssistNotice = {
      id: 'run-photos-stale|perm_automation|photos',
      sessionId: 's-photos',
      runId: 'run-photos-1',
      class: 'perm_automation',
      target: { id: 'photos', labelKey: 'env.target.photos' },
      phase: 'needs_user',
      sentenceKey: 'env.sentence.photos',
      action: { kind: 'request_grant', labelKey: 'env.allow.photos', payload: { pane: 'automation' } },
      resume: { mode: 'manual' },
      updatedAt: 1,
    };
    seam.notices.set(staleNotice.id, staleNotice);

    let resolveStaleRecheck!: (code: 0 | -1743) => void;
    const stalePassiveBridge: PassiveBridge = {
      AXIsProcessTrusted: vi.fn(async () => true),
      CGPreflightScreenCaptureAccess: vi.fn(async () => true),
      IOHIDCheckAccess: vi.fn(async () => 1 as const),
      AEDeterminePermissionToAutomateTarget: vi.fn<PassiveBridge['AEDeterminePermissionToAutomateTarget']>(
        () => new Promise<0 | -1743>((resolve) => { resolveStaleRecheck = resolve; }),
      ),
      EKAuthorizationStatusForEvents: vi.fn(async () => 3 as const),
    };
    let staleHandler: HandlerFn | undefined;
    vi.spyOn(ipcHost, 'handle').mockImplementation((channel, fn) => {
      if (channel === IPC_DOMAINS.ENV_ASSIST) staleHandler = fn;
    });
    registerEnvAssistHandlers({
      available: () => true,
      open: vi.fn(async () => true),
      findNotice: async (id) => seam.notices.get(id),
      passiveBridge: stalePassiveBridge,
      calendarGranted: async () => undefined,
    });

    const pendingRecheck = staleHandler!({} as never, {
      action: 'recheck',
      payload: { noticeId: staleNotice.id },
    }) as Promise<{ success: boolean; data: EnvAssistActResult }>;
    await vi.waitFor(() => expect(resolveStaleRecheck).toBeTypeOf('function'));
    // Newer revocation advances epoch -> failed/not_authorized before stale recheck settles.
    photosModule.applyPhotosPassiveAutomationStatus('denied');
    resolveStaleRecheck(0);
    const staleRecheckResult = await pendingRecheck;
    expect(staleRecheckResult.success).toBe(true);
    expect(staleRecheckResult.data.outcome).toEqual({ status: 'denied' });
    expect(staleRecheckResult.data.notice).toMatchObject({
      phase: 'needs_user',
      sentenceKey: 'env.sentence.photosDenied',
      action: { kind: 'open_settings_pane', labelKey: 'env.allow.openSettings', payload: { pane: 'automation' } },
    });
    expect(seam.notices.get(staleNotice.id)).toMatchObject({
      phase: 'needs_user',
      sentenceKey: 'env.sentence.photosDenied',
      action: { kind: 'open_settings_pane', payload: { pane: 'automation' } },
    });
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: false,
      readiness: 'failed',
      detailCode: 'photos_failed',
      errorCode: 'not_authorized',
    });

    // Part F: concurrent passive getStatus() returning granted/undecided while probe_access is in flight
    // (state is unchecked, promoteUnchecked=false) must NOT bump epoch or abort probe_access writing ready.
    photosModule.resetPhotosConnectorReadiness();
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = 0;
    let finishActiveProbe!: () => void;
    seam.execFile.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      finishActiveProbe = () => cb(null, { stdout: '7', stderr: '' });
      return {};
    });
    const probeInFlight = photosModule.photosConnector.execute('probe_access', {});
    await vi.waitFor(() => expect(finishActiveProbe).toBeTypeOf('function'));
    const epochDuringProbe = photosModule.getPhotosStateEpoch();
    // Concurrent background passive getStatus() sees granted while unchecked -> must be a no-op on epoch.
    expect(await photosModule.photosConnector.getStatus()).toMatchObject({ readiness: 'unchecked', detailCode: 'unchecked' });
    expect(photosModule.getPhotosStateEpoch()).toBe(epochDuringProbe);
    // Same for passive undecided while unchecked.
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = -1744;
    expect(await photosModule.photosConnector.getStatus()).toMatchObject({ readiness: 'unchecked', detailCode: 'unchecked' });
    expect(photosModule.getPhotosStateEpoch()).toBe(epochDuringProbe);
    // Active probe finishes and must commit ready (not stuck in unchecked).
    finishActiveProbe();
    const probeResult = await probeInFlight;
    expect(probeResult.data).toMatchObject({ connected: true, readiness: 'ready', detailCode: 'ready' });
    expect(photosModule.photosConnector.getCachedStatus?.()).toMatchObject({
      connected: true,
      readiness: 'ready',
      detailCode: 'ready',
    });

    // Part G: before reads denied -> while deps.open('automation') is in flight, user grants Photos ->
    // settle() catches the epoch advance at top entry and does NOT rewrite the card to photosDenied or skip the run.
    photosModule.applyPhotosPassiveAutomationStatus('denied');
    const raceNotice: EnvAssistNotice = {
      id: 'run-photos-open-race|perm_automation|photos',
      sessionId: 's-photos',
      runId: 'run-photos-1',
      class: 'perm_automation',
      target: { id: 'photos', labelKey: 'env.target.photos' },
      phase: 'needs_user',
      sentenceKey: 'env.sentence.photos',
      parkedToolCallId: 'call-photos-open-race',
      action: { kind: 'request_grant', labelKey: 'env.allow.photos', payload: { pane: 'automation' } },
      resume: { mode: 'auto' },
      updatedAt: 1,
    };
    seam.notices.set(raceNotice.id, raceNotice);
    const continueAfterSkipSpy = vi.fn(async () => undefined);
    const openRaceBridge: PassiveBridge = {
      AXIsProcessTrusted: vi.fn(async () => true),
      CGPreflightScreenCaptureAccess: vi.fn(async () => true),
      IOHIDCheckAccess: vi.fn(async () => 1 as const),
      AEDeterminePermissionToAutomateTarget: vi.fn(async () => -1743 as const),
      EKAuthorizationStatusForEvents: vi.fn(async () => 3 as const),
    };
    let raceHandler: HandlerFn | undefined;
    vi.spyOn(ipcHost, 'handle').mockImplementation((channel, fn) => {
      if (channel === IPC_DOMAINS.ENV_ASSIST) raceHandler = fn;
    });
    registerEnvAssistHandlers({
      available: () => true,
      open: async () => {
        // User turns on Photos permission while Settings is opening -> advances epoch to ready.
        photosModule.applyPhotosPassiveAutomationStatus('granted', { promoteUnchecked: true });
        return true;
      },
      findNotice: async (id) => seam.notices.get(id),
      passiveBridge: openRaceBridge,
      continueAfterSkip: continueAfterSkipSpy,
      calendarGranted: async () => undefined,
    });
    const openRaceRes = await raceHandler!({} as never, {
      action: 'act',
      payload: { noticeId: raceNotice.id, actionKind: 'request_grant', payload: { pane: 'automation' } },
    }) as { success: boolean; data: EnvAssistActResult };
    expect(openRaceRes.success).toBe(true);
    expect(openRaceRes.data.outcome).toEqual({ status: 'granted' });
    expect(openRaceRes.data.notice).toMatchObject({
      phase: 'resolved',
      doneKey: 'env.done.photos',
    });
    expect(seam.notices.get(raceNotice.id)).toMatchObject({
      phase: 'resolved',
      doneKey: 'env.done.photos',
    });
    expect(continueAfterSkipSpy).not.toHaveBeenCalled();
  });

  it('refreshes denied Photos before connector_required and toolScope evaluation in foreground chat entrypoints', async () => {
    // Behavior check: after user enables Photos and retries, refreshing before workbench turn context
    // clears connector_required and keeps photos inside allowedConnectorIds.
    photosModule.applyPhotosPassiveAutomationStatus('denied');
    expect(await resolveConnectorRequiredForTurn(undefined, { selectedConnectorIds: ['photos'] }))
      .toEqual([expect.objectContaining({ id: 'photos' })]);

    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = 0;
    await refreshDeniedNativeConnectors('重试');

    expect(await resolveConnectorRequiredForTurn(undefined, { selectedConnectorIds: ['photos'] })).toEqual([]);
    expect(buildWorkbenchToolScope({ selectedConnectorIds: ['photos'] })?.allowedConnectorIds).toContain('photos');

    // Static ordering contract across all three foreground entrypoints (agentAppService sendMessage &
    // interruptAndContinue, and web routes/agent): refreshDeniedNativeConnectors runs before connector checks.
    const appServiceSrc = readFileSync(join(process.cwd(), 'src/host/app/agentAppService.ts'), 'utf8');
    const firstRefresh = appServiceSrc.indexOf('await refreshDeniedNativeConnectors(envelope.content)');
    const firstEmit = appServiceSrc.indexOf('await this.emitConnectorRequired(');
    expect(firstRefresh).toBeGreaterThan(-1);
    expect(firstRefresh).toBeLessThan(firstEmit);

    const secondRefresh = appServiceSrc.indexOf('await refreshDeniedNativeConnectors(envelope.content)', firstRefresh + 1);
    const secondEmit = appServiceSrc.indexOf('await this.emitConnectorRequired(', firstEmit + 1);
    expect(secondRefresh).toBeGreaterThan(firstEmit);
    expect(secondRefresh).toBeLessThan(secondEmit);

    const webAgentSrc = readFileSync(join(process.cwd(), 'src/web/routes/agent.ts'), 'utf8');
    const webRefresh = webAgentSrc.indexOf('await refreshDeniedNativeConnectors(prompt)');
    const webScope = webAgentSrc.indexOf('config.toolScope = buildWorkbenchToolScope(body.context)');
    const webConnectorRequired = webAgentSrc.indexOf('const connectorRequired = await resolveConnectorRequiredForTurn(');
    expect(webRefresh).toBeGreaterThan(-1);
    expect(webRefresh).toBeLessThan(webScope);
    expect(webRefresh).toBeLessThan(webConnectorRequired);
  });

  it('isolates Photos readiness reset and probe from Reminders EventKit data refusal and Mail passive state', async () => {
    // Establish Reminders EventKit data refusal: Automation granted (0), Reminders data access denied (2).
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = 0;
    seam.remindersDataStatus = 2;
    expect(await readPassiveAutomationStatus(AUTOMATION_BUNDLE_IDS.reminders)).toBe('granted');
    expect(isDataAccessRefused(AUTOMATION_BUNDLE_IDS.reminders)).toBe(true);
    expect(isNativeAutomationFailure('reminders', 'not_authorized')).toBe(false);

    // Also establish Mail denied state.
    seam.automation[AUTOMATION_BUNDLE_IDS.mail] = -1743;
    await mailConnector.getStatus();
    expect(mailConnector.getCachedStatus?.()).toMatchObject({ readiness: 'failed', errorCode: 'not_authorized' });

    // Running Photos probe_access and resetPhotosConnectorReadiness must NOT erase Reminders or Mail state.
    seam.automation[AUTOMATION_BUNDLE_IDS.photos] = 0;
    seam.execFile.mockImplementationOnce((_cmd, _args, _opts, cb) => {
      cb(null, { stdout: '2', stderr: '' });
      return {};
    });
    await photosModule.photosConnector.execute('probe_access', {});
    photosModule.resetPhotosConnectorReadiness();

    expect(isDataAccessRefused(AUTOMATION_BUNDLE_IDS.reminders)).toBe(true);
    expect(isNativeAutomationFailure('reminders', 'not_authorized')).toBe(false);
    expect(mailConnector.getCachedStatus?.()).toMatchObject({ readiness: 'failed', errorCode: 'not_authorized' });
  });

  it('preserves adjacent mail and reminders refreshDeniedNativeConnectors behavior', async () => {
    seam.automation[AUTOMATION_BUNDLE_IDS.mail] = -1743;
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = -1743;
    await mailConnector.getStatus();
    await remindersConnector.getStatus();
    expect(mailConnector.getCachedStatus?.()).toMatchObject({ readiness: 'failed', errorCode: 'not_authorized' });
    expect(remindersConnector.getCachedStatus?.()).toMatchObject({ readiness: 'failed', errorCode: 'not_authorized' });

    seam.automation[AUTOMATION_BUNDLE_IDS.mail] = 0;
    seam.automation[AUTOMATION_BUNDLE_IDS.reminders] = 0;
    await refreshDeniedNativeConnectors('查看我的邮件和提醒事项');

    expect(mailConnector.getCachedStatus?.()).toMatchObject({ connected: true, readiness: 'ready' });
    expect(remindersConnector.getCachedStatus?.()).toMatchObject({ readiness: 'unchecked' });
  });
});
