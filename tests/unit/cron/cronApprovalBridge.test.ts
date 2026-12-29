import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { approvalParkEvents } from '../../../src/host/agent/approvalParkEvents';
import { ApprovalFeishuRelay } from '../../../src/host/channels/feishu/approvalFeishuRelay';
import { getHostUiLocale } from '../../../src/host/config/hostUiLocale';
import { CronCloudRuntime } from '../../../src/host/cron/cronCloudRuntime';
import type { CronApiHookEvent, CronApprovalFrame } from '../../../src/host/cron/cronApiClient';
import { registerAgentHandlers } from '../../../src/host/ipc/agent.ipc';
import { CompanionApprovalService } from '../../../src/host/services/companion/CompanionApprovalService';
import { CompanionGateway } from '../../../src/host/services/companion/CompanionGateway';
import { bindCompanionApprovalListener } from '../../../src/host/services/companion/companionDecisionSink';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { createLogger } from '../../../src/host/services/infra/logger';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { SessionAutomationService } from '../../../src/host/services/sessionAutomation/sessionAutomationService';
import { CLOUD_CRON_APPROVAL_RETRY } from '../../../src/shared/constants/cronErrors';
import type { CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';
import type { IPCResponse } from '../../../src/shared/ipc';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { toolUserLabel } from '../../../src/shared/utils/toolUserLabel';
import { installPermissionResponseHandler } from '../../../src/web/webPermissionResponseHandler';

vi.unmock('better-sqlite3');
const mocks = vi.hoisted(() => ({
  repo: null as PendingApprovalRepository | null,
  getSession: vi.fn((id: string) => id === 'source' ? {
    title: 'Team handoff',
    origin: { kind: 'channel', metadata: { channelType: 'feishu', accountId: 'account', chatId: 'chat' } },
  } : undefined),
  getOrchestrator: vi.fn(),
  sendCard: vi.fn(async (_chat: string, _text: string, _buttons: Array<{ text: string; value: string }>) =>
    ({ success: true, messageId: randomUUID() })),
  updateCard: vi.fn(async (_id: string, _text: string) => ({ success: true })),
  channelManager: null as EventEmitter | null,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getPendingApprovalRepo: () => mocks.repo, getSession: mocks.getSession }),
}));
vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({ getSession: mocks.getSession }),
}));
vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({ getOrchestrator: mocks.getOrchestrator }),
}));
vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => Object.assign(mocks.channelManager!, {
    getActiveChannel: () => ({ sendCard: mocks.sendCard, updateCard: mocks.updateCard }),
    getAccount: () => ({ config: { type: 'feishu', inboundAllowlist: ['paired-user'] } }),
  }),
}));

const lifetime = 30_000;
const jobId = 'remote-schedule';
const daemonToken = 'synthetic-cron-credential';
const frame = (approvalId: string, overrides: Partial<CronApprovalFrame> = {}): CronApprovalFrame => ({
  jobId, approvalId, runId: randomUUID(), tool: 'exec', riskClass: 'external',
  parkedAt: Date.now(), nonce: `fixture-nonce-${approvalId}`, expiresAt: Date.now() + lifetime, ...overrides,
});
const wire = (type: string, body: unknown) => `event: ${type}\ndata: ${JSON.stringify(body)}\n\n`;
const approvalWire = (body: unknown) => wire('cron_approval', body);
const counts = (requests: string[]) => Object.fromEntries([...new Set(requests)]
  .map((request) => [request, requests.filter((value) => value === request).length]));

type Invoke = (event: unknown, ...args: unknown[]) => Promise<IPCResponse>;
const logger = { info: vi.fn(), warn: vi.fn() };

