import { createHash } from 'node:crypto';
import type { CronJobDefinition } from '../../shared/contract/cron';
import type { ParkedApprovalInboxItem } from '../../shared/contract/pendingApproval';
import type { PermissionRequest } from '../../shared/contract/permission';
import type {
  CronPermissionDeniedMarker,
  CronPermissionDeniedReason,
} from '../../shared/contract/sessionAutomation';
import { PARKED_APPROVAL_VOIDED_RETENTION_MS } from '../../shared/constants/pendingApproval';
import { approvalParkEvents } from '../agent/approvalParkEvents';
import type { PendingApprovalRepository } from '../services/core/repositories/PendingApprovalRepository';
import { getDatabase } from '../services/core/databaseService';
import { noteCompanionApprovalSettlement } from '../services/companion/companionDecisionSink';
import type { CronApprovalFrame, CronApprovalSource, SubmitCronApproval } from './cronApiClient';

const KIND = 'cloud_cron_approval';
const PREFIX = 'cloud-cron-approval:';
const EXPIRED = 'CLOUD_CRON_APPROVAL_EXPIRED';
const MAX_TIMER_DELAY = 2 ** 31 - 1;

interface ParkedCloudApproval {
  item: ParkedApprovalInboxItem;
  jobId: string;
  runId: string;
  expiresAt: number;
}

interface PendingCloudApproval extends ParkedCloudApproval {
  owner: CronApprovalBridge;
  submit: SubmitCronApproval;
  scopeIsCurrent: () => boolean;
  timer?: ReturnType<typeof setTimeout>;
  inFlight?: AbortController;
  inFlightDone?: Promise<void>;
  confirmed?: 'approved' | 'rejected';
}

const pending = new Map<string, PendingCloudApproval>();

export function isCloudCronApproval(id: string): boolean {
  return typeof id === 'string' && id.startsWith(PREFIX);
}

function cloudApprovalDisplayTool(tool: string): string {
  return tool === 'exec' ? 'Bash' : '';
}

export function listCloudCronApprovalRequests(): PermissionRequest[] {
  return [...pending.values()].flatMap(({ item, expiresAt, confirmed }) => {
    if (!item.sessionId || confirmed || Date.now() >= expiresAt) return [];
    const tool = cloudApprovalDisplayTool(item.tool);
    return [{
      id: item.id,
      timestamp: item.requestedAt,
      sessionId: item.sessionId,
      type: tool === 'Bash' ? 'command' : 'mcp',
      tool,
      forceConfirm: true,
      details: { startedByAutomation: true, scheduledTaskName: item.taskTitle },
    }];
  });
}

export function listCloudCronApprovalInbox(repo: PendingApprovalRepository): ParkedApprovalInboxItem[] {
  const now = Date.now();
  const live = [...pending.values()].map(({ item, expiresAt }): ParkedApprovalInboxItem => ({
    ...item,
    tool: cloudApprovalDisplayTool(item.tool),
    status: now >= expiresAt ? 'expired' : item.status,
  }));
  const closed = repo.listByKindAndStatus(KIND, 'rejected')
    .filter((row) => row.feedback === EXPIRED && row.resolvedAt !== null
      && now - row.resolvedAt <= PARKED_APPROVAL_VOIDED_RETENTION_MS);
  return [...live, ...closed.flatMap((row): ParkedApprovalInboxItem[] => {
    const saved = readParkedApproval(row.payloadJson);
    return saved ? [{ ...saved.item, tool: cloudApprovalDisplayTool(saved.item.tool), status: 'expired' }] : [];
  })];
}

function readParkedApproval(json: string): ParkedCloudApproval | undefined {
  try {
    const saved = JSON.parse(json) as ParkedCloudApproval | null;
    return saved?.item?.id ? saved : undefined;
  } catch {
    return undefined;
  }
}

export function readCloudCronApprovalSettlement(id: string): 'approved' | 'rejected' | 'expired' | undefined {
  const row = getDatabase().getPendingApprovalRepo().getById(id);
  if (row?.kind !== KIND) return undefined;
  if (row.status === 'approved') return 'approved';
  if (row.status === 'rejected') return row.feedback === EXPIRED ? 'expired' : 'rejected';
  return undefined;
}

/** A cloud approval can only resolve at cronapi. Its nonce and credentials never enter SQLite or a card. */
export class CronApprovalBridge {
  park(
    frame: CronApprovalFrame,
    definition: CronJobDefinition,
    source: string | undefined,
    submit: SubmitCronApproval,
    scopeIsCurrent: () => boolean,
  ): void {
    const id = PREFIX + createHash('sha256').update(frame.approvalId).digest('hex');
    if (pending.has(id) || Date.now() >= frame.expiresAt) return;

    const database = getDatabase();
    const repo = database.getPendingApprovalRepo();
    const existing = repo.getById(id);
    if (existing && (existing.kind !== KIND || existing.status !== 'pending')) return;

    const sessionId = source && database.getSession(source) ? source : null;
    const item: ParkedApprovalInboxItem = {
      id,
      kind: KIND,
      sessionId,
      taskTitle: definition.name,
      tool: frame.tool,
      riskClass: frame.riskClass,
      requestedAt: frame.parkedAt,
      status: 'pending',
      forceConfirm: true,
    };
    const approval: ParkedCloudApproval = { item, jobId: frame.jobId, runId: frame.runId, expiresAt: frame.expiresAt };
    if (existing) {
      const saved = readParkedApproval(existing.payloadJson);
      if (saved?.jobId !== frame.jobId || saved.runId !== frame.runId || saved.expiresAt !== frame.expiresAt
        || saved.item.sessionId !== item.sessionId) return;
    } else {
      repo.insert({ id, kind: KIND, agentId: null, agentName: null, coordinatorId: sessionId,
        payload: approval, submittedAt: frame.parkedAt });
    }

    const entry = { ...approval, owner: this, submit, scopeIsCurrent };
    pending.set(id, entry);
    this.scheduleExpiry(entry);
    approvalParkEvents.emit('parked', { id, sessionId, tool: item.tool, riskClass: item.riskClass });
  }

