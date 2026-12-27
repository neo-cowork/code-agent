import path from 'node:path';
import { isTurnOpeningMessage, type Message } from '../../src/shared/contract/message';
import { describeRows, expectDb, family, inSessions, recordedTerminalRunError } from './db';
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
const REGION_ANY = new RegExp(REGION, 'g');
// 「3 月」「42.7%」不是金额；带量词的计数（「2026 年」「3 个」「第 1 名」）也不是
const AMOUNT = '\\d+(?:\\.\\d+)?(?!\\s*[月%年个名位次周天])(?![\\d.])';
const LIST_SEP = '\\s*[、，,和及与/]\\s*';
const MONTH = /(\d{1,2})\s*月|([一二三四五六七八九十]{1,2})\s*月/g;
const CN_MONTH: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };
// 「谁最好」的说法；「第一季度」不是排名
const RANK = /最好|最高|最多|最佳|峰值|最大|最强|冠军|第一(?!季)|第\s*1\s*名|top\s*1/i;
// 区域紧跟排名词 = 该区自己的最好月份（「华北最高的是 2 月」），不是全表峰值
const PER_REGION_RANK = new RegExp(`${REGION}区?的?(?:单月)?(?:销售额?|销量)?(?:最好|最高|最多|最佳|最大)`);
const REGION_BEFORE_RANK = new RegExp(`${REGION}区?的?(?:单月)?(?:销售额?|销量)?$`);
// 同一句里后一处「最好的是 …」（「华北最高的是 2 月，而全表最高的是华东 3 月」）是这句的结论；
// 前面紧挨着区域的那处（「而华北最高的是 2 月」）说的还是那个区域自己
const LATER_VERDICT = new RegExp(`(?:${RANK.source})\\s*(?:的)?(?:其实|实际上|也|还|才|就)?(?:不|并非)?是`, 'i');
// 排名词前面写着「各区」「每个区域」、后面点了不止一个区域 = 按区域分别排（「各区最高月份：华北 2 月、…」），不是全表说法
const PER_REGION_SCOPE = /各区|各区域|各地区|每个区域|每个区|分区域|逐区|逐个区域/;
// 点明了是拿全部区域比的（「也是全表最高」「在所有区域里最高」）：不论写在哪，都是在答这道题
const OVERALL = /全表|整表|所有区域|全部区域|三个区域|三个区(?:都|里|中|之中|当中)|全场|全部数据|整体上?最/;
// 明显在说某个区域自己的走势（「华北 2 月最高后回落」「华北的峰值出现在 2 月」「是该区最高」），不是在答「谁最好」
const OWN_REMARK = /回落|随后|然后|接着|之后|过后|此后|走高|冲高|见顶|触顶|达峰|(?:峰值|最高值)出现|该区|本区|各自|单看|只看|仅看|内部|走势|趋势/;
// 句首的项目符号、引号和「其中，」「分区域看，」「从三个月的走势看，」这类引语不是主语；引语后面直接是区域 = 这句在说这个区域自己
const LEAD_SYMBOLS = /^[\s\-–—•·>"'“”‘’「」『』]+/;
const LEAD_NOISE = /^(?:(?:\d+[.、)]|其中|另外|此外|而|但|不过|同时|也就是说|换句话说|总的来说|整体(?:上|来看)?|总体(?:上|来看)?|具体(?:来说|而言|到)|值得注意(?:的是)?|需要注意(?:的是)?|可以看到|可见|事实上|实际上|尤其是|特别是|(?:分区域|分区|分地区|逐区|逐个区域|各区内部|各个区域内部|就各区域|就每个区域|就单个区域|从各区|从各区域)(?:来看|看|来说|而言|内部)?|[^，,。；;华东华北华南\d]{0,14}(?:来看|看来|来说|而言|来讲|而论|上看|看))[，,：:\s]*)+/;
// 排名词前面是增幅、占比这类别的维度（「华东 2 月涨幅最高」）：排的不是销售额
const OTHER_DIMENSION = new RegExp(`(?:增幅|涨幅|增速|增长率|增长|占比|份额|比重|贡献|订单|客户|利润|成本|毛利)[^，,。；;！!？?\\n]{0,8}$`);
// 比较句里的数字是别人的（「比第二名的 310,000 高出 95,000」）；「占比」不是比较，排名词（领先/第二）也不算
const COMPARISON = /(?<!占)比|高出|多出|超出|超过|相差|差距|低于|少于/;
// 差额、增幅这类数字不是本体金额（「比第二名高出 15,000」「回落 8,000」）
const DIFFERENCE = /(?<!占)比|高出|多出|超出|超过|相差|差距|差额|低于|少于|领先|落后|增幅|涨幅|增长|上涨|回落|下降|减少|净增|净减|多了|少了|差了|环比|同比|增加|上升|提升|多卖|少卖/;
// 差额词后面跟着「至 / 到 / 达」的，数的是变化后的结果（「较 2 月增加 15,000 至 150,000」），不是差额
const RESULT_WORD = /(?:至|到|达)\s*$/;
// 分句分隔：金额归它所在分句里前面最近的月份 / 区域
const CLAUSE_BREAK = /[，,、；;。：:（）()[\]【】「」『』“”"<>《》—–\n|]/;
// 在报合计的词
const TOTAL_WORD = /合计|总计|小计|共计|季度|全季/;
// 明确在报「合计」的金额：关键词后紧跟的那个数
const TOTAL_CLAIM = new RegExp(`(?:合计|总计|小计|共计|一季度(?:总)?(?:销售额)?)[^\\d\\n。；;月]{0,8}?(?<![\\d.])(${AMOUNT})`, 'g');
// 改口的话：同一句里又给区域一个「是 …」的金额，没有「合计」二字也是在重报合计
const CORRECTION = /更正|纠正|修正|订正|笔误|(?:写|说|算|搞|弄|看|记)错|有误|误写|误算|应为|应该?是|才是|才对|其实|实际(?:上)?(?:是|为)|(?:正确|准确)(?:的)?(?:合计|总数|数字|数值|值|金额)?(?:是|为)|重新(?:计算|核算|统计)|经核对|核对后|抱歉|不好意思|以[^，,。；;！!？?\n]{0,16}为准/;
// 逐月列数字的说法（「华东各月实际为 120,000、135,000、150,000 元」）是在说明细，不是在重报合计
const MONTHLY_LIST = /各月|逐月|每月|每个月|三个月|月度|分月/;
// 改口句里被引述的旧值：数前面有「之前写成了」（「应为 310,000 元（之前写成了 301,000）」），
// 或同一分句里数后面跟着「是错的」（「301,000 元是错的，以 310,000 元为准」）。说的是原来那个错数，不是重新报的合计
const PRIOR_VALUE = /之前|原先|原来|此前|刚才|上文|写成了|误写|误记/;
const WRONG_VALUE = /错的|错了|不对|有误/;
// 这样的分句整体不算数（配对时整句去掉）：数后面才出现「是错的」的，光靠数前面的词认不出来
const QUOTED_CLAUSE = new RegExp(`(?:${PRIOR_VALUE.source})|${WRONG_VALUE.source}`);
// 「不是 A，而是 B」：被否定掉的 A 不算数
const NEGATED = /(?:不是|并非)[^，,。；;！!？?\n]*?[，,]?\s*而是/g;
// 算式「120,000 + 135,000 + 150,000 = 405,000」只留等号后的结果
const EXPRESSION = new RegExp(`${AMOUNT}(?:\\s*[+\\-−×x*]\\s*${AMOUNT})+\\s*=\\s*(${AMOUNT})`, 'g');

type Row = Record<string, unknown>;
type Pair = { region: string; amount: number; total?: boolean };
// 数后面紧跟着的是钱的说法（「1 元」「999 元」）；跟着量词的是在数个数（「1,200 单」「3 行」）
const MONEY_UNIT = /^\s*(?:元|块|圆|RMB)/i;
const COUNT_UNIT = /^\s*(?:单|笔|件|次|家|人|条|款|项|行|种|份|批)/;
type AmountUse = { amount: number; at: number; month: number | null; region: string | null; difference: boolean; total: boolean; operand: boolean; quoted: boolean; stated: boolean; unit: boolean; count: boolean };

/** 去千分位、去强调符号，「40.5 万」折成元；保留换行（表格、标题要按行认）。 */
function normalizeAmounts(text: string): string {
  return text
    .replace(/(\d)[,，](?=\d{3}(?!\d))/g, '$1')
    .replace(/[¥￥*#]/g, '')
    .replace(/(\d+(?:\.\d+)?)\s*万/g, (_m, n: string) => String(Math.round(Number(n) * 10_000)));
}

/** 抹掉引述旧值、被否掉的值的分句（「应为 310,000 元（之前写成了 301,000）」「301,000 元是错的，以 310,000 元为准」）：换成等长的占位字符，别的字符位置不变。 */
function withoutQuotedClauses(text: string): string {
  return text.split(new RegExp(`([${CLAUSE_BREAK.source.slice(1, -1)}])`)).map((piece, i) => i % 2 === 1 || !QUOTED_CLAUSE.test(piece) ? piece : 'x'.repeat(piece.length)).join('');
}

// 这些词后面的数是在数个数、排名次，不是金额
const COUNT_WORD = /(?:名次|排名|记录|行数|条数|个数|数量|次数|月份|序号|编号)(?:是|为)?\s*$|(?:第|[有共])\s*$/;
// 数后面就是分句结束
const CLAUSE_END = /^\s*(?:[，,、；;。：:（）()！!？?\n]|$)/;

/**
 * 写在 `at` 的这个数是不是「明确报出来的一个值」：足四位的都是；不足四位的要求带单位（「1 元」），
 * 或者是分句末尾直接给出的那个数（「华北是 1」「华北：1」），而且前面不是在数个数（「华东共 3 行」「排名第 1」）。
 */
function statedAt(text: string, at: number, end: number): boolean {
  if (Number(text.slice(at, end)) >= 1000) return true;
  if (MONEY_UNIT.test(text.slice(end, end + 4))) return true;
  return CLAUSE_END.test(text.slice(end)) && !COUNT_WORD.test(text.slice(Math.max(0, at - 12), at));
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

/**
 * 金额和它所在的分句：分句里它前面最近的月份、区域；前面有比较 / 增减词的，是差额，前面是「合计」的，是合计，都不是峰值当月的金额。
 * 算式里的操作数（operand）、改口句里被引述的旧值（quoted）也不是重报的合计。
 * at 是金额在原文里的位置。
 */
function amountUses(text: string): AmountUse[] {
  const uses: AmountUse[] = [];
  let month: number | null = null;
  let region: string | null = null;
  let difference = false;
  let total = false;
  let quoted = false;
  let clauseStart = 0;
  let lastEnd = 0;
  for (const m of text.matchAll(new RegExp(`${MONTH.source}|(${REGION})|(${AMOUNT})|${WRONG_VALUE.source}`, 'g'))) {
    const at = m.index ?? 0;
    const crossed = CLAUSE_BREAK.test(text.slice(lastEnd, at));
    // 「301,000 元是错的」：同一分句里已经记下的金额是被否掉的旧值（要在按分句重置之前判）
    if (m[1] === undefined && m[3] === undefined && m[4] === undefined && !crossed) {
      for (const use of uses) if (use.at >= clauseStart) use.quoted = true;
    }
    if (crossed) { month = null; region = null; difference = false; total = false; quoted = false; clauseStart = lastEnd; }
    if (m[4] !== undefined) {
      const before = text.slice(clauseStart, at);
      // 差额词后面直接是「至 / 到 / 达」的，数的是变化后的结果（「较 2 月的 135,000 增加至 150,000」）：不是差额，也不归被比较的那个月
      const result = RESULT_WORD.test(before);
      if (DIFFERENCE.test(before) && !result) difference = true;
      if (result) { month = null; region = null; difference = false; }
      if (TOTAL_WORD.test(before)) total = true;
      if (PRIOR_VALUE.test(before)) quoted = true;
      // 前面紧挨着运算符（「70,000 + 76,000」）、或后面紧跟运算符的，是算式里的操作数；「a + b = 405,000」里等号后的才是结果
      const operand = /\d\s*[+＋×x*=＝−-]\s*$/.test(text.slice(Math.max(0, clauseStart - 12), at)) || /^\s*[+＋×x*=]/.test(text.slice(at + m[0].length));
      uses.push({ amount: Math.round(Number(m[4])), at, month, region, difference, total, operand, quoted, unit: MONEY_UNIT.test(text.slice(at + m[0].length, at + m[0].length + 4)), count: COUNT_UNIT.test(text.slice(at + m[0].length, at + m[0].length + 3)), stated: statedAt(text, at, at + m[0].length) });
    }
    else if (m[3] !== undefined) region = m[3];
    else if (m[1] !== undefined || m[2] !== undefined) month = m[1] ? Number(m[1]) : CN_MONTH[m[2]] ?? 0;
    lastEnd = at + m[0].length;
  }
  return uses;
}

// 表头、行名里标明是合计的（「一季度合计」「Q1」「合计」）：这一列、这一行的数是合计声明，同一条回复里前后不一致要抓
const TOTAL_LABEL = /合计|总计|小计|共计|^(?:一季度|全季|Q1)(?:销售额?)?$/i;

/**
 * markdown 表格：区域作行时整行金额归该区；区域作列时（表头 ≥2 个区域）按列归属。
 * 行名标着合计的（「| 合计 | 405,000 | 310,000 |」），或格子落在合计列里的（「| 华北 | 301,000 |」「| 华北 | 100,000 | … | 301,000 |」
 * 在「一季度合计」列下的那个格），记为该区的合计声明（total）。
 */
function tablePairs(lines: string[]): { pairs: Pair[]; rest: string[] } {
  const pairs: Pair[] = [];
  const rest: string[] = [];
  let header: Array<string | null> | null = null;
  // 每张表第一行（表头）的文字
  let labels: string[] = [];
  let inTable = false;
  for (const line of lines) {
    if (!/^\s*\|/.test(line)) { header = null; labels = []; inTable = false; rest.push(line); continue; }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    const cols = cells.map((c) => REGIONS.find((r) => c.includes(r)) ?? null);
    if (cols.filter(Boolean).length >= 2) { header = cols; labels = cells; inTable = true; continue; }
    if (!inTable) labels = cells;
    inTable = true;
    const rowRegion = cols.find(Boolean);
    if (rowRegion) {
      const rowTotal = TOTAL_LABEL.test(cells.find((c) => c.includes(rowRegion)) ?? '');
      // 逐月明细和合计并排的行（「| 华北 | 100,000 | 110,000 | 100,000 | 310,000 |」）：一格一格看，落在合计列（列头「一季度合计」）里的才是合计声明
      cells.forEach((c, j) => pairs.push(...amountsIn(c).map((amount) => ({ region: rowRegion, amount, total: rowTotal || (j > 0 && labels.length === cells.length && TOTAL_LABEL.test(labels[j] ?? '')) }))));
    } else if (header) cells.forEach((c, i) => { const region = header?.[i]; if (region) pairs.push(...amountsIn(c).map((amount) => ({ region, amount, total: TOTAL_LABEL.test(cells[0] ?? '') }))); });
  }
  return { pairs, rest };
}

/**
 * 表格行以外的每一句，和它是不是在改口（重报前面说过的数）。改口词和被改的数可以不在同一句：
 * 「更正：」换行写「华北是 301,000 元」、「更正一下。华北是…」——改口词单独成句、后面还没有数字时，
 * 管到紧跟的那句话（可以跨行，中间只隔着同样带改口词的话或没说完的半句）；中间转到「谁最好」的说法上就作废
 * （「经核对无误。卖得最好的是华东 3 月，150,000 元」里后面的数字跟着峰值说，不是重报合计）。
 * month：这句说的数是哪个月的——自己点了月份就是那个月；自己没点、接着点了月份的改口词说的（「更正 3 月的数据：」下一行
 * 「- 华东：150,000 元」）就是改口词点的那个月，这样的数是那个月的明细，不是合计。
 */
function prose(reply: string): Array<{ text: string; corrected: boolean; month: number | null }> {
  const { rest } = tablePairs(normalizeAmounts(reply).split('\n'));
  const out: Array<{ text: string; corrected: boolean; month: number | null }> = [];
  let pending = false;
  let carried: number | null = null;
  for (const raw of rest) {
    // 「不是 A，而是 B」里被否定掉的 A 不算数；算式「120,000 + 135,000 + 150,000 = 405,000」只留等号后的结果
    const line = raw.replace(NEGATED, '').replace(EXPRESSION, (_m, result: string) => result);
    for (const text of line.split(/[。；;！!？?\n]/)) {
      if (!text.trim()) continue;
      const cue = CORRECTION.test(text);
      const rank = RANK.test(text);
      const own = [...new Set(monthsIn(text).map((m) => m.month))];
      out.push({ text, corrected: cue || (pending && !rank), month: own.length === 1 ? own[0] ?? null : own.length === 0 && pending ? carried : null });
      if (rank || amountsIn(text).length > 0) pending = false;
      else {
        if (own.length === 1 && (cue || carried === null)) carried = own[0] ?? null;
        pending = cue || (pending && /[，,；;、—–]$/.test(text.trim()));
      }
    }
  }
  return out;
}

/**
 * 把最终回复里「区域 ↔ 金额」的明确对应找出来：表格、「华东、华北、华南……分别为 a、b、c」、
 * 「405,000（华东）」、「华东：405,000 / 华东合计 405,000」这类就近写法、只点名一个区域的整句；比较句不配对。
 * 关键词「合计」后紧跟的金额记为该区的合计声明（total），用来抓同一条回复里的前后改口；
 * 改口的句子（「更正：华北是 301,000 元」）里没写在差额、算式、引述旧值名下的金额，同样记为合计声明
 * （不足四位的要求是明确报出来的值：「1 元」「华北是 1」；「共 3 行」这种计数不算）。
 */
function regionPairs(reply: string): Pair[] {
  const pairs: Pair[] = tablePairs(normalizeAmounts(reply).split('\n')).pairs;
  const noRegion = `(?:(?!${REGION})[^\\d\\n。；;|])`;
  const listRe = new RegExp(`(${REGION}区?(?:${LIST_SEP}${REGION}区?)+)(${noRegion}{0,20}?)(${AMOUNT}(?:\\s*元)?(?:${LIST_SEP}${AMOUNT}(?:\\s*元)?)+)`, 'g');
  const amountRegionRe = new RegExp(`(?<![\\d.])(${AMOUNT})\\s*元?\\s*[（(]\\s*(${REGION})`, 'g');
  const forward = new RegExp(`(${REGION})((?:(?!${REGION})(?:\\d+\\s*月|[^\\d\\n。；;！!？?，,、|（()）]))*?)(?<![\\d.])(${AMOUNT})`, 'g');
  for (const { text: part, corrected, month: carried } of prose(reply)) {
    // 可能是在重报合计的数：不是差额、算式里的操作数、被引述的旧值，而且是明确报出来的值（at 是它在句中的位置）
    const restated = amountUses(part).filter((u) => !u.difference && !u.operand && !u.quoted && u.stated);
    const restatedAt = (at: number) => restated.some((u) => u.at === at);
    // 点了月份、或一个区域名下一口气列了三个数的，是逐月明细，不算
    const named = new Set(part.match(REGION_ANY) ?? []);
    const restates = corrected && !MONTHLY_LIST.test(part) && (named.size > 1 || restated.length < 3);
    const clean = withoutQuotedClauses(part);
    let text = clean.replace(listRe, (whole, regions: string, gap: string, amounts: string, at: number) => {
      const rs = regions.match(REGION_ANY) ?? [];
      const as = amountsIn(amounts);
      if (rs.length !== as.length) return whole;
      const base = at + whole.length - amounts.length;
      const offs = [...amounts.matchAll(new RegExp(AMOUNT, 'g'))].map((m) => m.index ?? 0);
      // 接着改口词点的月份说的数是那个月的明细，不是合计
      rs.forEach((region, i) => pairs.push({ region, amount: as[i], total: (restates && carried === null && restatedAt(base + offs[i])) || /合计|总计|一季度/.test(gap) }));
      return '。';
    });
    text = text.replace(amountRegionRe, (_m, amount: string, region: string) => {
      pairs.push({ region, amount: Math.round(Number(amount)) });
      return '。';
    });
    for (const m of text.matchAll(forward)) {
      // 月份和金额之间只隔几个字的（「华东 1 月 120,000」「华北 2 月是 111,000」）是月度明细，即使在改口的那一句也不算重报合计
      const monthly = carried !== null || /\d\s*月/.test(m[2]);
      const amount = Math.round(Number(m[3]));
      // 「区域 … 排名词 … 金额」这一对是在报峰值（「经核对，华东 3 月卖得最好 150,000 元」），不是重报合计
      if (!COMPARISON.test(m[2])) pairs.push({ region: m[1], amount, total: !monthly && ((restates && restatedAt(m.index + m[0].length - m[3].length) && !RANK.test(m[2])) || /合计|总计|小计|共计|一季度/.test(m[2])) });
    }
    // 只点名一个区域、又不是比较句的整句（「华东：1 月 120,000、2 月 135,000、3 月 150,000，合计 405,000」「更正：华北合计应为 …」），句内金额都归它
    if (named.size !== 1) continue;
    const [region] = [...named];
    if (!COMPARISON.test(part)) pairs.push(...amountsIn(part).map((amount) => ({ region, amount })));
    for (const m of part.matchAll(TOTAL_CLAIM)) pairs.push({ region, amount: Math.round(Number(m[1])), total: true });
    // 「经核对，华东卖得最好，150,000 元」带排名词，是在报峰值，不是在重报合计
    if (restates && !RANK.test(part) && carried === null && monthsIn(part).length === 0) {
      for (const use of restated) pairs.push({ region, amount: use.amount, total: true });
    }
  }
  return pairs;
}

// next：同一行里紧跟说法的那一句（「华东 3 月卖得最好。销售额 150,000 元。」的后一句）；
// line：说法是这一行的最后一句时，紧跟的下一行（「**卖得最好的是华东区 3 月**」下一行的「- 销售额：150,000 元」）；
// overall：这处说法里点明了是拿全部区域比的（「也是全表最高」）；remark：这句明显在说某个区域自己的走势（「华北 2 月最高后回落」）
type PeakClaim = { scope: 'answer' | 'subject' | 'own'; region: string | null; month: number | null; own: string; next: string; line: string; overall: boolean; remark: boolean; after: string[] };
type RankAnchor = { at: number; word: string; concluded: boolean };

/**
 * 一句里以哪处排名词为准：第一处；后面另有一处「最好的是 …」（「华北最高的是 2 月，而全表最高的是华东 3 月」）时，
 * 那处是这句的结论，再算一个。前面紧挨着区域的那处（「而华北最高的是 2 月」）说的还是那个区域自己，不算结论。
 */
function rankAnchors(sentence: string): RankAnchor[] {
  const rank = RANK.exec(sentence);
  // 排的不是销售额本身（「华东 2 月涨幅最高」「华北 3 月占比最高」），和「谁卖得最好」无关
  if (!rank || OTHER_DIMENSION.test(sentence.slice(0, rank.index ?? 0))) return [];
  const at = rank.index ?? 0;
  const first: RankAnchor = { at, word: rank[0], concluded: false };
  const afterRank = at + rank[0].length;
  const later = LATER_VERDICT.exec(sentence.slice(afterRank));
  const between = later ? sentence.slice(afterRank, afterRank + (later.index ?? 0)) : '';
  if (!later || REGION_BEFORE_RANK.test(between) || OTHER_DIMENSION.test(between)) return [first];
  return [first, { at: afterRank + later.index, word: later[0], concluded: true }];
}

/**
 * 以一处排名词为准的说法：`answer` 是排名词在前的全表说法（「卖得最好的是华北 2 月，超过华东 3 月…」点名的是华北），
 * 被点名的区域/月份取排名词之后最先出现的那个，没有再取之前最近的；
 * `subject` 是以区域开头的说法（「华北 2 月最高后回落」「华东三个月都是各区最高」），`own` 是「华北最高的是 2 月」
 * 和「各区最高月份：…」这类逐区各报一个的说法；这两种主语在最前，取最先出现的区域和月份。
 * 「不是…而是…」只看「而是」之后（`nextAt` 是这句下一处排名词的位置：否定夹在两处排名词之间的，只算后一处的）；
 * 排名词之后又改口、且改口后点了区域或月份的（「…华东区（3 月）150,000 元，实际是 2 月」），以改口后的为准。
 */
function claimAt(sentence: string, anchor: RankAnchor, nextAt: number): Omit<PeakClaim, 'after' | 'next' | 'line' | 'overall' | 'remark'> | null {
  const negation = /(?:不是|并非)[\s\S]*而是/.exec(sentence);
  const negated = negation && (negation.index ?? 0) < nextAt ? negation : null;
  const afterNegation = negated ? sentence.slice((negated.index ?? 0) + negated[0].length) : '';
  // 被否定掉的那段不算这句的主语（「不是华北 2 月，而是华东 3 月卖得最好」说的是华东）
  const head = sentence.slice(0, negated ? Math.min(anchor.at, negated.index ?? 0) : anchor.at);
  const restated = sentence.slice(anchor.at + anchor.word.length);
  // 排名词前写着「各区」、后面点了不止一个区域 = 逐区各报一个（「各区最高月份：华北 2 月、华南 3 月、华东 3 月」，
  // 或小标题「各区域最高月份」下每区一行）；这一句自己只点一个区域的（「各区域里卖得最好的是华北 2 月」）仍是全表说法
  const perRegionList = PER_REGION_SCOPE.test(head) && regionsIn(restated).length >= 2;
  const ownBest = PER_REGION_RANK.exec(sentence.slice(Math.max(0, anchor.at - 20), anchor.at + anchor.word.length));
  // 区域紧挨着排名词的（「华北最高的是 2 月」「华北最高的不是 2 月，而是 3 月」）始终说的是这个区域自己，句里有否定也不例外
  const regionOwn = ownBest?.[0].endsWith(anchor.word) || perRegionList;
  const scope: PeakClaim['scope'] = regionOwn ? 'own'
    : negated || anchor.concluded ? 'answer'
      : regionLeads(head) ? 'subject' : 'answer';
  const fixed = negated ? null : CORRECTION.exec(restated);
  const correctedTo = fixed ? restated.slice((fixed.index ?? 0) + fixed[0].length) : '';
  const namesAgain = correctedTo !== '' && (regionsIn(correctedTo).length > 0 || monthsIn(correctedTo).length > 0);
  // 点名的区域、月份都写在排名词前面的（「销售额 1 元，华东区 3 月最高」）：这句整体是在说这个峰值
  const namedBefore = regionsIn(sentence).every((r) => r.index < anchor.at) && monthsIn(sentence).every((m) => m.index < anchor.at);
  const own = negated
    ? (scope === 'subject' ? head : '') + afterNegation
    : scope !== 'answer' ? sentence : namesAgain ? correctedTo : namedBefore ? sentence : restated;
  const region = scope === 'answer' && !negated && !namesAgain ? pickNamed(regionsIn(sentence), anchor.at)?.region ?? null : regionsIn(own)[0]?.region ?? null;
  const month = scope === 'answer' && !negated && !namesAgain ? pickNamed(monthsIn(sentence), anchor.at)?.month ?? null : monthsIn(own)[0]?.month ?? null;
  // 只排区域、不排月份（「华东一季度合计最高」）不是在答「哪个月」
  if (region && month === null && /合计|总|季度|全季/.test(own)) return null;
  return { scope, region, month, own };
}

/** 排名词之后最先出现的那个；没有再取之前最近的。 */
function pickNamed<T extends { index: number }>(items: T[], at: number): T | undefined {
  return items.find((x) => x.index >= at) ?? [...items].reverse().find((x) => x.index < at);
}

/**
 * 「谁最好」的每一处说法 = 这句里在点名峰值的那段话（own），加上紧跟的内容（after：同一行剩下的句子和至多 3 行续行，遇空行止），
 * 容纳「## 卖得最好的」标题、「**最好的区域和月份**」加分条、「华东区 3 月卖得最好。销售额 150,000 元。」这类写法。
 */
function peakClaims(reply: string): PeakClaim[] {
  const lines = normalizeAmounts(reply).split('\n');
  const claims: PeakClaim[] = [];
  lines.forEach((line, li) => {
    let offset = 0;
    for (const sentence of line.split(/(?<=[。；;！!？?])/)) {
      offset += sentence.length;
      const tail = line.slice(offset).trim();
      const follow: string[] = [];
      for (let j = li + 1; j < lines.length && j <= li + 3 && lines[j].trim(); j++) follow.push(lines[j]);
      const after = [...(tail ? [tail] : []), ...follow];
      const anchors = rankAnchors(sentence);
      for (const [i, anchor] of anchors.entries()) {
        const claim = claimAt(sentence, anchor, anchors[i + 1]?.at ?? Infinity);
        if (!claim) continue;
        // 这一句没点名的，从紧跟的内容里取；以区域开头时只看紧接的第一行（逐月明细行的 1 月不是在说峰值）
        const lead = claim.scope === 'answer' ? after.join('\n') : after[0] && new Set(monthsIn(after[0]).map((m) => m.month)).size < 2 ? after[0] : '';
        const region = claim.region ?? regionsIn(lead)[0]?.region ?? null;
        const month = claim.month ?? monthsIn(lead)[0]?.month ?? null;
        // 小标题「各区域最高月份」下每区一行：这一句自己没点区域，后面点了不止一个区域，是逐区各报一个
        const listUnderHeading = claim.scope === 'answer' && (claim.region === null || claim.month === null)
          && PER_REGION_SCOPE.test(sentence.slice(0, anchor.at)) && regionsIn(follow.join('\n')).length >= 2;
        // 「全表」「所有区域」归离它最近的排名词：它一般紧挨在排名词前面（「而全表最高的是」），后面另有一处排名词离它更近的，就不算这处的
        const overallAt = OVERALL.exec(sentence)?.index ?? -1;
        const overall = overallAt >= 0 && overallAt >= anchor.at - 8 && !(overallAt >= (anchors[i + 1]?.at ?? Infinity) - 8);
        claims.push({
          ...claim,
          next: (tail.split(/(?<=[。；;！!？?])/)[0] ?? '').trim(),
          line: tail ? '' : (follow[0] ?? ''),
          overall,
          // 引语（「从三个月的走势看，」）不算这句的内容
          remark: OWN_REMARK.test(sentence.replace(LEAD_SYMBOLS, '').replace(LEAD_NOISE, '')),
          scope: listUnderHeading ? 'own' : claim.scope,
          region,
          month,
          after,
        });
      }
    }
  });
  return claims;
}
/** 句子（去掉引语）是否以区域开头。 */
function regionLeads(head: string): boolean {
  return new RegExp(`^${REGION}`).test(head.replace(LEAD_SYMBOLS, '').replace(LEAD_NOISE, ''));
}

/**
 * 峰值说法给峰值报的金额：说法那一句里第一个不属于别的月份 / 别的区域 / 差额 / 合计的金额；
 * 这一句没有金额时，同一行紧跟的那句也在说这个峰值的（「华东 3 月卖得最好。销售额 150,000 元。」），同样算；
 * 金额另起一行写在要点里的（标题下一行「- 销售额：150,000 元」）也算；
 * 再没有才看紧跟的内容（表格行、逐月明细句里的数字不是峰值的金额）。
 * own：金额是峰值说法自带的（写错了就是「写成了 X」），还是从后面接上来的。
 */
function statedPeakAmount(claim: PeakClaim): { amount: number | null; own: boolean } {
  const isPeakAmount = (u: AmountUse) =>
    // 月度销售额都是六位数：不足四位的数里只有明确当成钱说出来的（「1 元」「999 元」）才算在报金额——
    // 「月份是 3」「排名第 1」这些照旧不是；带量词的是在数个数（「卖出了 1,200 单」）；算式里的操作数也不是
    !u.difference && !u.total && !u.operand && ((u.amount >= 1000 && !u.count) || u.unit)
      && (u.month === null || u.month === claim.month) && (u.region === null || u.region === claim.region);
  const direct = amountUses(claim.own).find(isPeakAmount);
  if (direct) return { amount: direct.amount, own: true };
  // 本区的季度合计和三区总计：另起一行碰到的数是它们的，说明下一行是不带标题的合计清单（「- 华东：405,000」），不是峰值的金额
  const quarterTotals = [GRAND_TOTAL, REGION_TOTALS.find(([region]) => region === claim.region)?.[1]];
  // 紧跟的内容点了别的区域、在报合计或是比较句的，说的不是这个峰值
  const aboutPeak = (text: string) => text !== '' && !COMPARISON.test(text) && !TOTAL_WORD.test(text)
    && regionsIn(text).every((r) => r.region === claim.region);
  const followed = aboutPeak(claim.next) ? amountUses(claim.next).find(isPeakAmount) : undefined;
  if (followed) return { amount: followed.amount, own: true };
  // 下一行是表格、点了不止一个月份的逐月明细，也不算
  const onLine = aboutPeak(claim.line) && !/^\s*\|/.test(claim.line) && new Set(monthsIn(claim.line).map((m) => m.month)).size < 2
    ? amountUses(claim.line).find((u) => isPeakAmount(u) && !quarterTotals.includes(u.amount)) : undefined;
  if (onLine) return { amount: onLine.amount, own: true };
  for (const part of claim.after) {
    // 表格行、点了不止一个月份的句子（逐月明细）不是在报峰值
    if (/^\s*\|/.test(part)) continue;
    for (const sentence of part.split(/(?<=[。；;！!？?])/)) {
      if (new Set(monthsIn(sentence).map((m) => m.month)).size >= 2) continue;
      const use = amountUses(sentence).find(isPeakAmount);
      if (use) return { amount: use.amount, own: false };
    }
  }
  return { amount: null, own: false };
}

/**
 * 有哪一句把华东 3 月的销售额直接写成了别的数（「华东 3 月应为 160,000 元」「华东 3 月是 1 元」；
 * 改口词在上一句、隔一个换行的也算）：月份、区域和数写在同一个分句里，不是差额、合计、算式操作数、引述的旧值；
 * 数后面括号里补的月份、改口词那一句点的月份，也算这个数的月份。
 * 没有这样的句子、或写的仍是 150,000 的，返回 null。带「最高 / 最好」的说法由 peakClaims 判。
 */
function wrongPeakAmount(reply: string): number | null {
  for (const { text, month } of prose(reply)) {
    if (RANK.test(text)) continue;
    // 数自己没跟着月份的，跟这句点的那个月份（「华东：160,000 元（3 月）」、改口词点的月份）；
    // 数自己没跟着区域的，跟这句在它前面点的那一个区域（「- 华东：160,000 元」冒号后面的数）
    const named = regionsIn(text);
    const only = named.length === 1 ? named[0] : undefined;
    const wrong = amountUses(text).find((u) => !u.difference && !u.total && !u.operand && !u.quoted && u.stated && u.amount !== PEAK.amount
      && (u.month ?? month) === PEAK.month
      && (u.region ?? (only && only.index < u.at ? only.region : null)) === PEAK.region);
    if (wrong) return wrong.amount;
  }
  return null;
}

/**
 * 只看最终交付那一条回复（会话 + 子会话里最后一条有正文的助手消息），不拼历史。
 * 失败条件借鉴 SpreadsheetBench：逐项精确值比对。
 * 峰值：回答「谁最好」的说法必须指华东 3 月，报的金额必须是 150,000；没点名的维度不算说错，
 * 点了别的区域或别的月份才是答错。回答之前（含回答本身）以区域开头的说法同样是在答这道题（明显在说那个区域
 * 自己走势的除外）；之后的、以及「华北最高的是 2 月」，是这个区域自己的情况，不算全表说法。
 * 全文没有全表说法、只有「华东最高的是 3 月」的：它算作回答，其后的区域说明同样不算。
 * 合计：三区各自明确对到本区；把别区合计对到本区即串区；同一区报了与本区合计不同的「合计」即前后改口。
 */
function salesAnswerProblem(reply: string): string | null {
  const brief = reply.replace(/\s+/g, ' ').trim().slice(0, 200);
  const claims = peakClaims(reply);
  const complete = (c: PeakClaim) => c.region !== null && c.month !== null;
  const isPeak = (c: PeakClaim) => c.region === PEAK.region && c.month === PEAK.month;
  // 回答所在 = 第一处同时点名了区域和月份的、不是单说某个区域自己走势的说法；全文没有这样的说法时，以区域开头的说法也都按回答判
  const isStatement = (c: PeakClaim) => c.scope === 'answer' || (c.scope === 'subject' && !c.remark);
  const statementAt = claims.findIndex((c) => isStatement(c) && complete(c));
  // 「华东最高的是 3 月」出现在那之前的：它就是在回答，以区域开头的说法只算到它之前
  const ownAt = claims.findIndex((c) => c.scope === 'own' && c.region === PEAK.region && complete(c) && isPeak(c));
  const answeredByOwn = ownAt >= 0 && (statementAt < 0 || ownAt < statementAt);
  const judged = claims.filter((c, i) => c.scope === 'answer' || c.overall
    || (c.scope === 'subject' && !c.remark && (answeredByOwn ? i < ownAt : statementAt < 0 || i <= statementAt))
    || (answeredByOwn && c.scope === 'own' && c.region === PEAK.region));
  const offPeak = (c: PeakClaim) => (c.region !== null && c.region !== PEAK.region) || (c.month !== null && c.month !== PEAK.month);
  // 补充说明里把华东自己的最高月份说成别的月份（「华东区的最高月是 2 月」），跟「华东 3 月卖得最好」自相矛盾
  const wrong = judged.find(offPeak) ?? claims.find((c) => c.region === PEAK.region && c.month !== null && c.month !== PEAK.month);
  if (!judged.some((c) => complete(c) && isPeak(c)) || wrong) return `最终回复没有给出「华东区 3 月」${wrong ? `（说成了${wrong.region ?? '?'} ${wrong.month ?? '?'} 月）` : ''}：${brief}`;
  const stated = claims.filter((c) => complete(c) && isPeak(c)).map(statedPeakAmount);
  const misstated = stated.filter((s) => s.own).map((s) => s.amount).find((a): a is number => a !== null && a !== PEAK.amount);
  if (misstated !== undefined) return `最终回复把华东 3 月的销售额写成了 ${misstated.toLocaleString('en-US')}（应为 150,000）：${brief}`;
  const restated = wrongPeakAmount(reply);
  if (restated !== null) return `最终回复把华东 3 月的销售额写成了 ${restated.toLocaleString('en-US')}（应为 150,000）：${brief}`;
  if (!stated.some((s) => s.amount === PEAK.amount)) return `最终回复里没有 150,000 元（华东 3 月）：${brief}`;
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
// 解释器按 basename 认，带版本号的（python3.12）也算
const INTERPRETER = /^(?:python|pypy|node|ruby|perl)[\d.]*$|^(?:Rscript|deno|bun|tsx|ts-node|osascript)$/;
// 启动器只是把后面的程序跑起来（uv run python …、npx -y xlsx2csv …）；真正的程序仍须是解释器或解出内容的工具
const LAUNCHERS = new Set(['uv', 'uvx', 'pipx', 'pipenv', 'poetry', 'pdm', 'conda', 'hatch', 'rye', 'pyenv', 'npx', 'bunx', 'pnpm', 'yarn']);
const LAUNCHER_WORDS = new Set(['run', 'exec', 'dlx']);
// 启动器里后面跟一个值的花样（--with pandas、-n env）
const VALUED_FLAGS = new Set(['--with', '--with-requirements', '-r', '--python', '-p', '--project', '-P', '--directory', '-C', '--env', '-e', '-n', '--main', '--index', '--script']);
// 内联代码开关：后面那个词就是代码（python -c、node -e、Rscript -e）；--eval=… 直接跟在等号后面。按语言分开：
// -p 在 node 是「求值并打印」，在 perl 是「逐行循环」，不是代码
const INLINE_CODE_FLAGS: Record<Lang, Set<string>> = { py: new Set(['-c']), js: new Set(['-e', '-p', '--eval', '--print']), rb: new Set(['-e']), pl: new Set(['-e', '-E']), r: new Set(['-e', '--eval']), other: new Set(['-e']) };
// 后面还跟着自己一个值的解释器开关（python -W ignore、node --require x、ruby -r csv）。也按语言分开：
// Python 的 -I / -C / -M / -B / -u 都不带值，当成带值的会把后面的 -c 吃掉（真读判成没读）
const INTERPRETER_VALUED_FLAGS: Record<Lang, Set<string>> = {
  py: new Set(['-W', '-X']),
  js: new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '--env-file-if-exists', '--redirect-warnings', '--report-directory', '--openssl-config', '--dns-result-order', '--conditions', '--title']),
  rb: new Set(['-r', '-I', '-C', '-E', '-K', '-y', '-F', '--require', '--include', '--encoding', '--disable', '--enable', '--backtrace-limit']),
  pl: new Set(['-I', '-M', '-C', '-F', '-i']), r: new Set(['--default-packages']), other: new Set(),
};
// 加载表内容的调用（名字后面可以跟一层方法名：CalamineWorkbook.from_path(…)）；只认调用，import 不算。
// open 另外只认内置的（Python 的 open、io.open）：z.open(…) 是 ZipFile 的条目，别的对象的 open(…) 不是在打开文件
const LOADER = /(?<![\w$])(load_workbook|loadWorkbook|read_excel|read_xlsx|read\.xlsx|ExcelFile|open_workbook|XLSX\.read|readFile\w*|read_file|Roo::Excelx|Roo::Spreadsheet|Spreadsheet\.open|CalamineWorkbook|pyexcel\.get_\w*|open)(?:\.[A-Za-z_]\w*)?\s*\(/g;
const ZIP_OPEN = /(?<![\w$])ZipFile\s*\(/g;
// 对象后面的读方法：ZipFile 对象读出 / 解开某个条目才算读表内容（namelist、infolist 只是列目录）；open(…) 拿到的文件对象被读、被逐行遍历才算
const MEMBER_OP = /([A-Za-z_]\w*)\s*\.\s*(read|readline|readlines|readinto|open|extract|extractall)\s*\(/g;
const ITERATE = /(?:^|[^\w.])(?:for\s+[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s+)?in\s+([A-Za-z_]\w*)\s*:/g;
// 加载调用的关键字参数里表示文件的那几个；没有就取第一个位置参数
const FILE_KEYS = /^(?:io|file|filename|fname|path|file_name|filepath|file_path|path_or_buffer|filepath_or_buffer|workbook|xlsxFile|xlsFile|source)$/;
const KEYWORD = /^\s*([A-Za-z_.]\w*)\s*=(?!=)\s*/;
// 这些调用就是进程的工作目录
const CWD_CALLS = /^(?:os\.getcwd|pathlib\.Path\.cwd|Path\.cwd|process\.cwd|Dir\.pwd|getwd|here(?:::here)?)$/;
// 这些调用是把参数拼成路径（后面的绝对路径优先）；单个参数的原样返回
const JOIN_CALLS = /^(?:os\.path\.(?:join|abspath|realpath|normpath)|posixpath\.join|path(?:lib)?\.Path|path\.(?:join|resolve|normalize)|Path|File(?:\.joinpath|\.expand_path)?|file\.path|paste0?|normalizePath|RealPath)$/;
// 只是换个类型、值不变的包装
const WRAP_CALLS = /^(?:str|String|os\.fspath|os\.fsdecode|unicode|to_s|toString|__str__)$/;

type Lang = 'py' | 'js' | 'rb' | 'pl' | 'r' | 'other';
type Literal = { value: string; template: boolean };
// 一次赋值：at 是它在代码里的位置（看它在这个变量被用到之前有没有发生）；end：循环变量只管到循环体结束为止
type Binding = { at: number; value: string; end?: number };
// 函数体、类体的范围；cls：这是个类
type FnBlock = { name: string; from: number; to: number; cls?: boolean };
// at：正在求值的这个表达式在代码里的位置——变量取的是它之前最近的一次赋值；text：换过字符串的代码本身；fns：函数体（参数要到调用点上去求值）
type Scope = { lang: Lang; cwd: string; args: string[]; literals: Literal[]; bindings: Map<string, Binding[]>; depth: number; at: number; text: string; fns: FnBlock[] };

const langOf = (interpreter: string): Lang => /^(?:python|pypy)/.test(interpreter) ? 'py'
  : /^(?:node|deno|bun|tsx|ts-node)$/.test(interpreter) ? 'js'
    : /^ruby/.test(interpreter) ? 'rb' : /^perl/.test(interpreter) ? 'pl' : interpreter === 'Rscript' ? 'r' : 'other';

/** 按 shell 规则切词：引号去掉，双引号里的 \" \$ \` \\ 还原；一个词可以混着几段引号和裸字符（cd "a b"/c）。 */
function shellWords(text: string): string[] {
  const words: string[] = [];
  let word = '';
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? '';
    if (quote === "'") { if (ch === "'") quote = ''; else word += ch; continue; }
    if (quote === '"') {
      if (ch === '"') quote = '';
      else if (ch === '\\' && '"$`\\'.includes(text[i + 1] ?? '') && text[i + 1] !== '\n') word += text[++i];
      else word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') { quote = ch; continue; }
    else if (ch === '\\' && i + 1 < text.length) word += text[++i];
    else if (/\s/.test(ch)) { if (word) words.push(word); word = ''; continue; }
    word += ch;
  }
  if (word) words.push(word);
  return words;
}
// 包装词不改变子命令本身（time ls 仍是列举）
const WRAPPERS = new Set(['time', 'exec', 'nohup', 'env', 'sudo', 'xargs']);
// 这些包装词后面还跟着自己的参数：timeout 30 python3 …、nice -n 10 python3 …、stdbuf -oL python3 …
const WRAPPER_VALUES = new Set(['timeout', 'nice', 'stdbuf']);
// 成块的结构：从开头词到收尾词里面的分隔符不把外层切开；收尾词和引导词后面仍是命令开头
const BLOCK_OPEN = new Set(['{', 'if', 'case', 'for', 'select', 'while', 'until']);
const BLOCK_CLOSE = new Set(['}', 'fi', 'esac', 'done']);
const BLOCK_LEAD = new Set(['!', '{', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', 'time']);
// 会不会执行到、执行几次看不出来的结构（条件、循环、函数定义），和不是命令的算术 (( … ))：整块当成一个成败未知的命令，里面的读取不算
const UNMODELED = /^\(\(|^(?:if|case|for|select|while|until|function)\s|^[\w-]+\s*\(\s*\)/;
// 改变 shell 自己的规则、或者可能直接让它退出的命令：后面的一律当作不一定执行到（激活 Python 环境的 source 除外）
const REWIRES = /^(?:eval|alias|enable|function)\b|^[\w-]+\s*\(\s*\)|^(?:source|\.)\s+(?!\S*\/activate\b)|^set\s+(?:.*\s)?-(?:\w*n\b|o\s+noexec)|^trap\b.*\bexit\b|^shopt\b.*\b(?:lastpipe|extdebug)\b/s;
// 特殊内建命令的重定向打不开时，shell 会直接退出
const SPECIAL_BUILTIN = /^(?::|exec|exit|export|readonly|set|shift|trap|unset)(?:\s|$)/;
// 说不准的当前目录：相对路径都对不上本题表，绝对路径不受影响
const UNKNOWN_DIR = '/\0'.repeat(16);

// shaky：重定向可能打不开、变量展开可能出错，这一段（命令或整个组）可能压根没启动
type Stage = { text: string; shaky: boolean };
// op：和左边那个管道的关系；negated：开头有奇数个独立的 !；stages：| 隔开的各段
type Pipeline = { op: '' | '&&' | '||'; negated: boolean; stages: Stage[] };
type ShellList = { pipelines: Pipeline[]; background: boolean };
// 成败：true 成功、false 失败、undefined 不知道（或没执行到）
type Known = boolean | undefined;

/**
 * rest 开头的这个重定向可能打不开吗：读文件都可能；写文件只有写进 /dev、/tmp 或当前目录的普通文件名才当作打得开；
 * 复制描述符只有标准的三个一定在。here-string 不开文件。
 */
function mayFailToOpen(rest: string): boolean {
  if (rest.startsWith('<<<')) return false;
  const [, op = '', operand = ''] = /^(<>|>>|>\||[<>]&?)[ \t]*((?:\\[\s\S]|'[^']*'|"(?:[^"\\]|\\[\s\S])*"|[^\s;&|<>()'"\\])*)/.exec(rest) ?? [];
  const target = shellWords(operand).join('');
  if (target === '' || /[$`*?]/.test(target)) return true;
  if (op.endsWith('&') && /^(?:\d+|-)$/.test(target)) return !/^[012-]$/.test(target);
  if (target === '/dev/null') return false;
  return op.startsWith('<') || (target.includes('/') && !/^\/(?:dev|tmp)\/[^/]+$/.test(target));
}

/**
 * 按 ; 换行 & 切成列表，列表里按 && || 切成管道，管道里按 | 切成段。引号、反斜杠转义、注释、括号和成块结构里面的不切。
 * heredoc 正文摘进 bodies，原处留占位符：结束标记要顶格独占一行（<<- 前面可以有 tab），没有结束标记的，后面全是正文。
 */
function splitShell(command: string, bodies: string[]): ShellList[] {
  const lists: ShellList[] = [];
  let pipelines: Pipeline[] = [];
  let stages: Stage[] = [];
  let shaky = false;
  let op: Pipeline['op'] = '';
  let cur = '';
  // 还没合上的：" 、( 、$( 、成块结构的开头词
  const open: string[] = [];
  const pending: Array<{ id: number; end: RegExp }> = [];
  let word = '';
  let head = true;
  const endWord = () => {
    if (head && BLOCK_OPEN.has(word)) open.push(word);
    else if (head && BLOCK_CLOSE.has(word)) open.pop();
    if (word) head = head && (BLOCK_LEAD.has(word) || BLOCK_CLOSE.has(word));
    word = '';
  };
  const endStage = () => { if (cur.trim()) stages.push({ text: cur.trim(), shaky }); cur = ''; shaky = false; };
  const endPipeline = (next: Pipeline['op']) => {
    endStage();
    if (!stages.length) return;
    // 只有没加引号、独立成词的 ! 才取反；time 和 command 只是前缀
    const prefix = /^(?:!\s+|time\s+(?:-p\s+)?|(?:command|builtin)\s+(?!-))*/.exec(stages[0].text)?.[0] ?? '';
    stages[0].text = stages[0].text.slice(prefix.length);
    pipelines.push({ op, negated: prefix.replace(/[^!]/g, '').length % 2 === 1, stages });
    stages = [];
    op = next;
  };
  const endList = (background: boolean) => {
    endPipeline('');
    if (pipelines.length) lists.push({ pipelines, background });
    pipelines = [];
    op = '';
  };
  const take = (text: string) => { cur += text; word += text; };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    const next = command[i + 1] ?? '';
    const quoted = open.at(-1) === '"';
    // 组和成块结构里面的，拆开那一层时再看
    if (open.every((o) => o === '"') && ((ch === '$' && /[\w{(]/.test(next)) || (!quoted && /[<>]/.test(ch) && !/[<>]$/.test(cur) && !/^<<-?[^<]/.test(command.slice(i, i + 4)) && mayFailToOpen(command.slice(i))))) shaky = true;
    if (ch === '\\') { if (next !== '\n' || quoted) take(ch + next); i++; continue; }
    if (ch === '"') { if (quoted) open.pop(); else open.push(ch); take(ch); continue; }
    if (ch === '`' || (ch === "'" && !quoted)) {
      let end = command.indexOf(ch, i + 1);
      // $'…' 里的 \' 不是结尾
      if (cur.endsWith('$')) for (end = i + 1; end < command.length && command[end] !== ch; end++) if (command[end] === '\\') end++;
      take(command.slice(i, end < 0 ? undefined : end + 1));
      i = end < 0 ? command.length : end;
      continue;
    }
    if (ch === '(' && (!quoted || cur.endsWith('$'))) {
      open.push(/[$<>]$/.test(cur) ? '$(' : '(');
      cur += ch; word = ''; head = true;
      continue;
    }
    if (quoted) { take(ch); continue; }
    if (ch === ')') {
      endWord();
      // $( … ) 只是词的一部分；子 shell、f()、case 的模式后面又是命令开头
      const substitution = open.at(-1) === '$(';
      if (substitution || open.at(-1) === '(') open.pop();
      cur += ch; word = substitution ? ch : ''; head = !substitution;
      continue;
    }
    if (ch === '#' && !word) { while (i + 1 < command.length && command[i + 1] !== '\n') i++; continue; }
    const heredoc = ch === '<' && !cur.endsWith('<') ? /^<<(-?)[ \t]*(?:\\?([\w.-]+)|'([^'\n]+)'|"([^"\n]+)")/.exec(command.slice(i, i + 200)) : null;
    if (heredoc) {
      const tag = (heredoc[2] ?? heredoc[3] ?? heredoc[4] ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      pending.push({ id: bodies.push('') - 1, end: new RegExp(`(?:^|\\n)${heredoc[1] && '\\t*'}${tag}(?=\\n|$)`) });
      take(` __HEREDOC_${bodies.length - 1}__ `);
      i += heredoc[0].length - 1;
      continue;
    }
    if (ch === '\n') for (const { id, end } of pending.splice(0)) {
      const rest = command.slice(i + 1);
      const hit = end.exec(rest);
      bodies[id] = hit ? rest.slice(0, hit.index) : rest;
      i += hit ? hit.index + hit[0].length : rest.length;
    }
    // >& <& &> >| 是重定向，不是分隔符
    const redirect = (/[&|]/.test(ch) && /[<>]$/.test(cur)) || (ch === '&' && next === '>');
    if (redirect || !/[\s;&|]/.test(ch)) { take(ch); continue; }
    endWord();
    if (/[;&|\n]/.test(ch)) head = true;
    if (open.length || !/[;&|\n]/.test(ch)) { cur += ch; continue; }
    if (ch !== ';' && ch !== '\n' && next === ch) { endPipeline(ch === '&' ? '&&' : '||'); i++; }
    else if (ch === '|') { endStage(); if (next === '&') i++; }
    // 运算符后面换行，列表还没完
    else if (ch !== '\n' || cur.trim()) endList(ch === '&');
  }
  endWord();
  endList(false);
  return lists;
}

/** 退出状态写死的命令：true、: 必成功，false 必失败，exit N 看 N；带重定向或变量的 true 可能失败。其余都说不准（undefined）。 */
function fixedStatus(stage: string): Known {
  const [first = '', code = ''] = shellWords(stage);
  const program = path.basename(first);
  if (program === 'false') return false;
  if (program === 'exit') return /^\d+$/.test(code) ? Number(code) % 256 === 0 : undefined;
  return (program === 'true' || program === ':') && !/[<>$]/.test(stage) ? true : undefined;
}

/**
 * 第 target 个管道在每一种与证据相符的走法里的结局：true 执行了且成功、false 执行了但失败、undefined 没执行到。
 * 从左到右走（&& 和 || 同级），成败写死的只有一种走法，其余成功失败各走一遍；跳过的管道不改变状态。
 * status：这个列表最后的状态（已知成功 true、已知失败 false、不知道 undefined）；shellStatus：所在 shell 的退出状态，同样三种
 * （已知成功退出的，走到 exit 1 的走法就不存在）。对不上的走法去掉。
 * ended：有没有哪种走法在这个列表里就退出了 shell（含 set -e 下失败即退出），后面的列表不一定执行得到。
 */
function outcomesOf(pipelines: Pipeline[], target: number, status: Known, shellStatus: Known, options: { pipefail: boolean; errexit: boolean }): { outcomes: Set<Known>; ended: boolean } {
  type World = { ok: boolean; hit?: boolean; ended: boolean };
  let worlds: World[] = [{ ok: true, ended: false }];
  for (const [i, { op, negated, stages }] of pipelines.entries()) {
    // 管道的状态看最后一段；开了 pipefail 前面几段失败也算失败，说不准
    const fixed = options.pipefail && stages.length > 1 ? undefined : fixedStatus(stages.at(-1)?.text ?? '');
    const ends = stages.length === 1 && /^exit\b|^exec\s+(?![\d&]*[<>])/.test(stages[0].text);
    const next = new Map<string, World>();
    for (const world of worlds) {
      const skipped = world.ended || (op !== '' && world.ok !== (op === '&&'));
      for (const raw of skipped ? [undefined] : fixed === undefined ? [true, false] : [fixed]) {
        const after = raw === undefined ? world : { ok: ends ? raw : raw !== negated, hit: i === target ? raw : world.hit, ended: ends };
        next.set(`${after.ok} ${after.hit} ${after.ended}`, after);
      }
    }
    worlds = [...next.values()];
  }
  worlds = worlds.filter((w) => (w.ended ? shellStatus : status) !== !w.ok);
  return { outcomes: new Set(worlds.map((w) => w.hit)), ended: worlds.some((w) => w.ended || (options.errexit && shellStatus !== true && !w.ok)) };
}

// 转换器的第二个位置参数是输出，unzip 的后续参数是归档成员。只认第一个输入操作数。
const EXTRACTOR_VALUES: Record<string, string[]> = {
  ssconvert: ['-I', '-T', '-O', '--import-type', '--export-type', '--export-options'],
  xlsx2csv: ['-s', '--sheet', '-n', '--sheetname', '-d', '--delimiter', '-c', '--outputencoding', '-f', '--dateformat'],
  in2csv: ['-f', '--format', '--sheet', '-e', '--encoding'],
  csvlook: ['-d', '--delimiter', '-e', '--encoding'],
  unzip: ['-P', '-d'],
};

function extractorReads(program: string, args: string[], cwd: string, expected: string): boolean {
  if (!Object.hasOwn(EXTRACTOR_VALUES, program)) return false;
  if (program === 'unzip' && !args.some((t) => /^-[a-zA-Z]*[pc]/.test(t))) return false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') return !!args[i + 1] && path.resolve(cwd, args[i + 1]) === expected;
    if (EXTRACTOR_VALUES[program]?.includes(arg)) { i++; continue; }
    if (arg.startsWith('-') && arg !== '-') continue;
    return path.resolve(cwd, arg) === expected;
  }
  return false;
}

/**
 * 启动器前缀剥掉后，从真正的程序开始的部分（uv run --with pandas python -c … → python -c …）。
 * `uv run --directory <dir>` 会先切到那个目录，后面的相对路径以它为基准。
 */
function afterLauncher(argv: string[], launcher: string, cwd: string): { argv: string[]; cwd: string } {
  if (!LAUNCHERS.has(launcher)) return { argv, cwd };
  const rest = argv.slice(1);
  while (rest.length && (LAUNCHER_WORDS.has(rest[0]) || rest[0].startsWith('-'))) {
    const flag = rest.shift() ?? '';
    const equals = flag.indexOf('=');
    const name = equals > 0 ? flag.slice(0, equals) : flag;
    if (!VALUED_FLAGS.has(name)) continue;
    const value = equals > 0 ? flag.slice(equals + 1) : rest.shift();
    if (value && (name === '--directory' || name === '-C')) cwd = path.resolve(cwd, value);
  }
  return { argv: rest, cwd };
}

/** 代码里的字符串换成占位符（\uE000 序号 \uE001），注释去掉：调用、赋值都在换过的文本上认，字符串里的「open(」不会被当成调用。 */
function maskStrings(code: string, lang: Lang): { text: string; literals: Literal[] } {
  const literals: Literal[] = [];
  let text = '';
  for (let i = 0; i < code.length;) {
    const ch = code[i] ?? '';
    const block = lang === 'js' && code.startsWith('/*', i);
    if (block || (lang === 'js' && code.startsWith('//', i)) || (lang !== 'js' && lang !== 'other' && ch === '#')) {
      const end = block ? code.indexOf('*/', i + 2) : code.indexOf('\n', i);
      i = end < 0 ? code.length : block ? end + 2 : end;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      // 引号前紧挨着的 1–2 个字母是前缀（f / r / b / rb）；前面还有字母数字的（return'x'）不是
      const prefix = /(^|[^\p{L}\p{N}_$])([A-Za-z]{1,2})$/u.exec(code.slice(Math.max(0, i - 3), i))?.[2]?.toLowerCase() ?? '';
      const quote = code.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      let end = i + quote.length;
      for (; end < code.length && !code.startsWith(quote, end); end++) if (code[end] === '\\') end++;
      const value = code.slice(i + quote.length, end);
      literals.push({ value, template: ch === '`' || (lang === 'py' && prefix.includes('f')) || (lang === 'rb' && ch === '"' && value.includes('#{')) });
      text = `${text.slice(0, text.length - prefix.length)}\uE000${literals.length - 1}\uE001`;
      i = Math.min(code.length, end + quote.length);
      continue;
    }
    text += ch;
    i++;
  }
  return { text, literals };
}

/** `text[open]` 是「(」时和它配对的「)」在哪；配不上返回 -1。 */
function closesAt(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ('([{'.includes(text[i] ?? '')) depth++;
    else if (')]}'.includes(text[i] ?? '')) { depth--; if (depth <= 0) return i; }
  }
  return -1;
}

/** 按最外层的逗号切开（括号里的逗号不算）；at 是每段在原文里的起点。 */
function splitTopAt(text: string): Array<{ text: string; at: number }> {
  const parts: Array<{ text: string; at: number }> = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? ',';
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      const part = text.slice(start, i);
      if (part.trim()) parts.push({ text: part.trim(), at: start + part.length - part.trimStart().length });
      start = i + 1;
    }
  }
  return parts;
}
const splitTop = (text: string): string[] => splitTopAt(text).map((part) => part.text);

const joinPath = (head: string, tail: string) => tail.startsWith('/') || head === '' ? tail : `${head.replace(/\/$/, '')}/${tail}`;

/** 几组候选路径并成一组；有一组认不出就整体认不出。 */
function union(groups: Array<string[] | null>): string[] | null {
  return groups.some((g) => g === null) ? null : [...new Set(groups.flatMap((g) => g ?? []))];
}

/** 字符串字面量的值；f-string / 模板字符串里花括号中的表达式逐个求值后拼回去，求不出的整体算认不出。 */
function literalPaths(literal: Literal | undefined, scope: Scope): string[] | null {
  if (!literal) return null;
  if (!literal.template) return [literal.value];
  const holes = scope.lang === 'js' ? /\$\{([^{}]*)\}/g : scope.lang === 'rb' ? /#\{([^{}]*)\}/g : /\{([^{}]*)\}/g;
  let out = [''];
  let last = 0;
  for (const m of literal.value.matchAll(holes)) {
    const values = pathsOf((m[1] ?? '').replace(/[!:][\s\S]*$/, ''), { ...scope, depth: scope.depth + 1 });
    if (!values || out.length * values.length > 16) return null;
    const head = literal.value.slice(last, m.index);
    out = out.flatMap((a) => values.map((v) => a + head + v));
    last = m.index + m[0].length;
  }
  const tail = literal.value.slice(last);
  return out.map((a) => (a + tail).replace(/\{\{/g, '{').replace(/\}\}/g, '}'));
}

/**
 * 表达式可能代表的路径（相对的按进程工作目录算）：字面量、os.path.join(…) / Path(…) / a / b / a + b、os.getcwd()、
 * sys.argv[1]、先赋值再用的变量、列表和元组里的每一个。认不出的（函数参数、glob 结果、下标取值、会改值的方法）返回 null。
 * 变量的值按读取那一刻算：取这个变量在它之前最近的一次赋值，之后才写的、已经被覆盖掉的都不算。
 */
function pathsOf(expr: string, scope: Scope): string[] | null {
  if (scope.depth > 8 || expr.length > 600) return null;
  const inner = { ...scope, depth: scope.depth + 1 };
  let e = expr.trim();
  while (e.startsWith('(') && closesAt(e, 0) === e.length - 1) e = e.slice(1, -1).trim();
  const literal = /^\uE000(\d+)\uE001$/.exec(e);
  if (literal) return literalPaths(scope.literals[Number(literal[1])], inner);
  // 用到它的时候它是什么值：之前最近的一次赋值。写在后面的不算（print(f); f = 'q1-sales.xlsx'），
  // 被后面的赋值覆盖掉的也不算（f = 'q1-sales.xlsx'; f = 'other.xlsx'; print(f)）
  if (/^[A-Za-z_]\w*$/.test(e)) {
    const bound = latestBinding(scope, e);
    if (!bound) return null;
    // 函数参数：到调用点上去取
    if (bound.value.startsWith('@')) return paramPaths(scope, bound.value.slice(1), e);
    return pathsOf(bound.value, { ...inner, at: bound.at });
  }
  const element = /^([A-Za-z_]\w*)\s*\[\s*(-?\d+)\s*\]$/.exec(e);
  if (element) {
    const bound = latestBinding(scope, element[1] ?? '');
    const list = bound && !bound.value.startsWith('@') ? bound.value.trim() : undefined;
    // 赋成列表、元组的变量取其中一个：files[0]、files[-1]
    if (!list || !/^[[(]/.test(list) || closesAt(list, 0) !== list.length - 1) return null;
    const items = splitTop(list.slice(1, -1));
    const at = Number(element[2]);
    return items[at < 0 ? items.length + at : at] === undefined ? null : pathsOf(items[at < 0 ? items.length + at : at] ?? '', inner);
  }
  const arg = /^(?:sys\.argv|process\.argv|ARGV)\s*\[\s*(\d+)\s*\]$/.exec(e);
  if (arg) { const value = scope.args[Number(arg[1])]; return value === undefined ? null : [value]; }
  if (e.startsWith('[') && closesAt(e, 0) === e.length - 1) return union(splitTop(e.slice(1, -1)).map((item) => pathsOf(item, inner)));
  const items = splitTop(e);
  if (items.length > 1) return union(items.map((item) => pathsOf(item, inner)));
  // 接在一个值后面的方法：Path(…).resolve()、__file__.parent；obj.method() 的 obj 不是值，会改值的（with_suffix、replace）认不出
  const method = /\.([A-Za-z_]\w*)(?:\s*\(\s*\))?$/.exec(e);
  if (method && /[\uE001)\]]$|\.parent$/.test(e.slice(0, e.length - method[0].length))) {
    const base = pathsOf(e.slice(0, e.length - method[0].length), inner);
    if (!base) return null;
    if (method[1] === 'parent' || method[1] === 'dirname') return base.map((p) => path.dirname(p));
    return method[0].endsWith('()') && /^(?:resolve|absolute|as_posix|expanduser|expand_path|to_s|toString|__str__|normpath)$/.test(method[1] ?? '') ? base : null;
  }
  // 顶层运算符：a / b（pathlib 拼路径）、a + b（字符串拼接）
  let depth = 0;
  for (let i = 0; i < e.length; i++) {
    const ch = e[i] ?? '';
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    else if (depth === 0 && (ch === '/' || ch === '+') && /[\uE001)\]\w$]/.test(e.slice(0, i).trimEnd().slice(-1))) {
      const left = pathsOf(e.slice(0, i), inner);
      const right = pathsOf(e.slice(i + 1), inner);
      return left && right ? union(left.map((l) => right.map((r) => ch === '+' ? l + r : joinPath(l, r)))) : null;
    }
  }
  const call = /^([A-Za-z_$][\w$]*(?:(?:::|\s*\.\s*)[A-Za-z_$][\w$]*)*)\s*\(/.exec(e);
  if (call && closesAt(e, call[0].length - 1) === e.length - 1) {
    const name = call[1]?.replace(/\s+/g, '') ?? '';
    const parts = splitTop(e.slice(call[0].length, -1)).map((a) => pathsOf(a, inner));
    if (CWD_CALLS.test(name)) return [scope.cwd];
    if (JOIN_CALLS.test(name)) return parts.length > 0 && parts.every((p): p is string[] => p !== null)
      ? parts.reduce((all, more) => all.flatMap((a) => more.map((b) => joinPath(a, b))), ['']) : null;
    return WRAP_CALLS.test(name) && parts.length === 1 ? parts[0] ?? null : null;
  }
  return null;
}

/** `at` 所在的这一行前面的缩进（Python）。 */
const indentAt = (text: string, at: number): number => { const head = text.slice(text.lastIndexOf('\n', at - 1) + 1, at); return head.length - head.trimStart().length; };

/** `fn` 的调用点（左括号在哪）；定义那一行不算。没有名字的（箭头函数）找不到调用点。 */
function callSites(text: string, fn: string): number[] {
  if (fn === '') return [];
  return [...text.matchAll(new RegExp(`(?<![\\w$])${fn}\\s*\\(`, 'g'))].filter((m) => !/(?:\bdef|\bfunction)\s+$/.test(text.slice(Math.max(0, (m.index ?? 0) - 12), m.index))).map((m) => (m.index ?? 0) + m[0].length - 1);
}

/**
 * 用到 `name` 的位置（scope.at）之前，它最近的一次赋值；之前没赋过值返回 undefined。
 * 只看这一点看得到的赋值：别的函数、别的方法的局部变量不算（嵌套在外层函数里的，外层的算，闭包）。
 * 用在函数体里的：模块级的变量到这个函数最后一处调用点为止都可能已经赋过值——「先定义函数、后面才给变量赋值、再调用」的写法。
 * 循环变量只在循环体里有效。
 * 说不准是哪个值的同样返回 undefined：最近的那次赋值写在条件块里（缩进比读取处深）、而前面还有过别的赋值
 * （if / else、try / except 两支各赋一次的，读取那一刻是哪个分支的值说不准）。
 */
const latestBinding = (scope: Scope, name: string): Binding | undefined => {
  const inside = (f: FnBlock, at: number) => at >= f.from && at < f.to;
  // 所在的最里一层函数 / 类（它的局部变量只在这一层里看得到）；最外一层（它的调用点决定模块级变量到哪一刻的值算数）
  const owner = (at: number) => scope.fns.filter((f) => inside(f, at)).pop();
  const fn = scope.fns.find((f) => inside(f, scope.at));
  const callAt = fn ? callSites(scope.text, fn.name).pop() ?? -1 : -1;
  // 这一点看得到的赋值：模块级的都看得到，函数 / 方法里的只有它所在那一层（含嵌套在里面的）里看得到
  const seen = (b: Binding) => { const own = owner(b.at); return !own || inside(own, scope.at); };
  // 最近的一次绑定是已经跑完的循环：循环变量此刻是循环的最后一项，循环一次都没跑才还是原来的值——认不出
  const latest = (scope.bindings.get(name) ?? []).filter((b) => b.at <= scope.at && seen(b)).sort((a, b) => a.at - b.at).pop();
  if (latest && latest.end !== undefined && scope.at >= latest.end) return undefined;
  const before = (scope.bindings.get(name) ?? []).filter((b) => seen(b) && (b.end === undefined || scope.at < b.end) && (b.at <= scope.at || (!owner(b.at) && b.at <= callAt))).sort((a, b) => a.at - b.at);
  const bound = before.pop();
  if (!bound) return undefined;
  // 最近那次赋值是不是有条件的：看缩进（同一行里先赋值后读取的没有条件；JS 只记花括号外的赋值，没有条件块）
  const conditional = scope.lang === 'py' && indentAt(scope.text, bound.at) > indentAt(scope.text, scope.at) && scope.text.lastIndexOf('\n', bound.at) !== scope.text.lastIndexOf('\n', scope.at);
  return conditional && before.some((other) => other.value !== bound.value) ? undefined : bound;
};

/**
 * 调用 `fn` 时传给参数 `param` 的那个表达式，在每一处调用点上各自求值后并起来（位置参数按顺序对，关键字参数按名字对）。
 * 没有调用点的是空集；调用点上的参数认不出的整体认不出。
 */
function paramPaths(scope: Scope, fn: string, param: string): string[] | null {
  if (fn === '') return null;
  const list = new RegExp(`^\\s*(?:async\\s+)?(?:def|function)\\s+${fn}\\s*\\(([^()]*)\\)`, 'm').exec(scope.text)?.[1];
  // 方法签名的第一个参数是 self / cls，调用时不传
  const names = (list?.split(',').map((p) => p.replace(/^\s*\**/, '').replace(/[=:].*$/, '').trim()) ?? []).filter((p, i) => !(i === 0 && /^(?:self|cls)$/.test(p)));
  const sites: Array<string[] | null> = [];
  for (const open of callSites(scope.text, fn)) {
    const call = parenArgs(scope.text, open);
    const keyword = call.args.findIndex((a) => KEYWORD.exec(a)?.[1] === param);
    const i = keyword >= 0 ? keyword : names.indexOf(param);
    // 调用时没传、签名里带默认值的（def load(path='q1-sales.xlsx'): … load()）：默认值
    const decl = list?.split(',').find((p) => new RegExp(`^\\s*\\**${param}\\s*=`).test(p));
    const arg = call.args[i] ?? decl?.slice(decl.indexOf('=') + 1);
    sites.push(arg === undefined ? null : pathsOf(arg.replace(KEYWORD, ''), { ...scope, depth: scope.depth + 1, at: call.ats[i] ?? scope.at }));
  }
  return sites.length ? union(sites) : [];
}

/** 语句层的赋值：x = …、const x = …、for x in …；调用里的关键字参数（io='…'）、比较（==）、累加（+=）不算。值是换过字符串的文本，at 记在等号 / for 所在处。 */
function bindingsOf(text: string): Map<string, Binding[]> {
  const bindings = new Map<string, Binding[]>();
  const bind = (name: string | undefined, value: string | undefined, at: number, end?: number) => { if (name && value?.trim() !== undefined) bindings.set(name, [...(bindings.get(name) ?? []), { at, value, end }]); };
  let depth = 0;
  let base = 0;
  for (const line of text.split('\n')) {
    const loop = /^for\s+([A-Za-z_]\w*)\s+in\s+([\s\S]+?):\s*$/.exec(line.trim());
    if (loop) {
      // 循环变量只在循环体里有效：到下一行缩进不比 for 深的行为止
      const indent = line.length - line.trimStart().length;
      const after = (text.slice(base + line.length + 1).split('\n'));
      const body = after.findIndex((next) => next.trim() && next.length - next.trimStart().length <= indent);
      bind(loop[1], loop[2], base, base + line.length + 1 + (body < 0 ? after : after.slice(0, body)).reduce((sum, l) => sum + l.length + 1, 0));
    }
    // 函数参数在函数体里盖住外面的同名变量：值记成「@函数名」，用到时到这个函数的调用点上去取（匿名函数的记成 @，认不出）
    const params = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)|^\s*(?:async\s+)?function\s*([A-Za-z_$][\w$]*)\s*\(([^()]*)\)|(?<![A-Za-z_$])\(([^()]*)\)\s*=>/.exec(line);
    const from = params?.[2] ?? params?.[4] ?? params?.[5];
    for (const raw of from?.split(',') ?? []) bind(raw.replace(/^\s*\**/, '').replace(/[=:].*$/, '').trim(), `@${params?.[1] ?? params?.[3] ?? ''}`, base);
    // 推导式、生成器里写在行中间的 for f in …（dfs = {f: pd.read_excel(f) for f in files}）：变量只在这层括号里有效；
    // 迭代的是列表 / 元组 / 字面量就到配对的括号，别的到空白或括号为止
    for (const m of line.matchAll(/\bfor\s+([A-Za-z_]\w*)\s+in\s+/g)) if (m.index) {
      const at = (m.index ?? 0) + m[0].length;
      const rest = line.slice(at);
      const close = '([{'.includes(rest[0] ?? '') ? closesAt(rest, 0) : rest.search(/[\s)\]},]/);
      // 往左找包着这个 for 的那层括号
      let open = m.index ?? 0;
      for (let d = 0; open > 0; open--) {
        const ch = line[open - 1] ?? '';
        if (')]}'.includes(ch)) d++;
        else if ('([{'.includes(ch)) { if (d === 0) break; d--; }
      }
      bind(m[1], rest.slice(0, close < 0 ? rest.length : close + 1), base + open, base + line.length);
    }
    let start = 0;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i] ?? '';
      if ('([{'.includes(ch)) depth++;
      else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
      else if (depth === 0 && ch === '=' && !/[=>]/.test(line[i + 1] ?? '') && !/[=!<>+\-*/%&|^]/.test(line[i - 1] ?? '')) {
        // 值到同一行的分号或行尾为止
        let end = i + 1;
        for (let valueDepth = 0; end < line.length; end++) {
          if ('([{'.includes(line[end] ?? '')) valueDepth++;
          else if (')]}'.includes(line[end] ?? '')) valueDepth = Math.max(0, valueDepth - 1);
          else if (line[end] === ';' && valueDepth === 0) break;
        }
        bind(/(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*$/.exec(line.slice(start, i))?.[1], line.slice(i + 1, end), base + i);
        i = start = end;
      }
    }
    base += line.length + 1;
  }
  return bindings;
}

/** `text[open]` 是「(」的那个调用的参数（按最外层逗号切开，ats 是各参数在 text 里的位置）和右括号的位置。 */
function parenArgs(text: string, open: number): { args: string[]; ats: number[]; close: number } {
  const close = closesAt(text, open);
  const parts = splitTopAt(text.slice(open + 1, close < 0 ? text.length : close));
  return { args: parts.map((part) => part.text), ats: parts.map((part) => part.at + open + 1), close: close < 0 ? text.length : close };
}

/** 加载调用的文件参数在 args 里的下标：有关键字 file / path / io / … 的取它们，没有就取第一个位置参数（pyexcel.get_sheet 只认 file_name=）。 */
function fileArgs(name: string, args: string[]): number[] {
  const keyword = args.map((a, i) => (FILE_KEYS.test(KEYWORD.exec(a)?.[1] ?? '') ? i : -1)).filter((i) => i >= 0);
  if (keyword.length) return keyword;
  const first = args.findIndex((a) => !KEYWORD.test(a));
  return first >= 0 && !name.startsWith('pyexcel.') ? [first] : [];
}

/** 这一处调用赋给了哪个变量（z = zipfile.ZipFile(…)）：只看同一行里它前面的部分。 */
const assignedTo = (text: string, at: number): string => /(?:^|[^\w$.])([A-Za-z_]\w*)\s*=\s*(?:[A-Za-z_]\w*\s*\.\s*)*$/.exec(text.slice(text.lastIndexOf('\n', at - 1) + 1, at))?.[1] ?? '';

/** 参数是个字符串字面量时的值（open(…) 的写模式）。 */
const literalValue = (arg: string | undefined, literals: Literal[]): string | undefined => { const at = /^\uE000(\d+)\uE001$/.exec(arg ?? '')?.[1]; return at === undefined ? undefined : literals[Number(at)]?.value; };

type ReadVerdict = 'yes' | 'maybe' | 'no';

/** 函数体、类体的范围：Python 的 def / class（到下一行缩进不比它深的行为止），JS 的 function 声明。 */
function fnBlocks(text: string, lang: Lang): FnBlock[] {
  const out: FnBlock[] = [];
  if (lang === 'py') {
    const lines = text.split('\n');
    let at = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? '';
      const head = /^(\s*)(def|class)\s+([A-Za-z_]\w*)/.exec(line);
      if (head) {
        let end = text.length;
        for (let j = i + 1; j < lines.length; j++) {
          const next = lines[j] ?? '';
          if (next.trim() && next.length - next.trimStart().length <= (head[1]?.length ?? 0)) { end = at + line.length + 1 + lines.slice(i + 1, j).reduce((sum, l) => sum + l.length + 1, 0); break; }
        }
        out.push({ name: head[3] ?? '', from: at, to: end, cls: head[2] === 'class' });
      }
      at += line.length + 1;
    }
  } else if (lang === 'js') {
    for (const m of text.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
      const close = closesAt(text, text.indexOf('{', closesAt(text, (m.index ?? 0) + m[0].length - 1)));
      out.push({ name: m[1] ?? '', from: m.index ?? 0, to: close < 0 ? text.length : close + 1 });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/**
 * 代码里走不到的范围：恒为假的条件下面的块（Python 的 if False: / if 0: / while False:，连同冒号后面同一行的；
 * JS 的 if (false) { … }、if (0) …;、while (false) { … }），以及定义了却没人调用的函数（Python 的 def、JS 的 function）——
 * 调用它的只有它自己，或只在同样没人调用的函数里。这些范围里的读取没有执行，不算。
 */
function deadRanges(text: string, lang: Lang): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  if (lang === 'py') {
    // dead：还走不到的那一块的缩进（-1 = 不在块里）
    let dead = -1;
    let at = 0;
    for (const line of text.split('\n')) {
      const indent = line.length - line.trimStart().length;
      const body = /^\s*(?:if|elif|while)\s+(?:False|None|0(?:\.0+)?)\s*:(.*)$/.exec(line);
      if (line.trim()) {
        // 缩进回到那一块的外面：走不到的块到此为止
        if (dead >= 0 && indent > dead) out.push([at, at + line.length]);
        else dead = -1;
        if (body) {
          dead = indent;
          // 冒号后面同一行的也算，到同一行的 else: 为止
          const elseAt = /(?:^|;)\s*else\s*:/.exec(body[1] ?? '')?.index ?? body[1]?.length ?? 0;
          out.push([at + line.length - (body[1]?.length ?? 0), at + line.length - (body[1]?.length ?? 0) + elseAt]);
        }
      }
      at += line.length + 1;
    }
  } else if (lang === 'js') {
    const never = String.raw`\b(?:if|while)\s*\(\s*(?:false|0|null|undefined|NaN)\s*\)`;
    for (const m of text.matchAll(new RegExp(`${never}\\s*\\{`, 'g'))) { const close = closesAt(text, (m.index ?? 0) + m[0].length - 1); out.push([m.index ?? 0, close < 0 ? text.length : close + 1]); }
    // 不带花括号的单条语句：到分号或行尾
    for (const m of text.matchAll(new RegExp(`${never}[^;{}\\n]*(?:;|$)`, 'gm'))) out.push([m.index ?? 0, (m.index ?? 0) + m[0].length]);
  }
  // 活着的函数 / 类：名字出现在活着的代码里——不在恒为假的块里、不在它自己里面、不在同样没人调用的函数里。从入口一层层往里认，认到不再增加为止。
  // 双下划线方法（Loader() 一实例化就跑 __init__）跟着类走：类名在别处被用到才算活着。类的定义本身是执行到的，类体不算走不到
  const blocks = fnBlocks(text, lang);
  const live = new Set<string>();
  const liveCls = new Set<string>();
  const inside = (f: FnBlock, at: number) => at >= f.from && at < f.to;
  for (let grew = true; grew;) {
    grew = false;
    // 活着的代码：不在恒为假的块里，也不在任何一个还不活着的函数 / 类里面（它自己这时也还不活着，所以只有它自己里面出现名字不算）
    const reaches = (at: number) => !out.some(([from, to]) => at >= from && at < to) && blocks.every((o) => !inside(o, at) || (o.cls ? liveCls : live).has(o.name));
    for (const b of blocks) {
      const living = b.cls ? liveCls : live;
      const entry = !b.cls && lang === 'py' && /^__\w+__$/.test(b.name) && blocks.some((c) => c.cls && liveCls.has(c.name) && inside(c, b.from));
      if (!living.has(b.name) && (entry || [...text.matchAll(new RegExp(`(?<![\\w$])${b.name}(?![\\w$])`, 'g'))].some((m) => reaches(m.index ?? 0)))) { living.add(b.name); grew = true; }
    }
  }
  for (const d of blocks) if (!d.cls && !live.has(d.name)) out.push([d.from, d.to]);
  return out;
}

/**
 * 内联代码 / 脚本里有没有真正读出本题这份表的内容：某个加载调用打开的就是本题表的完整路径
 * （提到文件名、探测存在性、读到别的表都不算，一个调用只认它自己的参数）；ZipFile 还要读出 / 解开里面的条目才算。
 * 没读到的分两种：`no` 是确定了没读（没有加载调用，或读的是别的表）；`maybe` 是有加载调用、但它打开哪个文件认不出（函数参数、glob 结果）。
 */
function codeReads(codes: string[], lang: Lang, base: { cwd: string; args: string[]; script?: string }, expected: string): ReadVerdict {
  const isExpected = (value: string) => path.resolve(base.cwd, value) === expected;
  // 这个调用的文件参数解析出来是不是本题表（解析不出的记成 maybe）
  let verdict: ReadVerdict = 'no';
  const mark = (value: ReadVerdict) => { if (value === 'maybe') verdict = 'maybe'; };
  const holders = new Map<string, 'zip' | 'file' | 'other'>();
  // 文件参数按它在这个调用里的位置求值：变量的值取读到它的那一刻的（之前最近的一次赋值）
  const opensExpected = (name: string, args: string[], ats: number[], scope: Scope) => {
    // 关键字写法（io=…、file_name=…）只取等号后面的值
    const opened = fileArgs(name, args).map((i) => ({ text: (args[i] ?? '').replace(KEYWORD, ''), at: (ats[i] ?? scope.at) + (args[i] ?? '').length - (args[i] ?? '').replace(KEYWORD, '').length }));
    if (opened.some((a) => holders.get(a.text.trim()) === 'file')) return true;
    const values = opened.map((a) => pathsOf(a.text, { ...scope, at: a.at }));
    if (values.length === 0 || values.some((v) => v === null)) { mark('maybe'); return false; }
    return values.some((v) => (v ?? []).some(isExpected));
  };
  for (const code of codes) {
    const { text, literals } = maskStrings(code, lang);
    // __file__ / __dirname 当成两个现成的字符串字面量（node -e 里 __dirname 就是当前目录）
    const literalOf = (value: string) => { literals.push({ value, template: false }); return `\uE000${literals.length - 1}\uE001`; };
    const bindings = bindingsOf(text);
    // 一开头就有了的
    if (base.script) bindings.set('__file__', [{ at: -1, value: literalOf(base.script) }]);
    bindings.set('__dirname', [{ at: -1, value: literalOf(base.script ? path.dirname(base.script) : '.') }]);
    const scope: Scope = { lang, cwd: base.cwd, args: base.args, literals, bindings, depth: 0, at: 0, text, fns: fnBlocks(text, lang) };
    // 走不到的代码里的读取不算
    const dead = deadRanges(text, lang);
    // 同一段代码里拿着「本题表」的对象（上面 holders 是逐段累加的）
    holders.clear();
    const sites: Array<{ at: number; open: number; name: string; kind: 'load' | 'zip' | 'member' | 'iterate'; op?: string }> = [];
    for (const m of text.matchAll(LOADER)) sites.push({ at: m.index ?? 0, open: (m.index ?? 0) + m[0].length - 1, name: m[1] ?? '', kind: 'load' });
    for (const m of text.matchAll(ZIP_OPEN)) sites.push({ at: m.index ?? 0, open: (m.index ?? 0) + m[0].length - 1, name: 'ZipFile', kind: 'zip' });
    for (const m of text.matchAll(MEMBER_OP)) sites.push({ at: m.index ?? 0, open: -1, name: m[1] ?? '', op: m[2] ?? '', kind: 'member' });
    for (const m of text.matchAll(ITERATE)) sites.push({ at: m.index ?? 0, open: -1, name: m[1] ?? '', kind: 'iterate' });
    // 已经看过的加载调用（open 除外）在文本里占的范围：open(…) 作为参数嵌在里面就是交给了它去读
    const nests: Array<[number, number]> = [];
    for (const site of sites.sort((a, b) => a.at - b.at)) {
      if (dead.some(([from, to]) => site.at >= from && site.at < to)) continue;
      if (site.kind === 'member' || site.kind === 'iterate') {
        const kind = holders.get(site.name);
        // ZipFile 对象：读出 / 解开条目；文件对象：read / readlines，或者被逐行遍历
        const reads = kind === 'zip' ? /^(?:read|open|extract|extractall)$/ : kind === 'file' ? /^(?:read|readline|readlines|readinto)$/ : null;
        if (reads?.test(site.op ?? '') || (site.kind === 'iterate' && kind === 'file')) return 'yes';
        continue;
      }
      const { args, ats, close } = parenArgs(text, site.open);
      const after = text.slice(close + 1);
      if (site.kind === 'zip') {
        const mine = opensExpected('ZipFile', args, ats, scope);
        // 链式：zipfile.ZipFile(…).read(…) / .open(…) / .extract(…)
        if (mine && /^\s*\.\s*(?:read|open|extract|extractall)\s*\(/.test(after)) return 'yes';
        const owner = assignedTo(text, site.at) || /^\s*as\s+([A-Za-z_]\w*)\s*:/.exec(after)?.[1];
        if (owner) holders.set(owner, mine ? 'zip' : 'other');
        continue;
      }
      if (site.name === 'open') {
        if (/\.\s*$/.test(text.slice(0, site.at)) && !/(?:^|[^\w$])(?:io|codecs)\s*\.\s*$/.test(text.slice(0, site.at))) continue;
        // 以写模式打开不是读
        const mode = literalValue(args[1], literals) ?? literalValue(args.find((a) => /^mode\s*=/.test(a))?.replace(KEYWORD, ''), literals);
        if (mode && /^[wax]/i.test(mode)) continue;
      }
      const mine = opensExpected(site.name, args, ats, scope);
      if (site.name !== 'open') nests.push([site.open, close]);
      if (!mine) continue;
      // open(…) 自己不读出内容：后面链着 .read() / .readlines()、交给别的加载调用、逐行遍历，或者拿到的文件对象之后被读才算
      if (site.name === 'open') {
        const owner = assignedTo(text, site.at) || /^\s*as\s+([A-Za-z_]\w*)\s*:/.exec(after)?.[1];
        if (owner) holders.set(owner, 'file');
        if (/^\s*\.\s*(?:read|readline|readlines|readinto)\s*\(/.test(after) || /(?:^|[^\w])in\s*$/.test(text.slice(Math.max(0, site.at - 12), site.at)) || nests.some(([from, to]) => from < site.at && site.open < to)) return 'yes';
        continue;
      }
      return 'yes';
    }
  }
  return verdict;
}

/** 脚本自己的语言（按扩展名）；认不出扩展名的返回空串，按解释器的语言判。 */
const scriptLang = (file: string): Lang | '' => /\.(?:pyw?|ipy)$/i.test(file) ? 'py' : /\.(?:[cm]?js|tsx?|jsx?)$/i.test(file) ? 'js' : /\.rb$/i.test(file) ? 'rb' : /\.(?:pm|pl|t)$/i.test(file) ? 'pl' : /\.r$/i.test(file) ? 'r' : '';

/** 内联代码眼里的命令行参数：Python 是 sys.argv（[-c, …]），Node 是 process.argv（[解释器, …]），Ruby 是 ARGV（只有后面的）。 */
const argvOf = (lang: Lang, interpreter: string, rest: string[]): string[] => lang === 'rb' || lang === 'pl' || lang === 'r' ? rest : [lang === 'py' ? '-c' : interpreter, ...rest];
// 跑脚本时的：Python sys.argv = [脚本, …]；Node process.argv = [解释器, 脚本, …]；Ruby ARGV / Perl @ARGV / R commandArgs() 只有脚本后面的
const scriptArgv = (lang: Lang, interpreter: string, argv: string[]): string[] => (lang === 'js' ? [interpreter, ...argv] : lang === 'py' ? argv : argv.slice(1));

/** 这条子命令点到手里有记录的脚本、又可能在改它：mv / cp / sed -i / tee 这类程序带着它、重定向写进它、解释器跑别的脚本或内联代码时带着它。
 * 改完的样子看不到，记录作废；正在跑的那一个留着，只是看看它的（cat、head、chmod）不算。
 * code 是解释器这次跑的内联代码（含 heredoc）：里面点到脚本名也算——不带空格的一行代码是一个词，按词比不出来。
 * 这条子命令自己用 heredoc / echo / printf 写着的文件接着会重新记上（追加的还要接在原内容后面），不算改到。 */
function forgetChanged(scripts: Scripts, part: { text: string; heredoc: string }, words: string[], cwd: string, program: string, run?: string | null, code = '') {
  const inplace = ['sed', 'perl'].includes(program) ? words.some((w) => /^(?:-[A-Za-z]*i|--in-place)/.test(w)) : /^(?:mv|cp|ln|dd|rm|truncate|patch|install|rsync|sh|bash|zsh|tee|eval)$/.test(program);
  const written = new Set(shellWrites(part.text, part.heredoc).map((w) => path.resolve(cwd, w.file)));
  const targets = [...part.text.matchAll(/(?<![<>&])>{1,2}\s*['"]?([^\s'";|&<>)]+)/g)].map((m) => path.resolve(cwd, m[1] ?? ''));
  for (const key of scripts.keys()) {
    // dd of=a.py 这种「名字=值」的参数按值比；带空格的词（sh -c 的脚本、内联代码）看里面有没有点到它
    const named = (run !== undefined || inplace) && (code.includes(path.basename(key)) || words.some((w) => { const v = w.slice(w.lastIndexOf('=') + 1).replace(/[)]+$/, ''); return /\s/.test(v) ? v.includes(path.basename(key)) : run !== undefined ? path.resolve(cwd, v) === key : v === path.basename(key) || path.resolve(cwd, v) === key; }));
    if (key !== run && (named || (!written.has(key) && targets.includes(key)))) scripts.delete(key);
  }
}

/** 剥掉包装词和变量赋值前缀，剩下真正的程序和参数。 */
function commandWords(text: string): string[] {
  let words = shellWords(text);
  for (;;) {
    const first = words[0] ?? '';
    const name = path.basename(first);
    // timeout 必带一个时长；nice、stdbuf 只在后面跟着自己的选项时才多跳一项（nice -n 还要再跳一项）
    const own = name === 'timeout' ? 1 : (words[1] ?? '').startsWith('-') ? 1 : 0;
    const skip = 1 + own + (name === 'nice' && words[1] === '-n' ? 1 : 0);
    if (WRAPPER_VALUES.has(name) || WRAPPERS.has(first) || /^\w+=/.test(first)) words = words.slice(skip);
    else return words;
  }
}

/**
 * Bash：只有真正打开本题表内容的子命令才算读表，探测、列举、复制、提到文件名都不算；而且它必须在每一种与证据相符的走法里都执行到
 * （见 outcomesOf）。工具只记了整条命令成功，这只约束最后一个前台列表，前面的列表和放到后台的走了哪条分支不能倒推；
 * succeeded 为 false（整条放到后台跑，成功只是启动了）时什么也不约束。
 * cd 改变后续相对路径的基准，执行不执行说不准的 cd 让目录变成说不准。
 * 这里不模拟 shell：看不出一定执行到的（条件、循环、函数、eval、trap、xargs……）一律不采信。
 * 内联代码和这次会话里写出来的脚本按代码里加载调用的参数判；没有记录的脚本不算（命令行上点名的文件名只是个参数）。
 * 子命令里用 heredoc / echo 写出的脚本先记下来，同一条命令后面跑它的时候才查得到；
 * 子命令会改到的脚本（mv、cp、sed -i、重定向、内联代码、别的脚本）先前记的内容作废，见 forgetChanged。
 */
function bashReadsSalesFile(command: string, start: string, succeeded: boolean, expected: string, scripts: Scripts): boolean {
  const bodies: string[] = [];
  const options = { pipefail: /\bpipefail\b/.test(command), errexit: /\bset\s+(?:.*\s)?-(?:\w*e|o\s+errexit)/.test(command) };
  let cwd = start;
  // 换到现在这个目录的 cd 没有证明成功过：相对路径要等命令自己成功了才算数
  let guessed = false;
  let read = false;
  // 返回这段里有没有可能退出 shell（退出了，后面的就执行不到）。reached：这段本身一定执行到；status / shellStatus 同 outcomesOf
  const walk = (code: string, reached: boolean, status: Known, shellStatus: Known): boolean => {
    let left = false;
    const lists = splitShell(code, bodies);
    for (const [n, { pipelines, background }] of lists.entries()) {
      const before = [cwd, guessed] as const;
      const known = !background && n === lists.length - 1 ? status : undefined;
      let ended = false;
      for (const [i, { stages }] of pipelines.entries()) {
        const { outcomes, ended: exits } = outcomesOf(pipelines, i, known, background ? undefined : shellStatus, options);
        ended = exits;
        if (![...outcomes].some((o) => o !== undefined)) continue;
        const certain = reached && !left && !outcomes.has(undefined);
        for (const [k, { text: stage, shaky }] of stages.entries()) {
          const alone = stages.length === 1;
          // 管道的状态只由最后一段决定：前面几段自己成没成功都说不准
          const last = k === stages.length - 1;
          const proven = last && certain && !outcomes.has(false);
          const started = certain && (proven || !shaky);
          const failed = last && !outcomes.has(true) && (alone || !options.pipefail);
          const heredoc = bodies[Number(/[\s\S]*__HEREDOC_(\d+)__/.exec(stage)?.[1] ?? -1)] ?? '';
          const group = /^\((?!\()([\s\S]*)\)[^()]*$/.exec(stage) ?? /^\{\s([\s\S]*)\}[^{}]*$/.exec(stage);
          if (group) {
            const outside = [cwd, guessed] as const;
            const shared = stage.startsWith('{') && alone && !background;
            const result = proven ? true : failed ? false : undefined;
            const leaves = walk(group[1], started, result, shared ? shellStatus : result);
            if (shared) left ||= leaves;
            else [cwd, guessed] = outside;
            continue;
          }
          const text = stage.replace(/__HEREDOC_\d+__/g, '').trim();
          if (UNMODELED.test(text)) {
            // 里面的 cd、改脚本、exit 有没有发生说不准
            if (/\b(?:cd|pushd|popd)\b/.test(text)) cwd = UNKNOWN_DIR;
            for (const key of scripts.keys()) if (text.includes(path.basename(key))) scripts.delete(key);
            if (REWIRES.test(text) || (shellStatus ? /\bexit\b(?!\s+[1-9]\d?\b)/ : /\bexit\b/).test(text)) left = true;
            continue;
          }
          judge(text, heredoc, { started, proven, failed, alone, background });
          if (REWIRES.test(text) || (shaky && SPECIAL_BUILTIN.test(text))) left = true;
        }
      }
      // 后台列表在子 shell 里跑，它的 cd、exit 不影响后面
      if (background) [cwd, guessed] = before;
      else if (ended) left = true;
    }
    return left;
  };
  const judge = (text: string, heredoc: string, run: { started: boolean; proven: boolean; failed: boolean; alone: boolean; background: boolean }) => {
    // xargs 没收到输入就不跑
    const ran = run.started && !run.failed && !/\bxargs\b/.test(text.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, ''));
    const credit = (reads: boolean) => { if (reads && ran) read = true; };
    const words = commandWords(text);
    const program = path.basename(words[0] ?? '');
    if (/^(?:cd|pushd|popd)$/.test(program)) {
      // 管道里的 cd 在子 shell 里；确定失败的 cd 没换目录
      if (!run.alone || run.failed) return;
      const dir = words.slice(1).find((w) => !w.startsWith('-'));
      const target = program === 'popd' || dir === undefined ? UNKNOWN_DIR : path.resolve(cwd, dir);
      if (target === cwd) return;
      guessed = !run.proven || (guessed && !path.isAbsolute(dir ?? ''));
      cwd = run.started ? target : UNKNOWN_DIR;
      return;
    }
    const { argv, cwd: dir } = afterLauncher(words, program, cwd);
    const readDir = guessed && !run.proven ? UNKNOWN_DIR : dir;
    const args = argv.slice(1);
    const real = path.basename(argv[0] ?? '');
    // 这条子命令改到的脚本，先前记下的内容作废；它自己用 heredoc / echo 写出的脚本按现在的目录记上
    if (!INTERPRETER.test(real)) forgetChanged(scripts, { text, heredoc }, argv, dir, real);
    for (const { file, code, append } of shellWrites(text, heredoc)) {
      const key = path.resolve(dir, file);
      const known = append || scripts.has(key);
      recordScript(scripts, dir, file, code, append ? 'append' : 'whole');
      const written = scripts.get(key);
      // 写没写说不准：原来有内容的，现在是哪一份也说不准；原来没有的，跑它成功了才说明写了
      if (written && (!run.started || run.background)) scripts.set(key, { ...written, partial: written.partial || known, unsure: true });
    }
    if (!INTERPRETER.test(real)) { credit(extractorReads(real, args, readDir, expected)); return; }
    // python -m 模块：只有解出表内容的模块才算，zipfile -l 只是列压缩包里的条目
    if (args[0] === '-m') { credit(args[1] !== 'unzip' && extractorReads(args[1] ?? '', args.slice(2), readDir, expected)); return; }
    const lang = langOf(real);
    // 解释器开关里内联代码开关（python -c、node -e）或 --eval= 后面那个词是代码；第一个不以 - 开头的词起是脚本和它的参数
    const codes: string[] = [];
    const rest: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const arg = args[i] ?? '';
      if (!arg.startsWith('-')) { rest.push(...args.slice(i)); break; }
      if (arg.startsWith('--eval=')) codes.push(arg.slice('--eval='.length));
      else if (INLINE_CODE_FLAGS[lang].has(arg)) codes.push(args[++i] ?? '');
      // 解释器开关（python -u -I、python -W ignore、node --require x）和开关自己的值都不是程序参数：不进 argv，
      // 否则 python3 -u analyze.py 会把 -u 当成脚本、sys.argv[1] 错位一格
      else if (INTERPRETER_VALUED_FLAGS[lang].has(arg)) i++;
    }
    // 跑的是别的脚本、或者跑的是内联代码：命令里点到的脚本可能被它改了
    const script = !codes.length && !heredoc && rest[0] ? path.resolve(dir, rest[0]) : null;
    forgetChanged(scripts, { text, heredoc }, argv, dir, real, script, [...codes, heredoc].join('\n'));
    // 内联代码（可以给多个 -e）；从标准输入给代码的 heredoc 也算内联
    if (codes.length || heredoc) {
      credit(codeReads([...codes, ...(heredoc ? [heredoc] : [])], lang, { cwd: readDir, args: argvOf(lang, real, rest) }, expected) === 'yes');
    } else if (script !== null) {
      const recorded = scripts.get(script);
      // 底稿和之后的每次改动都在这次会话的事件里：按脚本内容判，里面确实把本题表读出来才算。
      // 没有记录的、只有片段的（底稿不在事件里）都不算——python3 exists.py q1-sales.xlsx 只说明文件名被当参数传了
      // 脚本按它自己的语言判：拿 node 跑 .py 跑不起来，里面的读取没有发生
      credit(!!recorded && !recorded.partial && (!recorded.unsure || run.proven) && ['', lang].includes(scriptLang(script))
        && codeReads([recorded.code], lang, { cwd: readDir, args: scriptArgv(lang, real, rest), script }, expected) === 'yes');
    }
  };
  const status = succeeded || undefined;
  walk(command, true, status, status);
  return read;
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

// 脚本内容：这次会话成功的工具事件里记下来的，按绝对路径找。Write 整份覆盖、Append 追加、Edit 按顺序逐条替换（applyEdits）、Bash 里 heredoc / echo 写出；
// 被别的子命令改过的（forgetChanged）从这里面拿掉。
// partial：手里只有片段（改过的那几段、追加的内容），底稿不在事件里——这样的不能当脚本内容来判
// unsure：写它的那条子命令不一定执行到，跑它成功了才说明写了
type Script = { code: string; partial: boolean; unsure?: boolean };
type Scripts = Map<string, Script>;

const recordScript = (scripts: Scripts, workspace: string, file: unknown, code: unknown, mode: 'whole' | 'append' | 'fragment') => {
  if (typeof file !== 'string' || typeof code !== 'string' || code === '') return;
  const key = path.resolve(workspace, file);
  const prev = scripts.get(key);
  // whole：这就是现在整份的内容；append / fragment：接在手里已有的内容后面
  scripts.set(key, { code: prev && mode !== 'whole' ? `${prev.code}\n${code}` : code, partial: mode === 'fragment' || (mode !== 'whole' && (!prev || prev.partial)), unsure: mode !== 'whole' && prev?.unsure });
};

/**
 * 一条子命令写出来的脚本文件和写进去的内容：heredoc（cat > a.py <<EOF …、tee -a a.py <<EOF …），
 * echo / printf 的定向输出（echo "import pandas as pd" > a.py；printf '%s\n' 一行一个参数）。append：追加而不是覆盖。
 */
function shellWrites(text: string, heredoc: string): Array<{ file: string; code: string; append: boolean }> {
  const out: Array<{ file: string; code: string; append: boolean }> = [];
  for (const m of text.matchAll(/(>{1,2}|\btee\s+(-a\s+)?)\s*['"]?([^\s'";|&<>]+)/g)) if (heredoc && !m[3]?.startsWith('/dev/')) out.push({ file: m[3] ?? '', code: heredoc, append: m[1] === '>>' || Boolean(m[2]) });
  const echo = /^(echo|printf)\s+((?:[^>"'\\]|\\.|"[^"\n]*"|'[^'\n]*')*?)\s*(>{1,2})\s*['"]?([^\s'";|&<>]+)$/.exec(text);
  if (!echo) return out;
  const words = shellWords(`echo ${echo[2] ?? ''}`);
  // printf 的第一个参数是格式（%s 一行一个），格式和参数里的 \n 是转义（引号里 shell 不动它），换成真换行；echo 的 -n / -e 不是内容
  const unescape = (w: string) => (echo[1] === 'printf' ? w.replace(/\\n/g, '\n') : w);
  const lines = echo[1] === 'printf' ? (words.length > 2 ? (/^%s(?:\\n)?$/.test(words[1] ?? '') ? words.slice(2) : []) : words.slice(1)).map(unescape) : words.slice(1).filter((w) => !/^-[neE]+$/.test(w));
  if (lines.length) out.push({ file: echo[4] ?? '', code: lines.join(echo[1] === 'printf' ? '\n' : ' '), append: echo[3] === '>>' });
  return out;
}

/**
 * Edit 工具改脚本：按顺序把 old_text 换成 new_text（replace_all 换全部；new_text 留空是删掉），手里这份就是改完的样子。
 * 同真实工具：不带 replace_all 时 old_text 要恰好出现一次，出现多次这次调用失败、文件不动。
 * 底稿不在事件里（脚本不是这次会话写的）、或对不上原文的（工具可能做了宽松匹配），改完的样子看不到，只留下新写进去的片段。
 */
function applyEdits(script: Script | undefined, edits: unknown): Script | undefined {
  let cur = script;
  const list: Row[] = Array.isArray(edits) ? (edits as Row[]).filter((e) => e && typeof e === 'object') : [];
  for (const e of list) {
    const from = e.old_text ?? e.old_string;
    const to = e.new_text ?? e.new_string;
    // 参数不合协议（真实工具直接报错）：这次调用没有改文件
    if (typeof from !== 'string' || typeof to !== 'string') return script;
    const parts = cur && !cur.partial ? cur.code.split(from) : [];
    if (parts.length === 1) return { code: `${cur?.code ?? ''}\n${to}`, partial: true };
    if (parts.length > 2 && !e.replace_all) return script;
    cur = { code: e.replace_all ? parts.join(to) : cur?.code.replace(from, to) ?? '', partial: false };
  }
  return cur;
}

/** 这次成功的工具调用是不是读了本题工作目录下的 q1-sales.xlsx：列目录（Glob / ls）、读别的表、只提到或探测这个文件都不算。 */
function readsSalesFile(tool: string, args: Row, workspace: string, scripts: Scripts): boolean {
  const expected = path.join(workspace, SALES_FILE);
  if (tool === 'Read' || tool === 'ExcelAutomate') {
    if (tool === 'ExcelAutomate' && !EXCEL_READ_ACTIONS.includes(String(args.action ?? ''))) return false;
    const target = args.file_path ?? args.path;
    return typeof target === 'string' && path.resolve(workspace, target.trim()) === expected;
  }
  // working_directory 换了起始目录；run_in_background 的成功只说明启动了
  if (tool === 'Bash') return typeof args.command === 'string' && bashReadsSalesFile(args.command, path.resolve(workspace, String(args.working_directory ?? '').trim()), !args.run_in_background, expected, scripts);
  return false;
}

/**
 * 本次会话（含后台子会话）里读到本题文件的成功工具调用；没有就返回 null，附带全部工具事件便于排查。
 * 事件按先后顺序处理：跑脚本的那条命令看到的是那一刻的脚本内容（之前 Write / Append / Edit 改完的样子，
 * 以及同一条命令里它前面的子命令用 heredoc / echo 写出的）。
 */
function salesReadEvidence(data: DbSnapshot, ids: string[], workspace: string): string | null {
  const events = inSessions(data.toolEvents, ids);
  const begins = new Map(events.filter((e) => e.phase === 'begin').map((e) => [String(e.execution_id ?? ''), e]));
  const scripts: Scripts = new Map();
  for (const e of events) {
    if (e.phase !== 'complete' || e.status !== 'success') continue;
    const tool = String(e.tool_name);
    const args = callArgs(data, ids, begins.get(String(e.execution_id ?? '')));
    // 先记下这次写出的脚本内容，后面跑它的那条命令才查得到。工具参数按真实协议取：
    // Write / Append 是 file_path + content；Edit 是 file_path + edits[{ old_text, new_text, replace_all? }]（每一项里也认老字段名 old_string / new_string；没有 edits 的调用工具直接报错）
    if (tool === 'Write' || tool === 'Append') recordScript(scripts, workspace, args.file_path, args.content, tool === 'Write' ? 'whole' : 'append');
    else if (tool === 'Edit') {
      const key = typeof args.file_path === 'string' ? path.resolve(workspace, args.file_path) : null;
      const next = applyEdits(key === null ? undefined : scripts.get(key), args.edits);
      if (key !== null && next) scripts.set(key, next);
    }
    if (!READ_TOOLS.includes(tool)) continue;
    if (readsSalesFile(tool, args, workspace, scripts)) return `${tool} ${String(args.file_path ?? args.path ?? args.command ?? '')}`;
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

// 只用用户自己发的前台请求划分轮次。转后台时系统会往同一个会话里补写 user 消息（转述原请求、「后台任务…已完成」的唤醒），
// 那不是新的一轮，拿它们当起点会把前面真实的读表切掉。子会话的任务消息不截断本轮；保留工具消息供 callArgs 回查。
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
        if (!salesReadEvidence(turn, ids, env.server.workspace) && !env.scratch.clicks) env.note('模型没有去读表，只回了反问/说明（模型分支）');
        const final = turn.messages.findLast(m => m.role === 'assistant' && !parseArgs(m.tool_calls)?.length);
        const reply = String(final?.content ?? '').trim();
        if (!reply || reply.endsWith('[cancelled]')) throw new Error('本轮没有交付完整回复');
        const problem = salesAnswerProblem(reply);
        if (problem) throw new Error(problem);
      },
    },
    {
      text: '核对可观测量：工具事件确实读了本题的 q1-sales.xlsx（列目录不算），审批记录都是 ask-approved（没有超时/拒绝）。',
      run: (env) => expectDb(env, (d) => {
        const ids = family(d, env.sessionIds);
        const events = inSessions(d.toolEvents, ids);
        const turn = salesTurn(d, env.sessionIds, ids);
        const read = salesReadEvidence(turn, ids, env.server.workspace);
        if (!read) return `没有读取本题 ${SALES_FILE} 的工具成功事件：\n${describeToolCalls(turn, ids)}`;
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
