// ============================================================================
// sleep_until / wake_on / wake_on_event — agent 自发挂起-续跑
// ============================================================================
// Neo 原有的 role-wake 是「外部按时把某个角色叫醒」；这里补上另一半：agent 在本轮里
// 主动把自己停下，等条件满足再续跑。挂起后本轮直接结束，等待期零 idle 成本——
// 长等待任务不再靠「反复轮询 + 占着一轮不放」硬扛。
//
// 台账在 SQLite（重启后 pending 的醒来照样触发），配额按会话累计（防重试风暴）。
// ============================================================================

import { AGENT_WAKE } from '../../../../shared/constants/agent';
import type { AgentWakeKind } from '../../../../shared/contract/agentWake';
import type {
  CanUseToolFn,
  ToolContext,
  ToolHandler,
  ToolModule,
  ToolResult,
  ToolSchema,
} from '../../../protocol/tools';
import { getWakeService, type ParkWakeInput } from '../../../services/wake/wakeService';
import { inheritBackgroundToolScope } from '../../../agent/subagentExecutionContext';
import { sleepUntilSchema, wakeOnEventSchema, wakeOnSchema } from './selfWake.schema';

function readReason(args: Record<string, unknown>): string {
  return typeof args.reason === 'string' ? args.reason.trim() : '';
}

function readString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** 三个工具的公共壳：校验 → 审批 → 配额内挂起 → 把「什么时候会醒」说清楚。 */
async function park(
  schema: ToolSchema,
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  build: (reason: string) => { input: Omit<ParkWakeInput, 'sessionId'>; confirmation: string } | { error: string },
): Promise<ToolResult<string>> {
  const reason = readReason(args);
  if (!reason) {
    return { ok: false, error: 'reason is required: say what you will do when you wake up', code: 'INVALID_ARGS' };
  }

  const built = build(reason);
  if ('error' in built) {
    return { ok: false, error: built.error, code: 'INVALID_ARGS' };
  }

  const permit = await canUseTool(schema.name, args);
  if (!permit.allow) return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  if (ctx.abortSignal.aborted) return { ok: false, error: 'aborted', code: 'ABORTED' };

  const toolScope = inheritBackgroundToolScope(ctx);
  const result = getWakeService().park({
    ...built.input,
    sessionId: ctx.sessionId,
    ...(toolScope ? { toolScope } : {}),
  });
  if (!result.ok) {
    return {
      ok: false,
      error:
        `This session has already parked ${result.used} wake-ups (limit ${result.limit}). `
        + 'Do not park again — finish what you can now, or tell the user what is blocking you.',
      code: 'QUOTA_EXCEEDED',
    };
  }

  ctx.logger.info('self-wake parked', { id: result.record.id, kind: result.record.kind });
  return {
    ok: true,
    output: built.confirmation,
    meta: { wakeId: result.record.id, kind: result.record.kind, dueAt: result.record.dueAt },
  };
}

function handlerFor(
  schema: ToolSchema,
  build: (reason: string, args: Record<string, unknown>) => { input: Omit<ParkWakeInput, 'sessionId'>; confirmation: string } | { error: string },
): ToolHandler<Record<string, unknown>, string> {
  return {
    schema,
    execute: (args, ctx, canUseTool) => park(schema, args, ctx, canUseTool, (reason) => build(reason, args)),
  };
}

// 「两小时后叫我」：模型不知道现在几点（提示词只有日期），相对时间以 ISO 8601 时长（PT2H）
// 传进来，由宿主按自己的时钟换算——否则模型只能去跑 date，普通聊天轮没有 Bash，唤醒落空。
const RELATIVE_DURATION_RE = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i;

function parseRelativeDurationMs(raw: string): number | undefined {
  const match = RELATIVE_DURATION_RE.exec(raw);
  if (!match || match.slice(1).every((part) => part === undefined)) return undefined;
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0));
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

function formatHostLocal(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function timeWake(reason: string, args: Record<string, unknown>) {
  const raw = readString(args, 'until');
  const relativeMs = parseRelativeDurationMs(raw);
  const dueAt = relativeMs === undefined ? Date.parse(raw) : Date.now() + relativeMs;
  if (!raw || Number.isNaN(dueAt)) {
    return { error: `until must be an ISO 8601 timestamp or a duration such as PT2H, got "${raw}"` };
  }
  // 过去的时间不报错也不空转：视为「下一次 tick 就醒」，语义上等于「马上继续」。
  const delay = dueAt - Date.now();
  if (delay > AGENT_WAKE.MAX_SLEEP_MS) {
    return { error: `until is more than ${Math.floor(AGENT_WAKE.MAX_SLEEP_MS / 86_400_000)} days out; set up an automation instead of parking a turn that long` };
  }
  const local = formatHostLocal(dueAt);
  // 回执里写明对用户要说的两件事：模型读回执紧接着就回复用户，写在这里比系统提示词更稳。
  // 不给时区名：真跑里模型把回执里的「America/Los_Angeles」原样说给了用户。
  // 「发消息会取消」与 services/wake/userReturn.ts 同口径——用户回来只取消定时唤醒。
  return {
    input: { kind: 'time' as AgentWakeKind, dueAt, reason },
    confirmation: `Parked until ${new Date(dueAt).toISOString()} (${local} local time). `
      + `Tell the user in everyday words (day and clock time, no time-zone name) that you will be back around ${local} `
      + 'while Neo is running, and that a new message from them in this conversation before then cancels this wake. '
      + `This turn ends here; you will be resumed then with your reason: ${reason}`,
  };
}

/** 等自动化的唤醒不随用户回来取消（userReturn 只撤定时唤醒）；回执写明，免得模型照搬定时唤醒的说法。 */
const AUTOMATION_WAIT_KEPT = 'A new message from the user does not cancel this wait.';

function jobWake(reason: string, args: Record<string, unknown>) {
  const jobId = readString(args, 'job_id');
  if (!jobId) return { error: 'job_id is required' };
  return {
    input: { kind: 'job' as AgentWakeKind, jobId, reason },
    confirmation: `Parked until automation "${jobId}" finishes. ${AUTOMATION_WAIT_KEPT} `
      + `This turn ends here; you will be resumed then with your reason: ${reason}`,
  };
}

function eventWake(reason: string, args: Record<string, unknown>) {
  const eventName = readString(args, 'event');
  if (!eventName) return { error: 'event is required' };
  return {
    input: { kind: 'event' as AgentWakeKind, eventName, reason },
    confirmation: `Parked until event "${eventName}" happens. ${AUTOMATION_WAIT_KEPT} `
      + `This turn ends here; you will be resumed then with your reason: ${reason}`,
  };
}

export const sleepUntilModule: ToolModule<Record<string, unknown>, string> = {
  schema: sleepUntilSchema,
  createHandler: () => handlerFor(sleepUntilSchema, timeWake),
};

export const wakeOnModule: ToolModule<Record<string, unknown>, string> = {
  schema: wakeOnSchema,
  createHandler: () => handlerFor(wakeOnSchema, jobWake),
};

export const wakeOnEventModule: ToolModule<Record<string, unknown>, string> = {
  schema: wakeOnEventSchema,
  createHandler: () => handlerFor(wakeOnEventSchema, eventWake),
};
