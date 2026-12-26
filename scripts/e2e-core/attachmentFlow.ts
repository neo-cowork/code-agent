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
const CORRECTION = /更正|纠正|修正|订正|笔误|(?:写|说|算|搞|弄|看|记)错|有误|误写|误算|应为|应该?是|才是|才对|其实是|实际(?:上)?(?:是|为)|(?:正确|准确)(?:的)?(?:合计|总数|数字|数值|值|金额)?(?:是|为)|重新(?:计算|核算|统计)|经核对|核对后|抱歉|不好意思|以[^，,。；;！!？?\n]{0,16}为准/;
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
type AmountUse = { amount: number; at: number; month: number | null; region: string | null; difference: boolean; total: boolean; operand: boolean; quoted: boolean };

/** 去千分位、去强调符号，「40.5 万」折成元；保留换行（表格、标题要按行认）。 */
function normalizeAmounts(text: string): string {
  return text
    .replace(/(\d)[,，](?=\d{3}(?!\d))/g, '$1')
    .replace(/[¥￥*#]/g, '')
    .replace(/(\d+(?:\.\d+)?)\s*万/g, (_m, n: string) => String(Math.round(Number(n) * 10_000)));
}

/** 去掉引述旧值、被否掉的值的分句（「应为 310,000 元（之前写成了 301,000）」「301,000 元是错的，以 310,000 元为准」）。 */
function withoutQuotedClauses(text: string): string {
  return text.split(new RegExp(`([${CLAUSE_BREAK.source.slice(1, -1)}])`)).filter((piece, i) => i % 2 === 1 || !QUOTED_CLAUSE.test(piece)).join('');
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
      uses.push({ amount: Math.round(Number(m[4])), at, month, region, difference, total, operand, quoted });
    }
    else if (m[3] !== undefined) region = m[3];
    else if (m[1] !== undefined || m[2] !== undefined) month = m[1] ? Number(m[1]) : CN_MONTH[m[2]] ?? 0;
    lastEnd = at + m[0].length;
  }
  return uses;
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
 * 关键词「合计」后紧跟的金额记为该区的合计声明（total），用来抓同一条回复里的前后改口；
 * 改口的句子（「更正：华北是 301,000 元」）里没写在差额、算式、引述旧值名下的金额，同样记为合计声明。
 */
function regionPairs(reply: string): Pair[] {
  const { pairs, rest } = tablePairs(normalizeAmounts(reply).split('\n'));
  const noRegion = `(?:(?!${REGION})[^\\d\\n。；;|])`;
  const listRe = new RegExp(`(${REGION}区?(?:${LIST_SEP}${REGION}区?)+)(${noRegion}{0,20}?)(${AMOUNT}(?:\\s*元)?(?:${LIST_SEP}${AMOUNT}(?:\\s*元)?)+)`, 'g');
  const amountRegionRe = new RegExp(`(?<![\\d.])(${AMOUNT})\\s*元?\\s*[（(]\\s*(${REGION})`, 'g');
  const forward = new RegExp(`(${REGION})((?:(?!${REGION})(?:\\d+\\s*月|[^\\d\\n。；;！!？?，,、|（()）]))*?)(?<![\\d.])(${AMOUNT})`, 'g');
  for (const raw of rest) {
    // 「不是 A，而是 B」里被否定掉的 A 不算数；算式「120,000 + 135,000 + 150,000 = 405,000」只留等号后的结果
    const line = raw.replace(NEGATED, '').replace(EXPRESSION, (_m, result: string) => result);
    // 改口的那一句配到的金额都按「重新报的合计」看；改口词单独成一句的（「更正一下。华北是 301,000 元。」），管到紧跟的那一句
    let cueOnly = false;
    for (const part of line.split(/[。；;！!？?\n]/)) {
      // 改口词是上一句带的、这一句又在说谁最高的（「经核对无误。卖得最好的是华东 3 月，150,000 元」）：后面的数字跟着峰值说，不是重报合计
      const corrected = CORRECTION.test(part) || (cueOnly && !RANK.test(part));
      cueOnly = CORRECTION.test(part) && amountsIn(part).length === 0;
      // 可能是在重报合计的数：不是差额、算式里的操作数、被引述的旧值，也不足四位（「3 个月」不可能是合计）
      const restated = amountUses(part).filter((u) => !u.difference && !u.operand && !u.quoted && u.amount >= 1000);
      // 点了月份、或一个区域名下一口气列了三个数的，是逐月明细，不算
      const named = new Set(part.match(REGION_ANY) ?? []);
      const restates = corrected && !MONTHLY_LIST.test(part) && (named.size > 1 || restated.length < 3);
      let text = withoutQuotedClauses(part).replace(listRe, (whole, regions: string, gap: string, amounts: string) => {
        const rs = regions.match(REGION_ANY) ?? [];
        const as = amountsIn(amounts);
        if (rs.length !== as.length) return whole;
        rs.forEach((region, i) => pairs.push({ region, amount: as[i], total: (restates && as[i] >= 1000) || /合计|总计|一季度/.test(gap) }));
        return '。';
      });
      text = text.replace(amountRegionRe, (_m, amount: string, region: string) => {
        pairs.push({ region, amount: Math.round(Number(amount)) });
        return '。';
      });
      for (const m of text.matchAll(forward)) {
        // 月份和金额之间只隔几个字的（「华东 1 月 120,000」「华北 2 月是 111,000」）是月度明细，即使在改口的那一句也不算重报合计
        const monthly = /\d\s*月/.test(m[2]);
        const amount = Math.round(Number(m[3]));
        // 「区域 … 排名词 … 金额」这一对是在报峰值（「经核对，华东 3 月卖得最好 150,000 元」），不是重报合计
        if (!COMPARISON.test(m[2])) pairs.push({ region: m[1], amount, total: !monthly && ((restates && amount >= 1000 && !RANK.test(m[2])) || /合计|总计|小计|共计|一季度/.test(m[2])) });
      }
      // 只点名一个区域、又不是比较句的整句（「华东：1 月 120,000、2 月 135,000、3 月 150,000，合计 405,000」「更正：华北合计应为 …」），句内金额都归它
      if (named.size !== 1) continue;
      const [region] = [...named];
      if (!COMPARISON.test(part)) pairs.push(...amountsIn(part).map((amount) => ({ region, amount })));
      for (const m of part.matchAll(TOTAL_CLAIM)) pairs.push({ region, amount: Math.round(Number(m[1])), total: true });
      // 「经核对，华东卖得最好，150,000 元」带排名词，是在报峰值，不是在重报合计
      if (restates && !RANK.test(part) && monthsIn(part).length === 0) {
        for (const use of restated) pairs.push({ region, amount: use.amount, total: true });
      }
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
 * 改口句里把峰值的金额重新报了一遍（「更正：华东 3 月应为 160,000 元」）时报的那个数；没重报、重报的不是华东 3 月的，返回 null。
 */
function correctedPeakAmount(reply: string): number | null {
  for (const sentence of normalizeAmounts(reply).split(/[。；;！!？?\n]/)) {
    if (!CORRECTION.test(sentence) || RANK.test(sentence)) continue;
    const use = amountUses(withoutQuotedClauses(sentence)).find((u) => !u.difference && !u.total && !u.operand && !u.quoted && u.amount >= 1000
      && u.month === PEAK.month && u.region === PEAK.region);
    if (use) return use.amount;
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
  const corrected = correctedPeakAmount(reply);
  if (corrected !== null && corrected !== PEAK.amount) return `最终回复把华东 3 月的销售额写成了 ${corrected.toLocaleString('en-US')}（应为 150,000）：${brief}`;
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
const INLINE_FLAG = /^-(?:c|e|-eval|p)$/;
const LOADER = /load_workbook|loadWorkbook|read_excel|read_xlsx|read\.xlsx|ExcelFile|open_workbook|xlrd|pyexcel\.get_|readFile|read_file|XLSX\.read|Roo::Excelx|Roo::Spreadsheet|Spreadsheet\.open|CalamineWorkbook|\bopen\s*\(|ZipFile\s*\(/g;
// ZipFile(...) 只打开压缩包目录（namelist 同 ls）；还得读出 / 解开里面某个条目才算读表内容
const ZIP_MEMBER = /\.(?:read|open|extract)\s*\(/;
// 以写模式打开文件不是读
const WRITE_OPEN = /\bopen\s*\([^)\n]*['"][wax]\+?[bt]?['"][^)\n]*\)/g;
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

const unquote = (token: string): string => token.replace(/^['"(]+|['")]+$/g, '');

function mentionsFile(text: string, cwd: string, expected: string): boolean {
  return [...text.matchAll(/(?:[^\s'"`=(),]*\/)?q1-sales\.xlsx/g)].some((m) => path.resolve(cwd, m[0]) === expected);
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

/** 内联代码 / 脚本里有没有打开这份表内容的调用；以写模式 open、只打开压缩包目录的不算。 */
function loadsWorkbook(code: string): boolean {
  const opened = code.replace(WRITE_OPEN, 'WRITTEN(').match(LOADER) ?? [];
  return opened.some((call) => call !== 'ZipFile(' || ZIP_MEMBER.test(code));
}

/** Bash：逐个子命令判；cd 改变后续相对路径的基准；只有真正打开本题表内容的子命令才算读表，探测、列举、复制、提到文件名都不算。 */
function bashReadsSalesFile(command: string, workspace: string, expected: string): boolean {
  let cwd = workspace;
  for (const { text, heredoc } of splitShell(command)) {
    let argv = text.split(/\s+/).map(unquote).filter(Boolean);
    for (;;) {
      const first = argv[0] ?? '';
      const name = path.basename(first);
      // timeout 必带一个时长；nice、stdbuf 只在后面跟着自己的选项时才多跳一项（nice -n 还要再跳一项）
      const own = name === 'timeout' ? 1 : (argv[1] ?? '').startsWith('-') ? 1 : 0;
      const skip = 1 + own + (name === 'nice' && argv[1] === '-n' ? 1 : 0);
      if (WRAPPER_VALUES.has(name) || WRAPPERS.has(first) || /^\w+=/.test(first)) argv = argv.slice(skip);
      else break;
    }
    const program = path.basename(argv[0] ?? '');
    if (program === 'cd') { cwd = path.resolve(cwd, argv[1] ?? workspace); continue; }
    ({ argv, cwd } = afterLauncher(argv, program, cwd));
    const args = argv.slice(1);
    const real = path.basename(argv[0] ?? '');
    if (INTERPRETER.test(real)) {
      // python -m 模块：只有解出表内容的模块才算，zipfile -l 只是列压缩包里的条目
      if (args[0] === '-m') {
        if (EXTRACTORS.has(args[1] ?? '') && mentionsFile(args.join(' '), cwd, expected)) return true;
        continue;
      }
      if (args.some((t) => INLINE_FLAG.test(t)) || heredoc) {
        const code = `${text}\n${heredoc}`;
        if (loadsWorkbook(code) && mentionsFile(code, cwd, expected)) return true;
      } else if (mentionsFile(args.join(' '), cwd, expected)) {
        return true;
      }
      continue;
    }
    if (real === 'unzip' && args.some((t) => /^-[a-zA-Z]*[pc]/.test(t)) && mentionsFile(text, cwd, expected)) return true;
    if (EXTRACTORS.has(real) && mentionsFile(text, cwd, expected)) return true;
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
