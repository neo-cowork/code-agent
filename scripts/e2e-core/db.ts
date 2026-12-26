import type { AttemptEnv, DbSnapshot } from './types';
import { sleep } from './ui';

type Row = Record<string, unknown>;

export const inSessions = (rows: Row[], ids: string[]): Row[] => rows.filter((r) => ids.includes(String(r.session_id)));

export const describeRows = (rows: Row[], cols: string[]): string =>
  rows.map((r) => cols.map((c) => String(r[c] ?? '')).join(' | ')).join('\n') || '（没有行）';

/** db 落盘有延迟：反复存快照直到 check 返回 null（通过）或超时，超时抛出最后一次的失败说明。 */
export async function expectDb(
  env: AttemptEnv,
  check: (data: DbSnapshot) => string | null,
  timeoutMs = 60_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { data, file } = await env.readDb();
    const problem = check(data);
    if (problem === null) return;
    if (Date.now() > deadline) throw new Error(`${problem}（见 ${file}）`);
    await sleep(2_000);
  }
}

/** 会话里最后一条有正文的助手消息（回复文字）。 */
export function lastAssistantText(data: DbSnapshot, ids: string[]): string {
  const rows = inSessions(data.messages, ids).filter((m) => m.role === 'assistant' && String(m.content ?? '').trim());
  return String(rows[rows.length - 1]?.content ?? '').trim();
}

const PROVIDER_REFUSAL_CATEGORIES = new Set([
  'insufficient_balance',
  'usage_limit',
  'auth',
  'forbidden',
]);

/** 会话里的助手错误若属于服务商账户/权限/配额拒绝，说明本次尝试没有评估流程本身。 */
export function providerRefusal(
  data: DbSnapshot,
  sessionIds: string[],
): { category: string; httpStatus: number | null; sessionId: string } | null {
  const rows = inSessions(data.messages, sessionIds).filter((m) => m.role === 'assistant');
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    const raw = row.metadata;
    if (typeof raw !== 'string' || !raw) continue;
    let parsed: { agentError?: { category?: unknown; httpStatus?: unknown } } | null;
    try {
      parsed = JSON.parse(raw) as { agentError?: { category?: unknown; httpStatus?: unknown } } | null;
    } catch {
      continue;
    }
    const agentError = parsed?.agentError;
    const category = typeof agentError?.category === 'string' ? agentError.category : '';
    if (!PROVIDER_REFUSAL_CATEGORIES.has(category)) continue;
    return {
      category,
      httpStatus: typeof agentError?.httpStatus === 'number' ? agentError.httpStatus : null,
      sessionId: String(row.session_id),
    };
  }
  return null;
}

const FAILED_RUN_ERROR_LINE = /失败错误：\s*([^\n<]+)/;

function clipDiagnostic(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  return oneLine.length > 180 ? `${oneLine.slice(0, 180)}…` : oneLine;
}

function agentErrorLabel(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw) return null;
  let parsed: { agentError?: { code?: unknown; rawMessage?: unknown; category?: unknown } } | null;
  try {
    parsed = JSON.parse(raw) as { agentError?: { code?: unknown; rawMessage?: unknown; category?: unknown } } | null;
  } catch {
    return null;
  }
  const agentError = parsed?.agentError;
  if (!agentError || typeof agentError !== 'object') return null;
  const code = typeof agentError.code === 'string' ? agentError.code.trim() : '';
  const message = typeof agentError.rawMessage === 'string' ? agentError.rawMessage.trim() : '';
  const category = typeof agentError.category === 'string' ? agentError.category.trim() : '';
  const label = [code, message].filter(Boolean).join(' ') || category;
  return label ? clipDiagnostic(label) : null;
}

function failedRunErrorText(content: string): string | null {
  if (!content.includes('<failed-run-continuation-context>')) return null;
  const message = FAILED_RUN_ERROR_LINE.exec(content)?.[1]?.trim();
  return message ? clipDiagnostic(message) : null;
}

/**
 * 本轮用户消息之后记下的运行终错（助手 metadata.agentError，或失败轮续跑上下文里的「失败错误」）。
 * 没有终错记录时返回 null：连接中断标记本身不算，成功续上的回合也会留下那段 partial。
 */
