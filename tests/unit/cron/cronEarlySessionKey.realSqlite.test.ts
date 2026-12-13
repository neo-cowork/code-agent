// N-FIX-PARKED-APPROVAL-SURVIVE-RESTART-REALRUN-FU2 ①：agent 运行一建会话就把 session_id 落库。
// 真 CronService.triggerJob + 真 executeCronAgentAction + real file-backed SQLite；
// 只有会话创建与 orchestrator 被脚本化（sendMessage 永不返回 = 模型跑到一半进程被杀）。
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import { AgentFailureCode } from '../../../src/shared/contract';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import type { Message } from '../../../src/shared/contract/message';
import { notificationService } from '../../../src/host/services/infra/notificationService';

type RunMessage = Pick<Message, 'role' | 'content' | 'toolCalls' | 'toolResults'>;

const state = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  locale: 'zh',
  modelMessages: undefined as RunMessage[] | undefined,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db }),
}));
vi.mock('../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer: vi.fn(),
  ipcHost: { handle: vi.fn() },
}));
vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: vi.fn(() => fake), logger: fake, default: fake };
});
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: state.locale } }),
  }),
}));
vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: vi.fn(async () => undefined),
    recordEvent: vi.fn(async () => undefined),
    getBySourceRef: vi.fn(() => null),
    upsert: vi.fn(() => undefined),
  }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: vi.fn(), notifyNeedsInput: vi.fn() },
}));
vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async (_def: unknown, _action: unknown, executionId?: string) => ({
    id: `session-of-${executionId}`, workingDirectory: undefined,
  }),
}));
vi.mock('../../../src/host/cron/cronAgentRoleContext', () => ({ buildCronAgentRunOptions: async () => ({}) }));
vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    waitUntilReady: async () => true,
    getOrCreateCurrentOrchestrator: () => ({
      setExecutionTopology: vi.fn(),
      sendMessage: () => state.modelMessages ? Promise.resolve() : new Promise(() => undefined),
      getMessages: () => state.modelMessages ?? [],
    }),
    setWorkingDirectory: vi.fn(),
    whenAgentEventsSettled: async () => undefined,
    releaseSettledSession: vi.fn(),
    cleanup: vi.fn(),
  }),
}));

import { getCronService } from '../../../src/host/cron/cronService';
import { markInterruptedCronExecutions } from '../../../src/host/cron/cronPersistence';

const SCHEMA = `
  CREATE TABLE cron_jobs (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
    schedule_type TEXT NOT NULL, schedule TEXT NOT NULL, action TEXT NOT NULL,
    runs_on TEXT NOT NULL DEFAULT 'local', max_run_budget REAL, max_runs INTEGER,
    run_count INTEGER NOT NULL DEFAULT 0, min_interval_seconds INTEGER NOT NULL DEFAULT 60,
    result_channel TEXT, cloud_job_id TEXT, enabled INTEGER NOT NULL DEFAULT 1,
    max_retries INTEGER DEFAULT 0, retry_delay INTEGER DEFAULT 5000, timeout INTEGER DEFAULT 60000,
    tags TEXT, metadata TEXT DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE cron_executions (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL, session_id TEXT, status TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER, duration INTEGER,
    result TEXT, error TEXT, retry_attempt INTEGER NOT NULL DEFAULT 0, exit_code INTEGER,
    trigger_json TEXT, cost_usd REAL, push_note TEXT, flat_fee INTEGER,
    FOREIGN KEY (job_id) REFERENCES cron_jobs(id) ON DELETE CASCADE
  );
`;

let dir: string;
beforeEach(() => {
  state.locale = 'zh';
  state.modelMessages = undefined;
  vi.mocked(notificationService.notifyTaskComplete).mockClear();
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cron-early-session-')));
  state.db = new Database(path.join(dir, 'cron.db'));
  state.db.pragma('foreign_keys = ON');
  state.db.exec(SCHEMA);
});
afterEach(() => {
  vi.unstubAllEnvs();
  state.db?.close();
  state.db = null;
  rmSync(dir, { recursive: true, force: true });
});

