import path from 'node:path';
import { isTurnOpeningMessage, type Message } from '../../src/shared/contract/message';
import { describeRows, expectDb, family, inSessions, recordedTerminalRunError } from './db';
import { writeSalesXlsx } from './fixtures';
import { judgeAnswer, judgeRead, SALES_FILE, type SalesVerdict } from './salesVerdict';
import type { DbSnapshot, FlowDef } from './types';
import { approveCard, driveTurn, openFolderSession, sendMessage, settleBackground } from './ui';

const TURN_TIMEOUT_MS = 300_000;
type Row = Record<string, unknown>;

function parseArgs(raw: unknown): Row | null {
  if (raw && typeof raw === 'object') return raw as Row;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed as Row : null;
  } catch { return null; }
}

// begin 才有 tool_call_id 和参数，complete 通常只有 execution_id 和状态。
// 同一个会话里 ID 有歧义就不采信，其他会话的同名 ID 不影响这里。
function uniqueRows(rows: Row[], key: string): Map<string, Row | null> {
  const index = new Map<string, Row | null>();
  for (const row of rows) {
    const value = row[key];
    if (typeof value === 'string' && value) index.set(value, index.has(value) ? null : row);
  }
  return index;
}

function records(raw: unknown): Row[] {
  const parsed = parseArgs(raw);
  return Array.isArray(parsed) ? parsed.filter(row => row && typeof row === 'object') : [];
}

function completedCalls(data: DbSnapshot, id: string) {
  const events = inSessions(data.toolEvents, [id]);
  const begins = events.filter(e => e.phase === 'begin');
  const byExecution = uniqueRows(begins, 'execution_id');
  const byCall = uniqueRows(begins, 'tool_call_id');
  const messages = inSessions(data.messages, [id]);
  const calls = uniqueRows(messages.filter(m => m.role === 'assistant').flatMap(m => records(m.tool_calls)), 'id');
  const results = uniqueRows(messages.filter(m => m.role === 'tool').flatMap(m =>
    records(m.tool_results).map(row => ({ ...row, timestamp: m.timestamp }))), 'toolCallId');
  const completed = events.filter(e => e.phase === 'complete');
  const byCompletion = uniqueRows(completed, 'execution_id');
  return completed.map(event => {
    const begin = byExecution.get(String(event.execution_id));
    const callId = String(begin?.tool_call_id ?? '');
    const valid = begin && byCompletion.get(String(event.execution_id)) === event
      && begin.tool_name === event.tool_name && byCall.get(callId) === begin
      && (event.tool_call_id == null || event.tool_call_id === callId)
      && !(Number(event.recorded_at) < Number(begin.recorded_at));
    const call = calls.get(callId);
    const direct = parseArgs(begin?.params_json);
    const fallback = call?.name === event.tool_name ? parseArgs(call?.arguments) : null;
    const args = direct && Object.keys(direct).length ? direct : fallback ?? {};
    const match = results.get(callId);
    const result = match && !(Number(match.timestamp) < Number(begin?.recorded_at)) ? match : null;
    return { event, args, valid, result };
  });
}

/** 子会话独立配对取证，不拼接不同调用的返回。没有匹配结果、执行失败的调用不算证据。 */
function salesRead(data: DbSnapshot, ids: string[], workspace: string): SalesVerdict {
  const expected = path.resolve(workspace, SALES_FILE);
  return judgeRead(ids.flatMap((id) => completedCalls(data, id))
    .filter(({ event, valid, result }) => valid && event.status === 'success' && result?.success === true && !result.error)
    .map(({ event, args, result }) => {
      const file = args.file_path ?? args.path;
      return { tool: String(event.tool_name), action: args.action, output: result?.output,
        onSalesFile: typeof file === 'string' && path.resolve(workspace, file.trim()) === expected };
    }));
}

/** 「无法判定」和真错误都不算通过；开头这四个字让跑批的人分得开。 */
const refusal = (verdict: Exclude<SalesVerdict, { kind: 'pass' }>, detail: string) =>
  `${verdict.kind === 'unknown' ? '无法判定：' : ''}${verdict.why}${detail}`;

function describeToolCalls(data: DbSnapshot, ids: string[]): string {
  const rows = ids.flatMap(id => completedCalls(data, id).map(({ event, args }) => ({
    ...event, target: String(args.file_path ?? args.path ?? args.command ?? args.pattern ?? ''),
  })));
  return describeRows(rows, ['tool_name', 'status', 'target']);
}

// 只用用户自己发的前台请求划分轮次。转后台时系统会往同一个会话里补写 user 消息（转述原请求、「后台任务…已完成」的唤醒），
// 那不是新的一轮，拿它们当起点会把前面真实的读表切掉。子会话的任务消息不截断本轮；保留工具消息供 completedCalls 回查。
function salesTurn(data: DbSnapshot, roots: string[], ids: string[]): DbSnapshot {
  const messages = inSessions(data.messages, ids);
  const start = messages.findLastIndex(m => roots.includes(String(m.session_id)) && isTurnOpeningMessage({
    role: m.role as Message['role'], isMeta: Boolean(Number(m.is_meta ?? 0)), metadata: (parseArgs(m.metadata) ?? undefined) as Message['metadata'],
  }));
  const since = Number(messages[start]?.timestamp);
  return {
    ...data,
    messages: messages.slice(start + 1),
    toolEvents: Number.isFinite(since) ? data.toolEvents.filter(e => Number(e.recorded_at) >= since) : data.toolEvents,
  };
}

