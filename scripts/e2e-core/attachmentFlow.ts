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
type AmountUse = { amount: number; at: number; month: number | null; region: string | null; difference: boolean; total: boolean; operand: boolean; quoted: boolean; stated: boolean };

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
  if (/^\s*(?:元|块|圆|RMB)/i.test(text.slice(end, end + 4))) return true;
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
      uses.push({ amount: Math.round(Number(m[4])), at, month, region, difference, total, operand, quoted, stated: statedAt(text, at, at + m[0].length) });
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
 * 行名标着合计的（「| 合计 | 405,000 | 310,000 |」），或整行的数都落在合计列里的（「| 华北 | 301,000 |」在「一季度合计」列下），
 * 记为该区的合计声明（total）。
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
      const allTotals = labels !== cells && labels.length === cells.length && cells.every((c, j) => j === 0 || !amountsIn(c).length || TOTAL_LABEL.test(labels[j] ?? ''));
      pairs.push(...amountsIn(line).map((amount) => ({ region: rowRegion, amount, total: allTotals || TOTAL_LABEL.test(cells.find((c) => c.includes(rowRegion)) ?? '') })));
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
  const own = negated
    ? (scope === 'subject' ? head : '') + afterNegation
    : scope !== 'answer' ? sentence : namesAgain ? correctedTo : restated;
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
    // 月度销售额都是六位数：不足四位的数、算式里的操作数不可能是峰值的金额
    !u.difference && !u.total && !u.operand && u.amount >= 1000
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
const EXTRACTORS = new Set(['xlsx2csv', 'in2csv', 'ssconvert', 'csvlook']);
// 启动器只是把后面的程序跑起来（uv run python …、npx -y xlsx2csv …）；真正的程序仍须是解释器或解出内容的工具
const LAUNCHERS = new Set(['uv', 'uvx', 'pipx', 'pipenv', 'poetry', 'pdm', 'conda', 'hatch', 'rye', 'pyenv', 'npx', 'bunx', 'pnpm', 'yarn']);
const LAUNCHER_WORDS = new Set(['run', 'exec', 'dlx']);
// 启动器里后面跟一个值的花样（--with pandas、-n env）
const VALUED_FLAGS = new Set(['--with', '--with-requirements', '-r', '--python', '-p', '--project', '-P', '--directory', '-C', '--env', '-e', '-n', '--main', '--index', '--script']);
// 内联代码开关：后面那个词就是代码（python -c、node -e、Rscript -e）；--eval=… 直接跟在等号后面。按语言分开：
// -p 在 node 是「求值并打印」，在 perl 是「逐行循环」，不是代码
const INLINE_CODE_FLAGS: Record<Lang, Set<string>> = {
  py: new Set(['-c']), js: new Set(['-e', '-p', '--eval', '--print']), rb: new Set(['-e']), pl: new Set(['-e', '-E']), r: new Set(['-e', '--eval']), other: new Set(['-e']),
};
// 后面还跟着自己一个值的解释器开关（python -W ignore、node --require x、ruby -r csv）。也按语言分开：
// Python 的 -I / -C / -M / -B / -u 都不带值，当成带值的会把后面的 -c 吃掉（真读判成没读）
const INTERPRETER_VALUED_FLAGS: Record<Lang, Set<string>> = {
  py: new Set(['-W', '-X']),
  js: new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '--env-file-if-exists', '--redirect-warnings', '--report-directory', '--openssl-config', '--dns-result-order', '--conditions', '--title']),
  rb: new Set(['-r', '-I', '-C', '-E', '-K', '-y', '-F', '--require', '--include', '--encoding', '--disable', '--enable', '--backtrace-limit']),
  pl: new Set(['-I', '-M', '-C', '-F', '-i']),
  r: new Set(['--default-packages']),
  other: new Set(),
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
type Scope = { lang: Lang; cwd: string; args: string[]; literals: Literal[]; bindings: Map<string, string[]>; depth: number };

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
const WRAPPERS = new Set(['(', '{', '!', 'time', 'command', 'exec', 'nohup', 'env', 'sudo', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', 'xargs']);
// 这些包装词后面还跟着自己的参数：timeout 30 python3 …、nice -n 10 python3 …、stdbuf -oL python3 …
const WRAPPER_VALUES = new Set(['timeout', 'nice', 'stdbuf']);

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

/** 这些词里有一个（去掉 --选项= 的前缀后）就是本题表的完整路径；`old-q1-sales.xlsx`、`q1-sales.xlsx.bak` 这种只是名字里带着它的不算。 */
function namesWorkbook(words: string[], cwd: string, expected: string): boolean {
  return words.some((word) => path.resolve(cwd, word.slice(word.lastIndexOf('=') + 1)) === expected);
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

/** 按最外层的逗号切开（括号里的逗号不算）。 */
function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? ',';
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) { const part = text.slice(start, i).trim(); if (part) parts.push(part); start = i + 1; }
  }
  return parts;
}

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
 */
