// @vitest-environment node
// Found in the live English run: the history shortens long file text, so a Write above about 270 characters
// kept its "Approve and continue" button, and tapping it did nothing. Real executor, real approval island,
// real SQLite and the real late-approval entry; only the 30 minutes and the model turn are simulated.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import type { AppSettings } from '../../../src/shared/contract/settings';

vi.unmock('better-sqlite3');

const state = vi.hoisted(() => ({
  db: null as import('better-sqlite3').Database | null,
  repo: null as import('../../../src/host/services/core/repositories/PendingApprovalRepository').PendingApprovalRepository | null,
  messages: [] as unknown[],
  cwd: '',
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    isReady: true,
    getDb: () => state.db,
    getPendingApprovalRepo: () => state.repo,
    getMessages: () => state.messages,
    getSession: (id: string) => (id === 'late-long-file' ? { id, workingDirectory: state.cwd } : null),
  }),
}));

vi.mock('../../../src/host/services/infra/notificationService', () => ({ notificationService: { notifyTaskComplete: vi.fn(), notifyNeedsInput: vi.fn() } }));

import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { sanitizeToolCallsForHistory } from '../../../src/host/agent/messageHandling/converter';
import { declineLateApprovalContinuation } from '../../../src/host/cron/cronApprovalContinuation';
import { loadCronExecutionById } from '../../../src/host/cron/cronPersistence';
import { replayDeniedApproval } from '../../../src/host/cron/replayDeniedApproval';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { INTERACTION_TIMEOUTS } from '../../../src/shared/constants';

const SESSION = 'late-long-file';
const EXECUTION = 'run-long-file';
const LONG_TEXT = Array.from({ length: 12 }, (_, i) => `Line ${i + 1}: 18 of 24 import flows passed, 6 remain to be checked this week.`).join('\n');

let dir: string;

/** Runs one tool call through the real executor and leaves it unanswered for the full 30 minutes. */
async function timeOut(tool: string, args: Record<string, unknown>, callId = 'call-long'): Promise<string> {
  const island = new OrchestratorPermissionIsland({
    getSettings: () => ({ permissions: { autoApprove: { read: true, write: false, execute: false, network: false }, blockedCommands: [], devModeAutoApprove: false } } as unknown as AppSettings),
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'async_agent',
    hasApprovalUi: () => false,
    onEvent: vi.fn(),
    injectedPendingApprovalRepo: state.repo!,
  });
  const executor = new ToolExecutor({
    requestPermission: ((request: Parameters<typeof island.requestPermission>[0]) => island.requestPermission({ ...request, forceConfirm: true })) as never,
    workingDirectory: state.cwd,
  });
  executor.setAuditEnabled(false);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const run = executor.execute(tool, args, { sessionId: SESSION, currentToolCallId: callId });
  await vi.waitFor(() => expect(island.listPendingRequests()).toHaveLength(1), { timeout: 5_000 });
  const approvalId = island.listPendingRequests()[0]!.id;
  await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.UNATTENDED_PARKED_APPROVAL_DEGRADE);
  const denied = await run;
  vi.useRealTimers();
  expect(denied.success).toBe(false);

  state.messages.push(
    { id: `m-${callId}`, role: 'assistant', content: '', timestamp: 1, toolCalls: sanitizeToolCallsForHistory([{ id: callId, name: tool, arguments: args }]) },
    { id: `r-${callId}`, role: 'tool', content: 'denied', timestamp: 2, toolResults: [{ toolCallId: callId, success: false, error: 'denied' }] },
  );
  state.db!.prepare('INSERT INTO cron_executions (id, job_id, session_id, status, scheduled_at, result) VALUES (?, ?, ?, ?, ?, ?)').run(
    EXECUTION, 'job', SESSION, 'completed', 1, JSON.stringify({
      unattendedApprovalDenials: [{ approvalId, tool, requestedAt: 1, code: 'UNATTENDED_APPROVAL_TIMEOUT' }],
    }),
  );
  return approvalId;
}

