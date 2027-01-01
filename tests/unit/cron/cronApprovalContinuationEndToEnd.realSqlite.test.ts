// ============================================================================
// N-CRON-APPROVAL-PARK-RESUME-CONTINUE — Focused Hermetic End-to-End Test
// ============================================================================
// Exercises all 15 runtime host/shared paths together with real better-sqlite3,
// real ChannelManager, real FeishuChannel, real lark.EventDispatcher,
// real ApprovalFeishuRelay, real CronService.triggerJob, real executeCronAgentAction,
// real recordCronAutomationExecution, real cronPersistence, real replayDeniedApproval,
// real cronApprovalContinuation, real outboundDraft, real feishuApprovalDecision,
// real feishuApprovalCardBuilder, real feishuApprovalCardStore, real approvalParkEvents,
// real cronDeniedApprovalReplay, and real FEISHU_APPROVAL_CARD_TEXT.
// Only network SDK client, LLM turn, and tool I/O are stubbed.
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
import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import { mailSendSchema } from '../../../src/host/tools/modules/connectors/mailSend.schema';
import { buildPermissionRequest } from '../../../src/host/tools/permissionRequestBuilder';
import {
  isReplayableUnattendedDenial,
  readDeniedApprovalReplays,
  readUnattendedApprovalDenials,
  UNATTENDED_APPROVAL_TIMEOUT_CODE,
} from '../../../src/shared/cronDeniedApprovalReplay';
import { FEISHU_APPROVAL_CARD_TEXT } from '../../../src/shared/i18n/feishuApprovalCard';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';

const harness = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  repo: null as PendingApprovalRepository | null,
  dispatchers: new Map<string, lark.EventDispatcher>(),
  sentCards: [] as Array<{ messageId: string; content: Record<string, unknown> }>,
  patchedCards: [] as Array<{ messageId: string; card: Record<string, unknown> }>,
  msgSeq: 0,
  locale: 'zh' as 'zh' | 'en',
  messagesBySession: new Map<string, Message[]>(),
  workingDirectoryBySession: new Map<string, string | null>(),
  sessionSeq: 0,
  orchestrator: null as {
    setExecutionTopology: ReturnType<typeof vi.fn>;
    sendMessage: ReturnType<typeof vi.fn>;
    getMessages: ReturnType<typeof vi.fn>;
    cancel: ReturnType<typeof vi.fn>;
  } | null,
  toolExecutions: [] as Array<{ name: string; args: Record<string, unknown> }>,
  mailSendCount: 0,
  automationEvents: [] as Array<{ sourceRefId: string; configPatch?: Record<string, unknown> }>,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => harness.db,
    getPendingApprovalRepo: () => {
      if (!harness.repo) throw new Error('repo not initialized');
      return harness.repo;
    },
    getMessages: (sessionId: string) => harness.messagesBySession.get(sessionId) ?? [],
    getSession: (sessionId: string) => {
      const dir = harness.workingDirectoryBySession.get(sessionId);
      if (!harness.db) {
        return dir !== undefined ? { id: sessionId, workingDirectory: dir ?? undefined } : null;
      }
      const row = harness.db.prepare('SELECT id, title, origin, source_run_id FROM sessions WHERE id = ?').get(sessionId) as {
        id: string;
        title?: string;
        origin?: string | null;
        source_run_id?: string | null;
      } | undefined;
      if (!row) return null;
      return {
        id: sessionId,
        title: row.title,
        origin: row.origin ? JSON.parse(row.origin) : undefined,
        sourceRunId: row.source_run_id ?? undefined,
        workingDirectory: dir ?? undefined,
      };
    },
  }),
}));

vi.mock('../../../src/host/services', async () => {
  const { SessionRepository } = await vi.importActual<
    typeof import('../../../src/host/services/core/repositories/SessionRepository')
  >('../../../src/host/services/core/repositories/SessionRepository');
  return {
    getSessionManager: () => ({
      getSession: async (sessionId: string) => (
        harness.db ? new SessionRepository(harness.db).getSession(sessionId, { userId: null }) : null
      ),
      sessionExists: (sessionId: string) => (
        harness.db !== null && new SessionRepository(harness.db).getSession(sessionId, { userId: null }) !== null
      ),
    }),
  };
});

