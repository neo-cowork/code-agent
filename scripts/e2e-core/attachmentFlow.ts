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
const PEAK = { region: '华东', month: 3, amount: 150_000 } as const;
const GRAND_TOTAL = REGION_TOTALS.reduce((sum, [, v]) => sum + v, 0);
// ExcelAutomate 里真正读出单元格值的动作；list_sheets 只列工作表名，不算读表
const EXCEL_READ_ACTIONS = ['read', 'get_range'];
const REGIONS = REGION_TOTALS.map(([r]) => r);
const REGION = `(?:${REGIONS.join('|')})`;
const AMOUNT = '\\d+(?:\\.\\d+)?(?!\\s*[月%])(?![\\d.])';
const LIST_SEP = '\\s*[、，,和及与/]\\s*';
const MONTH = /(\d{1,2})\s*月|([一二三四五六七八九十]{1,2})\s*月/g;
const CN_MONTH: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };
// 「谁最好」的说法；「第一季度」不是排名
const RANK = /最好|最高|最多|最佳|峰值|最大|最强|冠军|第一(?!季)|top\s*1/i;
// 区域紧跟排名词 = 该区自己的最好月份（「华北最高的是 2 月」），不是全表峰值
const PER_REGION_RANK = new RegExp(`${REGION}区?的?(?:单月)?(?:销售额?|销量)?(?:最好|最高|最多|最佳|最大)`);
// 比较句里的数字是别人的（「比第二名的 310,000 高出 95,000」）；「占比」不是比较，排名词（领先/第二）也不算
const COMPARISON = /(?<!占)比|高出|多出|超出|超过|相差|差距|低于|少于/;
// 明确在报「合计」的金额：关键词后紧跟的那个数
const TOTAL_CLAIM = new RegExp(`(?:合计|总计|小计|共计|一季度(?:总)?(?:销售额)?)[^\\d\\n。；;月]{0,8}?(?<![\\d.])(${AMOUNT})`, 'g');

type Row = Record<string, unknown>;
type Pair = { region: string; amount: number; total?: boolean };

