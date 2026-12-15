import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, vi } from 'vitest';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import { PermissionDecisionRepository } from '../../../src/host/services/core/repositories/PermissionDecisionRepository';
import { getToolLedgerSink, setToolLedgerSink } from '../../../src/host/tools/toolLedgerSink';
import { PermissionRequestReason, type PermissionRequest } from '../../../src/shared/contract/permission';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { recordCuaResult, resetCuaNarrationCacheForTest } from '../../../src/host/mcp/cuaNarration';
import { getMCPClient } from '../../../src/host/mcp/mcpClient';
import { bindAppGrantDatabase, matchAppGrant, mintAppGrantStanding } from '../../../src/host/permissions/appGrantStore';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { resetDecisionHistory } from '../../../src/host/security/decisionHistory';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applyAppGrantsSchema } from '../../../src/host/services/core/database/schemaAppGrants';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

const app = { name: 'Password Handback Test', bundleId: 'test.password.handback' };
const actions = [
  { name: 'indexed', tool: 'press_key', input: { key: '☃' } },
  { name: 'implicit', tool: 'press_key', input: { key: '☃' } },
  { name: 'modifiers', tool: 'press_key', input: { key: 'v', modifiers: ['cmd'] } },
  { name: 'chord', tool: 'press_key', input: { key: 'cmd+v' } },
  { name: 'hotkey', tool: 'hotkey', input: { keys: ['cmd', 'v'] } },
];

function snapshot(state: string) {
  if (state === 'secure-role-replay') {
    return {
      args: { pid: 4321, window_id: 7 },
      text: 'window_id=7 pid=4321 elements=2\n\n- [0] AXWindow "Password Handback Test"\n  - [3] AXSecureTextField "Password"',
      index: 3, label: 'Password',
    };
  }
  const dir = process.env.CUA_HANDBACK_CAPTURE ?? 'tests/fixtures/password-handback';
  const { server, fixture, args, result } = JSON.parse(readFileSync(join(dir, state + '.json'), 'utf8'));
  expect(server.version).toBe('0.14.2');
  expect(fixture.subrole).toBe('AXSecureTextField');
  expect(args).toEqual({ pid: fixture.pid, window_id: fixture.window_id, include_screenshot: false });
  const text: string = result.content[0].text;
  expect(text).toContain(`window_id=${args.window_id} pid=${args.pid}`);
  expect(text).toContain('AXWindow "Password Handback Test"');
  expect(text).toContain(state === 'empty' ? '[1] AXTextField (密码)' : '[1] AXTextField = "" (密码)');
  return { args, text, index: 1, label: '密码' };
}

export const passwordCases = ['empty', 'masked', 'secure-role-replay'].flatMap(state =>
  actions.map(action => ({ state, ...action })));

// Check short values as JSON strings (a bare v also occurs in ordinary prose).
function checkRedaction(text: string) {
  expect(text.replaceAll('\\', '')).not.toMatch(/☃|u2603|cmd\+v|"(?:keys?|modifiers)"\s*:|"(?:cmd|v)"/i);
}

