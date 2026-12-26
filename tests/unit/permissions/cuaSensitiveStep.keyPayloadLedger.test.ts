import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

const dbState = vi.hoisted(() => ({
  db: null as Database.Database | null,
  session: null as { id: string; origin: { kind: 'manual' } } | null,
  recentMessages: [] as Array<{ id: string; role: 'user'; content: string; timestamp: number }>,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => dbState.db,
    getSession: (id: string) => (dbState.session?.id === id ? dbState.session : null),
    getRecentMessages: (id: string) => (dbState.session?.id === id ? dbState.recentMessages : []),
  }),
}));

vi.unmock('better-sqlite3');

import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import { recordCuaResult, resetCuaNarrationCacheForTest } from '../../../src/host/mcp/cuaNarration';
import { getMCPClient } from '../../../src/host/mcp/mcpClient';
import { bindAppGrantDatabase } from '../../../src/host/permissions/appGrantStore';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { resetDecisionHistory } from '../../../src/host/security/decisionHistory';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applyAppGrantsSchema } from '../../../src/host/services/core/database/schemaAppGrants';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { PermissionDecisionRepository } from '../../../src/host/services/core/repositories/PermissionDecisionRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { getToolLedgerSink, setToolLedgerSink } from '../../../src/host/tools/toolLedgerSink';
import type { ToolApprovalPayload } from '../../../src/shared/contract/pendingApproval';
import { PermissionRequestReason, type PermissionRequest } from '../../../src/shared/contract/permission';

const APP = { name: 'Check-In Portal', bundleId: 'test.checkin.portal' };
const PID = 4321;
const WINDOW_ID = 7;
const TARGET = { pid: PID, window_id: WINDOW_ID } as const;
const PRESS_KEY_TOOL = 'mcp__cua-driver__press_key';
const SOURCE_MESSAGE_ID = 'msg-user-checkin-signin';
const USER_QUOTE = 'Please sign in to the check-in window for me';
const PASSWORD_WINDOW_STATE = [
  `window_id=${WINDOW_ID} pid=${PID} elements=2`,
  '',
  '- [0] AXWindow "Check-In Portal"',
  '  - [3] AXSecureTextField "Password"',
].join('\n');

const FORBIDDEN_FIELDS = new Set(['key', 'keys', 'modifiers']);
const FORBIDDEN_VALUES = new Set(['q', 'v', 'cmd']);
const RAW_FORBIDDEN_PATTERN = /"(?:keys?|modifiers)"\s*:|"(?:q|v|cmd)"/;

interface PendingApprovalDbRow {
  id: string;
  kind: string;
  status: string;
  payload_json: string;
  submitted_at: number;
  resolved_at: number | null;
  feedback: string | null;
}

interface PermissionDecisionDbRow {
  id: number;
  session_id: string | null;
  tool_name: string;
  summary: string;
  final_outcome: string;
  history_outcome: string;
  reason: string;
  trace_json: string | null;
  policy_hash: string | null;
}

function assertNoKeyLeakInRaw(raw: string, label: string): void {
  expect(raw, `${label} must not contain key/keys/modifiers fields or "q"/"v"/"cmd" JSON strings`).not.toMatch(
    RAW_FORBIDDEN_PATTERN,
  );
}

function assertNoKeyLeakInParsed(value: unknown, path: string): void {
  if (typeof value === 'string') {
    expect(FORBIDDEN_VALUES.has(value), `${path} leaked forbidden string value "${value}"`).toBe(false);
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item, idx) => assertNoKeyLeakInParsed(item, `${path}[${idx}]`));
    return;
  }
  for (const [prop, child] of Object.entries(value as Record<string, unknown>)) {
    expect(FORBIDDEN_FIELDS.has(prop), `${path} leaked forbidden property "${prop}"`).toBe(false);
    assertNoKeyLeakInParsed(child, `${path}.${prop}`);
  }
}

const PARAMETER_SETS = [
  {
    paramName: 'ascii-q',
    input: { key: 'q' } as Record<string, unknown>,
    leakedCanonicalJson: `{"key":"q","pid":${PID},"window_id":${WINDOW_ID}}`,
  },
  {
    paramName: 'cmd-paste',
    input: { key: 'v', modifiers: ['cmd'] } as Record<string, unknown>,
    leakedCanonicalJson: `{"key":"v","modifiers":["cmd"],"pid":${PID},"window_id":${WINDOW_ID}}`,
  },
] as const;

