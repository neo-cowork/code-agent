// F10 的判定：只认真实答复里出现过的固定写法，认不出就是「无法判定」，不猜、不理解句意。
// 要扩充写法，先有夜跑里的真实答复，再往下面的固定写法里加；不为设想出来的句子加规则。
export type SalesVerdict = { kind: 'pass' } | { kind: 'wrong' | 'unknown'; why: string };

export const SALES_FILE = 'q1-sales.xlsx';
// 与 fixtures.ts 的 writeSalesXlsx 同一张表；其余金额都由这九个数算出
const CELLS: Record<string, readonly number[]> = {
  华东: [120_000, 135_000, 150_000],
  华北: [98_000, 110_000, 102_000],
  华南: [70_000, 76_000, 88_000],
};
const PEAK = { region: '华东', month: 3, amount: 150_000 } as const;
const REGIONS = Object.keys(CELLS);
const sum = (values: readonly number[]) => values.reduce((n, v) => n + v, 0);
const TOTALS: Record<string, number> = Object.fromEntries(REGIONS.map((r) => [r, sum(CELLS[r])]));
const MONTH_SUMS = [0, 1, 2].map((m) => sum(REGIONS.map((r) => CELLS[r][m])));
const GRAND_TOTAL = sum(MONTH_SUMS);
const gaps = (values: readonly number[]) => values.flatMap((a, i) => values.slice(i + 1).map((b) => Math.abs(a - b)));
// 没写明区域和月份的金额，只要求能由原表算出：九格、每月合计、分区合计，各组内两数的和与差，以及总计
const DERIVED = [GRAND_TOTAL, ...[Object.values(CELLS).flat(), MONTH_SUMS, Object.values(TOTALS)]
  .flatMap((group) => [...group, ...gaps(group), ...group.flatMap((a, i) => group.slice(i + 1).map((b) => a + b))])];
const fmt = (n: number) => n.toLocaleString('en-US');

const MONEY = '[¥￥]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?\\s*万?\\s*元?';
// 金额到此为止：后面还跟着数字、字母、百分号或别的量级，就不是这个数
const MONEY_END = '(?![\\w.%％]|,\\d|\\s*[百千万亿])';
const REGION = `(${REGIONS.join('|')})(?:区域|地区|大区|区)?`;
const toMoney = (s: string) => Math.round(parseFloat(s.replace(/[,¥￥]/g, '')) * (s.includes('万') ? 10_000 : s.includes('千') ? 1_000 : 1) * 100) / 100;

