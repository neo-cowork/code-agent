import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { z } from 'zod';
import {
  buildStandingRefreshJobInput, findStandingRefreshJob, getArtifactRefreshMetadata,
} from '../../shared/artifactStandingRefresh';
import type { ArtifactAction } from '../../shared/contract/deliverable';
import type { CronJobDefinition } from '../../shared/contract/cron';
import { portabilityDigest } from '../services/sessionFork/portability/canonical';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import { normalizeAction, normalizeSchedule } from './cronNormalizers';
import { validateCronGroupingSource } from './cronGroupingSource';
import type { CronService } from './cronService';

const logger = createLogger('ArtifactActions');
type Service = Pick<CronService, 'getJobExecutions' | 'listJobs' | 'getJob' | 'createJob' | 'updateJob' | 'triggerJob'>;
type Kind = ArtifactAction['kind'];
const htmlPath = z.string().refine(path => isAbsolute(path) && /\.html?$/i.test(path));
const setup = z.object({
  filePath: htmlPath,
  jobId: z.string().min(1).optional(),
  groupingSourceSessionId: z.string().min(1).optional(),
  instruction: z.string().trim().min(1),
  cadence: z.enum(['daily', 'weekly', 'hourly']).optional(),
  language: z.enum(['zh', 'en']),
}).strict();

// Bind proof to executable content, not volatile run counters or next-fire timestamps.
function fingerprint(job: CronJobDefinition) {
  const refresh = getArtifactRefreshMetadata(job.metadata);
  return portabilityDigest([
    job.id, job.createdAt, job.name, job.action, job.schedule, job.runsOn, job.resultChannel,
    job.actionMode, refresh?.path, refresh?.instruction, job.metadata?.handoffPrompt, job.metadata?.nextStage,
  ]);
}

export function recordArtifactConfirmation(job: CronJobDefinition, kind: Kind) {
  if (!job.createdAt) return;
  // Reconciliation can materialize omitted defaults. Admit only the two exact
  // representations known at confirmation, never normalize away subsequent edits.
  const action = normalizeAction(job.action);
  const schedule = normalizeSchedule(job.schedule);
  const fingerprints = new Set([fingerprint(job)]);
  if (action && schedule) fingerprints.add(fingerprint({ ...job, action, schedule }));
  getDatabase().getDb()?.prepare(`
    INSERT OR REPLACE INTO artifact_action_confirmations(job_id, kind, fingerprint, revision)
    VALUES (?, ?, ?, ?)
  `).run(job.id, kind, JSON.stringify([...fingerprints]), randomUUID());
}

export async function saveArtifactRefresh(service: Service, payload: unknown) {
  const { filePath, jobId, instruction, cadence, language, groupingSourceSessionId } = setup.parse(payload);
  const current = findStandingRefreshJob(service.listJobs(), filePath);
  const effectiveCadence = cadence ?? current?.refresh.cadence;
  if (current?.job.id !== jobId || !effectiveCadence) throw new Error('ARTIFACT_REFRESH_CHANGED');
  const input = buildStandingRefreshJobInput({
    path: filePath, instruction, cadence: effectiveCadence,
  }, dirname(filePath), language, jobId ? undefined : groupingSourceSessionId);
  const { schedule: _schedule, scheduleType: _type, ...withoutSchedule } = input;
  const job = jobId
    ? await service.updateJob(jobId, cadence ? input : withoutSchedule)
    : await service.createJob(validateCronGroupingSource(input));
  if (!job) throw new Error('ARTIFACT_REFRESH_CHANGED');
  recordArtifactConfirmation(job, 'refresh');
  return job;
}

// Parse inert file bytes. Attribute locations also let us reject duplicates silently
// collapsed by the HTML parser. No page script, DOM event or postMessage participates.
async function declaredId(filePath: string) {
  try {
    const html = await readFile(filePath, 'utf8');
    if (!/neo-action/i.test(html)) return;
    const { load } = await import('cheerio');
    const $ = load(html, { sourceCodeLocationInfo: true });
    const matches = $('meta').filter((_, el) => $(el).attr('name')?.trim().toLowerCase() === 'neo-action');
    const meta = matches[0];
    if (matches.length !== 1 || !meta || !matches.parent().is('head')) return;
    const loc = meta.sourceCodeLocation;
    const id = matches.attr('content');
    if (!loc || !id || !/^[a-zA-Z0-9_-]+$/.test(id) || matches.attr('name') !== 'neo-action') return;
    const tag = html.slice(loc.startOffset, loc.endOffset);
    if (!/^<meta\s+(?:name\s*=\s*["']neo-action["']\s+content\s*=\s*["'][\w-]+["']|content\s*=\s*["'][\w-]+["']\s+name\s*=\s*["']neo-action["'])\s*\/?>$/i.test(tag)) return;
    return id;
  } catch (error) {
    logger.debug('Static action declaration unavailable', { reason: error instanceof Error ? error.name : 'unknown' });
    return undefined;
  }
}

function resolve(service: Service, kind: Kind, filePath: string, hint?: string): ArtifactAction | undefined {
  const id = kind === 'refresh' ? findStandingRefreshJob(service.listJobs(), filePath)?.job.id : hint;
  const job = id && service.getJob(id);
  if (!job || job.id !== id || !job.enabled || !job.name.trim()) return;
  const proof = getDatabase().getDb()?.prepare(
    `SELECT revision FROM artifact_action_confirmations WHERE job_id = ? AND kind = ?
      AND ? IN (SELECT value FROM json_each(fingerprint))`,
  ).get(id, kind, fingerprint(job)) as { revision: string } | undefined;
  if (!proof) return;
  if (job.runsOn === 'cloud' && service.getJobExecutions(job.id, 20)
    .some(run => run.status === 'running' || run.status === 'pending')) return;
  return { kind, jobId: job.id, name: job.name, revision: proof.revision, updatedAt: job.updatedAt };
}

export async function artifactActions(service: Service, filePath: string) {
  if (!htmlPath.safeParse(filePath).success) return [];
  const hint = await declaredId(filePath);
  return [resolve(service, 'refresh', filePath), resolve(service, 'task', filePath, hint)]
    .filter((action): action is ArtifactAction => !!action);
}

const confirmation = z.object({
  filePath: htmlPath, kind: z.enum(['task', 'refresh']), revision: z.string(), updatedAt: z.number(),
}).strict();

export async function triggerArtifactAction(service: Service, jobId: string, payload: unknown) {
  const { filePath, kind, revision, updatedAt } = confirmation.parse(payload);
  const hint = kind === 'task' ? await declaredId(filePath) : undefined;
  // No await between current definition check, single-use claim and triggerJob's lookup.
  const action = resolve(service, kind, filePath, hint);
  if (action?.jobId !== jobId || action.revision !== revision || action.updatedAt !== updatedAt) return null;
  const claimed = getDatabase().getDb()?.prepare(
    'UPDATE artifact_action_confirmations SET revision = ? WHERE job_id = ? AND revision = ?',
  ).run(randomUUID(), action.jobId, revision);
  if (claimed?.changes !== 1) return null;
  return service.triggerJob(action.jobId);
}