vi.mock('../../../src/host/services/auth', () => ({
  getAuthService: () => ({ getCurrentUser: () => null }),
}));

vi.mock('../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer: vi.fn(),
  ipcHost: { handle: vi.fn() },
}));

vi.mock('../../../src/host/platform/windowBridge', () => ({
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));

vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: vi.fn(), notifyNeedsInput: vi.fn() },
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: harness.locale } }),
  }),
}));

vi.mock('../../../src/host/config/hostUiLocale', () => ({
  getHostUiLocale: () => harness.locale,
}));

vi.mock('../../../src/host/channels/feishu/feishuWsHolderLock', () => ({
  claimFeishuWsHolderLock: () => ({ otherHolderDetected: false }),
  releaseFeishuWsHolderLock: () => undefined,
}));

vi.mock('../../../src/host/security/auditLogger', () => ({
  getAuditLogger: () => ({
    logSecurityIncident: vi.fn(),
    log: vi.fn(),
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: vi.fn(() => fake), logger: fake, default: fake };
});

vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: vi.fn(async () => undefined),
    recordEvent: vi.fn(async (input: { sourceRefId: string; configPatch?: Record<string, unknown>; status?: string; recordStatus?: string }) => {
      harness.automationEvents.push({ sourceRefId: input.sourceRefId, configPatch: input.configPatch });
      if (!harness.db || !input.configPatch) return;
      const id = `cron:${input.sourceRefId}`;
      const existing = harness.db.prepare('SELECT config_json FROM session_automations WHERE id = ?').get(id) as { config_json?: string } | undefined;
      const merged = { ...(existing?.config_json ? JSON.parse(existing.config_json) : {}), ...input.configPatch };
      const now = Date.now();
      harness.db.prepare(`
        INSERT INTO session_automations (id, type, status, title, source_ref_id, config_json, created_at, updated_at)
        VALUES (?, 'cron', ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET status = excluded.status, config_json = excluded.config_json, updated_at = excluded.updated_at
      `).run(id, input.recordStatus ?? input.status ?? 'active', input.sourceRefId, input.sourceRefId, JSON.stringify(merged), now, now);
    }),
    getBySourceRef: vi.fn((_type: string, sourceRefId: string) => {
      if (!harness.db) return null;
      const row = harness.db.prepare('SELECT id, config_json FROM session_automations WHERE id = ?')
        .get(`cron:${sourceRefId}`) as { id: string; config_json?: string } | undefined;
      if (!row) return null;
      return { id: row.id, config: row.config_json ? JSON.parse(row.config_json) : {} };
    }),
    upsert: vi.fn(() => undefined),
    listPendingReview: () => {
      if (!harness.db) return [];
      const rows = harness.db.prepare('SELECT id, config_json FROM session_automations').all() as Array<{ id: string; config_json?: string }>;
      return rows.map((r) => ({ id: r.id, config: r.config_json ? JSON.parse(r.config_json) : {} }));
    },
  }),
}));

vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async (def: { id: string; name: string; metadata?: Record<string, unknown> }, _action: unknown, executionId?: string) => {
    const id = `cron-e2e-session-${++harness.sessionSeq}`;
    const workingDirectory = typeof def.metadata?.workingDirectory === 'string'
      ? def.metadata.workingDirectory
      : '/tmp';
    harness.workingDirectoryBySession.set(id, workingDirectory);
    if (harness.db) {
      harness.db.prepare(`
        INSERT OR REPLACE INTO sessions(id, origin, source_run_id, title, model_provider, model_name, created_at, updated_at)
        VALUES(?, ?, ?, ?, 'test', 'test', ?, ?)
      `).run(
        id,
        JSON.stringify({ kind: 'cron', id: def.id, name: def.name }),
        executionId ?? null,
        def.name,
        Date.now(),
        Date.now(),
      );
    }
    return { id, workingDirectory };
  },
}));

vi.mock('../../../src/host/cron/cronAgentRoleContext', () => ({
  buildCronAgentRunOptions: async () => ({}),
}));

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    waitUntilReady: async () => true,
    getOrCreateCurrentOrchestrator: () => harness.orchestrator,
    getOrchestrator: () => harness.orchestrator,
    setWorkingDirectory: vi.fn(),
    whenAgentEventsSettled: async () => undefined,
    releaseSettledSession: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