const approve = (approvalId: string) => replayDeniedApproval({ executionId: EXECUTION, approvalId, source: 'app' });
const keptTexts = () => (state.db!.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'timed_out_step_args'").get() as { n: number }).n === 0
  ? 0 : (state.db!.prepare('SELECT count(*) AS n FROM timed_out_step_args').get() as { n: number }).n;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'late-long-file-'));
  state.cwd = path.join(dir, 'workspace');
  fs.mkdirSync(state.cwd);
  state.messages = [];
  state.db = new Database(':memory:');
  state.db.exec(`
    CREATE TABLE cron_jobs (id TEXT PRIMARY KEY, runs_on TEXT NOT NULL DEFAULT 'local');
    INSERT INTO cron_jobs (id) VALUES ('job');
    CREATE TABLE cron_executions (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, session_id TEXT, status TEXT NOT NULL,
      scheduled_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER, duration INTEGER, result TEXT, error TEXT,
      retry_attempt INTEGER NOT NULL DEFAULT 0, exit_code INTEGER, trigger_json TEXT, cost_usd REAL, push_note TEXT, flat_fee INTEGER);
    CREATE TABLE pending_approvals (id TEXT PRIMARY KEY, kind TEXT NOT NULL, agent_id TEXT, agent_name TEXT, coordinator_id TEXT,
      payload_json TEXT NOT NULL, status TEXT NOT NULL, submitted_at INTEGER NOT NULL, resolved_at INTEGER, feedback TEXT);`);
  state.repo = new PendingApprovalRepository(state.db);
  resetPermissionModeManager();
  getPermissionModeManager().markUnattendedSession(SESSION);
  getPermissionModeManager().markUnattendedApprovalDegrade(SESSION);
});

afterEach(() => {
  vi.useRealTimers();
  state.db?.close();
  state.db = null;
  state.repo = null;
  resetPermissionModeManager();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('late approval of a step with long file text', () => {
  it('writes the whole text once approved, then forgets it', async () => {
    const target = path.join(dir, 'share', 'weekly-digest.md');
    fs.mkdirSync(path.dirname(target));
    const approvalId = await timeOut('Write', { file_path: target, content: LONG_TEXT });
    // The history has only the two ends of the text.
    expect(JSON.stringify((state.messages as Message[])[0].toolCalls)).toContain('chars omitted');
    expect(fs.existsSync(target)).toBe(false);

    const outcome = await approve(approvalId);
    expect(outcome).toMatchObject({ status: 'executed', replay: { status: 'succeeded' } });
    expect(fs.readFileSync(target, 'utf8')).toBe(LONG_TEXT);
    expect(keptTexts()).toBe(0);
    expect((await approve(approvalId)).status).toBe('already_replayed');
  });

  it('makes a long edit to an existing file once approved', async () => {
    const target = path.join(dir, 'notes.md');
    fs.writeFileSync(target, `Title\n${LONG_TEXT}\nEnd\n`);
    const read = await new ToolExecutor({ requestPermission: async () => true, workingDirectory: state.cwd })
      .execute('Read', { file_path: target }, { sessionId: SESSION, currentToolCallId: 'call-read' });
    state.messages.push(
      { id: 'm-read', role: 'assistant', content: '', timestamp: 0, toolCalls: [{ id: 'call-read', name: 'Read', arguments: { file_path: target } }] },
      { id: 'r-read', role: 'tool', content: '', timestamp: 0, toolResults: [{ toolCallId: 'call-read', success: true, output: read.output }] },
    );
    const newText = LONG_TEXT.replaceAll('18 of 24', '24 of 24');
    const approvalId = await timeOut('Edit', { file_path: target, edits: [{ old_text: LONG_TEXT, new_text: newText }] });

    expect(await approve(approvalId)).toMatchObject({ status: 'executed', replay: { status: 'succeeded' } });
    expect(fs.readFileSync(target, 'utf8')).toBe(`Title\n${newText}\nEnd\n`);
    expect(keptTexts()).toBe(0);
  });

  it('declining runs nothing and forgets the text', async () => {
    const target = path.join(dir, 'weekly-digest.md');
    const approvalId = await timeOut('Write', { file_path: target, content: LONG_TEXT });
    expect(keptTexts()).toBe(1);
    expect(declineLateApprovalContinuation({ approvalId, sessionId: SESSION, source: 'feishu' }).outcome).toBe('declined');
    expect(keptTexts()).toBe(0);
    expect(fs.existsSync(target)).toBe(false);
  });

  it('never runs text that is not what was put up for approval', async () => {
    const target = path.join(dir, 'weekly-digest.md');
    const approvalId = await timeOut('Write', { file_path: target, content: LONG_TEXT });
    state.db!.prepare('UPDATE timed_out_step_args SET args_json = ?').run(JSON.stringify({ file_path: target, content: `${LONG_TEXT} and more` }));
    expect(await approve(approvalId)).toEqual({ status: 'unavailable', reason: 'args_unavailable' });
    expect(fs.existsSync(target)).toBe(false);
    expect(loadCronExecutionById(EXECUTION)?.status).toBe('completed');
  });

  it('keeps no copy of a text the history holds in full', async () => {
    const target = path.join(dir, 'pass-count.txt');
    const approvalId = await timeOut('Write', { file_path: target, content: '18' });
    expect(keptTexts()).toBe(0);
    expect((await approve(approvalId)).status).toBe('executed');
    expect(fs.readFileSync(target, 'utf8')).toBe('18');
  });
});
