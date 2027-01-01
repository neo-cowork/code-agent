import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { listGrants, revokeGrant } from '../../../src/host/permissions/grantLedger';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { bindToolGrantDatabase } from '../../../src/host/permissions/toolGrantStore';
import { getDenialRegistry } from '../../../src/host/security/denialRegistry';
import { resolveExpertHome } from '../../../src/host/services/core/repositories/expertHomes';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { AppSettings, PermissionRequest } from '../../../src/shared/contract';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';

vi.unmock('better-sqlite3');
const dispatch = vi.hoisted(() => vi.fn(async () => ({ success: true, output: 'ok' })));
vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({ getToolResolver: () => ({
  getDefinition: (name: string) => ({
    name, requiresPermission: true, permissionLevel: name === 'Write' ? 'write' : 'execute',
    inputSchema: { type: 'object', properties: {} },
  }),
  execute: dispatch,
}) }));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getSession: async () => undefined }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));
// Both experts see the same site. Only the conversation changes.
vi.mock('../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter', async (original) => ({
  ...await original<typeof import('../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter')>(),
  getManagedBrowserProviderAdapter: () => ({
    getBinding: () => ({}),
    getBrowserService: () => ({ isRunning: () => true, getLiveTabUrl: () => 'https://example.com/' }),
  }),
}));

let db: Database.Database;
let dir: string;
let executor: ToolExecutor;
let current: string;
let a: string;
let answer: 'deny' | 'allow_run';
const cards: PermissionRequest[] = [];

async function open(roleId: string) {
  const home = await resolveExpertHome(db, null, { roleId, workspaceSessionId: current || undefined }, async options => {
    options.commit(() => db.prepare(`INSERT INTO sessions
      (id,title,metadata,created_at,updated_at,model_provider,model_name)
      VALUES(?,?,?,1,1,'test','test')`).run(options.id, options.title, JSON.stringify(options.metadata)));
  });
  if (home.kind !== 'home') throw new Error(home.kind);
  current = home.sessionId;
  return current;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'expert-switch-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  db = new Database(':memory:');
  applyTestSessionSchema(db);
  bindToolGrantDatabase(db, true);
  resetPermissionModeManager();
  getDenialRegistry().clearAll();
  cards.length = 0;
  dispatch.mockClear();
  answer = 'deny';
  const island = new OrchestratorPermissionIsland({
    injectedPendingApprovalRepo: new PendingApprovalRepository(db),
    getSettings: () => ({
      permissions: { autoApprove: { read: false, write: false, execute: false, network: false }, blockedCommands: [] },
    }) as unknown as AppSettings,
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'main',
    hasApprovalUi: () => true,
    onEvent: event => {
      if (event.type !== 'permission_request' || event.data.resolved) return;
      cards.push(event.data);
      island.handlePermissionResponse(event.data.id, answer);
    },
  });
  executor = new ToolExecutor({ workingDirectory: dir, requestPermission: r => island.requestPermission(r) });
  executor.setAuditEnabled(false);
  current = '';
  a = await open('alpha');
});

afterEach(() => {
  bindToolGrantDatabase(null, true);
  getDenialRegistry().clearAll();
  resetPermissionModeManager();
  db.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function roundTrip() {
  expect(await open('beta')).not.toBe(a);
  expect(await open('alpha')).toBe(a);
}

const write = (sourceMessageId: string, file = 'actions.md') => executor.execute('Write', {
  file_path: join(dir, file), content: 'Plan the review',
}, { sessionId: current, sourceMessageId });

async function denyAndReturn() {
  expect(getPermissionModeManager().setSessionMode(a, 'readOnly')).toBe(true);
  expect((await write('first')).success).toBe(false);
  expect(cards.map(card => card.sessionId)).toEqual([a]);
  await roundTrip();
}

it('(a) same message stays refused without a second card after A → B → A', async () => {
  await denyAndReturn();
  // Change the path so the exact fingerprint guard cannot hide a missing goal denial.
  const result = await write('first', 'actions-retry.md');
  expect(cards).toHaveLength(1);
  expect(result.success).toBe(false);
  expect(result.error).toContain('skipped automatically');
  expect(dispatch).not.toHaveBeenCalled();
});

it('(b) a new message asks again and never auto-allows the denied write', async () => {
  await denyAndReturn();
  expect((await write('retry')).success).toBe(false);
  expect(cards.map(card => card.sessionId)).toEqual([a, a]);
  expect(cards[1].id).not.toBe(cards[0].id);
  expect(dispatch).not.toHaveBeenCalled();
});

const download = (runId: string) => executor.execute('Browser', {
  action: 'wait_for_download', engine: 'managed',
}, { sessionId: current, runId, agentId: 'default' });

async function grantInA() {
  answer = 'allow_run';
  expect((await download('grant')).success).toBe(true);
  answer = 'deny';
  expect((await download('reuse')).success).toBe(true);
  expect(cards.map(card => card.sessionId)).toEqual([a]);
  expect(dispatch).toHaveBeenCalledTimes(2);
}

it('(c) B cannot use A’s session grant for the same site and action', async () => {
  await grantInA();
  const b = await open('beta');
  expect(b).not.toBe(a);
  const result = await download('other');
  expect(cards.map(card => card.sessionId)).toEqual([a, b]);
  expect(result.success).toBe(false);
  expect(dispatch).toHaveBeenCalledTimes(2);
});

it('(d) revokeGrant followed by A → B → A requires a fresh card', async () => {
  await grantInA();
  const grants = listGrants().filter(grant => grant.kind === 'tool-target');
  expect(grants).toHaveLength(1);
  expect(await revokeGrant(grants[0].id)).toBe(true);
  await roundTrip();
  expect((await download('revoked')).success).toBe(false);
  expect(cards.map(card => card.sessionId)).toEqual([a, a]);
  expect(dispatch).toHaveBeenCalledTimes(2);
});

it('(e) readOnly stays on A and leaves B’s mode unchanged', async () => {
  const modes = getPermissionModeManager();
  const b = await open('beta');
  const original = modes.getModeForSession(b);
  expect(original).not.toBe('readOnly');
  expect(await open('alpha')).toBe(a);
  expect(modes.setSessionMode(a, 'readOnly')).toBe(true);
  expect(await open('beta')).toBe(b);
  expect(modes.getModeForSession(current)).toBe(original);
  expect(await open('alpha')).toBe(a);
  expect(modes.getModeForSession(current)).toBe('readOnly');
  expect((await write('check')).success).toBe(false);
  expect(cards.map(card => card.sessionId)).toEqual([a]);
});
