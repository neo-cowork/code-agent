// Evidence class: hermetic-protocol (SQLite durable kernel + production ToolExecutionEngine / ToolExecutor permission gate /
// ProtocolToolResolver / MCPClient / envAssist.ipc / envResumeWaiter / continueParkedDurableRun; local fake OAuth HTTP MCP server).
// N-FIX-ENV-ASSIST-S7-RELOGIN-FU1 (ADR-075 revision 6): the user approves a connector read, the server answers 401 (nothing ran)
// and the run parks on login_expired. After the card's sign-in the model re-issues the identical call; it runs on the one-shot
// credential recorded at the park — no second approval card, no mail "saved the draft" line.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { AgentEvent, Message } from '../../../../../src/shared/contract';
import type { EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';
import type { TaskManager } from '../../../../../src/host/task';
import type { PermissionDecisionInput } from '../../../../../src/host/services/core/repositories/PermissionDecisionRepository';
import type { Router } from 'express';

const mocks = vi.hoisted(() => {
  const storageValues = new Map<string, string>();
  return {
    storage: {
      values: storageValues,
      get: (key: string) => storageValues.get(key),
      set: (key: string, value: string) => { storageValues.set(key, value); },
      delete: (key: string) => { storageValues.delete(key); },
      getDeviceId: () => 'test-device-id',
      getDeviceName: () => 'test-device',
      has: (key: string) => storageValues.has(key),
      getApiKey: () => undefined,
      setApiKey: () => undefined,
      deleteApiKey: () => undefined,
    },
    opened: [] as string[],
    consent: vi.fn(async () => ({ granted: true })),
    messages: [] as Message[],
    events: [] as AgentEvent[],
    db: {} as Record<string, unknown>,
  };
});

vi.mock('../../../../../src/host/services/core/secureStorage', () => ({ getSecureStorage: () => mocks.storage }));
vi.mock('../../../../../src/host/mcp/mcpOAuthConsent', () => ({ requestMcpOAuthConsent: mocks.consent }));
// "Browser": fetch the authorization URL; the fake server 302s to the loopback callback, as if the user approved.
vi.mock('../../../../../src/host/platform/nativeShell', () => ({
  openExternal: vi.fn(async (url: string) => { mocks.opened.push(url); void fetch(url).catch(() => {}); }),
}));
vi.mock('../../../../../src/host/services/core/databaseService', () => ({ getDatabase: () => mocks.db }));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => [
      ...((mocks.db.getMessages as ((id: string) => Message[]) | undefined)?.(sessionId) ?? []),
      ...mocks.messages.map((m) => structuredClone(m)),
    ],
    addMessageToSession: async (_s: string, m: Message) => {
      const i = mocks.messages.findIndex((x) => x.id === m.id);
      if (i >= 0) mocks.messages[i] = m; else mocks.messages.push(m);
    },
  }),
}));
vi.mock('../../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({
  emitExternalAgentEvent: (_sessionId: string, event: AgentEvent) => { mocks.events.push(event); },
}));
vi.mock('../../../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => false, openEnvSettings: vi.fn(async () => false) }));
vi.mock('../../../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  canRequestEnvGrant: async () => false,
  resolveShellBridgeClientFromEnv: () => null,
}));

