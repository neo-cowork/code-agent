import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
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
});

afterEach(() => {
  db.close();
  resetPermissionModeManager();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it.each(['getSession', 'restoreSession'] as const)('%s restores unattended marks and parks channel approvals', async (load) => {
  const creator = new SessionManager();
  const modelConfig = { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL };
  const channel = await creator.createSession({ modelConfig, origin: { kind: 'channel' } });
  const manual = await creator.createSession({ modelConfig, origin: { kind: 'manual' } });
  const cron = await creator.createSession({ modelConfig, origin: { kind: 'cron', metadata: { trigger: 'first_wake' } } });
  const heartbeat = await creator.createSession({ modelConfig, origin: { kind: 'heartbeat' } });

  resetPermissionModeManager();
  const modes = getPermissionModeManager();
  const manager = new SessionManager();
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
    expect(island.resolveParkedApproval(row.id, 'deny')).toBe(true);
    await expect(pending).resolves.toMatchObject({ approved: false });
  } finally {
    approvalParkEvents.off('parked', parked);
    island.drainPendingPermissions();
  }
});
