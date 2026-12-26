import path from 'node:path';
import { describeRows, expectDb, family, inSessions, lastAssistantText, recordedTerminalRunError } from './db';
import { writeSalesXlsx } from './fixtures';
import type { DbSnapshot, FlowDef } from './types';
import { approveCard, driveTurn, openFolderSession, sendMessage, settleBackground } from './ui';

const TURN_TIMEOUT_MS = 300_000;
const READ_TOOLS = ['ExcelAutomate', 'Bash', 'Read', 'Glob'];
// 数据与 fixtures.ts 的 writeSalesXlsx 同源：华东 3 月最高 150,000；Q1 合计 华东 405,000 / 华北 310,000 / 华南 234,000
const SALES_FILE = 'q1-sales.xlsx';
const REGION_TOTALS: ReadonlyArray<readonly [string, number]> = [['华东', 405_000], ['华北', 310_000], ['华南', 234_000]];
const PEAK = { region: '华东', amount: 150_000 } as const;
const MARCH = /(?:^|[^\d.])3\s*月|三\s*月/;
// ExcelAutomate 里真正读出单元格值的动作；list_sheets 只列工作表名，不算读表
const EXCEL_READ_ACTIONS = ['read', 'get_range'];
const LISTING_COMMAND = /^\s*(?:ls|find|stat|file|du|tree)\b/;

type Row = Record<string, unknown>;

/** 去掉千分位，把「40.5 万」折成元，取出段落里的全部金额（含月份数字，判据只看「有没有」）。 */
function amountsIn(text: string): number[] {
  const plain = text.replace(/(\d)[,，](?=\d{3}(?!\d))/g, '$1');
  return [...plain.matchAll(/(\d+(?:\.\d+)?)\s*(万)?/g)].map((m) => Math.round(Number(m[1]) * (m[2] ? 10_000 : 1)));
}

/** 按区域名切段：每段从一个区域名起、到下一个区域名止，数字归属于它前面最近的区域。 */
function regionSegments(text: string): Array<{ region: string; text: string }> {
  const names = REGION_TOTALS.map(([r]) => r);
  const re = new RegExp(names.join('|'), 'g');
  const hits = [...text.matchAll(re)];
  return hits.map((m, i) => ({ region: m[0], text: text.slice((m.index ?? 0) + m[0].length, hits[i + 1]?.index ?? text.length) }));
}

/**
 * 只看最终交付那一条回复（会话 + 子会话里最后一条有正文的助手消息），不拼历史。
 * 失败条件借鉴 SpreadsheetBench：逐区比对精确值；漏区、串区（本区段落里出现别区合计）、峰值不在华东 3 月都不过。
 */
function salesAnswerProblem(reply: string): string | null {
  const segments = regionSegments(reply);
  const brief = reply.slice(0, 200);
  const peak = segments.filter((s) => s.region === PEAK.region && MARCH.test(s.text));
  if (!peak.length) return `最终回复没有给出「华东区 3 月」：${brief}`;
  if (!peak.some((s) => amountsIn(s.text).includes(PEAK.amount))) return `最终回复里没有 150,000 元（华东 3 月）：${brief}`;
  for (const [region, total] of REGION_TOTALS) {
    const own = segments.filter((s) => s.region === region);
    const amounts = own.flatMap((s) => amountsIn(s.text));
    if (!amounts.includes(total)) return `最终回复没有季度小结（${region}合计 ${total.toLocaleString('en-US')}）：${brief}`;
    const crossed = REGION_TOTALS.find(([other, value]) => other !== region && amounts.includes(value));
    if (crossed) return `最终回复把${crossed[0]}合计 ${crossed[1].toLocaleString('en-US')} 写在了${region}名下（串区）：${brief}`;
  }
  return null;
}

function parseArgs(raw: unknown): Row | null {
  if (raw && typeof raw === 'object') return raw as Row;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed as Row : null;
  } catch { return null; }
}

