import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { createLogger } from '../../../src/host/services/infra/logger';
import { normalizeCronJobRow } from '../../../src/host/cron/cronNormalizers';
import { saveCronJob } from '../../../src/host/cron/cronPersistence';
import {
  artifactActions, recordArtifactConfirmation, saveArtifactRefresh, triggerArtifactAction,
} from '../../../src/host/cron/artifactActions';

vi.unmock('better-sqlite3');
const state = vi.hoisted(() => ({ db: null as Database.Database | null }));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db }),
}));

let dir: string;
let filePath: string;
let job: CronJobDefinition;
const service = {
  getJobExecutions: vi.fn(() => []),
  listJobs: () => [job],
  getJob: (id: string) => id === job.id ? job : null,
  createJob: vi.fn(),
  updateJob: vi.fn(),
  triggerJob: vi.fn(async (id: string) => ({ id: 'run', jobId: id })),
} as unknown as Parameters<typeof artifactActions>[0];
const declaration = '<meta name="neo-action" content="delivery">';
const actions = () => artifactActions(service, filePath);
const write = (head: string) => writeFileSync(filePath, '<html><head>' + head + '</head></html>');

beforeEach(async () => {
  vi.clearAllMocks();
  dir = mkdtempSync(join(tmpdir(), 'preview-'));
  filePath = join(dir, 'dashboard.html');
  write(declaration);
  state.db = new Database(':memory:');
  applySchema(state.db, createLogger('ArtifactActionTest'));
  job = {
    id: 'delivery', name: 'Delivery check', enabled: true, createdAt: 1, updatedAt: 1, runsOn: 'local',
    scheduleType: 'cron', schedule: { type: 'cron', expression: '0 9 * * *' },
    action: { type: 'agent', agentType: 'default', prompt: 'Review deliveries' },
    metadata: { createdVia: 'slash_schedule', confirmed: true, artifactConfirmation: { kind: 'task' } },
  };
  await saveCronJob(job);
});

afterEach(() => {
  state.db?.close();
  rmSync(dir, { recursive: true });
});

it('rejects a declared job without creation confirmation', async () => {
  expect(await actions()).toEqual([]);
  expect(await triggerArtifactAction(service, job.id, {
    filePath, kind: 'task', revision: 'forged', updatedAt: 1,
  })).toBeNull();
  expect(service.triggerJob).not.toHaveBeenCalled();
});

it('ignores page scripts and rejects ambiguous, malformed or parameterized hints', async () => {
  recordArtifactConfirmation(job, 'task');
  expect(await actions()).toHaveLength(1);
  for (const head of [
    '', declaration.repeat(2), '<script>' + declaration + '</script>', '<!--' + declaration + '-->',
    declaration.replace('delivery', 'delivery?force=true'), declaration.replace('>', ' data-run="yes">'),
    declaration.replace('>', ' content="different">'), declaration.replace('delivery', 'unknown'),
  ]) {
    write(head);
    expect(await actions()).toEqual([]);
  }
});

it('survives reordered job fields and rejects redisplayed, replaced or replayed confirmations', async () => {
  recordArtifactConfirmation(job, 'task');
  job.action = { prompt: 'Review deliveries', agentType: 'default', type: 'agent' };
  const [action] = await actions();
  expect(action).toMatchObject({ name: job.name, jobId: job.id });
  const confirm = () => triggerArtifactAction(service, 'delivery', {
    filePath, kind: 'task', revision: action.revision, updatedAt: 1,
  });
  write('');
  expect(await confirm()).toBeNull();
  write(declaration);
  job.action.prompt = 'Changed';
  expect(await confirm()).toBeNull();
  job.action.prompt = 'Review deliveries';
  job.id = 'replacement';
  expect(await confirm()).toBeNull();
  job.id = 'delivery';
  expect(service.triggerJob).not.toHaveBeenCalled();
  await Promise.all([confirm(), confirm()]);
  expect(service.triggerJob).toHaveBeenCalledExactlyOnceWith('delivery');
});

it('requires setup Save for legacy refresh metadata and never grants task provenance on save', async () => {
  job.metadata = { artifactRefresh: { path: filePath, instruction: 'Review', cadence: 'daily' } };
  expect(await actions()).toEqual([]);
  vi.mocked(service.updateJob).mockImplementationOnce(async (_, updates) => Object.assign(job, updates));
  await saveArtifactRefresh(service, { filePath, jobId: job.id, language: 'en', instruction: 'Review', cadence: 'daily' });
  expect(await actions()).toMatchObject([{ kind: 'refresh', jobId: job.id }]);
  job.enabled = false;
  expect(await actions()).toEqual([]);
});

it('keeps proof across event defaults filled by the persisted job reader', async () => {
  job.scheduleType = 'event';
  job.schedule = { type: 'event', source: 'channel', accountId: 'inbox', eventName: 'message' };
  job.actionMode = 'observe';
  await saveCronJob(job);
  recordArtifactConfirmation(job, 'task');
  expect(await actions()).toHaveLength(1);
  const loaded = normalizeCronJobRow(state.db?.prepare('SELECT * FROM cron_jobs WHERE id = ?').get(job.id));
  if (!loaded) throw new Error('Missing persisted job');
  job = loaded;
  expect(job.schedule).toMatchObject({ batchWindowSec: expect.any(Number), minRunIntervalSec: expect.any(Number) });
  expect(await actions()).toHaveLength(1);
  job.schedule = { type: 'event', source: 'channel', accountId: 'other', eventName: 'message' };
  expect(await actions()).toEqual([]);
});

it('cannot claim a second cloud run while the first execution is active', async () => {
  job.runsOn = 'cloud';
  recordArtifactConfirmation(job, 'task');
  const [action] = await actions();
  vi.mocked(service.getJobExecutions).mockReturnValueOnce([{
    id: 'cloud-run', jobId: job.id, status: 'running', scheduledAt: 1, retryAttempt: 0,
  }]);
  expect(await triggerArtifactAction(service, job.id, {
    filePath, kind: action.kind, revision: action.revision, updatedAt: action.updatedAt,
  })).toBeNull();
  expect(service.triggerJob).not.toHaveBeenCalled();
});