const RESOLUTIONS = [
  {
    resolutionName: 'allow',
    response: 'allow' as const,
    expectedPendingStatus: 'approved',
    expectedDecisionReason: 'sensitive_step_handback:done_by_user',
    expectedFinalOutcome: 'allow',
    expectedOutputPrefix: 'SENSITIVE_STEP_DONE_BY_USER',
  },
  {
    resolutionName: 'deny',
    response: 'deny' as const,
    expectedPendingStatus: 'rejected',
    expectedDecisionReason: 'sensitive_step_handback:skipped',
    expectedFinalOutcome: 'deny',
    expectedOutputPrefix: 'SENSITIVE_STEP_SKIPPED_BY_USER',
  },
] as const;

const MATRIX = PARAMETER_SETS.flatMap((paramSet) =>
  RESOLUTIONS.map((resolution) => ({ ...paramSet, ...resolution })),
);

describe('CUA password-window keypress/paste strips key payloads across event, fingerprint, and SQLite ledgers', () => {
  afterEach(() => {
    dbState.db = null;
    dbState.session = null;
    dbState.recentMessages = [];
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetPermissionModeManager();
    resetDecisionHistory();
    resetCuaNarrationCacheForTest();
  });

  it.each(MATRIX)(
    '$paramName resolved via $resolutionName leaves no key/modifiers in event, fingerprint, pending_approvals, or permission_decisions',
    async ({
      paramName,
      input,
      leakedCanonicalJson,
      resolutionName,
      response,
      expectedPendingStatus,
      expectedDecisionReason,
      expectedFinalOutcome,
      expectedOutputPrefix,
    }) => {
      const dir = mkdtempSync(join(tmpdir(), 'cua-key-payload-ledger-'));
      const dbPath = join(dir, 'approval.sqlite');
      const db = new Database(dbPath);
      const previousSink = getToolLedgerSink();
      const evidenceOutDir = process.env.CUA_KEY_PAYLOAD_EVIDENCE;

      try {
        db.pragma('journal_mode = WAL');
        const logger = createLogger('CuaKeyPayloadLedgerTest');
        applySchema(db, logger);
        applyAppGrantsSchema(db, logger);
        bindAppGrantDatabase(db, true);
        db.pragma('wal_checkpoint(TRUNCATE)');

        const sessionId = `password-handback-${paramName}-${resolutionName}`;
        const toolCallId = `call-${paramName}-${resolutionName}`;
        dbState.db = db;
        dbState.session = { id: sessionId, origin: { kind: 'manual' } };
        dbState.recentMessages = [
          {
            id: SOURCE_MESSAGE_ID,
            role: 'user',
            content: USER_QUOTE,
            timestamp: 1_760_000_000_000,
          },
        ];

        const grantsStmt = db.prepare('SELECT * FROM app_permission_grants');
        expect(grantsStmt.all()).toEqual([]);

        const ledgerRepo = new PermissionDecisionRepository(db);
        const unexpectedExecutionLedger = vi.fn((): never => {
          throw new Error('Unexpected tool execution ledger write on password hand-back');
        });
        setToolLedgerSink({
          appendPermissionDecision: (row) => ledgerRepo.append(row),
          appendToolExecutionBegin: unexpectedExecutionLedger,
          appendToolExecutionComplete: unexpectedExecutionLedger,
        });

        vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
        const client = getMCPClient();
        vi.spyOn(client, 'getToolDefinitions').mockReturnValue([
          {
            name: PRESS_KEY_TOOL,
            description: 'press_key',
            inputSchema: { type: 'object', properties: {}, required: [] },
            outputSchema: { type: 'string' },
            requiresPermission: true,
            permissionLevel: 'execute',
            readOnly: false,
          },
        ]);

        const pressKeyDriverSpy = vi.fn((): never => {
          throw new Error('press_key driver must never be invoked during password hand-back');
        });
        const mcpCallSpy = vi.spyOn(client, 'callTool').mockImplementation(async (callId, _server, action) => {
          if (action === 'press_key') return pressKeyDriverSpy();
          if (action !== 'list_apps') {
            throw new Error(`Unexpected MCP driver action: ${action}`);
          }
          return {
            toolCallId: callId,
            success: true,
            output: `- ${APP.name} (pid ${PID}) [${APP.bundleId}]`,
            metadata: {
              mcpStructuredContent: {
                apps: [{ pid: PID, name: APP.name, bundle_id: APP.bundleId }],
              },
            },
          };
        });
        const dispatchSpy = vi.spyOn(getToolResolver(), 'execute').mockImplementation(pressKeyDriverSpy);

        recordCuaResult('get_window_state', TARGET, PASSWORD_WINDOW_STATE);
        getPermissionModeManager().markUnattendedSession(sessionId);

        const events: Array<{ type: string; data: PermissionRequest }> = [];
        const island = new OrchestratorPermissionIsland({
          getSettings: () => DEFAULT_SETTINGS,
          isDevModeAutoApproveEnabled: () => false,
          getExecutionTopology: () => 'async_agent',
          hasApprovalUi: () => true,
          onEvent: (event) => {
            if (event.type === 'permission_request') {
              events.push(structuredClone(event) as { type: string; data: PermissionRequest });
            }
          },
          injectedPendingApprovalRepo: new PendingApprovalRepository(db),
        });

        const executor = new ToolExecutor({
          workingDirectory: dir,
          requestPermission: (request) => island.requestPermission(request),
        });

        const callParams: Record<string, unknown> = { ...TARGET, ...input };
        expect('element_index' in callParams).toBe(false);

        const preHashStripped = `{"pid":${PID},"window_id":${WINDOW_ID}}`;
        const expectedFingerprint = createHash('sha256').update(preHashStripped).digest('hex');
        const leakedFingerprint = createHash('sha256').update(leakedCanonicalJson).digest('hex');
        expect(expectedFingerprint).not.toBe(leakedFingerprint);
        expect(computeLedgerArgsSurvival(PRESS_KEY_TOOL, callParams).argsFingerprint).toBe(leakedFingerprint);

        const pendingStmt = db.prepare<[], PendingApprovalDbRow>('SELECT * FROM pending_approvals');
        const decisionsStmt = db.prepare<[], PermissionDecisionDbRow>('SELECT * FROM permission_decisions');

        const execution = executor.execute(PRESS_KEY_TOOL, callParams, {
          sessionId,
          currentToolCallId: toolCallId,
          sourceMessageId: SOURCE_MESSAGE_ID,
        });

        try {
          await vi.waitFor(() => expect(events).toHaveLength(1));
          const event = events[0];
          const eventJson = JSON.stringify(event);
          const request = event.data;

          // Event shape, reasonCode, forceConfirm, quote, and redaction
          expect(request.forceConfirm).toBe(true);
          expect(request.reasonCode).toBe(PermissionRequestReason.SensitiveStepHandback);
          expect(request.reasonCode).toBe('sensitive_step_handback');
          expect(request.type).toBe('dangerous_command');
          expect(request.details.sensitiveStep).toMatchObject({
            kind: 'password',
            elementLabel: 'Password',
            appName: APP.name,
          });
          expect(request.details.userRequest).toEqual({
            text: USER_QUOTE,
            truncated: false,
          });
          expect(request.argsFingerprint).toBe(expectedFingerprint);
          expect(request.argsFingerprint).not.toBe(leakedFingerprint);
          assertNoKeyLeakInRaw(eventJson, 'permission_request event JSON');
          assertNoKeyLeakInParsed(JSON.parse(eventJson), 'event');

          // Parked SQLite row before resolution
          const parkedRows = pendingStmt.all();
          expect(parkedRows).toHaveLength(1);
          assertNoKeyLeakInRaw(parkedRows[0].payload_json, 'parked pending_approvals.payload_json');
          const parkedPayload = JSON.parse(parkedRows[0].payload_json) as ToolApprovalPayload;
          assertNoKeyLeakInParsed(parkedPayload, 'parkedPayload');
          expect(parkedRows[0].status).toBe('pending');
          expect(parkedPayload.type).toBe('dangerous_command');
          expect(parkedPayload.forceConfirm).toBe(true);
          expect(parkedPayload.sensitiveStep).toMatchObject({
            kind: 'password',
            elementLabel: 'Password',
            appName: APP.name,
          });
          expect(parkedPayload.argsFingerprint).toBe(expectedFingerprint);
          expect(parkedPayload.argsFingerprint).not.toBe(leakedFingerprint);
          expect(parkedPayload.userRequest?.text).toBe(USER_QUOTE);
          assertNoKeyLeakInRaw(JSON.stringify(parkedPayload.userRequest), 'parkedPayload.userRequest');
          expect(grantsStmt.all()).toEqual([]);
          expect(pressKeyDriverSpy).toHaveBeenCalledTimes(0);
          expect(dispatchSpy).toHaveBeenCalledTimes(0);

          // Resolve allow / deny
          expect(island.resolveParkedApproval(request.id, response)).toBe(true);
          const result = await execution;
          expect(result.success).toBe(true);
          expect(result.metadata).toMatchObject({
            executionStarted: false,
            code: 'SENSITIVE_STEP_HANDBACK',
          });
          expect(String(result.output).startsWith(expectedOutputPrefix)).toBe(true);

          // Driver never called for press_key; no app grant row added
          expect(pressKeyDriverSpy).toHaveBeenCalledTimes(0);
          expect(dispatchSpy).toHaveBeenCalledTimes(0);
          expect(unexpectedExecutionLedger).toHaveBeenCalledTimes(0);
          expect(mcpCallSpy.mock.calls.map(([, , action]) => action)).toEqual(['list_apps']);
          expect(grantsStmt.all()).toEqual([]);

          // Resolved pending_approvals row & permission_decisions row
          const resolvedPendingRows = pendingStmt.all();
          expect(resolvedPendingRows).toHaveLength(1);
          expect(resolvedPendingRows[0].status).toBe(expectedPendingStatus);
          assertNoKeyLeakInRaw(resolvedPendingRows[0].payload_json, 'resolved pending_approvals.payload_json');
          const resolvedPayload = JSON.parse(resolvedPendingRows[0].payload_json) as ToolApprovalPayload;
          assertNoKeyLeakInParsed(resolvedPayload, 'resolvedPayload');
          expect(resolvedPayload.argsFingerprint).toBe(expectedFingerprint);
          expect(resolvedPayload.sensitiveStep?.kind).toBe('password');
          expect(resolvedPayload.userRequest?.text).toBe(USER_QUOTE);

          const decisionRows = decisionsStmt.all();
          expect(decisionRows).toHaveLength(1);
          const decisionRow = decisionRows[0];
          expect(decisionRow.session_id).toBe(sessionId);
          expect(decisionRow.tool_name).toBe(PRESS_KEY_TOOL);
          expect(decisionRow.final_outcome).toBe(expectedFinalOutcome);
          expect(decisionRow.reason).toBe(expectedDecisionReason);

          assertNoKeyLeakInRaw(decisionRow.summary, 'permission_decisions.summary');
          assertNoKeyLeakInRaw(JSON.stringify(decisionRow.summary), 'JSON(permission_decisions.summary)');
          assertNoKeyLeakInRaw(decisionRow.reason, 'permission_decisions.reason');
          assertNoKeyLeakInRaw(JSON.stringify(decisionRow.reason), 'JSON(permission_decisions.reason)');
          expect(decisionRow.trace_json).not.toBeNull();
          assertNoKeyLeakInRaw(decisionRow.trace_json!, 'permission_decisions.trace_json');
          const parsedTrace = JSON.parse(decisionRow.trace_json!) as unknown;
          assertNoKeyLeakInParsed(parsedTrace, 'permission_decisions.trace');

          for (const sqliteFile of [dbPath, `${dbPath}-wal`]) {
            expect(existsSync(sqliteFile)).toBe(true);
            assertNoKeyLeakInRaw(readFileSync(sqliteFile).toString('utf8'), sqliteFile);
          }

          if (evidenceOutDir) {
            mkdirSync(evidenceOutDir, { recursive: true });
            writeFileSync(
              join(evidenceOutDir, `${paramName}-${resolutionName}.json`),
              JSON.stringify(
                {
                  preHashStripped,
                  expectedFingerprint,
                  leakedCanonicalJson,
                  leakedFingerprint,
                  event,
                  pending_approvals_row: {
                    ...resolvedPendingRows[0],
                    decoded_payload: resolvedPayload,
                  },
                  permission_decisions_row: {
                    ...decisionRow,
                    decoded_trace: parsedTrace,
                  },
                  app_permission_grants_rows: grantsStmt.all(),
                  pressKeySpyCallCount: pressKeyDriverSpy.mock.calls.length,
                },
                null,
                2,
              ),
            );
          }
        } finally {
          island.drainPendingPermissions();
          await execution;
        }
      } finally {
        setToolLedgerSink(previousSink);
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});
