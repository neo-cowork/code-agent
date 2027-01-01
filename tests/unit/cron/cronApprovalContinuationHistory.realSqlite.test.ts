// ============================================================================
// N-CRON-APPROVAL-PARK-RESUME-CONTINUE (Rework G1) — Mocked Release & Simulated Restart
// ============================================================================
// Proves that after CronAgentAction invokes the mocked TaskManager's
// releaseSettledSession(sessionId) (deleting the in-memory mock orchestrator)
// or after an in-process simulated restart (clearing harness state, distinct
// from an actual process kill9 + restart in real-run ⑥(d)), the shared
// continuation path restores persisted inference history from real SQLite
// before sending, respects busy sessions and saved tool scope, runs the
// blocked step strictly before the continuation turn, includes the original
// request and prior tool exchange in model input exactly once, and finishes
// the same run across App, Feishu, and sent mail-draft paths.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import type * as lark from '@larksuiteoapi/node-sdk';
import type { AppSettings, Message, ToolDefinition } from '../../../src/shared/contract';
import type { FeishuChannelConfig } from '../../../src/shared/contract/channel';
import type { AgentRunOptions } from '../../../src/host/research/types';
import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import { projectInferenceHistory } from '../../../src/host/context/inferenceHistory';
import { canHydrateSessionContext } from '../../../src/host/task/sessionContextReconciliation';
import { mailSendSchema } from '../../../src/host/tools/modules/connectors/mailSend.schema';
import { buildPermissionRequest } from '../../../src/host/tools/permissionRequestBuilder';
import {
  readCronRunReports,
  readDeniedApprovalReplays,
  readUnattendedApprovalDenials,
  UNATTENDED_APPROVAL_TIMEOUT_CODE,
} from '../../../src/shared/cronDeniedApprovalReplay';
import { FEISHU_APPROVAL_CARD_TEXT } from '../../../src/shared/i18n/feishuApprovalCard';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';

interface CapturedModelTurn {
  sessionId: string;
  orchestratorInstanceId: number;
  modelInput: Message[];
  modelPrompt: string;
  shownText: string;
  recordedText: string;
  options?: AgentRunOptions;
}

interface MockSessionOrchestrator {
  instanceId: number;
  messages: Message[];
  processing: boolean;
  setMessagesCalls: number;
  setExecutionTopology: ReturnType<typeof vi.fn>;
  setMessages: (msgs: Message[]) => void;
  getMessages: () => Message[];
  isProcessing: () => boolean;
  sendMessage: (
    content: string,
    attachments?: unknown[],
    options?: AgentRunOptions,
    metadata?: Record<string, unknown>,
  ) => Promise<void>;
  cancel: ReturnType<typeof vi.fn>;
}

type TurnHandler = (ctx: {
  sessionId: string;
  orchestrator: MockSessionOrchestrator;
  prompt: string;
  options?: AgentRunOptions;
  turnIndex: number;
}) => Promise<void>;

const harness = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  repo: null as PendingApprovalRepository | null,
  sessionRepo: null as SessionRepository | null,
  dispatchers: new Map<string, lark.EventDispatcher>(),
  sentCards: [] as Array<{ messageId: string; content: Record<string, unknown> }>,
  patchedCards: [] as Array<{ messageId: string; card: Record<string, unknown> }>,
  msgSeq: 0,
  sessionSeq: 0,
  orchestratorSeq: 0,
  turnCountBySession: new Map<string, number>(),
  activeOrchestrators: new Map<string, MockSessionOrchestrator>(),
  sessionStates: new Map<string, { status: string }>(),
  activePrimaryRuns: new Set<string>(),
  releasedSessions: [] as string[],
  tmListeners: new Map<string, Set<(ev: { sessionId?: string }) => void>>(),
  runIdleListeners: new Set<() => void>(),
  turnHandler: null as TurnHandler | null,
  onEventsSettled: null as ((sessionId: string) => void | Promise<void>) | null,
  capturedTurns: [] as CapturedModelTurn[],
  orderLog: [] as string[],
  toolExecutions: [] as Array<{ name: string; args: Record<string, unknown> }>,
  handedOff: false,
  mailSendCount: 0,
  workingDirectoryBySession: new Map<string, string | null>(),
}));

function persistMessageToSqlite(sessionId: string, msg: Message): void {
  harness.sessionRepo?.addMessage(sessionId, msg);
}

function createFreshEmptyOrchestrator(sessionId: string): MockSessionOrchestrator {
  const orch: MockSessionOrchestrator = {
    instanceId: ++harness.orchestratorSeq,
    // Always starts EMPTY — never preloaded from SQLite.
    messages: [],
    processing: false,
    setMessagesCalls: 0,
    setExecutionTopology: vi.fn(),
    setMessages(msgs: Message[]) {
      orch.setMessagesCalls += 1;
      orch.messages = [...msgs];
    },
    getMessages() {
      return [...orch.messages];
    },
    isProcessing() {
      return orch.processing;
    },
    async sendMessage(content: string, _attachments?: unknown[], options?: AgentRunOptions, metadata?: Record<string, unknown>) {
      const turnIndex = (harness.turnCountBySession.get(sessionId) ?? 0) + 1;
      harness.turnCountBySession.set(sessionId, turnIndex);
      const userMsgId = `u-${sessionId}-${turnIndex}-${++harness.msgSeq}`;
      const displayUserMsg: Message = {
        id: userMsgId,
        role: 'user',
        content: options?.displayContent ?? content,
        timestamp: Date.now(),
        ...(metadata ? { metadata: metadata as Message['metadata'] } : {}),
      };
      // Mirror AgentOrchestrator.sendMessage + AgentLoop: the model sees the in-memory history plus
      // the stored line, which the loop swaps for the prompt only when the two texts differ.
      const prompt = wrapWithTurnSystemContext(options?.turnSystemContext ?? [], content);
      const swapped = mailboxReplyTelemetryText(content, options) !== prompt;
      const modelInput: Message[] = [
        ...orch.messages.map((m) => ({ ...m })),
        { ...displayUserMsg, content: swapped ? prompt : displayUserMsg.content },
      ];
      harness.capturedTurns.push({
        sessionId,
        orchestratorInstanceId: orch.instanceId,
        modelInput,
        modelPrompt: prompt,
        shownText: displayUserMsg.content,
        recordedText: mailboxReplyTelemetryText(content, options),
        options,
      });
      orch.messages.push(displayUserMsg);
      persistMessageToSqlite(sessionId, displayUserMsg);
      orch.processing = true;
      try {
        if (harness.turnHandler) {
          await harness.turnHandler({ sessionId, orchestrator: orch, prompt: content, options, turnIndex });
        }
      } finally {
        orch.processing = false;
      }
    },
    cancel: vi.fn(async () => undefined),
  };
  return orch;
}

function getOrCreateOrchestrator(sessionId: string): MockSessionOrchestrator {
  let existing = harness.activeOrchestrators.get(sessionId);
  if (!existing) {
    existing = createFreshEmptyOrchestrator(sessionId);
    harness.activeOrchestrators.set(sessionId, existing);
  }
  return existing;
}

