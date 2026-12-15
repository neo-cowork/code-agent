import { passwordCases, runPasswordCase } from './passwordHandbackMatrix';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

vi.unmock('better-sqlite3');

const SHOP = { name: 'Shop', bundleId: 'com.example.shop' };
const SHOP_PID = 4321;
const SHOP_WINDOW_ID = 7;
const GRANTED_AT = 1_760_000_000_000;
const TYPED_TEXT = 'synthetic-password-integrity-marker';
const TYPE_TEXT = 'mcp__cua-driver__type_text';
const LOGIN_WINDOW = [
  `window_id=${SHOP_WINDOW_ID} pid=${SHOP_PID} size=430x222 elements=4`,
  '',
  '- [0] AXWindow "Shop login"',
  '  - [2] AXTextField "Email"',
  '  - [3] AXSecureTextField "Password"',
  '  - [7] AXButton "Sign in" [actions=[press]]',
].join('\n');

type ApprovalRow = { id: string; kind: string; status: string; payload_json: string };

describe('standing app grant integrity during a parked password hand-back', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetPermissionModeManager();
    resetDecisionHistory();
    resetCuaNarrationCacheForTest();
  });

  it.each([
    { variant: 'DONE', response: 'allow', status: 'approved', prefix: 'SENSITIVE_STEP_DONE_BY_USER' },
    { variant: 'SKIP', response: 'deny', status: 'rejected', prefix: 'SENSITIVE_STEP_SKIPPED_BY_USER' },
  ] as const)('$variant preserves the standing grant, parks a password approval, and never dispatches typing', async ({
    variant, response, status, prefix,
  }) => {
    const dir = mkdtempSync(join(tmpdir(), 'cua-grant-integrity-'));
    const dbPath = join(dir, 'grant-integrity.sqlite');
    const evidenceDir = process.env.KEEP_GRANT_INTEGRITY_DB;
    const db = new Database(dbPath);
    try {
      const logger = createLogger('CuaGrantIntegrityTest');
      applySchema(db, logger);
      applyAppGrantsSchema(db, logger);
      bindAppGrantDatabase(db, true);
      mintAppGrantStanding(SHOP, GRANTED_AT, null, true);

      const sessionId = `password-handback-${variant.toLowerCase()}`;
      const grants = db.prepare('SELECT * FROM app_permission_grants');
      const approval = db.prepare<[], ApprovalRow>('SELECT id, kind, status, payload_json FROM pending_approvals');
      const before = grants.all();
      expect(before).toEqual([{
        app_key: `bundle:${SHOP.bundleId}`,
        bundle_id: SHOP.bundleId,
        app_name: SHOP.name,
        granted_at: GRANTED_AT,
        expires_at: null,
        cua_bundle_bound: 1,
      }]);
      expect(matchAppGrant(sessionId, SHOP, undefined, 'cua-bundle-only')).toBe(true);
      if (evidenceDir) {
        mkdirSync(evidenceDir, { recursive: true });
        copyFileSync(dbPath, join(evidenceDir, `${variant}-before.sqlite`));
        writeFileSync(join(evidenceDir, 'LOGIN_WINDOW.txt'), LOGIN_WINDOW);
      }

      vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
      const client = getMCPClient();
      vi.spyOn(client, 'getToolDefinitions').mockReturnValue([{
        name: TYPE_TEXT,
        description: 'Type text into a desktop UI element',
        inputSchema: { type: 'object', properties: {}, required: [] },
        outputSchema: { type: 'string' },
        requiresPermission: true,
        permissionLevel: 'execute',
        readOnly: false,
      }]);
      const callDriver = vi.spyOn(client, 'callTool').mockImplementation(async (toolCallId, _server, toolName) =>
        toolName === 'list_apps'
          ? {
              toolCallId,
              success: true,
              output: `- ${SHOP.name} (pid ${SHOP_PID}) [${SHOP.bundleId}]`,
              metadata: { mcpStructuredContent: { apps: [{ pid: SHOP_PID, name: SHOP.name, bundle_id: SHOP.bundleId }] } },
            }
          : { toolCallId, success: false, output: '' });
      const dispatch = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, result: 'typed' });
      recordCuaResult('get_window_state', { pid: SHOP_PID, window_id: SHOP_WINDOW_ID }, LOGIN_WINDOW);
      getPermissionModeManager().markUnattendedSession(sessionId);
      const events: unknown[] = [];
      const island = new OrchestratorPermissionIsland({
        getSettings: () => DEFAULT_SETTINGS,
        isDevModeAutoApproveEnabled: () => false,
        getExecutionTopology: () => 'async_agent',
        hasApprovalUi: () => true,
        onEvent: (event) => events.push(event),
        injectedPendingApprovalRepo: new PendingApprovalRepository(db),
      });
      const executor = new ToolExecutor({
        workingDirectory: dir,
        requestPermission: (request) => island.requestPermission(request),
      });
      const execution = executor.execute(
        TYPE_TEXT,
        { pid: SHOP_PID, window_id: SHOP_WINDOW_ID, element_index: 3, text: TYPED_TEXT },
        {
          sessionId,
          currentToolCallId: 'type-password',
          emitEvent: (event, data) => events.push({ event, data }),
        },
      );

      try {
        const parked = await vi.waitFor(() => {
          const row = approval.get();
          expect(row, 'password hand-back must park in SQLite').toMatchObject({ kind: 'tool_approval', status: 'pending' });
          return row!;
        });
        expect(JSON.parse(parked.payload_json)).toMatchObject({
          sensitiveStep: { kind: 'password', elementLabel: 'Password', appName: SHOP.name },
        });
        expect(grants.all()).toEqual(before);
        expect(dispatch).not.toHaveBeenCalled();
        if (evidenceDir) copyFileSync(dbPath, join(evidenceDir, `${variant}-parked.sqlite`));

        expect(island.resolveParkedApproval(parked.id, response)).toBe(true);
        const result = await execution;
        expect(result.success).toBe(true);
        expect(result.metadata?.executionStarted).toBe(false);
        expect(String(result.output).startsWith(prefix)).toBe(true);
        expect(approval.all()).toEqual([{ ...parked, status }]);
        expect(grants.all()).toEqual(before);
        expect(dispatch).not.toHaveBeenCalled();
        expect(callDriver.mock.calls.map(([, , toolName]) => toolName)).toEqual(['list_apps']);
        expect(JSON.stringify(events)).not.toContain(TYPED_TEXT);
        expect(readFileSync(dbPath).includes(TYPED_TEXT)).toBe(false);

        if (evidenceDir) {
          copyFileSync(dbPath, join(evidenceDir, `${variant}-after.sqlite`));
          writeFileSync(join(evidenceDir, `${variant}-tool-output.txt`), String(result.output));
          process.stdout.write(`${variant}: ${String(result.output)}\n`);
          process.stdout.write(`${variant}: success=${result.success} executionStarted=${Number(result.metadata?.executionStarted)}\n`);
        }
      } finally {
        island.drainPendingPermissions();
        await execution;
      }
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it.each(passwordCases)('password fingerprint and ledger $state $name', async testCase => {
  await runPasswordCase(testCase);
});
