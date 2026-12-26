import { normalizeStandaloneMessagePayload } from '../../../../src/renderer/hooks/agent/effects/streamEventNormalizers';
// Evidence class: hermetic-protocol (SQLite durable kernel + production engine/resolver/mail_draft tool/continuation/IPC; fake Mail connector + fake TCC bridge).
// N-ENV-ASSIST-S3-RESUME-REST2: a refused Mail draft parks the run; after the grant the host records a plain
// "not run" result for the parked call and resumes the same run; the model saves the draft exactly once.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import type { Message } from '../../../../src/shared/contract';
import type { PassiveBridge, RemindersDataBridge } from '../../../../src/host/permissions/envAssist/probes/types';

const store = vi.hoisted(() => ({ bridge: null as (PassiveBridge & Partial<RemindersDataBridge>) | null, db: {} as Record<string, unknown>, classifierFails: false, persistNotice: false, remindersData: undefined as 'pending' | 'refused' | undefined }));
vi.mock('../../../../src/host/tools/toolPermissionClassification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/tools/toolPermissionClassification')>();
  return { ...actual, resolveToolPermissionClassification: async (...args: Parameters<typeof actual.resolveToolPermissionClassification>) => {
    if (store.classifierFails) throw new Error('fixture classifier failure');
    return actual.resolveToolPermissionClassification(...args);
  } };
});
vi.mock('../../../../src/host/services/core/databaseService', () => ({ getDatabase: () => store.db }));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => (store.db.getMessages as ((id: string) => Message[]) | undefined)?.(sessionId) ?? [],
    addMessageToSession: async (id: string, message: Message) => {
      if (!store.persistNotice) return;
      const get = store.db.getMessages as (sid: string) => Message[];
      if (get(id).some((m) => m.id === message.id)) {
        (store.db.updateMessage as (mid: string, m: Message, sid: string) => void)(message.id, message, id);
      } else {
        (store.db.addMessage as (sid: string, m: Message) => void)(id, message);
      }
    },
  }),
}));
vi.mock('../../../../src/host/connectors/native/passiveAutomation', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/host/connectors/native/passiveAutomation')>(),
  isDataAccessPending: () => store.remindersData === 'pending',
  isDataAccessRefused: () => store.remindersData === 'refused',
}));
const emitted = vi.hoisted(() => [] as Array<{ type: string; data?: unknown }>);
vi.mock('../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({ emitExternalAgentEvent: (_session: string, event: { type: string; data?: unknown }) => { emitted.push(event); } }));
vi.mock('../../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true, openEnvSettings: vi.fn(async () => true) }));
// Only the bridge handle is faked; with no bridge the real resolver runs so its degrade log is the evidence.
vi.mock('../../../../src/host/permissions/envAssist/shellBridge/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/permissions/envAssist/shellBridge/client')>();
  return { ...actual, canRequestEnvGrant: async () => store.bridge !== null, resolveShellBridgeClientFromEnv: (...args: Parameters<typeof actual.resolveShellBridgeClientFromEnv>) => (store.bridge ? {} as never : actual.resolveShellBridgeClientFromEnv(...args)) };
});
vi.mock('../../../../src/host/permissions/envAssist/probes/shellPassiveBridge', () => ({
  createShellPassiveBridge: () => store.bridge && {
    ...store.bridge,
    AEDeterminePermissionToAutomateTarget: (id: string, ask: false) => store.bridge!.AEDeterminePermissionToAutomateTarget(id, ask),
    EKAuthorizationStatusForReminders: () => store.bridge?.EKAuthorizationStatusForReminders?.() ?? Promise.resolve(-1),
  },
}));
const { info, warn } = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock('../../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/host/services/infra/logger')>(),
  createLogger: () => ({ debug: vi.fn(), info, error: vi.fn(), warn }),
}));