export function recordedTerminalRunError(data: DbSnapshot, sessionIds: string[]): string | null {
  const rows = inSessions(data.messages, sessionIds);
  let start = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].role === 'user') { start = i + 1; break; }
  }
  let fromAgentError: string | null = null;
  let fromContinuation: string | null = null;
  for (const row of rows.slice(start)) {
    const label = agentErrorLabel(row.metadata);
    if (label) fromAgentError = label;
    if (row.role === 'system') {
      const text = failedRunErrorText(String(row.content ?? ''));
      if (text) fromContinuation = text;
    }
  }
  return fromAgentError ?? fromContinuation;
}

/** 本次尝试的会话 + 它派出的后台/子会话（后台任务里的工具事件落在子会话上）。 */
export function family(data: DbSnapshot, ids: string[]): string[] {
  const all = new Set(ids);
  for (let grew = true; grew;) {
    grew = false;
    for (const s of data.sessions) {
      const parent = String(s.parent_session_id ?? '');
      if (parent && all.has(parent) && !all.has(String(s.id))) { all.add(String(s.id)); grew = true; }
    }
  }
  return [...all];
}

function parseJson<T>(raw: unknown): T | null {
  if (typeof raw !== 'string' || !raw) return null;
  try { return JSON.parse(raw) as T; } catch { return null; }
}

const HOST_HANDOFF = /^host-handoff:(.+)$/;

/**
 * 后台任务交接成功的记录。没有问题返回 null。两种交接各认各的证据：
 * - 模型自己调的 delegate_task：输出里要有「后台任务「…」已开始，尚未完成」；
 * - 前台步骤被挡下、产品在同一轮代转的：没有那句话，要有 HANDED_OFF_TO_BACKGROUND 的工具结果指向 host-handoff:<turnId>，
 *   同一个 id 的 delegate_task 开始行带着 fg-handoff:<sessionId>:<turnId>，而且正是那一次执行成功。
 */
export function handoffProblem(data: DbSnapshot, sessionIds: string[]): string | null {
  type ToolResult = { metadata?: { code?: unknown; handoffTaskToolCallId?: unknown } | null } | null;
  const ids = family(data, sessionIds);
  const events = inSessions(data.toolEvents, ids).filter((e) => e.tool_name === 'delegate_task');
  const succeeded = events.filter((e) => e.phase === 'complete' && e.status === 'success');
  if (!succeeded.length) return `没有 delegate_task complete success：\n${describeRows(inSessions(data.toolEvents, ids), ['tool_name', 'phase', 'status'])}`;
  const beginOf = (end: Row) => events.find((e) => e.phase === 'begin' && Boolean(end.execution_id) && e.execution_id === end.execution_id);
  const byProduct = succeeded.filter((end) => HOST_HANDOFF.test(String(beginOf(end)?.tool_call_id ?? '')));
  if (byProduct.length < succeeded.length) {
    return inSessions(data.messages, ids).some((m) => /后台任务「.+」已开始，尚未完成/.test(String(m.tool_results ?? '')))
      ? null : 'delegate_task 的输出里没有「后台任务「…」已开始，尚未完成」';
  }
  const recorded = byProduct.some((end) => {
    const begin = beginOf(end);
    const sessionId = String(begin?.session_id);
    const turnId = HOST_HANDOFF.exec(String(begin?.tool_call_id))?.[1];
    if (!sessionIds.includes(sessionId) || parseJson<{ submission_key?: unknown }>(begin?.params_json)?.submission_key !== `fg-handoff:${sessionId}:${turnId}`) return false;
    return inSessions(data.messages, [sessionId]).some((message) => {
      const results = parseJson<ToolResult[]>(message.tool_results);
      return Array.isArray(results) && results.some((r) => r?.metadata?.code === 'HANDED_OFF_TO_BACKGROUND' && r.metadata.handoffTaskToolCallId === begin?.tool_call_id);
    });
  });
  return recorded ? null : '产品代转的后台任务，会话里没有对得上的 HANDED_OFF_TO_BACKGROUND 记录';
}