describe('cloud cron approval over HTTP SSE', () => {
  let db: InstanceType<typeof Database>;
  let repo: PendingApprovalRepository;
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  let runtime: CronCloudRuntime;
  let executed: CronJobExecution[];
  let completed: ReturnType<typeof vi.fn>;
  let hooks: CronApiHookEvent[];
  let web: Invoke;
  let inbox: SessionAutomationService;
  const parked = vi.fn();
  const resolved = vi.fn();

  async function openFixture() {
    const requests: string[] = [];
    const posts: Array<Record<string, unknown>> = [];
    const allowed = new Map<string, CronApprovalFrame>();
    let stream: ServerResponse | undefined;
    let failNext = false;
    let release: (() => void) | undefined;
    let hold = false;
    const server = createServer(async (request, response) => {
      const path = request.url ?? '';
      requests.push(`${request.method} ${path}`);
      if (request.headers.authorization !== `Bearer ${daemonToken}`) {
        response.writeHead(401).end();
        return;
      }
      if (path === '/api/cron/events') {
        stream = response;
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.write(': fixture connected\n\n');
        return;
      }
      if (path === '/api/cron/runs?scope=all') {
        response.end(JSON.stringify({ ok: true, result: [{ jobId, action: 'finished', ts: 100, status: 'ok' }] }));
        return;
      }
      if (path === '/api/cron/approval' && request.method === 'POST') {
        let raw = '';
        for await (const chunk of request) raw += String(chunk);
        const body = JSON.parse(raw) as Record<string, unknown>;
        posts.push(body);
        const source = allowed.get(String(body.approvalId));
        const valid = source?.runId === body.runId && source?.nonce === body.nonce
          && Number(source?.expiresAt) > Date.now();
        if (hold) await new Promise<void>((resolve) => { release = resolve; });
        if (failNext || !valid) {
          failNext = false;
          response.writeHead(503).end(JSON.stringify({ ok: false, detail: raw }));
        } else {
          response.end(JSON.stringify({ ok: true }));
        }
        return;
      }
      response.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      requests, posts,
      send: async (text: string, ...frames: CronApprovalFrame[]) => {
        await vi.waitFor(() => expect(stream).toBeDefined());
        frames.forEach((value) => allowed.set(value.approvalId, value));
        stream!.write(text);
      },
      failNext: () => { failNext = true; },
      hold: () => { hold = true; },
      release: () => { hold = false; release?.(); },
      close: async () => {
        release?.();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      },
    };
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    db = new Database(':memory:');
    applySchema(db, createLogger('CronApprovalFixture'));
    repo = mocks.repo = new PendingApprovalRepository(db);
    mocks.channelManager = new EventEmitter();
    approvalParkEvents.on('parked', parked);
    approvalParkEvents.on('resolved', resolved);
    fixture = await openFixture();
    executed = [];
    completed = vi.fn(async () => {});
    hooks = [];
    const definition: CronJobDefinition = {
      id: 'local-schedule', name: 'Daily handoff summary', runsOn: 'cloud', enabled: true,
      scheduleType: 'cron', schedule: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'agent', agentType: 'default', prompt: 'Summarize the daily handoff notes.' },
      createdAt: 1, updatedAt: 1,
    };
    const scoped = { ...definition, id: 'scoped-schedule', metadata: { sourceSessionId: 'source' } };
    runtime = new CronCloudRuntime(() => ({ baseUrl: fixture.baseUrl, token: daemonToken }), {
      getJobs: () => [{ definition, cloudJobId: jobId }, { definition: scoped, cloudJobId: 'scoped' }],
      persistJob: async () => {},
      persistExecution: async (execution) => { executed.push(execution); },
      loadExecutionStatus: () => undefined,
      onCompleted: async (def, execution, manualCloudRun, summary) => {
        await completed(def, execution, manualCloudRun, summary);
      },
      unavailableMessage: () => 'Schedule unavailable',
    });
    inbox = new SessionAutomationService();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    installPermissionResponseHandler({ handlers, pendingDevPermissions: new Map(), getCurrentSessionId: () => 'unrelated', logger });
    web = handlers.get(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE) as Invoke;
    runtime.start((hook) => { hooks.push(hook); });
  });

  afterEach(async () => {
    runtime.stop();
    approvalParkEvents.removeAllListeners();
    bindCompanionApprovalListener(null);
    await fixture.close();
    db.close();
  });

  async function pendingFor(approval: CronApprovalFrame) {
    const find = () => repo.listByKindAndStatus('cloud_cron_approval', 'pending')
      .find((row) => (JSON.parse(row.payloadJson) as { runId: string }).runId === approval.runId);
    await vi.waitFor(() => expect(find(), 'connectOnce must park the SSE approval in pending_approvals').toBeDefined(),
      { timeout: 2500 });
    return find()!;
  }

  it('connectOnce parks a validated cloud approval with an inbox row and ignores malformed frames', async () => {
    const valid = frame('valid', { riskClass: 'high' });
    const malformed = Object.entries(frame('malformed')).flatMap(([field, value]) => {
      const wrong = frame(`wrong-${field}`);
      const missing: Partial<CronApprovalFrame> = frame(`missing-${field}`);
      delete missing[field as keyof CronApprovalFrame];
      return [approvalWire({ ...wrong, [field]: typeof value === 'string' ? 7 : 'wrong' }), approvalWire(missing)];
    });
    const raw = approvalWire(valid);
    await fixture.send([
      'event: cron_approval\ndata: {bad json\n\n',
      ...malformed,
      approvalWire(frame('manual-run-id', { runId: 'manual:scoped:123' })),
      approvalWire(frame('unknown-job', { jobId: 'elsewhere' })),
      approvalWire(frame('bad-expiry', { parkedAt: valid.expiresAt + 1, expiresAt: valid.expiresAt })),
      raw, raw,
    ].join(''), valid);
    const row = await pendingFor(valid);
    expect(repo.listByKindAndStatus('cloud_cron_approval', 'pending')).toHaveLength(1);
    expect(parked).toHaveBeenCalledExactlyOnceWith({
      id: row.id, sessionId: null, tool: valid.tool, riskClass: valid.riskClass,
    });
    expect(JSON.parse(row.payloadJson)).toMatchObject({
      jobId: valid.jobId, runId: valid.runId, expiresAt: valid.expiresAt,
      item: { id: row.id, tool: valid.tool, riskClass: valid.riskClass, requestedAt: valid.parkedAt },
    });
    expect(inbox.listParkedApprovals()).toEqual([expect.objectContaining({
      id: row.id, taskTitle: 'Daily handoff summary', status: 'pending', forceConfirm: true, requestedAt: valid.parkedAt,
      tool: 'Bash', riskClass: valid.riskClass,
    })]);
    expect(row.payloadJson).not.toContain(valid.nonce);
    expect(row.payloadJson).not.toContain(daemonToken);
    console.info('APPROVAL STREAM RAW\n%sPENDING ROW %s\nPARKED EVENT %s', raw, JSON.stringify(row), JSON.stringify(parked.mock.calls[0]));
  });

  it('preserves queued-run catch-up and projects only recognized run and hook events', async () => {
    const cron = { jobId, action: 'finished', ts: 101, status: 'ok', summary: 'Daily handoff ready' };
    const hook = { jobId, deliveryId: 'hook-1', receivedAt: 102, body: 'handoff changed' };
    const expired = { jobId, count: 3 };
    await fixture.send([
      wire('unknown', cron), wire('unknown', hook), wire('unknown', expired),
      wire('cron', cron), wire('cron_hook', hook), wire('cron_hook_expired', expired),
    ].join(''));
    await vi.waitFor(() => expect(hooks).toEqual([{ type: 'hook', ...hook }, { type: 'hook-expired', ...expired }]));
    expect(executed).toEqual([
      expect.objectContaining({ id: 'cloud:remote-schedule:100', status: 'completed', jobId: 'local-schedule' }),
      expect.objectContaining({ id: 'cloud:remote-schedule:101', status: 'completed', result: { summary: cron.summary } }),
    ]);
    expect(parked).not.toHaveBeenCalled();
    expect(counts(fixture.requests)).toEqual({ 'GET /api/cron/runs?scope=all': 1, 'GET /api/cron/events': 1 });
    console.info('RUN PROJECTIONS %s\nHOOK EVENTS %s\nCOUNTS %s',
      JSON.stringify(executed), JSON.stringify(hooks), JSON.stringify(counts(fixture.requests)));
  });

  it('binds local UI scope and grants, deduplicates concurrent clicks, and rejects expired requests without POST', async () => {
    const allow = frame('scoped-local', { jobId: 'scoped' });
    const deny = frame('inbox-only');
    const expire = frame('expires', { expiresAt: Date.now() + 2000 });
    await fixture.send([allow, deny, expire].map(approvalWire).join(''), allow, deny, expire);
    const [a, d, e] = await Promise.all([allow, deny, expire].map(pendingFor));
    const legacy = new Map<string, Invoke>();
    registerAgentHandlers({ handle: legacy.set.bind(legacy) } as unknown as Parameters<typeof registerAgentHandlers>[0], () => null);
    const legacyRespond = legacy.get(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE)!;
    expect(await web(null, a.id, 'allow', 'wrong-session')).toMatchObject({ success: false });
    expect(await web(null, a.id, 'allow')).toMatchObject({ success: false });
    expect(await web(null, a.id, 'allow_24h', 'source')).toMatchObject({ success: false });
    expect(await web(null, a.id, 'allow', 'source', {})).toMatchObject({ success: false });
    expect(await web(null, d.id, 'deny', 'source')).toMatchObject({ success: false });
    expect(fixture.posts).toHaveLength(0);
    fixture.hold();
    const first = web(null, a.id, 'allow', 'source');
    await vi.waitFor(() => expect(fixture.posts).toHaveLength(1));
    expect(await web(null, a.id, 'allow', 'source')).toMatchObject({ success: false, error: { code: CLOUD_CRON_APPROVAL_RETRY } });
    expect(await web(null, a.id, 'deny', 'source')).toMatchObject({ success: false, error: { code: CLOUD_CRON_APPROVAL_RETRY } });
    expect(repo.getById(a.id)?.status).toBe('pending');
    fixture.release();
    expect(await first).toMatchObject({ success: true });
    expect(await legacyRespond(null, d.id, 'deny')).toEqual({ outcome: 'delivered' });
    await vi.waitFor(() => expect(repo.getById(e.id)?.feedback).toBe('CLOUD_CRON_APPROVAL_EXPIRED'), { timeout: 3500 });
    expect(await web(null, e.id, 'allow')).toMatchObject({ success: false });
    expect(inbox.listParkedApprovals()).toEqual([expect.objectContaining({ id: e.id, status: 'expired' })]);
    expect([a, d, e].map(({ id }) => repo.getById(id)?.status)).toEqual(['approved', 'rejected', 'rejected']);
    expect(fixture.posts).toEqual([
      { approvalId: allow.approvalId, runId: allow.runId, nonce: allow.nonce, decision: 'allow-once', source: 'local-ui' },
      { approvalId: deny.approvalId, runId: deny.runId, nonce: deny.nonce, decision: 'deny', source: 'local-ui' },
    ]);
    expect(counts(fixture.requests)).toEqual({ 'GET /api/cron/runs?scope=all': 1, 'GET /api/cron/events': 1, 'POST /api/cron/approval': 2 });
    console.info('LOCAL POSTS %s\nCOUNTS %s\nRESOLVED %s\nROWS %s', JSON.stringify(fixture.posts),
      JSON.stringify(counts(fixture.requests)), JSON.stringify(resolved.mock.calls),
      JSON.stringify([a, d, e].map(({ id }) => repo.getById(id))));
  });

  it('keeps a failed confirmation pending and retries the same nonce', async () => {
    const approval = frame('retry');
    await fixture.send(approvalWire(approval), approval);
    const row = await pendingFor(approval);
    fixture.failNext();
    const failed = await web(null, row.id, 'allow');
    expect(failed).toMatchObject({ success: false, error: { code: CLOUD_CRON_APPROVAL_RETRY } });
    expect(JSON.stringify(failed)).not.toContain(approval.nonce);
    expect(repo.getById(row.id)?.status).toBe('pending');
    expect(resolved).not.toHaveBeenCalled();
    expect(await web(null, row.id, 'allow')).toMatchObject({ success: true });
    await fixture.send(approvalWire(approval) + wire('cron_hook_expired', { jobId, count: 1 }));
    await vi.waitFor(() => expect(hooks).toHaveLength(1));
    expect(fixture.posts).toHaveLength(2);
    expect(fixture.posts[1]).toEqual(fixture.posts[0]);
    expect(repo.getById(row.id)?.status).toBe('approved');
    expect(parked).toHaveBeenCalledTimes(1);
    console.info('RETRY UI %s\nRETRY POSTS %s', JSON.stringify(failed), JSON.stringify(fixture.posts));
  });

  it('routes an eligible Feishu button and phone command to the same cloud owner', async () => {
    new ApprovalFeishuRelay().start();
    const sourceFeishu = frame('feishu', { jobId: 'scoped', tool: '内部类别 /fixture/private', riskClass: 'high' });
    const sourcePhone = frame('phone', { jobId: 'scoped' });
    const orphan = frame('no-source');
    await fixture.send([sourceFeishu, sourcePhone, orphan].map(approvalWire).join(''), sourceFeishu, sourcePhone, orphan);
    const [feishu, phone, unscoped] = await Promise.all([sourceFeishu, sourcePhone, orphan].map(pendingFor));
    expect(inbox.listParkedApprovals()).toContainEqual(expect.objectContaining({ id: feishu.id, tool: '' }));
    const gateway = new CompanionGateway(db, { decide: (command) =>
      command.action === 'approval.respond' ? companion.respond(command) : { kind: 'rejected', reason: 'invalid_command' } });
    const device = gateway.issueDeviceCredential(['source']);
    const local = vi.fn(() => ({ success: false }));
    const companion: CompanionApprovalService = new CompanionApprovalService(gateway, () => [], local);
    companion.refresh();
    expect(gateway.getDecision(unscoped.id)).toBeNull();
    await vi.waitFor(() => expect(mocks.sendCard).toHaveBeenCalledTimes(2));
    const card = mocks.sendCard.mock.calls.find(([, , buttons]) => buttons[0]?.value.includes(feishu.id));
    expect(card?.[1]).toContain('Daily handoff summary');
    expect(card?.[1]).not.toContain(sourceFeishu.tool);
    const button = card?.[2][1]?.value;
    const callbacks = { value: button, operatorOpenId: 'paired-user', verificationConfigured: true };
    mocks.channelManager!.emit('card_action', 'account', { ...callbacks, chatId: 'wrong-chat' });
    mocks.channelManager!.emit('card_action', 'account', { ...callbacks, chatId: 'chat' });
    await vi.waitFor(() => expect(repo.getById(feishu.id)?.status).toBe('rejected'));
    await vi.waitFor(() => expect(mocks.updateCard).toHaveBeenCalled());
    expect(mocks.updateCard.mock.calls[0]?.[1]).not.toContain(sourceFeishu.tool);

    const pending = gateway.getDecision(phone.id)!;
    const command = {
      version: 1, commandId: 'phone-decision', deviceId: device.deviceId, scopeEpoch: device.scopeEpoch,
      sessionId: pending.sessionId, action: 'approval.respond', expectedRevision: pending.revision,
      payload: { requestId: phone.id, decision: 'approved', operationDigest: pending.operationDigest },
    };
    expect(await gateway.submit({ ...command, sessionId: 'wrong-session' })).toMatchObject({ kind: 'rejected' });
    expect(await gateway.submit(command)).toMatchObject({ kind: 'accepted' });
    expect(local).not.toHaveBeenCalled();
    expect(mocks.getOrchestrator).not.toHaveBeenCalled();
    expect(repo.getById(phone.id)?.status).toBe('approved');
    expect(gateway.getDecision(feishu.id)?.status).toBe('rejected');
    expect(gateway.getDecision(phone.id)?.status).toBe('approved');
    expect(fixture.posts).toEqual([
      { approvalId: sourceFeishu.approvalId, runId: sourceFeishu.runId, nonce: sourceFeishu.nonce, decision: 'deny', source: 'feishu' },
      { approvalId: sourcePhone.approvalId, runId: sourcePhone.runId, nonce: sourcePhone.nonce, decision: 'allow-once', source: 'phone' },
    ]);
    expect(counts(fixture.requests)).toEqual({ 'GET /api/cron/runs?scope=all': 1, 'GET /api/cron/events': 1, 'POST /api/cron/approval': 2 });
    console.info('FEISHU AND PHONE POSTS %s\nCOUNTS %s\nRESOLVED %s\nROWS %s', JSON.stringify(fixture.posts),
      JSON.stringify(counts(fixture.requests)), JSON.stringify(resolved.mock.calls),
      JSON.stringify([feishu, phone].map(({ id }) => repo.getById(id))));
  });

  it('maps only wire exec to command display across inbox, Feishu, and phone surfaces', async () => {
    new ApprovalFeishuRelay().start();
    const contractExec = frame('wire-exec', { jobId: 'scoped', tool: 'exec', riskClass: 'high' });
    const outOfContractBash = frame('wire-bash', { jobId: 'scoped', tool: 'Bash', riskClass: 'high' });
    await fixture.send([contractExec, outOfContractBash].map(approvalWire).join(''), contractExec, outOfContractBash);
    const [execRow, bashRow] = await Promise.all([contractExec, outOfContractBash].map(pendingFor));

    expect(inbox.listParkedApprovals()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: execRow.id, tool: 'Bash' }),
      expect.objectContaining({ id: bashRow.id, tool: '' }),
    ]));

    const gateway = new CompanionGateway(db, { decide: () => ({ kind: 'rejected', reason: 'invalid_command' }) });
    gateway.issueDeviceCredential(['source']);
    const published = vi.spyOn(gateway, 'publish');
    new CompanionApprovalService(gateway, () => [], vi.fn(() => ({ success: false }))).refresh();
    const previewFor = (requestId: string) => {
      const call = published.mock.calls.find(([, kind, payload]) => kind === 'approval' && payload.requestId === requestId);
      return JSON.parse(String(call?.[2]?.preview ?? '{}')) as { type?: string };
    };
    expect(previewFor(execRow.id).type).toBe('command');
    expect(previewFor(bashRow.id).type).toBe('mcp');

    await vi.waitFor(() => expect(mocks.sendCard).toHaveBeenCalledTimes(2));
    const cardTextFor = (id: string) =>
      mocks.sendCard.mock.calls.find(([, , buttons]) => buttons[0]?.value.includes(id))?.[1];
    const locale = getHostUiLocale();
    const commandLabel = toolUserLabel('Bash', locale);
    const genericLabel = toolUserLabel('', locale);
    expect(cardTextFor(execRow.id)).toContain(commandLabel);
    expect(cardTextFor(bashRow.id)).toContain(genericLabel);
    expect(cardTextFor(bashRow.id)).not.toContain(commandLabel);
  });

  it('attaches permissionDenied marker with reason user when a cloud exec approval is declined', async () => {
    const approval = frame('declined-exec');
    await fixture.send(approvalWire(approval), approval);
    const row = await pendingFor(approval);
    expect(await web(null, row.id, 'deny')).toMatchObject({ success: true });
    expect(repo.getById(row.id)?.status).toBe('rejected');

    const summary = 'Command execution was user-denied; date -u did not run.';
    await fixture.send(wire('cron', {
      jobId,
      action: 'finished',
      ts: 200,
      runAtMs: 200,
      durationMs: 1200,
      runId: 'manual:remote-schedule:200:1',
      sessionId: approval.runId,
      status: 'ok',
      completionStatus: 'succeeded',
      summary,
    }));

    await vi.waitFor(() => expect(
      executed.find((item) => item.id === 'cloud:manual:remote-schedule:200:1'),
    ).toBeDefined());
    const run = executed.find((item) => item.id === 'cloud:manual:remote-schedule:200:1')!;
    expect(run.status).toBe('completed');
    expect(run.sessionId).toBeUndefined();
    expect(run.result).toEqual({
      summary,
      permissionDenied: {
        count: 1,
        steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }],
      },
    });
  });

  it('does not attach permissionDenied when a cloud approval is allowed once', async () => {
    const approval = frame('allowed-exec');
    await fixture.send(approvalWire(approval), approval);
    const row = await pendingFor(approval);
    expect(await web(null, row.id, 'allow')).toMatchObject({ success: true });
    expect(repo.getById(row.id)?.status).toBe('approved');

    const summary = 'Handoff summary stamped with 2026-12-29T09:00:00Z.';
    await fixture.send(wire('cron', {
      jobId,
      action: 'finished',
      ts: 201,
      runAtMs: 201,
      durationMs: 900,
      runId: 'manual:remote-schedule:201:1',
      sessionId: approval.runId,
      status: 'ok',
      completionStatus: 'succeeded',
      summary,
    }));

    await vi.waitFor(() => expect(
      executed.find((item) => item.id === 'cloud:manual:remote-schedule:201:1'),
    ).toBeDefined());
    const run = executed.find((item) => item.id === 'cloud:manual:remote-schedule:201:1')!;
    expect(run.status).toBe('completed');
    expect(run.result).toEqual({ summary });
  });

  it('does not attach permissionDenied when there is no approval even if the summary mentions user-denied', async () => {
    const summary = 'Notes mention a previous user-denied request in prose.';
    await fixture.send(wire('cron', {
      jobId,
      action: 'finished',
      ts: 202,
      runAtMs: 202,
      durationMs: 600,
      runId: 'manual:remote-schedule:202:1',
      sessionId: randomUUID(),
      status: 'ok',
      completionStatus: 'succeeded',
      summary,
    }));

    await vi.waitFor(() => expect(
      executed.find((item) => item.id === 'cloud:manual:remote-schedule:202:1'),
    ).toBeDefined());
    const run = executed.find((item) => item.id === 'cloud:manual:remote-schedule:202:1')!;
    expect(run.status).toBe('completed');
    expect(run.result).toEqual({ summary });
  });

  it('does not attach permissionDenied from another declined run of the same job', async () => {
    const declined = frame('earlier-declined');
    await fixture.send(approvalWire(declined), declined);
    const row = await pendingFor(declined);
    expect(await web(null, row.id, 'deny')).toMatchObject({ success: true });

    const otherSessionId = randomUUID();
    const summary = 'Later run completed without needing approval.';
    await fixture.send(wire('cron', {
      jobId,
      action: 'finished',
      ts: 203,
      runAtMs: 203,
      durationMs: 500,
      runId: 'manual:remote-schedule:203:1',
      sessionId: otherSessionId,
      status: 'ok',
      completionStatus: 'succeeded',
      summary,
    }));

    await vi.waitFor(() => expect(
      executed.find((item) => item.id === 'cloud:manual:remote-schedule:203:1'),
    ).toBeDefined());
    const run = executed.find((item) => item.id === 'cloud:manual:remote-schedule:203:1')!;
    expect(run.status).toBe('completed');
    expect(run.result).toEqual({ summary });
  });

  it('waits for an in-flight decline response before projecting the finished frame and calls onCompleted once', async () => {
    await vi.waitFor(() => expect(executed.some((item) => item.id === 'cloud:remote-schedule:100')).toBe(true));
    completed.mockClear();

    const approval = frame('held-decline');
    await fixture.send(approvalWire(approval), approval);
    const row = await pendingFor(approval);

    fixture.hold();
    const decisionPromise = web(null, row.id, 'deny');
    await vi.waitFor(() => expect(fixture.posts).toHaveLength(1));

    const summary = 'Declined while HTTP settlement was still in flight.';
    await fixture.send(wire('cron', {
      jobId,
      action: 'finished',
      ts: 204,
      runAtMs: 204,
      durationMs: 1100,
      runId: 'manual:remote-schedule:204:1',
      sessionId: approval.runId,
      status: 'ok',
      completionStatus: 'succeeded',
      summary,
    }));

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(executed.find((item) => item.id === 'cloud:manual:remote-schedule:204:1')).toBeUndefined();
    expect(completed).not.toHaveBeenCalled();

    fixture.release();
    expect(await decisionPromise).toMatchObject({ success: true });

    await vi.waitFor(() => expect(
      executed.find((item) => item.id === 'cloud:manual:remote-schedule:204:1'),
    ).toBeDefined());
    const run = executed.find((item) => item.id === 'cloud:manual:remote-schedule:204:1')!;
    expect(run.status).toBe('completed');
    expect(run.result).toEqual({
      summary,
      permissionDenied: {
        count: 1,
        steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }],
      },
    });
    expect(completed).toHaveBeenCalledTimes(1);
    expect(completed.mock.calls[0]?.[1]).toEqual(run);
  });

  it('waits for an in-flight allow-once response before projecting the finished frame with no marker', async () => {
    await vi.waitFor(() => expect(executed.some((item) => item.id === 'cloud:remote-schedule:100')).toBe(true));
    completed.mockClear();

    const approval = frame('held-allow');
    await fixture.send(approvalWire(approval), approval);
    const row = await pendingFor(approval);

    fixture.hold();
    const decisionPromise = web(null, row.id, 'allow');
    await vi.waitFor(() => expect(fixture.posts).toHaveLength(1));

    const summary = 'Allowed while HTTP settlement was still in flight.';
    await fixture.send(wire('cron', {
      jobId,
      action: 'finished',
      ts: 205,
      runAtMs: 205,
      durationMs: 1100,
      runId: 'manual:remote-schedule:205:1',
      sessionId: approval.runId,
      status: 'ok',
      completionStatus: 'succeeded',
      summary,
    }));

    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(executed.find((item) => item.id === 'cloud:manual:remote-schedule:205:1')).toBeUndefined();

    fixture.release();
    expect(await decisionPromise).toMatchObject({ success: true });

    await vi.waitFor(() => expect(
      executed.find((item) => item.id === 'cloud:manual:remote-schedule:205:1'),
    ).toBeDefined());
    const run = executed.find((item) => item.id === 'cloud:manual:remote-schedule:205:1')!;
    expect(run.status).toBe('completed');
    expect(run.result).toEqual({ summary });
    expect(completed).toHaveBeenCalledTimes(1);
  });

  it('maps an expired cloud approval to permissionDenied reason timeout', async () => {
    const approval = frame('expired-exec', { expiresAt: Date.now() + 250 });
    await fixture.send(approvalWire(approval), approval);
    const row = await pendingFor(approval);
    await vi.waitFor(() => expect(repo.getById(row.id)?.feedback).toBe('CLOUD_CRON_APPROVAL_EXPIRED'), { timeout: 2500 });

    const summary = 'Approval timed out before execution.';
    await fixture.send(wire('cron', {
      jobId,
      action: 'finished',
      ts: 206,
      runAtMs: 206,
      durationMs: 2000,
      runId: 'manual:remote-schedule:206:1',
      sessionId: approval.runId,
      status: 'ok',
      completionStatus: 'succeeded',
      summary,
    }));

    await vi.waitFor(() => expect(
      executed.find((item) => item.id === 'cloud:manual:remote-schedule:206:1'),
    ).toBeDefined());
    const run = executed.find((item) => item.id === 'cloud:manual:remote-schedule:206:1')!;
    expect(run.status).toBe('completed');
    expect(run.result).toEqual({
      summary,
      permissionDenied: {
        count: 1,
        steps: [{ tool: 'Bash', summary: 'Bash', reason: 'timeout' }],
      },
    });
  });

  it('records a single denied step when one approval is allowed and another is declined in the same run', async () => {
    const sharedRunUuid = randomUUID();
    const first = frame('mixed-allow', { runId: sharedRunUuid });
    const second = frame('mixed-deny', { runId: sharedRunUuid, tool: 'custom-wire-tool' });
    await fixture.send([first, second].map(approvalWire).join(''), first, second);
    await vi.waitFor(() => expect(repo.listByKindAndStatus('cloud_cron_approval', 'pending')).toHaveLength(2));
    const rows = repo.listByKindAndStatus('cloud_cron_approval', 'pending');
    const firstRow = rows.find((r) => (JSON.parse(r.payloadJson) as { item: { tool: string } }).item.tool === 'exec')!;
    const secondRow = rows.find((r) => (JSON.parse(r.payloadJson) as { item: { tool: string } }).item.tool === 'custom-wire-tool')!;

    expect(await web(null, firstRow.id, 'allow')).toMatchObject({ success: true });
    expect(await web(null, secondRow.id, 'deny')).toMatchObject({ success: true });

    const summary = 'First command ran; second step was declined.';
    await fixture.send(wire('cron', {
      jobId,
      action: 'finished',
      ts: 207,
      runAtMs: 207,
      durationMs: 1400,
      runId: 'manual:remote-schedule:207:1',
      sessionId: sharedRunUuid,
      status: 'ok',
      completionStatus: 'succeeded',
      summary,
    }));

    await vi.waitFor(() => expect(
      executed.find((item) => item.id === 'cloud:manual:remote-schedule:207:1'),
    ).toBeDefined());
    const run = executed.find((item) => item.id === 'cloud:manual:remote-schedule:207:1')!;
    expect(run.status).toBe('completed');
    expect(run.result).toEqual({
      summary,
      permissionDenied: {
        count: 1,
        steps: [{ tool: '', summary: '', reason: 'user' }],
      },
    });
    expect(JSON.stringify(run.result)).not.toContain('custom-wire-tool');
  });

  it('keeps a cloud run with status error as failed without attaching permissionDenied', async () => {
    const approval = frame('error-after-decline');
    await fixture.send(approvalWire(approval), approval);
    const row = await pendingFor(approval);
    expect(await web(null, row.id, 'deny')).toMatchObject({ success: true });

    await fixture.send(wire('cron', {
      jobId,
      action: 'finished',
      ts: 208,
      runAtMs: 208,
      durationMs: 700,
      runId: 'manual:remote-schedule:208:1',
      sessionId: approval.runId,
      status: 'error',
      error: 'Upstream model timeout',
    }));

    await vi.waitFor(() => expect(
      executed.find((item) => item.id === 'cloud:manual:remote-schedule:208:1'),
    ).toBeDefined());
    const run = executed.find((item) => item.id === 'cloud:manual:remote-schedule:208:1')!;
    expect(run.status).toBe('failed');
    expect(run.error).toBe('Upstream model timeout');
    expect(run.result).toBeUndefined();
  });

  it('leaves a finished frame without sessionId unchanged even when approvals were declined', async () => {
    const approval = frame('unrelated-decline-no-session');
    await fixture.send(approvalWire(approval), approval);
    const row = await pendingFor(approval);
    expect(await web(null, row.id, 'deny')).toMatchObject({ success: true });

    const summary = 'Legacy gateway frame without sessionId.';
    await fixture.send(wire('cron', {
      jobId,
      action: 'finished',
      ts: 209,
      runAtMs: 209,
      durationMs: 400,
      runId: 'manual:remote-schedule:209:1',
      status: 'ok',
      summary,
    }));

    await vi.waitFor(() => expect(
      executed.find((item) => item.id === 'cloud:manual:remote-schedule:209:1'),
    ).toBeDefined());
    const run = executed.find((item) => item.id === 'cloud:manual:remote-schedule:209:1')!;
    expect(run.status).toBe('completed');
    expect(run.result).toEqual({ summary });
  });
});
