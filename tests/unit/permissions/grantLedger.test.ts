// ============================================================================
// 统一授权台账（N-PERM-GRANT-LEDGER）—— 验收 ①②③⑤ 的钉子
// ============================================================================
// 真 in-memory SQLite 同时装 app 授权表与 session_automations 表，ConfirmationGate
// 走真单例，验证：
//   ① 一个台账列全三种「允许」（app 常驻 / app 会话 / tool-target / tool-session），
//      归一形状（kind/source/grantedAt/expiresAt）与 id 稳定可解析；
//   ② 撤销任何一种，下一次同名检查回到「从未授权」；
//   ③ 过期条目（注入时钟）不列出也不匹配；
//   ⑤ 没有任何 agent 可调用工具暴露 list/revoke（no-self-revoke）。

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

const state = vi.hoisted(() => ({
  configDirectory: '',
  db: null as BetterSqlite3.Database | null,
  sessions: new Map<string, { origin?: { id?: string } }>(),
}));

vi.mock('../../../src/host/platform', () => ({
  app: { getPath: () => state.configDirectory, getAppPath: () => process.cwd() },
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ addMessageToSession: vi.fn() }),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => state.db,
    getSession: (id: string) => state.sessions.get(id) ?? null,
  }),
}));

import { applyAppGrantsSchema } from '../../../src/host/services/core/database/schemaAppGrants';
import {
  bindAppGrantDatabase,
  matchAppGrant,
  mintAppGrantSession,
  mintAppGrantStanding,
} from '../../../src/host/permissions/appGrantStore';
import { ConfigService } from '../../../src/host/services/core/configService';
import { listConnectorPresets, setConnectorPreset } from '../../../src/host/permissions/connectorPresets';
import { resolveUserRuleOutcomeForTool } from '../../../src/host/permissions/userRuleOutcome';
import { listGrants, revokeGrant } from '../../../src/host/permissions/grantLedger';
import { recordHumanGrant } from '../../../src/host/permissions/humanGrantPolicy';
import { resolvePreAskGrant } from '../../../src/host/permissions/preAskGrant';
import { bindToolGrantDatabase } from '../../../src/host/permissions/toolGrantStore';
import { SessionAutomationService } from '../../../src/host/services/sessionAutomation/sessionAutomationService';
import { getConfirmationGate, resetConfirmationGate } from '../../../src/host/agent/confirmationGate';

const logger = {
  info: () => {},
  warn: () => {},
  debug: () => {},
  error: () => {},
} as unknown as Parameters<typeof applyAppGrantsSchema>[1];

const SOURCE_REF = 'cron-def-ledger';
const RUN_SESSION = 'run-session-ledger';
const AUTOMATION_ID = 'cron:ledger';
const T0 = 1_700_000_000_000;
const EXPIRY = T0 + 10_000;

