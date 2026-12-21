import type { HookTriggerEventData, HookStartedEventData } from '@shared/contract';
import { hookFailuresSchema } from '@shared/contract/hookFailures';

export function normalizeHookTriggerData(data: unknown): HookTriggerEventData | null {
  if (!data || typeof data !== 'object') {
    return null;
  }

  const raw = data as Partial<HookTriggerEventData>;
  const sources = Array.isArray(raw.sources)
    ? raw.sources.filter((source): source is 'global' | 'project' => source === 'global' || source === 'project')
    : [];
  const hookType = raw.hookType === 'decision' || raw.hookType === 'observer'
    ? raw.hookType
    : 'observer';
  if (
    typeof raw.timestamp !== 'number'
    || typeof raw.event !== 'string'
    || (raw.action !== 'allow' && raw.action !== 'block')
    || typeof raw.durationMs !== 'number'
    || typeof raw.hookCount !== 'number'
  ) {
    return null;
  }

  const failures = hookFailuresSchema.safeParse(raw.failures);
  return {
    ...(failures.success ? { failures: failures.data } : {}),
    timestamp: raw.timestamp,
    event: raw.event,
    action: raw.action,
    durationMs: raw.durationMs,
    hookCount: raw.hookCount,
    modified: Boolean(raw.modified),
    sources,
    hookType,
    ...(Array.isArray(raw.names)
      ? { names: raw.names.filter((name): name is string => typeof name === 'string') }
      : {}),
    ...(typeof raw.errorCount === 'number' ? { errorCount: raw.errorCount } : {}),
    // message 刻意不透传：hook 的完整输出是任意文本（实测漏过整份记忆索引），
    // 只留 host 观测日志；渲染层唯一允许看到的 hook 文本是单行决策摘要 reason。
    // 纵深防御——即使投影/组件失守，store 里也根本没有 message 可拿。
    ...(typeof raw.reason === 'string' ? { reason: raw.reason } : {}),
    ...(typeof raw.sessionId === 'string' ? { sessionId: raw.sessionId } : {}),
    ...(typeof raw.turnId === 'string' ? { turnId: raw.turnId } : {}),
    ...(typeof raw.toolName === 'string' ? { toolName: raw.toolName } : {}),
    ...(typeof raw.matcher === 'string' ? { matcher: raw.matcher } : {}),
  };
}

export function normalizeHookStartedData(data: unknown): HookStartedEventData | null {
  if (!data || typeof data !== 'object') {
    return null;
  }

  const raw = data as Partial<HookStartedEventData>;
  if (typeof raw.timestamp !== 'number' || typeof raw.event !== 'string') {
    return null;
  }

  return {
    timestamp: raw.timestamp,
    event: raw.event,
    ...(Array.isArray(raw.names)
      ? { names: raw.names.filter((name): name is string => typeof name === 'string') }
      : {}),
    ...(typeof raw.sessionId === 'string' ? { sessionId: raw.sessionId } : {}),
    ...(typeof raw.turnId === 'string' ? { turnId: raw.turnId } : {}),
    ...(typeof raw.toolName === 'string' ? { toolName: raw.toolName } : {}),
    ...(typeof raw.matcher === 'string' ? { matcher: raw.matcher } : {}),
  };
}