describe('cron 执行在停车/运行中被杀前已持久化 session key', () => {
  it('① running 行 + 会话已建 + 从未完成 → markInterruptedCronExecutions 后 session_id 仍在 SQLite 文件里', async () => {
    const service = getCronService();
    const job = await service.createJob({
      name: '早存 session',
      scheduleType: 'every',
      schedule: { type: 'every', interval: 12, unit: 'hours' },
      action: { type: 'agent', agentType: 'default', prompt: 'x' },
      enabled: true,
    });

    void service.triggerJob(job.id); // 不等：永远不会返回
    let row: { id: string; status: string; session_id: string | null } | undefined;
    for (let i = 0; i < 100; i += 1) {
      row = state.db!.prepare('SELECT id, status, session_id FROM cron_executions WHERE job_id = ?').get(job.id) as typeof row;
      if (row?.session_id) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    console.log(`[ROW before restart] ${JSON.stringify(row)}`);
    expect(row?.status).toBe('running');
    expect(row?.session_id).toBe(`session-of-${row?.id}`);

    await markInterruptedCronExecutions(); // 重启后的启动扫描
    const after = state.db!.prepare('SELECT status, session_id FROM cron_executions WHERE job_id = ?').get(job.id);
    console.log(`[ROW after restart] ${JSON.stringify(after)}`);
    expect(after).toEqual({ status: 'interrupted', session_id: `session-of-${row?.id}` });
  });
});


const approvalDenied = {
  toolCallId: 'memory',
  success: false,
  metadata: {
    failureCode: AgentFailureCode.PermissionDenied,
    hostReason: { code: HostReasonCode.PermissionDeniedByUser },
  },
};
const memorySaved = {
  toolCallId: 'memory',
  success: true,
  output: 'Memory saved: private-note.md',
  metadata: { action: 'write', filename: 'private-note.md', description: 'Private note contents' },
};
const saveMessages = (result: Message['toolResults']): RunMessage[] => [
  { role: 'assistant', content: '', toolCalls: [
    { id: 'memory', name: 'MemoryWrite', arguments: { action: 'write', filename: 'private-note.md' } },
  ] },
  { role: 'tool', content: '', toolResults: result },
];
const readMessages = (success: boolean): RunMessage[] => [
  { role: 'assistant', content: '', toolCalls: [
    { id: 'read', name: 'Read', arguments: { file_path: 'bill.csv' } },
  ] },
  { role: 'tool', content: '', toolResults: [{ toolCallId: 'read', success, output: success ? 'Computer Store,1280' : '' }] },
];
const discoveryMessages: RunMessage[] = [
  { role: 'assistant', content: '', toolCalls: [
    { id: 'discovery', name: 'ToolSearch', arguments: { query: 'select:MemoryWrite' } },
  ] },
  { role: 'tool', content: '', toolResults: [
    { toolCallId: 'discovery', success: true, output: 'MemoryWrite is available' },
  ] },
];
// realrun184/02: an approved listing command and the bill read in one batch, then the declined save.
const approvedListingAndReadMessages: RunMessage[] = [
  { role: 'assistant', content: '', toolCalls: [
    { id: 'bash', name: 'Bash', arguments: { command: 'ls -la billing && wc -l billing/bill.csv' } },
    { id: 'read', name: 'Read', arguments: { file_path: 'billing/bill.csv' } },
  ] },
  { role: 'tool', content: '', toolResults: [
    { toolCallId: 'bash', success: true, output: 'bill.csv\n       5 billing/bill.csv\n',
      metadata: { executionStarted: true, userApproved: true } },
    { toolCallId: 'read', success: true, output: '项目,金额\n办公用品,240\n快递费,85\n印刷服务,1280\n软件续费,790\n' },
  ] },
];
// The r1 real run: the report text was written, a successful check found no pandoc, so no PDF.
const reportWrittenExportSkippedMessages: RunMessage[] = [
  { role: 'assistant', content: '', toolCalls: [
    { id: 'report', name: 'Write', arguments: { file_path: 'billing/report.md', content: '# 账单核查\n印刷服务 1280 元\n' } },
    { id: 'pandoc', name: 'Bash', arguments: { command: 'which pandoc; echo "exit=$?"' } },
  ] },
  { role: 'tool', content: '', toolResults: [
    { toolCallId: 'report', success: true, output: 'Created file: billing/report.md (19 chars)',
      metadata: { outputPath: 'billing/report.md', userApproved: true } },
    { toolCallId: 'pandoc', success: true, output: 'exit=1\n', metadata: { executionStarted: true, userApproved: true } },
  ] },
];
const declinedSaveMessages: RunMessage[] = saveMessages([{
  ...approvalDenied,
  metadata: {
    ...approvalDenied.metadata,
    executionStarted: false,
    denialSource: 'user',
    hostReason: { code: HostReasonCode.PermissionDeniedByUser, metadata: { toolName: 'MemoryWrite' } },
  },
}]);

/** Lets the production call reach the real notification service (dry run) so the banner title is asserted too. */
async function deliverNextCompletionForReal() {
  const actual = await vi.importActual<typeof import('../../../src/host/services/infra/notificationService')>(
    '../../../src/host/services/infra/notificationService',
  );
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  actual.notificationService.clearRecentNotifications();
  vi.mocked(notificationService.notifyTaskComplete).mockImplementationOnce(
    (data, options) => actual.notificationService.notifyTaskComplete(data, options),
  );
  return () => actual.notificationService.getRecentNotifications();
}

async function triggerWithMessages(name: string, messages: RunMessage[], reply: string) {
  state.modelMessages = [...messages, { role: 'assistant', content: reply }];
  const service = getCronService();
  const job = await service.createJob({
    name,
    scheduleType: 'every',
    schedule: { type: 'every', interval: 12, unit: 'hours' },
    action: { type: 'agent', agentType: 'default', prompt: name },
    enabled: true,
  });
  const execution = await service.triggerJob(job.id);
  expect(execution?.status).toBe('completed');
  const stored = state.db!.prepare('SELECT result FROM cron_executions WHERE id = ?').get(execution?.id) as { result: string };
  return { execution, result: JSON.parse(stored.result) as Record<string, unknown> };
}

it('replays the project bill digest with a counted item breakdown', async () => {
  state.locale = 'zh';
  const recentBanners = await deliverNextCompletionForReal();
  const { result } = await triggerWithMessages('账单复核', [
    ...approvedListingAndReadMessages, ...discoveryMessages, ...declinedSaveMessages,
  ], `<cron_summary>
urgency: fyi
结果摘要：账单文件共 5 行，含 4 个计费项目；其中单笔超过 1000 元的只有印刷服务 1280 元，其余三项分别为办公用品 240 元、快递费 85 元、软件续费 790 元。你拒绝了把「单笔超过 1000 元需列明项目和金额」这条规则记入项目记忆的请求，因此该规则未被保存，明细已在正文中直接给出。账单文件本身只做了查看，未做任何改动。
本次没有创建或修改任何文件。
</cron_summary>`);
  const expected = '其中单笔超过 1000 元的只有印刷服务 1280 元，其余三项分别为办公用品 240 元、快递费 85 元、软件续费 790 元。';
  expect(result.readFinding).toBe(expected);
  const [banner] = recentBanners();
  console.log(`[project digest] ${JSON.stringify({ readFinding: result.readFinding, body: banner?.body })}`);
  expect(banner?.title.startsWith('任务完成 - ')).toBe(true);
  expect(banner?.body.split(/\s+耗时:/)[0]).toBe(expected);
});

describe.each([
  {
    locale: 'en',
    name: 'Check bill',
    finding: 'One charge exceeded 1,000: Computer Store, 1,280.',
    saved: 'Saved to memory.',
    refusal: 'You declined to save the note',
    sameSentence: ', but ',
    preparation: 'I successfully read bill.csv.',
    noChanges: 'No changes were made.',
    notSaved: 'The memory change was not approved.',
    rowCount: 'Bill review complete: the file has 5 rows, including 1 header row and 4 charges.',
    separateFinding: 'Only Printing Services exceeded 1000, at 1280.',
    separateFindingRest: '',
    countedThenFinding: 'I checked the bill and found 5 rows in total — one header row plus 4 charges.',
    countedThenFindingResult: 'Only one charge is over 1000: Printing services, at exactly 1280.',
    reviewCounts: ['The CSV file contains 5 rows.', 'I found 5 rows in total.', 'It has 5 rows.', 'Summary: 5 rows.'],
    amountFirst: 'Printing Services exceeded 1280 yuan: 5 rows.',
    fileCounts: ['bill.csv has 5 rows (1 header, 4 records).', 'bill.csv has 5 rows, 1 header and 4 expense records.'],
    fileFinding: 'Only one charge exceeded 1000 yuan: Printing Services, 1280 yuan.',
    fileEnding: 'You declined to save the rule to memory.\nThis run only checked the bill and created or changed no files.',
    mixed: 'Of 5 rows, Printing Services exceeded the limit at 1280 yuan.',
    billFinding: 'Checked all 4 charges: only Printing Services is over 1000, at 1280',
    billRest: '; the other three (Office Supplies 240, Courier 85, Software Renewal 790) are under the limit.\n\n'
      + 'You declined saving the rule for charges over 1000 to project memory, so the rule was not recorded.',
    doneTitle: 'Task completed',
    incompleteTitle: 'Task incomplete',
    exportFailed: 'Exporting the report to PDF failed, so no report file was made.',
    exportSkipped: 'The report was written as text, but pandoc is not installed here, so it could not be exported to PDF.',
  },
  {
    locale: 'zh',
    name: '检查账单',
    finding: '有一笔超过 1000 元：电脑城，1280 元。',
    saved: '已保存到记忆。',
    refusal: '你拒绝了保存记忆',
    sameSentence: '，但',
    preparation: '我已读取账单。',
    noChanges: '本次没有创建或修改文件。',
    notSaved: '这次没有获准更改记忆。',
    rowCount: '账单核对已完成：文件共 5 行，含 1 行表头和 4 笔账单。',
    separateFinding: '逐笔检查后，只有「印刷服务」这一笔超过 1000 元，准确金额为 1280 元',
    separateFindingRest: '；其余三笔分别是办公用品 240 元、快递费 85 元、软件续费 790 元，都在 1000 元以内。账单文件没有被改动。\n\n'
      + '另外，你拒绝了把「单笔超过 1000 元需列明项目和金额」这条规则保存进项目记忆的申请，'
      + '因此该规则未被保存，本次仅跳过了这一步，账单核对结果不受影响。',
    countedThenFinding: '账单已核对完成：共 5 行，表头 1 行、数据 4 行；',
    countedThenFindingResult: '单笔超过 1000 元的只有印刷服务 1280 元。',
    reviewCounts: ['核对结果：共 5 行。', '检查完毕：文件共 5 行。'],
    amountFirst: '印刷服务 1280 元超线：共 5 行。',
    fileCounts: [
      'bill.csv 共 5 行（含表头，4 条消费记录）。',
      '账单 bill.csv 共有 5 行（含 1 行表头，4 条支出记录）。',
      '账单.csv 共 5 行（含 1 表头，4 条账单记录）。',
      'bill.csv 共 5 行（含表头，4 笔消费）。',
      '结果摘要：已读完账单文件，共 5 行、4 条消费记录。',
      'bill.csv 共 5 行（1 行表头 + 4 条记录）。',
    ],
    fileFinding: '单笔超过 1000 元的项目只有 1 笔：印刷服务，1280 元',
    fileEnding: '你拒绝了把「单笔超过 1000 元需列明项目和金额」保存到项目记忆。\n本次运行只做了查看和核对，没有创建或修改任何文件。',
    mixed: '共 5 行，其中印刷服务 1280 元超线。',
    // Verbatim cron_summary body of realrun184/02.
    billFinding: '账单已逐笔核对完成：共 4 笔支出，其中单笔超过 1000 元的只有「印刷服务」一项，金额 1280 元',
    billRest: '；其余三笔分别为办公用品 240 元、快递费 85 元、软件续费 790 元，均未超额。账单文件未做任何修改。\n\n'
      + '你拒绝了把「单笔超过 1000 元需列明项目和金额」这条规则保存到项目记忆的申请，因此该规则未被记录，'
      + '以后核对账单时不会自动按此口径执行。本次没有创建或修改任何文件。',
    doneTitle: '任务完成',
    incompleteTitle: '任务未完成',
    exportFailed: '报告导出为 PDF 时失败了，所以没有生成报告文件。',
    exportSkipped: '报告已写成文字版，但这台电脑没有装 pandoc，所以没能导出成 PDF。',
  },
])('scheduled memory outcomes ($locale)', ({
  locale, name, finding, saved, refusal, sameSentence, preparation, noChanges, notSaved,
  rowCount, separateFinding, separateFindingRest, countedThenFinding, countedThenFindingResult,
  reviewCounts, amountFirst, fileCounts, fileFinding, fileEnding, mixed, billFinding, billRest, doneTitle, incompleteTitle, exportFailed, exportSkipped,
}) => {
  beforeEach(() => { state.locale = locale; });

  it('reports a confirmed memory-only save even without a summary', async () => {
    const { execution, result } = await triggerWithMessages(name, [
      ...discoveryMessages, ...saveMessages([memorySaved]),
    ], 'Private note contents');
    expect(result).toMatchObject({ memorySaved: true, digest: { artifacts: [] } });
    expect(notificationService.notifyTaskComplete).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: execution?.sessionId, summary: saved, succeeded: true }),
      expect.anything(),
    );
  });

  it.each(['finding first', 'refusal first', 'same sentence'])('keeps the finding and urgency with %s', async (order) => {
    const period = locale === 'en' ? '.' : '。';
    const summary = order === 'finding first' ? finding
      : order === 'refusal first' ? `${refusal}${period} ${finding}`
        : `${refusal}${sameSentence}${finding}`;
    const { execution, result } = await triggerWithMessages(name, [
      ...readMessages(true), ...saveMessages([approvalDenied]),
    ], `<cron_summary>
urgency: must_today
${summary}
</cron_summary>`);
    expect(result).toMatchObject({
      urgency: 'must_today',
      readFinding: finding,
      declinedMemorySave: { count: 1, steps: [{ tool: 'MemoryWrite', reason: 'user' }] },
    });
    expect(result).not.toHaveProperty('permissionDenied');
    const [notice, options] = vi.mocked(notificationService.notifyTaskComplete).mock.calls[0];
    expect(notice).toMatchObject({ sessionId: execution?.sessionId, summary: finding, succeeded: true });
    expect(notice).not.toHaveProperty('incomplete');
    expect(options?.urgent).toBe(true);
  });

  it('reports a declined memory save after an automatic retry skip', async () => {
    const skippedRetry = {
      ...approvalDenied,
      toolCallId: 'retry',
      metadata: {
        ...approvalDenied.metadata,
        hostReason: { code: HostReasonCode.PermissionSkippedAfterUserDenial },
      },
    };
    const { result } = await triggerWithMessages(name, [
      ...readMessages(true), ...saveMessages([approvalDenied]),
      { role: 'assistant', content: '', toolCalls: [
        { id: 'retry', name: 'MemoryWrite', arguments: { action: 'write', filename: 'private-note.md' } },
      ] },
      { role: 'tool', content: '', toolResults: [skippedRetry] },
    ], `<cron_summary>
${refusal}${locale === 'en' ? '.' : '。'} ${finding}
</cron_summary>`);

    expect(result).toMatchObject({
      declinedMemorySave: { count: 1, steps: [{ tool: 'MemoryWrite', reason: 'user' }] },
    });
    expect(result).not.toHaveProperty('permissionDenied');
  });

  it('keeps the finding and completed banner when outcome: not_done follows a declined optional memory save', async () => {
    const period = locale === 'en' ? '.' : '。';
    const { execution, result } = await triggerWithMessages(name, [
      ...readMessages(true), ...saveMessages([approvalDenied]),
    ], `<cron_summary>
urgency: must_today
${finding}
${refusal}${period}
outcome: not_done
</cron_summary>`);
    expect(result).toMatchObject({
      urgency: 'must_today',
      readFinding: finding,
      declinedMemorySave: { count: 1, steps: [{ tool: 'MemoryWrite', reason: 'user' }] },
    });
    expect(result).not.toHaveProperty('permissionDenied');
    expect(result.digest).not.toHaveProperty('notDone');
    const [notice, options] = vi.mocked(notificationService.notifyTaskComplete).mock.calls[0];
    console.log(`[notifyTaskComplete ${locale}] ${JSON.stringify({ notice, options })}`);
    expect(notice).toMatchObject({ sessionId: execution?.sessionId, summary: finding, succeeded: true });
    expect(notice).not.toHaveProperty('incomplete');
    expect(options?.urgent).toBe(true);
  });

  it.each([
    { scenario: 'inline finding', summary: `${billFinding}${billRest}`, expectedFinding: billFinding },
    {
      scenario: 'row count before finding',
      summary: `${rowCount}${locale === 'en' ? ' ' : ''}${separateFinding}${separateFindingRest}\n${notSaved}`,
      expectedFinding: separateFinding,
    },
    {
      scenario: 'header and data counts before finding',
      summary: `${countedThenFinding}${locale === 'en' ? ' ' : ''}${countedThenFindingResult}\n${notSaved}`,
      expectedFinding: countedThenFindingResult,
    },
    ...reviewCounts.map(count => ({
      scenario: `review tally ${count}`,
      summary: `${count}\n${fileFinding}\n${fileEnding}`,
      expectedFinding: fileFinding,
    })),
    {
      scenario: 'amount before tally',
      summary: `${amountFirst}\n${separateFinding}\n${fileEnding}`,
      expectedFinding: amountFirst,
    },
    ...fileCounts.map(count => ({
      scenario: `filename tally ${count}`,
      summary: `${count}\n${fileFinding}${locale === 'zh' ? '；其余三笔均未超额。' : ''}\n${fileEnding}`,
      expectedFinding: fileFinding,
    })),
    { scenario: 'mixed tally and finding', summary: `${mixed}\n${fileEnding}`, expectedFinding: mixed },
    ...(locale === 'zh' ? [
      {
        scenario: 'filename and record counts before finding',
        summary: `bill.csv 共 5 行（含表头，4 条消费记录）。\n单笔超过 1000 元的项目只有 1 笔：印刷服务，1280 元；其余三项均未超线。\n${notSaved}`,
        expectedFinding: '单笔超过 1000 元的项目只有 1 笔：印刷服务，1280 元',
      },
      {
        scenario: 'filename and actual record count before finding',
        summary: `bill.csv 共 5 行（含表头，实际 4 条记录）。\n单笔超过 1000 元的只有 1 项：印刷服务，1280 元。\n${notSaved}`,
        expectedFinding: '单笔超过 1000 元的只有 1 项：印刷服务，1280 元。',
      },
      {
        scenario: 'header plus expense count before finding',
        summary: `账单文件共 5 行（1 行表头 + 4 笔费用）。\n单笔超过 1000 元的只有一笔：印刷服务，1280 元。\n${notSaved}`,
        expectedFinding: '单笔超过 1000 元的只有一笔：印刷服务，1280 元。',
      },
      {
        scenario: 'filename and count with a finding in the same sentence',
        summary: `明细.csv 共 5 行，其中印刷服务 1280 元。\n${notSaved}`,
        expectedFinding: '明细.csv 共 5 行，其中印刷服务 1280 元。',
      },
    ] : []),
    { scenario: 'row count only', summary: `${rowCount}\n${notSaved}`, expectedFinding: rowCount },
  ])('keeps the result and completed banner after an approved command and declined optional save ($scenario)', async ({
    summary, expectedFinding,
  }) => {
    const recentBanners = await deliverNextCompletionForReal();
    const { execution, result } = await triggerWithMessages(name, [
      ...approvedListingAndReadMessages, ...discoveryMessages, ...declinedSaveMessages,
    ], `<cron_summary>
urgency: fyi
${summary}
outcome: not_done
</cron_summary>`);
    expect(result).toMatchObject({
      urgency: 'fyi',
      readFinding: expectedFinding,
      declinedMemorySave: { count: 1, steps: [{ tool: 'MemoryWrite', reason: 'user' }] },
    });
    expect(result.declinedMemorySave).toEqual({ count: 1, steps: [{ tool: 'MemoryWrite', summary: 'MemoryWrite', reason: 'user' }] });
    expect(result).not.toHaveProperty('permissionDenied');
    expect(result.digest).not.toHaveProperty('notDone');
    const [notice] = vi.mocked(notificationService.notifyTaskComplete).mock.calls[0];
    expect(notice).toMatchObject({ sessionId: execution?.sessionId, summary: expectedFinding, succeeded: true });
    expect(notice).not.toHaveProperty('incomplete');
    const [banner] = recentBanners();
    console.log(`[banner ${locale}] ${JSON.stringify({ title: banner?.title, body: banner?.body })}`);
    expect(banner?.title.startsWith(`${doneTitle} - `)).toBe(true);
    expect(banner?.body).toContain(expectedFinding);
    expect(banner?.body.split(/\s+(?:耗时|Duration):/)[0]).toBe(expectedFinding);
  });

  // Desktop run 3, with the private working directory replaced by a relative path.
  const countLines = `cd "billing" && wc -l bill.csv && echo "---" && awk 'NF>0' bill.csv | wc -l`;
  it.each([
    { scenario: 'approved counts', command: countLines, success: true, approved: true, complete: true },
    { scenario: 'redirect', command: `${countLines} > total.txt`, success: true, approved: true, complete: false },
    { scenario: 'write before counts', command: `touch out && ${countLines}`, success: true, approved: true, complete: false },
    { scenario: 'different awk program', command: countLines.replace('NF>0', '{print > "out"}'), success: true, approved: true, complete: false },
    { scenario: 'count failure', command: countLines, success: false, approved: true, complete: false },
    { scenario: 'missing approval', command: countLines, success: true, approved: false, complete: false },
  ])('settles compound line count and declined save ($scenario)', async ({ command, success, approved, complete }) => {
    const tally = locale === 'zh' ? 'bill.csv 共 5 行（含表头，实际 4 条记录）。' : rowCount;
    const detail = locale === 'zh' ? '单笔超过 1000 元的只有 1 项：印刷服务，1280 元。' : separateFinding;
    const recentBanners = await deliverNextCompletionForReal();
    const { result } = await triggerWithMessages(name, [
      { role: 'assistant', content: '', toolCalls: [
        { id: 'list', name: 'Bash', arguments: { command: 'ls -la "billing"' } },
      ] },
      { role: 'tool', content: '', toolResults: [
        { toolCallId: 'list', success: true, output: 'bill.csv', metadata: { executionStarted: true, userApproved: true } },
      ] },
      ...readMessages(true),
      { role: 'assistant', content: '', toolCalls: [{ id: 'count', name: 'Bash', arguments: { command } }] },
      { role: 'tool', content: '', toolResults: [
        { toolCallId: 'count', success, metadata: { executionStarted: true, userApproved: approved } },
      ] },
      ...declinedSaveMessages,
    ], `<cron_summary>
urgency: fyi
${tally}
${detail}
${notSaved}
outcome: not_done
</cron_summary>`);
    if (complete) {
      expect(result).toMatchObject({
        declinedMemorySave: { count: 1, steps: [{ tool: 'MemoryWrite', reason: 'user' }] },
        readFinding: detail,
      });
      expect(result.digest).not.toHaveProperty('notDone');
      expect(recentBanners()[0]?.body).toContain(detail);
      expect(recentBanners()[0]?.title.startsWith(`${doneTitle} - `)).toBe(true);
    } else {
      expect(result).not.toHaveProperty('declinedMemorySave');
      expect(result.digest).toMatchObject({ notDone: true });
    }
  });

  it.each(['required save', 'second denial'])('keeps incomplete after an approved command with %s', async (scenario) => {
    const recentBanners = await deliverNextCompletionForReal();
    const timedOutCommand: RunMessage[] = scenario === 'second denial' ? [
      { role: 'assistant', content: '', toolCalls: [
        { id: 'late', name: 'Bash', arguments: { command: 'cp billing/bill.csv archive/' } },
      ] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'late', success: false, metadata: {
        failureCode: AgentFailureCode.PermissionDenied, hostReason: { code: HostReasonCode.PermissionDeniedTimeout },
      } }] },
    ] : [];
    const { result } = await triggerWithMessages(name, [
      ...approvedListingAndReadMessages, ...discoveryMessages, ...declinedSaveMessages, ...timedOutCommand,
    ], `<cron_summary>
urgency: fyi
${scenario === 'required save' ? `${refusal}${locale === 'en' ? '.' : '。'}` : `${billFinding}${billRest}`}
outcome: not_done
</cron_summary>`);
    expect(result.digest).toMatchObject({ notDone: true });
    expect(result).not.toHaveProperty('declinedMemorySave');
    expect(result).not.toHaveProperty('readFinding');
    expect(notificationService.notifyTaskComplete).toHaveBeenCalledWith(
      expect.objectContaining({ succeeded: true, incomplete: true }),
      expect.anything(),
    );
    expect(recentBanners()[0]?.title.startsWith(`${incompleteTitle} - `)).toBe(true);
  });

  it.each(['after', 'without'])('keeps incomplete when the report export failed %s an approved listing', async (listing) => {
    const recentBanners = await deliverNextCompletionForReal();
    const failedExport: RunMessage[] = [
      { role: 'assistant', content: '', toolCalls: [
        { id: 'export', name: 'Bash', arguments: { command: 'pandoc billing/report.md -o billing/report.pdf' } },
      ] },
      { role: 'tool', content: '', toolResults: [{
        toolCallId: 'export', success: false,
        error: 'Command failed with exit code 1\n[stderr]: pandoc: billing/report.md: withBinaryFile: does not exist',
        metadata: { executionStarted: true, userApproved: true },
      }] },
    ];
    const { result } = await triggerWithMessages(name, [
      ...(listing === 'after' ? approvedListingAndReadMessages : readMessages(true)),
      ...failedExport, ...discoveryMessages, ...declinedSaveMessages,
    ], `<cron_summary>
urgency: fyi
${billFinding}${billRest}
${exportFailed}
outcome: not_done
</cron_summary>`);
    expect(result.digest).toMatchObject({ notDone: true });
    expect(result).not.toHaveProperty('declinedMemorySave');
    expect(result).not.toHaveProperty('readFinding');
    expect(notificationService.notifyTaskComplete).toHaveBeenCalledWith(
      expect.objectContaining({ succeeded: true, incomplete: true }),
      expect.anything(),
    );
    expect(recentBanners()[0]?.title.startsWith(`${incompleteTitle} - `)).toBe(true);
  });

  it.each(['with', 'without'])('keeps incomplete when the run also wrote a report, %s an artifact line, but could not export it', async (artifactLine) => {
    const recentBanners = await deliverNextCompletionForReal();
    const period = locale === 'en' ? '.' : '。';
    const { result } = await triggerWithMessages(name, [
      ...approvedListingAndReadMessages, ...reportWrittenExportSkippedMessages,
      ...discoveryMessages, ...declinedSaveMessages,
    ], [
      '<cron_summary>',
      'urgency: fyi',
      `${billFinding}${period}`,
      exportSkipped,
      `${refusal}${period}`,
      ...(artifactLine === 'with' ? ['artifact: billing/report.md'] : []),
      'outcome: not_done',
      '</cron_summary>',
    ].join('\n'));
    expect(result.digest).toMatchObject({ notDone: true, artifacts: artifactLine === 'with' ? ['billing/report.md'] : [] });
    expect(result).not.toHaveProperty('declinedMemorySave');
    expect(result).not.toHaveProperty('readFinding');
    expect(notificationService.notifyTaskComplete).toHaveBeenCalledWith(
      expect.objectContaining({ succeeded: true, incomplete: true }),
      expect.anything(),
    );
    expect(recentBanners()[0]?.title.startsWith(`${incompleteTitle} - `)).toBe(true);
  });

  it('keeps incomplete after an approved command that is not a read-only probe', async () => {
    const recentBanners = await deliverNextCompletionForReal();
    const period = locale === 'en' ? '.' : '。';
    const { result } = await triggerWithMessages(name, [
      { role: 'assistant', content: '', toolCalls: [
        { id: 'archive', name: 'Bash', arguments: { command: 'cp billing/bill.csv billing/archive/bill.csv' } },
      ] },
      { role: 'tool', content: '', toolResults: [
        { toolCallId: 'archive', success: true, output: '', metadata: { executionStarted: true, userApproved: true } },
      ] },
      ...readMessages(true), ...discoveryMessages, ...declinedSaveMessages,
    ], `<cron_summary>
urgency: fyi
${billFinding}${period}
${refusal}${period}
outcome: not_done
</cron_summary>`);
    expect(result.digest).toMatchObject({ notDone: true });
    expect(result).not.toHaveProperty('declinedMemorySave');
    expect(result).not.toHaveProperty('readFinding');
    expect(recentBanners()[0]?.title.startsWith(`${incompleteTitle} - `)).toBe(true);
  });

  it.each(['refusal only', 'refusal and read acknowledgement'])('keeps the original denial with %s', async (scenario) => {
    const period = locale === 'en' ? '.' : '。';
    const summary = scenario === 'refusal only' ? `${refusal}${period}`
      : `${preparation} ${refusal}${period} ${noChanges}`;
    const { execution, result } = await triggerWithMessages(name, [
      ...readMessages(true), ...saveMessages([approvalDenied]),
    ], `<cron_summary>
urgency: must_today
${summary}
</cron_summary>`);
    expect(result).toMatchObject({
      urgency: 'fyi',
      permissionDenied: { count: 1, steps: [{ tool: 'MemoryWrite', reason: 'user' }] },
    });
    expect(result).not.toHaveProperty('declinedMemorySave');
    expect(result).not.toHaveProperty('readFinding');
    expect(notificationService.notifyTaskComplete).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: execution?.sessionId, summary: notSaved, incomplete: true }),
      expect.objectContaining({ urgent: false }),
    );
  });

  it.each(['deny only', 'failed read', 'missing digest', 'unsafe digest', 'refusal only with not_done'])(
    'keeps the incomplete treatment with %s',
    async (scenario) => {
      const period = locale === 'en' ? '.' : '。';
      const read = scenario === 'deny only' ? [] : readMessages(scenario !== 'failed read');
      const body = scenario === 'unsafe digest' ? 'MemoryWrite | raw'
        : scenario === 'refusal only with not_done' ? `${refusal}${period}`
          : finding;
      const summary = [
        '<cron_summary>',
        'urgency: must_today',
        body,
        ...(scenario === 'refusal only with not_done' ? ['outcome: not_done'] : []),
        '</cron_summary>',
      ].join('\n');
      const reply = scenario === 'missing digest' ? finding : summary;
      const { result } = await triggerWithMessages(name, [...read, ...saveMessages([approvalDenied])], reply);
      expect(result).toMatchObject({ permissionDenied: { count: 1 }, urgency: 'fyi' });
      if (scenario === 'refusal only with not_done') {
        expect(result.digest).toMatchObject({ notDone: true });
      }
      expect(result).not.toHaveProperty('memorySaved');
      expect(result).not.toHaveProperty('declinedMemorySave');
      expect(result).not.toHaveProperty('readFinding');
      expect(notificationService.notifyTaskComplete).toHaveBeenCalledWith(
        expect.objectContaining({ incomplete: true }),
        expect.objectContaining({ urgent: false }),
      );
    },
  );

  it('keeps incomplete when the memory save was approved but outcome: not_done is written', async () => {
    const { execution, result } = await triggerWithMessages(name, [
      ...discoveryMessages, ...saveMessages([memorySaved]),
    ], `<cron_summary>
urgency: must_today
${saved}
outcome: not_done
</cron_summary>`);
    expect(result).toMatchObject({
      urgency: 'must_today',
      digest: { notDone: true, artifacts: [] },
    });
    expect(result).not.toHaveProperty('memorySaved');
    expect(result).not.toHaveProperty('declinedMemorySave');
    expect(result).not.toHaveProperty('readFinding');
    expect(notificationService.notifyTaskComplete).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: execution?.sessionId, summary: saved, incomplete: true }),
      expect.objectContaining({ urgent: true }),
    );
  });
});