interface Amount { value: number; about: boolean }
const MINUS = '[-−–－]';
/** 「十六万」这类中文数字不换算，见到就算认不出。 */
const CN_AMOUNT = String.raw`[零一二两三四五六七八九十百千壹贰叁肆伍陆柒捌玖拾佰仟]+\s*[百千万亿元]`;
/** 文字按出现顺序拆成区域、全体、月份和金额。每个数字都要有着落：认出是金额，或在 NOT_MONEY 里；其余一律记成 NaN，对什么都对不上。 */
const TOKEN = new RegExp(String.raw`q1-sales\.xlsx|Q1(?!\d)|(华东|华北|华南)|(全公司|三个?(?:大区|地区|区域?)|整体|大盘)|(\d{1,2}|[一二三四五六七八九十]{1,2})\s*月|(?:(约|近)\s*)?((?:${MINUS}\s*)?[¥￥]?(?:${MINUS}\s*)?\d(?:[\d,.]*\d)?)(\s*[万千]?\s*元?)(?!\d|\s*月)|(\p{N}+|${CN_AMOUNT})`, 'giu');
const NOT_MONEY = /^\s*(?:[%％年个格行列名位次倍张条]|季度|(?:[-–—~～至到→、/]\s*\d{1,2}\s*)+月)/;
const CN_MONTH: Record<string, number> = { 一: 1, 二: 2, 三: 3 };
type Token = { at: number; end: number } & ({ region: string } | { whole: true } | { month: number } | { amount: Amount });
function tokens(text: string): Token[] {
  return [...text.matchAll(TOKEN)].flatMap((m): Token[] => {
    const span = { at: m.index, end: m.index + m[0].length };
    if (m[1]) return [{ ...span, region: m[1] }];
    if (m[2]) return [{ ...span, whole: true }];
    if (m[3]) return [{ ...span, month: CN_MONTH[m[3]] ?? Number(m[3]) }];
    const unreadable: Token[] = [{ ...span, amount: { value: Number.NaN, about: false } }];
    if (m[7]) return unreadable;
    if (!m[5]) return []; // 文件名和 Q1 里的数字
    const [before, after] = [text.slice(0, m.index), text.slice(span.end)];
    // 「40.5 万（12 + 13.5 + 15）」：连加的小数字省了「万」
    const inSum = /\d\s*\+\s*$/.test(before) || /^\s*\+\s*\d/.test(after);
    const digits = m[5].replace(/[-−–－¥￥\s]/g, '');
    const unit = m[6].trim() || (inSum && digits.replace(/\D/g, '').length < 4 ? '万' : '');
    const isMoney = unit || /[合总]计\s*[是为：:]?\s*$/.test(before) || digits.replace(/\D/g, '').length > 3;
    if (!unit && NOT_MONEY.test(after) && (!isMoney || (!digits.includes(',') && /^\s*[%％年]/.test(after)))) return [];
    const valid = /^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(digits) && !/[\w.,#$]$/.test(before) && !/^(?:\w|\s*[百千万亿])/.test(after);
    if (!isMoney || !valid) return unreadable;
    return [{ ...span, amount: { value: toMoney(digits + unit) * (/^[¥￥]?\d/.test(m[5]) ? 1 : -1), about: Boolean(m[4]) } }];
  });
}

// 最高月份的两种写法：「卖得最好的一格是华东区 3 月，15 万元」「华东区 3 月卖得最好，15 万元」
const BEST = '(?:[卖看]得)?最好的?(?:一[格档单组笔])?';
const PEAK_FORMS = [
  new RegExp(`^(?:${BEST}|峰值)\\s*(?:是[：:]?|：|:)\\s*${REGION}\\s*(?:的|·)?\\s*(\\d{1,2})\\s*月(?:\\s*[，,=：:]\\s*|，?(?:单月|销售额)\\s*)(?:单月|销售额)?\\s*(${MONEY})${MONEY_END}`),
  new RegExp(`^${REGION}\\s*(?:的|·)?\\s*(\\d{1,2})\\s*月${BEST}\\s*[，,：:]\\s*(${MONEY})${MONEY_END}`),
];
// 各区合计的三种写法：表格的合计列、逐区清单、「一季度合计：华东 …，华北 …，华南 …」
const TOTAL_HEAD = /^(?:一季度|季度|Q1|第一季度)?\s*(?:合计|总计)(?:\s*[（(]元[）)])?$/i;
const MONTH_HEAD = /^([123])\s*月(?:份)?$/;
const REGION_CELL = new RegExp(`^${REGION}$`);
const MONEY_CELL = new RegExp(`^${MONEY}$`);
const LIST_ROW = new RegExp(`^[-*+]\\s*${REGION}\\s*[：:]\\s*(${MONEY})(\\s*[（(].*[）)])?\\s*$`);
const LIST_REGION = new RegExp(`^[-*+]\\s*${REGION}\\s*[：:]`);
const INLINE_ITEM = `${REGION}\\s*(${MONEY})`;
const INLINE_TOTALS = new RegExp(`^(?:各区域?)?一季度合计\\s*[：:]\\s*(${INLINE_ITEM}(?:\\s*[，、；]\\s*${INLINE_ITEM})*)$`);

const RANK = /最好|最高|最多|最佳|最强|最大|峰值|冠军|榜首|第一(?!季)/;
const REVISE = /更正|纠正|修正|改为|改成|应为|应该是|不对|有误|错了|写错|说错|算错|不是|并非|作废|为准/;
// 真实答复里出现过、和原表一致的附带句。连金额写死，数字不同就不匹配
const TRUE_ASIDES = [
  /第二(?:名|高)?(?:同样)?是?华东(?:区)?(?:的)?[，,]?\s*2\s*月\s*[（(]?(?:135,?000|13\.5\s*万)(?!\d)\s*元?/g,
  /华东自己\s*2\s*月\s*13\.5\s*万排第二/g,
  /华北最好的(?:月份)?是\s*2\s*月[（(]110,000[）)]/g,
  /华南最好的(?:月份)?是\s*3\s*月[（(]88,000[）)]/g,
];
const TRUE_RANK = /华东排名为\s*1(?=\s*(?:$|[，,、）)]))/g;

/** 围栏代码块（图表、表格）和正文分开，围栏上的说明另列。没收尾的围栏一直算到文末。 */
function splitCode(reply: string): { body: string[]; blocks: string[]; captions: string[] } {
  const body: string[] = [];
  const captions: string[] = [];
  const blocks: string[][] = [];
  let fence = '';
  for (const line of reply.normalize('NFC').split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})([^`]*)$/.exec(line);
    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = '';
      else blocks[blocks.length - 1].push(line);
    } else if (mark) {
      fence = mark[1];
      blocks.push([]);
      captions.push(mark[2]);
      body.push('');
    } else body.push(line);
  }
  return { body, blocks: blocks.map((lines) => lines.join('\n')), captions };
}

/** bare：光秃秃的数，没写「元」「万」，才可能是行数、宽度，或标题里写明了单位。 */
type Fact = { label: string; amount: number; bare?: boolean };

/** 图表 JSON 里的每个数，连同它所在的行名和列名。 */
function chartFacts(value: unknown, label = '', path = ''): Fact[] {
  if (typeof value === 'number') return [{ label, amount: value, bare: true }];
  if (typeof value === 'string') {
    if (/^#[\da-f]{6}$/i.test(value)) return []; // 图表配色
    if (MONEY_CELL.test(value.trim())) return [{ label, amount: toMoney(value), bare: !/[万元]/.test(value) }];
    return tokens(value).flatMap((t) => ('amount' in t ? [{ label: `${label} ${value}`, amount: t.amount.value }] : []));
  }
  if (Array.isArray(value)) return value.flatMap((v) => chartFacts(v, label, path));
  if (!value || typeof value !== 'object') return [];
  const { headers, rows, ...rest } = value as Record<string, unknown>;
  const names = (cells: unknown[]) => cells.filter((v) => typeof v === 'string' && !MONEY_CELL.test(v.trim())).join(' ');
  if (Array.isArray(headers) && Array.isArray(rows)) {
    return [...chartFacts(rest), ...chartFacts(headers), ...rows.flatMap((row) => (Array.isArray(row)
      ? row.flatMap((cell, i) => chartFacts(cell, `${names(row)} ${String(headers[i] ?? '')}`)) : chartFacts(row)))];
  }
  const own = names(Object.values(value));
  // 「{name: 华东, points: [{x: 3月, …}]}」：里层的数属于外层写明的区域和月份
  const place = Object.values(value).filter((v) => typeof v === 'string' && (REGION_CELL.test(v.trim()) || MONTH_HEAD.test(v.trim()))).join(' ');
  return Object.entries(value).flatMap(([key, v]) => [...(REGIONS.some((r) => key.includes(r)) ? chartFacts(key) : []), ...chartFacts(v, `${own}${path} ${key}`, `${path} ${place} ${key}`)]);
}

// 写着合计的只能是合计；写着增减高低的才可以是差额
const TOTAL_SAID = /合计|总计|累计|季度|一共|总共/;
const MOVE_SAID = /差|多|少|高|低|增|涨|升|降|跌|落|减|超|领先|环比|[+＋]/;
/** 写明了区域或月份的金额，在原表里可以是哪些数：那一格，或那一行一列的合计。 */
function expectedAmounts(regions: string[], whole: boolean, months: number[], total: boolean, moved: boolean): number[] {
  const month = months.at(-1);
  if (month !== undefined && !(month in MONTH_SUMS)) return [];
  const diff = (...groups: number[][]) => (moved ? groups.flat() : []);
  if (!regions.length) {
    if (month === undefined) return whole ? [GRAND_TOTAL, ...(total ? [] : MONTH_SUMS), ...diff(gaps(MONTH_SUMS))] : DERIVED;
    const column = REGIONS.map((r) => CELLS[r][month]);
    return [MONTH_SUMS[month], ...diff(gaps(MONTH_SUMS)), ...(whole || total ? [] : [...column, ...diff(gaps(column), ...REGIONS.map((r) => gaps(CELLS[r])))])];
  }
  const span = (r: string) => (month === undefined ? TOTALS[r] : sum(CELLS[r].slice(Math.min(...months), Math.max(...months) + 1)));
  return [sum(regions.map(span)), ...(total ? [] : regions.map((r) => (month === undefined ? TOTALS[r] : CELLS[r][month]))), ...regions.flatMap((r) => {
    const others = REGIONS.filter((o) => o !== r);
    if (month === undefined) return [...(total ? [] : [...CELLS[r], GRAND_TOTAL]), ...diff(gaps(CELLS[r]), others.map((o) => Math.abs(TOTALS[r] - TOTALS[o])))];
    return diff(gaps(CELLS[r]), others.map((o) => Math.abs(CELLS[r][month] - CELLS[o][month])));
  })];
}

const isRun = (row: readonly number[], values: number[], month?: number) => values.length > 1
  && row.some((_, i) => values.every((v, k) => row[i + k] === v) && (month === undefined || (month >= i && month < i + values.length)));

/** 每个金额归给它前面最近写出的区域和月份，核对原表。返回第一个对不上的数。 */
function misplacedAmount(text: string): number | null {
  let regions: string[] = [];
  let whole = false;
  let months: number[] = [];
  let group: Array<Amount & { total: boolean; moved: boolean }> = [];
  let last: Token | null = null;
  let told = 0; // 上一个金额在哪里结束
  const check = (): number | null => {
    const values = group.map((a) => a.value);
    // 「110,000 → 102,000」「12 万 / 13.5 万 / 15 万」：连着报的几个数是同一行里相邻的几个月
    const rows = regions.length ? regions.map((r) => CELLS[r]) : whole ? [MONTH_SUMS] : [MONTH_SUMS, ...Object.values(CELLS)];
    const inOrder = regions.length > 1 && regions.length === group.length;
    const bad = rows.some((row) => isRun(row, values, months.at(-1)) && (!group[0].total || values.length === row.length)) ? undefined : group.find(({ value, about, total, moved }, i) =>
      !expectedAmounts(inOrder ? [regions[i]] : regions, whole, months, total, moved).some((v) => v === value || (about && Math.abs(v - value) <= v * 0.01)));
    group = [];
    return bad ? bad.value : null;
  };
  for (const token of tokens(text)) {
    if ('amount' in token) {
      const lead = text.slice(last?.end ?? 0, token.at);
      const tail = /^[^，,、；（）()\d]{0,6}/.exec(text.slice(token.end))?.[0] ?? '';
      // 「一季度合计：华东 …」：合计写在区域前面，后面又没写月份
      const total = TOTAL_SAID.test(lead) || (!months.length && /合计|总计/.test(text.slice(told, token.at)));
      group.push({ ...token.amount, total, moved: MOVE_SAID.test(lead + tail) });
      told = token.end;
      last = token;
      continue;
    }
    const bad = check();
    if (bad !== null) return bad;
    const between = last ? text.slice(last.end, token.at) : '';
    if ('month' in token) months = [...(last && 'amount' in last ? [] : months), token.month - 1]; // 报过数再写月份，是另一格
    else {
      // 「华东和华南」是一组；「3 月华东」的月份跟着后面的区域走
      const joined = last && 'region' in last && 'region' in token && /^(?:区域?)?\s*[、和与及]\s*$/.test(between);
      if (!joined) regions = [];
      if (!(last && 'month' in last && /^[的：:\s]*$/.test(between)) && !joined) months = [];
      whole = 'whole' in token;
      if ('region' in token) regions.push(token.region);
    }
    last = token;
  }
  return check();
}

/** 代码块里每个含数字的词，连同正负号和量级一起取出来；格式不对的记成 NaN。「3 月」不算。 */
const CODE_NUMBER = new RegExp(String.raw`(?:[¥￥]?\s*${MINUS}\s*[¥￥]?)?[\w.,#$]*\p{N}[\p{N}\w.,]*(?![\p{N}\w]|\s*月)(?:\s*[百千万亿]+)?\s*元?\s*[%％]?|${CN_AMOUNT}`, 'gu');

/** 代码块不能当答案，只核对：每个数都要等于它那一行一列在原表里的数。对不上或认不出，返回说明。 */
function codeProblem(code: string): string | null {
  let facts: Fact[];
  let isChart = true;
  try {
    facts = chartFacts(JSON.parse(code));
  } catch {
    isChart = false;
    facts = code.split('\n').flatMap((label) => [...label.matchAll(CODE_NUMBER)]
      .map((m) => ({ label, amount: MONEY_CELL.test(m[0].trim()) ? toMoney(m[0]) : Number.NaN, bare: !/[万元]/.test(m[0]) })));
  }
  for (const { label, amount, bare } of facts) {
    const regions = REGIONS.filter((r) => label.includes(r));
    const months = [...new Set([...label.matchAll(/(\d{1,2})\s*月/g)].map((m) => Number(m[1]) - 1))];
    // 图表数据里，行名列名都没有区域和月份、列名也不是合计的小数字（行数、宽度）不是金额
    if (isChart && bare && !regions.length && !months.length && !/[合总]计(?:[（(].*[）)])?$/.test(label) && Math.abs(amount) < 1_000) continue;
    const cells = regions.length ? CELLS[regions[0]] : MONTH_SUMS;
    const expected = regions.length > 1 || months.length > 1 ? null : months.length ? cells[months[0]] : sum(cells);
    if (amount !== expected && !(bare && code.includes('万') && Math.round(amount * 10_000) === expected)) {
      return `代码块里的 ${fmt(amount)}（${label.trim().slice(0, 40)}）和原表对不上`;
    }
  }
  return null;
}

/** 固定写法以外的文字不去理解，只做封闭检查，碰到就不放行：像在改口、另有排名、金额和原表对不上、又报了一次分区合计。 */
function asideProblem(text: string): string | null {
  if (LIST_REGION.test(text)) return `多出一行认不出的分区条目：${text.slice(0, 40)}`;
  for (const part of text.split(/[。；;！!？?]/).filter(Boolean)) {
    const quote = part.trim().slice(0, 40);
    if (REVISE.test(part)) return `附带文字像在改口：${quote}`;
    // 固定附带句里的排名是真的，但不能替后面的「也是全表最高」当主语
    const [before, ...after] = TRUE_ASIDES.reduce((t, aside) => t.replace(aside, '\u0000'), part).split('\u0000');
    const months = [...(before + after.join('')).matchAll(/([\d一二三四五六七八九十]+)\s*月/g)].map((m) => m[1]);
    if (RANK.test(after.join('')) || (RANK.test(before) && (/华北|华南/.test(before + after.join('')) || months.some((m) => m !== '3' && m !== '三')))) return `附带文字另有排名：${quote}`;
    const misplaced = misplacedAmount(part.replace(TRUE_RANK, '华东'));
    if (misplaced !== null) return `附带文字里的 ${fmt(misplaced)} 和原表对不上：${quote}`;
    if (REGIONS.some((r) => part.includes(r)) && /合计|总计|季度|一共|总共/.test(part)
      && tokens(part).some((t) => 'amount' in t && Object.values(TOTALS).includes(t.amount.value))) return `附带文字又写了分区合计：${quote}`;
  }
  return null;
}

type Totals = Record<string, number>;
type TableReading = { totals: Totals; errors: string[]; asides: string[] } | { problem: string };

/** 只认「区域 | … | 一季度合计」这种样式：第一列是区域，恰好一列合计。月份列要和原表一致。 */
function readTable(lines: string[]): TableReading {
  const [head, rule, ...rows] = lines.map((line) => line.replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()));
  const at = head.flatMap((name, i) => (TOTAL_HEAD.test(name) ? [i] : []));
  if (head[0] !== '区域' || at.length !== 1 || !rule?.every((cell) => /^:?-+:?$/.test(cell))) return { problem: '表格不是「区域 … 合计」的固定样式' };
  const totals: Totals = {};
  const errors: string[] = [];
  const asides = head.filter((name, i) => i > 0 && i !== at[0] && !MONTH_HEAD.test(name));
  for (const row of rows) {
    const region = REGION_CELL.exec(row[0])?.[1];
    if (!region) {
      if (REGIONS.some((r) => row[0].includes(r))) return { problem: `表格行「${row[0]}」认不出` };
      asides.push(row[0]);
      // 合计行：每列都要等于那一列的和
      for (let i = 1; i < row.length; i++) {
        const month = MONTH_HEAD.exec(head[i] ?? '');
        const expected = month ? MONTH_SUMS[Number(month[1]) - 1] : i === at[0] ? GRAND_TOTAL : null;
        if (expected !== null && !MONEY_CELL.test(row[i]) && tokens(row[i]).some((t) => 'amount' in t)) return { problem: `表格「${row[0]}」行的 ${row[i]} 认不出` };
        if (expected === null || !MONEY_CELL.test(row[i])) asides.push(row[i]);
        else if (toMoney(row[i]) !== expected) return { problem: `表格「${row[0]}」行的 ${row[i]} 和原表对不上` };
      }
      continue;
    }
    if (region in totals) return { problem: `表格里${region}出现两次` };
    for (let i = 1; i < Math.max(head.length, row.length); i++) {
      const month = MONTH_HEAD.exec(head[i] ?? '');
      if (i !== at[0] && !month) { asides.push(`${region} ${row[i] ?? ''}`); continue; }
      if (!MONEY_CELL.test(row[i] ?? '')) return { problem: `表格里${region}的「${head[i]}」格认不出` };
      const amount = toMoney(row[i]);
      if (!month) totals[region] = amount;
      else if (amount !== CELLS[region][Number(month[1]) - 1]) errors.push(`最终回复把${region} ${month[1]} 月的明细写成了 ${fmt(amount)}（应为 ${fmt(CELLS[region][Number(month[1]) - 1])}）`);
    }
  }
  return { totals, errors, asides };
}

/** 判最终答复：恰好一句最高月份、恰好一份各区合计，数都对，其余文字和代码块没有疑点，才算通过。 */
export function judgeAnswer(reply: string): SalesVerdict {
  const unknown = (why: string): SalesVerdict => ({ kind: 'unknown', why });
  const { body, blocks, captions } = splitCode(reply);
  // 表格行、清单行保持整行；其余按句号拆开，开头「看完了 …：」这类引子单独成句
  const lines = body.map((line) => line.replace(/\*\*|__|`/g, '').trim())
    .flatMap((line) => (/^(?:\||[-*+]\s)/.test(line) ? [line] : line.replace(/^(已?看完了?[^：，。]*)：/, '$1。').split('。')))
    .map((line) => line.trim()).filter(Boolean);
  const peaks: Array<{ region: string; month: number; amount: number }> = [];
  const summaries: Totals[] = [];
  const errors: string[] = [];
  // 不当答案的文字都放进来核对，不能不看就丢
  const asides: string[] = [...captions];
  let list: Totals | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const item = LIST_ROW.exec(line);
    if (item) {
      if (!list) summaries.push(list = {});
      if (item[1] in list) return unknown(`清单里${item[1]}出现两次`);
      list[item[1]] = toMoney(item[2]);
      if (item[3]) asides.push(`${item[1]} ${item[3]}`);
      continue;
    }
    // 「- 三区总计：949,000」这类条目不打断清单
    if (!/^[-*+]/.test(line)) list = null;
    if (line.startsWith('|')) {
      const start = i;
      while (lines[i + 1]?.startsWith('|')) i++;
      const table = readTable(lines.slice(start, i + 1));
      if ('problem' in table) return unknown(table.problem);
      summaries.push(table.totals);
      errors.push(...table.errors);
      asides.push(...table.asides);
      continue;
    }
    const inline = INLINE_TOTALS.exec(line);
    if (inline) {
      const totals: Totals = {};
      for (const [, region, amount] of inline[1].matchAll(new RegExp(INLINE_ITEM, 'g'))) {
        if (region in totals) return unknown(`一季度合计里${region}出现两次`);
        totals[region] = toMoney(amount);
      }
      summaries.push(totals);
      continue;
    }
    const peak = PEAK_FORMS.map((form) => form.exec(line)).find(Boolean);
    if (peak) peaks.push({ region: peak[1], month: Number(peak[2]), amount: toMoney(peak[3]) });
    asides.push(peak ? line.slice(peak[0].length) : line);
  }
  if (peaks.length !== 1) return unknown(`最终回复没有给出「华东区 3 月」这类固定写法的唯一结论（认出 ${peaks.length} 句最高月份）`);
  if (summaries.length !== 1) return unknown(`最终回复没有固定写法的唯一一份季度小结（认出 ${summaries.length} 份各区合计）`);
  for (const problem of [...asides.map(asideProblem), ...blocks.map(codeProblem)]) if (problem) return unknown(problem);

  const [{ region, month, amount }] = peaks;
  if (region !== PEAK.region || month !== PEAK.month) errors.unshift(`最终回复没有给出「华东区 3 月」（说成了${region} ${month} 月）`);
  else if (amount !== PEAK.amount) errors.unshift(`最终回复把华东 3 月的销售额写成了 ${fmt(amount)}（应为 ${fmt(PEAK.amount)}）`);
  for (const r of REGIONS) {
    const got = summaries[0][r];
    if (got === TOTALS[r]) continue;
    const owner = REGIONS.find((other) => TOTALS[other] === got);
    errors.push(owner ? `最终回复把${owner}合计 ${fmt(got)} 写在了${r}名下（串区）`
      : `最终回复没有季度小结（${r}合计 ${fmt(TOTALS[r])}）${got === undefined ? '' : `，写成了 ${fmt(got)}`}`);
  }
  return errors.length ? { kind: 'wrong', why: errors[0] } : { kind: 'pass' };
}

/** 一次已完成、并按 ID 配上返回结果的工具调用。 */
interface SalesToolCall {
  tool: string;
  action: unknown;
  /** 参数里的文件是不是本题的 q1-sales.xlsx。 */
  onSalesFile: boolean;
  output: unknown;
}

/** ExcelAutomate read 的三种输出（table / csv / json）里，三个区域各自整行的九个数是否齐全。 */
function hasSalesRows(output: string): boolean {
  let rows: unknown[][];
  const json = /^\[\n[\s\S]*?\n\]$/m.exec(output);
  try {
    const records = JSON.parse(json?.[0] ?? '') as Array<Record<string, unknown>>;
    rows = records.map((r) => [r['区域'], r['1月'], r['2月'], r['3月']]);
  } catch {
    // 「| 2 | 华东 | 120000 | 135000 | 150000 |」或「2,华东,120000,135000,150000」；行号可以没有
    rows = output.split('\n').map((line) => line.trim().replace(/^\|\s*|\s*\|$/g, '').split(/\s*[|,]\s*/))
      .map((cells) => (/^\d+$/.test(cells[0]) ? cells.slice(1) : cells));
  }
  return REGIONS.every((r) => rows.some((row) => row.map(String).join() === [r, ...CELLS[r]].join()));
}

/** 判读表证据：只认 ExcelAutomate read 读本题文件的返回。Bash、Read 等其他读法不去分析，归为无法判定。 */
export function judgeRead(calls: SalesToolCall[]): SalesVerdict {
  const reads = calls.filter((c) => c.tool === 'ExcelAutomate' && c.action === 'read');
  if (reads.some((c) => c.onSalesFile && typeof c.output === 'string' && hasSalesRows(c.output))) return { kind: 'pass' };
  const others = calls.filter((c) => c.tool === 'Bash' || c.tool === 'Read' || (c.tool === 'ExcelAutomate' && c.action === 'get_range'));
  if (others.length) return { kind: 'unknown', why: `没有 ExcelAutomate 读取本题 ${SALES_FILE} 的完整返回，${[...new Set(others.map((c) => (c.tool === 'ExcelAutomate' ? 'ExcelAutomate get_range' : c.tool)))].join('、')} 不能证明读的是哪份文件` };
  const why = reads.some((c) => c.onSalesFile) ? '返回里没有三个区域完整的九个数' : reads.length ? '读的是其他文件' : '没有成功返回的读表调用';
  return { kind: 'wrong', why: `没有读取本题 ${SALES_FILE} 的工具成功事件：${why}` };
}