function simulateColdRestart(): void {
  harness.activeOrchestrators.clear();
  harness.sessionStates.clear();
  harness.activePrimaryRuns.clear();
  harness.tmListeners.clear();
  harness.runIdleListeners.clear();
}

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    isReady: true,
    getDb: () => harness.db,
    getPendingApprovalRepo: () => {
      if (!harness.repo) throw new Error('repo not initialized');
      return harness.repo;
    },
    getMessages: (sessionId: string) => harness.sessionRepo?.getMessages(sessionId) ?? [],
    addMessage: (sessionId: string, msg: Message) => persistMessageToSqlite(sessionId, msg),
    reconcileMessageProjectionOrder: () => undefined,
    getSession: (sessionId: string) => {
      const dir = harness.workingDirectoryBySession.get(sessionId);
      const stored = harness.sessionRepo?.getSession(sessionId, { userId: null });
      return stored ? { ...stored, workingDirectory: dir ?? stored.workingDirectory } : null;
    },
  }),
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({
    getSession: async (sessionId: string) => harness.sessionRepo?.getSession(sessionId, { userId: null }) ?? null,
    sessionExists: (sessionId: string) => (harness.sessionRepo?.getSession(sessionId, { userId: null }) ?? null) !== null,
  }),
}));

vi.mock('../../../src/host/services/auth', () => ({ getAuthService: () => ({ getCurrentUser: () => null }) }));
vi.mock('../../../src/host/platform', () => ({ Notification: { isSupported: () => true }, AppWindow: { getFocusedWindow: () => null }, broadcastToRenderer: vi.fn(), ipcHost: { handle: vi.fn() } }));
vi.mock('../../../src/host/platform/windowBridge', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/services/serviceRegistry', () => ({ getServiceRegistry: () => ({ register: vi.fn() }) }));
vi.mock('../../../src/host/services/infra/notificationService', () => ({ notificationService: { notifyTaskComplete: vi.fn(), notifyNeedsInput: vi.fn() } }));
vi.mock('../../../src/host/services/core/configService', () => ({ getConfigService: () => ({ onSettingsUpdated: vi.fn(), getSettings: () => ({ ui: { language: 'zh' } }) }) }));
vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => 'zh' as const }));
vi.mock('../../../src/host/channels/feishu/feishuWsHolderLock', () => ({ claimFeishuWsHolderLock: () => ({ otherHolderDetected: false }), releaseFeishuWsHolderLock: () => undefined }));
vi.mock('../../../src/host/security/auditLogger', () => ({ getAuditLogger: () => ({ logSecurityIncident: vi.fn(), log: vi.fn() }) }));
vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: vi.fn(() => fake), logger: fake, default: fake };
});
vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({ recordCreated: vi.fn(async () => undefined), recordEvent: vi.fn(async () => undefined), getBySourceRef: vi.fn(() => null), upsert: vi.fn(() => undefined), listPendingReview: () => [] }),
}));

vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async (def: { id: string; name: string; metadata?: Record<string, unknown> }, _action: unknown, executionId?: string) => {
    const id = `cron-hist-session-${++harness.sessionSeq}`;
    const workingDirectory = typeof def.metadata?.workingDirectory === 'string'
      ? def.metadata.workingDirectory
      : '/tmp';
    harness.workingDirectoryBySession.set(id, workingDirectory);
    if (harness.db) {
      harness.db.prepare(`
        INSERT OR REPLACE INTO sessions(id, origin, source_run_id, title, working_directory, model_provider, model_name, created_at, updated_at)
        VALUES(?, ?, ?, ?, ?, 'test', 'test', ?, ?)
      `).run(
        id,
        JSON.stringify({ kind: 'cron', id: def.id, name: def.name }),
        executionId ?? null,
        def.name,
        workingDirectory,
        Date.now(),
        Date.now(),
      );
    }
    return { id, workingDirectory };
  },
}));

vi.mock('../../../src/host/cron/cronAgentRoleContext', () => ({
  buildCronAgentRunOptions: async (roleId?: string) => (
    roleId ? { agentOverrideId: roleId, allowedToolNames: ['Read', 'Write'] } : {}
  ),
}));

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    waitUntilReady: async () => true,
    getSessionState: (sessionId: string) => harness.sessionStates.get(sessionId) ?? { status: 'idle' },
    hasActivePrimaryRun: (sessionId: string) => harness.activePrimaryRuns.has(sessionId),
    canStartTask: (sessionId: string) => {
      const s = harness.sessionStates.get(sessionId)?.status;
      return s === 'running' || s === 'paused' || s === 'queued' || s === 'cancelling'
        ? { canStart: false, reason: `Session is ${s}` }
        : { canStart: true };
    },
    getOrchestrator: (sessionId: string) => harness.activeOrchestrators.get(sessionId),
    getOrCreateCurrentOrchestrator: (sessionId: string) => getOrCreateOrchestrator(sessionId),
    setSessionContextIfIdle: (sessionId: string, messages: Message[]) => {
      const existing = harness.activeOrchestrators.get(sessionId);
      const ok = canHydrateSessionContext({
        status: harness.sessionStates.get(sessionId)?.status,
        hasActivePrimaryRun: harness.activePrimaryRuns.has(sessionId),
        orchestrator: existing,
      });
      if (!ok) return false;
      if (messages.length > 0) {
        const orch = getOrCreateOrchestrator(sessionId);
        orch.setMessages(projectInferenceHistory(messages));
      }
      return true;
    },
    setWorkingDirectory: vi.fn(),
    whenAgentEventsSettled: async (sessionId: string) => { await harness.onEventsSettled?.(sessionId); },
    releaseSettledSession: (sessionId: string) => {
      harness.releasedSessions.push(sessionId);
      // Mirror TaskManager.cleanupSession: delete the in-memory orchestrator!
      harness.activeOrchestrators.delete(sessionId);
    },
    cleanup: (sessionId: string) => {
      harness.activeOrchestrators.delete(sessionId);
    },
    on: (event: string, listener: (ev: { sessionId?: string }) => void) => {
      const set = harness.tmListeners.get(event) ?? new Set();
      set.add(listener);
      harness.tmListeners.set(event, set);
    },
    off: (event: string, listener: (ev: { sessionId?: string }) => void) => {
      harness.tmListeners.get(event)?.delete(listener);
    },
    onRunIdle: (listener: () => void) => {
      harness.runIdleListeners.add(listener);
      return () => { harness.runIdleListeners.delete(listener); };
    },
  }),
}));

vi.mock('../../../src/host/tools/toolExecutor', () => ({
  ToolExecutor: class MockToolExecutor {
    async execute(name: string, args: Record<string, unknown>) {
      harness.orderLog.push(`blocked_step:${name}`);
      harness.toolExecutions.push({ name, args });
      if (name === 'mail_send') {
        harness.mailSendCount += 1;
        if (harness.handedOff) return { success: true, metadata: { sent: false, deliveryState: 'handed_off' } };
        return { success: true, output: `mail sent to ${String((args.to as string[] | undefined)?.[0] ?? '')}` };
      }
      if (name === 'Write' && typeof args.file_path === 'string' && typeof args.content === 'string') {
        fs.writeFileSync(args.file_path, args.content, 'utf8');
        return { success: true, output: `wrote ${path.basename(args.file_path)}` };
      }
      return { success: true, output: `executed:${name}` };
    }
  },
}));

vi.mock('@larksuiteoapi/node-sdk', async () => {
  const actual = await vi.importActual<typeof import('@larksuiteoapi/node-sdk')>('@larksuiteoapi/node-sdk');
  class StubClient {
    im = {
      message: {
        create: async (args: { data: { receive_id: string; content: string } }) => {
          const messageId = `om_hist_card_${++harness.msgSeq}`;
          harness.sentCards.push({ messageId, content: JSON.parse(args.data.content) as Record<string, unknown> });
          return { code: 0, data: { message_id: messageId, chat_id: args.data.receive_id } };
        },
        patch: async (args: { path: { message_id: string }; data: { content: string } }) => {
          harness.patchedCards.push({ messageId: args.path.message_id, card: JSON.parse(args.data.content) as Record<string, unknown> });
          return { code: 0 };
        },
      },
    };
    contact = { user: { get: async () => ({ code: 0, data: { user: { name: 'Owner' } } }) } };
    request = async () => ({ code: 0, bot: { open_id: 'ou_bot_hist' } });
  }
  class StubWSClient {
    private appId: string;
    constructor(opts: { appId: string }) { this.appId = opts.appId; }
    async start(params: { eventDispatcher: lark.EventDispatcher; onReady?: () => void }) {
      harness.dispatchers.set(this.appId, params.eventDispatcher);
      params.onReady?.();
    }
    close() { /* noop */ }
  }
  return { ...actual, Client: StubClient, WSClient: StubWSClient };
});

