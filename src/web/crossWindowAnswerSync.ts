// 每种「已经答完」的来源必须在这里标明要不要告诉其他窗口。
// 新来源加进 CROSS_WINDOW_ANSWER_KINDS 却没进 switch 时，第一次裁决会抛错
// （tsc 的 never 会被 vitest 擦掉，所以 default 里必须真的 throw）。

import type { PermissionRequest } from '../shared/contract';

const CROSS_WINDOW_ANSWER_KINDS = [
  'permission-request',
  'foreground-permission-island',
  'task-manager',
  'parked-resumed',
  'parked-closed',
  'team-launch-approval',
  'user-question',
  'web-dev-real-approval',
  'cloud-cron',
  'channel-pairing',
] as const;

type CrossWindowAnswerKind = (typeof CROSS_WINDOW_ANSWER_KINDS)[number];

const DELIVERED_SOURCES = [
  'foreground-permission-island',
  'task-manager',
  'team-launch-approval',
  'web-dev-real-approval',
  'cloud-cron',
  'channel-pairing',
] as const satisfies readonly CrossWindowAnswerKind[];

export type CrossWindowDeliveredSource = (typeof DELIVERED_SOURCES)[number];

function isDeliveredSource(source: string): source is CrossWindowDeliveredSource {
  return (DELIVERED_SOURCES as readonly string[]).includes(source);
}

type SyncPlan =
  | { decision: 'mirror-permission-request' }
  | { decision: 'broadcast-resolved'; shape: 'full-known-request' | 'thin-resolved' }
  | { decision: 'own-pipe' }
  | { decision: 'skip' };

function planFor(kind: CrossWindowAnswerKind): SyncPlan {
  switch (kind) {
    case 'permission-request':
      return { decision: 'mirror-permission-request' };
    case 'foreground-permission-island':
    case 'task-manager':
      return { decision: 'broadcast-resolved', shape: 'full-known-request' };
    case 'parked-resumed':
    case 'parked-closed':
      return { decision: 'broadcast-resolved', shape: 'thin-resolved' };
    case 'team-launch-approval':
    case 'user-question':
      return { decision: 'own-pipe' };
    case 'web-dev-real-approval':
    case 'cloud-cron':
    case 'channel-pairing':
      return { decision: 'skip' };
    default: {
      const unexpected: never = kind;
      throw new Error(`cross-window answer kind has no sync decision: ${String(unexpected)}`);
    }
  }
}

let checked = false;

function ensureEveryAnswerKindHasSyncDecision(): void {
  if (checked) return;
  for (const kind of CROSS_WINDOW_ANSWER_KINDS) planFor(kind);
  checked = true;
}

export function shouldMirrorPermissionRequest(event: string): boolean {
  ensureEveryAnswerKindHasSyncDecision();
  return event === 'permission_request'
    && planFor('permission-request').decision === 'mirror-permission-request';
}

export function deliveredAnswerKind(data: {
  source?: unknown;
  resumed?: unknown;
  closed?: unknown;
  [extra: string]: unknown;
} | null | undefined): CrossWindowAnswerKind | null {
  ensureEveryAnswerKindHasSyncDecision();
  if (!data) return null;
  // 停车恢复 / 收口的回执没有 source，必须先于 source 判断。
  if (data.resumed !== undefined) return 'parked-resumed';
  if (data.closed === true) return 'parked-closed';
  if (typeof data.source !== 'string') return null;
  // 生产投递写出的成功 source 不在策略里时必须失败。返回 null 会让新来源静默不同步。
  if (!isDeliveredSource(data.source)) {
    throw new Error(`cross-window answer kind has no sync decision: ${data.source}`);
  }
  return data.source;
}

function firstSession(values: Array<string | undefined>): string {
  for (const value of values) {
    if (typeof value === 'string') return value;
  }
  return 'global';
}

export function resolvedBroadcastFor(
  kind: CrossWindowAnswerKind,
  input: {
    knownRequest?: PermissionRequest;
    sessionId?: string;
    requestId?: string;
  },
): { sessionId: string; request: Record<string, unknown> } | null {
  ensureEveryAnswerKindHasSyncDecision();
  const plan = planFor(kind);
  if (plan.decision !== 'broadcast-resolved') return null;
  if (plan.shape === 'full-known-request') {
    if (!input.knownRequest) return null;
    const sessionId = firstSession([input.knownRequest.sessionId, input.sessionId]);
    return { sessionId, request: { ...input.knownRequest, resolved: true } };
  }
  const requestId = input.requestId ?? input.knownRequest?.id;
  if (!requestId) return null;
  const sessionId = firstSession([input.sessionId, input.knownRequest?.sessionId]);
  return { sessionId, request: { id: requestId, sessionId, resolved: true } };
}