import { harness, databasePorts, MAIL_DRAFT_ARGS } from './envResumeHarness';
import { registerEnvResumeContinuer } from '../../../../src/host/runtime/envResumeWaiter';
import { ENV_RESUME_POLL_INTERVAL_MS, ENV_RESUME_TIMEOUT_MS, PARKED_CALL_APPROVAL_TTL_MS } from '../../../../src/shared/constants/envResume';
import { envResumeProbeFactory, registerEnvAssistHandlers } from '../../../../src/host/ipc/envAssist.ipc';
import { ipcHost, type HandlerFn } from '../../../../src/host/platform';
import { getPermissionModeManager } from '../../../../src/host/permissions/modes';
import { resolveStoredRunTerminalConclusion } from '../../../../src/host/task/runTerminalConclusion';
import type { EnvAssistNotice } from '../../../../src/shared/contract/envAssist';

const asked: string[] = [];
const mailBridge = (code: 0 | -1743 | -1744): PassiveBridge => ({
  AXIsProcessTrusted: async () => false, CGPreflightScreenCaptureAccess: async () => false, IOHIDCheckAccess: async () => 1,
  AEDeterminePermissionToAutomateTarget: async (bundleId: string) => { asked.push(bundleId); return code; },
  EKAuthorizationStatusForEvents: async () => 0,
});

let fixture: Awaited<ReturnType<typeof harness>> | undefined;
let workspace = '';
afterEach(() => {
  const cards = fixture?.approvalCardDetails();
  fixture?.close(); fixture = undefined; registerEnvResumeContinuer(null); vi.useRealTimers(); vi.restoreAllMocks();
  warn.mockClear(); info.mockClear(); store.classifierFails = false; store.persistNotice = false; store.remindersData = undefined;
  store.bridge = null; asked.length = 0; emitted.length = 0;
  if (workspace) rmSync(workspace, { recursive: true, force: true });
  for (const card of cards ?? []) expect(card).not.toHaveProperty('approvedBeforeRestart');
});

async function parkedMail() {
  vi.useFakeTimers();
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'env-resume-mail-')));
  fixture = await harness(workspace, ':memory:', false, false, true);
  store.db = databasePorts.current;
  return fixture;
}
async function settled(f: NonNullable<typeof fixture>) {
  const stopped = () => warn.mock.calls.some(([message, data]) => message === 'Environment auto-continue stopped'
    && (data as { reason?: string } | undefined)?.reason !== 'timeout');
  await vi.waitFor(() => expect(f.counts().resumes > 0 || stopped()).toBe(true), { timeout: 5000 });
  await f.resumeIdle();
}
const toolTexts = (f: NonNullable<typeof fixture>) => f.messages().filter((m) => m.role === 'tool').flatMap((m) => m.toolResults ?? []);

describe('② a refused Mail draft parks the run and shows the Mail card', () => {
  it('parks with interruptCause env_blocked / target mail, no tool result for the model, card is perm_automation', async () => {
    const f = await parkedMail();
    f.wire(async () => 'red');
    const { emitted } = await f.park();
    const envelope = await f.repository.get('env-run');
    process.stdout.write(`DURABLE_ENVELOPE ${JSON.stringify(envelope)}\n`);
    expect(envelope).toMatchObject({ status: 'waiting', interruptCause: 'env_blocked', envBlocked: { class: 'perm_automation', target: 'mail', toolCallId: 'env-call' } });
    expect(toolTexts(f)).toHaveLength(0);
    const card = emitted.find((e) => e.type === 'env_assist_notice')?.data as { phase: string };
    process.stdout.write(`CARD ${JSON.stringify(card)}\n`);
    expect(card).toMatchObject({ class: 'perm_automation', phase: 'needs_user', parkedToolCallId: 'env-call', target: { id: 'mail' } });
    expect(f.mailSaved()).toEqual({ attempts: 1, saved: 0 });
  });
});

