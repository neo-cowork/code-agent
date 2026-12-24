import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatCronScheduleLabel, recordCronAutomationCreated } from '../../../src/host/cron/cronAutomationBridge';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { getApplicationRunRegistry, resetApplicationRunRegistryForTests } from '../../../src/host/app/applicationRunRegistry';
import type { Message } from '../../../src/shared/contract';
import type { PermissionDecisionRecord } from '../../../src/host/services/core/repositories/PermissionDecisionRepository';

type Row = {
  id: string;
  source_session_id: string;
  type: string;
  status: string;
  title: string;
  cadence_label?: string | null;
  next_run_at?: number | null;
  last_run_at?: number | null;
  source_ref_id?: string | null;
  result_session_id?: string | null;
  config_json?: string | null;
  created_at: number;
  updated_at: number;
};

type ParkedRow = { id: string; kind: string; status: string; payloadJson: string; submittedAt: number; coordinatorId: string | null };

const state = vi.hoisted(() => ({
  rows: new Map<string, Row>(),
  parkedRows: new Map<string, ParkedRow>(),
  messages: [] as Array<{ sessionId: string; message: Message }>,
  taskStarts: [] as Array<{ sessionId: string; message: string; metadata?: Message['metadata']; clientMessageId?: string }>,
  broadcasts: [] as Array<{ channel: string; data: unknown }>,
  sessionStatus: 'idle' as string,
  permissionDecisions: [] as PermissionDecisionRecord[],
}));

vi.mock('../../../src/host/platform', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/platform')>(),
  broadcastToRenderer: (channel: string, data: unknown) => {
    state.broadcasts.push({ channel, data });
  },
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => ({
      prepare: (sql: string) => ({
        run: (...args: unknown[]) => {
          if (!sql.includes('INSERT OR REPLACE INTO session_automations')) return;
          const [
            id,
            sourceSessionId,
            type,
            status,
            title,
            cadenceLabel,
            nextRunAt,
            lastRunAt,
            sourceRefId,
            resultSessionId,
            configJson,
            createdAt,
            updatedAt,
          ] = args;
          state.rows.set(String(id), {
            id: String(id),
            source_session_id: String(sourceSessionId),
            type: String(type),
            status: String(status),
            title: String(title),
            cadence_label: cadenceLabel as string | null,
            next_run_at: nextRunAt as number | null,
            last_run_at: lastRunAt as number | null,
            source_ref_id: sourceRefId as string | null,
            result_session_id: resultSessionId as string | null,
            config_json: configJson as string | null,
            created_at: Number(createdAt),
            updated_at: Number(updatedAt),
          });
        },
        get: (...args: unknown[]) => {
          if (sql.includes('WHERE id = ?')) {
            return state.rows.get(String(args[0]));
          }
          if (sql.includes('WHERE type = ? AND source_ref_id = ?')) {
            const [type, sourceRefId] = args;
            return [...state.rows.values()].find((row) => row.type === type && row.source_ref_id === sourceRefId);
          }
          return undefined;
        },
        all: (...args: unknown[]) => {
          if (!sql.includes('WHERE source_session_id IN')) return [];
          const ids = new Set(args.map(String));
          return [...state.rows.values()].filter((row) => ids.has(row.source_session_id));
        },
      }),
    }),
    getPendingApprovalRepo: () => ({
      listByKindAndStatus: (kind: string, status: string) =>
        [...state.parkedRows.values()]
          .filter((row) => row.kind === kind && row.status === status)
          .map((row) => ({
            id: row.id,
            kind: row.kind,
            status: row.status,
            payloadJson: row.payloadJson,
            submittedAt: row.submittedAt,
            coordinatorId: row.coordinatorId,
            agentId: null,
            agentName: null,
            resolvedAt: null,
            feedback: null,
          })),
    }),
    getPermissionDecisionsBySession: (sessionId: string) =>
      state.permissionDecisions.filter((decision) => decision.sessionId === sessionId),
  }),
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: vi.fn(async (sessionId: string, message: Message) => {
      state.messages.push({ sessionId, message });
    }),
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => {
  const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };
  return { logger, createLogger: () => logger };
});