export async function runPasswordCase({ state, name, tool, input }: typeof passwordCases[number]) {
  const { args, text, index, label } = snapshot(state);
  const sessionId = `password-${state}-${name}`;
  const toolName = 'mcp__cua-driver__' + tool;
  const target = { pid: args.pid, window_id: args.window_id, ...(name === 'indexed' ? { element_index: index } : {}) };
  const dir = mkdtempSync(join(tmpdir(), 'password-'));
  const path = join(dir, 'approval.sqlite');
  const db = new Database(path);
  const previous = getToolLedgerSink();
  const out = process.env.CUA_HANDBACK_EVIDENCE;
  try {
    db.pragma('journal_mode = WAL');
    applySchema(db, createLogger('PasswordMatrix'));
    applyAppGrantsSchema(db, createLogger('PasswordMatrix'));
    bindAppGrantDatabase(db, true);
    mintAppGrantStanding(app, 1_760_000_000_000, null, true);
    const grants = db.prepare('SELECT * FROM app_permission_grants');
    const before = grants.all();
    expect(before).toMatchObject([{ bundle_id: app.bundleId, cua_bundle_bound: 1, expires_at: null }]);
    expect(matchAppGrant(sessionId, app, undefined, 'cua-bundle-only')).toBe(true);
    db.pragma('wal_checkpoint(TRUNCATE)'); // Keep schema pages in the DB and approval writes in the WAL.
    const ledger = new PermissionDecisionRepository(db);
    const forbidden = vi.fn((): never => { throw new Error('Unexpected input dispatch'); });
    setToolLedgerSink({
      appendPermissionDecision: row => ledger.append(row),
      appendToolExecutionBegin: forbidden,
      appendToolExecutionComplete: forbidden,
    });
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    const client = getMCPClient();
    vi.spyOn(client, 'getToolDefinitions').mockReturnValue([{
      name: toolName, description: tool, inputSchema: { type: 'object', properties: {}, required: [] },
      outputSchema: { type: 'string' }, requiresPermission: true, permissionLevel: 'execute', readOnly: false,
    }]);
    const calls = vi.spyOn(client, 'callTool').mockImplementation(async (toolCallId, _server, action) => {
      if (action !== 'list_apps') return forbidden();
      return {
        toolCallId, success: true, output: `- ${app.name} (pid ${args.pid}) [${app.bundleId}]`,
        metadata: { mcpStructuredContent: { apps: [{ pid: args.pid, name: app.name, bundle_id: app.bundleId }] } },
      };
    });
    const dispatch = vi.spyOn(getToolResolver(), 'execute').mockImplementation(forbidden);
    recordCuaResult('get_window_state', args, text);
    getPermissionModeManager().markUnattendedSession(sessionId);
    const events: { type: string; data: PermissionRequest }[] = [];
    const island = new OrchestratorPermissionIsland({
      getSettings: () => DEFAULT_SETTINGS,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'async_agent',
      hasApprovalUi: () => true,
      onEvent: event => {
        if (event.type === 'permission_request') events.push(structuredClone(event) as typeof events[number]);
      },
      injectedPendingApprovalRepo: new PendingApprovalRepository(db),
    });
    const executor = new ToolExecutor({
      workingDirectory: dir, requestPermission: request => island.requestPermission(request),
    });
    function inspect(stage: string) {
      expect(dispatch).not.toHaveBeenCalled();
      expect(forbidden).not.toHaveBeenCalled();
      expect(grants.all()).toEqual(before);
      const pending = db.prepare<[], { payload_json: string }>('SELECT * FROM pending_approvals').all();
      const decisions = db.prepare<[], { trace_json: string | null }>('SELECT * FROM permission_decisions').all();
      const decoded = {
        pending: pending.map(row => ({ ...row, payload: JSON.parse(row.payload_json) })),
        decisions: decisions.map(row => ({ ...row, trace: JSON.parse(row.trace_json ?? 'null') })),
      };
      checkRedaction(JSON.stringify({ events, decoded }));
      for (const file of [path, path + '-wal']) {
        expect(existsSync(file)).toBe(true);
        const bytes = readFileSync(file);
        expect(bytes.includes(Buffer.from('☃'))).toBe(false);
        checkRedaction(bytes.toString());
        if (out) copyFileSync(file, join(out, sessionId + '-' + stage + '.sqlite' + file.slice(path.length)));
      }
      return decoded;
    }
    const execution = executor.execute(toolName, { ...target, ...input }, { sessionId, currentToolCallId: sessionId });
    try {
      await vi.waitFor(() => expect(events).toHaveLength(1));
      const event = events[0];
      const request = event.data;
      expect(request).toMatchObject({
        sessionId, tool: toolName, forceConfirm: true, reasonCode: PermissionRequestReason.SensitiveStepHandback,
        details: { sensitiveStep: { kind: 'password', elementLabel: label, appName: app.name } },
      });
      const expected = computeLedgerArgsSurvival(toolName, target).argsFingerprint;
      expect(request.argsFingerprint, 'fingerprint must exclude key/keys/modifiers').toBe(expected);
      expect(expected).not.toBe(computeLedgerArgsSurvival(toolName, { ...target, ...input }).argsFingerprint);
      const parked = inspect('parked');
      expect(parked.pending).toMatchObject([{ id: request.id, status: 'pending', payload: { argsFingerprint: expected, sensitiveStep: { kind: 'password' } } }]);
      expect(island.resolveParkedApproval(request.id, 'allow')).toBe(true);
      const result = await execution;
      expect(result).toMatchObject({ success: true, metadata: { executionStarted: false } });
      expect(calls.mock.calls.map(call => call[2])).toEqual(['list_apps']);
      const resolved = inspect('resolved');
      expect(resolved.pending).toMatchObject([{ id: request.id, status: 'approved', payload: { argsFingerprint: expected } }]);
      expect(resolved.decisions).toMatchObject([{ session_id: sessionId, tool_name: toolName, reason: 'sensitive_step_handback:done_by_user' }]);
      if (out) writeFileSync(join(out, sessionId + '.json'), JSON.stringify({
        text, event, parked, resolved, target, expected, grants: grants.all(), dispatches: dispatch.mock.calls.length,
      }, null, 2));
      return request;
    } finally {
      island.drainPendingPermissions();
      await execution;
    }
  } finally {
    setToolLedgerSink(previous);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetPermissionModeManager();
    resetDecisionHistory();
    resetCuaNarrationCacheForTest();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