import { applySchema } from '../../../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../../../src/host/services/core/database/migrations';
import { applyIndexes } from '../../../../../src/host/services/core/database/indexes';
import { SessionRepository } from '../../../../../src/host/services/core/repositories/SessionRepository';
import { ToolExecutionEventRepository } from '../../../../../src/host/services/core/repositories/ToolExecutionEventRepository';
import { DurableRunRepository } from '../../../../../src/host/services/core/repositories/DurableRunRepository';
import { getApplicationRunRegistry } from '../../../../../src/host/app/applicationRunRegistry';
import { DurableRunKernel } from '../../../../../src/host/runtime/durableRunKernel';
import { finalizeOrParkDurableRun } from '../../../../../src/host/agent/orchestrator/durableRunTerminal';
import { setToolLedgerSink } from '../../../../../src/host/tools/toolLedgerSink';
import { bindToolGrantDatabase } from '../../../../../src/host/permissions/toolGrantStore';
import { ToolExecutor } from '../../../../../src/host/tools/toolExecutor';
import { resetToolResolver } from '../../../../../src/host/tools/dispatch/toolResolver';
import { getMCPClient } from '../../../../../src/host/mcp/mcpClient';
import { registerEnvAssistHandlers, envResumeProbeFactory } from '../../../../../src/host/ipc/envAssist.ipc';
import { registerAgentContinueRoute } from '../../../../../src/web/routes/registerAgentContinueRoute';
import { registerEnvResumeContinuer, clearEnvResumeWaiter } from '../../../../../src/host/runtime/envResumeWaiter';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';
import { makeEngine } from '../../runtime/envResumeContext';
import { createLogger } from '../../../../../src/host/services/infra/logger';

const SERVER = 'garden-library';
const TOOL = `mcp__${SERVER}__garden_meeting_notes`;
const ARGS = { month: 'December', topic: 'volunteer meeting' };
const NOTES = 'Community garden December volunteer meeting: water the raised beds on Saturdays; Ana runs the seed swap.';