import { approvalParkEvents } from '../../../src/host/agent/approvalParkEvents';
import { findPendingOutboundDraftByApprovalId, resolveOutboundDraft } from '../../../src/host/agent/outboundDraft';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import { noteUnattendedApprovalDenial } from '../../../src/host/agent/unattendedApprovalTerminal';
import { ChannelManager } from '../../../src/host/channels/channelManager';
import { ApprovalFeishuRelay } from '../../../src/host/channels/feishu/approvalFeishuRelay';
import { getFeishuApprovalCard } from '../../../src/host/channels/feishu/feishuApprovalCardStore';
import { feishuReportTarget } from '../../../src/host/channels/feishu/reportTarget';
import {
  getApprovalContinuation,
  runCronApprovalContinuationTurn,
} from '../../../src/host/cron/cronApprovalContinuation';
import { loadCronExecutionById } from '../../../src/host/cron/cronPersistence';
import { getCronService } from '../../../src/host/cron/cronService';
import { replayDeniedApproval } from '../../../src/host/cron/replayDeniedApproval';
import { recordScopedCost } from '../../../src/host/services/core/scopedCostLimit';
import { recordCronNotDone } from '../../../src/host/task/cronTerminalVerdict';
import { settlePrimaryRunSessionStatus } from '../../../src/host/task/backgroundTaskTerminal';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { withOrchestratorTelemetryTurnSource } from '../../../src/host/agent/runtime/telemetryTurnSource';
import { backfillMissingTelemetryUserPrompts } from '../../../src/host/services/infra/sessionManagerTelemetryBackfill';
import { wrapWithTurnSystemContext } from '../../../src/shared/utils/turnScaffold';
import { mailboxReplyTelemetryText } from '../../../src/host/services/mailboxWaitReply/replyContinuation';
import { RoleReportDelivery } from '../../../src/host/services/roleAssets/roleReportDelivery';
import { installReportDelivery } from '../../../src/host/services/roleAssets/roleReportRouting';

const APP_ID = 'cli_feishu_hist_app';
const APP_SECRET = 'sec_feishu_hist_secret';
const DM_CHAT = 'oc_dm_hist_1';
const OWNER_OPEN_ID = 'ou_owner_hist_1';

const EXTRA_SCHEMA = `
  CREATE TABLE IF NOT EXISTS pending_approvals (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, agent_id TEXT, agent_name TEXT,
    coordinator_id TEXT, payload_json TEXT NOT NULL, status TEXT NOT NULL,
    submitted_at INTEGER NOT NULL, resolved_at INTEGER, feedback TEXT
  );
  CREATE TABLE IF NOT EXISTS cron_jobs (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
    schedule_type TEXT NOT NULL, schedule TEXT NOT NULL, action TEXT NOT NULL,
    runs_on TEXT NOT NULL DEFAULT 'local', max_run_budget REAL, max_runs INTEGER,
    run_count INTEGER NOT NULL DEFAULT 0, min_interval_seconds INTEGER NOT NULL DEFAULT 60,
    result_channel TEXT, cloud_job_id TEXT, enabled INTEGER NOT NULL DEFAULT 1,
    max_retries INTEGER DEFAULT 0, retry_delay INTEGER DEFAULT 5000, timeout INTEGER DEFAULT 60000,
    tags TEXT, metadata TEXT DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS cron_executions (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL, runs_on TEXT NOT NULL DEFAULT 'local',
    session_id TEXT, status TEXT NOT NULL, scheduled_at INTEGER NOT NULL, started_at INTEGER,
    completed_at INTEGER, duration INTEGER, result TEXT, error TEXT,
    retry_attempt INTEGER NOT NULL DEFAULT 0, exit_code INTEGER, trigger_json TEXT,
    cost_usd REAL, push_note TEXT, flat_fee INTEGER
  );
  CREATE TABLE IF NOT EXISTS session_automations (
    id TEXT PRIMARY KEY, type TEXT DEFAULT 'cron', status TEXT DEFAULT 'active',
    config_json TEXT, updated_at INTEGER
  );
`;

const settings = (): AppSettings => ({
  permissions: {
    autoApprove: { read: false, write: false, execute: false, network: false },
    blockedCommands: [],
    devModeAutoApprove: false,
  },
} as unknown as AppSettings);

function extractButtons(card: Record<string, unknown>): Array<{ text: string; action: string }> {
  const body = card.body as { elements: Array<Record<string, unknown>> };
  return body.elements
    .filter((e) => e.tag === 'button')
    .map((btn) => ({
      text: (btn.text as { content: string }).content,
      action: (btn.behaviors as Array<{ value: { action: string } }>)[0].value.action,
    }));
}

function buildCallbackEvent(actionValue: string, messageId: string) {
  return {
    schema: '2.0',
    header: {
      event_id: `evt_hist_${++harness.msgSeq}`,
      event_type: 'card.action.trigger',
      create_time: String(Date.now()),
      tenant_key: 'tenant_hist',
      app_id: APP_ID,
    },
    event: {
      token: 'cb-token',
      action: { tag: 'button', value: { action: actionValue } },
      host: 'im_message',
      context: { open_message_id: messageId, open_chat_id: DM_CHAT },
      operator: { tenant_key: 'tenant_hist', open_id: OWNER_OPEN_ID },
    },
  };
}

async function waitForImmediate(predicate: () => boolean, maxTicks = 200): Promise<void> {
  for (let i = 0; i < maxTicks; i++) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error('Timed out waiting for condition');
}

/**
 * Found in the live run: opening the conversation showed the model-facing instruction (with its
 * <untrusted_step_output> block) as a message from the user. The turn was recorded as typed by the
 * user, so the history repair "restored" it next to the short line that was really stored.
 * Records each continuation turn the way the runtime does, then runs the real repair on it.
 */
function expectNoRawInstructionInConversation(): void {
  const continuationTurns = harness.capturedTurns.filter((turn) => turn.modelPrompt.includes('<untrusted_step_'));
  expect(continuationTurns.length).toBeGreaterThan(0);
  for (const [index, turn] of continuationTurns.entries()) {
    const recorded = withOrchestratorTelemetryTurnSource(turn.options, turn.modelPrompt, { memoryTainted: true }, undefined);
    const at = Date.now();
    harness.db!.prepare(`
      INSERT INTO telemetry_turns(id, session_id, turn_number, start_time, end_time, duration_ms, user_prompt, turn_type, turn_source)
      VALUES(?, ?, 1, ?, ?, 0, ?, 'user', ?)
    `).run(`cont-turn-${index}`, turn.sessionId, at, at, turn.recordedText, recorded.telemetryTurnSource ?? null);
    expect(backfillMissingTelemetryUserPrompts(turn.sessionId)).toBe(0);
    const userTexts = harness.sessionRepo!.getMessages(turn.sessionId).filter((m) => m.role === 'user' && !m.isMeta).map((m) => m.content);
    expect(userTexts).toContain(turn.shownText);
    expect(userTexts.join('\n')).not.toMatch(/untrusted_step_(output|error)/);
  }
}