let realTaskManager: TaskManager | undefined;
vi.mock('../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    setSessionId = vi.fn();
    sendMessage = vi.fn();
  },
}));

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => realTaskManager ?? ({
    getSessionState: () => ({ status: state.sessionStatus }),
    startTask: async (
      sessionId: string,
      message: string,
      _attachments?: unknown[],
      _options?: unknown,
      metadata?: Message['metadata'],
      clientMessageId?: string,
    ) => {
      state.taskStarts.push({ sessionId, message, metadata, clientMessageId });
    },
    interruptAndContinue: async (
      sessionId: string,
      message: string,
      _attachments?: unknown[],
      _options?: unknown,
      _metadata?: unknown,
      clientMessageId?: string,
    ) => {
      state.taskStarts.push({ sessionId, message, clientMessageId });
    },
  }),
}));

import { SessionAutomationService } from '../../../src/host/services/sessionAutomation/sessionAutomationService';

describe('SessionAutomationService', () => {
  beforeEach(() => {
    state.rows.clear();
    state.parkedRows.clear();
    state.messages = [];
    state.taskStarts = [];
    state.broadcasts = [];
    state.sessionStatus = 'idle';
    state.permissionDecisions = [];
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-18T02:00:00.000Z'));
  });

  afterEach(() => {
    realTaskManager = undefined;
    resetApplicationRunRegistryForTests();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('records creation as a durable automation plus renderable meta message', async () => {
    const service = new SessionAutomationService();

    const record = await service.recordCreated({
      id: 'cron:job-1',
      sourceSessionId: 'session-1',
      type: 'cron',
      status: 'active',
      title: '主题页编排巡检',
      cadenceLabel: '每 15 分钟',
      nextRunAt: Date.now() + 15 * 60_000,
      sourceRefId: 'job-1',
    });

    expect(record.id).toBe('cron:job-1');
    expect(state.rows.get('cron:job-1')?.source_session_id).toBe('session-1');
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0]).toMatchObject({
      sessionId: 'session-1',
      message: {
        id: 'automation:created:cron:job-1',
        isMeta: true,
        source: 'automation',
        metadata: {
          automation: {
            automationId: 'cron:job-1',
            automationType: 'cron',
            event: 'created',
            sourceSessionId: 'session-1',
          },
        },
      },
    });
  });

  it.each([
    ['Pacific/Auckland', '每天 21:00（中国标准时间）'],
    ['Asia/Shanghai', '每天 21:00'],
  ])('formatCronScheduleLabel and created notice under machine zone %s: %s', async (timeZone, label) => {
    // Fake timers wrap Intl with own resolvedOptions methods; mock the native prototype instead.
    vi.useRealTimers();
    const original = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...original.call(this), timeZone };
    });
    const schedule = { type: 'cron', expression: '0 21 * * *', timezone: 'Asia/Shanghai' } as const;
    expect(formatCronScheduleLabel(schedule)).toBe(label);
    const definition: CronJobDefinition = {
      id: 'job-timezone', name: '整理周报', runsOn: 'local', enabled: true,
      scheduleType: 'cron', schedule,
      action: { type: 'agent', agentType: 'default', prompt: '提醒我整理周报' },
      metadata: { sourceSessionId: 'session-1' },
      createdAt: Date.now(), updatedAt: Date.now(),
      nextRunAt: Date.parse('2026-06-18T13:00:00Z'),
    };
    await recordCronAutomationCreated(definition, (job) => job);
    expect(state.rows.get('cron:job-timezone')?.cadence_label).toBe(label);
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0].message.content).toBe(
      `自动化已创建：整理周报\n频率：${label}\n下次运行：${new Date(definition.nextRunAt!).toLocaleString('zh-CN', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
      })}\n创建时状态：已启用`,
    );
  });

  it('cron notice leaves missing/invalid zones alone and includes a complex-expression zone exactly once', () => {
    for (const timezone of [undefined, 'Invalid/Zone']) {
      expect(formatCronScheduleLabel({ type: 'cron', expression: '0 21 * * *', timezone })).toBe('每天 21:00');
    }
    expect(formatCronScheduleLabel({ type: 'cron', expression: '0 21 1,15 * *', timezone: 'Asia/Shanghai' }))
      .toBe('自定义时间 · 0 21 1,15 * * · Asia/Shanghai');
  });

  it('summarizes the next active automation for sidebar badges', () => {
    const service = new SessionAutomationService();
    service.upsert({
      id: 'cron:job-1',
      sourceSessionId: 'session-1',
      type: 'cron',
      status: 'active',
      title: '巡检',
      cadenceLabel: '每 15 分钟',
      nextRunAt: Date.now() + 5 * 60_000,
      sourceRefId: 'job-1',
    });

    const summary = service.summarizeSessions(['session-1'])['session-1'];

    expect(summary.activeCount).toBe(1);
    expect(summary.label).toBe('5 分');
    expect(summary.tooltip).toContain('巡检');
  });

  it('can write a completed event while keeping a recurring automation active', async () => {
    const service = new SessionAutomationService();
    service.upsert({
      id: 'cron:job-1',
      sourceSessionId: 'session-1',
      type: 'cron',
      status: 'active',
      title: '巡检',
      cadenceLabel: '每 15 分钟',
      nextRunAt: Date.now() + 15 * 60_000,
      sourceRefId: 'job-1',
    });

    await service.recordEvent({
      type: 'cron',
      sourceRefId: 'job-1',
      event: 'completed',
      status: 'completed',
      recordStatus: 'active',
      resultSessionId: 'session_1793000000000_result',
      eventId: 'execution:exec-1',
      summary: '定时任务已完成。',
    });

    expect(state.rows.get('cron:job-1')?.status).toBe('active');
    expect(state.rows.get('cron:job-1')?.result_session_id).toBe('session_1793000000000_result');
    expect(state.messages.at(-1)).toMatchObject({
      message: {
        id: 'automation:execution:exec-1',
        content: expect.stringContaining('自动化已完成'),
      },
    });
    const content = state.messages.at(-1)?.message.content;
    expect(content).not.toMatch(/session_[A-Za-z0-9]/);
    expect(content).not.toContain('结果会话：');
    expect(content).toContain('结果在单独的会话里。');
    console.log('[automation-event-message]', content);
    expect(state.taskStarts).toHaveLength(0);
  });

  it.each([
    { type: 'cron', config: { createdVia: 'slash_schedule', handoffPrompt: 'check' }, authored: true },
    { type: 'loop', config: { handoffPrompt: 'check' }, authored: true },
    { type: 'cron', config: { handoffPrompt: 'check' }, authored: false },
    { type: 'loop', config: { nextStage: { goal: 'check' } }, authored: false },
    { type: 'role_wake', config: { handoffPrompt: 'check' }, authored: false },
  ] as const)('marks user handoff $type $config', async ({ type, config, authored }) => {
    const service = new SessionAutomationService();
    const record = service.upsert({ sourceSessionId: 'session-1', type, title: 'Shop', config });
    await service.recordEvent({ automationId: record.id, event: 'completed', status: 'completed', recordStatus: 'completed' });
    await vi.waitFor(() => expect(state.taskStarts).toHaveLength(1));
    const { message, metadata } = state.taskStarts[0];
    expect(message).toBe('check');
    expect(metadata?.automation?.userAuthoredHandoff).toBe(authored || undefined);
  });

  it('sends the configured handoff prompt into the source session after completion', async () => {
    const service = new SessionAutomationService();
    service.upsert({
      id: 'cron:job-1',
      sourceSessionId: 'session-1',
      type: 'cron',
      status: 'active',
      title: '巡检',
      sourceRefId: 'job-1',
      config: {
        handoffPrompt: '读取结果会话，继续下一阶段判断。',
        nextStage: { title: '继续判断', prompt: '读取结果会话，继续下一阶段判断。' },
      },
    });

    await service.recordEvent({
      type: 'cron',
      sourceRefId: 'job-1',
      event: 'completed',
      status: 'completed',
      recordStatus: 'completed',
      resultSessionId: 'result-session-1',
      eventId: 'execution:exec-1',
      summary: '定时任务已完成。',
    });
    await vi.waitFor(() => {
      expect(state.taskStarts).toHaveLength(1);
    });

    expect(state.messages.at(-1)).toMatchObject({
      message: {
        content: expect.stringContaining('已发送交接提示词'),
      },
    });
    expect(state.taskStarts).toMatchObject([
      {
        sessionId: 'session-1',
        message: '读取结果会话，继续下一阶段判断。',
      },
    ]);
  });

  it('does NOT trigger the handoff on a recurring tick that keeps the automation active', async () => {
    const service = new SessionAutomationService();
    service.upsert({
      id: 'cron:job-1',
      sourceSessionId: 'session-1',
      type: 'cron',
      status: 'active',
      title: '巡检',
      sourceRefId: 'job-1',
      config: {
        handoffPrompt: '读取结果会话，继续下一阶段判断。',
        nextStage: { title: '继续判断', prompt: '读取结果会话，继续下一阶段判断。' },
      },
    });

    // recurring cron 每个 tick 都发 event='completed'，但 recordStatus 保持 active。
    // 即便配了 handoffPrompt，也绝不能每轮自动接一棒（否则无限烧钱）。
    await service.recordEvent({
      type: 'cron',
      sourceRefId: 'job-1',
      event: 'completed',
      status: 'completed',
      recordStatus: 'active',
      resultSessionId: 'result-session-1',
      eventId: 'execution:exec-1',
      summary: '定时任务已完成。',
    });

    // 给异步的 runConfiguredNextStep 一个可能执行的机会，确认它确实没被触发。
    await Promise.resolve();
    expect(state.rows.get('cron:job-1')?.status).toBe('active');
    expect(state.taskStarts).toHaveLength(0);
    // 也不应在回流消息里宣称「已发送交接提示词」。
    expect(state.messages.at(-1)).not.toMatchObject({
      message: { content: expect.stringContaining('已发送交接提示词') },
    });
  });

  it.each(['TaskManager', 'web-direct'] as const)('defers the handoff while a %s parent is busy', async (owner) => {
    const started = vi.fn();
    if (owner === 'web-direct') {
      const runRegistry = getApplicationRunRegistry();
      runRegistry.start({ sessionId: 'session-1', runId: 'web-direct-parent', workspace: process.cwd() });
      realTaskManager = new TaskManager();
      realTaskManager.initialize({ configService: {} as never, runRegistry, onAgentEvent: vi.fn() });
      realTaskManager.on('task_started', started);
      expect(realTaskManager.getSessionState('session-1').status).toBe('idle');
    } else {
      state.sessionStatus = 'running';
    }
    const service = new SessionAutomationService();
    service.upsert({
      id: 'loop:run-1',
      sourceSessionId: 'session-1',
      type: 'loop',
      status: 'running',
      title: '循环任务',
      sourceRefId: 'run-1',
      config: {
        handoffPrompt: '循环结束，汇总本轮结论。',
        nextStage: { title: '循环完成后继续', prompt: '循环结束，汇总本轮结论。' },
      },
    });

    await service.recordEvent({
      automationId: 'loop:run-1',
      event: 'completed',
      status: 'completed',
      recordStatus: 'completed',
      eventId: 'loop-finalized',
      summary: '循环已完成。',
    });

    await vi.waitFor(() => {
      expect(
        state.messages.some((entry) =>
          typeof (entry.message as { content?: string }).content === 'string' &&
          (entry.message as { content: string }).content.includes('当前会话正忙'),
        ),
      ).toBe(true);
    });
    // 忙会话绝不打断：不调用 startTask / interruptAndContinue。
    expect(state.taskStarts).toHaveLength(0);
    expect(started).not.toHaveBeenCalled();
  });

  it('broadcasts every automation message to the renderer for live visibility', async () => {
    const service = new SessionAutomationService();
    await service.recordCreated({
      id: 'cron:job-1',
      sourceSessionId: 'session-1',
      type: 'cron',
      status: 'active',
      title: '巡检',
      sourceRefId: 'job-1',
    });

    const created = state.broadcasts.find(
      (b) => b.channel === 'sessionAutomation:message',
    );
    expect(created).toBeDefined();
    expect(created?.data).toMatchObject({
      sessionId: 'session-1',
      message: { id: 'automation:created:cron:job-1', isMeta: true },
    });
  });

  describe('listParkedApprovals (B2)', () => {
    it.each(['pending', 'orphaned'] as const)('missing tool stays a valid empty string without an English sentinel (%s)', (status) => {
      state.parkedRows.set('missing-tool', {
        id: 'missing-tool', kind: 'tool_approval', status,
        submittedAt: 1000, coordinatorId: 'session-1',
        payloadJson: JSON.stringify({ sessionId: 'session-1', requestedAt: 1000 }),
      });
      const [item] = new SessionAutomationService().listParkedApprovals();
      expect(item.tool).toBe('');
      expect(`${item.tool}${item.displayTool ?? ''}`).not.toContain('unknown');
    });

    it('id 原样返回（= requestId），拿去 permissionResponse 能命中内存 pending', () => {
      // 停车行 id = parkApproval 写入时的 requestId；listParkedApprovals 不得改写 id，
      // 否则收件箱回传 permissionResponse 会命中不了内存 pending。
      state.parkedRows.set('perm_req_abc', {
        id: 'perm_req_abc',
        kind: 'tool_approval',
        status: 'pending',
        submittedAt: 1000,
        coordinatorId: 'session-xyz',
        payloadJson: JSON.stringify({ sessionId: 'session-xyz', tool: 'mail_send', requestedAt: 1000, riskClass: 'external' }),
      });

      const items = new SessionAutomationService().listParkedApprovals();
      expect(items).toHaveLength(1);
      expect(items[0].id).toBe('perm_req_abc'); // 恒等，回传 permissionResponse 的 requestId
      expect(items[0].sessionId).toBe('session-xyz');
      expect(items[0].tool).toBe('mail_send');
      expect(items[0].riskClass).toBe('external');
      expect(items[0].status).toBe('pending');
    });

    it('orphaned 行进列表但标灰态（不可操作）', () => {
      state.parkedRows.set('perm_orph', {
        id: 'perm_orph',
        kind: 'tool_approval',
        status: 'orphaned',
        submittedAt: 500,
        coordinatorId: 'session-1',
        payloadJson: JSON.stringify({ sessionId: 'session-1', tool: 'bash', requestedAt: 500 }),
      });
      const items = new SessionAutomationService().listParkedApprovals();
      expect(items).toHaveLength(1);
      expect(items[0].status).toBe('orphaned');
    });

    it('directory_access 停车行（request_directory 工具）与 tool_approval 合并进同一列表', () => {
      state.parkedRows.set('perm_dir', {
        id: 'perm_dir',
        kind: 'directory_access',
        status: 'pending',
        submittedAt: 2000,
        coordinatorId: 'session-dir',
        payloadJson: JSON.stringify({
          sessionId: 'session-dir',
          tool: 'request_directory',
          displayTool: '目录访问：/tmp/other-project（只读）· 需要读取兄弟项目的配置',
          requestedAt: 2000,
          riskClass: null,
        }),
      });
      state.parkedRows.set('perm_tool', {
        id: 'perm_tool',
        kind: 'tool_approval',
        status: 'pending',
        submittedAt: 1000,
        coordinatorId: 'session-xyz',
        payloadJson: JSON.stringify({ sessionId: 'session-xyz', tool: 'mail_send', requestedAt: 1000 }),
      });
      const items = new SessionAutomationService().listParkedApprovals();
      expect(items).toHaveLength(2);
      const dirItem = items.find((item) => item.id === 'perm_dir');
      expect(dirItem?.tool).toBe('request_directory');
      expect(dirItem?.displayTool).toContain('/tmp/other-project');
      expect(dirItem?.status).toBe('pending');
    });

    // ①（N-PARKED-APPROVAL-SURVIVE-RESTART-PERSIST）：新字段全 optional，
    // 不带 argsPreview/argsRef 的旧行 payload 照旧解析，收件箱行为不变。
    it('旧 payload（无 argsPreview/argsRef 字段）照旧解析，argsPreview 为 undefined', () => {
      state.parkedRows.set('perm_old', {
        id: 'perm_old',
        kind: 'tool_approval',
        status: 'pending',
        submittedAt: 1000,
        coordinatorId: 'session-old',
        payloadJson: JSON.stringify({
          sessionId: 'session-old',
          tool: 'Bash',
          requestedAt: 1000,
          argsSummary: 'npm test',
        }),
      });
      const items = new SessionAutomationService().listParkedApprovals();
      expect(items).toHaveLength(1);
      expect(items[0].tool).toBe('Bash');
      expect(items[0].argsPreview).toBeUndefined();
    });

    it('payload 带 argsPreview 时透传给收件箱行', () => {
      state.parkedRows.set('perm_prev', {
        id: 'perm_prev',
        kind: 'tool_approval',
        status: 'pending',
        submittedAt: 1000,
        coordinatorId: 'session-prev',
        payloadJson: JSON.stringify({
          sessionId: 'session-prev',
          tool: 'Bash',
          requestedAt: 1000,
          argsRef: { sessionId: 'session-prev', toolCallId: 'toolu_prev' },
          argsPreview: 'npm run gates:fast · ***REDACTED***',
          argsSummary: 'npm run gates:fast · ***REDACTED***' + ' --long-argument'.repeat(40),
        }),
      });
      const items = new SessionAutomationService().listParkedApprovals();
      expect(items).toHaveLength(1);
      expect(items[0].argsPreview).toBe('npm run gates:fast · ***REDACTED***');
      expect(items[0].commandPreview).toBe('npm run gates:fast · ***REDACTED***' + ' --long-argument'.repeat(40));
    });
  });

  describe('listResolvedParkedApprovals', () => {
    const decision = (overrides: Partial<PermissionDecisionRecord>): PermissionDecisionRecord => ({
      id: 1,
      sessionId: 'session-run',
      toolName: 'Bash',
      summary: 'npm run build',
      finalOutcome: 'allow',
      historyOutcome: 'ask-approved',
      reason: 'user',
      durationMs: 10,
      waitMs: 5,
      origin: 'desktop',
      recordedAt: 2_000,
      policyHash: null,
      trace: null,
      ...overrides,
    });

    it('projects an approved parked decision with its short summary and resolution time', () => {
      state.permissionDecisions = [decision({})];

      expect(new SessionAutomationService().listResolvedParkedApprovals('session-run')).toEqual([{
        id: 1,
        decision: 'approved',
        toolName: 'Bash',
        summary: 'npm run build',
        resolvedAt: 2_000,
      }]);
    });

    it('projects a rejected parked decision with its tool name and untouched empty summary', () => {
      state.permissionDecisions = [decision({
        id: 2,
        summary: '',
        finalOutcome: 'deny',
        historyOutcome: 'ask-denied',
        recordedAt: 3_000,
      })];

      expect(new SessionAutomationService().listResolvedParkedApprovals('session-run')).toEqual([{
        id: 2,
        decision: 'rejected',
        toolName: 'Bash',
        summary: '',
        resolvedAt: 3_000,
      }]);
    });

    it('returns no receipt for runs without a human-resolved parked approval', () => {
      state.permissionDecisions = [
        decision({ historyOutcome: 'auto-approve', reason: 'unattended-readonly' }),
        decision({ id: 2, historyOutcome: 'ask-denied', reason: 'timeout', finalOutcome: 'deny' }),
        decision({ id: 3, sessionId: 'another-session' }),
      ];

      expect(new SessionAutomationService().listResolvedParkedApprovals('session-run')).toEqual([]);
    });
  });

  describe('buildCreationMessage card text via recordCreated (N-FIX-AUTOMATION-CREATED-CARD-AT-FREQUENCY-DUP)', () => {
    it('omits "频率：" on one-shot (scheduleType: "at") tasks and shows only a single "下次运行：" line', async () => {
      const service = new SessionAutomationService();
      const targetTs = new Date(2026, 10, 4, 0, 44).getTime();

      await service.recordCreated({
        id: 'cron:job-at',
        sourceSessionId: 'session-1',
        type: 'cron',
        status: 'active',
        title: '给张经理回电话',
        cadenceLabel: '11/04 00:44',
        nextRunAt: targetTs,
        sourceRefId: 'job-at',
        config: { scheduleType: 'at' },
      });

      const content = state.messages.at(-1)?.message.content ?? '';
      expect(content).not.toContain('频率：');
      expect(content.match(/下次运行：/g)).toHaveLength(1);
      expect(content).toBe('自动化已创建：给张经理回电话\n下次运行：11/04 00:44\n创建时状态：已启用');
    });

    it('omits both "频率：" and "下次运行：" when a one-shot task has no nextRunAt', async () => {
      const service = new SessionAutomationService();

      await service.recordCreated({
        id: 'cron:job-at-invalid',
        sourceSessionId: 'session-1',
        type: 'cron',
        status: 'active',
        title: '时间无法解析的一次性任务',
        cadenceLabel: '一次性',
        nextRunAt: undefined,
        sourceRefId: 'job-at-invalid',
        config: { scheduleType: 'at' },
      });

      const content = state.messages.at(-1)?.message.content ?? '';
      expect(content).not.toContain('频率：');
      expect(content).not.toContain('下次运行：');
      expect(content).toBe('自动化已创建：时间无法解析的一次性任务\n创建时状态：已启用');
    });

    it('keeps byte-identical "频率：" and "下次运行：" lines for "every" and "cron" tasks', async () => {
      const service = new SessionAutomationService();
      const targetTs = new Date(2026, 10, 4, 8, 17).getTime();

      await service.recordCreated({
        id: 'cron:job-every',
        sourceSessionId: 'session-1',
        type: 'cron',
        status: 'active',
        title: '每隔三小时巡检',
        cadenceLabel: '每 3 小时',
        nextRunAt: targetTs,
        sourceRefId: 'job-every',
        config: { scheduleType: 'every' },
      });
      expect(state.messages.at(-1)?.message.content).toBe(
        '自动化已创建：每隔三小时巡检\n频率：每 3 小时\n下次运行：11/04 08:17\n创建时状态：已启用',
      );

      await service.recordCreated({
        id: 'cron:job-cron',
        sourceSessionId: 'session-1',
        type: 'cron',
        status: 'active',
        title: '晨会简报',
        cadenceLabel: '每天 08:17',
        nextRunAt: targetTs,
        sourceRefId: 'job-cron',
        config: { scheduleType: 'cron' },
      });
      expect(state.messages.at(-1)?.message.content).toBe(
        '自动化已创建：晨会简报\n频率：每天 08:17\n下次运行：11/04 08:17\n创建时状态：已启用',
      );
    });
  });
});