function pathsOf(expr: string, scope: Scope): string[] | null {
  if (scope.depth > 8 || expr.length > 600) return null;
  const inner = { ...scope, depth: scope.depth + 1 };
  let e = expr.trim();
  while (e.startsWith('(') && closesAt(e, 0) === e.length - 1) e = e.slice(1, -1).trim();
  const literal = /^\uE000(\d+)\uE001$/.exec(e);
  if (literal) return literalPaths(scope.literals[Number(literal[1])], inner);
  if (/^[A-Za-z_]\w*$/.test(e)) { const bound = scope.bindings.get(e); return bound ? union(bound.map((b) => pathsOf(b, inner))) : null; }
  // 赋成列表的变量取其中一个：files[0]、files[-1]
  const element = /^([A-Za-z_]\w*)\s*\[\s*(-?\d+)\s*\]$/.exec(e);
  if (element) {
    const bound = scope.bindings.get(element[1] ?? '');
    return bound ? union(bound.map((b) => {
      const list = b.trim();
      if (!list.startsWith('[') || closesAt(list, 0) !== list.length - 1) return null;
      const items = splitTop(list.slice(1, -1));
      const at = Number(element[2]);
      return items[at < 0 ? items.length + at : at] === undefined ? null : pathsOf(items[at < 0 ? items.length + at : at] ?? '', inner);
    })) : null;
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

/** 语句层的赋值：x = …、const x = …、for x in …；调用里的关键字参数（io='…'）、比较（==）、累加（+=）不算。值是换过字符串的文本。 */
function bindingsOf(text: string): Map<string, string[]> {
  const bindings = new Map<string, string[]>();
  const bind = (name: string | undefined, value: string | undefined) => { if (name && value?.trim()) bindings.set(name, [...(bindings.get(name) ?? []), value]); };
  let depth = 0;
  for (const line of text.split('\n')) {
    const loop = /^for\s+([A-Za-z_]\w*)\s+in\s+([\s\S]+?):\s*$/.exec(line.trim());
    if (loop) bind(loop[1], loop[2]);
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
        bind(/(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*$/.exec(line.slice(start, i))?.[1], line.slice(i + 1, end));
        i = start = end;
      }
    }
  }
  return bindings;
}

/** `text[open]` 是「(」的那个调用的参数（按最外层逗号切开）和右括号的位置。 */
function parenArgs(text: string, open: number): { args: string[]; close: number } {
  const close = closesAt(text, open);
  return { args: splitTop(text.slice(open + 1, close < 0 ? text.length : close)), close: close < 0 ? text.length : close };
}

/** 加载调用的文件参数：有关键字 file / path / io / … 的取它们，没有就取第一个位置参数（pyexcel.get_sheet 只认 file_name=）。 */
function fileArgs(name: string, args: string[]): string[] {
  const keyword = args.filter((a) => FILE_KEYS.test(KEYWORD.exec(a)?.[1] ?? ''));
  if (keyword.length) return keyword.map((a) => a.replace(KEYWORD, ''));
  const first = args.find((a) => !KEYWORD.test(a));
  return first !== undefined && !name.startsWith('pyexcel.') ? [first] : [];
}

/** 这一处调用赋给了哪个变量（z = zipfile.ZipFile(…)）：只看同一行里它前面的部分。 */
const assignedTo = (text: string, at: number): string => /(?:^|[^\w$.])([A-Za-z_]\w*)\s*=\s*(?:[A-Za-z_]\w*\s*\.\s*)*$/.exec(text.slice(text.lastIndexOf('\n', at - 1) + 1, at))?.[1] ?? '';

/** 参数是个字符串字面量时的值（open(…) 的写模式）。 */
const literalValue = (arg: string | undefined, literals: Literal[]): string | undefined => { const at = /^\uE000(\d+)\uE001$/.exec(arg ?? '')?.[1]; return at === undefined ? undefined : literals[Number(at)]?.value; };

type ReadVerdict = 'yes' | 'maybe' | 'no';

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
  const opensExpected = (name: string, args: string[], scope: Scope) => {
    if (fileArgs(name, args).some((e) => holders.get(e.trim()) === 'file')) return true;
    const values = fileArgs(name, args).map((e) => pathsOf(e, scope));
    if (values.length === 0 || values.some((v) => v === null)) { mark('maybe'); return false; }
    return values.some((v) => (v ?? []).some(isExpected));
  };
  for (const code of codes) {
    const { text, literals } = maskStrings(code, lang);
    // __file__ / __dirname 当成两个现成的字符串字面量（node -e 里 __dirname 就是当前目录）
    const literalOf = (value: string) => { literals.push({ value, template: false }); return `\uE000${literals.length - 1}\uE001`; };
    const bindings = bindingsOf(text);
    if (base.script) bindings.set('__file__', [literalOf(base.script)]);
    bindings.set('__dirname', [literalOf(base.script ? path.dirname(base.script) : '.')]);
    const scope: Scope = { lang, cwd: base.cwd, args: base.args, literals, bindings, depth: 0 };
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
      if (site.kind === 'member' || site.kind === 'iterate') {
        const kind = holders.get(site.name);
        // ZipFile 对象：读出 / 解开条目；文件对象：read / readlines，或者被逐行遍历
        const reads = kind === 'zip' ? /^(?:read|open|extract|extractall)$/ : kind === 'file' ? /^(?:read|readline|readlines|readinto)$/ : null;
        if (reads?.test(site.op ?? '') || (site.kind === 'iterate' && kind === 'file')) return 'yes';
        continue;
      }
      const { args, close } = parenArgs(text, site.open);
      const after = text.slice(close + 1);
      if (site.kind === 'zip') {
        const mine = opensExpected('ZipFile', args, scope);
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
      const mine = opensExpected(site.name, args, scope);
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

/** 解释器眼里的命令行参数：Python 是 sys.argv（[-c, …] / [脚本, …]），Node 是 process.argv（[解释器, …]），Ruby 是 ARGV。 */
const argvOf = (lang: Lang, interpreter: string, rest: string[]): string[] => lang === 'rb' || lang === 'pl' || lang === 'r' ? rest : [lang === 'py' ? '-c' : interpreter, ...rest];

/** Bash：逐个子命令判；cd 改变后续相对路径的基准；只有真正打开本题表内容的子命令才算读表，探测、列举、复制、提到文件名都不算。
 * 内联代码和有记录的脚本按代码里加载调用的参数判；没有记录的脚本只认命令行上点名的本题表。 */
function bashReadsSalesFile(command: string, workspace: string, expected: string, scripts: Scripts = new Map()): boolean {
  let cwd = workspace;
  for (const { text, heredoc } of splitShell(command)) {
    let words = shellWords(text);
    for (;;) {
      const first = words[0] ?? '';
      const name = path.basename(first);
      // timeout 必带一个时长；nice、stdbuf 只在后面跟着自己的选项时才多跳一项（nice -n 还要再跳一项）
      const own = name === 'timeout' ? 1 : (words[1] ?? '').startsWith('-') ? 1 : 0;
      const skip = 1 + own + (name === 'nice' && words[1] === '-n' ? 1 : 0);
      if (WRAPPER_VALUES.has(name) || WRAPPERS.has(first) || /^\w+=/.test(first)) words = words.slice(skip);
      else break;
    }
    const program = path.basename(words[0] ?? '');
    if (program === 'cd') { cwd = path.resolve(cwd, words[1] ?? workspace); continue; }
    ({ argv: words, cwd } = afterLauncher(words, program, cwd));
    const args = words.slice(1);
    const real = path.basename(words[0] ?? '');
    if (INTERPRETER.test(real)) {
      // python -m 模块：只有解出表内容的模块才算，zipfile -l 只是列压缩包里的条目
      if (args[0] === '-m') {
        if (EXTRACTORS.has(args[1] ?? '') && namesWorkbook(args.slice(2), cwd, expected)) return true;
        continue;
      }
      const lang = langOf(real);
      // 解释器开关里内联代码开关（python -c、node -e）或 --eval= 后面那个词是代码；第一个不以 - 开头的词起是脚本和它的参数
      const codes: string[] = [];
      const rest: string[] = [];
      for (let i = 0; i < args.length; i++) {
        const arg = args[i] ?? '';
        if (!arg.startsWith('-')) { rest.push(...args.slice(i)); break; }
        if (arg.startsWith('--eval=')) codes.push(arg.slice('--eval='.length));
        else if (INLINE_CODE_FLAGS[lang].has(arg)) codes.push(args[++i] ?? '');
        // 后面还跟着自己一个值的解释器开关（python -W ignore、node --require x）：那个值不是脚本
        else { rest.push(arg); if (INTERPRETER_VALUED_FLAGS[lang].has(arg)) rest.push(args[++i] ?? ''); }
      }
      // 内联代码（可以给多个 -e）；从标准输入给代码的 heredoc 也算内联
      if (codes.length || heredoc) {
        if (codeReads([...codes, ...(heredoc ? [heredoc] : [])], lang, { cwd, args: argvOf(lang, real, rest) }, expected) === 'yes') return true;
      } else if (rest[0] !== undefined) {
        const [script] = rest;
        const recorded = scripts.get(path.resolve(cwd, script));
        // 内容本次会话里有记录的脚本按内容判（加载调用认不出打开的是哪个文件时，才退回到命令行上点名的本题表）；没有记录的只认点名的本题表
        const verdict = recorded === undefined ? 'maybe' : codeReads(recorded, lang, { cwd, args: [script, ...rest.slice(1)], script: path.resolve(cwd, script) }, expected);
        if (verdict === 'yes' || (verdict === 'maybe' && namesWorkbook(args, cwd, expected))) return true;
      }
      continue;
    }
    if (real === 'unzip' && args.some((t) => /^-[a-zA-Z]*[pc]/.test(t)) && namesWorkbook(args, cwd, expected)) return true;
    if (EXTRACTORS.has(real) && namesWorkbook(args, cwd, expected)) return true;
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

// 脚本内容：本次会话的工具事件里记下来的（Write 工具写的文件、之后 Edit 加进去的片段、Bash 用 heredoc 写出的文件），按绝对路径找
type Scripts = Map<string, string[]>;

/** Bash 命令里用 heredoc 写出来的文件（cat > a.py <<EOF …、tee a.py <<EOF）和写进去的内容。 */
function heredocWrites(command: string): Array<{ file: string; code: string }> {
  const out: Array<{ file: string; code: string }> = [];
  for (const { text, heredoc } of splitShell(command)) {
    if (!heredoc) continue;
    for (const m of text.matchAll(/(?:>{1,2}|\btee\s+(?:-a\s+)?)\s*['"]?([^\s'";|&<>]+)/g)) if (!m[1]?.startsWith('/dev/')) out.push({ file: m[1] ?? '', code: heredoc });
  }
  return out;
}

/** 这次成功的工具调用是不是读了本题工作目录下的 q1-sales.xlsx：列目录（Glob / ls）、读别的表、只提到或探测这个文件都不算。 */
function readsSalesFile(tool: string, args: Row, workspace: string, scripts: Scripts): boolean {
  const expected = path.join(workspace, SALES_FILE);
  if (tool === 'Read' || tool === 'ExcelAutomate') {
    if (tool === 'ExcelAutomate' && !EXCEL_READ_ACTIONS.includes(String(args.action ?? ''))) return false;
    const target = args.file_path ?? args.path;
    return typeof target === 'string' && path.resolve(workspace, target.trim()) === expected;
  }
  if (tool === 'Bash') return typeof args.command === 'string' && bashReadsSalesFile(args.command, workspace, expected, scripts);
  return false;
}

/**
 * 本次会话（含后台子会话）里读到本题文件的成功工具调用；没有就返回 null，附带全部工具事件便于排查。
 * 跑脚本的那条命令能看到之前 Write / Edit / heredoc 写下的脚本内容（事件按先后顺序处理）。
 */
function salesReadEvidence(data: DbSnapshot, ids: string[], workspace: string): string | null {
  const events = inSessions(data.toolEvents, ids);
  const begins = new Map(events.filter((e) => e.phase === 'begin').map((e) => [String(e.execution_id ?? ''), e]));
  const scripts: Scripts = new Map();
  // Write 是整份覆盖；Edit 追加它新写进去的那一段
  const record = (file: unknown, pieces: unknown[], whole = false) => {
    if (typeof file !== 'string') return;
    const code = pieces.filter((piece): piece is string => typeof piece === 'string' && piece !== '');
    const key = path.resolve(workspace, file);
    if (code.length) scripts.set(key, whole ? code : [...(scripts.get(key) ?? []), ...code]);
  };
  for (const e of events) {
    if (e.phase !== 'complete' || e.status !== 'success') continue;
    const tool = String(e.tool_name);
    const args = callArgs(data, ids, begins.get(String(e.execution_id ?? '')));
    // 先记下这次写出的脚本内容，后面跑它的那条命令才查得到
    if (tool === 'Write') record(args.file_path, [args.content], true);
    else if (tool === 'Edit') record(args.file_path, [args.new_string]);
    else if (tool === 'Bash' && typeof args.command === 'string') for (const { file, code } of heredocWrites(args.command)) record(file, [code]);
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