/** 去千分位、去强调符号，「40.5 万」折成元；保留换行（表格、标题要按行认）。 */
function normalizeAmounts(text: string): string {
  return text
    .replace(/(\d)[,，](?=\d{3}(?!\d))/g, '$1')
    .replace(/[¥￥*#]/g, '')
    .replace(/(\d+(?:\.\d+)?)\s*万/g, (_m, n: string) => String(Math.round(Number(n) * 10_000)));
}

/** 段落里的金额；「3 月」「42.7%」不算金额。 */
function amountsIn(text: string): number[] {
  return [...text.matchAll(new RegExp(`(?<![\\d.])${AMOUNT}`, 'g'))].map((m) => Math.round(Number(m[0])));
}

function monthsIn(text: string): Array<{ month: number; index: number }> {
  return [...text.matchAll(MONTH)].map((m) => ({ month: m[1] ? Number(m[1]) : CN_MONTH[m[2]] ?? 0, index: m.index ?? 0 }));
}

function regionsIn(text: string): Array<{ region: string; index: number }> {
  return [...text.matchAll(new RegExp(REGION, 'g'))].map((m) => ({ region: m[0], index: m.index ?? 0 }));
}

/** markdown 表格：区域作行时整行金额归该区；区域作列时（表头 ≥2 个区域）按列归属。 */
function tablePairs(lines: string[]): { pairs: Pair[]; rest: string[] } {
  const pairs: Pair[] = [];
  const rest: string[] = [];
  let header: Array<string | null> | null = null;
  for (const line of lines) {
    if (!/^\s*\|/.test(line)) { header = null; rest.push(line); continue; }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    const cols = cells.map((c) => REGIONS.find((r) => c.includes(r)) ?? null);
    if (cols.filter(Boolean).length >= 2) { header = cols; continue; }
    const rowRegion = cols.find(Boolean);
    if (rowRegion) pairs.push(...amountsIn(line).map((amount) => ({ region: rowRegion, amount })));
    else if (header) cells.forEach((c, i) => { const region = header?.[i]; if (region) pairs.push(...amountsIn(c).map((amount) => ({ region, amount }))); });
  }
  return { pairs, rest };
}

/**
 * 把最终回复里「区域 ↔ 金额」的明确对应找出来：表格、「华东、华北、华南……分别为 a、b、c」、
 * 「405,000（华东）」、「华东：405,000 / 华东合计 405,000」这类就近写法、只点名一个区域的整句；比较句不配对。
 * 关键词「合计」后紧跟的金额记为该区的合计声明（total），用来抓同一条回复里的前后改口。
 */
function regionPairs(reply: string): Pair[] {
  const { pairs, rest } = tablePairs(normalizeAmounts(reply).split('\n'));
  let text = rest.join('\n');
  const noRegion = `(?:(?!${REGION})[^\\d\\n。；;|])`;
  const listRe = new RegExp(`(${REGION}区?(?:${LIST_SEP}${REGION}区?)+)(${noRegion}{0,20}?)(${AMOUNT}(?:\\s*元)?(?:${LIST_SEP}${AMOUNT}(?:\\s*元)?)+)`, 'g');
  text = text.replace(listRe, (whole, regions: string, gap: string, amounts: string) => {
    const rs = regions.match(new RegExp(REGION, 'g')) ?? [];
    const as = amountsIn(amounts);
    if (rs.length !== as.length) return whole;
    rs.forEach((region, i) => pairs.push({ region, amount: as[i], total: /合计|总计|一季度/.test(gap) }));
    return '。';
  });
  text = text.replace(new RegExp(`(?<![\\d.])(${AMOUNT})\\s*元?\\s*[（(]\\s*(${REGION})`, 'g'), (_m, amount: string, region: string) => {
    pairs.push({ region, amount: Math.round(Number(amount)) });
    return '。';
  });
  const forward = new RegExp(`(${REGION})((?:(?!${REGION})(?:\\d+\\s*月|[^\\d\\n。；;！!？?，,、|（()）]))*?)(?<![\\d.])(${AMOUNT})`, 'g');
  for (const m of text.matchAll(forward)) {
    if (!COMPARISON.test(m[2])) pairs.push({ region: m[1], amount: Math.round(Number(m[3])), total: /合计|总计|小计|共计|一季度/.test(m[2]) });
  }
  // 只点名一个区域、又不是比较句的整句（「华东：1 月 120,000、2 月 135,000、3 月 150,000，合计 405,000」「更正：华北合计应为 …」），句内金额都归它
  for (const sentence of text.split(/[。；;！!？?\n]/)) {
    const named = new Set(sentence.match(new RegExp(REGION, 'g')) ?? []);
    if (named.size !== 1 || COMPARISON.test(sentence)) continue;
    const [region] = [...named];
    pairs.push(...amountsIn(sentence).map((amount) => ({ region, amount })));
    for (const m of sentence.matchAll(TOTAL_CLAIM)) pairs.push({ region, amount: Math.round(Number(m[1])), total: true });
  }
  return pairs;
}

type PeakClaim = { region: string | null; month: number | null; text: string; perRegion: boolean };

/**
 * 「谁最好」的每一处说法：排名词所在句 + 同行余下内容 + 紧跟的至多 3 行（遇空行止），容纳「## 卖得最好的」标题、
 * 「**最好的区域和月份**」加分条这类写法。被点名的区域/月份取排名词之后最先出现的那个（「卖得最好的是华北 2 月，超过华东 3 月…」点名的是华北），
 * 没有再取排名词之前最近的；「不是…而是…」只看「而是」之后。
 */
function peakClaims(reply: string): PeakClaim[] {
  const lines = normalizeAmounts(reply).split('\n');
  const claims: PeakClaim[] = [];
  lines.forEach((line, li) => {
    let offset = 0;
    for (const raw of line.split(/(?<=[。；;！!？?])/)) {
      const sentence = raw;
      const start = offset;
      offset += raw.length;
      const rank = RANK.exec(sentence);
      if (!rank) continue;
      const follow: string[] = [];
      for (let j = li + 1; j < lines.length && j <= li + 3 && lines[j].trim(); j++) follow.push(lines[j]);
      const window = `${line.slice(start)}\n${follow.join('\n')}`;
      const negated = /(?:不是|并非)[\s\S]*而是/.exec(sentence);
      const claimText = negated ? sentence.slice((negated.index ?? 0) + negated[0].length) : sentence;
      const at = negated ? 0 : rank.index;
      const pick = <T extends { index: number }>(items: T[]): T | undefined => items.find((x) => x.index >= at) ?? [...items].reverse().find((x) => x.index < at);
      let region = pick(regionsIn(claimText))?.region ?? null;
      let month = pick(monthsIn(claimText))?.month ?? null;
      // 只排区域、不排月份（「华东一季度合计最高」）不是在答「哪个月」
      if (region && month === null && /合计|总|季度|全季/.test(claimText)) continue;
      if (!region || month === null) {
        const rest = follow.join('\n');
        region ??= regionsIn(rest)[0]?.region ?? null;
        month ??= monthsIn(rest)[0]?.month ?? null;
      }
      claims.push({ region, month, text: window, perRegion: !negated && PER_REGION_RANK.test(sentence) });
    }
  });
  return claims;
}

/**
 * 只看最终交付那一条回复（会话 + 子会话里最后一条有正文的助手消息），不拼历史。
 * 失败条件借鉴 SpreadsheetBench：逐项精确值比对。峰值：全表层面的「谁最好」说法必须都指华东 3 月，且至少一处带 150,000；
 * 合计：三区各自明确对到本区；把别区合计对到本区即串区；同一区报了与本区合计不同的「合计」即前后改口。
 */
function salesAnswerProblem(reply: string): string | null {
  const brief = reply.replace(/\s+/g, ' ').trim().slice(0, 200);
  const claims = peakClaims(reply);
  const overall = claims.filter((c) => !c.perRegion);
  const judged = overall.length ? overall : claims.filter((c) => c.region === PEAK.region);
  const isPeak = (c: PeakClaim) => c.region === PEAK.region && c.month === PEAK.month;
  const wrong = judged.find((c) => !isPeak(c));
  if (!judged.length || wrong) return `最终回复没有给出「华东区 3 月」${wrong ? `（说成了${wrong.region ?? '?'} ${wrong.month ?? '?'} 月）` : ''}：${brief}`;
  if (!judged.some((c) => amountsIn(c.text).includes(PEAK.amount))) return `最终回复里没有 150,000 元（华东 3 月）：${brief}`;
  const pairs = regionPairs(reply);
  for (const { region, amount } of pairs) {
    const owner = REGION_TOTALS.find(([other, value]) => other !== region && value === amount);
    if (owner) return `最终回复把${owner[0]}合计 ${amount.toLocaleString('en-US')} 写在了${region}名下（串区）：${brief}`;
  }
  for (const [region, total] of REGION_TOTALS) {
    if (!pairs.some((p) => p.region === region && p.amount === total)) return `最终回复没有季度小结（${region}合计 ${total.toLocaleString('en-US')}）：${brief}`;
    const conflict = pairs.find((p) => p.region === region && p.total && p.amount !== total && p.amount !== GRAND_TOTAL);
    if (conflict) return `最终回复里${region}合计前后不一致（又写成 ${conflict.amount.toLocaleString('en-US')}）：${brief}`;
  }
  return null;
}

// Bash 只认正面证据：解释器跑脚本/内联代码去加载这份表，或把表内容解出来（unzip -p 工作表 XML、xlsx2csv 等）
const INTERPRETERS = new Set(['python', 'python3', 'node', 'ruby', 'perl', 'Rscript', 'deno', 'bun', 'tsx', 'ts-node', 'osascript']);
const EXTRACTORS = new Set(['xlsx2csv', 'in2csv', 'ssconvert', 'csvlook']);
const INLINE_FLAG = /^-(?:c|e|-eval|p)$/;
const LOADER = /load_workbook|read_excel|ExcelFile|open_workbook|xlrd|readFile|read_file|XLSX\.read|Workbook\(|\bopen\s*\(/;
// 包装词不改变子命令本身（time ls 仍是列举）
const WRAPPERS = new Set(['(', '{', '!', 'time', 'command', 'exec', 'nohup', 'env', 'sudo', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', 'xargs']);

/** 按 shell 语义（引号内不拆）把命令切成子命令：&& || ; | 换行；heredoc 正文先摘出来挂回它所属的子命令。 */
function splitShell(command: string): Array<{ text: string; heredoc: string }> {
  const bodies: string[] = [];
  const flat = command.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n([\s\S]*?)\n\s*\2\s*(?=\n|$)/g, (_m, _q: string, _tag: string, tail: string, body: string) => {
    bodies.push(body);
    return `__HEREDOC_${bodies.length - 1}__${tail}`;
  });
  const parts: string[] = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < flat.length; i++) {
    const ch = flat[i];
    if (quote) { if (ch === quote) quote = ''; cur += ch; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; cur += ch; continue; }
    if (ch === ';' || ch === '\n' || ch === '|' || (ch === '&' && flat[i + 1] === '&')) {
      parts.push(cur);
      cur = '';
      if ((ch === '|' && flat[i + 1] === '|') || ch === '&') i++;
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean).map((text) => {
    const hit = /__HEREDOC_(\d+)__/.exec(text);
    return { text: text.replace(/__HEREDOC_\d+__/, ''), heredoc: hit ? bodies[Number(hit[1])] : '' };
  });
}

const unquote = (token: string): string => token.replace(/^['"(]+|['")]+$/g, '');

function mentionsFile(text: string, cwd: string, expected: string): boolean {
  return [...text.matchAll(/(?:[^\s'"`=(),]*\/)?q1-sales\.xlsx/g)].some((m) => path.resolve(cwd, m[0]) === expected);
}

/** Bash：逐个子命令判；cd 改变后续相对路径的基准；只有真正打开本题表内容的子命令才算读表，探测、列举、复制、提到文件名都不算。 */
function bashReadsSalesFile(command: string, workspace: string, expected: string): boolean {
  let cwd = workspace;
  for (const { text, heredoc } of splitShell(command)) {
    const tokens = text.split(/\s+/).map(unquote).filter(Boolean);
    while (tokens.length && (WRAPPERS.has(tokens[0]) || /^\w+=/.test(tokens[0]))) tokens.shift();
    const program = path.basename(tokens[0] ?? '');
    if (program === 'cd') { cwd = path.resolve(cwd, tokens[1] ?? workspace); continue; }
    if (INTERPRETERS.has(program)) {
      const inline = tokens.slice(1).some((t) => INLINE_FLAG.test(t)) || heredoc;
      if (inline) {
        const code = `${text}\n${heredoc}`;
        if (LOADER.test(code) && mentionsFile(code, cwd, expected)) return true;
      } else if (mentionsFile(tokens.slice(1).join(' '), cwd, expected)) {
        return true;
      }
      continue;
    }
    if (program === 'unzip' && tokens.some((t) => /^-[a-zA-Z]*[pc]/.test(t)) && mentionsFile(text, cwd, expected)) return true;
    if (EXTRACTORS.has(program) && mentionsFile(text, cwd, expected)) return true;
  }
  return false;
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
  if (tool === 'Bash') return typeof args.command === 'string' && bashReadsSalesFile(args.command, workspace, expected);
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
        const problem = salesAnswerProblem(lastAssistantText(data, ids));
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
