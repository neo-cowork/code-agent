import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants/timeouts';
import { PARKED_APPROVAL_CLOSURE_SENTENCES } from '../../../src/shared/parkedApprovalClosure';
import { ApprovalFeishuRelay, decodeApprovalValue } from '../../../src/host/channels/feishu/approvalFeishuRelay';
import { approvalParkEvents } from '../../../src/host/agent/approvalParkEvents';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { DatabaseService } from '../../../src/host/services/core/databaseService';
import { SessionManager } from '../../../src/host/services/infra/sessionManager';

vi.unmock('better-sqlite3');
vi.mock('../../../src/host/services/core/database/nativeLoader', () => ({
  loadBetterSqlite3: () => Database,
}));
vi.mock('../../../src/host/services/core/databaseService', async (importOriginal) => ({
  ...await importOriginal<object>(), getDatabase: () => db,
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));
const info = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/services/infra/logger', () => {
  const logger = { info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { logger, createLogger: () => logger };
});

let manager: SessionManager;
const sendCard = vi.fn(async (_chatId: string, _text: string, _buttons: { value: string }[]) => ({
  success: true, messageId: 'card-1',
}));
const updateCard = vi.fn();
const route = { channelType: 'feishu', accountId: 'account-1', chatId: 'chat-1' };
vi.mock('../../../src/host/services', () => ({ getSessionManager: () => manager }));
vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => ({
    on: vi.fn(),
    getActiveChannel: (id: string) => id === route.accountId ? { sendCard, updateCard } : undefined,
  }),
}));

beforeAll(() => new ApprovalFeishuRelay().start());

let dir: string;
let db: DatabaseService;

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'origin-restart-'));
  vi.stubEnv('CODE_AGENT_HOME', dir);
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  resetPermissionModeManager();
  db = new DatabaseService(dir);
  await db.initialize();
  info.mockClear();
  sendCard.mockClear();
  updateCard.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  db.close();
  resetPermissionModeManager();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it.each([
  ['getSession', 'deny'],
  ['restoreSession', 'deny'],
  ['getSession', 'timeout'],
] as const)('%s restores unattended marks and parks channel approvals (%s)', async (load, outcome) => {
  const creator = new SessionManager();
  const modelConfig = { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL };
  const channel = await creator.createSession({ modelConfig, origin: { kind: 'channel', metadata: route } });
  const manual = await creator.createSession({ modelConfig, origin: { kind: 'manual' } });
  const cron = await creator.createSession({ modelConfig, origin: { kind: 'cron', metadata: { trigger: 'first_wake' } } });
  const heartbeat = await creator.createSession({ modelConfig, origin: { kind: 'heartbeat' } });

  resetPermissionModeManager();
  const modes = getPermissionModeManager();
  manager = new SessionManager();
  for (const session of [channel, manual, cron, heartbeat]) {
    expect(modes.isUnattendedSession(session.id)).toBe(false);
    const restored = await manager[load](session.id);
    expect(restored?.origin).toEqual(session.origin);
    expect(modes.isUnattendedSession(session.id)).toBe(session !== manual);
    expect(modes.isUnattendedApprovalDegrade(session.id)).toBe(session === cron || session === heartbeat);
    expect(modes.isFirstWakeSession(session.id)).toBe(session === cron);
  }

  const repo = db.getPendingApprovalRepo();
  const island = new OrchestratorPermissionIsland({
    getSettings: () => DEFAULT_SETTINGS,
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'async_agent',
    hasApprovalUi: () => true,
    onEvent: vi.fn(),
    injectedPendingApprovalRepo: repo,
  });
  const parked = vi.fn();
  approvalParkEvents.on('parked', parked);
  try {
    if (outcome === 'timeout') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = island.requestPermission({
      sessionId: channel.id, type: 'network', tool: 'mail_send', forceConfirm: true, details: {},
    });
    await vi.waitFor(() => expect(parked).toHaveBeenCalledTimes(1));
    const rows = repo.listByKindAndStatus('tool_approval', 'pending');
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(JSON.parse(row.payloadJson)).toMatchObject({
      sessionId: channel.id, tool: 'mail_send', type: 'network', forceConfirm: true, riskClass: 'external',
    });
    expect(parked).toHaveBeenCalledWith(expect.objectContaining({ id: row.id, sessionId: channel.id }));
    expect(info).not.toHaveBeenCalledWith('Attended approval mirrored to ledger', expect.anything());
    await vi.waitFor(() => expect(sendCard).toHaveBeenCalledTimes(1));
    const [chatId, , buttons] = sendCard.mock.calls[0];
    expect(chatId).toBe(route.chatId);
    const actions = buttons.map(({ value }) => decodeApprovalValue(value));
    expect(actions).toEqual(['allow', 'deny'].map(resolution => ({
      resolution, approvalId: row.id, sessionId: channel.id,
    })));
    if (outcome === 'timeout') {
      await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.PARKED_APPROVAL);
      const settled = repo.getById(row.id);
      expect(settled).toMatchObject({
        status: 'rejected', feedback: PARKED_APPROVAL_CLOSURE_SENTENCES.expiredAfterRestart24h,
      });
      await expect(pending).resolves.toMatchObject({ approved: false, denialSource: 'timeout' });
    } else {
      expect(island.resolveParkedApproval(row.id, 'deny')).toBe(true);
    }
    expect(updateCard).toHaveBeenCalledWith('card-1', expect.any(String));
    await expect(pending).resolves.toMatchObject({ approved: false });
  } finally {
    approvalParkEvents.off('parked', parked);
    island.drainPendingPermissions();
  }
});
