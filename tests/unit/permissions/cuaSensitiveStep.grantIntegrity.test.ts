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

import type { Message } from '../../../src/shared/contract/message';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';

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

  const address = 'shift-worker@example.test';
  const plain = LOGIN_WINDOW.replace('AXSecureTextField', 'AXTextField');
  const accountFile = {
    id: 'account', type: 'file', category: 'text', name: 'shop.txt', size: address.length, mimeType: 'text/plain',
  } as const;
  const task = 'log in to the shop app and read my next shift';
  const loginCases: {
    name: string;
    window: string;
    allowed: boolean;
    user?: string;
    search?: boolean;
    prior?: string;
    supplied?: Partial<Pick<Message, 'content' | 'metadata' | 'attachments' | 'isMeta' | 'source'>>;
    proposed?: string;
    tool?: 'type_text' | 'set_value' | 'type_text_chars';
  }[] = [
    { name: 'a secure missing', window: LOGIN_WINDOW, allowed: false },
    { name: 'b plain missing', window: plain, allowed: false },
    { name: 'c user provided', window: plain, allowed: true, user: address.toUpperCase() },
    { name: 'd ordinary search', window: plain.replace('Password', 'Notes').replace('Email', 'Search'), allowed: true, search: true },
    { name: 'set_value missing', window: plain.replace('Email', '手机号'), allowed: false, tool: 'set_value' },
    { name: 'chars missing', window: plain.replace('Email', 'User Name'), allowed: false, tool: 'type_text_chars' },
    { name: 'attached text', window: plain, allowed: true, supplied: {
      attachments: [{ ...accountFile, data: address.toUpperCase() }],
    } },
    { name: 'attached file content', window: plain, allowed: true, supplied: {
      attachments: [{ ...accountFile, category: 'folder' as const, files: [
        { path: 'shop.txt', size: address.length, content: address },
      ] }],
    } },
    { name: 'attachment paths and image data excluded', window: plain, allowed: false, supplied: {
      attachments: [
        { ...accountFile, name: address, path: address },
        { ...accountFile, id: 'photo', type: 'image' as const, category: 'image' as const, data: address },
      ],
    } },
    { name: 'member input supplied', window: plain, allowed: true, supplied: {
      isMeta: true, source: 'system' as const, content: address,
      metadata: { memberInput: { memberId: 'shop', memberName: 'Shop', mode: 'supplement' as const } },
    } },
    { name: 'loop body provided', window: plain, allowed: true, supplied: {
      isMeta: true, source: 'system' as const, content: task + ' ' + address + '\n\nGenerated directives',
      metadata: { loopUserPromptLength: (task + ' ' + address).length },
    } },
    { name: 'loop directives excluded', window: plain, allowed: false, supplied: {
      isMeta: true, source: 'system' as const, content: task + '\n\n' + address,
      metadata: { loopUserPromptLength: task.length },
    } },
    { name: 'system input excluded', window: plain, allowed: false, supplied: {
      isMeta: true, source: 'system' as const, content: address,
    } },
    { name: 'phone punctuation is not inferred', window: plain.replace('Email', 'Phone'), allowed: false,
      user: '555-0100', proposed: '5550100' },
    { name: 'relayed guess excluded', window: plain, allowed: false, supplied: {
      metadata: { relayedInput: { source: 'delegated-task' as const, taskId: 'delegate' } },
      content: address, attachments: [{ ...accountFile, data: address }],
    } },
    { name: 'delegation guess excluded', window: plain, allowed: false, supplied: {
      metadata: { delegationSource: { sessionId: 'other', title: 'Schedule' } },
      content: address, attachments: [{ ...accountFile, data: address }],
    } },
    ...(['cron', 'loop'] as const).map(automationType => ({
      name: 'user handoff ' + automationType, window: plain, allowed: true, supplied: {
        metadata: { automation: {
          automationId: 'schedule', automationType, event: 'stage_ready' as const,
          sourceSessionId: 'shop-login', handoffPrompt: task + ' ' + address, userAuthoredHandoff: true,
        } },
        content: task + ' ' + address,
      },
    })),
    { name: 'handoff appended guess excluded', window: plain, allowed: false, supplied: {
      metadata: { automation: {
        automationId: 'schedule', automationType: 'cron' as const, event: 'stage_ready' as const,
        sourceSessionId: 'shop-login', handoffPrompt: task, userAuthoredHandoff: true,
      } },
      content: task + ' ' + address,
    } },
    { name: 'automation handoff excluded', window: plain, allowed: false, supplied: {
      metadata: { automation: {
        automationId: 'schedule', automationType: 'loop' as const, event: 'stage_ready' as const,
        sourceSessionId: 'shop-login', handoffPrompt: address,
      } },
      content: address,
    } },
    { name: 'earlier tool output', window: plain, allowed: true, prior: address, tool: 'set_value' },
  ];
  it.each(loginCases)('login provenance $name', async ({ window, allowed, user, search, prior, supplied, proposed, tool = 'type_text' }) => {
    const db = new Database(':memory:');
    const sessionId = 'shop-login';
    const target = { pid: SHOP_PID, window_id: SHOP_WINDOW_ID };
    const events: unknown[] = [];
    const messages: Message[] = [
      { id: 'task', role: 'user', timestamp: 1, content: user ? task + ' ' + user : task, ...supplied },
      { id: 'window', role: 'tool', timestamp: 2, content: window },
      { id: 'guess', role: 'assistant', timestamp: 3, content: address },
    ];
    if (prior) messages.push({ id: 'lookup', role: 'tool', content: '', timestamp: 4,
      toolResults: [{ toolCallId: 'lookup', success: true, output: prior }] });
    vi.spyOn(getSessionManager(), 'getMessages').mockImplementation(async id => id === sessionId ? messages : []);
    applySchema(db, createLogger('LoginInputTest'));
    applyAppGrantsSchema(db, createLogger('LoginInputTest'));
    bindAppGrantDatabase(db, true);
    mintAppGrantStanding(SHOP, GRANTED_AT, null, true);
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    const client = getMCPClient();
    const tools = ['type_text', 'type_text_chars', 'set_value'];
    vi.spyOn(client, 'getToolDefinitions').mockReturnValue(tools.map(name => ({
      name: 'mcp__cua-driver__' + name, description: name,
      inputSchema: { type: 'object' as const, properties: {}, required: [] },
      outputSchema: { type: 'string' as const }, requiresPermission: true, permissionLevel: 'execute' as const, readOnly: false,
    })));
    vi.spyOn(client, 'callTool').mockImplementation(async (toolCallId, _server, name) => ({
      metadata: { mcpStructuredContent: { apps: [{ pid: SHOP_PID, name: SHOP.name, bundle_id: SHOP.bundleId }] } },
      toolCallId, success: name === 'list_apps', output: `- ${SHOP.name} (pid ${SHOP_PID}) [${SHOP.bundleId}]`,
    }));
    const dispatch = vi.spyOn(getToolResolver(), 'execute').mockResolvedValue({ success: true, result: 'typed' });
    recordCuaResult('get_window_state', target, window);
    getPermissionModeManager().markUnattendedSession(sessionId);
    const island = new OrchestratorPermissionIsland({
      getSettings: () => DEFAULT_SETTINGS,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'async_agent',
      hasApprovalUi: () => true,
      onEvent: event => events.push(event),
      injectedPendingApprovalRepo: new PendingApprovalRepository(db),
    });
    const requestPermission = vi.spyOn(island, 'requestPermission');
    const executor = new ToolExecutor({ workingDirectory: tmpdir(), requestPermission: request => island.requestPermission(request) });
    const approvals = db.prepare<[], ApprovalRow>('SELECT * FROM pending_approvals');
    try {
      if (!search) {
        const password = executor.execute(TYPE_TEXT, { ...target, element_index: 3, text: TYPED_TEXT },
          { sessionId, currentToolCallId: 'password' });
        const row = await vi.waitFor(() => {
          expect(approvals.get()).toMatchObject({ status: 'pending' });
          return approvals.get()!;
        });
        expect(island.resolveParkedApproval(row.id, 'deny')).toBe(true);
        const skipped = await password;
        expect(skipped.output).toContain('SENSITIVE_STEP_SKIPPED_BY_USER');
        messages.push({ id: 'skip', role: 'tool', timestamp: 5, content: String(skipped.output) });
      }
      const before = approvals.all();
      requestPermission.mockClear();
      const value = search ? 'winter boots' : proposed ?? ' ' + address + ' ';
      const args = { ...target, element_index: 2, ...(tool === 'set_value' ? { value } : { text: value }) };
      const name = 'mcp__cua-driver__' + tool;
      const result = await executor.execute(name, args, {
        sessionId, currentToolCallId: 'input', emitEvent: (event, data) => events.push({ event, data }),
      });
      expect(requestPermission).not.toHaveBeenCalled();
      expect(approvals.all()).toEqual(before);
      expect(dispatch).toHaveBeenCalledTimes(allowed ? 1 : 0);
      expect(result.success).toBe(allowed);
      if (allowed) {
        expect(dispatch.mock.calls[0].slice(0, 2)).toEqual([name, args]);
      } else {
        expect(result.metadata).toMatchObject({ executionStarted: false, code: 'CUA_INPUT_NOT_PROVIDED_BY_USER' });
        expect(result.error).toContain('login did not happen');
        expect(JSON.stringify({ result, events, before })).not.toContain(address);
        expect(JSON.stringify({ result, events, before })).not.toContain(value.trim());
      }
    } finally {
      island.drainPendingPermissions();
      db.close();
    }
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