/** begin 事件的 params_json 为准；缺了再按 tool_call_id 回查 messages.tool_calls 的参数。 */
function callArgs(data: DbSnapshot, ids: string[], begin: Row | undefined): Row {
  const fromEvent = parseArgs(begin?.params_json);
  if (fromEvent && Object.keys(fromEvent).length) return fromEvent;
  const callId = String(begin?.tool_call_id ?? '');
  if (!callId) return {};
  for (const m of inSessions(data.messages, ids)) {
    const calls = parseArgs(m.tool_calls);
    if (!Array.isArray(calls)) continue;
    const hit = (calls as Row[]).find((c) => String(c.id ?? '') === callId);
    if (hit) return parseArgs(hit.arguments) ?? {};
  }
  return {};
}

/** 这次成功的工具调用是不是读了本题工作目录下的 q1-sales.xlsx：列目录（Glob / ls）和读别的表都不算。 */
function readsSalesFile(tool: string, args: Row, workspace: string): boolean {
  const expected = path.join(workspace, SALES_FILE);
  if (tool === 'Read' || tool === 'ExcelAutomate') {
    if (tool === 'ExcelAutomate' && !EXCEL_READ_ACTIONS.includes(String(args.action ?? ''))) return false;
    const target = args.file_path ?? args.path;
    return typeof target === 'string' && path.resolve(workspace, target.trim()) === expected;
  }
  if (tool === 'Bash') {
    const command = typeof args.command === 'string' ? args.command : '';
    if (!command || LISTING_COMMAND.test(command)) return false;
    return command.includes(expected) || /(?:^|[\s'"`=(])(?:\.\/)?q1-sales\.xlsx/.test(command);
  }
  return false;
}

/** 本次会话（含后台子会话）里读到本题文件的成功工具调用；没有就返回 null，附带全部工具事件便于排查。 */
function salesReadEvidence(data: DbSnapshot, ids: string[], workspace: string): string | null {
  const events = inSessions(data.toolEvents, ids);
  const begins = new Map(events.filter((e) => e.phase === 'begin').map((e) => [String(e.execution_id ?? ''), e]));
  for (const e of events) {
    if (e.phase !== 'complete' || e.status !== 'success' || !READ_TOOLS.includes(String(e.tool_name))) continue;
    const tool = String(e.tool_name);
    const args = callArgs(data, ids, begins.get(String(e.execution_id ?? '')));
    if (readsSalesFile(tool, args, workspace)) return `${tool} ${String(args.file_path ?? args.path ?? args.command ?? '')}`;
  }
  return null;
}

function describeToolCalls(data: DbSnapshot, ids: string[]): string {
  const events = inSessions(data.toolEvents, ids);
  const begins = new Map(events.filter((e) => e.phase === 'begin').map((e) => [String(e.execution_id ?? ''), e]));
  const rows = events.filter((e) => e.phase === 'complete').map((e) => {
    const args = callArgs(data, ids, begins.get(String(e.execution_id ?? '')));
    return { ...e, target: String(args.file_path ?? args.path ?? args.command ?? args.pattern ?? '') };
  });
  return describeRows(rows, ['tool_name', 'status', 'target']);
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
        if (!salesReadEvidence(data, ids, env.server.workspace) && !env.scratch.clicks) env.note('模型没有去读表，只回了反问/说明（模型分支）');
        const problem = salesAnswerProblem(lastAssistantText(data, ids).replace(/\s+/g, ' '));
        if (problem) throw new Error(problem);
      },
    },
    {
      text: '核对可观测量：工具事件确实读了本题的 q1-sales.xlsx（列目录不算），审批记录都是 ask-approved（没有超时/拒绝）。',
      run: (env) => expectDb(env, (d) => {
        const ids = family(d, env.sessionIds);
        const events = inSessions(d.toolEvents, ids);
        const read = salesReadEvidence(d, ids, env.server.workspace);
        if (!read) return `没有读取本题 ${SALES_FILE} 的工具成功事件：\n${describeToolCalls(d, ids)}`;
        env.note(`读表证据：${read}`);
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