  async readDeniedMarker(runId: string): Promise<CronPermissionDeniedMarker | undefined> {
    while (true) {
      const waiting = [...pending.values()].flatMap((entry) => (
        entry.owner === this && entry.runId === runId && entry.inFlightDone ? [entry.inFlightDone] : []
      ));
      if (waiting.length === 0) break;
      await Promise.all(waiting);
    }

    const rows = getDatabase().getPendingApprovalRepo().listByKindAndStatus(KIND, 'rejected');
    const steps: CronPermissionDeniedMarker['steps'] = [];
    for (const row of rows) {
      const saved = readParkedApproval(row.payloadJson);
      if (saved?.runId !== runId) continue;
      const tool = cloudApprovalDisplayTool(saved.item.tool);
      const reason: CronPermissionDeniedReason = row.feedback === EXPIRED
        ? 'timeout'
        : row.feedback === null
          ? 'user'
          : 'other';
      steps.push({ tool, summary: tool, reason });
    }
    return steps.length > 0 ? { count: steps.length, steps } : undefined;
  }

  stop(): void {
    for (const [id, entry] of pending) {
      if (entry.owner !== this) continue;
      pending.delete(id);
      clearTimeout(entry.timer);
      entry.inFlight?.abort();
    }
  }

  private scheduleExpiry(entry: PendingCloudApproval): void {
    const remaining = entry.expiresAt - Date.now();
    if (remaining <= 0) {
      try {
        settle(entry, entry.confirmed ?? 'expired');
      } catch {
        console.warn('[CronApprovalBridge] Cloud approval settlement could not be stored.');
      }
      return;
    }
    entry.timer = setTimeout(() => this.scheduleExpiry(entry), Math.min(remaining, MAX_TIMER_DELAY));
    entry.timer.unref?.();
  }
}

function settle(entry: PendingCloudApproval, status: 'approved' | 'rejected' | 'expired'): void {
  const { id, sessionId } = entry.item;
  if (pending.get(id) !== entry) return;
  if (status === 'expired') entry.inFlight?.abort();
  getDatabase().getPendingApprovalRepo().resolve({
    id,
    status: status === 'expired' ? 'rejected' : status,
    feedback: status === 'expired' ? EXPIRED : null,
    resolvedAt: Date.now(),
  });
  pending.delete(id);
  clearTimeout(entry.timer);
  approvalParkEvents.emit('resolved', { id, sessionId, status });
  noteCompanionApprovalSettlement(status === 'expired'
    ? { requestId: id, outcome: 'expired' }
    : { requestId: id, outcome: 'answered', answer: { decision: status } });
}

export async function respondToCloudCronApproval(
  requestId: string,
  sessionId: string | undefined,
  response: unknown,
  source: CronApprovalSource,
  updatedArgs?: unknown,
): Promise<'delivered' | 'stale' | 'retryable' | undefined> {
  if (!isCloudCronApproval(requestId)) return undefined;
  const entry = pending.get(requestId);
  if (!entry) return 'stale';
  if (entry.item.sessionId !== (sessionId ?? null)
    || (source !== 'local-ui' && !sessionId) || !entry.scopeIsCurrent()
    || (response !== 'allow' && response !== 'deny') || updatedArgs != null) {
    return 'stale';
  }
  if (entry.inFlight) return 'retryable';

  const status = response === 'allow' ? 'approved' : 'rejected';
  const controller = new AbortController();
  let finishInFlight!: () => void;
  const inFlightDone = new Promise<void>((resolve) => { finishInFlight = resolve; });
  entry.inFlight = controller;
  entry.inFlightDone = inFlightDone;
  try {
    if (entry.item.sessionId && !getDatabase().getSession(entry.item.sessionId)) return 'stale';
    if (entry.confirmed) {
      settle(entry, entry.confirmed);
      return entry.confirmed === status ? 'delivered' : 'stale';
    }
    if (Date.now() >= entry.expiresAt) {
      settle(entry, 'expired');
      return 'stale';
    }
    const confirmed = await entry.submit(response === 'allow' ? 'allow-once' : 'deny', source, controller.signal);
    if (pending.get(requestId) !== entry) return 'stale';
    if (!confirmed) return 'retryable';
    entry.confirmed = status;
    settle(entry, status);
    return 'delivered';
  } catch {
    return pending.get(requestId) === entry ? 'retryable' : 'stale';
  } finally {
    entry.inFlight = undefined;
    entry.inFlightDone = undefined;
    finishInFlight();
  }
}
