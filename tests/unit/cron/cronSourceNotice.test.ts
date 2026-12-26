import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';
import { applySchema } from '../../../src/host/services/core/database/schema';
import type { Logger } from '../../../src/host/services/core/database/schemaHelpers';
import { recordCronAutomationExecution } from '../../../src/host/cron/cronAutomationBridge';
import { sqliteCronEventDecisionStore } from '../../../src/host/cron/cronEventDecisionLedger';
import { CronFailureNoticeGate, notifyCronAgentExecution } from '../../../src/host/cron/cronFailurePolicy';

vi.unmock('better-sqlite3');
const io = vi.hoisted(() => ({
  save: vi.fn(), notify: vi.fn(), language: 'zh', db: null as Database.Database | null,
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => io.db }),
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ addMessageToSession: io.save }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: io.notify },
}));
vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => io.language }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: io.language } }) }),
}));

const job: CronJobDefinition = {
  id: 'job', name: 'Weekly receipts', enabled: true, runsOn: 'local', actionMode: 'auto',
  scheduleType: 'every', schedule: { type: 'every', interval: 1, unit: 'minutes' },
  action: { type: 'agent', agentType: 'default', prompt: 'Send a receipt' },
  metadata: { sourceSessionId: 'source' }, createdAt: 1, updatedAt: 1,
};
const reason = '或在观察记录里手动确认发送。 You need to confirm.';
const execution: CronJobExecution = {
  jobId: job.id, id: 'run', sessionId: 'result', scheduledAt: 1, retryAttempt: 0, status: 'completed',
  result: { digest: { summary: reason, notDone: true, artifacts: [] }, alertReason: reason },
};

beforeEach(() => {
  io.save.mockClear();
  io.notify.mockClear();
  io.language = 'zh';
  const db = io.db = new Database(':memory:');
  applySchema(db, { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger);
  db.exec(`
    INSERT INTO sessions (id,title,model_provider,model_name,created_at,updated_at)
      VALUES ('source','Source','test','test',1,1), ('result','Run','test','test',1,1), ('other','Other','test','test',1,1);
    INSERT INTO cron_jobs (id,name,schedule_type,schedule,action,created_at,updated_at)
      VALUES ('job','Weekly receipts','event','{}','{}',1,1);
    INSERT INTO cron_executions (id,job_id,session_id,status,scheduled_at)
      VALUES ('run','job','result','completed',1);
  `);
});
afterEach(() => { io.db?.close(); });

it.each([
  ['reply_to_event', 'zh', '仅观察 · 动作已记录，未发送。'],
  ['mail_send', 'en', 'Observe only · Action recorded and left unsent.'],
  ['channel_reply', 'zh', '仅观察 · 动作已记录，未发送。'],
])('writes the recorded disposition to the source chat and notification for %s', async (tool, locale, text) => {
  io.language = locale;
  sqliteCronEventDecisionStore.record([{
    jobId: job.id, runId: execution.id, kind: 'action', decision: 'would_act', tool, reason: 'Intercepted',
  }]);
  await recordCronAutomationExecution(job, execution, (value) => value);
  const [session, message] = io.save.mock.calls[0];
  expect(session).toBe('source');
  expect(message.id).toBe('automation:execution:run');
  expect(message.metadata.automation.resultSessionId).toBe('result');
  expect(message.content).toContain(text);
  expect(message.content).not.toMatch(/手动确认发送|need to confirm/);
  notifyCronAgentExecution(job, execution, new CronFailureNoticeGate());
  expect(io.notify.mock.calls[0][0].summary).toBe(text);
});

it('keeps the reason for a trigger decision, another run or mismatched result session', async () => {
  sqliteCronEventDecisionStore.record([
    { jobId: job.id, runId: 'other', kind: 'action', decision: 'would_act', reason: 'Intercepted' },
    { jobId: job.id, runId: 'run', kind: 'event', decision: 'would_act', reason: 'Matched' },
  ]);
  await recordCronAutomationExecution(job, execution, (value) => value);
  expect(io.save.mock.calls[0][1].content).toContain(reason);
  sqliteCronEventDecisionStore.record([
    { jobId: job.id, runId: 'run', kind: 'action', decision: 'would_act', reason: 'Intercepted' },
  ]);
  await recordCronAutomationExecution(job, { ...execution, sessionId: 'other' }, (value) => value);
  expect(io.save.mock.calls[1][1].content).toContain(reason);
});