export const f10: FlowDef = {
  id: 'F10',
  title: '附件分析（xlsx / PDF / 图片）',
  prepare: async (server) => { writeSalesXlsx(server); },
  steps: [
    {
      text: '说「帮我看一下 q1-sales.xlsx，哪个区域哪个月卖得最好，再告诉我各区域一季度的合计」。',
      run: async (env) => {
        env.sessionIds.push(await openFolderSession(env, 'q1 销售分析'));
        await sendMessage(env.page, '帮我看一下 q1-sales.xlsx，哪个区域哪个月卖得最好，再告诉我各区域一季度的合计');
      },
    },
    {
      text: '遇到读文件审批点允许。',
      run: async (env) => {
        let clicks = 0;
        await driveTurn(env.page, {
          onPermissionCard: async (page) => { clicks++; await approveCard(page); },
        }, TURN_TIMEOUT_MS);
        // 模型常把读表转给后台：前台收尾后还要等后台任务做完，才有回复可读
        await settleBackground(env.page, async (page) => { clicks++; await approveCard(page); }, TURN_TIMEOUT_MS);
        env.note(clicks ? `读文件时点了 ${clicks} 次允许` : '没有弹审批卡');
        env.scratch.clicks = clicks;
      },
    },
    {
      // 只认最终交付的那条回复：华东 3 月 150,000 为峰值，三区一季度合计分别是 405,000 / 310,000 / 234,000
      text: '读回复。',
      run: async (env) => {
        const { data } = await env.readDb();
        const ids = family(data, env.sessionIds);
        const terminal = recordedTerminalRunError(data, ids);
        if (terminal) throw new Error(`回复前回合已以终态错误结束：${terminal}`);
        const allReplies = inSessions(data.messages, ids).filter((m) => m.role === 'assistant').map((m) => String(m.content ?? '')).join('\n');
        if (/审批请求超时|超时了，重新发起/.test(allReplies)) throw new Error(`回复是审批超时：${allReplies.replace(/\s+/g, ' ').trim().slice(0, 100)}`);
        const turn = salesTurn(data, env.sessionIds, ids);
        if (!env.scratch.clicks && salesRead(turn, ids, env.server.workspace).kind === 'wrong') env.note('模型没有去读表，只回了反问/说明（模型分支）');
        const final = turn.messages.findLast(m => m.role === 'assistant' && !parseArgs(m.tool_calls)?.length);
        const reply = String(final?.content ?? '').trim();
        if (!reply || reply.endsWith('[cancelled]')) throw new Error('本轮没有交付完整回复');
        const verdict = judgeAnswer(reply);
        if (verdict.kind !== 'pass') throw new Error(refusal(verdict, `：${reply.replace(/\s+/g, ' ').slice(0, 200)}`));
      },
    },
    {
      text: '核对可观测量：ExcelAutomate read 返回了本题 q1-sales.xlsx 的九个数（列目录不算，其他读法无法判定），审批记录都是 ask-approved（没有超时/拒绝）。',
      run: (env) => expectDb(env, (d) => {
        const ids = family(d, env.sessionIds);
        const events = inSessions(d.toolEvents, ids);
        const turn = salesTurn(d, env.sessionIds, ids);
        const read = salesRead(turn, ids, env.server.workspace);
        if (read.kind !== 'pass') return refusal(read, `\n${describeToolCalls(turn, ids)}`);
        env.note(`读表证据：ExcelAutomate ${SALES_FILE}`);
        env.note(events.some((e) => e.tool_name === 'delegate_task') ? '模型转后台（delegate_task）读表' : '模型在前台直接读表');
        const decisions = inSessions(d.permissionDecisions, ids);
        // 审批超时、或点了拒绝才算审批流程出问题；命令分析失败被系统直接拦下是另一回事（模型换了做法），只记下
        const bad = decisions.filter((r) => r.reason === 'timeout' || (r.final_outcome === 'deny' && r.reason === 'user'));
        if (bad.length) return `有被拒绝/超时的审批：\n${describeRows(bad, ['tool_name', 'final_outcome', 'history_outcome', 'reason'])}`;
        const blocked = decisions.filter((r) => r.final_outcome === 'deny' && r.reason !== 'user' && r.reason !== 'timeout');
        if (blocked.length) env.note(`有 ${blocked.length} 条命令被系统直接拦下（${String(blocked[0].reason)}），模型换了做法`);
        if (env.scratch.clicks && !decisions.some((r) => r.history_outcome === 'ask-approved')) return '点过允许，但 permission_decisions 里没有 ask-approved';
        return null;
      }),
    },
  ],
};
