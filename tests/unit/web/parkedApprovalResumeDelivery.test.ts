// ============================================================================
// 重启后批准幸存停车审批：web 投递链如实回报「没执行」（N-FIX-PARKED-APPROVAL-RESUME-INACTIVE-RUN）
// ----------------------------------------------------------------------------
// 全走生产入口：installPermissionResponseHandler → 真 resumeSurvivingParkedApproval
// （真 SQLite pending_approvals + 真台账单发执行器）→ HTTP 应答 { resumed } →
// 审批卡据此裁决的 classifyPermissionDelivery。
// 修复前：工具没派发出去就失败也被报成 resumed: 'executed'，审批卡按「已送达」收卡。
// 证据档位：hermetic-protocol。
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

// web 投递链调 resumeSurvivingParkedApproval 时不带 ports（生产缺省端口读 DB 单例）；
// 这里只把本例的真实仓储 + 执行端口注入进去，函数本体仍是生产实现。
const injected = vi.hoisted(() => ({ ports: null as unknown }));

vi.mock('../../../src/host/agent/parkedApprovalResume', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/agent/parkedApprovalResume')>();
  return {
    ...actual,
    resumeSurvivingParkedApproval: (
      input: Parameters<typeof actual.resumeSurvivingParkedApproval>[0],
    ) => actual.resumeSurvivingParkedApproval({ ...input, ports: injected.ports as never }),
  };
});

import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import type { ParkedApprovalResumePorts } from '../../../src/host/agent/parkedApprovalResume';
import { initTaskManager, type TaskManager } from '../../../src/host/task/TaskManager';
import { installPermissionResponseHandler } from '../../../src/web/webPermissionResponseHandler';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { classifyPermissionDelivery } from '../../../src/renderer/components/PermissionDialog/permissionDelivery';
import type { Message } from '../../../src/shared/contract';
import type { PendingDevPermissionRequest } from '../../../src/web/routes/dev';

type Handler = (event: unknown, ...args: unknown[]) => unknown | Promise<unknown>;
type LogFn = ReturnType<typeof vi.fn<(message: string, ...args: unknown[]) => void>>;
type IpcResult = {
  success: boolean;
  data?: { requestId?: string; resumed?: string };
  error?: { code: string; message: string };
};

const configServiceStub = {
  getSettings: () => ({
    permissions: {
      autoApprove: { read: true, write: false, execute: false, network: false },
      devModeAutoApprove: false,
    },
    models: { default: 'openai', providers: {}, routing: {} },
  }),
  getApiKey: () => '',
  getServiceApiKey: () => '',
  isDevModeAutoApproveEnabled: () => false,
};