describe('③ the grant resumes the same run; the draft is saved once, without a new user message', () => {
  it('records a plain not-run result for the parked call, then exactly one mail_draft succeeds', async () => {
    const f = await parkedMail();
    let granted = false;
    f.wire(async () => granted ? 'green' : 'red');
    await f.park();
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    expect(f.counts().resumes).toBe(0);
    f.green(); granted = true;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await settled(f);
    expect(warn).not.toHaveBeenCalledWith('Environment auto-continue stopped', expect.anything());
    const results = toolTexts(f);
    process.stdout.write(`TOOL_RESULTS ${JSON.stringify(results)}\n`);
    const parked = results.find((r) => r.toolCallId === 'env-call')!;
    expect(parked.success).toBe(false);
    expect(parked.error).toContain('not run: Mail automation permission was missing');
    expect(parked.error).toContain('nothing was saved');
    expect(parked.error).toContain('now granted');
    expect(parked.error).toContain('Call this tool again once with the same arguments');
    expect(parked.error).not.toContain('crashed');
    expect(results.filter((r) => r.toolCallId === 'env-call-2' && r.success)).toHaveLength(1);
    expect(f.mailSaved()).toEqual({ attempts: 2, saved: 1 });
    expect(f.messages().filter((m) => m.role === 'user')).toHaveLength(1);
    expect((await f.repository.get('env-run'))?.status).toBe('completed');
  });

  async function resumed(setup?: (f: NonNullable<typeof fixture>) => void, manual = false) {
    const f = await parkedMail();
    setup?.(f);
    f.wire(async () => manual ? 'red' : 'green');
    await f.park();
    if (manual) {
      // The probe stays red past the auto-continue window and the credential's lifetime; the user comes back and presses Continue.
      await vi.advanceTimersByTimeAsync(PARKED_CALL_APPROVAL_TTL_MS + 1);
      f.green();
      await f.continueRun();
    } else {
      f.green();
      await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    }
    await settled(f);
    return f;
  }

  it('⑤ the user sees exactly one approval card for the one draft: the parked call\'s confirmation is used once by the resumed identical call', async () => {
    const f = await resumed();
    const reissued = toolTexts(f).find((r) => r.toolCallId === 'env-call-2');
    process.stdout.write(`APPROVAL_PROMPTS reissued=${JSON.stringify(reissued)}\n`);
    expect(reissued?.success).toBe(true);
    process.stdout.write(`APPROVAL_CARDS ${JSON.stringify(f.approvalCards())}\n`);
    expect(f.approvalCards()).toEqual(['mail_draft']);
    expect(f.mailSaved()).toEqual({ attempts: 2, saved: 1 });
    const notice = emitted.find((e) => e.type === 'env_assist_notice')?.data as { sentenceKey: string; phase: string };
    process.stdout.write(`REUSE_NOTICE ${JSON.stringify(notice)}\n`);
    expect(notice).toMatchObject({ sentenceKey: 'env.reused.mail', phase: 'resolved' });
    const message = emitted.find((e) => e.type === 'message' && (e.data as { role?: string })?.role === 'assistant')?.data;
    expect(normalizeStandaloneMessagePayload(message)).not.toBeNull();
    const settledDraft = f.messages().find((m) => m.id.includes(':interrupted-tool-result:env-call'));
    expect(emitted).toContainEqual({
      type: 'message',
      data: expect.objectContaining({ id: settledDraft?.id, toolResults: settledDraft?.toolResults }),
    });
  });

  it('a changed recipient / subject / body asks again (2 cards)', async () => {
    for (const change of [{ to: ['b@acme.com'] }, { subject: 'Rollback plan!' }, { content: 'Steps to roll back' }, { attachments: ['/tmp/meeting.txt'] }]) {
      const f = await resumed((x) => { x.reissue.args = { ...MAIL_DRAFT_ARGS, ...change }; });
      expect(f.approvalCards()).toEqual(['mail_draft', 'mail_draft']);
      for (const card of f.approvalCardDetails()) expect(card).not.toHaveProperty('approvedBeforeRestart');
      expect(emitted.filter((e) => e.type === 'env_assist_notice')).toHaveLength(0);
      f.close(); fixture = undefined; registerEnvResumeContinuer(null); emitted.length = 0;
    }
  });

  it('the credential is gone after the resumed call used it: a third identical call asks (2 cards)', async () => {
    const f = await resumed((x) => { x.reissue.twice = true; });
    expect(f.approvalCards()).toEqual(['mail_draft', 'mail_draft']);
  });

  it('a different run does not match (2 cards)', async () => {
    const f = await resumed((x) => { x.reissue.runId = 'other-run'; });
    expect(f.approvalCards()).toEqual(['mail_draft', 'mail_draft']);
  });

  it('a skill-preapproved parked call cannot create a reusable card approval', async () => {
    const f = await resumed((x) => { x.reissue.preapproveInitial = true; });
    expect(f.approvalCards()).toEqual(['mail_draft']);
  });

  it('mail_send never reuses the draft approval (2 cards)', async () => {
    const f = await resumed((x) => { x.reissue.tool = 'mail_send'; });
    expect(f.approvalCards()).toEqual(['mail_draft', 'mail_send']);
  });

  it('a classifier failure cannot consume the parked approval (2 cards)', async () => {
    const f = await parkedMail();
    // The probe stays red until the classifier fault is armed, so no resume can race ahead of it.
    let granted = false;
    f.wire(async () => granted ? 'green' : 'red');
    await f.park();
    store.classifierFails = true;
    f.green(); granted = true;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await settled(f);
    // settled() returns when the resume starts; the second card is emitted a tick later.
    await vi.waitFor(() => expect(f.approvalCards()).toEqual(['mail_draft', 'mail_draft']), { timeout: 5000 });
  });

  it('a forced approval gate still asks again (2 cards)', async () => {
    const f = await resumed((x) => { x.reissue.force = true; });
    expect(f.approvalCards()).toEqual(['mail_draft', 'mail_draft']);
  });

  it('model parameters cannot forge approvedBeforeRestart on a card', async () => {
    const f = await resumed((x) => {
      x.reissue.preapproveInitial = true;
      x.reissue.args = { ...MAIL_DRAFT_ARGS, approvedBeforeRestart: true };
    });
    expect(f.approvalCardDetails()).toEqual([{ tool: 'mail_draft' }]);
  });

  it('an expired credential (10 minutes after the confirmation) asks again (2 cards)', async () => {
    const f = await resumed(undefined, true);
    expect(f.approvalCards()).toEqual(['mail_draft', 'mail_draft']);
    expect(f.mailSaved().saved).toBe(1);
  });
});

