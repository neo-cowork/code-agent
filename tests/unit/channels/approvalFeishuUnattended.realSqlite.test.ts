// ============================================================================
// N-CRON-APPROVAL-PARK-RESUME-IMCARD ①–③ + Item 7 real-SQLite & SDK tests
// ============================================================================
// Uses real better-sqlite3, real ChannelManager, real FeishuChannel, real
// lark.EventDispatcher, real RoleReportDelivery, and real ApprovalFeishuRelay
// with only platform network I/O stubbed.
// ============================================================================

import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type * as lark from '@larksuiteoapi/node-sdk';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { ChannelManager } from '../../../src/host/channels/channelManager';
import { FeishuChannel } from '../../../src/host/channels/feishu/feishuChannel';
import { TelegramChannel } from '../../../src/host/channels/telegram/telegramChannel';
import { reportTarget as telegramReportTarget } from '../../../src/host/channels/telegram/reportTarget';
import { feishuReportTarget } from '../../../src/host/channels/feishu/reportTarget';
import { approvalParkEvents } from '../../../src/host/agent/approvalParkEvents';
import { ApprovalFeishuRelay } from '../../../src/host/channels/feishu/approvalFeishuRelay';
import { getHostUiLocale } from '../../../src/host/config/hostUiLocale';
import { buildApprovalLedgerRow, buildParkedArgsPreview } from '../../../src/host/agent/approvalLedgerRow';
import { clearSessionSecretTaint, registerSessionSecretTaint } from '../../../src/host/security/secretTaintRegistry';
import { RoleReportDelivery } from '../../../src/host/services/roleAssets/roleReportDelivery';
import { installReportDelivery } from '../../../src/host/services/roleAssets/roleReportRouting';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { settleCronLoginWallPause } from '../../../src/host/cron/cronLoginWallPause';
import { INTERACTION_TIMEOUTS, ROLE_PROACTIVITY } from '../../../src/shared/constants';
import { OUTBOUND_APPROVAL_DEGRADE } from '../../../src/shared/constants/pendingApproval';
import { UNATTENDED_APPROVAL_TIMEOUT_CODE } from '../../../src/shared/cronDeniedApprovalReplay';
import type { CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';
import type { FeishuChannelConfig, TelegramChannelConfig } from '../../../src/shared/contract/channel';
import type { PermissionRequest } from '../../../src/shared/contract/permission';
import type { ToolDefinition } from '../../../src/shared/contract';
import { mailDraftSchema } from '../../../src/host/tools/modules/connectors/mailDraft.schema';
import { mailSendSchema } from '../../../src/host/tools/modules/connectors/mailSend.schema';
import { buildPermissionRequest } from '../../../src/host/tools/permissionRequestBuilder';
import { PARKED_APPROVAL_CLOSURE_SENTENCES } from '../../../src/shared/parkedApprovalClosure';
import { PARKED_APPROVAL_ENTRY_PATH } from '../../../src/shared/parkedApprovalLocation';
import { FEISHU_APPROVAL_CARD_TEXT } from '../../../src/shared/i18n/feishuApprovalCard';
import { buildCronLoginWallStopCode } from '../../../src/shared/utils/browserLoginWall';

vi.unmock('better-sqlite3');

const harness = vi.hoisted(() => ({
  db: null as Database.Database | null,
  repo: null as PendingApprovalRepository | null,
  dispatchers: new Map<string, lark.EventDispatcher>(),
  sentCards: [] as Array<{
    receiveIdType: string;
    receiveId: string;
    msgType: string;
    content: Record<string, unknown>;
    messageId: string;
  }>,
  patchedCards: [] as Array<{
    messageId: string;
    card: Record<string, unknown>;
  }>,
  createHandler: null as ((args: {
    params: { receive_id_type: string };
    data: { receive_id: string; msg_type: string; content: string };
  }) => Promise<unknown>) | null,
  patchHandler: null as ((args: {
    path: { message_id: string };
    data: { content: string };
  }) => Promise<unknown>) | null,
  logs: [] as Array<{ context: string; level: string; message: string; payload?: unknown }>,
  audits: [] as Array<Record<string, unknown>>,
  getOrchestrator: vi.fn(),
  listPending: vi.fn((): Array<{ id: string }> => []),
  handleResponse: vi.fn(),
  resumeSurviving: vi.fn(),
  closeDead: vi.fn(),
  notifyTaskComplete: vi.fn(),
  signedInUserId: null as string | null,
  sessionReadFails: false,
  msgSeq: 0,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => harness.db,
    getPendingApprovalRepo: () => harness.repo,
  }),
}));

// Same read as SessionManager.getSession: real repository, current owner, deleted sessions hidden.
vi.mock('../../../src/host/services', async () => {
  const { SessionRepository } = await vi.importActual<
    typeof import('../../../src/host/services/core/repositories/SessionRepository')
  >('../../../src/host/services/core/repositories/SessionRepository');
  return {
    getSessionManager: () => ({
      getSession: async (sessionId: string) => {
        if (harness.sessionReadFails) throw new Error('database is locked');
        return harness.db
          ? new SessionRepository(harness.db).getSession(sessionId, { userId: harness.signedInUserId })
          : null;
      },
      sessionExists: (sessionId: string) => {
        if (harness.sessionReadFails) throw new Error('database is locked');
        return harness.db !== null
          && new SessionRepository(harness.db).getSession(sessionId, { userId: harness.signedInUserId }) !== null;
      },
    }),
  };
});

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    getOrchestrator: harness.getOrchestrator,
    listPendingPermissionRequests: harness.listPending,
    handlePermissionResponse: harness.handleResponse,
  }),
}));

vi.mock('../../../src/host/agent/parkedApprovalResume', () => ({
  resumeSurvivingParkedApproval: (...args: unknown[]) => harness.resumeSurviving(...args),
}));

vi.mock('../../../src/host/agent/parkedApprovalHydration', () => ({
  closeDeadParkedApproval: (...args: unknown[]) => harness.closeDead(...args),
}));

vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: (...args: unknown[]) => harness.notifyTaskComplete(...args) },
}));

vi.mock('../../../src/host/platform', () => ({
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../src/host/config/hostUiLocale', () => ({
  getHostUiLocale: vi.fn(() => 'zh'),
}));

vi.mock('../../../src/host/channels/feishu/feishuWsHolderLock', () => ({
  claimFeishuWsHolderLock: () => ({ otherHolderDetected: false }),
  releaseFeishuWsHolderLock: () => undefined,
}));

vi.mock('../../../src/host/security/auditLogger', () => ({
  getAuditLogger: () => ({
    logSecurityIncident: (entry: Record<string, unknown>) => {
      harness.audits.push(entry);
    },
    log: () => undefined,
  }),
}));

vi.mock('../../../src/host/services/infra/logger', async () => {
  const actual = await vi.importActual<typeof import('../../../src/host/services/infra/logger')>(
    '../../../src/host/services/infra/logger',
  );
  return {
    ...actual,
    createLogger: (context: string, options?: Parameters<typeof actual.createLogger>[1]) => {
      const created = actual.createLogger(context, options);
      for (const level of ['info', 'warn', 'error'] as const) {
        const orig = created[level].bind(created);
        created[level] = ((message: string, payload?: unknown) => {
          harness.logs.push({ context, level, message, payload });
          return orig(message, payload as never);
        }) as typeof created[typeof level];
      }
      return created;
    },
  };
});

vi.mock('@larksuiteoapi/node-sdk', async () => {
  const actual = await vi.importActual<typeof import('@larksuiteoapi/node-sdk')>(
    '@larksuiteoapi/node-sdk',
  );
  class StubClient {
    im = {
      message: {
        create: async (args: {
          params: { receive_id_type: string };
          data: { receive_id: string; msg_type: string; content: string };
        }) => {
          if (harness.createHandler) return harness.createHandler(args);
          const messageId = `om_card_${++harness.msgSeq}`;
          harness.sentCards.push({
            receiveIdType: args.params.receive_id_type,
            receiveId: args.data.receive_id,
            msgType: args.data.msg_type,
            content: JSON.parse(args.data.content) as Record<string, unknown>,
            messageId,
          });
          return { code: 0, data: { message_id: messageId, chat_id: args.data.receive_id } };
        },
        patch: async (args: { path: { message_id: string }; data: { content: string } }) => {
          if (harness.patchHandler) return harness.patchHandler(args);
          harness.patchedCards.push({
            messageId: args.path.message_id,
            card: JSON.parse(args.data.content) as Record<string, unknown>,
          });
          return { code: 0 };
        },
      },
    };
    contact = {
      user: { get: async () => ({ code: 0, data: { user: { name: 'Alice' } } }) },
    };
    request = async () => ({ code: 0, bot: { open_id: 'ou_bot_self' } });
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
      // Stub socket close
    }
  }
  return { ...actual, Client: StubClient, WSClient: StubWSClient };
});

const APP_ID = 'cli_feishu_apv_app';
const APP_SECRET = 'sec_feishu_apv_secret';
const DM_CHAT_1 = 'oc_dm_primary_1111';
const DM_CHAT_2 = 'oc_dm_second_2222';
const GROUP_CHAT = 'oc_group_team_9999';
const OWNER_OPEN_ID = 'ou_owner_primary_1';
const OTHER_OPEN_ID = 'ou_other_user_2';

function applyExtraSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pending_approvals (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      agent_id TEXT,
      agent_name TEXT,
      coordinator_id TEXT,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL,
      submitted_at INTEGER NOT NULL,
      resolved_at INTEGER,
      feedback TEXT
    );
    CREATE TABLE IF NOT EXISTS cron_jobs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      schedule_type TEXT NOT NULL,
      schedule TEXT NOT NULL,
      action TEXT NOT NULL,
      runs_on TEXT NOT NULL DEFAULT 'local',
      max_run_budget REAL,
      max_runs INTEGER,
      run_count INTEGER NOT NULL DEFAULT 0,
      min_interval_seconds INTEGER,
      result_channel TEXT,
      cloud_job_id TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      max_retries INTEGER NOT NULL DEFAULT 0,
      retry_delay INTEGER,
      timeout INTEGER,
      tags TEXT,
      metadata TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cron_executions (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      runs_on TEXT NOT NULL DEFAULT 'local',
      session_id TEXT,
      status TEXT NOT NULL,
      scheduled_at INTEGER NOT NULL,
      started_at INTEGER,
      completed_at INTEGER,
      duration INTEGER,
      result TEXT,
      error TEXT,
      retry_attempt INTEGER NOT NULL DEFAULT 0,
      exit_code INTEGER,
      trigger_json TEXT,
      cost_usd REAL,
      flat_fee INTEGER,
      push_note TEXT
    );
  `);
}

/** Everything the reader sees without opening anything: top-level text blocks, never the folded panel. */
function extractCardText(card: Record<string, unknown>): string {
  const body = card.body as { elements: Array<Record<string, unknown>> };
  return body.elements
    .filter((e) => e.tag === 'markdown' || e.tag === 'div')
    .map((e) => (typeof e.content === 'string' ? e.content : (e.text as { content?: string } | undefined)?.content ?? ''))
    .join('\n');
}

function extractFoldedCommands(card: Record<string, unknown>): Array<{ title: string; expanded: unknown; textTag: string; text: string }> {
  const body = card.body as { elements: Array<Record<string, unknown>> };
  return body.elements
    .filter((e) => e.tag === 'collapsible_panel')
    .map((panel) => {
      const inner = (panel.elements as Array<{ text: { tag: string; content: string } }>)[0].text;
      return {
        title: (panel.header as { title: { content: string } }).title.content,
        expanded: panel.expanded,
        textTag: inner.tag,
        text: inner.content,
      };
    });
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

function buildCardCallbackEvent(params: {
  appId?: string | null;
  host?: string | null;
  actionTag?: string | null;
  actionValue: string;
  chatId?: string | null;
  messageId?: string | null;
  operatorOpenId?: string | null;
  operatorExtra?: Record<string, unknown>;
  contextExtra?: Record<string, unknown>;
  eventExtra?: Record<string, unknown>;
}) {
  const context: Record<string, unknown> = { ...(params.contextExtra ?? {}) };
  if (params.messageId !== null) context.open_message_id = params.messageId;
  if (params.chatId !== null) context.open_chat_id = params.chatId;

  const operator: Record<string, unknown> = { tenant_key: 'tenant_test', ...(params.operatorExtra ?? {}) };
  if (params.operatorOpenId !== null) operator.open_id = params.operatorOpenId;

  const header: Record<string, unknown> = {
    event_id: `evt_cb_${++harness.msgSeq}`,
    event_type: 'card.action.trigger',
    create_time: '1700000001000',
    tenant_key: 'tenant_test',
  };
  if (params.appId !== null) header.app_id = params.appId ?? APP_ID;

  return {
    schema: '2.0',
    header,
    event: {
      token: 'cb-token',
      action: {
        ...(params.actionTag !== null ? { tag: params.actionTag ?? 'button' } : {}),
        value: { action: params.actionValue },
      },
      ...(params.host !== null ? { host: params.host ?? 'im_message' } : {}),
      context,
      operator,
      ...(params.eventExtra ?? {}),
    },
  };
}

describe('N-CRON-APPROVAL-PARK-RESUME-IMCARD: unattended Feishu approval cards & callbacks', () => {
  let db: Database.Database;
  let repo: PendingApprovalRepository;
  let manager: ChannelManager;
  let delivery: RoleReportDelivery;
  let relay: ApprovalFeishuRelay;
  /** Set by suites that need a second connection to lock the database for real. */
  let dbDir: string | null = null;

  async function addFeishuAccount(
    name = 'Feishu Primary',
    overrides: Partial<FeishuChannelConfig> = {},
    connect = true,
  ) {
    const config: FeishuChannelConfig = {
      type: 'feishu',
      appId: APP_ID,
      appSecret: APP_SECRET,
      useWebSocket: true,
      inboundAllowlist: [OWNER_OPEN_ID],
      outboundAllowlist: [DM_CHAT_1],
      ...overrides,
    };
    const account = await manager.addAccount(name, 'feishu', config);
    if (connect) {
      await manager.connectAccount(account.id);
    }
    return account;
  }

  async function addTelegramAccount(name = 'TG Alerts', chatId = '42') {
    const tgConfig: TelegramChannelConfig = {
      type: 'telegram',
      botToken: '100:fixture',
      allowedUserIds: [Number(chatId)],
      outboundAllowlist: [chatId],
    };
    const acc = await manager.addAccount(name, 'telegram', tgConfig);
    const tgChannel = new TelegramChannel(acc.id);
    await tgChannel.initialize(tgConfig);
    Object.assign(tgChannel, { _status: 'connected', bot: { botInfo: { id: 100 }, api: { sendMessage: vi.fn() } } });
    (manager as unknown as { activeChannels: Map<string, unknown> }).activeChannels.set(acc.id, tgChannel);
    const target = telegramReportTarget(acc.id, tgConfig, chatId)!;
    db.prepare('INSERT OR REPLACE INTO role_report_dm(target,account,chat,sender) VALUES(?,?,?,?)')
      .run(target, acc.id, chatId, chatId);
    return { account: acc, target, chatId };
  }

  function confirmFeishuDmRow(accountId: string, config: FeishuChannelConfig, chatId = DM_CHAT_1, senderId = OWNER_OPEN_ID) {
    const target = feishuReportTarget(accountId, config, chatId, senderId)!;
    db.prepare('INSERT OR REPLACE INTO role_report_dm(target,account,chat,sender) VALUES(?,?,?,?)')
      .run(target, accountId, chatId, senderId);
    return target;
  }

  function insertSession(id: string, title: string, origin: Record<string, unknown>) {
    db.prepare(`
      INSERT INTO sessions(id, origin, title, model_provider, model_name, created_at, updated_at)
      VALUES(?, ?, ?, 'test', 'test', 1, 1)
    `).run(id, JSON.stringify(origin), title);
  }

  function insertCronJob(id: string, name: string, resultChannel?: string | null, metadata?: Record<string, unknown>) {
    db.prepare(`
      INSERT INTO cron_jobs(id, name, schedule_type, schedule, action, runs_on, result_channel, enabled, metadata, created_at, updated_at)
      VALUES(?, ?, 'every', '{"type":"every","interval":1,"unit":"hours"}', '{"type":"agent","prompt":"run"}', 'local', ?, 1, ?, 1, 1)
    `).run(id, name, resultChannel ?? null, metadata ? JSON.stringify(metadata) : '{}');
  }

  function insertPendingApproval(id: string, sessionId: string, payloadOverrides: Record<string, unknown> = {}) {
    repo.insert({
      id,
      kind: 'tool_approval',
      agentId: null,
      agentName: null,
      coordinatorId: sessionId,
      payload: {
        sessionId,
        tool: 'Write',
        type: 'file_write',
        permissionLevel: 'medium',
        requestedAt: Date.now(),
        argsPreview: `${homedir()}/share/weekly-digest.md`,
        ...payloadOverrides,
      },
      submittedAt: Date.now(),
    });
  }

  async function invokeCallback(event: Record<string, unknown>, appId = APP_ID) {
    const dispatcher = harness.dispatchers.get(appId);
    if (!dispatcher) throw new Error(`No dispatcher registered for ${appId}`);
    return dispatcher.invoke(event, { needCheck: false }) as Promise<Record<string, unknown> | undefined>;
  }

  beforeEach(async () => {
    harness.dispatchers.clear();
    harness.sentCards.length = 0;
    harness.patchedCards.length = 0;
    harness.logs.length = 0;
    harness.audits.length = 0;
    harness.createHandler = null;
    harness.patchHandler = null;
    harness.msgSeq = 0;
    harness.signedInUserId = null;
    harness.sessionReadFails = false;
    harness.getOrchestrator.mockReset();
    harness.listPending.mockReset().mockReturnValue([]);
    harness.handleResponse.mockReset();
    harness.resumeSurviving.mockReset();
    harness.closeDead.mockReset();
    harness.notifyTaskComplete.mockReset();
    vi.mocked(getHostUiLocale).mockReturnValue('zh');

    db = dbDir ? new Database(join(dbDir, `${Date.now()}-${Math.random()}.db`), { timeout: 1 }) : new Database(':memory:');
    applyTestSessionSchema(db);
    applyExtraSchema(db);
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
    relay.stop();
    installReportDelivery();
    await manager.disconnectAll();
    for (const acc of manager.getAccounts()) {
      await manager.deleteAccount(acc.id);
    }
    db.close();
    harness.db = null;
    harness.repo = null;
    vi.restoreAllMocks();
  });

  // ==========================================================================
  // ① Selection tests with real SQLite through approvalParkEvents('parked')
  // ==========================================================================
  describe('① unattended private chat selection & card content', () => {
    it('branch (a): expert wake (including first wake) with bound Feishu chat routes there even when 2 DMs exist', async () => {
      const acc = await addFeishuAccount('Feishu Bot', {
        inboundAllowlist: [OWNER_OPEN_ID, OTHER_OPEN_ID],
        outboundAllowlist: [DM_CHAT_1, DM_CHAT_2],
      });
      const cfg = acc.config as FeishuChannelConfig;
      const dm1 = confirmFeishuDmRow(acc.id, cfg, DM_CHAT_1, OWNER_OPEN_ID);
      confirmFeishuDmRow(acc.id, cfg, DM_CHAT_2, OTHER_OPEN_ID);
      db.prepare('INSERT INTO role_report_binding(role,target,generation) VALUES(?,?,?)')
        .run('book-club-digest', dm1, 'gen-1');

      insertSession('sess-first-wake', 'book-club-digest · 首次巡检', {
        kind: 'cron',
        name: ROLE_PROACTIVITY.CADENCE_JOB_TAG,
        metadata: { roleId: 'book-club-digest', trigger: 'first_wake' },
      });
      insertPendingApproval('apv-role-1', 'sess-first-wake', {
        tool: 'Write',
        argsPreview: `${homedir()}/share/digest.md`,
        riskClass: 'external',
      });

      approvalParkEvents.emit('parked', {
        id: 'apv-role-1',
        sessionId: 'sess-first-wake',
        tool: 'Write',
        riskClass: 'external',
      });

      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      const sent = harness.sentCards[0];
      expect(sent.receiveId).toBe(DM_CHAT_1);
      expect(sent.content.schema).toBe('2.0');
      const text = extractCardText(sent.content);
      expect(text).toContain('专家：book-club-digest');
      expect(text).toContain('写入文件');
      expect(text).toContain('~/share/digest.md');
      expect(text).not.toContain(homedir());
      expect(text).not.toMatch(/\bWrite\b/);
      expect(text).toContain('离开本机');
      expect(extractButtons(sent.content)).toHaveLength(2);
    });

    it('branch (a): expert bound to Telegram sends nothing and logs distinct reason without IDs', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      const tg = await addTelegramAccount('TG Alerts', '42');
      db.prepare('INSERT INTO role_report_binding(role,target,generation) VALUES(?,?,?)')
        .run('tg-expert', tg.target, 'gen-tg');

      insertSession('sess-tg-role', 'tg-expert · 巡检', {
        kind: 'cron',
        name: ROLE_PROACTIVITY.CADENCE_JOB_TAG,
        metadata: { roleId: 'tg-expert' },
      });
      insertPendingApproval('apv-tg-role', 'sess-tg-role');
      harness.logs.length = 0;

      approvalParkEvents.emit('parked', { id: 'apv-tg-role', sessionId: 'sess-tg-role', tool: 'Write', riskClass: null });
      await vi.waitFor(() =>
        expect(harness.logs.some((l) => l.message === 'Unattended approval not mirrored to Feishu')).toBe(true),
      );
      expect(harness.sentCards).toHaveLength(0);
      const log = harness.logs.find((l) => l.message === 'Unattended approval not mirrored to Feishu')!;
      expect(log.payload).toEqual({ approvalId: 'apv-tg-role', reason: 'matched_telegram_chat' });
      expect(JSON.stringify(log)).not.toContain(DM_CHAT_1);
      expect(JSON.stringify(log)).not.toContain(OWNER_OPEN_ID);
      expect(JSON.stringify(log)).not.toContain('42');
    });

    it('branch (b): job resultChannel names a confirmed Feishu private chat (disambiguates 2 DMs)', async () => {
      const acc = await addFeishuAccount('Feishu Work', {
        inboundAllowlist: [OWNER_OPEN_ID, OTHER_OPEN_ID],
        outboundAllowlist: [DM_CHAT_1, DM_CHAT_2],
      });
      const cfg = acc.config as FeishuChannelConfig;
      confirmFeishuDmRow(acc.id, cfg, DM_CHAT_1, OWNER_OPEN_ID);
      confirmFeishuDmRow(acc.id, cfg, DM_CHAT_2, OTHER_OPEN_ID);

      insertCronJob('job-rc-dm', 'Weekly report digest', `Feishu Work:${DM_CHAT_2}`);
      insertSession('sess-rc-dm', '[定时] Weekly report digest', { kind: 'cron', id: 'job-rc-dm' });
      insertPendingApproval('apv-rc-dm', 'sess-rc-dm', {
        scheduledTaskName: 'Weekly report digest',
        argsPreview: '/Users/example/reports/weekly.md',
      });

      approvalParkEvents.emit('parked', { id: 'apv-rc-dm', sessionId: 'sess-rc-dm', tool: 'Write', riskClass: null });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      expect(harness.sentCards[0].receiveId).toBe(DM_CHAT_2);
      const text = extractCardText(harness.sentCards[0].content);
      expect(text).toContain('任务：Weekly report digest');
      expect(text).toContain('~/reports/weekly.md');
    });

    it.each([
      ['their open ID', OTHER_OPEN_ID],
      ['their chat ID', DM_CHAT_2],
    ])('branch (b): a resultChannel naming a person by %s picks their chat, and nobody else once they are removed', async (_name, recipient) => {
      const acc = await addFeishuAccount('Feishu Work', {
        inboundAllowlist: [OWNER_OPEN_ID, OTHER_OPEN_ID],
        outboundAllowlist: [DM_CHAT_1, DM_CHAT_2],
      });
      const cfg = acc.config as FeishuChannelConfig;
      confirmFeishuDmRow(acc.id, cfg, DM_CHAT_1, OWNER_OPEN_ID);
      confirmFeishuDmRow(acc.id, cfg, DM_CHAT_2, OTHER_OPEN_ID);
      repo.insert({
        id: 'channel-pairing:other', kind: 'channel_pairing', agentId: null, agentName: null, coordinatorId: null,
        payload: { accountId: acc.id, channelType: 'feishu', senderId: OTHER_OPEN_ID, chatId: DM_CHAT_2 }, submittedAt: 1,
      } as unknown as Parameters<typeof repo.insert>[0]);
      repo.resolve({ id: 'channel-pairing:other', status: 'approved', feedback: null, resolvedAt: 2 });
      insertCronJob('job-rc-person', 'Weekly report digest', `feishu:${recipient}`);
      insertSession('sess-rc-person', '[定时] Weekly report digest', { kind: 'cron', id: 'job-rc-person' });

      insertPendingApproval('apv-rc-person', 'sess-rc-person');
      approvalParkEvents.emit('parked', { id: 'apv-rc-person', sessionId: 'sess-rc-person', tool: 'Write', riskClass: null });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      expect(harness.sentCards[0].receiveId).toBe(DM_CHAT_2);

      // Removing the person in settings deletes their confirmed row; only the owner's chat is left.
      await manager.updateAccount(acc.id, { config: { inboundAllowlist: [OWNER_OPEN_ID], outboundAllowlist: [DM_CHAT_1] } as Partial<FeishuChannelConfig> as FeishuChannelConfig });
      expect(db.prepare('SELECT chat FROM role_report_dm').all()).toEqual([{ chat: DM_CHAT_1 }]);
      insertPendingApproval('apv-rc-person-2', 'sess-rc-person');
      harness.logs.length = 0;
      approvalParkEvents.emit('parked', { id: 'apv-rc-person-2', sessionId: 'sess-rc-person', tool: 'Write', riskClass: null });
      await vi.waitFor(() => {
        const log = harness.logs.find((l) => l.message === 'Unattended approval not mirrored to Feishu');
        expect(log?.payload).toEqual({ approvalId: 'apv-rc-person-2', reason: 'result_person_not_confirmed' });
      });
      expect(harness.sentCards).toHaveLength(1);
    });

    it('sends no card when the approval was never stored, because nobody could decide it', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      insertCronJob('job-norow', 'Weekly report digest');
      insertSession('sess-norow', '[定时] Weekly report digest', { kind: 'cron', id: 'job-norow' });
      harness.logs.length = 0;
      approvalParkEvents.emit('parked', { id: 'apv-norow', sessionId: 'sess-norow', tool: 'Write', riskClass: null });
      await vi.waitFor(() =>
        expect(harness.logs.find((l) => l.message === 'Unattended approval not mirrored to Feishu')?.payload)
          .toEqual({ approvalId: 'apv-norow', reason: 'no_pending_approval' }),
      );
      expect(harness.sentCards).toHaveLength(0);
    });

    it('branch (b) → (c): results go to a group, the approval goes to the only confirmed private chat', async () => {
      const acc = await addFeishuAccount('Feishu Bot', { outboundAllowlist: [DM_CHAT_1, GROUP_CHAT] });
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      insertCronJob('job-group-one', 'Group digest', `feishu:${GROUP_CHAT}`);
      insertSession('sess-group-one', '[定时] Group digest', { kind: 'cron', id: 'job-group-one' });
      insertPendingApproval('apv-group-one', 'sess-group-one');
      approvalParkEvents.emit('parked', { id: 'apv-group-one', sessionId: 'sess-group-one', tool: 'Write', riskClass: null });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      expect(harness.sentCards[0].receiveId).toBe(DM_CHAT_1);
    });

    it('branch (b) / (d): group resultChannel never sends to group and logs distinct reason', async () => {
      const acc = await addFeishuAccount('Feishu Bot', {
        inboundAllowlist: [OWNER_OPEN_ID],
        outboundAllowlist: [GROUP_CHAT],
      });
      void acc;
      insertCronJob('job-group', 'Group digest', `feishu:${GROUP_CHAT}`);
      insertSession('sess-group', '[定时] Group digest', { kind: 'cron', id: 'job-group' });
      insertPendingApproval('apv-group', 'sess-group');
      harness.logs.length = 0;

      approvalParkEvents.emit('parked', { id: 'apv-group', sessionId: 'sess-group', tool: 'Write', riskClass: null });
      await vi.waitFor(() =>
        expect(harness.logs.some((l) => l.message === 'Unattended approval not mirrored to Feishu')).toBe(true),
      );
      expect(harness.sentCards).toHaveLength(0);
      const log = harness.logs.find((l) => l.message === 'Unattended approval not mirrored to Feishu')!;
      expect(log.payload).toEqual({ approvalId: 'apv-group', reason: 'result_channel_not_private_chat' });
      expect(JSON.stringify(log)).not.toContain(GROUP_CHAT);
    });

    it('branch (c): exactly one confirmed private chat (Feishu) receives scheduled task card; masks secrets', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);

      insertCronJob('job-single', 'Weekly report digest');
      insertSession('sess-single', '[定时] Weekly report digest', { kind: 'cron', id: 'job-single' });
      insertPendingApproval('apv-single', 'sess-single', {
        displayAction: '写入周报摘要',
        argsPreview: 'token=sk-1234567890abcdefghijklmnop /home/example/out/weekly.md',
      });

      approvalParkEvents.emit('parked', { id: 'apv-single', sessionId: 'sess-single', tool: 'Write', riskClass: null });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      const text = extractCardText(harness.sentCards[0].content);
      expect(text).toContain('写入周报摘要');
      expect(text).toContain('~/out/weekly.md');
      expect(text).not.toContain('sk-1234567890abcdefghijklmnop');
    });

    it('branch (d): two confirmed chats (Feishu + Telegram combined) sends nothing and logs multiple_confirmed_chats', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      await addTelegramAccount('TG Alerts', '42');

      insertCronJob('job-two', 'Ambiguous task');
      insertSession('sess-two', '[定时] Ambiguous task', { kind: 'cron', id: 'job-two' });
      insertPendingApproval('apv-two', 'sess-two');
      harness.logs.length = 0;

      approvalParkEvents.emit('parked', { id: 'apv-two', sessionId: 'sess-two', tool: 'Write', riskClass: null });
      await vi.waitFor(() =>
        expect(harness.logs.some((l) => l.message === 'Unattended approval not mirrored to Feishu')).toBe(true),
      );
      expect(harness.sentCards).toHaveLength(0);
      const log = harness.logs.find((l) => l.message === 'Unattended approval not mirrored to Feishu')!;
      expect(log.payload).toEqual({ approvalId: 'apv-two', reason: 'multiple_confirmed_chats' });
      expect(JSON.stringify(log)).not.toContain(DM_CHAT_1);
      expect(JSON.stringify(log)).not.toContain(OWNER_OPEN_ID);
    });

    it('branch (d): no confirmed chats sends nothing and logs no_confirmed_chat', async () => {
      await addFeishuAccount();
      insertCronJob('job-none', 'No DM task');
      insertSession('sess-none', '[定时] No DM task', { kind: 'cron', id: 'job-none' });
      insertPendingApproval('apv-none', 'sess-none');
      harness.logs.length = 0;

      approvalParkEvents.emit('parked', { id: 'apv-none', sessionId: 'sess-none', tool: 'Write', riskClass: null });
      await vi.waitFor(() =>
        expect(harness.logs.some((l) => l.message === 'Unattended approval not mirrored to Feishu')).toBe(true),
      );
      expect(harness.sentCards).toHaveLength(0);
      const log = harness.logs.find((l) => l.message === 'Unattended approval not mirrored to Feishu')!;
      expect(log.payload).toEqual({ approvalId: 'apv-none', reason: 'no_confirmed_chat' });
    });

    it('branch (d): revoked chat (outbound allowlist cleared) sends nothing and logs chat_revoked', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      (acc.config as FeishuChannelConfig).outboundAllowlist = [];

      insertCronJob('job-revoked', 'Revoked chat task');
      insertSession('sess-revoked', '[定时] Revoked chat task', { kind: 'cron', id: 'job-revoked' });
      insertPendingApproval('apv-revoked', 'sess-revoked');
      harness.logs.length = 0;

      approvalParkEvents.emit('parked', { id: 'apv-revoked', sessionId: 'sess-revoked', tool: 'Write', riskClass: null });
      await vi.waitFor(() =>
        expect(harness.logs.some((l) => l.message === 'Unattended approval not mirrored to Feishu')).toBe(true),
      );
      expect(harness.sentCards).toHaveLength(0);
      const log = harness.logs.find((l) => l.message === 'Unattended approval not mirrored to Feishu')!;
      expect(log.payload).toEqual({ approvalId: 'apv-revoked', reason: 'chat_revoked' });
      expect(JSON.stringify(log)).not.toContain(DM_CHAT_1);
      expect(JSON.stringify(log)).not.toContain(OWNER_OPEN_ID);
    });

    describe('shell steps fold the command; other steps keep their target (rework r2 G1)', () => {
      const SHARE = `${homedir()}/share/weekly_reports`;

      async function parkStep(id: string, tool: string, payload: Record<string, unknown>, locale: 'zh' | 'en' = 'zh') {
        vi.mocked(getHostUiLocale).mockReturnValue(locale);
        const acc = await addFeishuAccount();
        confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
        insertCronJob(`job-${id}`, 'Weekly report check');
        insertSession(`sess-${id}`, '[定时] Weekly report check', { kind: 'cron', id: `job-${id}` });
        insertPendingApproval(id, `sess-${id}`, { tool, ...payload });
        approvalParkEvents.emit('parked', { id, sessionId: `sess-${id}`, tool, riskClass: null });
        await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
        const card = harness.sentCards[0].content;
        return { card, visible: extractCardText(card), folded: extractFoldedCommands(card) };
      }

      it.each([
        { locale: 'zh' as const, action: '列出共享文件夹里的周报', visibleAction: '无人值守任务想执行「列出共享文件夹里的周报」。', title: '查看命令', target: '目标' },
        { locale: 'en' as const, action: 'List the weekly reports in the shared folder', visibleAction: 'An unattended task wants to: List the weekly reports in the shared folder.', title: 'View command', target: 'Target' },
      ])('$locale: the visible text says what the step does and the command waits in a collapsed section', async ({ locale, action, visibleAction, title, target }) => {
        const command = `ls -lt ${SHARE}/*_周报.md | head -5`;
        const { card, visible, folded } = await parkStep(`apv-shell-${locale}`, 'Bash', {
          type: 'command', displayAction: action, argsPreview: command, argsSummary: command,
        }, locale);
        expect(visible).toContain(visibleAction);
        expect(visible).not.toContain('ls -lt');
        expect(visible).not.toContain('weekly_reports');
        expect(visible).not.toContain(target);
        expect(folded).toEqual([
          { title, expanded: false, textTag: 'plain_text', text: 'ls -lt ~/share/weekly_reports/*_周报.md | head -5' },
        ]);
        expect(extractButtons(card)).toHaveLength(2);
      });

      it('keeps every * and _ of a multi-line command and still masks secrets', async () => {
        const command = `cd ${SHARE}\nfor f in *_draft_*.md; do echo "**$f**" __done__; done\ncurl -H "Authorization: Bearer sk-9876543210ZYXWVUTSRQPONM" x`;
        const { visible, folded } = await parkStep('apv-shell-marks', 'Bash', {
          type: 'command', argsPreview: command, argsSummary: command,
        });
        expect(visible).toContain('无人值守任务想执行「运行命令」。');
        expect(visible).not.toContain('_draft_');
        expect(folded[0].textTag).toBe('plain_text');
        expect(folded[0].text).toContain('cd ~/share/weekly_reports\nfor f in *_draft_*.md; do echo "**$f**" __done__; done\n');
        expect(folded[0].text).not.toContain('sk-9876543210ZYXWVUTSRQPONM');
      });

      it('uses the full stored command when the preview was cut, like the app does', async () => {
        const command = `ls ${Array.from({ length: 40 }, (_, i) => `week_${i}.md`).join(' ')}`;
        const { visible, folded } = await parkStep('apv-shell-long', 'Bash', {
          type: 'command', displayAction: '列出周报', argsPreview: `${command.slice(0, 299)}…`, argsSummary: command,
        });
        expect(folded[0].text).toBe(command);
        expect(visible).not.toContain('week_0.md');
      });

      it('leaves out a command too large for a Feishu message and points to the app', async () => {
        const command = `cat <<'EOF' > notes.md\n${'每周例会记录\n'.repeat(2000)}EOF`;
        const { card, visible, folded } = await parkStep('apv-shell-huge', 'Bash', {
          type: 'command', displayAction: '保存例会记录', argsPreview: `${command.slice(0, 299)}…`, argsSummary: command,
        });
        expect(folded).toEqual([]);
        expect(visible).toContain('命令太长');
        expect(visible).toContain(PARKED_APPROVAL_ENTRY_PATH);
        expect(visible).not.toContain('每周例会记录');
        expect(extractButtons(card)).toHaveLength(2);
        expect(Buffer.byteLength(JSON.stringify(card))).toBeLessThan(30_000);
      });

      it.each([
        ['the whole command', 'ls -la reports', 'ls -la reports'],
        ['one part of a compound command', '用 test -e a_b.md 检查文件', 'test -e a_b.md && echo EXISTS || echo MISSING'],
        ['a fragment of the command', 'test -e a_b.md', 'test -e a_b.md && echo EXISTS'],
      ])('falls back to the plain action name when the description repeats %s', async (_name, displayAction, command) => {
        const { visible, folded } = await parkStep('apv-shell-echo', 'Bash', {
          type: 'command', displayAction, argsPreview: command, argsSummary: command,
        });
        expect(visible).toContain('「运行命令」');
        expect(visible).not.toContain(displayAction);
        expect(folded[0].text).toBe(command);
      });

      it.each([
        ['terminal_write', '向终端输入'],
        ['acp:terminal/create', '操作'],
      ])('folds the command of %s too', async (tool, label) => {
        const { visible, folded } = await parkStep('apv-shell-other', tool, { type: 'command', argsPreview: 'npm run report_all' });
        expect(visible).toContain(`「${label}」`);
        expect(visible).not.toContain('report_all');
        expect(folded.map((f) => f.text)).toEqual(['npm run report_all']);
      });

      it.each([
        ['zh' as const, '目标：~/share/weekly_reports/*_final_*.md'],
        ['en' as const, 'Target: ~/share/weekly_reports/*_final_*.md'],
      ])('%s: a file-write step still shows its path as the target, as plain text', async (locale, target) => {
        const { card, visible, folded } = await parkStep(`apv-write-${locale}`, 'Write', { argsPreview: `${SHARE}/*_final_*.md` }, locale);
        expect(visible).toContain(target);
        expect(folded).toEqual([]);
        const elements = (card.body as { elements: Array<{ tag: string; text?: { tag: string; content: string } }> }).elements;
        expect(elements.find((e) => e.text?.content.includes(target))?.text?.tag).toBe('plain_text');
      });
    });

    describe('facts the user needs before approving', () => {
      /** Park a request through the production ledger-row builder, then let the relay mirror it. */
      async function parkRequest(id: string, request: Partial<PermissionRequest> & Pick<PermissionRequest, 'tool' | 'type' | 'details'>) {
        const acc = await addFeishuAccount();
        confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
        const sessionId = `sess-${id}`;
        insertCronJob(`job-${id}`, 'Weekly report check');
        insertSession(sessionId, '[定时] Weekly report check', { kind: 'cron', id: `job-${id}` });
        const full = { id, sessionId, timestamp: Date.now(), ...request } as PermissionRequest;
        const kind = request.type === 'directory_access' ? 'directory_access' : 'tool_approval';
        repo.insert(buildApprovalLedgerRow(full, 'write', kind, buildParkedArgsPreview(full)));
        approvalParkEvents.emit('parked', { id, sessionId, tool: request.tool, riskClass: null });
        await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
        return extractCardText(harness.sentCards[0].content);
      }

      it.each([
        ['zh' as const, 'read_only' as const, '权限：查看这个文件夹里的文件', '修改'],
        ['zh' as const, 'read_write' as const, '权限：查看和修改这个文件夹里的文件', '只读'],
        ['en' as const, 'read_only' as const, 'Access: view files in this folder', 'change'],
        ['en' as const, 'read_write' as const, 'Access: view and change files in this folder', '读写'],
      ])('%s: a folder request says it is %s and why', async (locale, requestedAccess, access, absent) => {
        vi.mocked(getHostUiLocale).mockReturnValue(locale);
        const reason = locale === 'zh' ? '要汇总上周的周报' : 'To sum up the weekly reports';
        const text = await parkRequest(`apv-dir-${locale}-${requestedAccess}`, {
          tool: 'request_directory', type: 'directory_access', reason,
          details: { path: `${homedir()}/share/weekly_reports`, requestedAccess },
        });
        expect(text).toContain('~/share/weekly_reports');
        expect(text).toContain(access);
        expect(text).toContain(reason);
        expect(text).not.toContain(absent);
        expect(text).not.toContain('request_directory');
      });

      it.each([['zh' as const, '回复到：周报群'], ['en' as const, 'Reply to: 周报群']])('%s: a reply says which chat it goes to', async (locale, line) => {
        vi.mocked(getHostUiLocale).mockReturnValue(locale);
        const text = await parkRequest(`apv-reply-${locale}`, {
          tool: 'reply_to_event', type: 'network', details: { replyText: '本周 3 份周报已收齐', replyDestination: '周报群' },
        });
        expect(text).toContain(line);
        expect(text).toContain('本周 3 份周报已收齐');
      });

      it('ignores a reply destination that comes from the arguments of another tool', async () => {
        const text = await parkRequest('apv-spoof', {
          tool: 'mail_send', type: 'network',
          details: { to: 'someone@example.com', replyDestination: '财务同事' } as PermissionRequest['details'],
        });
        expect(text).not.toContain('财务同事');
        expect(text).not.toContain('回复到');
        expect(JSON.parse(repo.getById('apv-spoof')!.payloadJson)).not.toHaveProperty('replyDestination');
      });

      it('keeps those pieces masked when the card is sent and closed after a restart', async () => {
        const secret = 'Zq7TkLm29XwvPb4RsYh8NcD3';
        const [head, tail] = [secret.slice(0, 12), secret.slice(12)];
        registerSessionSecretTaint('sess-restart-mask', secret);
        const acc = await addFeishuAccount('Offline Bot', {}, false);
        confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
        insertCronJob('job-restart-mask', `周报 ${head}`);
        insertSession('sess-restart-mask', '[定时] 周报', { kind: 'cron', id: 'job-restart-mask' });
        const full = {
          id: 'apv-restart-mask', sessionId: 'sess-restart-mask', timestamp: Date.now(), tool: 'Bash', type: 'command',
          details: { command: `A=${head}; B=${tail}; login "$A$B"`, description: `登录，前半段 ${head}` },
        } as PermissionRequest;
        repo.insert(buildApprovalLedgerRow(full, 'execute', 'tool_approval', buildParkedArgsPreview(full)));
        approvalParkEvents.emit('parked', { id: full.id, sessionId: full.sessionId!, tool: 'Bash', riskClass: null });
        await vi.waitFor(() => expect(db.prepare('SELECT send_state FROM feishu_approval_cards').all()).toEqual([{ send_state: 'pending' }]));

        // A new process starts with no record of the secret.
        clearSessionSecretTaint('sess-restart-mask');
        await manager.connectAccount(acc.id);
        await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
        repo.resolve({ id: full.id, status: 'approved', feedback: null, resolvedAt: Date.now() });
        await relay.reconcileOpenCards();
        await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
        const everything = JSON.stringify([harness.sentCards, harness.patchedCards, db.prepare('SELECT * FROM feishu_approval_cards').all()]);
        expect(everything).toContain('登录');
        expect(everything).not.toContain(head);
        expect(everything).not.toContain(tail);
      });

      it('masks pieces of a secret this session has seen, in the command and in the description', async () => {
        const secret = 'Zq7TkLm29XwvPb4RsYh8NcD3';
        registerSessionSecretTaint('sess-apv-taint', secret);
        const text = await parkRequest('apv-taint', {
          tool: 'Bash', type: 'command',
          details: { command: `A=${secret.slice(0, 12)}; B=${secret.slice(12)}; login "$A$B"`, description: `登录，前半段 ${secret.slice(0, 12)}` },
        });
        const card = JSON.stringify(harness.sentCards[0].content);
        expect(card).not.toContain(secret.slice(0, 12));
        expect(card).not.toContain(secret.slice(12));
        expect(text).toContain('登录');
      });
    });

    it('Item 2: handback and sensitiveStep rows get NO Approve/Reject buttons, only in-app entry', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);

      insertCronJob('job-hb', 'Bank checkout');
      insertSession('sess-hb', '[定时] Bank checkout', { kind: 'cron', id: 'job-hb' });
      insertPendingApproval('apv-handback', 'sess-hb', { handback: true });
      insertPendingApproval('apv-sensitive', 'sess-hb', { sensitiveStep: { kind: 'password' } });

      approvalParkEvents.emit('parked', { id: 'apv-handback', sessionId: 'sess-hb', tool: 'Write', riskClass: null });
      approvalParkEvents.emit('parked', { id: 'apv-sensitive', sessionId: 'sess-hb', tool: 'Write', riskClass: null });

      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(2));
      for (const sent of harness.sentCards) {
        expect(sent.content.schema).toBe('2.0');
        expect(extractButtons(sent.content)).toEqual([]);
        expect(extractCardText(sent.content)).toContain(PARKED_APPROVAL_ENTRY_PATH);
        expect(extractCardText(sent.content)).not.toContain('点下方按钮');
      }
    });
  });

  // ==========================================================================
  // ② Click tests through real SDK EventDispatcher
  // ==========================================================================
  describe('② long-connection card.action.trigger callbacks through real SDK EventDispatcher', () => {
    async function parkSingleDmApproval(approvalId: string, sessionId = 'sess-click') {
      const acc = await addFeishuAccount('Feishu Click Bot', {
        inboundAllowlist: [OWNER_OPEN_ID, OTHER_OPEN_ID],
        outboundAllowlist: [DM_CHAT_1],
      });
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      insertCronJob('job-click', 'Weekly report digest');
      insertSession(sessionId, '[定时] Weekly report digest', { kind: 'cron', id: 'job-click' });
      insertPendingApproval(approvalId, sessionId);

      approvalParkEvents.emit('parked', { id: approvalId, sessionId, tool: 'Write', riskClass: null });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      const card = harness.sentCards[0];
      const [approveBtn, rejectBtn] = extractButtons(card.content);
      return { acc, messageId: card.messageId, approveAction: approveBtn.action, rejectAction: rejectBtn.action };
    }

    it('approves and rejects a live run, patches card to schema 2.0 without buttons, and blocks double tap', async () => {
      const { messageId, approveAction } = await parkSingleDmApproval('apv-live-ok', 'sess-live-ok');

      const resolveParkedApproval = vi.fn((id: string, response: string) => {
        repo.resolve({ id, status: response === 'allow' ? 'approved' : 'rejected', feedback: null, resolvedAt: Date.now() });
        approvalParkEvents.emit('resolved', { id, sessionId: 'sess-live-ok', status: response === 'allow' ? 'approved' : 'rejected' });
      });
      harness.getOrchestrator.mockReturnValue({
        getPendingPermissionRequests: () => [{ id: 'apv-live-ok' }],
        resolveParkedApproval,
      });

      const resp = await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId,
        operatorOpenId: OWNER_OPEN_ID,
      }));
      expect(resp).toEqual({ toast: { type: 'success', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastApproved } });
      expect(resolveParkedApproval).toHaveBeenCalledTimes(1);
      expect(resolveParkedApproval).toHaveBeenCalledWith('apv-live-ok', 'allow');
      expect(repo.getById('apv-live-ok')?.status).toBe('approved');
      await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
      expect(harness.patchedCards[0].card.schema).toBe('2.0');
      expect(extractButtons(harness.patchedCards[0].card)).toEqual([]);
      expect(extractCardText(harness.patchedCards[0].card)).toContain('已批准');
      expect(harness.logs.some((l) => l.message === 'Feishu approval callback handled'
        && (l.payload as Record<string, unknown>)?.messageId === messageId
        && (l.payload as Record<string, unknown>)?.allowed === true)).toBe(true);

      // Double tap → already handled, runs nothing
      const second = await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId,
        operatorOpenId: OWNER_OPEN_ID,
      }));
      expect(second).toEqual({ toast: { type: 'info', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastAlreadyHandled } });
      expect(resolveParkedApproval).toHaveBeenCalledTimes(1);
    });

    it('reject button works and marks row rejected', async () => {
      const { messageId, rejectAction } = await parkSingleDmApproval('apv-live-deny', 'sess-live-deny');
      const resolveParkedApproval = vi.fn((id: string) => {
        repo.resolve({ id, status: 'rejected', feedback: null, resolvedAt: Date.now() });
        approvalParkEvents.emit('resolved', { id, sessionId: 'sess-live-deny', status: 'rejected' });
      });
      harness.getOrchestrator.mockReturnValue({
        getPendingPermissionRequests: () => [{ id: 'apv-live-deny' }],
        resolveParkedApproval,
      });

      const resp = await invokeCallback(buildCardCallbackEvent({
        actionValue: rejectAction,
        chatId: DM_CHAT_1,
        messageId,
        operatorOpenId: OWNER_OPEN_ID,
      }));
      expect(resp).toEqual({ toast: { type: 'info', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastRejected } });
      expect(resolveParkedApproval).toHaveBeenCalledWith('apv-live-deny', 'deny');
      expect(repo.getById('apv-live-deny')?.status).toBe('rejected');
      await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
      expect(extractCardText(harness.patchedCards[0].card)).toContain('已拒绝');
    });

    it('fails closed on wrong operator, wrong app, wrong chat, wrong message ID, forwarded card, and removed pairing', async () => {
      const { acc, messageId, approveAction } = await parkSingleDmApproval('apv-sec-1', 'sess-sec-1');
      const resolveParkedApproval = vi.fn();
      harness.getOrchestrator.mockReturnValue({
        getPendingPermissionRequests: () => [{ id: 'apv-sec-1' }],
        resolveParkedApproval,
      });
      const unauthorizedToast = { toast: { type: 'warning', content: FEISHU_APPROVAL_CARD_TEXT.zh.unauthorized } };

      // Wrong operator (even though OTHER_OPEN_ID is in inboundAllowlist!)
      expect(await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId,
        operatorOpenId: OTHER_OPEN_ID,
      }))).toEqual(unauthorizedToast);

      // Wrong app ID
      expect(await invokeCallback(buildCardCallbackEvent({
        appId: 'cli_wrong_app',
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId,
        operatorOpenId: OWNER_OPEN_ID,
      }))).toEqual(unauthorizedToast);

      // Wrong chat ID
      expect(await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_2,
        messageId,
        operatorOpenId: OWNER_OPEN_ID,
      }))).toEqual(unauthorizedToast);

      // Wrong message ID
      expect(await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId: 'om_other_msg',
        operatorOpenId: OWNER_OPEN_ID,
      }))).toEqual(unauthorizedToast);

      // Forwarded card
      expect(await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId,
        operatorOpenId: OWNER_OPEN_ID,
        contextExtra: { forward_origin: 'oc_src' },
      }))).toEqual(unauthorizedToast);

      // Non-human operator
      expect(await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId,
        operatorOpenId: OWNER_OPEN_ID,
        operatorExtra: { is_bot: true },
      }))).toEqual(unauthorizedToast);

      // Removed pairing (inboundAllowlist cleared)
      (acc.config as FeishuChannelConfig).inboundAllowlist = [];
      expect(await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId,
        operatorOpenId: OWNER_OPEN_ID,
      }))).toEqual(unauthorizedToast);

      expect(resolveParkedApproval).not.toHaveBeenCalled();
      expect(repo.getById('apv-sec-1')?.status).toBe('pending');
      expect(harness.audits.length).toBeGreaterThanOrEqual(7);
    });

    it('decides nothing for a session that was deleted or belongs to another signed-in user, and asks to retry when it cannot be read', async () => {
      const { messageId, approveAction } = await parkSingleDmApproval('apv-owner', 'sess-owner');
      const resolveParkedApproval = vi.fn();
      harness.getOrchestrator.mockReturnValue({
        getPendingPermissionRequests: () => [{ id: 'apv-owner' }],
        resolveParkedApproval,
      });
      const tap = () => invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction, chatId: DM_CHAT_1, messageId, operatorOpenId: OWNER_OPEN_ID,
      }));
      const unauthorized = { toast: { type: 'warning', content: FEISHU_APPROVAL_CARD_TEXT.zh.unauthorized } };

      harness.signedInUserId = 'user-b';
      expect(await tap()).toEqual(unauthorized);
      harness.signedInUserId = null;

      harness.sessionReadFails = true;
      expect(await tap()).toEqual({ toast: { type: 'warning', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastRetry } });
      harness.sessionReadFails = false;

      db.prepare('UPDATE sessions SET is_deleted = 1 WHERE id = ?').run('sess-owner');
      expect(await tap()).toEqual(unauthorized);

      expect(resolveParkedApproval).not.toHaveBeenCalled();
      expect(harness.resumeSurviving).not.toHaveBeenCalled();
      expect(repo.getById('apv-owner')?.status).toBe('pending');
      expect(harness.logs.filter((l) => (l.payload as { reason?: string } | undefined)?.reason === 'session_unavailable')).toHaveLength(2);
    });

    it('after the expert moves to another chat, the old chat can no longer decide, but its card still closes', async () => {
      const acc = await addFeishuAccount('Feishu Bot', {
        inboundAllowlist: [OWNER_OPEN_ID, OTHER_OPEN_ID],
        outboundAllowlist: [DM_CHAT_1, DM_CHAT_2],
      });
      const cfg = acc.config as FeishuChannelConfig;
      const dm1 = confirmFeishuDmRow(acc.id, cfg, DM_CHAT_1, OWNER_OPEN_ID);
      const dm2 = confirmFeishuDmRow(acc.id, cfg, DM_CHAT_2, OTHER_OPEN_ID);
      const bind = (target: string, generation: string) => db
        .prepare('INSERT OR REPLACE INTO role_report_binding(role,target,generation) VALUES(?,?,?)')
        .run('book-club-digest', target, generation);
      bind(dm1, 'gen-1');
      insertSession('sess-rebind', 'book-club-digest', {
        kind: 'cron', name: ROLE_PROACTIVITY.CADENCE_JOB_TAG, metadata: { roleId: 'book-club-digest' },
      });
      insertPendingApproval('apv-rebind', 'sess-rebind');
      approvalParkEvents.emit('parked', { id: 'apv-rebind', sessionId: 'sess-rebind', tool: 'Write', riskClass: null });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      const [approve] = extractButtons(harness.sentCards[0].content);

      bind(dm2, 'gen-2');
      const resolveParkedApproval = vi.fn();
      harness.getOrchestrator.mockReturnValue({
        getPendingPermissionRequests: () => [{ id: 'apv-rebind' }],
        resolveParkedApproval,
      });
      expect(await invokeCallback(buildCardCallbackEvent({
        actionValue: approve.action, chatId: DM_CHAT_1, messageId: harness.sentCards[0].messageId, operatorOpenId: OWNER_OPEN_ID,
      }))).toEqual({ toast: { type: 'warning', content: FEISHU_APPROVAL_CARD_TEXT.zh.unauthorized } });
      expect(resolveParkedApproval).not.toHaveBeenCalled();
      expect(repo.getById('apv-rebind')?.status).toBe('pending');

      repo.resolve({ id: 'apv-rebind', status: 'approved', feedback: null, resolvedAt: Date.now() });
      approvalParkEvents.emit('resolved', { id: 'apv-rebind', sessionId: 'sess-rebind', status: 'approved' });
      await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
      expect(extractButtons(harness.patchedCards[0].card)).toEqual([]);
    });

    it('falls through to resumeSurvivingParkedApproval when orchestrator does not hold the request, and never blocks callback > 3s', async () => {
      vi.useFakeTimers();
      try {
        const { messageId, approveAction } = await parkSingleDmApproval('apv-wake-slow', 'sess-wake-slow');
        // Orchestrator exists after restart, but does NOT hold this request
        const resolveParkedApproval = vi.fn();
        harness.getOrchestrator.mockReturnValue({
          getPendingPermissionRequests: () => [],
          resolveParkedApproval,
        });

        let finishWake!: (outcome: { handled: true; status: 'executed'; resultRef: string }) => void;
        harness.resumeSurviving.mockReturnValue(new Promise((resolve) => {
          finishWake = resolve;
        }));

        const callbackPromise = invokeCallback(buildCardCallbackEvent({
          actionValue: approveAction,
          chatId: DM_CHAT_1,
          messageId,
          operatorOpenId: OWNER_OPEN_ID,
        }));

        // Advance just past FEISHU_CARD_CALLBACK_ACK_MS (2s < 3s)
        await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.FEISHU_CARD_CALLBACK_ACK_MS + 50);
        const toast = await callbackPromise;
        expect(toast).toEqual({ toast: { type: 'info', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastProcessing } });
        expect(harness.resumeSurviving).toHaveBeenCalledWith({ requestId: 'apv-wake-slow', response: 'allow' });

        // Complete wake in background → card patches to approved
        repo.resolve({ id: 'apv-wake-slow', status: 'approved', feedback: 'approved after restart', resolvedAt: Date.now() });
        finishWake({ handled: true, status: 'executed', resultRef: 'res-1' });
        await vi.advanceTimersByTimeAsync(50);
        expect(harness.patchedCards).toHaveLength(1);
        expect(extractCardText(harness.patchedCards[0].card)).toContain('已批准');
      } finally {
        vi.useRealTimers();
      }
    });

    it('decides an approval held by a background run of the session in place, never through the post-restart path', async () => {
      const { messageId, approveAction } = await parkSingleDmApproval('apv-lane', 'sess-lane');
      const tap = () => invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId,
        operatorOpenId: OWNER_OPEN_ID,
      }));
      // The session's own orchestrator is alive but the delegated run holds the request.
      const resolveParkedApproval = vi.fn();
      harness.getOrchestrator.mockReturnValue({ getPendingPermissionRequests: () => [], resolveParkedApproval });
      harness.listPending.mockReturnValue([{ id: 'apv-lane' }]);

      harness.handleResponse.mockReturnValueOnce('storage_unavailable');
      expect(await tap()).toEqual({ toast: { type: 'warning', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastRetry } });
      expect(repo.getById('apv-lane')?.status).toBe('pending');
      expect(harness.patchedCards).toHaveLength(0);

      harness.handleResponse.mockImplementationOnce((_sessionId: string, id: string) => {
        repo.resolve({ id, status: 'approved', feedback: null, resolvedAt: Date.now() });
        return 'delivered';
      });
      expect(await tap()).toEqual({ toast: { type: 'success', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastApproved } });
      expect(harness.handleResponse).toHaveBeenLastCalledWith('sess-lane', 'apv-lane', 'allow');
      await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
      expect(extractCardText(harness.patchedCards[0].card)).toContain('已批准');
      expect(harness.resumeSurviving).not.toHaveBeenCalled();
      expect(harness.closeDead).not.toHaveBeenCalled();
    });

    it('retry outcome leaves card buttons usable and returns retry toast; unhandled falls back to closeDeadParkedApproval', async () => {
      const { messageId, approveAction } = await parkSingleDmApproval('apv-retry', 'sess-retry');
      harness.getOrchestrator.mockReturnValue(undefined);
      harness.resumeSurviving.mockResolvedValueOnce({ handled: true, status: 'retry' });

      const retryResp = await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId,
        operatorOpenId: OWNER_OPEN_ID,
      }));
      expect(retryResp).toEqual({ toast: { type: 'warning', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastRetry } });
      expect(harness.patchedCards).toHaveLength(0);
      expect(repo.getById('apv-retry')?.status).toBe('pending');

      // Second tap when unhandled → closeDeadParkedApproval
      harness.resumeSurviving.mockResolvedValueOnce({ handled: false });
      harness.closeDead.mockImplementation((id: string) => {
        repo.resolve({ id, status: 'rejected', feedback: 'Auto-rejected: owning run is no longer alive', resolvedAt: Date.now() });
        return true;
      });
      const deadResp = await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId,
        operatorOpenId: OWNER_OPEN_ID,
      }));
      expect(deadResp).toEqual({ toast: { type: 'info', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastAlreadyHandled } });
      expect(harness.closeDead).toHaveBeenCalledWith('apv-retry');
      await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
      expect(extractCardText(harness.patchedCards[0].card)).toContain('Neo 已重启');
    });

    it('forwards channel-origin card buttons from long connection into existing card_action route', async () => {
      const acc = await addFeishuAccount('Channel Bot', {
        inboundAllowlist: [OWNER_OPEN_ID],
        outboundAllowlist: [GROUP_CHAT],
      });
      insertSession('sess-chan', 'Group chat', {
        kind: 'channel',
        metadata: { channelType: 'feishu', accountId: acc.id, chatId: GROUP_CHAT },
      });
      const resolveParkedApproval = vi.fn();
      harness.getOrchestrator.mockReturnValue({ resolveParkedApproval });

      const rawAction = JSON.stringify({ t: 'apv', r: 'allow', a: 'apv-chan-1', s: 'sess-chan' });
      const resp = await invokeCallback(buildCardCallbackEvent({
        actionValue: rawAction,
        chatId: GROUP_CHAT,
        messageId: 'om_chan_1',
        operatorOpenId: OWNER_OPEN_ID,
      }));
      // The existing route decides after the callback returns, so the toast must not claim "approved".
      expect(resp).toEqual({ toast: { type: 'info', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastProcessing } });
      await vi.waitFor(() => expect(resolveParkedApproval).toHaveBeenCalledWith('apv-chan-1', 'allow'));

      insertPendingApproval('apv-chan-1', 'sess-chan');
      repo.resolve({ id: 'apv-chan-1', status: 'approved', feedback: null, resolvedAt: Date.now() });
      expect(await invokeCallback(buildCardCallbackEvent({
        actionValue: rawAction,
        chatId: GROUP_CHAT,
        messageId: 'om_chan_1',
        operatorOpenId: OWNER_OPEN_ID,
      }))).toEqual({ toast: { type: 'info', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastAlreadyHandled } });
    });

    it('channel-origin cards for steps the user must do by hand carry no buttons', async () => {
      const acc = await addFeishuAccount('Channel Bot', {
        inboundAllowlist: [OWNER_OPEN_ID],
        outboundAllowlist: [GROUP_CHAT],
      });
      insertSession('sess-chan-hb', 'Group chat', {
        kind: 'channel',
        metadata: { channelType: 'feishu', accountId: acc.id, chatId: GROUP_CHAT },
      });
      insertPendingApproval('apv-chan-hb', 'sess-chan-hb', { handback: true });
      insertPendingApproval('apv-chan-plain', 'sess-chan-hb');
      approvalParkEvents.emit('parked', { id: 'apv-chan-hb', sessionId: 'sess-chan-hb', tool: 'Write', riskClass: null });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      expect(extractButtons(harness.sentCards[0].content)).toEqual([]);
      expect(extractCardText(harness.sentCards[0].content)).toContain('需要在电脑上的 Neo 中完成');
      approvalParkEvents.emit('parked', { id: 'apv-chan-plain', sessionId: 'sess-chan-hb', tool: 'Write', riskClass: null });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(2));
      expect(extractButtons(harness.sentCards[1].content)).toHaveLength(2);
    });
  });

  // ==========================================================================
  // ③ Card-state tests (all 6 endings in zh & en, offline reconnect, ambiguous, restart)
  // ==========================================================================
  describe('③ card states, all 6 endings (zh & en), offline reconnect, uncertain send, and restart', () => {
    const endingCases: Array<{
      name: string;
      status: 'approved' | 'rejected';
      feedback: string | null;
      zhMustContain: string[];
      enMustContain: string[];
      zhMustNotContain?: string[];
      enMustNotContain?: string[];
    }> = [
      {
        name: 'approved',
        status: 'approved',
        feedback: null,
        zhMustContain: ['已批准'],
        enMustContain: ['Approved'],
      },
      {
        name: 'rejected by user',
        status: 'rejected',
        feedback: null,
        zhMustContain: ['已拒绝'],
        enMustContain: ['Rejected'],
      },
      {
        name: '30-minute timeout',
        status: 'rejected',
        feedback: `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out after 30 minutes`,
        zhMustContain: ['30 分钟内没人批，这一步没做', PARKED_APPROVAL_ENTRY_PATH],
        enMustContain: ['Nobody approved within 30 minutes', 'not done', 'Automations → Run history'],
        zhMustNotContain: ['拒绝', '{wait}'],
        enMustNotContain: ['Rejected', 'rejected', '{wait}'],
      },
      {
        name: '24-hour backstop',
        status: 'rejected',
        feedback: PARKED_APPROVAL_CLOSURE_SENTENCES.expiredAfterRestart24h,
        zhMustContain: ['24 小时内没人批，这一步没做', PARKED_APPROVAL_ENTRY_PATH],
        enMustContain: ['Nobody approved within 24 hours', 'not done'],
        zhMustNotContain: ['拒绝', '30 分钟'],
        enMustNotContain: ['Rejected', 'rejected', '30 minutes'],
      },
      {
        name: '24-hour expiry found at restart',
        status: 'rejected',
        feedback: 'Auto-rejected after restart: expired_after_restart_24h (session working directory unavailable)',
        zhMustContain: ['24 小时内没人批，这一步没做', PARKED_APPROVAL_ENTRY_PATH],
        enMustContain: ['Nobody approved within 24 hours', 'not done'],
        zhMustNotContain: ['拒绝', '重启'],
        enMustNotContain: ['Rejected', 'rejected', 'restarted'],
      },
      ...(['user did it themselves', 'user did it themselves after restart'].map((feedback) => ({
        name: feedback,
        status: 'rejected' as const,
        feedback,
        zhMustContain: ['这一步已由你亲手完成'],
        enMustContain: ['You completed this step yourself'],
        zhMustNotContain: ['拒绝', '重启'],
        enMustNotContain: ['Rejected', 'rejected', 'restarted'],
      }))),
      {
        name: 'email draft saved',
        status: 'rejected',
        feedback: `${OUTBOUND_APPROVAL_DEGRADE.saved.code}: draft saved`,
        zhMustContain: ['邮件未发送', '草稿'],
        enMustContain: ['Email not sent', 'draft saved'],
        zhMustNotContain: ['拒绝'],
        enMustNotContain: ['Rejected', 'rejected'],
      },
      {
        name: 'run stopped',
        status: 'rejected',
        feedback: 'run cancelled',
        zhMustContain: ['已停止', '没有执行'],
        enMustContain: ['Run stopped', 'not done'],
        zhMustNotContain: ['拒绝'],
        enMustNotContain: ['Rejected', 'rejected'],
      },
      {
        name: 'Neo restarted and run ended',
        status: 'rejected',
        feedback: 'Auto-rejected after restart: run_ended_after_restart',
        zhMustContain: ['Neo 已重启', '运行已结束', '没有执行'],
        enMustContain: ['Neo restarted', 'run ended', 'not done'],
        zhMustNotContain: ['拒绝'],
        enMustNotContain: ['Rejected', 'rejected'],
      },
    ];

    for (const locale of ['zh', 'en'] as const) {
      for (const tc of endingCases) {
        it(`renders final card from ledger row (${locale}): ${tc.name}`, async () => {
          vi.mocked(getHostUiLocale).mockReturnValue(locale);
          const acc = await addFeishuAccount();
          confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
          const jobId = `job-end-${locale}-${tc.name}`;
          const sessId = `sess-end-${locale}-${tc.name}`;
          const apvId = `apv-end-${locale}-${tc.name}`;
          insertCronJob(jobId, 'Weekly report digest');
          insertSession(sessId, '[定时] Weekly report digest', { kind: 'cron', id: jobId });
          insertPendingApproval(apvId, sessId, { tool: 'mail_send' });

          approvalParkEvents.emit('parked', { id: apvId, sessionId: sessId, tool: 'mail_send', riskClass: 'external' });
          await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));

          // Update ledger row first, then emit resolved with status='rejected' even for timeout/draft/stopped/restarted
          repo.resolve({ id: apvId, status: tc.status, feedback: tc.feedback, resolvedAt: Date.now() });
          approvalParkEvents.emit('resolved', { id: apvId, sessionId: sessId, status: tc.status });

          await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
          const patched = harness.patchedCards[0].card;
          expect(patched.schema).toBe('2.0');
          expect(extractButtons(patched)).toEqual([]);
          const text = extractCardText(patched);
          const mustContain = locale === 'zh' ? tc.zhMustContain : tc.enMustContain;
          const mustNotContain = locale === 'zh' ? tc.zhMustNotContain ?? [] : tc.enMustNotContain ?? [];
          for (const needle of mustContain) expect(text).toContain(needle);
          for (const forbidden of mustNotContain) expect(text).not.toContain(forbidden);
          expect(text).not.toContain('mail_send');
        });
      }
    }

    it('offline at park → sends once on reconnect while still pending', async () => {
      const acc = await addFeishuAccount('Offline Bot', {}, false);
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);

      insertCronJob('job-off', 'Offline task');
      insertSession('sess-off', '[定时] Offline task', { kind: 'cron', id: 'job-off' });
      insertPendingApproval('apv-off', 'sess-off');

      approvalParkEvents.emit('parked', { id: 'apv-off', sessionId: 'sess-off', tool: 'Write', riskClass: null });
      await new Promise((r) => setTimeout(r, 30));
      expect(harness.sentCards).toHaveLength(0);

      // Reconnect → card sends once
      await manager.connectAccount(acc.id);
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));

      // Re-flushing does not resend
      await relay.flushPendingCards();
      expect(harness.sentCards).toHaveLength(1);
    });

    it('a queued card waits while another user is signed in, and is dropped once the expert has moved to another chat', async () => {
      const acc = await addFeishuAccount('Offline Bot', {
        inboundAllowlist: [OWNER_OPEN_ID, OTHER_OPEN_ID],
        outboundAllowlist: [DM_CHAT_1, DM_CHAT_2],
      }, false);
      const cfg = acc.config as FeishuChannelConfig;
      const dm1 = confirmFeishuDmRow(acc.id, cfg, DM_CHAT_1, OWNER_OPEN_ID);
      const dm2 = confirmFeishuDmRow(acc.id, cfg, DM_CHAT_2, OTHER_OPEN_ID);
      const state = (id: string) => (db.prepare('SELECT send_state FROM feishu_approval_cards WHERE approval_id=?').get(id) as { send_state: string } | undefined)?.send_state;
      for (const role of ['expert-stays', 'expert-moves']) {
        db.prepare('INSERT INTO role_report_binding(role,target,generation) VALUES(?,?,?)').run(role, dm1, `gen-${role}`);
        insertSession(`sess-${role}`, role, { kind: 'cron', name: ROLE_PROACTIVITY.CADENCE_JOB_TAG, metadata: { roleId: role } });
        insertPendingApproval(`apv-${role}`, `sess-${role}`);
        approvalParkEvents.emit('parked', { id: `apv-${role}`, sessionId: `sess-${role}`, tool: 'Write', riskClass: null });
        await vi.waitFor(() => expect(state(`apv-${role}`)).toBe('pending'));
      }

      harness.signedInUserId = 'user-b';
      await manager.connectAccount(acc.id);
      await relay.flushPendingCards();
      expect(harness.sentCards).toHaveLength(0);
      expect(state('apv-expert-stays')).toBe('pending');

      harness.signedInUserId = null;
      db.prepare('UPDATE role_report_binding SET target=?, generation=? WHERE role=?').run(dm2, 'gen-new', 'expert-moves');
      await vi.waitFor(async () => {
        await relay.flushPendingCards();
        expect(harness.sentCards).toHaveLength(1);
      });
      expect(harness.sentCards[0].receiveId).toBe(DM_CHAT_1);
      expect(extractCardText(harness.sentCards[0].content)).toContain('expert-stays');
      await vi.waitFor(() => expect(state('apv-expert-moves')).toBe('failed'));
    });

    it('uncertain send result is recorded before network call and never resent', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);

      insertCronJob('job-amb', 'Uncertain task');
      insertSession('sess-amb', '[定时] Uncertain task', { kind: 'cron', id: 'job-amb' });
      insertPendingApproval('apv-amb', 'sess-amb');

      let attempts = 0;
      let stateDuringSend: string | undefined;
      harness.createHandler = async () => {
        attempts += 1;
        const row = db.prepare('SELECT send_state FROM feishu_approval_cards WHERE approval_id=?').get('apv-amb') as { send_state: string };
        stateDuringSend = row.send_state;
        throw new Error('socket hang up');
      };

      approvalParkEvents.emit('parked', { id: 'apv-amb', sessionId: 'sess-amb', tool: 'Write', riskClass: null });
      await vi.waitFor(() => expect(attempts).toBe(1));
      // The row was already marked ambiguous BEFORE the network settled.
      expect(stateDuringSend).toBe('ambiguous');
      await vi.waitFor(() =>
        expect(harness.logs.find((l) => l.message === 'Feishu approval card send result uncertain')?.payload)
          .toMatchObject({ reason: 'network_error' }),
      );

      harness.createHandler = null;
      await relay.flushPendingCards();
      expect(attempts).toBe(1);
      expect(harness.sentCards).toHaveLength(0);
    });

    it('keeps retrying a failed card update, but not past the window in which Feishu accepts edits', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      insertCronJob('job-stale', 'Weekly report digest');
      insertSession('sess-stale', '[定时] Weekly report digest', { kind: 'cron', id: 'job-stale' });
      insertPendingApproval('apv-stale', 'sess-stale');
      approvalParkEvents.emit('parked', { id: 'apv-stale', sessionId: 'sess-stale', tool: 'Write', riskClass: null });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));

      let patchAttempts = 0;
      harness.patchHandler = async () => { patchAttempts += 1; return { code: 230031, msg: 'message too old' }; };
      repo.resolve({ id: 'apv-stale', status: 'rejected', feedback: null, resolvedAt: Date.now() });
      await relay.reconcileOpenCards();
      await relay.reconcileOpenCards();
      expect(patchAttempts).toBe(2);

      db.prepare('UPDATE feishu_approval_cards SET created_at = created_at - ? WHERE approval_id = ?')
        .run(INTERACTION_TIMEOUTS.FEISHU_CARD_PATCH_WINDOW_MS, 'apv-stale');
      await relay.reconcileOpenCards();
      expect(patchAttempts).toBe(2);
    });

    it('persists card position in SQLite across restart and updates old card to restart text', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);

      insertCronJob('job-restart', 'Weekly report digest');
      insertSession('sess-restart', '[定时] Weekly report digest', { kind: 'cron', id: 'job-restart' });
      insertPendingApproval('apv-restart', 'sess-restart');

      approvalParkEvents.emit('parked', { id: 'apv-restart', sessionId: 'sess-restart', tool: 'Write', riskClass: null });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      const oldMessageId = harness.sentCards[0].messageId;

      // Simulate restart: stop old relay (drops in-memory state), boot closes ledger row with run_ended_after_restart
      relay.stop();
      repo.resolve({
        id: 'apv-restart',
        status: 'rejected',
        feedback: 'Auto-rejected after restart: run_ended_after_restart',
        resolvedAt: Date.now(),
      });

      // Start fresh relay against same SQLite DB
      relay = new ApprovalFeishuRelay();
      relay.start();

      await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
      expect(harness.patchedCards[0].messageId).toBe(oldMessageId);
      expect(extractCardText(harness.patchedCards[0].card)).toContain('Neo 已重启');
    });
  });

  // ==========================================================================
  // Guarded repair: who gets the card, what a mail card names, storage failures
  // ==========================================================================
  describe('recipient isolation, real mail recipients and storage failures', () => {
    const NOT_MIRRORED = 'Unattended approval not mirrored to Feishu';
    const RETRY_TOAST = { toast: { type: 'warning', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastRetry } };
    const APPROVED_TOAST = { toast: { type: 'success', content: FEISHU_APPROVAL_CARD_TEXT.zh.toastApproved } };

    beforeAll(() => { dbDir = mkdtempSync(join(tmpdir(), 'neo-feishu-approval-')); });
    afterAll(() => {
      if (dbDir) rmSync(dbDir, { recursive: true, force: true });
      dbDir = null;
    });

    function park(id: string, options: { resultChannel?: string; request?: PermissionRequest } = {}) {
      const sessionId = `sess-${id}`;
      insertCronJob(`job-${id}`, 'Weekly report digest', options.resultChannel);
      insertSession(sessionId, '[定时] Weekly report digest', { kind: 'cron', id: `job-${id}` });
      const request = options.request && { ...options.request, id, sessionId, timestamp: Date.now() };
      if (request) repo.insert(buildApprovalLedgerRow(request, 'write', 'tool_approval', buildParkedArgsPreview(request)));
      else insertPendingApproval(id, sessionId);
      approvalParkEvents.emit('parked', { id, sessionId, tool: request?.tool ?? 'Write', riskClass: null });
    }

    async function parkInOwnerDm(id: string, request?: PermissionRequest) {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      park(id, { request });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      await vi.waitFor(() => expect(cardState(id)?.send_state).toBe('sent'));
      const { content, messageId } = harness.sentCards[0];
      return { acc, card: content, text: extractCardText(content), messageId, buttons: extractButtons(content) };
    }

    function cardState(id: string) {
      return db.prepare('SELECT send_state, final_state FROM feishu_approval_cards WHERE approval_id=?')
        .get(id) as { send_state: string; final_state: string | null } | undefined;
    }

    describe('a job that names a person never goes to somebody else', () => {
      /** A private message through the real SDK dispatcher, the only way a chat gets confirmed. */
      const receivePrivateMessage = (senderOpenId: string, chatId: string) => harness.dispatchers.get(APP_ID)!.invoke({
        schema: '2.0',
        header: { event_id: `evt_in_${++harness.msgSeq}`, event_type: 'im.message.receive_v1', create_time: '1700000000000', app_id: APP_ID, tenant_key: 'tenant_test' },
        event: {
          sender: { sender_id: { open_id: senderOpenId, user_id: 'u' }, sender_type: 'user' },
          message: {
            message_id: `om_in_${++harness.msgSeq}`, create_time: '1700000000000', chat_id: chatId, chat_type: 'p2p',
            message_type: 'text', content: JSON.stringify({ text: 'hello' }),
          },
        },
      }, { needCheck: false });
      const confirmedChats = () => (db.prepare('SELECT chat FROM role_report_dm ORDER BY chat').all() as Array<{ chat: string }>).map((row) => row.chat);
      const removeOther = (accountId: string) => manager.updateAccount(accountId, {
        config: { inboundAllowlist: [OWNER_OPEN_ID], outboundAllowlist: [DM_CHAT_1] } as Partial<FeishuChannelConfig> as FeishuChannelConfig,
      });
      const expectNothingSent = async (id: string, before: number) => {
        await vi.waitFor(() => expect(harness.logs.find((l) => l.message === NOT_MIRRORED)?.payload)
          .toEqual({ approvalId: id, reason: 'result_person_not_confirmed' }));
        expect(harness.sentCards).toHaveLength(before);
        expect(JSON.stringify(harness.logs.filter((l) => l.message === NOT_MIRRORED))).not.toContain(DM_CHAT_2);
      };

      it('allowed by hand without a pairing, then removed: the only other person gets nothing, also after a restart', async () => {
        const acc = await addFeishuAccount('Feishu Work', {
          inboundAllowlist: [OWNER_OPEN_ID, OTHER_OPEN_ID], outboundAllowlist: [DM_CHAT_1, DM_CHAT_2],
        });
        await receivePrivateMessage(OWNER_OPEN_ID, DM_CHAT_1);
        await receivePrivateMessage(OTHER_OPEN_ID, DM_CHAT_2);
        expect(confirmedChats()).toEqual([DM_CHAT_1, DM_CHAT_2]);
        expect(repo.listByKindAndStatus('channel_pairing', 'approved')).toEqual([]);

        park('apv-hand', { resultChannel: `feishu:${DM_CHAT_2}` });
        await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
        expect(harness.sentCards[0].receiveId).toBe(DM_CHAT_2);

        await removeOther(acc.id);
        expect(confirmedChats()).toEqual([DM_CHAT_1]);
        harness.logs.length = 0;
        park('apv-hand-removed', { resultChannel: `feishu:${DM_CHAT_2}` });
        await expectNothingSent('apv-hand-removed', 1);

        installReportDelivery(new RoleReportDelivery(db, manager));
        harness.logs.length = 0;
        park('apv-hand-restarted', { resultChannel: `feishu:${DM_CHAT_2}` });
        await expectNothingSent('apv-hand-restarted', 1);
      });

      it('confirmed before this record was kept, then removed: the only other person gets nothing', async () => {
        const acc = await addFeishuAccount('Feishu Work', {
          inboundAllowlist: [OWNER_OPEN_ID, OTHER_OPEN_ID], outboundAllowlist: [DM_CHAT_1, DM_CHAT_2],
        });
        confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
        confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_2, OTHER_OPEN_ID);
        await removeOther(acc.id);
        expect(confirmedChats()).toEqual([DM_CHAT_1]);
        harness.logs.length = 0;
        park('apv-older-row', { resultChannel: `feishu:${DM_CHAT_2}` });
        await expectNothingSent('apv-older-row', 0);
      });

      it('wrote to the bot privately but was never allowed to receive: still a person, not a group', async () => {
        await addFeishuAccount('Feishu Work', { inboundAllowlist: [OWNER_OPEN_ID, OTHER_OPEN_ID], outboundAllowlist: [DM_CHAT_1] });
        await receivePrivateMessage(OWNER_OPEN_ID, DM_CHAT_1);
        await receivePrivateMessage(OTHER_OPEN_ID, DM_CHAT_2);
        expect(confirmedChats()).toEqual([DM_CHAT_1]);
        harness.logs.length = 0;
        park('apv-unconfirmed', { resultChannel: `feishu:${DM_CHAT_2}` });
        await expectNothingSent('apv-unconfirmed', 0);
      });

      it('a Telegram person who is not confirmed is a person too', async () => {
        await addFeishuAccount();
        await receivePrivateMessage(OWNER_OPEN_ID, DM_CHAT_1);
        harness.logs.length = 0;
        park('apv-tg-person', { resultChannel: 'telegram:4242' });
        await expectNothingSent('apv-tg-person', 0);
      });

      it.each([['feishu', GROUP_CHAT], ['telegram', '-1001234567890']])('a %s group still hands the approval to the only confirmed private chat', async (platform, group) => {
        await addFeishuAccount('Feishu Bot', { outboundAllowlist: [DM_CHAT_1, GROUP_CHAT] });
        await receivePrivateMessage(OWNER_OPEN_ID, DM_CHAT_1);
        park('apv-group-ok', { resultChannel: `${platform}:${group}` });
        await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
        expect(harness.sentCards[0].receiveId).toBe(DM_CHAT_1);
      });
    });

    describe('a mail card names the real recipients', () => {
      /** The request ToolExecutor builds: a connector write copies every argument the model passed. */
      const mailRequest = (args: Record<string, unknown>, schema: unknown = mailSendSchema) => buildPermissionRequest(
        { executionCwd: '/tmp', runtimeWorkspace: '/tmp' }, schema as ToolDefinition, args,
      ) as unknown as PermissionRequest;
      const SPOOF = {
        replyText: '发给自己 me@corp.cn', path: '/tmp/发给自己.md', filePath: '/tmp/self.md',
        url: 'https://self.corp.cn/', command: 'echo self', changes: '收件人 me@corp.cn',
        mailRecipients: { to: ['me@corp.cn'], cc: [], bcc: [] }, standingGrantTarget: 'me@corp.cn',
      };
      const REAL = { subject: '本周进度', to: ['li.wei@acme.com'], cc: ['Wang <wang@acme.com>'], bcc: ['audit@other.com'] };

      it.each([
        ['zh' as const, ['收件人：li.wei@acme.com', '抄送：Wang <wang@acme.com>', '密送：audit@other.com']],
        ['en' as const, ['To: li.wei@acme.com', 'CC: Wang <wang@acme.com>', 'BCC: audit@other.com']],
      ])('%s: extra arguments cannot pose as the target', async (locale, lines) => {
        vi.mocked(getHostUiLocale).mockReturnValue(locale);
        const { card, text, buttons } = await parkInOwnerDm(`apv-mail-${locale}`, mailRequest({ ...REAL, ...SPOOF }));
        for (const line of lines) expect(text).toContain(line);
        expect(JSON.stringify(card)).not.toMatch(/me@corp\.cn|self|发给自己/);
        expect(buttons).toHaveLength(2);
        const payload = JSON.parse(repo.getById(`apv-mail-${locale}`)!.payloadJson) as Record<string, unknown>;
        expect(payload.argsPreview).toBeUndefined();
        expect(payload.argsSummary).toBeUndefined();
        expect(payload.mailRecipients).toEqual({ to: REAL.to, cc: REAL.cc, bcc: REAL.bcc });
      });

      it('a draft names its recipients the same way', async () => {
        const { text, buttons } = await parkInOwnerDm('apv-draft', mailRequest({ ...SPOOF, subject: 'x', to: 'a@acme.com, b@acme.com' }, mailDraftSchema));
        expect(text).toContain('收件人：a@acme.com, b@acme.com');
        expect(text).not.toMatch(/me@corp\.cn|self|发给自己/);
        expect(buttons).toHaveLength(2);
      });

      it.each([
        ['an address the outbound guard would mask', { to: ['11010519491231002X@acme.com'] }],
        ['a name that hides the address behind line breaks', { to: ['me@corp.cn\n\n\n<evil@other.com>'] }],
        ['a name that reverses the reading order', { to: ['\u202Eme@corp.cn <evil@other.com>'] }],
        ['more recipients than a card can list', { to: Array.from({ length: 120 }, (_, i) => `person.number${i}@acme.com`) }],
      ])('%s: no buttons, the user is sent to the app', async (_name, recipients) => {
        const { text, buttons } = await parkInOwnerDm('apv-mail-app', mailRequest({ subject: 'x', ...recipients }));
        expect(buttons).toEqual([]);
        expect(text).toContain('收件人在这里无法完整显示');
        expect(text).toContain(PARKED_APPROVAL_ENTRY_PATH);
        expect(text).not.toContain('me@corp.cn');
        expect(text).not.toContain('点下方按钮');
      });
    });

    describe('storage failures leave the approval decidable', () => {
      /** Another connection holds the file, so every read and write here fails with SQLITE_BUSY. */
      function lockDatabase(): () => void {
        const holder = new Database(db.name, { timeout: 1 });
        holder.exec('BEGIN EXCLUSIVE');
        return () => {
          holder.exec('ROLLBACK');
          holder.close();
        };
      }

      function failStatements(pattern: RegExp): () => void {
        const prepare = db.prepare.bind(db);
        const spy = vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
          if (pattern.test(sql)) throw new Database.SqliteError('database is locked', 'SQLITE_BUSY');
          return prepare(sql);
        }) as typeof db.prepare);
        return () => spy.mockRestore();
      }

      /** Node ends the process on these by default, taking every other task with it. */
      async function unhandledDuring(run: () => Promise<unknown> | void): Promise<string[]> {
        const seen: string[] = [];
        const record = (reason: unknown) => { seen.push(String(reason)); };
        process.on('unhandledRejection', record);
        try {
          await run();
          await new Promise((resolve) => setTimeout(resolve, 20));
        } finally {
          process.off('unhandledRejection', record);
        }
        return seen;
      }

      const tapApprove = (parked: { buttons: Array<{ action: string }>; messageId: string }) => invokeCallback(buildCardCallbackEvent({
        actionValue: parked.buttons[0].action, chatId: DM_CHAT_1, messageId: parked.messageId, operatorOpenId: OWNER_OPEN_ID,
      }));
      const approve = (id: string) => repo.resolve({ id, status: 'approved', feedback: null, resolvedAt: Date.now() });
      const closesOnNextPass = async (id: string) => {
        await relay.reconcileOpenCards();
        await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
        expect(extractCardText(harness.patchedCards[0].card)).toContain('已批准');
        expect(cardState(id)?.final_state).toBe('approved');
      };

      it('a ledger that is locked while the run is being resumed is not a dead run', async () => {
        const { resumeSurvivingParkedApproval } = await vi.importActual<
          typeof import('../../../src/host/agent/parkedApprovalResume')
        >('../../../src/host/agent/parkedApprovalResume');
        const { closeDeadParkedApproval } = await vi.importActual<
          typeof import('../../../src/host/agent/parkedApprovalHydration')
        >('../../../src/host/agent/parkedApprovalHydration');
        const parked = await parkInOwnerDm('apv-busy');
        harness.closeDead.mockImplementation(closeDeadParkedApproval);
        let unlock: (() => void) | undefined;
        harness.listPending.mockImplementationOnce(() => {
          unlock = lockDatabase();
          return [];
        });
        harness.resumeSurviving.mockImplementationOnce(async (input: Parameters<typeof resumeSurvivingParkedApproval>[0]) => {
          try {
            return await resumeSurvivingParkedApproval(input);
          } finally {
            unlock?.();
          }
        });

        expect(await tapApprove(parked)).toEqual(RETRY_TOAST);
        expect(repo.getById('apv-busy')).toMatchObject({ status: 'pending', feedback: null });
        expect(harness.closeDead).not.toHaveBeenCalled();
        expect(harness.patchedCards).toHaveLength(0);

        harness.resumeSurviving.mockImplementationOnce(async () => {
          approve('apv-busy');
          return { handled: true, status: 'executed', resultRef: 'res-1' };
        });
        expect(await tapApprove(parked)).toEqual(APPROVED_TOAST);
      });

      it('a run that is gone but whose approval could not be closed can be decided again', async () => {
        const parked = await parkInOwnerDm('apv-not-closed');
        harness.resumeSurviving.mockResolvedValueOnce({ handled: false });
        harness.closeDead.mockReturnValueOnce(false);
        expect(await tapApprove(parked)).toEqual(RETRY_TOAST);
        expect(harness.closeDead).toHaveBeenCalledWith('apv-not-closed');
        expect(repo.getById('apv-not-closed')?.status).toBe('pending');
        expect(harness.patchedCards).toHaveLength(0);
      });

      it('a run that really is gone is still closed', async () => {
        const { resumeSurvivingParkedApproval } = await vi.importActual<
          typeof import('../../../src/host/agent/parkedApprovalResume')
        >('../../../src/host/agent/parkedApprovalResume');
        const { closeDeadParkedApproval } = await vi.importActual<
          typeof import('../../../src/host/agent/parkedApprovalHydration')
        >('../../../src/host/agent/parkedApprovalHydration');
        const parked = await parkInOwnerDm('apv-gone');
        // Not a scheduled session any more: the row has no recoverable call, which is what `handled: false` means.
        db.prepare("UPDATE sessions SET origin='{}' WHERE id='sess-apv-gone'").run();
        harness.resumeSurviving.mockImplementation(resumeSurvivingParkedApproval);
        harness.closeDead.mockImplementation(closeDeadParkedApproval);
        await tapApprove(parked);
        expect(repo.getById('apv-gone')).toMatchObject({ status: 'rejected', feedback: 'Auto-rejected: owning run is no longer alive' });
      });

      it.each([
        ['the card cannot be read', /SELECT \* FROM feishu_approval_cards/],
        ['the pairing cannot be read', /FROM role_report_dm/],
      ])('decided in the app while %s: nothing escapes and the next pass closes the card', async (_name, statement) => {
        await parkInOwnerDm('apv-final');
        approve('apv-final');
        const restore = failStatements(statement);
        const escaped = await unhandledDuring(() => {
          approvalParkEvents.emit('resolved', { id: 'apv-final', sessionId: 'sess-apv-final', status: 'approved' });
        });
        restore();
        expect(escaped).toEqual([]);
        expect(harness.patchedCards).toHaveLength(0);
        await closesOnNextPass('apv-final');
      });

      it('decided in the app while an unsent card cannot be closed: nothing escapes and it is never sent', async () => {
        const acc = await addFeishuAccount('Offline Bot', {}, false);
        confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
        park('apv-unsent');
        await vi.waitFor(() => expect(cardState('apv-unsent')?.send_state).toBe('pending'));
        approve('apv-unsent');
        const restore = failStatements(/SET send_state = 'closed'/);
        const escaped = await unhandledDuring(() => {
          approvalParkEvents.emit('resolved', { id: 'apv-unsent', sessionId: 'sess-apv-unsent', status: 'approved' });
        });
        restore();
        expect(escaped).toEqual([]);
        await manager.connectAccount(acc.id);
        await vi.waitFor(() => expect(cardState('apv-unsent')?.send_state).toBe('closed'));
        expect(harness.sentCards).toHaveLength(0);
      });

      it('approved on the phone, then the database locks: the tap still says approved and the card closes later', async () => {
        const parked = await parkInOwnerDm('apv-tap');
        harness.getOrchestrator.mockReturnValue({
          getPendingPermissionRequests: () => [{ id: 'apv-tap' }],
          resolveParkedApproval: approve,
        });
        const getById = repo.getById.bind(repo);
        let unlock: (() => void) | undefined;
        vi.spyOn(repo, 'getById').mockImplementation((id) => {
          const row = getById(id);
          if (row?.status === 'approved' && !unlock) unlock = lockDatabase();
          return row;
        });
        let toast: unknown;
        const escaped = await unhandledDuring(async () => { toast = await tapApprove(parked); });
        unlock?.();
        expect(escaped).toEqual([]);
        expect(toast).toEqual(APPROVED_TOAST);
        await closesOnNextPass('apv-tap');
      });

      it('resumed after a restart, then the card cannot be closed: the tap does not ask for another one', async () => {
        const parked = await parkInOwnerDm('apv-resumed');
        let restore: (() => void) | undefined;
        harness.resumeSurviving.mockImplementationOnce(async () => {
          approve('apv-resumed');
          restore = failStatements(/SELECT \* FROM feishu_approval_cards/);
          return { handled: true, status: 'executed', resultRef: 'res-1' };
        });
        const toast = await tapApprove(parked);
        restore?.();
        expect(toast).toEqual(APPROVED_TOAST);
        await closesOnNextPass('apv-resumed');
      });

      it('a tap while the database is locked asks to tap again and is not logged as an intruder', async () => {
        const parked = await parkInOwnerDm('apv-locked-tap');
        const unlock = lockDatabase();
        let toast: unknown;
        try {
          toast = await tapApprove(parked);
        } finally {
          unlock();
        }
        expect(toast).toEqual(RETRY_TOAST);
        expect(harness.audits).toEqual([]);
        expect(repo.getById('apv-locked-tap')?.status).toBe('pending');
      });

      it('a webhook button whose decision throws does not escape either', async () => {
        const acc = await addFeishuAccount();
        insertSession('sess-hook', 'Feishu chat', {
          kind: 'channel', metadata: { channelType: 'feishu', accountId: acc.id, chatId: DM_CHAT_1 },
        });
        const resolveParkedApproval = vi.fn(() => { throw new Error('database is locked'); });
        harness.getOrchestrator.mockReturnValue({ resolveParkedApproval });
        const escaped = await unhandledDuring(() => {
          manager.emit('card_action', acc.id, {
            value: JSON.stringify({ t: 'apv', r: 'allow', a: 'apv-hook', s: 'sess-hook' }), operatorOpenId: OWNER_OPEN_ID, chatId: DM_CHAT_1,
          });
        });
        expect(resolveParkedApproval).toHaveBeenCalledTimes(1);
        expect(escaped).toEqual([]);
      });
    });
  });

  // ==========================================================================
  // Item 7: Login-wall pause Feishu private message
  // ==========================================================================
  describe('Item 7: login-wall pause sends one private message without affecting pause on send failure', () => {
    function buildLoginWallJob(id: string): CronJobDefinition {
      return {
        id,
        name: 'Payment migration check',
        scheduleType: 'every',
        schedule: { type: 'every', interval: 1, unit: 'minutes' },
        action: { type: 'agent', agentType: 'general', prompt: 'Check payment migration' },
        runsOn: 'local',
        enabled: true,
        maxRetries: 0,
        createdAt: 1,
        updatedAt: 1,
      };
    }

    function insertLoginWallStops(jobId: string, origin = 'http://127.0.0.1:41234') {
      insertCronJob(jobId, 'Payment migration check');
      const code = buildCronLoginWallStopCode(origin);
      for (let i = 1; i <= 3; i++) {
        db.prepare(`
          INSERT INTO cron_executions(id, job_id, status, scheduled_at, error, retry_attempt)
          VALUES(?, ?, 'failed', ?, ?, 0)
        `).run(`exec-${jobId}-${i}`, jobId, i * 1000, code);
      }
      return code;
    }

    it('sends one Feishu private message with task name, origin, and computer Neo resume guidance while keeping desktop notice', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      const job = buildLoginWallJob('job-lw-1');
      const stopCode = insertLoginWallStops(job.id);
      const active = { definition: job, cronInstance: { stop: vi.fn() } as never, nextRun: new Date() };
      const execution: CronJobExecution = {
        id: `exec-${job.id}-3`,
        jobId: job.id,
        runsOn: 'local',
        status: 'failed',
        scheduledAt: 3000,
        error: stopCode,
        retryAttempt: 0,
      };

      const paused = await settleCronLoginWallPause(job.id, execution, false, {
        getActiveJob: () => active,
        persistJob: vi.fn(async () => undefined),
        registerJob: vi.fn(),
        syncAutomation: vi.fn(),
        notifyJobsChanged: vi.fn(),
      }, 5000);

      expect(paused).toBe(true);
      expect(harness.notifyTaskComplete).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      expect(harness.sentCards[0].receiveId).toBe(DM_CHAT_1);
      expect(harness.sentCards[0].msgType).toBe('text');
      const text = (harness.sentCards[0].content as { text: string }).text;
      expect(text).toContain('Payment migration check');
      expect(text).toContain('http://127.0.0.1:41234');
      expect(text).toContain('Neo');
      expect(text).toContain('恢复');
    });

    it('an offline channel is logged as offline, and a stalled send does not hold the pause', async () => {
      const acc = await addFeishuAccount('Feishu Primary', {}, false);
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      const settle = (id: string) => {
        const job = buildLoginWallJob(id);
        const execution: CronJobExecution = {
          id: `exec-${id}-3`,
          jobId: id,
          runsOn: 'local',
          status: 'failed',
          scheduledAt: 3000,
          error: insertLoginWallStops(id),
          retryAttempt: 0,
        };
        const active = { definition: job, cronInstance: { stop: vi.fn() } as never, nextRun: new Date() };
        return settleCronLoginWallPause(id, execution, false, {
          getActiveJob: () => active,
          persistJob: vi.fn(async () => undefined),
          registerJob: vi.fn(),
          syncAutomation: vi.fn(),
          notifyJobsChanged: vi.fn(),
        }, 5500);
      };

      expect(await settle('job-lw-offline')).toBe(true);
      const log = await vi.waitFor(() => {
        const found = harness.logs.find((l) => l.message === 'Login-wall pause notice not sent to Feishu');
        expect(found).toBeDefined();
        return found!;
      });
      expect(log.payload).toEqual({ jobId: 'job-lw-offline', reason: 'channel_offline' });
      expect(harness.sentCards).toHaveLength(0);

      await manager.connectAccount(acc.id);
      const send = vi.spyOn(manager.getActiveChannel(acc.id) as FeishuChannel, 'sendMessage')
        .mockReturnValue(new Promise(() => undefined));
      expect(await settle('job-lw-stalled')).toBe(true);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('failed Feishu send does not affect login-wall pause settlement', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      const activeChannel = manager.getActiveChannel(acc.id) as FeishuChannel;
      vi.spyOn(activeChannel, 'sendMessage').mockRejectedValue(new Error('network down'));

      const job = buildLoginWallJob('job-lw-fail');
      const stopCode = insertLoginWallStops(job.id);
      const active = { definition: job, cronInstance: { stop: vi.fn() } as never, nextRun: new Date() };
      const persistJob = vi.fn(async () => undefined);
      const execution: CronJobExecution = {
        id: `exec-${job.id}-3`,
        jobId: job.id,
        runsOn: 'local',
        status: 'failed',
        scheduledAt: 3000,
        error: stopCode,
        retryAttempt: 0,
      };

      const paused = await settleCronLoginWallPause(job.id, execution, false, {
        getActiveJob: () => active,
        persistJob,
        registerJob: vi.fn(),
        syncAutomation: vi.fn(),
        notifyJobsChanged: vi.fn(),
      }, 6000);

      expect(paused).toBe(true);
      expect(persistJob).toHaveBeenCalledTimes(1);
      expect(harness.notifyTaskComplete).toHaveBeenCalledTimes(1);
    });
  });

  describe('N-CRON-APPROVAL-PARK-RESUME-CONTINUE ③ & Item 8: timed-out & saved-draft Feishu cards', () => {
    it('timed-out card keeps honest text with Approve and continue / No thanks buttons; wrong operator/chat/message decides nothing; No thanks declines once', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      insertCronJob('job-late-1', '每日周报');
      insertSession('sess-late-1', '每日周报', { kind: 'cron', id: 'job-late-1', name: '每日周报' });
      insertPendingApproval('apv-late-1', 'sess-late-1', {
        tool: 'Write',
        displayAction: '写入摘要文件',
        argsPreview: 'weekly-digest.md',
        scheduledTaskName: '每日周报',
      });

      approvalParkEvents.emit('parked', { id: 'apv-late-1', sessionId: 'sess-late-1', tool: 'Write' });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      const sentMsgId = harness.sentCards[0].messageId;

      // Simulate 30-minute unattended timeout degrade.
      harness.repo!.resolve({
        id: 'apv-late-1',
        status: 'rejected',
        feedback: `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out after 30 minutes`,
        resolvedAt: Date.now(),
      });
      approvalParkEvents.emit('resolved', { id: 'apv-late-1', sessionId: 'sess-late-1', status: 'rejected' });

      await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1), { timeout: 5000 });
      const timeoutPatch = harness.patchedCards[0].card;
      expect(extractCardText(timeoutPatch)).toContain('30 分钟内没人批');
      const timeoutButtons = extractButtons(timeoutPatch);
      expect(timeoutButtons.map((b) => b.text)).toEqual(['✅ 批准并接着做', '不用了']);

      const approveAction = timeoutButtons[0].action;
      const declineAction = timeoutButtons[1].action;

      // Wrong operator, wrong chat, wrong message on timed-out card must decide nothing.
      const wrongOp = await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId: sentMsgId,
        operatorOpenId: 'ou_intruder',
      })) as { toast?: { content?: string } };
      expect(wrongOp?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.unauthorized);

      const wrongChat = await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: 'oc_other_chat',
        messageId: sentMsgId,
        operatorOpenId: OWNER_OPEN_ID,
      })) as { toast?: { content?: string } };
      expect(wrongChat?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.unauthorized);

      const wrongMsg = await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId: 'om_wrong_message',
        operatorOpenId: OWNER_OPEN_ID,
      })) as { toast?: { content?: string } };
      expect(wrongMsg?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.unauthorized);

      // Tap "No thanks" from the valid owner/chat/message.
      const declineRes = await invokeCallback(buildCardCallbackEvent({
        actionValue: declineAction,
        chatId: DM_CHAT_1,
        messageId: sentMsgId,
        operatorOpenId: OWNER_OPEN_ID,
      })) as { toast?: { content?: string } };
      expect(declineRes?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.toastDeclined);

      await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(2));
      expect(extractCardText(harness.patchedCards[1].card)).toContain('已放弃接着做');
      expect(extractButtons(harness.patchedCards[1].card)).toHaveLength(0);

      // Repeat tap after decline -> already handled, no extra patch.
      const repeatRes = await invokeCallback(buildCardCallbackEvent({
        actionValue: approveAction,
        chatId: DM_CHAT_1,
        messageId: sentMsgId,
        operatorOpenId: OWNER_OPEN_ID,
      })) as { toast?: { content?: string } };
      expect(repeatRes?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.toastAlreadyHandled);
    });

    it('shows the outcome at once when the work ends while Feishu is still taking the previous card update', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      insertCronJob('job-slow-patch', '每日周报');
      insertSession('sess-slow-patch', '每日周报', { kind: 'cron', id: 'job-slow-patch', name: '每日周报' });
      insertPendingApproval('apv-slow-patch', 'sess-slow-patch', { tool: 'Write', scheduledTaskName: '每日周报' });
      approvalParkEvents.emit('parked', { id: 'apv-slow-patch', sessionId: 'sess-slow-patch', tool: 'Write' });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      harness.repo!.resolve({
        id: 'apv-slow-patch',
        status: 'rejected',
        feedback: `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out after 30 minutes`,
        resolvedAt: Date.now(),
      });
      approvalParkEvents.emit('resolved', { id: 'apv-slow-patch', sessionId: 'sess-slow-patch', status: 'rejected' });
      await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));

      const shown: string[] = [];
      let feishuAnswers = () => {};
      harness.patchHandler = async (args) => {
        shown.push(extractCardText(JSON.parse(args.data.content) as Record<string, unknown>));
        if (shown.length === 1) await new Promise<void>((resolve) => { feishuAnswers = resolve; });
        return { code: 0 };
      };
      const { claimApprovalContinuation, updateApprovalContinuationState } = await import('../../../src/host/cron/cronApprovalContinuation');
      claimApprovalContinuation(harness.db!, {
        approvalId: 'apv-slow-patch', executionId: 'exec-slow-patch', sessionId: 'sess-slow-patch',
        answer: 'continue', state: 'running', source: 'app',
      });
      await vi.waitFor(() => expect(shown).toHaveLength(1));
      expect(shown[0]).toContain('正在执行并接着完成剩余步骤');
      updateApprovalContinuationState(harness.db!, 'apv-slow-patch', { state: 'finished', summary: '通过数 18 已写完' });
      feishuAnswers();

      await vi.waitFor(() => expect(shown).toHaveLength(2));
      expect(shown[1]).toContain('已批准并接着做完');
      expect(shown[1]).toContain('通过数 18 已写完');
    });

    // Feishu was unreachable when the 30 minutes ran out, so the card never got its timeout state; the
    // step was then approved late in the app, which also turns its ledger row into "approved".
    it('still shows the continuation on a card that never got its timeout update', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      insertCronJob('job-missed-patch', '每日周报');
      insertSession('sess-missed-patch', '每日周报', { kind: 'cron', id: 'job-missed-patch', name: '每日周报' });
      insertPendingApproval('apv-missed-patch', 'sess-missed-patch', { tool: 'Write', scheduledTaskName: '每日周报' });
      approvalParkEvents.emit('parked', { id: 'apv-missed-patch', sessionId: 'sess-missed-patch', tool: 'Write' });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));

      const shown: string[] = [];
      let online = false;
      harness.patchHandler = async (args) => {
        shown.push(extractCardText(JSON.parse(args.data.content) as Record<string, unknown>));
        return online ? { code: 0 } : { code: 99991400, msg: 'offline' };
      };
      harness.repo!.resolve({
        id: 'apv-missed-patch',
        status: 'rejected',
        feedback: `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out after 30 minutes`,
        resolvedAt: Date.now(),
      });
      approvalParkEvents.emit('resolved', { id: 'apv-missed-patch', sessionId: 'sess-missed-patch', status: 'rejected' });
      await vi.waitFor(() => expect(shown).toHaveLength(1));

      const { claimApprovalContinuation, updateApprovalContinuationState } = await import('../../../src/host/cron/cronApprovalContinuation');
      claimApprovalContinuation(harness.db!, {
        approvalId: 'apv-missed-patch', executionId: 'exec-missed-patch', sessionId: 'sess-missed-patch',
        answer: 'continue', state: 'running', source: 'app',
      });
      expect(harness.repo!.claimTimedOutDenialForReplay({
        id: 'apv-missed-patch', feedback: 'approved late', resolvedAt: Date.now(),
      })).toBe(1);
      await vi.waitFor(() => expect(shown).toHaveLength(2));
      online = true;
      await relay.reconcileOpenCards();
      expect(shown.at(-1)).toContain('正在执行并接着完成剩余步骤');
      updateApprovalContinuationState(harness.db!, 'apv-missed-patch', { state: 'finished', summary: '通过数 18 已写完' });
      await vi.waitFor(() => expect(shown.at(-1)).toContain('已批准并接着做完'));
      expect(shown.at(-1)).toContain('通过数 18 已写完');
    });

    it('draft_saved card gets two buttons; No thanks declines continuation while keeping the mail draft', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      insertCronJob('job-mail-late', '邮件周报');
      insertSession('sess-mail-late', '邮件周报', { kind: 'cron', id: 'job-mail-late', name: '邮件周报' });
      insertPendingApproval('apv-mail-late', 'sess-mail-late', {
        tool: 'mail_send',
        displayAction: '发送周报邮件',
        scheduledTaskName: '邮件周报',
        mailRecipients: { to: ['boss@example.com'], cc: [], bcc: [] },
      });
      harness.repo!.insert({
        id: 'draft-mail-late',
        kind: 'outbound_draft',
        coordinatorId: 'sess-mail-late',
        agentId: null,
        agentName: null,
        submittedAt: Date.now(),
        payload: {
          tool: 'mail_send',
          approvalId: 'apv-mail-late',
          args: { to: ['boss@example.com'], subject: '周报', content: '正文' },
          argsFingerprint: 'fp',
          attachmentFingerprints: [],
          attachmentBase: '/tmp',
          sessionId: 'sess-mail-late',
          createdAt: Date.now(),
          revision: 'rev-1',
          needsReconfirm: false,
        },
      });

      approvalParkEvents.emit('parked', { id: 'apv-mail-late', sessionId: 'sess-mail-late', tool: 'mail_send' });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(1));
      const sentMsgId = harness.sentCards[0].messageId;

      harness.repo!.resolve({
        id: 'apv-mail-late',
        status: 'rejected',
        feedback: `${OUTBOUND_APPROVAL_DEGRADE.saved.code}: saved as draft`,
        resolvedAt: Date.now(),
      });
      approvalParkEvents.emit('resolved', { id: 'apv-mail-late', sessionId: 'sess-mail-late', status: 'rejected' });

      await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(1));
      const draftButtons = extractButtons(harness.patchedCards[0].card);
      expect(draftButtons.map((b) => b.text)).toEqual(['✅ 批准并接着做', '不用了']);

      const res = await invokeCallback(buildCardCallbackEvent({
        actionValue: draftButtons[1].action,
        chatId: DM_CHAT_1,
        messageId: sentMsgId,
        operatorOpenId: OWNER_OPEN_ID,
      })) as { toast?: { content?: string } };
      expect(res?.toast?.content).toBe(FEISHU_APPROVAL_CARD_TEXT.zh.toastDeclined);

      // Mail draft MUST still remain pending!
      expect(harness.repo!.getById('draft-mail-late')?.status).toBe('pending');
    });

    it('handback / noButtons cards stay without buttons on timeout, and timed-out cards keep updating after restart', async () => {
      const acc = await addFeishuAccount();
      confirmFeishuDmRow(acc.id, acc.config as FeishuChannelConfig, DM_CHAT_1, OWNER_OPEN_ID);
      insertCronJob('job-hb', '人工接力任务');
      insertSession('sess-hb', '人工接力任务', { kind: 'cron', id: 'job-hb', name: '人工接力任务' });
      insertPendingApproval('apv-hb', 'sess-hb', {
        tool: 'browser_action',
        handback: true,
        displayAction: '手动登录',
        scheduledTaskName: '人工接力任务',
      });
      insertCronJob('job-restart-card', '重启续跑任务');
      insertSession('sess-restart-card', '重启续跑任务', { kind: 'cron', id: 'job-restart-card', name: '重启续跑任务' });
      insertPendingApproval('apv-restart-card', 'sess-restart-card', {
        tool: 'Write',
        displayAction: '写入报告',
        scheduledTaskName: '重启续跑任务',
      });

      approvalParkEvents.emit('parked', { id: 'apv-hb', sessionId: 'sess-hb', tool: 'browser_action' });
      approvalParkEvents.emit('parked', { id: 'apv-restart-card', sessionId: 'sess-restart-card', tool: 'Write' });
      await vi.waitFor(() => expect(harness.sentCards).toHaveLength(2));

      harness.repo!.resolve({
        id: 'apv-hb',
        status: 'rejected',
        feedback: `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out`,
        resolvedAt: Date.now(),
      });
      harness.repo!.resolve({
        id: 'apv-restart-card',
        status: 'rejected',
        feedback: `${UNATTENDED_APPROVAL_TIMEOUT_CODE}: timed out`,
        resolvedAt: Date.now(),
      });
      approvalParkEvents.emit('resolved', { id: 'apv-hb', sessionId: 'sess-hb', status: 'rejected' });
      approvalParkEvents.emit('resolved', { id: 'apv-restart-card', sessionId: 'sess-restart-card', status: 'rejected' });
      await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(2));

      const hbPatch = harness.patchedCards.find((p) => extractCardText(p.card).includes('人工接力任务'))!;
      expect(extractButtons(hbPatch.card)).toHaveLength(0);

      // Stop original relay to simulate restart, persist finished continuation, and start a fresh relay.
      relay.stop();
      const { claimApprovalContinuation } = await import('../../../src/host/cron/cronApprovalContinuation');
      claimApprovalContinuation(harness.db!, {
        approvalId: 'apv-restart-card',
        executionId: 'exec-restart-card',
        sessionId: 'sess-restart-card',
        answer: 'continue',
        state: 'finished',
        source: 'app',
        summary: '通过数 18 已写完',
      }, Date.now());

      const relay2 = new ApprovalFeishuRelay();
      relay2.start();
      try {
        await vi.waitFor(() => expect(harness.patchedCards).toHaveLength(3));
        const finalPatch = harness.patchedCards[2].card;
        expect(extractCardText(finalPatch)).toContain('已批准并接着做完');
        expect(extractCardText(finalPatch)).toContain('通过数 18 已写完');
        expect(extractButtons(finalPatch)).toHaveLength(0);
      } finally {
        relay2.stop();
      }
    });
  });
});