vi.mock('../../../src/host/tools/toolExecutor', () => ({
  ToolExecutor: class MockToolExecutor {
    async execute(name: string, args: Record<string, unknown>) {
      harness.toolExecutions.push({ name, args });
      if (name === 'mail_send') {
        harness.mailSendCount += 1;
        return { success: true, output: 'mail sent ok' };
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
          const messageId = `om_e2e_card_${++harness.msgSeq}`;
          harness.sentCards.push({
            messageId,
            content: JSON.parse(args.data.content) as Record<string, unknown>,
          });
          return { code: 0, data: { message_id: messageId, chat_id: args.data.receive_id } };
        },
        patch: async (args: { path: { message_id: string }; data: { content: string } }) => {
          harness.patchedCards.push({
            messageId: args.path.message_id,
            card: JSON.parse(args.data.content) as Record<string, unknown>,
          });
          return { code: 0 };
        },
      },
    };
    contact = { user: { get: async () => ({ code: 0, data: { user: { name: 'Owner' } } }) } };
    request = async () => ({ code: 0, bot: { open_id: 'ou_bot_e2e' } });
  }
  class StubWSClient {
    private appId: string;
    private onReady?: () => void;
    constructor(opts: { appId: string; onReady?: () => void }) {
      this.appId = opts.appId;
      this.onReady = opts.onReady;
    }
    async start(params: { eventDispatcher: lark.EventDispatcher; onReady?: () => void }) {
      harness.dispatchers.set(this.appId, params.eventDispatcher);
      (params.onReady ?? this.onReady)?.();
    }
    close() {
      // noop
    }
  }
  return { ...actual, Client: StubClient, WSClient: StubWSClient };
});

// Real production modules covering all 15 listed paths:
import { approvalParkEvents } from '../../../src/host/agent/approvalParkEvents';
import { findPendingOutboundDraftByApprovalId } from '../../../src/host/agent/outboundDraft';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import { ChannelManager } from '../../../src/host/channels/channelManager';
import { ApprovalFeishuRelay } from '../../../src/host/channels/feishu/approvalFeishuRelay';
import { classifyLedgerApprovalOutcome } from '../../../src/host/channels/feishu/feishuApprovalCardBuilder';
import {
  getFeishuApprovalCard,
  isFeishuApprovalCardFinalState,
  listOpenSentFeishuApprovalCards,
} from '../../../src/host/channels/feishu/feishuApprovalCardStore';
import { feishuReportTarget } from '../../../src/host/channels/feishu/reportTarget';
import { getApprovalContinuation } from '../../../src/host/cron/cronApprovalContinuation';
import { recordCronAutomationExecution } from '../../../src/host/cron/cronAutomationBridge';
import { loadCronExecutionById } from '../../../src/host/cron/cronPersistence';
import { getCronService } from '../../../src/host/cron/cronService';
import { replayDeniedApproval } from '../../../src/host/cron/replayDeniedApproval';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { RoleReportDelivery } from '../../../src/host/services/roleAssets/roleReportDelivery';
import { installReportDelivery } from '../../../src/host/services/roleAssets/roleReportRouting';

const APP_ID = 'cli_feishu_e2e_app';
const APP_SECRET = 'sec_feishu_e2e_secret';
const DM_CHAT = 'oc_dm_e2e_1';
const OWNER_OPEN_ID = 'ou_owner_e2e_1';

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