describe('① probe factory and bridge-less web build', () => {
  it('target mail resolves to com.apple.mail on the passive bridge (granted → green, refused → red, undecided → red)', async () => {
    store.bridge = mailBridge(0);
    const block = { class: 'perm_automation' as const, target: 'mail', toolCallId: 'c' };
    expect(await envResumeProbeFactory(block)()).toBe('green');
    store.bridge = mailBridge(-1743);
    expect(await envResumeProbeFactory(block)()).toBe('red');
    store.bridge = mailBridge(-1744);
    expect(await envResumeProbeFactory(block)()).toBe('red');
    expect(new Set(asked)).toEqual(new Set(['com.apple.mail']));
  });

  it('without a native bridge the degrade is logged with its reason, the run stops waiting, manual Continue still works', async () => {
    const saved = { ...process.env };
    delete process.env.CODE_AGENT_SHELL_BRIDGE_URL; delete process.env.CODE_AGENT_SHELL_BRIDGE_TOKEN;
    try {
      const f = await parkedMail();
      f.wire(envResumeProbeFactory({ class: 'perm_automation', target: 'mail', toolCallId: 'env-call' }));
      await f.park();
      await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS * 2);
      const lines = warn.mock.calls.filter(([m]) => String(m).startsWith('env_assist_bridge:no_shell'));
      process.stdout.write(`DEGRADE_LOG ${JSON.stringify(lines)}\n`);
      expect(lines.map(([m]) => m)).toContain('env_assist_bridge:no_shell');
      expect(lines.find(([m]) => m === 'env_assist_bridge:no_shell_reason')?.[1]).toMatchObject({ reason: expect.stringMatching(/^[a-z_]+$/) });
      expect(f.counts().resumes).toBe(0);
      expect((await f.repository.get('env-run'))?.status).toBe('waiting');
      await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS + 1);
      f.green();
      await f.continueRun();
      await settled(f);
      expect(f.mailSaved().saved).toBe(1);
    } finally { Object.assign(process.env, saved); }
  });
});