describe('N-CRON-APPROVAL-PARK-RESUME-CONTINUE G1 — Persisted history hydration after mocked TaskManager release & simulated restart', () => {
  let db: Database.Database;
  let repo: PendingApprovalRepository;
  let manager: ChannelManager;
  let delivery: RoleReportDelivery;
  let relay: ApprovalFeishuRelay;
  let tempDirs: string[] = [];
  let createdJobIds: string[] = [];

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-cron-hist-'));
    tempDirs.push(dir);
    return dir;
  }

  async function setupFeishuAccount() {
    const config: FeishuChannelConfig = {
      type: 'feishu',
      appId: APP_ID,
      appSecret: APP_SECRET,
      useWebSocket: true,
      inboundAllowlist: [OWNER_OPEN_ID],
      outboundAllowlist: [DM_CHAT],
    };
    const account = await manager.addAccount('Feishu Hist', 'feishu', config);
    await manager.connectAccount(account.id);
    const target = feishuReportTarget(account.id, config, DM_CHAT, OWNER_OPEN_ID)!;
    db.prepare('INSERT OR REPLACE INTO role_report_dm(target,account,chat,sender) VALUES(?,?,?,?)')
      .run(target, account.id, DM_CHAT, OWNER_OPEN_ID);
    return account;
  }

  async function invokeFeishuCardButton(actionValue: string, messageId: string) {
    const dispatcher = harness.dispatchers.get(APP_ID);
    if (!dispatcher) throw new Error('Feishu dispatcher not registered');
    return dispatcher.invoke(buildCallbackEvent(actionValue, messageId), { needCheck: false }) as Promise<{
      toast?: { type?: string; content?: string };
    } | undefined>;
  }

  function appendAndPersist(sessionId: string, orch: MockSessionOrchestrator, msg: Message): void {
    orch.messages.push(msg);
    persistMessageToSqlite(sessionId, msg);
  }

  beforeEach(async () => {
    harness.dispatchers.clear();
    harness.sentCards.length = 0;
    harness.patchedCards.length = 0;
    harness.msgSeq = 0;
    harness.sessionSeq = 0;
    harness.orchestratorSeq = 0;
    harness.turnCountBySession.clear();
    harness.activeOrchestrators.clear();
    harness.sessionStates.clear();
    harness.activePrimaryRuns.clear();
    harness.releasedSessions.length = 0;
    harness.tmListeners.clear();
    harness.runIdleListeners.clear();
    harness.turnHandler = null;
    harness.onEventsSettled = null;
    harness.capturedTurns.length = 0;
    harness.orderLog.length = 0;
    harness.toolExecutions.length = 0;
    harness.handedOff = false;
    harness.mailSendCount = 0;
    harness.workingDirectoryBySession.clear();
    tempDirs = [];
    createdJobIds = [];
    resetPermissionModeManager();

    db = new Database(':memory:');
    applyTestSessionSchema(db);
    db.exec(EXTRA_SCHEMA);
    repo = new PendingApprovalRepository(db);
    harness.db = db;
    harness.repo = repo;
    harness.sessionRepo = new SessionRepository(db);

    manager = ChannelManager.getInstance();
    await manager.disconnectAll();
    for (const acc of manager.getAccounts()) await manager.deleteAccount(acc.id);
    vi.spyOn(manager, 'loadAccounts').mockResolvedValue(undefined);
    vi.spyOn(manager as unknown as { saveAccounts: () => void }, 'saveAccounts').mockImplementation(() => undefined);

    delivery = new RoleReportDelivery(db, manager);
    installReportDelivery(delivery);

    approvalParkEvents.removeAllListeners();
    relay = new ApprovalFeishuRelay();
    relay.start();
  });

  afterEach(async () => {
    vi.useRealTimers();
    const cron = getCronService();
    for (const jobId of createdJobIds) await cron.deleteJob(jobId).catch(() => undefined);
    relay.stop();
    installReportDelivery();
    await manager.disconnectAll();
    for (const acc of manager.getAccounts()) await manager.deleteAccount(acc.id);
    db.close();
    harness.db = null;
    harness.repo = null;
    harness.sessionRepo = null;
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  function assertHistoryExactlyOnce(
    modelInput: Message[],
    expected: {
      originalRequestSubstring: string;
      priorReadCallId: string;
      blockedToolName: string;
      blockedCallId: string;
      originalAssistantId: string;
      excludedMetaId?: string;
    },
  ) {
    const originalRequests = modelInput.filter(
      (m) => m.role === 'user' && m.content.includes(expected.originalRequestSubstring),
    );
    expect(originalRequests).toHaveLength(1);

    const priorReadCalls = modelInput.filter(
      (m) => m.role === 'assistant' && m.toolCalls?.some((tc) => tc.id === expected.priorReadCallId && tc.name === 'Read'),
    );
    expect(priorReadCalls).toHaveLength(1);

    const priorReadResults = modelInput.filter(
      (m) => m.role === 'tool' && m.toolResults?.some((tr) => tr.toolCallId === expected.priorReadCallId && tr.success),
    );
    expect(priorReadResults).toHaveLength(1);

    const blockedCalls = modelInput.filter(
      (m) => m.role === 'assistant' && m.toolCalls?.some((tc) => tc.id === expected.blockedCallId && tc.name === expected.blockedToolName),
    );
    expect(blockedCalls).toHaveLength(1);

    const blockedDenials = modelInput.filter(
      (m) => m.role === 'tool' && m.toolResults?.some((tr) => tr.toolCallId === expected.blockedCallId && !tr.success),
    );
    expect(blockedDenials).toHaveLength(1);

    // The step's own result has to reach the model, or it tries the approved step again.
    expect(modelInput.at(-1)!.content).toContain('<untrusted_step_output>');

    const originalAssistants = modelInput.filter((m) => m.id === expected.originalAssistantId);
    expect(originalAssistants).toHaveLength(1);

    if (expected.excludedMetaId) {
      expect(modelInput.some((m) => m.id === expected.excludedMetaId)).toBe(false);
    }

    const lastTurn = modelInput[modelInput.length - 1];
    expect(lastTurn.role).toBe('user');
    expect(lastTurn.content).toContain('<untrusted_step_output>');
  }

  function createIsland() {
    return new OrchestratorPermissionIsland({
      getSettings: () => settings(),
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'async_agent',
      hasApprovalUi: () => false,
      onEvent: vi.fn(),
      injectedPendingApprovalRepo: repo,
    });
  }

  function installWriteTurnHandler(opts: {
    prefix: string;
    dir: string;
    digestPath: string;
    writeArgs: Record<string, unknown>;
    readCallId: string;
    writeCallId: string;
    includeHiddenMeta?: boolean;
    continuationReply: string;
  }) {
    const island = createIsland();
    const survival = computeLedgerArgsSurvival('Write', opts.writeArgs);
    harness.turnHandler = async ({ sessionId, orchestrator, turnIndex }) => {
      if (turnIndex === 1) {
        getPermissionModeManager().markUnattendedSession(sessionId);
        getPermissionModeManager().markUnattendedApprovalDegrade(sessionId);
        appendAndPersist(sessionId, orchestrator, {
          id: `${opts.prefix}-a-read`, role: 'assistant', content: '', timestamp: 1001,
          toolCalls: [{ id: opts.readCallId, name: 'Read', arguments: { file_path: path.join(opts.dir, '项目周报.md') } }],
        });
        appendAndPersist(sessionId, orchestrator, {
          id: `${opts.prefix}-t-read`, role: 'tool', content: '导入流程通过数：18', timestamp: 1002,
          toolResults: [{ toolCallId: opts.readCallId, success: true, output: '导入流程通过数：18' }],
        });
        if (opts.includeHiddenMeta) {
          appendAndPersist(sessionId, orchestrator, {
            id: `${opts.prefix}-meta-hidden`, role: 'user', content: 'internal meta note', timestamp: 1003, isMeta: true,
          });
        }
        appendAndPersist(sessionId, orchestrator, {
          id: `${opts.prefix}-a-write`, role: 'assistant', content: '', timestamp: 1004,
          toolCalls: [{ id: opts.writeCallId, name: 'Write', arguments: opts.writeArgs }],
        });
        const verdict = await island.requestPermission({
          type: 'file_write', tool: 'Write', forceConfirm: true,
          parentToolUseId: opts.writeCallId, argsFingerprint: survival.argsFingerprint,
          ledgerFaithful: survival.ledgerFaithful, details: { filePath: opts.digestPath }, sessionId,
        });
        appendAndPersist(sessionId, orchestrator, {
          id: `${opts.prefix}-t-write-denied`, role: 'tool', content: verdict.message ?? 'denied', timestamp: 1005,
          toolResults: [{ toolCallId: opts.writeCallId, success: false, error: verdict.message ?? `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out` }],
        });
        appendAndPersist(sessionId, orchestrator, {
          id: `${opts.prefix}-a-timeout-final`, role: 'assistant', content: '写入步骤超时未获批准，剩余步骤待续。', timestamp: 1006,
        });
        return;
      }
      harness.orderLog.push('continuation_send');
      appendAndPersist(sessionId, orchestrator, {
        id: `${opts.prefix}-a-cont-final`, role: 'assistant', content: opts.continuationReply, timestamp: 2001,
      });
    };
  }

  it('G1.1 App path: restores persisted inference history after mocked TaskManager releaseSettledSession, preserves saved scope, runs blocked step first, and finishes same run', async () => {
    const dir = makeTempDir();
    const shareDir = makeTempDir();
    const digestPath = path.join(shareDir, 'weekly-digest.md');
    const writeArgs = { file_path: digestPath, content: 'line1\n导入流程通过数：18' };
    const readCallId = 'tc-app-read-1';
    const writeCallId = 'tc-app-write-1';
    const originalPrompt = '读项目周报.md，写摘要到 weekly-digest.md，再把通过数写到 pass-count-a.txt。';

    installWriteTurnHandler({
      prefix: 'app', dir, digestPath, writeArgs, readCallId, writeCallId, includeHiddenMeta: true,
      continuationReply: '已根据原历史继续完成，写入 pass-count-a.txt，导入流程通过数为 18。',
    });

    const cronService = getCronService();
    const job = await cronService.createJob({
      name: '每日周报-App历史恢复', enabled: true, runsOn: 'local',
      scheduleType: 'every', schedule: { type: 'every', interval: 1, unit: 'days' },
      action: { type: 'agent', agentType: 'default', prompt: originalPrompt, allowedPersonalSkillIds: ['skill-original'] },
      metadata: { workingDirectory: dir },
    });
    createdJobIds.push(job.id);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const settled = cronService.triggerJob(job.id);
    await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE);
    vi.useRealTimers();
    const execution = (await settled)!;

    expect(harness.releasedSessions).toContain(execution.sessionId!);
    expect(harness.activeOrchestrators.has(execution.sessionId!)).toBe(false);
    expect(harness.capturedTurns).toHaveLength(1);
    const initialOrchestratorId = harness.capturedTurns[0].orchestratorInstanceId;

    await cronService.updateJob(job.id, {
      action: { type: 'agent', agentType: 'default', prompt: originalPrompt, allowedPersonalSkillIds: ['skill-original', 'skill-wider-added'] },
    });

    const approvalId = readUnattendedApprovalDenials(loadCronExecutionById(execution.id)!.result)[0]?.approvalId ?? '';
    expect(approvalId).not.toBe('');

    const outcome = await replayDeniedApproval({ executionId: execution.id, approvalId, source: 'app' });
    expect(outcome.status).toBe('executed');
    expect(harness.capturedTurns).toHaveLength(2);

    const contTurn = harness.capturedTurns[1];
    expect(contTurn.orchestratorInstanceId).not.toBe(initialOrchestratorId);
    expect(harness.orderLog).toEqual(['blocked_step:Write', 'continuation_send']);
    assertHistoryExactlyOnce(contTurn.modelInput, {
      originalRequestSubstring: originalPrompt, priorReadCallId: readCallId,
      blockedToolName: 'Write', blockedCallId: writeCallId,
      originalAssistantId: 'app-a-timeout-final', excludedMetaId: 'app-meta-hidden',
    });
    expect(contTurn.options?.toolScope?.optInPersonalSkillIds).toEqual(['skill-original']);

    const finalExecution = loadCronExecutionById(execution.id)!;
    expect(finalExecution.id).toBe(execution.id);
    expect(finalExecution.sessionId).toBe(execution.sessionId);
    expect(finalExecution.status).toBe('completed');
    expect(fs.readFileSync(digestPath, 'utf8')).toContain('18');
    expectNoRawInstructionInConversation();
  });

  it('G1.2 Feishu path: restores persisted inference history after mocked release and simulated restart without preloading mock', async () => {
    await setupFeishuAccount();
    const dir = makeTempDir();
    const shareDir = makeTempDir();
    const digestPath = path.join(shareDir, 'feishu-digest.md');
    const writeArgs = { file_path: digestPath, content: 'feishu-digest\n通过数 18' };
    const readCallId = 'tc-fs-read-1';
    const writeCallId = 'tc-fs-write-1';
    const originalPrompt = '飞书审批续跑：先读周报，再写 feishu-digest.md，最后写通过数。';

    installWriteTurnHandler({
      prefix: 'fs', dir, digestPath, writeArgs, readCallId, writeCallId,
      continuationReply: '飞书批准后已完成剩余步骤，通过数为 18。',
    });

    const cronService = getCronService();
    const job = await cronService.createJob({
      name: '每日周报-Feishu冷重启恢复', enabled: true, runsOn: 'local',
      scheduleType: 'every', schedule: { type: 'every', interval: 1, unit: 'days' },
      action: { type: 'agent', agentType: 'default', prompt: originalPrompt, allowedPersonalSkillIds: ['skill-feishu-orig'] },
      metadata: { workingDirectory: dir },
    });
    createdJobIds.push(job.id);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const settled = cronService.triggerJob(job.id);
    await waitForImmediate(() => harness.sentCards.length === 1);
    const sentMsgId = harness.sentCards[0].messageId;
    await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE);
    vi.useRealTimers();
    const execution = (await settled)!;

    await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
    const timeoutButtons = extractButtons(harness.patchedCards[0].card);
    const approvalId = readUnattendedApprovalDenials(loadCronExecutionById(execution.id)!.result)[0]?.approvalId ?? '';
    expect(approvalId).not.toBe('');

    simulateColdRestart();
    resetPermissionModeManager();
    expect(harness.activeOrchestrators.size).toBe(0);

    const tapResp = await invokeFeishuCardButton(timeoutButtons[0].action, sentMsgId);
    expect(tapResp?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.toastContinuing);

    await vi.waitFor(() => {
      expect(getApprovalContinuation(db, approvalId)?.state).toBe('finished');
      expect(getFeishuApprovalCard(db, approvalId)?.finalState).toBe('continuation_finished');
    }, { timeout: 5000 });

    expect(harness.capturedTurns).toHaveLength(2);
    expect(harness.orderLog).toEqual(['blocked_step:Write', 'continuation_send']);
    assertHistoryExactlyOnce(harness.capturedTurns[1].modelInput, {
      originalRequestSubstring: originalPrompt, priorReadCallId: readCallId,
      blockedToolName: 'Write', blockedCallId: writeCallId, originalAssistantId: 'fs-a-timeout-final',
    });
    expect(harness.capturedTurns[1].options?.toolScope?.optInPersonalSkillIds).toEqual(['skill-feishu-orig']);
    expect(loadCronExecutionById(execution.id)?.status).toBe('completed');
    expect(fs.readFileSync(digestPath, 'utf8')).toContain('18');
    expectNoRawInstructionInConversation();
  });

  it.each([false, true])('G1.3 mail-draft path (app & Feishu): restores persisted inference history after mocked release and simulated restart, handedOff=%s', async handedOff => {
    harness.handedOff = handedOff;
    await setupFeishuAccount();
    for (const surface of ['app', 'feishu'] as const) {
      harness.orderLog.length = 0;
      harness.capturedTurns.length = 0;
      harness.sentCards.length = 0;
      harness.patchedCards.length = 0;
      harness.mailSendCount = 0;

      const dir = makeTempDir();
      const mailArgs = { to: ['lead@example.com'], subject: `周报-${surface}`, content: '导入流程通过数：18' };
      const readCallId = `tc-mail-read-${surface}`;
      const mailCallId = `tc-mail-send-${surface}`;
      const survival = computeLedgerArgsSurvival('mail_send', mailArgs);
      const originalPrompt = `邮件续跑(${surface})：先读周报，再发邮件，最后记录发送结果。`;
      const island = createIsland();

      harness.turnHandler = async ({ sessionId, orchestrator, turnIndex }) => {
        if (turnIndex === 1) {
          getPermissionModeManager().markUnattendedSession(sessionId);
          getPermissionModeManager().markUnattendedApprovalDegrade(sessionId);
          appendAndPersist(sessionId, orchestrator, {
            id: `mail-a-read-${surface}`, role: 'assistant', content: '', timestamp: 1201,
            toolCalls: [{ id: readCallId, name: 'Read', arguments: { file_path: path.join(dir, '项目周报.md') } }],
          });
          appendAndPersist(sessionId, orchestrator, {
            id: `mail-t-read-${surface}`, role: 'tool', content: '导入流程通过数：18', timestamp: 1202,
            toolResults: [{ toolCallId: readCallId, success: true, output: '导入流程通过数：18' }],
          });
          appendAndPersist(sessionId, orchestrator, {
            id: `mail-a-send-${surface}`, role: 'assistant', content: '', timestamp: 1203,
            toolCalls: [{ id: mailCallId, name: 'mail_send', arguments: mailArgs }],
          });
          const built = buildPermissionRequest(
            { executionCwd: dir, runtimeWorkspace: dir },
            mailSendSchema as unknown as ToolDefinition,
            mailArgs,
          );
          const verdict = await island.requestPermission({
            type: 'network', tool: 'mail_send', forceConfirm: true,
            parentToolUseId: mailCallId, argsFingerprint: survival.argsFingerprint,
            ledgerFaithful: survival.ledgerFaithful, details: built.details, sessionId,
          });
          appendAndPersist(sessionId, orchestrator, {
            id: `mail-t-denied-${surface}`, role: 'tool', content: verdict.message ?? 'saved as draft', timestamp: 1204,
            toolResults: [{ toolCallId: mailCallId, success: false, error: verdict.message ?? 'saved as draft' }],
          });
          appendAndPersist(sessionId, orchestrator, {
            id: `mail-a-timeout-final-${surface}`, role: 'assistant', content: '邮件已存草稿，待发送后完成归档。', timestamp: 1205,
          });
          return;
        }
        harness.orderLog.push('continuation_send');
        appendAndPersist(sessionId, orchestrator, {
          id: `mail-a-cont-final-${surface}`, role: 'assistant', content: `已发出邮件(${surface})并完成后续归档。`, timestamp: 2201,
        });
      };

      const cronService = getCronService();
      const job = await cronService.createJob({
        name: `邮件草稿续跑-${surface}`, enabled: true, runsOn: 'local',
        scheduleType: 'every', schedule: { type: 'every', interval: 1, unit: 'days' },
        action: { type: 'agent', agentType: 'default', prompt: originalPrompt, allowedPersonalSkillIds: [`skill-mail-${surface}`] },
        metadata: { workingDirectory: dir },
      });
      createdJobIds.push(job.id);

      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const settled = cronService.triggerJob(job.id);
      await waitForImmediate(() => harness.sentCards.length === 1);
      const sentMsgId = harness.sentCards[0].messageId;
      await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE);
      vi.useRealTimers();
      const execution = (await settled)!;

      await vi.waitFor(() => expect(harness.patchedCards.filter((p) => p.messageId === sentMsgId)).toHaveLength(1));
      const draftButtons = extractButtons(harness.patchedCards.find((p) => p.messageId === sentMsgId)!.card);
      const approvalId = readUnattendedApprovalDenials(loadCronExecutionById(execution.id)!.result)[0]?.approvalId ?? '';
      const draft = findPendingOutboundDraftByApprovalId(approvalId)!;
      expect(draft).not.toBeNull();

      simulateColdRestart();
      resetPermissionModeManager();
      expect(harness.activeOrchestrators.size).toBe(0);

      if (surface === 'app') {
        const code = await resolveOutboundDraft(draft.id, 'send', draft.revision, Date.now(), { source: 'app', detachContinuation: false });
        expect(code).toBe(handedOff ? 'OUTBOUND_DRAFT_HANDED_OFF' : 'OUTBOUND_DRAFT_SENT');
        await vi.waitFor(() => expect(getFeishuApprovalCard(db, approvalId)?.finalState).toBe('continuation_finished'), { timeout: 5000 });
      } else {
        const tapResp = await invokeFeishuCardButton(draftButtons[0].action, sentMsgId);
        expect(tapResp?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.toastContinuing);
        await vi.waitFor(() => {
          expect(getApprovalContinuation(db, approvalId)?.state).toBe('finished');
          expect(getFeishuApprovalCard(db, approvalId)?.finalState).toBe('continuation_finished');
        }, { timeout: 5000 });
      }

      if (handedOff) {
        expect(harness.capturedTurns[1].modelPrompt).toContain('Handed to the Mail app, not yet confirmed as sent');
        expect(harness.capturedTurns[1].modelPrompt).not.toContain('Email sent:');
        expect(harness.capturedTurns[1].shownText).toContain('尚未确认发出');
      }
      expect(await resolveOutboundDraft(draft.id, 'send', draft.revision)).toBe('OUTBOUND_DRAFT_CLOSED');
      expect(harness.mailSendCount).toBe(1);
      expect(harness.capturedTurns).toHaveLength(2);
      expect(harness.orderLog).toEqual(['blocked_step:mail_send', 'continuation_send']);
      assertHistoryExactlyOnce(harness.capturedTurns[1].modelInput, {
        originalRequestSubstring: originalPrompt, priorReadCallId: readCallId,
        blockedToolName: 'mail_send', blockedCallId: mailCallId, originalAssistantId: `mail-a-timeout-final-${surface}`,
      });
      expect(harness.capturedTurns[1].options?.toolScope?.optInPersonalSkillIds).toEqual([`skill-mail-${surface}`]);
      expect(loadCronExecutionById(execution.id)?.status).toBe('completed');
    }
    expectNoRawInstructionInConversation();
  });

  it('G1.4 Busy session protection: defers approval when session is busy and refuses to clobber live history if busy mid-flight', async () => {
    const dir = makeTempDir();
    const shareDir = makeTempDir();
    const digestPath = path.join(shareDir, 'busy-digest.md');
    const writeArgs = { file_path: digestPath, content: 'busy-safe' };
    const readCallId = 'tc-busy-read-1';
    const writeCallId = 'tc-busy-write-1';
    const originalPrompt = '忙碌保护：读周报并写 busy-digest.md 后收尾。';

    installWriteTurnHandler({
      prefix: 'busy', dir, digestPath, writeArgs, readCallId, writeCallId,
      continuationReply: '空闲后已完成续跑。',
    });

    const cronService = getCronService();
    const job = await cronService.createJob({
      name: '每日周报-忙碌保护', enabled: true, runsOn: 'local',
      scheduleType: 'every', schedule: { type: 'every', interval: 1, unit: 'days' },
      action: { type: 'agent', agentType: 'default', prompt: originalPrompt },
      metadata: { workingDirectory: dir },
    });
    createdJobIds.push(job.id);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const settled = cronService.triggerJob(job.id);
    await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE);
    vi.useRealTimers();
    const execution = (await settled)!;
    const sessionId = execution.sessionId!;
    const approvalId = readUnattendedApprovalDenials(loadCronExecutionById(execution.id)!.result)[0]?.approvalId ?? '';

    // Part A: Mid-flight busy guard in runCronApprovalContinuationTurn must NOT clobber or release a busy orchestrator.
    const liveOrch = getOrCreateOrchestrator(sessionId);
    const liveSentinel: Message = { id: 'live-sentinel', role: 'user', content: 'active user message', timestamp: 1500 };
    liveOrch.messages = [liveSentinel];
    liveOrch.processing = true;
    harness.sessionStates.set(sessionId, { status: 'running' });
    const releasesBeforeMidFlight = harness.releasedSessions.length;

    const midFlight = await runCronApprovalContinuationTurn({
      db: null, executionId: execution.id, sessionId, approvalId: 'midflight-probe', tool: 'Write',
      stepReplay: { approvalId: 'midflight-probe', tool: 'Write', status: 'succeeded', executedAt: Date.now(), output: 'ok' },
    });
    expect(midFlight.state).toBe('stopped');
    expect(midFlight.reason).toBe('continuation_failed');
    expect(liveOrch.setMessagesCalls).toBe(0);
    expect(liveOrch.messages).toEqual([liveSentinel]);
    expect(harness.releasedSessions.length).toBe(releasesBeforeMidFlight);
    expect(harness.capturedTurns).toHaveLength(1);

    // Part B: Entry-time approval while session is busy queues without touching live orchestrator,
    // then automatically runs once the session transitions to idle.
    const queuedOutcome = await replayDeniedApproval({ executionId: execution.id, approvalId, source: 'app' });
    expect(queuedOutcome.status).toBe('queued');
    expect(getApprovalContinuation(db, approvalId)?.state).toBe('waiting_for_run');
    expect(liveOrch.setMessagesCalls).toBe(0);
    expect(liveOrch.messages).toEqual([liveSentinel]);
    expect(harness.toolExecutions).toHaveLength(0);

    liveOrch.processing = false;
    harness.activeOrchestrators.delete(sessionId);
    harness.sessionStates.set(sessionId, { status: 'idle' });
    for (const listener of [...(harness.tmListeners.get('task_completed') ?? [])]) listener({ sessionId });

    await vi.waitFor(() => {
      expect(getApprovalContinuation(db, approvalId)?.state).toBe('finished');
    }, { timeout: 5000 });

    expect(harness.orderLog).toEqual(['blocked_step:Write', 'continuation_send']);
    expect(harness.capturedTurns).toHaveLength(2);
    assertHistoryExactlyOnce(harness.capturedTurns[1].modelInput, {
      originalRequestSubstring: originalPrompt, priorReadCallId: readCallId,
      blockedToolName: 'Write', blockedCallId: writeCallId, originalAssistantId: 'busy-a-timeout-final',
    });
    expect(loadCronExecutionById(execution.id)?.status).toBe('completed');
  });

  /** Parks the summary Write for the real 30 minutes, then approves it late in the app. */
  async function approveAfterTimeout(prefix: string, continueTurn: TurnHandler, maxRunBudget?: number) {
    await setupFeishuAccount();
    const dir = makeTempDir();
    const digestPath = path.join(makeTempDir(), 'weekly-digest.md');
    installWriteTurnHandler({
      prefix, dir, digestPath, writeArgs: { file_path: digestPath, content: '导入流程通过数：18' },
      readCallId: `tc-${prefix}-read`, writeCallId: `tc-${prefix}-write`, continuationReply: '',
    });
    const firstTurn = harness.turnHandler!;
    harness.turnHandler = (ctx) => (ctx.turnIndex === 1 ? firstTurn(ctx) : continueTurn(ctx));
    const cronService = getCronService();
    const job = await cronService.createJob({
      name: '项目周报晨读', enabled: true, runsOn: 'local', maxRunBudget,
      scheduleType: 'every', schedule: { type: 'every', interval: 1, unit: 'days' },
      action: { type: 'agent', agentType: 'default', prompt: '读周报，写摘要，再写 pass-count-a.txt。' },
      metadata: { workingDirectory: dir },
    });
    createdJobIds.push(job.id);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const settled = cronService.triggerJob(job.id);
    await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE);
    vi.useRealTimers();
    const executionId = (await settled)!.id;
    const approvalId = readUnattendedApprovalDenials(loadCronExecutionById(executionId)!.result)[0]?.approvalId ?? '';
    await replayDeniedApproval({ executionId, approvalId, source: 'app' });
    return { execution: loadCronExecutionById(executionId)!, claim: getApprovalContinuation(db, approvalId)!, approvalId };
  }

  /** A Write in the same session that waited its 30 minutes without an answer. */
  function parkTimedOutWrite(sessionId: string, orchestrator: MockSessionOrchestrator, name: string): string {
    const approvalId = `perm-${name}`;
    const toolCallId = `tc-${name}`;
    const args = { file_path: path.join(makeTempDir(), `${name}.md`), content: name };
    const survival = computeLedgerArgsSurvival('Write', args);
    const at = Date.now();
    appendAndPersist(sessionId, orchestrator, {
      id: `a-${name}`, role: 'assistant', content: '', timestamp: at, toolCalls: [{ id: toolCallId, name: 'Write', arguments: args }],
    });
    repo.insert({
      id: approvalId, kind: 'tool_approval', coordinatorId: sessionId, agentId: null, agentName: null, submittedAt: at,
      payload: { tool: 'Write', sessionId, argsRef: { sessionId, toolCallId }, argsFingerprint: survival.argsFingerprint, ledgerFaithful: survival.ledgerFaithful },
    });
    const feedback = `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out`;
    repo.resolve({ id: approvalId, status: 'rejected', feedback, resolvedAt: at });
    appendAndPersist(sessionId, orchestrator, {
      id: `t-${name}`, role: 'tool', content: feedback, timestamp: at, toolResults: [{ toolCallId, success: false, error: feedback }],
    });
    noteUnattendedApprovalDenial(sessionId, { approvalId, tool: 'Write', requestedAt: at, code: UNATTENDED_APPROVAL_TIMEOUT_CODE });
    return approvalId;
  }

  /**
   * Found in the live run: the card said "waiting for this run to finish" for good. The task manager
   * does not run a continuation, so its end raises none of the manager's events, and the registry
   * reports the run as gone while the agent is still finishing.
   */
  it('G1.5 approvals given while an earlier one is still being continued start one after another as soon as it is over', async () => {
    const waiting: string[] = [];
    const tapped: string[] = [];
    const { execution } = await approveAfterTimeout('queue', async ({ sessionId, orchestrator, turnIndex }) => {
      harness.orderLog.push(`continuation ${turnIndex - 1}`);
      if (turnIndex === 2) {
        for (const name of ['second', 'third']) {
          const approvalId = parkTimedOutWrite(sessionId, orchestrator, name);
          waiting.push(approvalId);
          tapped.push((await replayDeniedApproval({ approvalId, sessionId, source: 'feishu', detach: true })).status);
        }
      }
      appendAndPersist(sessionId, orchestrator, {
        id: `queue-final-${turnIndex}`, role: 'assistant', content: `第 ${turnIndex - 1} 次接着做完了。`, timestamp: Date.now(),
      });
      for (const listener of [...harness.runIdleListeners]) listener();
    });

    expect(tapped).toEqual(['queued', 'queued']);
    await vi.waitFor(() => {
      expect(waiting.map((approvalId) => getApprovalContinuation(db, approvalId)?.state)).toEqual(['finished', 'finished']);
    });
    expect(harness.orderLog).toEqual([
      'blocked_step:Write', 'continuation 1', 'blocked_step:Write', 'continuation 2', 'blocked_step:Write', 'continuation 3',
    ]);
    expect(harness.toolExecutions.slice(1).map((step) => step.args.content)).toEqual(['second', 'third']);
    expect(loadCronExecutionById(execution.id)?.status).toBe('completed');
    expect(harness.runIdleListeners.size).toBe(0);
  });

  it.each([
    ['the not-done verdict arrives while events settle', false],
    ['the user refuses the remaining step', true],
  ])('G2.1 run, claim and card agree that the rest was not done: %s', async (_name, refused) => {
    const reply = '没有写成 pass-count-a.txt，这一步还没做。';
    if (!refused) harness.onEventsSettled = (sessionId) => { if (harness.capturedTurns.length > 1) recordCronNotDone(sessionId); };
    const { execution, claim, approvalId } = await approveAfterTimeout('late', async ({ sessionId, orchestrator }) => {
      if (refused) {
        appendAndPersist(sessionId, orchestrator, {
          id: 'late-a-count', role: 'assistant', content: '', timestamp: 2001,
          toolCalls: [{ id: 'tc-late-count', name: 'Write', arguments: { file_path: 'pass-count-a.txt', content: '18' } }],
        });
        appendAndPersist(sessionId, orchestrator, {
          id: 'late-t-count', role: 'tool', content: '', timestamp: 2002,
          toolResults: [{ toolCallId: 'tc-late-count', success: false, error: 'Permission denied by user.', metadata: { failureCode: AgentFailureCode.PermissionDenied } }],
        });
      }
      appendAndPersist(sessionId, orchestrator, { id: 'late-a-final', role: 'assistant', content: reply, timestamp: 2003 });
    });

    expect(claim.state).toBe('stopped');
    expect(execution.status).toBe('incomplete');
    expect(readDeniedApprovalReplays(execution.result)).toEqual([expect.objectContaining({
      approvalId, status: 'failed', continuationState: 'stopped', continuationSummary: reply,
    })]);
    await vi.waitFor(() => {
      const card = JSON.stringify(harness.patchedCards.at(-1)?.card);
      expect(card).toContain('未能接着做完');
      expect(card).toContain(reply);
    });
  });

  it('G2.2 a continuation that fails still books what it spent, lowers the budget left and lists the step that timed out in it', async () => {
    const { execution, claim } = await approveAfterTimeout('spent', async ({ sessionId }) => {
      recordScopedCost(0.4);
      noteUnattendedApprovalDenial(sessionId, { approvalId: 'perm-later-step', tool: 'Write', requestedAt: 2001, code: UNATTENDED_APPROVAL_TIMEOUT_CODE });
      throw new Error('connection lost');
    }, 1);

    expect(claim).toMatchObject({ state: 'stopped', reason: 'continuation_failed' });
    expect(execution.status).toBe('incomplete');
    expect(execution.cost).toBe(0.4);
    expect((execution.result as { continuationScope: { remainingBudgetUsd: number } }).continuationScope.remainingBudgetUsd).toBe(0.6);
    expect(readUnattendedApprovalDenials(execution.result).map((d) => d.approvalId)).toContain('perm-later-step');
  });

  it.each([
    ['the user pressed Stop', 'agent_cancelled', 'stopped_midway', '剩下的步骤中途停止了，没有做完'],
    ['the model call ended in an error', 'agent_complete', 'continuation_failed', '先读回摘要文件。'],
  ] as const)('G2.3 a continuation cut short is never shown as finished: %s', async (_name, ending, reason, cardText) => {
    // The turn itself returns normally: only its terminal event says it was cut short.
    harness.onEventsSettled = async (sessionId) => {
      if (harness.capturedTurns.length > 1) {
        await settlePrimaryRunSessionStatus(sessionId, ending, new Map(ending === 'agent_complete' ? [[sessionId, { message: 'model error' }]] : []));
      }
    };
    const { execution, claim, approvalId } = await approveAfterTimeout('cut', async ({ sessionId, orchestrator }) => {
      appendAndPersist(sessionId, orchestrator, { id: 'cut-a-partial', role: 'assistant', content: '先读回摘要文件。', timestamp: 2003 });
    });

    expect(claim).toMatchObject({ state: 'stopped', reason });
    expect(execution.status).toBe('incomplete');
    expect(readDeniedApprovalReplays(execution.result)).toEqual([expect.objectContaining({ approvalId, status: 'failed', continuationState: 'stopped', continuationReason: reason })]);
    await vi.waitFor(() => {
      const card = JSON.stringify(harness.patchedCards.at(-1)?.card);
      expect(card).toContain('未能接着做完');
      expect(card).toContain(cardText);
    });
  });

  it('G2.4 stores what the continuation spends while it runs, so a crash loses neither the cost nor the lower budget', async () => {
    const stored = (sessionId: string) => {
      const row = db.prepare('SELECT cost_usd, result FROM cron_executions WHERE session_id = ?').get(sessionId) as { cost_usd: number | null; result: string };
      const result = JSON.parse(row.result) as { costUsd?: number; continuationScope: { remainingBudgetUsd: number } };
      return [row.cost_usd, result.costUsd, result.continuationScope.remainingBudgetUsd];
    };
    const midway: unknown[] = [];
    const { execution } = await approveAfterTimeout('live-cost', async ({ sessionId, orchestrator }) => {
      recordScopedCost(0.4);
      midway.push(stored(sessionId));
      recordScopedCost(0.1);
      midway.push(stored(sessionId));
      appendAndPersist(sessionId, orchestrator, { id: 'cost-a-final', role: 'assistant', content: '剩下的步骤做完了。', timestamp: 2003 });
    }, 1);

    // Nothing is counted twice when the finished turn is merged.
    expect({ midway, final: stored(execution.sessionId!) }).toEqual({
      midway: [[0.4, 0.4, 0.6], [0.5, 0.5, 0.5]],
      final: [0.5, 0.5, 0.5],
    });
  });

  it('G2.5 the finished run reads as finished: the report from before the approval is kept apart with its own files', async () => {
    const outcome = '摘要已写好并读回，通过数 18 已写入。';
    const { execution } = await approveAfterTimeout('report', async ({ sessionId, orchestrator }) => {
      appendAndPersist(sessionId, orchestrator, { id: 'report-a-final', role: 'assistant', content: outcome, timestamp: 2003 });
    });

    const result = execution.result as { digest: Record<string, unknown>; originalSummary: string };
    expect(execution.status).toBe('completed');
    expect(result.originalSummary).toBeTruthy();
    expect(result.digest).toMatchObject({ summary: outcome, fullSummary: outcome });
    expect(readCronRunReports(execution.result)).toEqual([
      { text: result.originalSummary, artifacts: [] },
      { text: outcome, artifacts: result.digest.artifacts },
    ]);
  });
});