function createAutomationSchema(db: BetterSqlite3.Database): void {
  db.exec(`
    CREATE TABLE session_automations (
      id TEXT PRIMARY KEY,
      source_session_id TEXT,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      cadence_label TEXT,
      next_run_at INTEGER,
      last_run_at INTEGER,
      source_ref_id TEXT,
      result_session_id TEXT,
      config_json TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
}

function insertAutomation(db: BetterSqlite3.Database, config: object = {}, status = 'active'): void {
  db.prepare(`
    INSERT INTO session_automations
      (id, source_session_id, type, status, title, source_ref_id, config_json, created_at, updated_at)
    VALUES (?, 'src-session', 'cron', ?, '每周汇总', ?, ?, 1, 1)
  `).run(AUTOMATION_ID, status, SOURCE_REF, JSON.stringify(config));
}

function mintAllKinds(): void {
  mintAppGrantStanding({ name: 'Notes', bundleId: 'com.apple.Notes' }, T0);
  mintAppGrantSession('conv-1', { name: 'Safari' }, T0);
}

describe('统一授权台账', () => {
  let db: Database.Database;
  let svc: SessionAutomationService;

  beforeEach(() => {
    db = new Database(':memory:');
    state.db = db;
    applyAppGrantsSchema(db, logger);
    createAutomationSchema(db);
    state.sessions.clear();
    state.sessions.set(RUN_SESSION, { origin: { id: SOURCE_REF } });
    bindAppGrantDatabase(db, true);
    bindToolGrantDatabase(null, true);
    resetConfirmationGate();
    svc = new SessionAutomationService();
  });

  afterEach(() => {
    db.close();
    state.db = null;
    resetConfirmationGate();
  });

  describe('native connector preset rules', () => {
    let config: ConfigService;

    beforeEach(async () => {
      state.configDirectory = await mkdtemp(join(tmpdir(), 'connector-preset-ledger-'));
      config = new ConfigService();
      await config.updateSettings({ permissions: { allow: [], deny: [], ask: [], nlRules: [] } });
    });

    afterEach(async () => {
      await config.updateSettings({ permissions: { allow: [], deny: [], ask: [], nlRules: [] } });
      await rm(state.configDirectory, { recursive: true, force: true });
    });

    it('lists the saved Allow preset and restores Ask when the ledger revokes it', async () => {
      await setConnectorPreset({ connectorId: 'mail', tool: 'mail', level: 'allow' }, config);

      const id = 'rule-preset:allow:mail';
      expect(listGrants(T0, config)).toContainEqual({
        id, kind: 'preset', label: 'mail', presetRule: 'allow',
        source: 'settings', grantedAt: null, expiresAt: null,
      });
      expect(resolveUserRuleOutcomeForTool(undefined, 'mail', { action: 'list_messages' }, undefined, true))
        .toEqual({ kind: 'connector-allow', rule: 'mail' });
      expect(await revokeGrant(id, config)).toBe(true);
      expect(listConnectorPresets('mail', config)).toContainEqual({
        tool: 'mail', group: 'view', allowOffered: true, level: 'ask',
      });
      expect(listGrants(T0, config)).toEqual([]);
      expect(await revokeGrant(id, config)).toBe(false);
    });

    it('preserves patterns, explicit Ask and natural-language rules through set and revoke', async () => {
      const nlRules = [{ rule: 'mail', behavior: 'ask' as const }];
      const ask = ['mail'];
      await config.updateSettings({ permissions: { ask, nlRules, allow: ['Bash(git status)'], deny: ['Bash(git push*)'] } });
      await setConnectorPreset({ connectorId: 'mail', tool: 'mail', level: 'allow' }, config);
      expect(listGrants(T0, config).map((row) => row.id)).toEqual(['rule-preset:allow:mail']);
      expect(resolveUserRuleOutcomeForTool(undefined, 'mail', { action: 'list_messages' }, undefined, true).kind)
        .toBe('ask');
      expect(await revokeGrant('rule-preset:allow:mail', config)).toBe(true);
      const expected = { ask, nlRules, allow: ['Bash(git status)'], deny: ['Bash(git push*)'] };
      expect(config.getSettings().permissions).toMatchObject(expected);
      expect(JSON.parse(await readFile(join(state.configDirectory, 'config.json'), 'utf8')).permissions)
        .toMatchObject(expected);
    });

    it('serializes separate writes and guards against stale revoke IDs', async () => {
      await Promise.all([
        setConnectorPreset({ connectorId: 'mail', tool: 'mail', level: 'allow' }, config),
        setConnectorPreset({ connectorId: 'mail', tool: 'mail_send', level: 'block' }, config),
      ]);
      expect(listGrants(T0, config).map((row) => row.id)).toEqual(['rule-preset:allow:mail', 'rule-preset:deny:mail_send']);
      await setConnectorPreset({ connectorId: 'mail', tool: 'mail', level: 'block' }, config);
      expect(await revokeGrant('rule-preset:allow:mail', config)).toBe(false);
      expect(listConnectorPresets('mail', config).find((row) => row.tool === 'mail')?.level).toBe('block');
    });

    it('revoking a Block with a shadowed Allow returns to Ask without enabling the action', async () => {
      await config.updateSettings({ permissions: { allow: ['mail'], deny: ['mail'] } });
      expect(listGrants(T0, config).map((row) => row.id)).toEqual(['rule-preset:allow:mail', 'rule-preset:deny:mail']);
      expect(listConnectorPresets('mail', config).find((row) => row.tool === 'mail')?.level).toBe('block');
      expect(await revokeGrant('rule-preset:deny:mail', config)).toBe(true);
      expect(listConnectorPresets('mail', config).find((row) => row.tool === 'mail')?.level).toBe('ask');
    });
  });

  it('① 一个台账列全三种存档的归一条目，id 稳定可解析', () => {
    insertAutomation(db);
    mintAllKinds();
    expect(svc.mintStandingGrant(RUN_SESSION, 'mail_send', 'team@example.com', T0)).toBe(true);
    getConfirmationGate().recordApproval('conv-2', 'bash', T0);

    const entries = listGrants(T0 + 1_000);
    expect(entries.map((entry) => entry.kind).sort()).toEqual(['app', 'app', 'tool-session', 'tool-target']);

    const standing = entries.find((entry) => entry.id.startsWith('app-standing:'));
    expect(standing).toMatchObject({
      kind: 'app',
      label: 'Notes',
      detail: 'com.apple.Notes',
      source: 'settings',
      grantedAt: T0,
      expiresAt: null,
    });

    const session = entries.find((entry) => entry.id.startsWith('app-session:'));
    expect(session).toMatchObject({
      kind: 'app',
      label: 'Safari',
      source: 'conversation',
      grantedAt: T0,
      expiresAt: null,
    });

    const target = entries.find((entry) => entry.id.startsWith('standing-grant:'));
    expect(target).toMatchObject({
      kind: 'tool-target',
      label: 'mail_send',
      detail: 'team@example.com',
      source: '每周汇总',
      grantedAt: T0,
      expiresAt: null,
    });

    const toolSession = entries.find((entry) => entry.id.startsWith('tool-session:'));
    expect(toolSession).toMatchObject({
      kind: 'tool-session',
      label: 'bash',
      source: 'conversation',
      grantedAt: T0,
      expiresAt: null,
    });

    // id 可解析回存储键：撤销键与存储键一一对应（appKey 自带冒号也要能往返）。
    expect(standing?.id).toBe(`app-standing:${encodeURIComponent('bundle:com.apple.Notes')}`);
    expect(session?.id).toBe(`app-session:${encodeURIComponent('conv-1')}:${encodeURIComponent('name:safari')}`);
    expect(target?.id).toBe(`standing-grant:${encodeURIComponent(AUTOMATION_ID)}:${encodeURIComponent('mail_send')}:${encodeURIComponent('team@example.com')}`);
    expect(toolSession?.id).toBe(`tool-session:${encodeURIComponent('conv-2')}:${encodeURIComponent('bash')}`);
  });

  it('② 撤销常驻 app 授权后，下一次检查按从未授权处理', () => {
    mintAllKinds();
    expect(matchAppGrant('later', { name: 'Notes', bundleId: 'com.apple.Notes' }, T0 + 1)).toBe(true);
    expect(revokeGrant(`app-standing:${encodeURIComponent('bundle:com.apple.Notes')}`)).toBe(true);
    expect(matchAppGrant('later', { name: 'Notes', bundleId: 'com.apple.Notes' }, T0 + 2)).toBe(false);
    expect(listGrants(T0 + 2).some((entry) => entry.id.startsWith('app-standing:'))).toBe(false);
  });

  it('② 撤销会话内 app 授权后，该会话下一次检查按从未授权处理', () => {
    mintAllKinds();
    expect(matchAppGrant('conv-1', { name: 'Safari' }, T0 + 1)).toBe(true);
    expect(revokeGrant(`app-session:${encodeURIComponent('conv-1')}:${encodeURIComponent('name:safari')}`)).toBe(true);
    expect(matchAppGrant('conv-1', { name: 'Safari' }, T0 + 2)).toBe(false);
  });

  it('② 撤销 automation 长期授权后，下一次检查按从未授权处理', () => {
    insertAutomation(db);
    expect(svc.mintStandingGrant(RUN_SESSION, 'mail_send', 'team@example.com', T0)).toBe(true);
    expect(svc.matchStandingGrant(RUN_SESSION, 'mail_send', 'team@example.com')).toBe(true);
    expect(revokeGrant(`standing-grant:${encodeURIComponent(AUTOMATION_ID)}:${encodeURIComponent('mail_send')}:${encodeURIComponent('team@example.com')}`)).toBe(true);
    expect(svc.matchStandingGrant(RUN_SESSION, 'mail_send', 'team@example.com')).toBe(false);
    expect(listGrants(Date.now()).some((entry) => entry.id.startsWith('standing-grant:'))).toBe(false);
  });

  it('② 撤销会话内工具放行后，下一次同类操作重新询问', () => {
    getConfirmationGate().recordApproval('conv-2', 'bash', T0);
    const gate = getConfirmationGate();
    gate.updateConfig({ policy: 'session_approve' });
    expect(gate.shouldConfirm({ toolName: 'bash', params: {}, riskLevel: 'medium' }, 'conv-2')).toBe(false);
    expect(revokeGrant(`tool-session:${encodeURIComponent('conv-2')}:${encodeURIComponent('bash')}`)).toBe(true);
    expect(gate.shouldConfirm({ toolName: 'bash', params: {}, riskLevel: 'medium' }, 'conv-2')).toBe(true);
    gate.updateConfig({ policy: 'ask_if_dangerous' });
  });

  it('③ 过期条目（注入时钟）不列出也不匹配——app 常驻与 automation 长期授权同判', () => {
    mintAppGrantStanding({ name: 'Notes' }, T0, EXPIRY);
    insertAutomation(db, {
      standingGrants: [{ tool: 'mail_send', target: 'x@example.com', grantedAt: T0, expiresAt: EXPIRY }],
    }, 'running');

    // 未到期：列出且匹配。
    expect(listGrants(T0 + 5_000).map((entry) => entry.label)).toEqual(['Notes', 'mail_send']);
    expect(matchAppGrant('any', { name: 'Notes' }, T0 + 5_000)).toBe(true);
    expect(svc.matchStandingGrant(RUN_SESSION, 'mail_send', 'x@example.com', T0 + 5_000)).toBe(true);

    // 到期时刻及之后：不列出、不匹配（下一次同类操作回到询问）。
    expect(listGrants(EXPIRY)).toEqual([]);
    expect(matchAppGrant('any', { name: 'Notes' }, EXPIRY)).toBe(false);
    expect(svc.matchStandingGrant(RUN_SESSION, 'mail_send', 'x@example.com', EXPIRY)).toBe(false);
  });

  it('⑤ 没有任何 agent 可调用工具暴露授权台账的 list/revoke', async () => {
    const { getProtocolRegistry } = await import('../../../src/host/tools/protocolRegistry');
    const schemas = getProtocolRegistry().getSchemas();
    const forbidden = ['listPermissionGrants', 'revokePermissionGrant', 'listGrants', 'revokeGrant', 'listAppGrants', 'revokeAppGrant'];
    expect(schemas.filter((schema) => forbidden.includes(schema.name))).toEqual([]);
    expect(schemas.filter((schema) => forbidden.some((name) => JSON.stringify(schema).includes(name))).map((schema) => schema.name)).toEqual([]);
  });

  it('ADR-093 ④：同会话多作用域的同类 run 档合并为一行且 id 不变，撤销一次清除全部作用域', () => {
    recordHumanGrant('allow_run', {
      id: 'req-s1-r1',
      sessionId: 'conv-multi',
      runId: 'run-scope-1',
      tool: 'Bash',
      type: 'command',
      timestamp: T0,
      details: { command: 'curl https://example.com' },
    });
    recordHumanGrant('allow_run', {
      id: 'req-s1-r2',
      sessionId: 'conv-multi',
      runId: 'run-scope-2',
      tool: 'Bash',
      type: 'command',
      timestamp: T0 + 10,
      details: { command: 'curl https://example.org' },
    });

    const runRows = listGrants(T0 + 100).filter((entry) => entry.source === 'run');
    expect(runRows).toHaveLength(1);
    expect(runRows[0]).toMatchObject({
      id: `tool-run:${encodeURIComponent('conv-multi')}:${encodeURIComponent('Bash')}`,
      kind: 'tool-timed',
      label: 'Bash',
      source: 'run',
      expiresAt: null,
    });

    expect(revokeGrant(runRows[0].id)).toBe(true);
    expect(listGrants(T0 + 200).filter((entry) => entry.source === 'run')).toEqual([]);
    expect(resolvePreAskGrant({
      toolName: 'Bash',
      command: 'curl https://example.com',
      sessionId: 'conv-multi',
      runId: 'run-scope-1',
      standingGrantTarget: null,
      computerApp: null,
      blocked: false,
    })).toBeNull();
    expect(resolvePreAskGrant({
      toolName: 'Bash',
      command: 'curl https://example.org',
      sessionId: 'conv-multi',
      runId: 'run-scope-2',
      standingGrantTarget: null,
      computerApp: null,
      blocked: false,
    })).toBeNull();
  });
});