const automationTools = ['mail', 'mail_draft', 'mail_send', 'reminders', 'reminders_create', 'reminders_update', 'reminders_delete'];

async function automationFixture(tool: string, code: string, blockLookup = false) {
  vi.useFakeTimers();
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'env-resume-automation-')));
  fixture = await harness(workspace, ':memory:', false, false, false, undefined, undefined, {
    automation: { tool, code, blockLookup, write: tool !== 'mail' && tool !== 'reminders' },
  });
  store.db = databasePorts.current;
  store.persistNotice = true;
  fixture.wireFactory(envResumeProbeFactory);
  return fixture;
}

function permissionCards(f: NonNullable<typeof fixture>) {
  return f.messages().flatMap((m) => m.metadata?.envAssist ? [m.metadata.envAssist] : []);
}

async function grantAutomation(f: NonNullable<typeof fixture>) {
  store.bridge = { ...mailBridge(0), EKAuthorizationStatusForReminders: async () => 3 };
  f.green();
  await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
  await settled(f);
}

describe('Mail and Reminders Automation: production resolver and continuation', () => {
  for (const code of ['not_authorized', 'awaiting_permission']) {
    it.each(automationTools)('parks %s on ' + code, async (tool) => {
      store.bridge = mailBridge(code === 'not_authorized' ? -1743 : -1744);
      const f = await automationFixture(tool, code);
      await f.park();
      const target = tool.startsWith('mail') ? 'mail' : 'reminders';
      expect((await f.repository.get('env-run'))?.envBlocked).toMatchObject({ class: 'perm_automation', target, toolCallId: 'env-call' });
      expect(permissionCards(f)).toEqual([expect.objectContaining({ target: { id: target, labelKey: `env.target.${target}` }, parkedToolCallId: 'env-call' })]);
      expect(permissionCards(f)[0].sentenceKey).toBe(`env.sentence.${target}${code === 'not_authorized' ? 'Denied' : ''}`);
      expect(toolTexts(f)).toHaveLength(0);
    });
  }

  it.each(['mail', 'reminders'])('replays %s once and publishes the stored result without a second approval', async (tool) => {
    store.bridge = mailBridge(-1744);
    const f = await automationFixture(tool, 'awaiting_permission');
    await f.park();
    await grantAutomation(f);
    expect(f.counts()).toMatchObject({ resumes: 1, seenCalls: ['env-call', 'env-call'] });
    expect(info).toHaveBeenCalledWith('Environment auto-continue armed', expect.objectContaining({ target: tool }));
    expect(info).toHaveBeenCalledWith('Environment auto-continue continuing', expect.objectContaining({ target: tool }));
    expect(f.approvalCards()).toEqual([tool]);
    expect(toolTexts(f)).toEqual([expect.objectContaining({ toolCallId: 'env-call', success: true })]);
    const receipt = f.messages().find((m) => m.id.includes(':replayed-tool-result:'));
    expect(emitted).toContainEqual({ type: 'message', data: expect.objectContaining({ id: receipt?.id, toolResults: receipt?.toolResults }) });
    expect(permissionCards(f)).toEqual([expect.objectContaining({ phase: 'resolved' })]);
  });

  it.each(['mail_send', 'reminders_create', 'reminders_update', 'reminders_delete'])('%s asks again after grant and is never replayed', async (tool) => {
    store.bridge = mailBridge(-1744);
    const f = await automationFixture(tool, 'awaiting_permission');
    await f.park();
    await grantAutomation(f);
    expect(f.approvalCards()).toEqual([tool, tool]);
    expect(f.approvalCardDetails().at(-1)).toMatchObject({ forceConfirm: true });
    expect(f.counts()).toMatchObject({ resumes: 1, seenCalls: ['env-call', 'env-call-2'] });
    expect(toolTexts(f)).toMatchObject([
      { toolCallId: 'env-call', success: false, error: expect.stringContaining('call this tool again once with the same arguments') },
      { toolCallId: 'env-call-2', success: true },
    ]);
    const settledReceipt = f.messages().find((m) => m.id.includes(':interrupted-tool-result:env-call'));
    expect(settledReceipt?.toolResults?.[0]?.metadata).toMatchObject({ code: 'ENV_BLOCKED_NOT_RUN', executionStarted: false });
    expect(emitted).toContainEqual({
      type: 'message',
      data: expect.objectContaining({ id: settledReceipt?.id, toolResults: settledReceipt?.toolResults }),
    });
  });

  it.each(['awaiting_permission', 'not_authorized'])('parks before confirmation when the delete preview lookup gives %s', async (code) => {
    store.bridge = mailBridge(code === 'not_authorized' ? -1743 : -1744);
    const f = await automationFixture('reminders_delete', code, true);
    await f.park();
    expect(f.approvalCards()).toEqual([]);
    expect(f.counts().seenCalls).toEqual([]);
    await grantAutomation(f);
    expect(f.approvalCards()).toEqual(['reminders_delete']);
    expect(f.counts().seenCalls).toEqual(['env-call-2']);
    expect(toolTexts(f).find((r) => r.toolCallId === 'env-call')?.error).toContain('not run:');
  });

  it.each(['reminders_update', 'reminders_delete'] as const)('does not park %s when the user declines Automation during the approval preview lookup', async (tool) => {
    let calls = 0;
    store.bridge = {
      ...mailBridge(-1744),
      AEDeterminePermissionToAutomateTarget: async (bundleId: string) => {
        asked.push(bundleId);
        calls += 1;
        return calls === 1 ? -1744 : -1743;
      },
    };
    const f = await automationFixture(tool, 'not_authorized', true);
    const { ctx, results } = await f.park(undefined, false);
    expect(ctx.control.isCancelled).toBe(false);
    expect(f.approvalCards()).toEqual([]);
    expect(f.counts().seenCalls).toEqual([]);
    expect(results).toEqual([expect.objectContaining({
      toolCallId: 'env-call',
      success: false,
      metadata: expect.objectContaining({
        envAssist: expect.objectContaining({ sentenceKey: 'env.sentence.remindersDenied', resume: { mode: 'manual' } }),
      }),
    })]);
    expect((results[0]?.metadata as { envAssist?: Record<string, unknown> })?.envAssist).not.toHaveProperty('parkedToolCallId');
  });

  it.each(['mail', 'reminders'])('settles an expired %s read as not run and asks again through the normal path', async (tool) => {
    store.bridge = mailBridge(-1744);
    const f = await automationFixture(tool, 'awaiting_permission');
    await f.park();
    await vi.advanceTimersByTimeAsync(PARKED_CALL_APPROVAL_TTL_MS + 1);
    store.bridge = { ...mailBridge(0), EKAuthorizationStatusForReminders: async () => 3 };
    f.green();
    f.reissue.args = { action: tool === 'mail' ? 'list_messages' : 'list_reminders', limit: 3 };
    await f.continueRun();
    await settled(f);
    expect(f.approvalCards()).toEqual([tool, tool]);
    expect(f.counts().seenCalls).toEqual(['env-call', 'env-call-2']);
    expect(toolTexts(f)[0]?.error).toContain('not run: this read still needs confirmation');
    expect(toolTexts(f)[0]?.metadata).toMatchObject({ code: 'ENV_BLOCKED_NOT_RUN', executionStarted: false });
  });

  it('a late TCC refusal settles the parked call and card exactly once, without dispatching the write', async () => {
    store.bridge = mailBridge(-1744);
    const f = await automationFixture('reminders_update', 'awaiting_permission');
    await f.park();
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    expect(f.counts().resumes).toBe(0);
    store.bridge = mailBridge(-1743);
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS * 2);
    await settled(f);
    expect(f.counts()).toMatchObject({ resumes: 1, seenCalls: ['env-call'] });
    expect(toolTexts(f)).toEqual([expect.objectContaining({
      success: false,
      error: expect.stringContaining('tell the user which part was skipped'),
      metadata: expect.objectContaining({ code: 'ENV_BLOCKED_NOT_RUN', executionStarted: false }),
    })]);
    const settledReceipt = f.messages().find((m) => m.id.includes(':interrupted-tool-result:env-call'));
    expect(emitted).toContainEqual({
      type: 'message',
      data: expect.objectContaining({ id: settledReceipt?.id, toolResults: settledReceipt?.toolResults }),
    });
    expect(permissionCards(f)).toEqual([expect.objectContaining({ sentenceKey: 'env.sentence.remindersDenied', resume: { mode: 'manual' } })]);
    expect(permissionCards(f)[0]).not.toHaveProperty('parkedToolCallId');
  });

  it('a non-durable run receives the ordinary pending failure and no parked card', async () => {
    const f = await automationFixture('mail', 'awaiting_permission');
    const { results, emitted, ctx } = await f.runUnparkable();
    expect(ctx.control.isCancelled).toBe(false);
    expect(results).toEqual([expect.objectContaining({ success: false, metadata: expect.objectContaining({ code: 'awaiting_permission' }) })]);
    expect(emitted.find((e) => e.type === 'env_assist_notice')?.data).not.toHaveProperty('parkedToolCallId');
  });

  it('an ordinary write timeout does not park or show an Automation card', async () => {
    const f = await automationFixture('mail_send', 'timeout');
    const { ctx, results, emitted } = await f.park(undefined, false);
    expect(ctx.control.isCancelled).toBe(false);
    expect(results).toEqual([expect.objectContaining({ success: false, metadata: expect.objectContaining({ code: 'timeout' }) })]);
    expect(emitted.some((e) => e.type === 'env_assist_notice')).toBe(false);
  });

  it.each(['pending', 'refused'] as const)('Reminders data %s neither parks nor shows an Automation card', async (data) => {
    store.remindersData = data;
    store.bridge = { ...mailBridge(0), EKAuthorizationStatusForReminders: async () => data === 'pending' ? 0 : 2 };
    const f = await automationFixture('reminders_update', data === 'pending' ? 'awaiting_permission' : 'not_authorized');
    const { ctx, results, emitted } = await f.park(undefined, false);
    expect(ctx.control.isCancelled).toBe(false);
    expect(emitted.some((e) => e.type === 'env_assist_notice')).toBe(false);
    if (data === 'refused') expect(results[0]?.userMessage).toMatch(/隐私与安全性 > 提醒事项|Privacy & Security > Reminders/);
    // Refused data is no grant. Data whose answer is not in yet is asked for by using Reminders: a parked run may go on.
    expect(await envResumeProbeFactory({ class: 'perm_automation', target: 'reminders', toolCallId: 'env-call' })()).toBe(data === 'refused' ? 'red' : 'green');
  });

  // 2026-12-26 real run on a device never asked about the reminders data: the user allowed Automation on the card and the
  // run stayed parked, because nothing raised the second question. Only using Reminders raises it.
  it('Reminders: Automation allowed while the data answer is not in yet continues the run once, and the read is what asks', async () => {
    store.bridge = mailBridge(-1744);
    const f = await automationFixture('reminders', 'awaiting_permission');
    await f.park();
    store.bridge = { ...mailBridge(0), EKAuthorizationStatusForReminders: async () => 0 };
    store.remindersData = 'pending';
    f.green();
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await settled(f);
    expect(info).toHaveBeenCalledWith('Environment auto-continue continuing', expect.objectContaining({ target: 'reminders' }));
    expect(f.counts()).toMatchObject({ resumes: 1, seenCalls: ['env-call', 'env-call'] });
    expect(toolTexts(f)).toEqual([expect.objectContaining({ toolCallId: 'env-call', success: true })]);
    expect(permissionCards(f)).toEqual([expect.objectContaining({ phase: 'resolved' })]);
  });

  it('Reminders: data refused is still no grant, so the run stays parked on its card', async () => {
    store.bridge = mailBridge(-1744);
    const f = await automationFixture('reminders', 'awaiting_permission');
    await f.park();
    store.bridge = { ...mailBridge(0), EKAuthorizationStatusForReminders: async () => 2 };
    store.remindersData = 'refused';
    f.green();
    await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS + 1);
    expect(info).not.toHaveBeenCalledWith('Environment auto-continue continuing', expect.anything());
    expect(f.counts().resumes).toBe(0);
    expect(await f.repository.get('env-run')).toMatchObject({ status: 'waiting', interruptCause: 'env_blocked' });
    expect(permissionCards(f)).toEqual([expect.objectContaining({ phase: 'needs_user' })]);
  });
});