function extractCardText(card: Record<string, unknown>): string {
  const body = card.body as { elements: Array<Record<string, unknown>> };
  return body.elements
    .filter((e) => e.tag === 'markdown' || e.tag === 'div')
    .map((e) => (typeof e.content === 'string' ? e.content : (e.text as { content?: string } | undefined)?.content ?? ''))
    .join('\n');
}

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
      event_id: `evt_e2e_${++harness.msgSeq}`,
      event_type: 'card.action.trigger',
      create_time: String(Date.now()),
      tenant_key: 'tenant_e2e',
      app_id: APP_ID,
    },
    event: {
      token: 'cb-token',
      action: { tag: 'button', value: { action: actionValue } },
      host: 'im_message',
      context: { open_message_id: messageId, open_chat_id: DM_CHAT },
      operator: { tenant_key: 'tenant_e2e', open_id: OWNER_OPEN_ID },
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

describe('N-CRON-APPROVAL-PARK-RESUME-CONTINUE hermetic cross-module flow (all 15 listed paths)', () => {
  let db: Database.Database;
  let repo: PendingApprovalRepository;
  let manager: ChannelManager;
  let delivery: RoleReportDelivery;
  let relay: ApprovalFeishuRelay;
  let tempDirs: string[] = [];
  let createdJobIds: string[] = [];

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-cron-e2e-'));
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
    const account = await manager.addAccount('Feishu E2E', 'feishu', config);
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

  beforeEach(async () => {
    harness.dispatchers.clear();
    harness.sentCards.length = 0;
    harness.patchedCards.length = 0;
    harness.msgSeq = 0;
    harness.locale = 'zh';
    harness.messagesBySession.clear();
    harness.workingDirectoryBySession.clear();
    harness.sessionSeq = 0;
    harness.orchestrator = null;
    harness.toolExecutions.length = 0;
    harness.mailSendCount = 0;
    harness.automationEvents.length = 0;
    tempDirs = [];
    createdJobIds = [];
    resetPermissionModeManager();

    db = new Database(':memory:');
    applyTestSessionSchema(db);
    db.exec(EXTRA_SCHEMA);
    repo = new PendingApprovalRepository(db);
    harness.db = db;
    harness.repo = repo;

    manager = ChannelManager.getInstance();
    await manager.disconnectAll();
    for (const acc of manager.getAccounts()) {
      await manager.deleteAccount(acc.id);
    }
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
    for (const jobId of createdJobIds) {
      await cron.deleteJob(jobId).catch(() => undefined);
    }
    relay.stop();
    installReportDelivery();
    await manager.disconnectAll();
    for (const acc of manager.getAccounts()) {
      await manager.deleteAccount(acc.id);
    }
    db.close();
    harness.db = null;
    harness.repo = null;
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  it('runs Write cron job -> 30-min timeout -> Feishu card with two buttons -> Approve and continue -> step + continuation -> merged run, review inbox, and final card', async () => {
    await setupFeishuAccount();
    const dir = makeTempDir();
    const shareDir = makeTempDir();
    const digestPath = path.join(shareDir, 'weekly-digest.md');
    const args = { file_path: digestPath, content: 'line1\nline2\n导入流程通过数：18' };
    const toolCallId = 'tc-e2e-write-1';
    const survival = computeLedgerArgsSurvival('Write', args);

    const island = new OrchestratorPermissionIsland({
      getSettings: () => settings(),
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'async_agent',
      hasApprovalUi: () => false,
      onEvent: vi.fn(),
      injectedPendingApprovalRepo: repo,
    });

    const continuationEvents: Array<{ approvalId: string; state: string }> = [];
    approvalParkEvents.on('continuation', (ev) => {
      continuationEvents.push({ approvalId: ev.approvalId, state: ev.state });
    });

    const sendCalls: Array<{ message: string; turnContext?: string }> = [];
    let activeSessionId = '';
    harness.orchestrator = {
      setExecutionTopology: vi.fn(),
      cancel: vi.fn(async () => undefined),
      getMessages: vi.fn(() => harness.messagesBySession.get(activeSessionId) ?? []),
      sendMessage: vi.fn(async (message: string, _attachments?: unknown, opts?: { turnSystemContext?: string[] }) => {
        sendCalls.push({ message, turnContext: opts?.turnSystemContext?.join('\n') });
        if (sendCalls.length === 1) {
          activeSessionId = `cron-e2e-session-${harness.sessionSeq}`;
          getPermissionModeManager().markUnattendedSession(activeSessionId);
          getPermissionModeManager().markUnattendedApprovalDegrade(activeSessionId);

          const initialMsgs: Message[] = [
            {
              id: 'msg-a1',
              role: 'assistant',
              content: '',
              timestamp: Date.now(),
              toolCalls: [{ id: toolCallId, name: 'Write', arguments: args }],
            },
          ];
          harness.messagesBySession.set(activeSessionId, initialMsgs);

          const verdict = await island.requestPermission({
            type: 'file_write',
            tool: 'Write',
            forceConfirm: true,
            parentToolUseId: toolCallId,
            argsFingerprint: survival.argsFingerprint,
            ledgerFaithful: survival.ledgerFaithful,
            details: { filePath: digestPath },
            sessionId: activeSessionId,
          });
          initialMsgs.push(
            {
              id: 'msg-t1',
              role: 'tool',
              content: verdict.message ?? 'denied',
              timestamp: Date.now(),
              toolResults: [{
                toolCallId,
                success: false,
                error: verdict.message ?? `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out`,
              }],
            },
            {
              id: 'msg-a2',
              role: 'assistant',
              content: '已读取周报，写入步骤等待审批超时未完成。',
              timestamp: Date.now(),
            },
          );
          return;
        }

        // Second turn = production continuation turn in the original session.
        const msgs = harness.messagesBySession.get(activeSessionId) ?? [];
        const sourcePath = path.join(dir, '项目周报.md');
        msgs.push(
          {
            id: 'msg-cont-read',
            role: 'assistant',
            content: '',
            timestamp: Date.now(),
            toolCalls: [digestPath, sourcePath].map((file, i) => ({ id: `tc-cont-read-${i}`, name: 'Read', arguments: { file_path: file } })),
          },
          {
            id: 'msg-cont-read-result',
            role: 'tool',
            content: '',
            timestamp: Date.now(),
            toolResults: [0, 1].map((i) => ({ toolCallId: `tc-cont-read-${i}`, success: true, output: '导入流程通过数：18' })),
          },
          {
            id: 'msg-cont-final',
            role: 'assistant',
            content: `已读回 weekly-digest.md 并完成剩余步骤，导入流程通过数为 18。\n<cron_summary>\n剩余步骤已完成。\nartifact: ${digestPath}\nartifact: ${sourcePath}\n</cron_summary>`,
            timestamp: Date.now(),
          },
        );
        harness.messagesBySession.set(activeSessionId, msgs);
      }),
    };

    const cronService = getCronService();
    const job = await cronService.createJob({
      name: '每日周报整理',
      enabled: true,
      runsOn: 'local',
      scheduleType: 'every',
      schedule: { type: 'every', interval: 1, unit: 'days' },
      action: { type: 'agent', agentType: 'default', prompt: '整理周报并输出通过数' },
      metadata: { workingDirectory: dir },
    });
    createdJobIds.push(job.id);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const settled = cronService.triggerJob(job.id);

    // Parked Feishu card is sent via real ApprovalFeishuRelay + FeishuChannel.
    await waitForImmediate(() => harness.sentCards.length === 1);
    const sentMsgId = harness.sentCards[0].messageId;

    // 30-minute unattended timeout degrades the approval and patches the card with 2 buttons.
    await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE);
    vi.useRealTimers();
    const execution = (await settled)!;

    await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
    const timeoutPatch = harness.patchedCards[0];
    expect(timeoutPatch.messageId).toBe(sentMsgId);
    expect(extractCardText(timeoutPatch.card)).toContain('30 分钟内没人批');
    const timeoutButtons = extractButtons(timeoutPatch.card);
    expect(timeoutButtons.map((b) => b.text)).toEqual([
      FEISHU_APPROVAL_CARD_TEXT.zh.approveAndContinue,
      FEISHU_APPROVAL_CARD_TEXT.zh.noThanks,
    ]);

    const storedAfterTimeout = loadCronExecutionById(execution.id)!;
    const denials = readUnattendedApprovalDenials(storedAfterTimeout.result);
    expect(denials).toHaveLength(1);
    expect(isReplayableUnattendedDenial(denials[0])).toBe(true);
    const approvalId = denials[0].approvalId ?? '';
    expect(approvalId).not.toBe('');

    const cardRowAfterTimeout = getFeishuApprovalCard(db, approvalId);
    expect(cardRowAfterTimeout?.finalState).toBe('timeout_actionable');
    expect(isFeishuApprovalCardFinalState(cardRowAfterTimeout?.finalState ?? null)).toBe(false);
    expect(listOpenSentFeishuApprovalCards(db).map((c) => c.approvalId)).toContain(approvalId);
    expect(classifyLedgerApprovalOutcome(repo.getById(approvalId)!)).toBe('timeout');

    // Tap "Approve and continue" via real lark.EventDispatcher -> FeishuChannel -> ApprovalFeishuRelay -> decideValidatedUnattendedApproval -> replayDeniedApproval.
    const tapResp = await invokeFeishuCardButton(timeoutButtons[0].action, sentMsgId);
    expect(tapResp?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.toastContinuing);

    // Wait for detached continuation to finish and patch the Feishu card to final state.
    await vi.waitFor(() => {
      expect(getApprovalContinuation(db, approvalId)?.state).toBe('finished');
      const latestCard = getFeishuApprovalCard(db, approvalId);
      expect(latestCard?.finalState).toBe('continuation_finished');
    }, { timeout: 5000 });

    // Verify tool executed once, real file written, and continuation ran once in same session.
    expect(harness.toolExecutions).toHaveLength(1);
    expect(harness.toolExecutions[0].name).toBe('Write');
    expect(fs.readFileSync(digestPath, 'utf8')).toContain('导入流程通过数：18');
    expect(sendCalls).toHaveLength(2);
    expect(sendCalls[1].turnContext).toContain('<untrusted_step_output>');
    expect(sendCalls[1].message).not.toContain('<untrusted_step_output>');

    // Same execution record merged to 'completed' in SQLite and in CronService cache.
    const finalExecution = loadCronExecutionById(execution.id)!;
    expect(finalExecution.id).toBe(execution.id);
    expect(finalExecution.sessionId).toBe(activeSessionId);
    expect(finalExecution.status).toBe('completed');
    const finalReplays = readDeniedApprovalReplays(finalExecution.result);
    expect(finalReplays).toEqual([
      expect.objectContaining({
        approvalId,
        status: 'succeeded',
        continuationState: 'finished',
      }),
    ]);

    // Found in the live run: the file written by the approved step was dropped as "only read".
    // The source file, which really was only read, stays out.
    expect((finalExecution.result as { digest: { artifacts: string[] } }).digest.artifacts).toEqual([digestPath]);

    // CronService cached history synced via syncCachedExecutionResult.
    const cachedHistory = cronService.getJobExecutions(job.id);
    expect(cachedHistory.find((e) => e.id === execution.id)?.status).toBe('completed');

    // recordCronAutomationExecution preserves deniedApprovalReplays in pendingReview.
    const eventsBefore = harness.automationEvents.length;
    await recordCronAutomationExecution(job, finalExecution, (def) => def);
    expect(harness.automationEvents.length).toBe(eventsBefore + 1);
    const reviewRow = db.prepare('SELECT config_json FROM session_automations WHERE id = ?')
      .get(`cron:${job.id}`) as { config_json: string };
    const reviewConfig = JSON.parse(reviewRow.config_json) as {
      pendingReview: { deniedApprovalReplays?: Array<{ approvalId: string; status: string }> };
    };
    expect(reviewConfig.pendingReview.deniedApprovalReplays?.[0]).toEqual(
      expect.objectContaining({ approvalId, status: 'succeeded' }),
    );

    // Final card has no buttons and is marked final in SQLite.
    const lastPatch = harness.patchedCards[harness.patchedCards.length - 1];
    expect(extractCardText(lastPatch.card)).toContain('已批准并接着做完');
    expect(extractButtons(lastPatch.card)).toHaveLength(0);
    expect(isFeishuApprovalCardFinalState(getFeishuApprovalCard(db, approvalId)?.finalState ?? null)).toBe(true);
    expect(listOpenSentFeishuApprovalCards(db).map((c) => c.approvalId)).not.toContain(approvalId);
    expect(continuationEvents.some((e) => e.approvalId === approvalId && e.state === 'finished')).toBe(true);

    // Repeat tap in Feishu or app does nothing.
    const repeatFeishu = await invokeFeishuCardButton(timeoutButtons[0].action, sentMsgId);
    expect(repeatFeishu?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.toastAlreadyHandled);
    const repeatApp = await replayDeniedApproval({ executionId: execution.id, approvalId, source: 'app' });
    expect(repeatApp.status).toBe('already_replayed');
    expect(harness.toolExecutions).toHaveLength(1);
    expect(sendCalls).toHaveLength(2);
  });

  it('runs timed-out mail_send draft -> Feishu draft_saved card -> Approve and continue -> resolveOutboundDraft sends once and continues once', async () => {
    await setupFeishuAccount();
    const dir = makeTempDir();
    const mailArgs = { to: ['boss@example.com'], subject: '周报汇总', content: '本周导入通过 18 条。' };
    const toolCallId = 'tc-e2e-mail-1';
    const survival = computeLedgerArgsSurvival('mail_send', mailArgs);

    const island = new OrchestratorPermissionIsland({
      getSettings: () => settings(),
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'async_agent',
      hasApprovalUi: () => false,
      onEvent: vi.fn(),
      injectedPendingApprovalRepo: repo,
    });

    let sendCount = 0;
    let activeSessionId = '';
    harness.orchestrator = {
      setExecutionTopology: vi.fn(),
      cancel: vi.fn(async () => undefined),
      getMessages: vi.fn(() => harness.messagesBySession.get(activeSessionId) ?? []),
      sendMessage: vi.fn(async () => {
        sendCount += 1;
        if (sendCount === 1) {
          activeSessionId = `cron-e2e-session-${harness.sessionSeq}`;
          getPermissionModeManager().markUnattendedSession(activeSessionId);
          getPermissionModeManager().markUnattendedApprovalDegrade(activeSessionId);

          const msgs: Message[] = [
            {
              id: 'msg-mail-a1',
              role: 'assistant',
              content: '',
              timestamp: Date.now(),
              toolCalls: [{ id: toolCallId, name: 'mail_send', arguments: mailArgs }],
            },
          ];
          harness.messagesBySession.set(activeSessionId, msgs);

          const built = buildPermissionRequest(
            { executionCwd: dir, runtimeWorkspace: dir },
            mailSendSchema as unknown as ToolDefinition,
            mailArgs,
          );
          const verdict = await island.requestPermission({
            type: 'network',
            tool: 'mail_send',
            forceConfirm: true,
            parentToolUseId: toolCallId,
            argsFingerprint: survival.argsFingerprint,
            ledgerFaithful: survival.ledgerFaithful,
            details: built.details,
            sessionId: activeSessionId,
          });
          msgs.push(
            {
              id: 'msg-mail-t1',
              role: 'tool',
              content: verdict.message ?? 'saved as draft',
              timestamp: Date.now(),
              toolResults: [{ toolCallId, success: false, error: verdict.message ?? 'saved as draft' }],
            },
            {
              id: 'msg-mail-a2',
              role: 'assistant',
              content: '邮件已存为草稿，等待批准发送后再汇总。',
              timestamp: Date.now(),
            },
          );
          return;
        }

        const msgs = harness.messagesBySession.get(activeSessionId) ?? [];
        msgs.push({
          id: 'msg-mail-cont-final',
          role: 'assistant',
          content: '邮件发出后已完成后续归档步骤。',
          timestamp: Date.now(),
        });
        harness.messagesBySession.set(activeSessionId, msgs);
      }),
    };

    const cronService = getCronService();
    const job = await cronService.createJob({
      name: '每日邮件周报',
      enabled: true,
      runsOn: 'local',
      scheduleType: 'every',
      schedule: { type: 'every', interval: 1, unit: 'days' },
      action: { type: 'agent', agentType: 'default', prompt: '发周报邮件并归档' },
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
    const draftPatch = harness.patchedCards[0];
    const draftButtons = extractButtons(draftPatch.card);
    expect(draftButtons.map((b) => b.text)).toEqual([
      FEISHU_APPROVAL_CARD_TEXT.zh.approveAndContinue,
      FEISHU_APPROVAL_CARD_TEXT.zh.noThanks,
    ]);

    const approvals = repo.listByKindAndStatus('tool_approval', 'rejected');
    expect(approvals).toHaveLength(1);
    const approvalId = approvals[0].id;
    expect(classifyLedgerApprovalOutcome(approvals[0])).toBe('draft_saved');
    expect(findPendingOutboundDraftByApprovalId(approvalId)).not.toBeNull();
    expect(getFeishuApprovalCard(db, approvalId)?.finalState).toBe('draft_saved_actionable');

    // Tap "Approve and continue" on the saved-draft Feishu card -> resolveOutboundDraft -> OUTBOUND_DRAFT_SENT -> continuation.
    const tapResp = await invokeFeishuCardButton(draftButtons[0].action, sentMsgId);
    expect(tapResp?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.toastContinuing);

    await vi.waitFor(() => {
      expect(getApprovalContinuation(db, approvalId)?.state).toBe('finished');
      expect(getFeishuApprovalCard(db, approvalId)?.finalState).toBe('continuation_finished');
    }, { timeout: 5000 });

    expect(harness.mailSendCount).toBe(1);
    expect(sendCount).toBe(2);
    expect(loadCronExecutionById(execution.id)?.status).toBe('completed');

    // Repeat tap does not send a second email.
    const repeat = await invokeFeishuCardButton(draftButtons[0].action, sentMsgId);
    expect(repeat?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.toastAlreadyHandled);
    expect(harness.mailSendCount).toBe(1);
  });

  it('handles No thanks on timed-out Feishu card -> records declined continuation -> removes card buttons and blocks subsequent app approval', async () => {
    await setupFeishuAccount();
    const dir = makeTempDir();
    const shareDir = makeTempDir();
    const digestPath = path.join(shareDir, 'declined-digest.md');
    const args = { file_path: digestPath, content: 'never written' };
    const toolCallId = 'tc-e2e-decline-1';
    const survival = computeLedgerArgsSurvival('Write', args);

    const island = new OrchestratorPermissionIsland({
      getSettings: () => settings(),
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'async_agent',
      hasApprovalUi: () => false,
      onEvent: vi.fn(),
      injectedPendingApprovalRepo: repo,
    });

    let activeSessionId = '';
    harness.orchestrator = {
      setExecutionTopology: vi.fn(),
      cancel: vi.fn(async () => undefined),
      getMessages: vi.fn(() => harness.messagesBySession.get(activeSessionId) ?? []),
      sendMessage: vi.fn(async () => {
        activeSessionId = `cron-e2e-session-${harness.sessionSeq}`;
        getPermissionModeManager().markUnattendedSession(activeSessionId);
        getPermissionModeManager().markUnattendedApprovalDegrade(activeSessionId);

        const msgs: Message[] = [
          {
            id: 'msg-dec-a1',
            role: 'assistant',
            content: '',
            timestamp: Date.now(),
            toolCalls: [{ id: toolCallId, name: 'Write', arguments: args }],
          },
        ];
        harness.messagesBySession.set(activeSessionId, msgs);

        const verdict = await island.requestPermission({
          type: 'file_write',
          tool: 'Write',
          forceConfirm: true,
          parentToolUseId: toolCallId,
          argsFingerprint: survival.argsFingerprint,
          ledgerFaithful: survival.ledgerFaithful,
          details: { filePath: digestPath },
          sessionId: activeSessionId,
        });
        msgs.push(
          {
            id: 'msg-dec-t1',
            role: 'tool',
            content: verdict.message ?? 'denied',
            timestamp: Date.now(),
            toolResults: [{ toolCallId, success: false, error: verdict.message ?? `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out` }],
          },
          {
            id: 'msg-dec-a2',
            role: 'assistant',
            content: '写入步骤超时，未完成。',
            timestamp: Date.now(),
          },
        );
      }),
    };

    const cronService = getCronService();
    const job = await cronService.createJob({
      name: '拒绝续跑测试任务',
      enabled: true,
      runsOn: 'local',
      scheduleType: 'every',
      schedule: { type: 'every', interval: 1, unit: 'days' },
      action: { type: 'agent', agentType: 'default', prompt: '写摘要到共享目录' },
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

    const declineResp = await invokeFeishuCardButton(timeoutButtons[1].action, sentMsgId);
    expect(declineResp?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.toastDeclined);

    await vi.waitFor(() => {
      expect(getFeishuApprovalCard(db, approvalId)?.finalState).toBe('continuation_declined');
    });
    const lastPatch = harness.patchedCards[harness.patchedCards.length - 1];
    expect(extractCardText(lastPatch.card)).toContain('已放弃接着做');
    expect(extractButtons(lastPatch.card)).toHaveLength(0);

    // Subsequent app approval is blocked and executes nothing.
    const appAttempt = await replayDeniedApproval({ executionId: execution.id, approvalId, source: 'app' });
    expect(appAttempt.status).toBe('declined');
    expect(harness.toolExecutions).toHaveLength(0);
    expect(fs.existsSync(digestPath)).toBe(false);
  });
});