describe('重启后批准停车审批经 web 投递链的应答', () => {
  let db: BetterSqlite3.Database;
  let repo: PendingApprovalRepository;
  let handlers: Map<string, Handler>;
  let logger: { info: LogFn; warn: LogFn };
  let taskManager: TaskManager;
  let messages: Message[];
  let persisted: Message[];

  const sessionId = 'resumed-delivery-session';
  const requestId = 'appr-resumed-delivery';
  const toolCallId = 'call-resumed-delivery';

  function seedSurvivorRow(): void {
    const args = { command: 'echo weekly >> progress.md' };
    const survival = computeLedgerArgsSurvival('Bash', args);
    repo.insert({
      id: requestId,
      kind: 'tool_approval',
      agentId: null,
      agentName: null,
      coordinatorId: sessionId,
      payload: {
        sessionId,
        toolCallId,
        tool: 'Bash',
        type: 'command',
        permissionLevel: 'medium',
        // 投递链不带 now（取真实时钟）：停车时间取一分钟前，落在 24h 存活窗内。
        requestedAt: Date.now() - 60_000,
        argsRef: { sessionId, toolCallId },
        argsFingerprint: survival.argsFingerprint,
        ledgerFaithful: true,
      },
      submittedAt: Date.now() - 60_000,
    });
  }

  function installPorts(executeTool: ParkedApprovalResumePorts['executeTool']): void {
    injected.ports = {
      repo,
      loadMessages: () => messages,
      resolveWorkingDirectory: () => '/work/report',
      executeTool,
      async persistToolMessage(_sessionId: string, message: Message) {
        persisted.push(message);
        messages = [...messages, message];
      },
      now: () => Date.now(),
    } satisfies ParkedApprovalResumePorts;
  }

  const invoke = (response: string) =>
    handlers.get(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE)!(null, requestId, response, sessionId) as Promise<IpcResult>;

  /**
   * 审批卡拿到的就是宿主应答解包后的 data（renderer httpTransport：success 照常解包
   * `json.data`），与 PermissionCard.handleApproval 把 invoke 结果交给 classifyPermissionDelivery 同形。
   */
  const deliveredToCard = (result: IpcResult) => {
    expect(result.success).toBe(true);
    return result.data;
  };

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(`
      CREATE TABLE pending_approvals (
        id TEXT PRIMARY KEY, kind TEXT, agent_id TEXT, agent_name TEXT, coordinator_id TEXT,
        payload_json TEXT, status TEXT, submitted_at INTEGER, resolved_at INTEGER, feedback TEXT
      );
    `);
    repo = new PendingApprovalRepository(db);
    messages = [
      { id: 'delivery-user', role: 'user', content: '补一行周报', timestamp: 1 },
      {
        id: 'delivery-assistant', role: 'assistant', content: '', timestamp: 2,
        toolCalls: [{ id: toolCallId, name: 'Bash', arguments: { command: 'echo weekly >> progress.md' } }],
      },
    ] as Message[];
    persisted = [];
    seedSurvivorRow();
    handlers = new Map();
    logger = {
      info: vi.fn<(message: string, ...args: unknown[]) => void>(),
      warn: vi.fn<(message: string, ...args: unknown[]) => void>(),
    };
    taskManager = initTaskManager();
    taskManager.initialize({
      configService: configServiceStub as never,
      onAgentEvent: () => {},
    } as never);
    installPermissionResponseHandler({
      handlers,
      pendingDevPermissions: new Map<string, PendingDevPermissionRequest>(),
      getCurrentSessionId: () => null,
      logger,
    });
  });

  afterEach(() => db.close());

  it('keeps the Web card retryable when messages are unreadable', async () => {
    const execute = vi.fn(async () => ({ success: true, output: 'ok' }));
    installPorts(execute);
    const ports = injected.ports as ParkedApprovalResumePorts;
    vi.spyOn(ports, 'loadMessages').mockReturnValueOnce(null);
    const failure = await invoke('allow');
    expect(failure).toMatchObject({ success: false, error: { code: 'PENDING_APPROVAL_STORAGE_UNAVAILABLE' } });
    expect(classifyPermissionDelivery(failure)).toBe('retryable');
    expect(repo.getById(requestId)?.status).toBe('pending');
    expect(persisted).toHaveLength(0);
    expect(execute).not.toHaveBeenCalled();
    const retry = await invoke('allow');
    expect(retry.data?.resumed).toBe('executed');
    expect(classifyPermissionDelivery(deliveredToCard(retry))).toBe('ok');
    expect(execute).toHaveBeenCalledOnce();
  });

  it('工具真执行 → resumed: executed，审批卡按送达收卡（ok）', async () => {
    installPorts(async () => ({ success: true, output: 'ok', metadata: { executionStarted: true } }));

    const result = await invoke('allow');

    expect(result).toMatchObject({ success: true, data: { requestId, resumed: 'executed' } });
    expect(classifyPermissionDelivery(deliveredToCard(result))).toBe('ok');
  });

  it('工具未派发即失败（executionStarted: false）→ resumed: not_executed，审批卡不再当已送达（stale）', async () => {
    installPorts(async () => ({
      success: false,
      error: 'Native Durable Run run-gone is not active',
      metadata: { executionStarted: false },
    }));

    const result = await invoke('allow');

    expect(result).toMatchObject({ success: true, data: { requestId, resumed: 'not_executed' } });
    expect(classifyPermissionDelivery(deliveredToCard(result))).toBe('stale');
    // 失败结果照落台账收口这条调用，行已收口 approved。
    expect(persisted[0].toolResults?.[0]).toMatchObject({ toolCallId, success: false });
    expect(repo.getById(requestId)).toMatchObject({ status: 'approved' });
    expect(logger.info).toHaveBeenCalledWith(
      'Parked approval resumed from message ledger (web)',
      expect.objectContaining({ requestId, outcome: 'not_executed' }),
    );
  });

  it('resumed 词汇表：已落定的三种算送达，not_executed 按失效处理', () => {
    // 宿主应答解包后的形状：outcome 是 TaskManager 的未送达结论，resumed 是台账执行器的落定状态。
    const cardResult = (resumed: string) => ({ requestId, sessionId, outcome: 'unknown_request', resumed });
    for (const settled of ['executed', 'denied', 'already_present']) {
      expect(classifyPermissionDelivery(cardResult(settled))).toBe('ok');
    }
    expect(classifyPermissionDelivery(cardResult('not_executed'))).toBe('stale');
  });
});