describe('a parked Mail draft whose card click is refused', () => {
  async function refusedOnCard() {
    const f = await parkedMail();
    f.reissue.declinedByUser = true;
    f.wire(async () => 'red');
    const { emitted: parkedEvents } = await f.park();
    const parkedCard = parkedEvents.find((e) => e.type === 'env_assist_notice')!.data as EnvAssistNotice;
    // Not answered yet when the run parked, so the card's button can still bring up the system dialog.
    const card: EnvAssistNotice = { ...parkedCard, action: { kind: 'request_grant', labelKey: 'env.allow.mail', payload: { pane: 'automation' } } };
    let code: -1743 | -1744 = -1744;
    let resumedRun: ReturnType<typeof f.continueRun> | undefined;
    let handler: HandlerFn | undefined;
    vi.spyOn(ipcHost, 'handle').mockImplementation((_channel, fn) => { handler = fn; });
    const refuse = async () => { code = -1743; store.bridge = mailBridge(-1743); };
    registerEnvAssistHandlers({
      available: () => true, open: async () => true, sleep: async () => undefined,
      passiveBridge: { ...mailBridge(0), AEDeterminePermissionToAutomateTarget: async () => code },
      grantBridge: {
        requestAccessibility: async () => undefined, CGRequestScreenCaptureAccess: async () => undefined, IOHIDRequestAccess: async () => undefined,
        requestFullAccessToEvents: async () => undefined, AEDeterminePermissionToAutomateTarget: refuse,
      },
      continueAfterSkip: async () => { await (resumedRun = f.continueRun({ expectedRunId: 'env-run' })); },
      findNotice: async () => card,
    });
    await handler!({} as never, { action: 'act', payload: { noticeId: card.id, actionKind: 'request_grant', payload: { pane: 'automation' } } });
    await vi.waitFor(() => expect(resumedRun).toBeDefined());
    await resumedRun;
    await f.resumeIdle();
    const parked = toolTexts(f).find((r) => r.toolCallId === 'env-call')!;
    process.stdout.write(`PARKED_REFUSED ${JSON.stringify(toolTexts(f))}\n`);
    expect(parked).toMatchObject({ success: false, error: expect.stringContaining('not run because the user declined') });
    expect(toolTexts(f).find((r) => r.toolCallId === 'env-call-2')).toMatchObject({ success: false });
    expect(f.mailSaved()).toEqual({ attempts: 1, saved: 0 });
    return resolveStoredRunTerminalConclusion('env-session', 'env-run');
  }

  it('ends as completed when the user was at the run, also after the model tries the draft again', async () => {
    expect(await refusedOnCard()).toEqual({ status: 'completed' });
  });

  it('stays a failure in a scheduled session', async () => {
    const scheduled = vi.spyOn(getPermissionModeManager(), 'isUnattendedSession').mockReturnValue(true);
    try {
      expect(await refusedOnCard()).toEqual({ status: 'error', code: 'delivery_failure', detail: 'write_failed' });
    } finally {
      scheduled.mockRestore();
    }
  });
});