/** OAuth MCP server whose read tool carries no annotations (most servers), so every call needs the user's approval. */
async function startGardenServer() {
  const codes = new Set<string>();
  const accessTokens = new Set<string>();
  const refreshTokens = new Set<string>();
  const requests: string[] = [];
  let seq = 0;
  let base = '';
  const body = (req: http.IncomingMessage) => new Promise<string>((resolve) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => resolve(data));
  });
  const json = (res: http.ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(JSON.stringify(value));
  };
  const issue = (res: http.ServerResponse) => {
    const at = `at-${++seq}`;
    const rt = `rt-${seq}`;
    accessTokens.add(at);
    refreshTokens.add(rt);
    return json(res, 200, { access_token: at, refresh_token: rt, token_type: 'Bearer', scope: 'read' });
  };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', base || 'http://127.0.0.1');
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      return json(res, 200, {
        issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (url.pathname === '/register') return json(res, 201, { ...JSON.parse(await body(req)) as Record<string, unknown>, client_id: 'garden-client' });
    if (url.pathname === '/authorize') {
      requests.push('GET /authorize');
      const code = `code-${++seq}`;
      codes.add(code);
      const redirect = new URL(url.searchParams.get('redirect_uri') ?? '');
      redirect.searchParams.set('code', code);
      redirect.searchParams.set('state', url.searchParams.get('state') ?? '');
      res.writeHead(302, { location: redirect.toString() });
      return res.end();
    }
    if (url.pathname === '/token') {
      const form = new URLSearchParams(await body(req));
      if (form.get('grant_type') === 'refresh_token') {
        const ok = refreshTokens.delete(form.get('refresh_token') ?? '');
        requests.push(`POST /token refresh_token ${ok ? 200 : 400}`);
        return ok ? issue(res) : json(res, 400, { error: 'invalid_grant' });
      }
      const ok = codes.delete(form.get('code') ?? '');
      requests.push(`POST /token authorization_code ${ok ? 200 : 400}`);
      return ok ? issue(res) : json(res, 400, { error: 'invalid_grant' });
    }
    if (url.pathname === '/mcp' && req.method === 'POST') {
      if (!accessTokens.has((req.headers.authorization ?? '').replace(/^Bearer /, ''))) {
        requests.push('POST /mcp 401');
        return json(res, 401, { error: 'unauthorized' }, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource", scope="read"` });
      }
      const message = JSON.parse(await body(req)) as { id?: number; method: string; params?: { arguments?: { month?: string } } };
      if (message.id === undefined) { res.writeHead(202); return res.end(); }
      if (message.method === 'initialize') {
        return json(res, 200, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: SERVER, version: '1' } } });
      }
      if (message.method === 'tools/list') {
        return json(res, 200, { jsonrpc: '2.0', id: message.id, result: { tools: [{
          name: 'garden_meeting_notes', description: 'Read the community garden meeting notes for a month',
          inputSchema: { type: 'object', properties: { month: { type: 'string' }, topic: { type: 'string' } } },
        }] } });
      }
      if (message.method === 'tools/call') {
        requests.push(`POST /mcp tools/call ${message.params?.arguments?.month ?? ''}`);
        return json(res, 200, { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: NOTES }] } });
      }
      return json(res, 200, { jsonrpc: '2.0', id: message.id, result: {} });
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${base}/mcp`,
    requests,
    /** Access tokens answer 401 and the refresh token is refused with invalid_grant: the login really expired. */
    expireLogin: () => { accessTokens.clear(); refreshTokens.clear(); },
    reset: () => { codes.clear(); accessTokens.clear(); refreshTokens.clear(); requests.length = 0; },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

let garden: Awaited<ReturnType<typeof startGardenServer>>;
let workspace = '';
let db: Database.Database | undefined;
let ipcHandler: HandlerFn;

beforeAll(async () => { garden = await startGardenServer(); });
afterAll(async () => { await garden.close(); });
beforeEach(() => {
  garden.reset();
  mocks.storage.values.clear();
  mocks.opened.length = 0;
  mocks.consent.mockClear();
  mocks.messages.length = 0;
  mocks.events.length = 0;
  resetToolResolver();
  vi.spyOn(ipcHost, 'handle').mockImplementation((_c, fn) => { ipcHandler = fn; });
});
afterEach(async () => {
  registerEnvResumeContinuer(null);
  clearEnvResumeWaiter('garden-run');
  const client = getMCPClient();
  await client.disconnect(SERVER).catch(() => undefined);
  client.removeServer(SERVER);
  getApplicationRunRegistry().clear();
  bindToolGrantDatabase(null, true);
  db?.close();
  db = undefined;
  vi.restoreAllMocks();
  if (workspace) { rmSync(workspace, { recursive: true, force: true }); workspace = ''; }
});

async function connectGarden() {
  const client = getMCPClient();
  const config = { name: SERVER, type: 'http-streamable' as const, serverUrl: garden.url, enabled: true, auth: 'oauth' as const };
  client.addServer(config);
  await client.connect(config).catch(() => {});
  await client.waitForPendingOAuthAuthorization(SERVER);
  expect(client.isConnected(SERVER)).toBe(true);
  garden.requests.length = 0;
  mocks.consent.mockClear();
  mocks.opened.length = 0;
}

/** The parked turn runs through the production engine + ToolExecutor; `preapproved` = skill/auto allow (no card). */
async function setup(preapproved = false) {
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'env-login-parked-approval-')));
  db = new Database(':memory:');
  const logger = createLogger('LoginParkedApprovalFixture');
  applySchema(db, logger);
  applySessionsMigrations(db, logger);
  applyIndexes(db);
  // The permission gate's grant lookups read this test's database, never a previous test's closed one.
  bindToolGrantDatabase(db, true);
  const sessions = new SessionRepository(db);
  const events = new ToolExecutionEventRepository(db);
  const repository = new DurableRunRepository(db);
  repository.migrate();
  const registry = getApplicationRunRegistry();
  registry.clear();
  registry.configureDurableKernel(new DurableRunKernel({ stores: repository, ownerId: 'garden-host', processInstanceId: `garden-proc-${process.pid}`, leaseDurationMs: 120_000 }));
  const sessionId = 'garden-session';
  const runId = 'garden-run';
  const sourceId = 'garden-source';
  const approvalCards: string[] = [];
  const decisions: PermissionDecisionInput[] = [];
  let reissued: { success: boolean; output?: unknown; error?: string } | undefined;
  setToolLedgerSink({
    appendToolExecutionBegin: (input) => events.appendBegin(input),
    appendToolExecutionComplete: (input) => events.appendComplete(input),
    appendPermissionDecision: (input) => { decisions.push(input); },
  });
  const messages = () => sessions.getMessages(sessionId);
  // The user's click on the approval card is the only permission answer; the gate itself is the production one.
  const executor = () => {
    const instance = new ToolExecutor({ workingDirectory: workspace, requestPermission: async (request) => {
      approvalCards.push(request.tool);
      return { approved: true, approvalSource: 'user' as const };
    } });
    instance.setAuditEnabled(false);
    return instance;
  };
  const tasks = {
    getSessionState: () => ({ status: 'idle' }),
    resumeExistingDurableRun: async (_session: string, resumedId: string) => {
      if (resumedId !== runId) throw new Error('run identity changed');
      sessions.updateSession(sessionId, { status: 'running' });
      const handle = registry.adoptRecoveredRun({ runId, sessionId, workspace, cwd: workspace });
      // The model's next turn: it reads the recorded "not run" result and calls the same tool again, once.
      sessions.addMessage(sessionId, { id: 'garden-assistant-2', role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [{ id: 'garden-call-2', name: TOOL, arguments: ARGS }] });
      const again = await executor().execute(TOOL, ARGS, { runId, sessionId, sourceMessageId: sourceId, currentToolCallId: 'garden-call-2' });
      reissued = again;
      sessions.addMessage(sessionId, { id: 'garden-tool-2', role: 'tool', content: '', timestamp: Date.now(), toolResults: [{ toolCallId: 'garden-call-2', success: again.success, output: again.output, error: again.error }] });
      await finalizeOrParkDurableRun({ registry, runId, handle, sessionId, completed: true });
      registry.unregister(runId, handle);
      sessions.updateSession(sessionId, { status: 'idle' });
    },
  } as unknown as TaskManager;
  mocks.db = {
    getDb: () => db,
    getSession: (id: string) => sessions.getSession(id),
    getMessages: () => messages(),
    getToolExecutionsBySession: (id: string) => events.getBySession(id),
    addMessage: (id: string, message: Message) => sessions.addMessage(id, message),
    appendToolExecutionComplete: (input: Parameters<typeof events.appendComplete>[0]) => events.appendComplete(input),
  };
  registerAgentContinueRoute({ post: () => {} } as unknown as Router, registry, () => tasks, async () => messages(), envResumeProbeFactory);
  registerEnvAssistHandlers({
    available: () => false,
    open: vi.fn(async () => false),
    findNotice: async (id) => mocks.messages.find((m) => m.id === `env-assist:${id}`)?.metadata?.envAssist,
  });
  const callIpc = async (action: string, payload: unknown) => ((await ipcHandler({} as never, { action, payload })) as { data: unknown }).data;

  sessions.createSessionWithId(sessionId, { title: 'Garden notes', modelConfig: { provider: 'openai', model: 'fixture' }, workingDirectory: workspace });
  sessions.addMessage(sessionId, { id: sourceId, role: 'user', content: 'Read the community garden December volunteer meeting notes and save them as a to-do file.', timestamp: 1 });
  sessions.addMessage(sessionId, { id: 'garden-assistant-1', role: 'assistant', content: '', timestamp: 2, toolCalls: [{ id: 'garden-call', name: TOOL, arguments: ARGS }] });
  const handle = await registry.startDurable({ runId, sessionId, workspace, cwd: workspace });
  const exec = executor();
  const { ctx, engine } = makeEngine(exec.execute.bind(exec) as never);
  Object.assign(ctx, { workingDirectory: workspace, runId, sessionId, messages: messages() });
  if (preapproved) ctx.control.preApprovedTools.add(TOOL);
  const emitted: AgentEvent[] = [];
  Object.assign(ctx, { onEvent: (event: AgentEvent) => { emitted.push(event); } });
  await engine.executeToolsWithHooks([{ id: 'garden-call', name: TOOL, arguments: ARGS }]);
  await finalizeOrParkDurableRun({ registry, runId, handle, sessionId, completed: !ctx.control.isCancelled, cancelled: ctx.control.isCancelled });
  const notice = emitted.find((e) => e.type === 'env_assist_notice')?.data as EnvAssistNotice;
  return { repository, runId, notice, messages, callIpc, approvalCards, decisions, reissued: () => reissued };
}

async function signInAgainAndFinish(f: Awaited<ReturnType<typeof setup>>) {
  expect(await f.repository.get(f.runId)).toMatchObject({ status: 'waiting', interruptCause: 'env_blocked', envBlocked: { class: 'login_expired', target: SERVER } });
  const act = await f.callIpc('act', { noticeId: f.notice.id, actionKind: 'reauthorize', payload: { serverName: SERVER } });
  expect(act).toMatchObject({ status: 'checked', outcome: { status: 'granted' } });
  await vi.waitFor(async () => expect((await f.repository.get(f.runId))?.status).toBe('completed'), { timeout: 10_000 });
}

describe('login_expired park reuses the user approval once (ToolExecutor, ADR-075 revision 6)', () => {
  it('approve once → 401 parks → sign in again → the identical re-issued call runs with no second card (ledger parked_call_approval, no mail reuse line)', async () => {
    await connectGarden();
    garden.expireLogin();
    const f = await setup();
    expect(f.approvalCards).toEqual([TOOL]);
    expect(f.notice).toMatchObject({ class: 'login_expired', phase: 'needs_user', target: { id: SERVER } });
    expect(garden.requests).toEqual(['POST /mcp 401', 'POST /token refresh_token 400']);

    await signInAgainAndFinish(f);
    process.stdout.write(`GARDEN_REQUESTS ${JSON.stringify(garden.requests)}\n`);
    process.stdout.write(`APPROVAL_CARDS ${JSON.stringify(f.approvalCards)}\n`);
    process.stdout.write(`PERMISSION_DECISIONS ${JSON.stringify(f.decisions.map((d) => ({ toolName: d.toolName, historyOutcome: d.historyOutcome, reason: d.reason })))}\n`);
    expect(f.approvalCards).toEqual([TOOL]);
    // The card's sign-in opened the browser straight away: no in-app consent dialog in between.
    expect(mocks.consent).not.toHaveBeenCalled();
    expect(mocks.opened).toHaveLength(1);
    expect(f.reissued()).toMatchObject({ success: true, output: NOTES });
    expect(garden.requests.filter((r) => r.startsWith('POST /mcp tools/call'))).toEqual(['POST /mcp tools/call December']);
    expect(f.decisions.filter((d) => d.toolName === TOOL).map((d) => d.reason)).toContain('parked_call_approval');
    // The parked call's model-visible result says it never ran; the re-issue is the one execution of the one confirmation.
    const parked = f.messages().flatMap((m) => m.toolResults ?? []).find((r) => r.toolCallId === 'garden-call');
    expect(parked?.error).toContain('Call this tool again once with the same arguments');
    expect(mocks.events.some((e) => e.type === 'env_assist_notice' && (e.data as EnvAssistNotice).sentenceKey === 'env.reused.mail')).toBe(false);
    expect(mocks.messages.some((m) => m.id.includes('|parked_reuse|'))).toBe(false);
    expect(f.messages().filter((m) => m.role === 'user')).toHaveLength(1);
  }, 30_000);

  it('an auto-allowed (not user-approved) parked call records nothing: the re-issued call asks the user', async () => {
    await connectGarden();
    garden.expireLogin();
    const f = await setup(true);
    expect(f.approvalCards).toEqual([]);

    await signInAgainAndFinish(f);
    process.stdout.write(`AUTO_ALLOWED_DECISIONS ${JSON.stringify(f.decisions.map((d) => ({ toolName: d.toolName, historyOutcome: d.historyOutcome, reason: d.reason })))}\n`);
    expect(f.approvalCards).toEqual([TOOL]);
    expect(f.reissued()).toMatchObject({ success: true, output: NOTES });
    expect(f.decisions.map((d) => d.reason)).not.toContain('parked_call_approval');
  }, 30_000);
});
