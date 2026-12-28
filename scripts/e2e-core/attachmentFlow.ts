import { lstatSync } from 'node:fs';
import path from 'node:path';
import { parseShellCommand } from '../../src/host/security/commandParse';
import { isTurnOpeningMessage, type Message } from '../../src/shared/contract/message';
import { describeRows, expectDb, family, inSessions, recordedTerminalRunError } from './db';
import { writeSalesXlsx } from './fixtures';
import type { DbSnapshot, FlowDef } from './types';
import { approveCard, driveTurn, openFolderSession, sendMessage, settleBackground } from './ui';

const TURN_TIMEOUT_MS = 300_000;
const READ_TOOLS = ['ExcelAutomate', 'Bash', 'Read'];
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
// 排名词前面是增幅、占比、差距这类别的维度（「华东 2 月涨幅最高」「两区差距最大的是 3 月」）：排的不是销售额
const OTHER_DIMENSION = new RegExp(`(?:增幅|涨幅|增速|增长率|增长|占比|份额|比重|贡献|订单|客户|利润|成本|毛利|(?:差距|差额|差值|差异)(?![^，,]*[：:]))[^，,。；;！!？?\\n]{0,8}$`);
// 比较句里的数字是别人的（「比第二名的 310,000 高出 95,000」）；「占比」不是比较，排名词（领先/第二）也不算
const COMPARISON = /(?<!占)比|高出|多出|超出|超过|相差|差距|低于|少于/;
// 差额、增幅这类数字不是本体金额（「比第二名高出 15,000」「回落 8,000」）
const DIFFERENCE = /(?<!占)比|高出|多出|超出|超过|相差|差距|差额|低于|少于|领先|落后|增幅|涨幅|增长|上涨|回落|下降|减少|净增|净减|多了|少了|差了|环比|同比|增加|上升|提升|多卖|少卖|(?<![最至不])[多少差]\s*$/;
// 「占当月 340,000 元的 44%」：数是占比的底数
const SHARE_BASE = /^\s*元?\s*的\s*\d+(?:\.\d+)?\s*%/;
// 差额词后面跟着「至 / 到 / 达」的，数的是变化后的结果（「较 2 月增加 15,000 至 150,000」），不是差额
const RESULT_WORD = /(?:至|到|达)\s*$/;
// 分句分隔：金额归它所在分句里前面最近的月份 / 区域
const CLAUSE_BREAK = /[，,、；;。：:（）()[\]【】「」『』“”"<>《》—–\n|]/;
// 一句里换到下一个分句的地方；「而 / 但」后面、不是并列主语（「华南、华东」）也不是并列月份的「、」后面直接是另一个区域的，也算换了分句
const CLAUSE_GAP = new RegExp(`[，,：:（）()]|[—–]{2,}|[—–](?!\\s*\\d)|(?:而|但|不过|同时)(?=\\s*${REGION})|(?<!(?:${REGION}区?|月)\\s*)、(?=\\s*${REGION})`, 'g');
// 分句的主语：开头的一个区域或并列的几个（「华东和华南逐月上涨」）；前面可以有「只有」「反观」这类词
const CLAUSE_LEAD = /^(?:只有|唯有|唯独|反观|至于|倒是|相比之下|相较之下|对比之下)\s*/;
// 主语前面先写了月份的（「2 月华北就已达到峰值」「到了 2 月的华北」）：主语还是这个区域
const MONTH_LEAD = new RegExp(`^(?:早?在|到了?|自|从|截至|进入)?\\s*(?:${MONTH.source})[份里时的底末中，,\\s]*(?=${REGION})`);
// 带排名词的分句里，区域前面还有别的话的（「就连华北 2 月也达到最高」）也是主语；紧跟在这些词后面的是宾语、被比较的对象（「力压华北 2 月成为最高」）
const OBJECT_MARK = /(?:[比较超越胜压如及像与和跟同除非对把将被占出]|(?<!不)过|(?<![由对至关])于|不是|领先|落后|甩开|碾压|追上|接近|达到)\s*$/;
const CLAUSE_SUBJECT = new RegExp(`^${REGION}区?(?:\\s*[、和及与/]\\s*${REGION}区?)*`);
// 「华北与华东不同，2 月最高」：说的只是前一个区域
const CONTRAST = /不同|相反|不一样|相比|相较|对比/;
// 排名词后面点名区域（「最好的是华北 2 月」）：是在答「谁最好」，不管前一分句在说哪个区域
const VERDICT_OBJECT = new RegExp(`^[^，,是为不非\\d]{0,6}(?:是|为|属于?|数)[^，,\\d]{0,6}?${REGION}`);
// 排名词所在分句没写月份时，后面这样开头的分句是在补是哪个月（「华东最高，出现在 2 月」）；紧接着直接给的数是它的金额（「华东 3 月最高，150,000 元」）
const LOCATES = /^\s*(?:就|也|则|都|均)?(?:是|为|在|出现|发生|落在|位于)/;
const AMOUNT_FIRST = new RegExp(`^\\s*(?:销售额|金额)?(?:高?达到?|为|是|有|大?约|\\s)*${AMOUNT}`);
// 一段时间的累计（「1 月至 3 月」「前 3 月累计」），不是某个月的数
const PERIOD_TOTAL = /累计|前\s*\d+\s*个?月|月?\s*(?:至|到|[-–—~～])\s*\d{1,2}\s*月/;
// 分句自己没写区域时，这些词说明数是几个区域合起来的
const ALL_REGIONS = /三区|三个区|三地|各区|各地|全区|全表|全部|所有|整体/;
// 目标、均值、利润这类数不是销售额
const OTHER_MEASURE = /目标|计划|预算|平均|均值|人均|日均|增幅|涨幅|增速|增长率|占比|份额|比重|贡献|订单|客户|利润|成本|毛利/;
// 在下结论的词：后面的说法是在答题
const CONCLUSION = /结论|答案|所以|因此|因而|综上|总之|可见|说明|判断|核对|核实|复核/;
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

/** 去千分位、去强调符号，「40.5 万」折成元，并列着报的数各归各的区域；保留换行（表格、标题要按行认）。 */
function normalizeAmounts(text: string): string {
  return withOwners(text
    .replace(/(\d)[,，](?=\d{3}(?!\d))/g, '$1')
    .replace(/[¥￥*#]/g, '')
    .replace(/(\d+(?:\.\d+)?)\s*万/g, (_m, n: string) => String(Math.round(Number(n) * 10_000))));
}

const ONE_MONTH = '(?:\\d{1,2}|[一二三])\\s*月份?';
// 并列或单个的区域、并列的月份、并列的金额、句末，按出现次序
const SHARED_PARTS = new RegExp(`(${REGION}区?(?:${LIST_SEP}${REGION}区?)*)|(${ONE_MONTH}(?:${LIST_SEP}${ONE_MONTH})+)|((?<![\\d.])${AMOUNT}(?:\\s*元)?(?:${LIST_SEP}${AMOUNT}(?:\\s*元)?)*)|[。！!？?|\\n]`, 'g');
// 「3 月华东和华南分别为 …」：月份写在并列的区域前面
const SHARED_MONTH = new RegExp(`(?:^|[，,；;：:。！!？?|\\n])\\s*(?:其中|而|但)?\\s*(${ONE_MONTH})[，,]?\\s*$`);

/** 「华东和华南走势相同，3 月分别为 150,000 元、88,000 元」：并列的区域后面按次序各报一个数、各点一个月份的，写成「华东 3 月 150,000 元、华南 3 月 88,000 元」，后面各处取数就不用再猜哪个是谁的。 */
function withOwners(text: string): string {
  let owners: Array<{ region: string; month: number | null }> = [];
  let since = 0;
  return text.replace(SHARED_PARTS, (part: string, regions: string | undefined, monthList: string | undefined, amounts: string | undefined, at: number) => {
    const gap = text.slice(since, at);
    since = at + part.length;
    if (!monthList && !amounts) {
      const month = monthsIn(SHARED_MONTH.exec(text.slice(0, at))?.[1] ?? '')[0]?.month ?? null;
      owners = (regions?.match(REGION_ANY) ?? []).map((region) => ({ region, month }));
      return part;
    }
    if (owners.length < 2) return part;
    if (monthList) {
      const listed = monthsIn(monthList);
      if (listed.length !== owners.length || !/分别|依次|各/.test(gap)) return part;
      owners = owners.map(({ region }, i) => ({ region, month: listed[i].month }));
      let i = 0;
      return part.replace(new RegExp(ONE_MONTH, 'g'), (month) => `${owners[i++].region} ${month}`);
    }
    if (amountsIn(part).length !== owners.length) return part;
    const months = [...new Set(monthsIn(gap).map((m) => m.month))];
    const summed = PERIOD_TOTAL.test(gap) || (months.length === 0 && TOTAL_WORD.test(gap));
    const labels = owners.map(({ region, month }) => {
      if (summed) return `${region}合计`;
      const own = months.length ? months[0] : month;
      return own === null || months.length > 1 ? null : `${region} ${own} 月`;
    });
    if (labels.includes(null)) return part;
    let i = 0;
    return part.replace(new RegExp(`(?<![\\d.])${AMOUNT}`, 'g'), (amount) => `${labels[i++]} ${amount}`);
  });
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
      const shareBase = /占[^，,。；;]*$/.test(before) && SHARE_BASE.test(text.slice(at + m[0].length));
      uses.push({ amount: Math.round(Number(m[4])), at, month, region, difference: difference || shareBase, total, operand, quoted, unit: MONEY_UNIT.test(text.slice(at + m[0].length, at + m[0].length + 4)), count: COUNT_UNIT.test(text.slice(at + m[0].length, at + m[0].length + 3)), stated: statedAt(text, at, at + m[0].length) });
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
 * 管到紧跟的那句话或同一组列表项（可以跨行，中间只隔着没说完的半句）；中间转到「谁最好」的说法上就作废
 * （「经核对无误。卖得最好的是华东 3 月，150,000 元」里后面的数字跟着峰值说，不是重报合计）。
 * month：这句说的数是哪个月的——自己点了月份就是那个月；自己没点、接着点了月份的改口词说的（「更正 3 月的数据：」下一行
 * 「- 华东：150,000 元」）就是改口词点的那个月，这样的数是那个月的明细，不是合计。
 */
function prose(reply: string): Array<{ text: string; corrected: boolean; month: number | null }> {
  // 在去掉强调符号之前保留行首的 Markdown 项目标记，序号也不参与金额判断。
  const marked = reply.replace(/^[ \t]*(?:[*+-]|\d+[.)、])(?=[ \t])/gm, '-');
  const { rest } = tablePairs(normalizeAmounts(marked).split('\n'));
  const out: Array<{ text: string; corrected: boolean; month: number | null }> = [];
  // 月份只属于当前更正。标题可跨空行等首项，已开始的列表只延续到相邻的下一项。
  let pending: { month: number | null; list: boolean } | undefined;
  for (const raw of rest) {
    if (!raw.trim() && pending?.list) pending = undefined;
    // 「不是 A，而是 B」里被否定掉的 A 不算数；算式「120,000 + 135,000 + 150,000 = 405,000」只留等号后的结果
    const line = raw.replace(NEGATED, '').replace(EXPRESSION, (_m, result: string) => result);
    for (const text of line.split(/[。；;！!？?\n]/)) {
      if (!text.trim()) continue;
      const item = /^\s*[-+•·]\s*/.exec(text);
      const cue = CORRECTION.exec(text.slice(item?.[0].length ?? 0).trimStart());
      const rank = RANK.test(text);
      const hasAmount = amountsIn(text).length > 0;
      if (rank || (pending?.list && !item) || (cue && (!hasAmount || cue.index === 0))) pending = undefined;
      const own = [...new Set(monthsIn(text).map((m) => m.month))];
      const month: number | null = own.length === 1 ? own[0] ?? null : own.length === 0 ? pending?.month ?? null : null;
      out.push({ text, corrected: !!cue || !!pending, month });
      if (!rank && !hasAmount && (cue || (pending && /[，,；;、—–]$/.test(text.trim())))) pending = { month, list: false };
      else if (pending && item && hasAmount) pending.list = true;
      else pending = undefined;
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
    text = text.replace(amountRegionRe, (whole: string, amount: string, region: string, at: number, all: string) => {
      // 「华东累计 405,000 元（华北 2 月最高）」：数已经写在一个区域名下，括号里是另起的一句，不是给这个数标区域
      if (new RegExp(`${REGION}[^，,。；;（()）]*$`).test(all.slice(0, at)) && !/^区?\s*[）)]/.test(all.slice(at + whole.length))) return whole;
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
// near：排名词所在的分句和紧接着的金额（「华东 3 月最高，160,000 元」），比同一句里更早报过的数优先
type PeakClaim = { scope: 'answer' | 'subject' | 'own'; region: string | null; month: number | null; own: string; near: string; next: string; line: string; overall: boolean; remark: boolean; after: string[] };
// separate：后面的分句换了主语或月份、又自带排名词的那处（「华北 2 月最高后回落，华东 3 月最高」的后一处）
type RankAnchor = { at: number; word: string; concluded: boolean; separate?: boolean };
// at：分句在句中的位置；subject：这个分句在说哪个（哪几个）区域，自己没写的沿用前一分句的，句首还没出现区域时为空；named：主语是它自己写的
type Clause = { text: string; at: number; subject: string[]; named: boolean };

/** 把一句按分句拆开（分隔符留在前一分句末尾，拼回去就是原句；连着的「），」不单独成句），并认出每个分句在说哪个区域；括号里换了主语的，出了括号还原。 */
function clausesOf(sentence: string): Clause[] {
  const clauses: Clause[] = [];
  const outer: string[][] = [];
  let subject: string[] = [];
  let at = 0;
  for (const end of [...[...sentence.matchAll(CLAUSE_GAP)].map((m) => (m.index ?? 0) + m[0].length), sentence.length]) {
    const text = sentence.slice(at, end);
    const previous = clauses.at(-1);
    if (previous && !/[^\s，,：:（）()—–]/.test(text)) previous.text += text;
    else {
      const own = clauseSubject(text);
      if (own) subject = own;
      else if (isVerdict(text)) subject = regionsIn(text).slice(0, 1).map((r) => r.region);
      if (text) clauses.push({ text, at, subject, named: !!own });
    }
    if (/[（(]$/.test(text)) outer.push(subject);
    else if (/[）)]$/.test(text)) subject = outer.pop() ?? subject;
    at = end;
  }
  return clauses;
}

/** 分句去掉项目符号、连接词和引语之后的开头。 */
function clauseLead(text: string): string {
  return text.replace(LEAD_SYMBOLS, '').replace(LEAD_NOISE, '').replace(CLAUSE_LEAD, '').replace(MONTH_LEAD, '');
}

/** 分句自己写的主语：开头的区域；带排名词的分句再认排名词前面、不是宾语的第一个区域。没写的返回 null。 */
function clauseSubject(text: string): string[] | null {
  const lead = clauseLead(text);
  const rankAt = RANK.exec(lead)?.index ?? -1;
  const from = regionsIn(lead).find((r) => r.index === 0 || (r.index < rankAt && !OBJECT_MARK.test(lead.slice(0, r.index))))?.index;
  const named = from === undefined ? null : CLAUSE_SUBJECT.exec(lead.slice(from))?.[0].match(REGION_ANY);
  return named ? (CONTRAST.test(lead) ? named.slice(0, 1) : [...named]) : null;
}

/** 不是在说别的区域的那些分句；没写主语的（「卖得最好的是华东 3 月」）也留下。 */
function clausesAbout(sentence: string, region: string | null): Clause[] {
  return clausesOf(sentence).filter((c) => region === null || !c.subject.length || c.subject.includes(region));
}

/** 一句里说到 `region` 的月份（index 是在句中的位置）：分句的主语是别的区域的不算，紧跟在别的区域后面的（「超过华北 2 月」）、累计的起止月（「1 月至 3 月」）也不算。 */
function monthsAbout(sentence: string, region: string | null): Array<{ month: number; index: number }> {
  return clausesAbout(sentence, region).filter((c) => RANK.test(c.text) || !PERIOD_TOTAL.test(c.text)).flatMap((c) => {
    const regions = regionsIn(c.text);
    const months = monthsIn(c.text).map((m) => ({ ...m, nearest: regions.findLast((r) => r.index < m.index)?.region }));
    // 并列主语各点各的月份（「华北和华东最高的分别是华北 2 月和华东 3 月」），只取自己的那个
    const each = c.subject.length > 1 && months.some((m) => m.nearest === region);
    return months.filter(({ nearest }) => region === null || nearest === region || (!each && (!nearest || c.subject.includes(nearest)))).map((m) => ({ month: m.month, index: c.at + m.index }));
  });
}

/** 小标题下的清单行：每行只取第一句（「- 华南：3 月。华东 3 月达到峰值」后半句不是清单），自带排名词的行另算一处说法。 */
function listItems(lines: string[]): string {
  return lines.map((line) => line.split(/[。！!？?]/)[0] ?? '').filter((item) => !RANK.test(item)).join('\n');
}

/** 逐区各报一个的清单（「华北 2 月、华南 3 月、华东 2 月」）里，给华东报的那个月；没报、或列了不止一个月（逐月明细）的返回 null。 */
function listedPeakMonth(text: string): number | null {
  const parts = text.split(new RegExp(`(?=${REGION})|[。；;！!？?\\n]`)).filter((part) => part.startsWith(PEAK.region));
  const months = new Set(parts.flatMap((part) => monthsIn(part).map((m) => m.month)));
  return months.size === 1 ? [...months][0] ?? null : null;
}

/**
 * 一句里以哪处排名词为准：第一处；后面另有一处「最好的是 …」（「华北最高的是 2 月，而全表最高的是华东 3 月」）时，
 * 那处是这句的结论，再算一个。前面紧挨着区域的那处（「而华北最高的是 2 月」）说的还是那个区域自己，不算结论。
 * 再后面的分句自己写了区域或月份、又带排名词的（「华北 2 月最高后回落，华东 2 月最高后下跌」「…，最高的仍是华北 2 月」），各算一处。
 */
function rankAnchors(sentence: string): RankAnchor[] {
  const anchors = leadingAnchors(sentence);
  const from = RANK.exec(sentence)?.index ?? Infinity;
  for (const clause of clausesOf(sentence)) {
    const rank = RANK.exec(clause.text);
    if (!rank || clause.at <= from || OTHER_DIMENSION.test(clause.text.slice(0, rank.index))) continue;
    const ownMonth = clause.subject.length > 0 && monthsIn(clauseLead(clause.text))[0]?.index === 0;
    if (!(clause.named || ownMonth || isVerdict(clause.text)) || anchors.some((a) => a.at >= clause.at && a.at < clause.at + clause.text.length)) continue;
    anchors.push({ at: clause.at + rank.index, word: rank[0], concluded: false, separate: true });
  }
  return anchors.sort((a, b) => a.at - b.at);
}

/**
 * 「三个区走势不同，华北 2 月最高后回落」：前面的分句在讲走势、报数，排名词所在的分句以别的区域开头，说的是那个区域自己；
 * 句首就是「2 月华北达到峰值，随后回落」这样自己讲走势的，也是。前面是结论、改口（「所以，华北 2 月最高」「更正：…」）的，
 * 和「2 月华北卖得最好」这种选出一个的说法，仍按全表说法核。
 */
function isTrend(before: string, here: Clause, word: string, own: Clause[]): boolean {
  if (!CLAUSE_SUBJECT.test(clauseLead(here.text)) || here.subject.includes(PEAK.region) || CORRECTION.test(before) || CONCLUSION.test(before)) return false;
  return OWN_REMARK.test(before) || amountsIn(before).length > 0 || (before === '' && /峰值|最高/.test(word) && !/[全整]/.test(here.text) && own.some((c) => OWN_REMARK.test(c.text)));
}

/** 「华南逐月上涨，卖得最好的是华北 2 月」：排名词所在的分句没有自己的主语、在后面点名区域，是全表说法，说的是被点名的区域。 */
function isVerdict(clause: string): boolean {
  const rank = RANK.exec(clause);
  return !!rank && regionsIn(clause.slice(0, rank.index)).length === 0 && VERDICT_OBJECT.test(clause.slice(rank.index + rank[0].length));
}

function leadingAnchors(sentence: string): RankAnchor[] {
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
 * 和「各区最高月份：…」这类逐区各报一个的说法；这两种的区域和月份都取自排名词所在的分句，见 boundTo。
 * 「不是…而是…」只看「而是」之后（`nextAt` 是这句下一处排名词的位置：否定夹在两处排名词之间的，只算后一处的）；
 * 排名词之后又改口、且改口后点了区域或月份的（「…华东区（3 月）150,000 元，实际是 2 月」），以改口后的为准。
 */
function claimAt(sentence: string, anchor: RankAnchor, nextAt: number): Omit<PeakClaim, 'after' | 'next' | 'line' | 'overall' | 'remark'> | null {
  const negation = /(?:不是|并非)[\s\S]*而是/.exec(sentence);
  const clauses = clausesOf(sentence);
  const here = clauses.findLast((c) => c.at <= anchor.at) ?? clauses[0];
  // 前面分句里的否定（「不是华北，而是华东 3 月最好，华北 2 月最高后回落」）不管到另起的这个分句
  const negated = negation && (negation.index ?? 0) < nextAt && !(anchor.separate && (negation.index ?? 0) < here.at) ? negation : null;
  const afterNegation = negated ? sentence.slice((negated.index ?? 0) + negated[0].length) : '';
  // 被否定掉的那段不算这句的主语（「不是华北 2 月，而是华东 3 月卖得最好」说的是华东）
  const head = sentence.slice(0, negated ? Math.min(anchor.at, negated.index ?? 0) : anchor.at);
  const restated = sentence.slice(anchor.at + anchor.word.length);
  // 排名词前写着「各区」、后面点了不止一个区域 = 逐区各报一个（「各区最高月份：华北 2 月、华南 3 月、华东 3 月」，
  // 或小标题「各区域最高月份」下每区一行）；这一句自己只点一个区域的（「各区域里卖得最好的是华北 2 月」）仍是全表说法
  const perRegionList = PER_REGION_SCOPE.test(head) && regionsIn(restated).length >= 2;
  const ownBest = PER_REGION_RANK.exec(sentence.slice(Math.max(here.at, anchor.at - 20), anchor.at + anchor.word.length));
  // 区域紧挨着排名词的（「华北最高的是 2 月」「华北最高的不是 2 月，而是 3 月」）始终说的是这个区域自己，句里有否定也不例外
  const regionOwn = ownBest?.[0].endsWith(anchor.word) || perRegionList;
  const scope: PeakClaim['scope'] = regionOwn ? 'own'
    : negated || anchor.concluded || isVerdict(here.text) ? 'answer'
      : anchor.separate || regionLeads(head) || isTrend(sentence.slice(0, here.at), here, anchor.word, clausesAbout(sentence, here.subject[0] ?? null)) ? 'subject' : 'answer';
  if (scope !== 'answer' && !negated) {
    const bound = perRegionList ? listed(sentence, restated) : boundTo(clauses, here, regionsIn(ownBest?.[0] ?? '')[0]?.region);
    // 只排区域、不排月份（「华东一季度合计最高」）不是在答「哪个月」
    return bound.region && bound.month === null && /合计|总|季度|全季/.test(bound.own) ? null : { scope, ...bound };
  }
  const fixed = negated ? null : CORRECTION.exec(restated);
  const correctedTo = fixed ? restated.slice((fixed.index ?? 0) + fixed[0].length) : '';
  const namesAgain = correctedTo !== '' && (regionsIn(correctedTo).length > 0 || monthsIn(correctedTo).length > 0);
  // 点名的区域、月份都写在排名词前面的（「销售额 1 元，华东区 3 月最高」）：这句整体是在说这个峰值
  const namedBefore = regionsIn(sentence).every((r) => r.index < anchor.at) && monthsIn(sentence).every((m) => m.index < anchor.at);
  const said = negated ? afterNegation : namesAgain ? correctedTo : namedBefore ? sentence : restated;
  // 「华东最高的不是 3 月，而是 2 月」：而是后面没再写区域的，说的还是华东
  // 「三个区里华东最强，华南最弱」「3 月的华东卖得最好，比 2 月高」：区域和月份都写在排名词前面的，就在这个分句里取，不到后面的分句去找
  const inClause = pickNamed(regionsIn(here.text), anchor.at - here.at);
  const stated = inClause && inClause.index < anchor.at - here.at ? monthsAbout(here.text, inClause.region)[0] : undefined;
  const region = !negated && !namesAgain ? (inClause ?? pickNamed(regionsIn(sentence), anchor.at))?.region ?? null : regionsIn(said)[0]?.region ?? regionsIn(ownBest?.[0] ?? '')[0]?.region ?? null;
  // 后面别的区域的分句（「最好的是华东，华北 2 月冲高后回落」）里的月份和金额不是这个说法的
  const month = (!negated && !namesAgain ? stated ?? pickNamed(monthsAbout(sentence, region), anchor.at) : monthsAbout(said, region)[0])?.month ?? null;
  const own = clausesAbout(said, region).map((c) => c.text).join('');
  // 只排区域、不排月份（「华东一季度合计最高」）不是在答「哪个月」
  if (region && month === null && /合计|总|季度|全季/.test(own)) return null;
  return { scope, region, month, own, near: '' };
}

type Bound = Pick<PeakClaim, 'region' | 'month' | 'own' | 'near'>;

/**
 * 以区域开头的说法绑定到哪个区域、哪个月：区域是排名词所在分句的主语；月份先取这个分句里的，分句没写月份的，
 * 才取同一句里其他说这个区域的分句（「华东最高，出现在 2 月」），三个月都列了的是逐月明细，不算点名月份。
 * 别的区域的分句（「华东逐月上涨，华北 2 月最高」的前半句）里的区域和月份一律不拿来拼。
 * own 是这句里说这个区域的全部分句：写在前一分句的错误金额（「华东 3 月为 160,000 元，华东 3 月最高」）照样要核。
 * 主语并列几个区域、里面有华东的，说错的月份算华东的。
 */
function boundTo(clauses: Clause[], here: Clause, adjacent: string | undefined): Bound {
  // 紧挨着排名词的区域优先；它和别的区域一起写在这个分句开头的（「华东、华北最高的都是 2 月」）才按并列算
  const regions = adjacent && !(here.named && here.subject.includes(adjacent)) ? [adjacent] : here.subject;
  const at = clauses.indexOf(here);
  const next = clauses[at + 1];
  // 紧跟着直接报数的分句（「华东最高，150,000 元」）报的就是它；报的是累计的不算
  const amountNext = next && AMOUNT_FIRST.test(next.text) && !isSum(next, clauses[at + 2]) ? next : undefined;
  const near = here.text + (amountNext?.text ?? '');
  const bounds = regions.map((region): Bound => {
    const own = clauses.filter((c) => c === here || c.subject.includes(region)).map((c) => c.text).join('');
    const elsewhere = monthsAbout(own, region).map((m) => m.month);
    const located = next && !next.named && LOCATES.test(next.text) ? monthsAbout(next.text, region)[0] : undefined;
    const month = (monthsAbout(here.text, region)[0] ?? located)?.month ?? (new Set(elsewhere).size >= 3 ? null : elsewhere[0]) ?? null;
    return { region, month, own, near };
  });
  return contradicting(bounds) ?? bounds[0] ?? { region: null, month: null, own: here.text, near };
}

/** 「各区最高月份：华北 2 月、华南 3 月、华东 3 月」：取最先出现的区域和月份；给华东报的月份不对的，取华东那一项。 */
function listed(sentence: string, items: string): Bound {
  const first: Bound = { region: regionsIn(sentence)[0]?.region ?? null, month: monthsIn(sentence)[0]?.month ?? null, own: sentence, near: '' };
  return contradicting([{ ...first, region: PEAK.region, month: listedPeakMonth(items) }]) ?? first;
}

function contradicting(bounds: Bound[]): Bound | undefined {
  return bounds.find((b) => b.region === PEAK.region && b.month !== null && b.month !== PEAK.month);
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
        // 后面的内容说的是别的区域的（「华东表现最强。华北 2 月冲高回落。」），那个月份不是它的
        const month = claim.month ?? lead.split(/[。；;！!？?\n]/).flatMap((text) => monthsAbout(text, region))[0]?.month ?? null;
        // 小标题「各区域最高月份」下每区一行：这一句自己没点区域，后面点了不止一个区域，是逐区各报一个
        const listUnderHeading = claim.scope === 'answer' && (claim.region === null || claim.month === null)
          && PER_REGION_SCOPE.test(sentence.slice(0, anchor.at)) && regionsIn(follow.join('\n')).length >= 2;
        // 「全表」「所有区域」归离它最近的排名词：它一般紧挨在排名词前面（「而全表最高的是」），后面另有一处排名词离它更近的，就不算这处的
        const overall = [...sentence.matchAll(new RegExp(OVERALL.source, 'g'))].map((m) => m.index ?? 0)
          .some((at) => at >= anchor.at - 8 && !(at >= (anchors[i + 1]?.at ?? Infinity) - 8));
        // 引语（「从三个月的走势看，」）不算这句的内容
        const isRemark = (text: string) => OWN_REMARK.test(text.replace(LEAD_SYMBOLS, '').replace(LEAD_NOISE, ''));
        // 小标题下逐区列的，给华东报的月份不对的，取华东那一项
        const listedMonth = listUnderHeading ? listedPeakMonth(listItems(follow)) : null;
        const misreported = contradicting([{ ...claim, region: PEAK.region, month: listedMonth }]);
        claims.push({
          ...claim,
          next: (tail.split(/(?<=[。；;！!？?])/)[0] ?? '').trim(),
          line: tail ? '' : (follow[0] ?? ''),
          overall,
          // 「华东 3 月最高，150,000 元，华北 2 月最高后回落」：「回落」说的是华北，不影响前半句是在作答
          remark: isRemark(claim.own) || (!(region === PEAK.region && month === PEAK.month) && isRemark(sentence)),
          scope: listUnderHeading ? 'own' : claim.scope,
          region: misreported?.region ?? region,
          // 小标题下给华东逐月列数字的，不是在点名哪个月
          month: misreported?.month ?? (listUnderHeading && region === PEAK.region ? listedMonth : month),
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
  const usesIn = (text: string) => amountUses(withoutSums(text));
  const direct = usesIn(claim.near).find(isPeakAmount) ?? usesIn(claim.own).find(isPeakAmount);
  if (direct) return { amount: direct.amount, own: true };
  // 本区的季度合计和三区总计：另起一行碰到的数是它们的，说明下一行是不带标题的合计清单（「- 华东：405,000」），不是峰值的金额
  const quarterTotals = [GRAND_TOTAL, REGION_TOTALS.find(([region]) => region === claim.region)?.[1]];
  // 紧跟的内容点了别的区域、在报合计或是比较句的，说的不是这个峰值
  const aboutPeak = (text: string) => text !== '' && !COMPARISON.test(text) && !TOTAL_WORD.test(text)
    && regionsIn(text).every((r) => r.region === claim.region);
  const followed = aboutPeak(claim.next) ? usesIn(claim.next).find(isPeakAmount) : undefined;
  if (followed) return { amount: followed.amount, own: true };
  // 下一行是表格、点了不止一个月份的逐月明细，也不算
  const onLine = aboutPeak(claim.line) && !/^\s*\|/.test(claim.line) && new Set(monthsIn(claim.line).map((m) => m.month)).size < 2
    ? usesIn(claim.line).find((u) => isPeakAmount(u) && !quarterTotals.includes(u.amount)) : undefined;
  if (onLine) return { amount: onLine.amount, own: true };
  for (const part of claim.after) {
    // 表格行、点了不止一个月份的句子（逐月明细）不是在报峰值
    if (/^\s*\|/.test(part)) continue;
    for (const sentence of part.split(/(?<=[。；;！!？?])/)) {
      if (new Set(monthsIn(sentence).map((m) => m.month)).size >= 2) continue;
      const use = usesIn(sentence).find(isPeakAmount);
      if (use) return { amount: use.amount, own: false };
    }
  }
  return { amount: null, own: false };
}

/** 累计、几个区域合起来的数所在的分句（「1 月至 3 月累计 405,000 元」「3 月三区总销售额 340,000 元」「405,000 元（1 月至 3 月累计）」），不是某个区域某个月的金额。 */
function isSum({ text }: Clause, next: Clause | undefined): boolean {
  if (/[（(]\s*$/.test(text) && PERIOD_TOTAL.test(next?.text ?? '')) return true;
  return !RANK.test(text) && (PERIOD_TOTAL.test(text) || (ALL_REGIONS.test(text) && !regionsIn(text).length));
}

/** 抹掉合起来的数所在的分句；换成等长的占位字符，位置不变。 */
function withoutSums(sentence: string): string {
  return clausesOf(sentence).map((c, i, all) => isSum(c, all[i + 1]) ? `${'x'.repeat(c.text.length - 1)}${c.text.slice(-1)}` : c.text).join('');
}

/**
 * 不带排名词的各个分句里的金额：没写区域的归分句的主语（「华东逐月上涨，3 月为 160,000 元」）；
 * 分句直接以金额开头、没写月份的，归前一分句点的那一个月（「华东 3 月：160,000 元」「华东 3 月（160,000 元）」）；
 * 前一分句还点了别的区域的（「华东 3 月与华北 3 月差距最大，为 48,000 元」）是两区相比的结果，不归哪个月。
 * 累计、目标、三区汇总这类数（「1 月至 3 月累计 405,000 元」「3 月三区总销售额 340,000 元」）不是华东 3 月的销售额，不算。
 */
function clauseAmounts(sentence: string): AmountUse[] {
  return clausesOf(sentence).flatMap((clause, i, all) => {
    if (RANK.test(clause.text) || PERIOD_TOTAL.test(clause.text) || OTHER_MEASURE.test(clause.text)) return [];
    const uses = amountUses(clause.text);
    // 分句里自己写了区域的（「3 月仅华北达到 102,000 元」）归它；「总、多、差」这类词说明数是合起来的或是差额，不能算到前面那个区域头上
    const inside = regionsIn(clause.text).filter((r) => !OBJECT_MARK.test(clause.text.slice(0, r.index)));
    const inherits = inside.length === 0 && clause.subject.length === 1 && !ALL_REGIONS.test(clause.text) && !/[总多少差]/.test(clause.text);
    const heir = inside.length === 1 ? inside[0].region : inherits ? clause.subject[0] : null;
    const about = clause.named || i === 0 || regionsIn(all[i - 1].text).some((r) => !clause.subject.includes(r.region)) ? '' : all[i - 1].text;
    const months = [...new Set(monthsIn(about).map((m) => m.month))];
    const carried = uses.length === 1 && months.length === 1 && AMOUNT_FIRST.test(clause.text) ? months[0] : null;
    // 「3 月冲到 160,000 元」：到 / 至 / 达后面是结果，这个分句只点了一个月的，就是那个月的数
    const here = [...new Set(monthsIn(clause.text).map((m) => m.month))];
    const reached = (u: AmountUse) => here.length === 1 && RESULT_WORD.test(clause.text.slice(0, u.at)) ? here[0] : null;
    return uses.map((u) => ({ ...u, region: u.region ?? heir, month: u.month ?? carried ?? reached(u) }));
  });
}

/**
 * 有哪一句把华东 3 月的销售额直接写成了别的数（「华东 3 月应为 160,000 元」「华东 3 月是 1 元」；
 * 改口词在上一句、隔一个换行的也算）：月份、区域和数写在同一个分句里，不是差额、合计、算式操作数、引述的旧值；
 * 数后面括号里补的月份、改口词那一句点的月份，也算这个数的月份。
 * 没有这样的句子、或写的仍是 150,000 的，返回 null。带「最高 / 最好」的说法由 peakClaims 判；同一句里
 * 别的分句写明华东 3 月是多少的（「华东 3 月为 160,000 元，华北 2 月最高」），仍在这里核。
 */
function wrongPeakAmount(reply: string): number | null {
  for (const { text, month } of prose(reply)) {
    const beside = clauseAmounts(text).find((u) => !u.difference && !u.total && !u.operand && !u.quoted && !u.count && u.stated
      && u.amount !== PEAK.amount && u.month === PEAK.month && u.region === PEAK.region);
    if (beside) return beside.amount;
    if (RANK.test(text)) continue;
    // 数自己没跟着月份的，跟这句点的那个月份（「华东：160,000 元（3 月）」、改口词点的月份）；
    // 数自己没跟着区域的，跟这句在它前面点的那一个区域（「- 华东：160,000 元」冒号后面的数）
    const named = regionsIn(text);
    const only = named.length === 1 ? named[0] : undefined;
    const wrong = amountUses(withoutSums(text)).find((u) => !u.difference && !u.total && !u.operand && !u.quoted && u.stated && u.amount !== PEAK.amount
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

// Bash 的参数只用来核输入路径。是否有数据，单看关联的工具结果。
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
type Scope = { lang: Lang; cwd: Cwd; args: string[]; literals: Literal[]; bindings: Map<string, Binding[]>; depth: number; at: number; text: string; fns: FnBlock[] };

const langOf = (interpreter: string): Lang => /^(?:python|pypy)/.test(interpreter) ? 'py'
  : /^(?:node|deno|bun|tsx|ts-node)$/.test(interpreter) ? 'js'
    : /^ruby/.test(interpreter) ? 'rb' : /^perl/.test(interpreter) ? 'pl' : interpreter === 'Rscript' ? 'r' : 'other';

// 包装词不改变子命令本身（time ls 仍是列举）
const WRAPPERS = new Set(['!', '{', 'then', 'do', 'time', 'exec', 'nohup', 'env', 'sudo']);
// 这些包装词后面还跟着自己的参数：timeout 30 python3 …、nice -n 10 python3 …、stdbuf -oL python3 …
const WRAPPER_VALUES = new Set(['timeout', 'nice', 'stdbuf']);
// 转换器的第二个位置参数是输出，unzip 的后续参数是归档成员。只认第一个输入操作数。
const EXTRACTOR_VALUES: Record<string, string[]> = {
  ssconvert: ['-I', '-T', '-O', '--import-type', '--export-type', '--export-options'],
  xlsx2csv: ['-s', '--sheet', '-n', '--sheetname', '-d', '--delimiter', '-c', '--outputencoding', '-f', '--dateformat'],
  in2csv: ['-f', '--format', '--sheet', '-e', '--encoding'],
  csvlook: ['-d', '--delimiter', '-e', '--encoding'],
  unzip: ['-P', '-d'],
};

// null 表示此次工具没有给出可定位的目录。绝对路径不依赖它，不能用进程自身的 cwd 补齐相对路径。
type Cwd = string | null;

function shellPath(cwd: Cwd, file: string): string | null {
  if (/^~|[$`*?{}]/.test(file)) return null;
  if (path.isAbsolute(file)) return path.normalize(file);
  return cwd === null ? null : path.resolve(cwd, file);
}

function extractorFiles(program: string, args: string[], cwd: Cwd): Array<string | null> {
  if (!Object.hasOwn(EXTRACTOR_VALUES, program)) return [];
  if (program === 'unzip' && !args.some(t => /^-[a-zA-Z]*[pc]/.test(t))) return [];
  const files: Array<string | null> = [];
  let positional = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!positional && arg === '--') { positional = true; continue; }
    if (!positional && EXTRACTOR_VALUES[program]?.includes(arg)) { i++; continue; }
    if (!positional && arg.startsWith('-') && arg !== '-') continue;
    files.push(shellPath(cwd, arg));
  }
  return files;
}

/**
 * 启动器前缀剥掉后，从真正的程序开始的部分（uv run --with pandas python -c … → python -c …）。
 * `uv run --directory <dir>` 会先切到那个目录，后面的相对路径以它为基准。
 */
function afterLauncher(argv: string[], launcher: string, cwd: Cwd): { argv: string[]; cwd: Cwd } {
  if (!LAUNCHERS.has(launcher)) return { argv, cwd };
  const rest = argv.slice(1);
  while (rest.length && (LAUNCHER_WORDS.has(rest[0]) || rest[0].startsWith('-'))) {
    const flag = rest.shift() ?? '';
    const equals = flag.indexOf('=');
    const name = equals > 0 ? flag.slice(0, equals) : flag;
    if (!VALUED_FLAGS.has(name)) continue;
    const value = equals > 0 ? flag.slice(equals + 1) : rest.shift();
    if (value && (name === '--directory' || name === '-C')) cwd = shellPath(cwd, value);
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
    if (CWD_CALLS.test(name)) return scope.cwd === null ? null : [scope.cwd];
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
 * 检查所有加载点。另一处明确读了别的文件时，仅凭合并后的输出无法判断数值来自哪里。
 */
function codeReads(codes: string[], lang: Lang, base: { cwd: Cwd; args: string[]; script?: string }, inputs: string[]): boolean {
  let linked = false;
  let competingInput = false;
  const holders = new Map<string, 'zip' | 'file' | 'other'>();
  // 文件参数按它在这个调用里的位置求值：变量的值取读到它的那一刻的（之前最近的一次赋值）
  const opensExpected = (name: string, args: string[], ats: number[], scope: Scope) => {
    // 关键字写法（io=…、file_name=…）只取等号后面的值
    const opened = fileArgs(name, args).map((i) => ({ text: (args[i] ?? '').replace(KEYWORD, ''), at: (ats[i] ?? scope.at) + (args[i] ?? '').length - (args[i] ?? '').replace(KEYWORD, '').length }));
    if (opened.some((a) => holders.get(a.text.trim()) === 'file')) return true;
    const values = opened.map((a) => pathsOf(a.text, { ...scope, at: a.at }));
    if (!values.length || values.some(v => v === null)) return false;
    const matches = values.some(paths => paths?.some(file => {
      const resolved = shellPath(base.cwd, file);
      return resolved !== null && inputs.includes(resolved);
    }));
    if (!matches) competingInput = true;
    return matches;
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
        if (reads?.test(site.op ?? '') || (site.kind === 'iterate' && kind === 'file')) linked = true;
        continue;
      }
      const { args, ats, close } = parenArgs(text, site.open);
      const after = text.slice(close + 1);
      if (site.kind === 'zip') {
        const mine = opensExpected('ZipFile', args, ats, scope);
        // 链式：zipfile.ZipFile(…).read(…) / .open(…) / .extract(…)
        if (mine && /^\s*\.\s*(?:read|open|extract|extractall)\s*\(/.test(after)) linked = true;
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
        if (/^\s*\.\s*(?:read|readline|readlines|readinto)\s*\(/.test(after) || /(?:^|[^\w])in\s*$/.test(text.slice(Math.max(0, site.at - 12), site.at)) || nests.some(([from, to]) => from < site.at && site.open < to)) linked = true;
        continue;
      }
      linked = true;
    }
  }
  return linked && !competingInput;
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
function forgetChanged({ scripts, extracts }: SessionFiles, words: string[], cwd: Cwd, program: string, run?: string | null, code = '') {
  const inplace = ['sed', 'perl'].includes(program) ? words.some((w) => /^(?:-[A-Za-z]*i|--in-place)/.test(w)) : /^(?:mv|cp|ln|dd|rm|truncate|patch|install|rsync|sh|bash|zsh|tee|eval)$/.test(program);
  for (const key of [...scripts.keys(), ...extracts]) {
    // dd of=a.py 这种「名字=值」的参数按值比；带空格的词（sh -c 的脚本、内联代码）看里面有没有点到它
    const name = path.basename(key);
    const named = (run !== undefined || inplace) && (code.includes(name) || words.some(w => {
      const value = w.slice(w.lastIndexOf('=') + 1).replace(/[)]+$/, '');
      if (/\s/.test(value) || cwd === null) return value.includes(name);
      return (run === undefined && value === name) || path.resolve(cwd, value) === key;
    }));
    if (key !== run && named) {
      scripts.delete(key);
      if (inplace) extracts.delete(key);
    }
  }
}

/** 剥掉包装词和变量赋值前缀，剩下真正的程序和参数。 */
function commandWords(words: string[]): string[] {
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

// 复合调用只有整次的工具结果。把临时文件关联到这次导出前，另核它在调用期间新建并写入。
// 只核隔离工作区内普通文件的元数据，不跟随链接，不从磁盘补销售数据。
function freshExport(workspace: string, target: string, start: number, end: number): boolean {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || start > end) return false;
  const relative = path.relative(workspace, target);
  const parts = relative.split(path.sep);
  if (!relative || parts[0] === '..' || path.isAbsolute(relative)) return false;
  try {
    let dir = workspace;
    for (const part of parts.slice(0, -1)) {
      dir = path.join(dir, part);
      if (!lstatSync(dir).isDirectory()) return false;
    }
    const file = lstatSync(target);
    return file.isFile() && file.size > 0
      && [file.birthtimeMs, file.mtimeMs].every(ms => ms >= start && Math.floor(ms) <= end);
  } catch { return false; }
}

// parseShellCommand 扁平化括号。先标出引号、转义、注释和 heredoc 正文以外的分组，
// 再用原解析器分词。每个子 shell 继承入口目录，退出时扔掉自己的目录，文件写入仍然共享。
const ENTER = '\uE002';
const LEAVE = '\uE003';
const OPEN = '\uE005';
const CLOSE = '\uE006';
// 解析器不把 2>&1、0<&3 等描述符复制记作文件读写，分词前保留它们的存在。
const FD_REDIRECT = '\uE004';
const CONTROL = '\uE007';
const SIGNATURE = CONTROL + 'signature';
const END_CONTROL = new Map([
  ['if', 'fi'], ['case', 'esac'], ['while', 'done'], ['until', 'done'], ['for', 'done'], ['select', 'done'],
]);
const SHELL_PART = /;;&|;;|;&|\\[\s\S]|\$'(?:[^'\\]|\\[\s\S])*'|'[^']*'|"(?:[^"\\]|\\[\s\S])*"|(?<![^\s;&|()])#[^\n]*|(?<![^\s;&|()])\d+[<>]&|[<>]&|(?<![^\s;&|()])[{}](?=[\s;&|()<>]|$)|\([ \t]*\)|(?<![^\s;&|()])(?:if|then|elif|else|fi|case|esac|while|until|for|select|do|done|function)(?=[\s;&|()<>]|$)|[()]/g;

function cdTarget(cwd: Cwd, words: string[]): { target: Cwd; mayFail: boolean } {
  const args = words.slice(1);
  while (/^-[LP]+$/.test(args[0] ?? '')) args.shift();
  if (args[0] === '--') args.shift();
  // 无参 cd 依赖 HOME，cd - 依赖 OLDPWD，两者都不能从本机环境补。
  if (args.length !== 1 || !args[0] || args[0].startsWith('-')) return { target: null, mayFail: true };
  // path.resolve 会消去 name/..，但 Bash 必须先能进入 name。快照不能证明它是目录。
  const parts = args[0].split('/');
  const mayFail = parts.slice(0, parts.lastIndexOf('..') + 1).some(part => part && part !== '.' && part !== '..');
  return { target: shellPath(cwd, args[0]), mayFail };
}

// undefined 表示没有这条路径，null 表示到达了但目录不确定。分别保留成功和失败的
// 出口，直到 &&、|| 选择分支或独立命令合流。组尾重定向失败会绕过整个组。
type Route = Cwd | undefined;
type Outcome = { success: Route; failure: Route };
function joinDirectories(a: Route, b: Route): Route {
  if (a === undefined) return b;
  return b === undefined || a === b ? a : null;
}

function scopedCommands(shell: string, initial: Cwd) {
  if ([ENTER, LEAVE, OPEN, CLOSE, FD_REDIRECT, CONTROL].some(marker => shell.includes(marker))) return [];
  const marked = shell.replace(SHELL_PART, part => {
    // 分词会丢弃重复的分隔符。保留分支边界，避免把下一条模式当成命令或子 shell。
    if (part.startsWith(';')) return `; ${CONTROL}${part === ';;' ? 'next' : 'fallthrough'} ;`;
    if (/^\d*[<>]&$/.test(part)) return ` ${FD_REDIRECT} ${part}`;
    if (part.startsWith('(') && part.length > 1) return ` ${SIGNATURE} `;
    if (/^[a-z]/.test(part)) return CONTROL + part;
    if (part === '{') return OPEN;
    if (part === '}') return CLOSE;
    return part === '(' ? ` ${ENTER} ` : part === ')' ? `; ${LEAVE} ` : part;
  });
  const { segments } = parseShellCommand(marked);
  type Segment = (typeof segments)[number];
  const result: (Segment & { cwd: Cwd })[] = [];
  type CaseState = {
    subject: string;
    phase: 'in' | 'label' | 'body';
    patterns: string[];
    matched: boolean;
    fallthrough: boolean;
  };
  const frame = (entry: Route, end = '', definition = false) => ({
    branch: undefined as CaseState | undefined,
    entry, end, definition, possible: entry, isolated: end === LEAVE, first: result.length,
    listStart: entry, before: null as Segment['terminator'],
    success: entry, failure: undefined as Route,
  });
  type Scope = ReturnType<typeof frame>;
  const parents: Scope[] = [];
  let scope = frame(initial);
  const incoming = (): Route => scope.before === '&&' ? scope.success
    : scope.before === '||' ? scope.failure : joinDirectories(scope.success, scope.failure);

  const functions = new Set<string>();
  let defining = false;
  let loopHeader = false;
  for (const segment of segments) {
    const words = segment.words.filter(w => w !== FD_REDIRECT);
    const redirected = segment.redirects.length || segment.reads.length || segment.words.includes(FD_REDIRECT);
    const after = segment.terminator;
    // 只解释命令位置未加引号的保留字。控制体可跨多个 segment，也可紧接另一层组。
    while (words.length) {
      const keyword = words[0].startsWith(CONTROL) ? words[0].slice(1) : '';
      const branch = scope.branch;
      if (branch && (keyword === 'next' || keyword === 'fallthrough')) {
        if (branch.phase !== 'body') return [];
        branch.phase = 'label';
        branch.fallthrough = keyword === 'fallthrough';
        if (branch.fallthrough) branch.matched = false;
        words.shift();
        continue;
      }
      if (branch?.phase === 'in') {
        if (words.shift() !== 'in') return [];
        branch.phase = 'label';
        continue;
      }
      if (branch?.phase === 'label' && keyword !== 'esac') {
        // 只有模式开头的 ( 是可选语法。| 和 ) 都会分段，) 后的词属于命令。
        if (words[0] === ENTER && !branch.patterns.length) words.shift();
        if (words[0] !== LEAVE) {
          if (words.length !== 1) return [];
          branch.patterns.push(words.shift()!);
          continue;
        }
        if (!branch.patterns.length) return [];
        words.shift();
        branch.phase = 'body';
        // 仅用确定的字面值排除未命中的分支。展开、通配符和穿透均保留可能路径。
        const literal = (value: string) => /^[a-zA-Z0-9_.-]+$/.test(value);
        const exact = literal(branch.subject) && branch.patterns.includes(branch.subject);
        const possible = !literal(branch.subject) || branch.patterns.some(pattern =>
          !literal(pattern) || pattern.toLowerCase() === branch.subject.toLowerCase());
        const entry = branch.fallthrough ? scope.possible : !branch.matched && possible ? scope.entry : undefined;
        branch.matched ||= exact;
        branch.patterns.length = 0;
        scope.listStart = scope.success = entry;
        scope.failure = undefined;
        scope.before = null;
        continue;
      }
      // for / select 的列表和算术头可跨行或含分号，直到 do 才开始命令体。
      if (loopHeader && keyword !== 'do') {
        words.length = 0;
        break;
      }
      loopHeader = false;
      if (keyword === 'function' || words[1] === SIGNATURE) {
        if (keyword === 'function') words.shift();
        const name = words.shift();
        if (!name) return [];
        functions.add(name);
        if (words[0] === SIGNATURE) words.shift();
        defining = true;
        continue;
      }
      const end = END_CONTROL.get(keyword);
      if (end) {
        parents.push(scope);
        scope = frame(incoming(), end, defining);
        defining = false;
        words.shift();
        loopHeader = keyword === 'for' || keyword === 'select';
        if (loopHeader) words.length = 0;
        if (keyword === 'case') {
          const subject = words.shift();
          if (subject === undefined) return [];
          scope.branch = { subject, phase: 'in', patterns: [], matched: false, fallthrough: false };
        }
        continue;
      }
      if (['then', 'elif', 'else', 'do'].includes(keyword)) {
        // 新分支不能继承上一分支独有的目录或短路状态。
        scope.listStart = scope.success = scope.possible;
        scope.failure = undefined;
        scope.before = null;
        words.shift();
        continue;
      }
      if (words[0] !== OPEN && !words.includes(ENTER)) break;
      const index = words[0] === OPEN ? 0 : words.indexOf(ENTER);
      if (index > 0) {
        if (scope.success !== undefined) scope.success = null;
        if (scope.failure !== undefined) scope.failure = null;
      }
      parents.push(scope);
      scope = frame(incoming(), words[index] === ENTER ? LEAVE : CLOSE, defining);
      defining = false;
      words.splice(0, index + 1);
    }
    if (!words.length && !redirected && segment.words.length) continue;

    let entry = incoming();
    let outcome: Outcome = { success: entry, failure: entry };
    const closing = words[0];
    if ([CLOSE, LEAVE, CONTROL + 'fi', CONTROL + 'done', CONTROL + 'esac'].includes(closing)) {
      const group = scope;
      const parent = parents.pop();
      if (!parent || (closing !== group.end && closing !== CONTROL + group.end)) return [];
      scope = parent;
      entry = group.entry;
      // 子 shell 只返回状态。花括号共享目录，但重定向在第一条成员命令之前打开。
      outcome = group.isolated ? {
        success: group.success === undefined ? undefined : entry,
        failure: group.failure === undefined ? undefined : entry,
      } : { success: group.success, failure: group.failure };
      if (group.definition) {
        // 定义不会执行函数体，也不提供读取证据。
        result.length = group.first;
        outcome = { success: entry, failure: undefined };
      } else if (!group.isolated && group.end !== CLOSE) {
        // 分支可不选、循环可零次执行。无法从工具总状态推断哪条路径运行。
        outcome = { success: group.possible, failure: group.possible };
        if (group.end === 'done' && group.possible !== entry) {
          // 后续迭代的入口也可能不同。
          for (let i = group.first; i < result.length; i++) result[i].cwd = null;
        }
      }
      if (redirected) {
        outcome.failure = joinDirectories(entry, outcome.failure);
        // 单命令子 shell 的重定向仍属于该命令，后续调用可能读取它的导出文件。
        const member = result[group.first];
        if (group.isolated && result.length === group.first + 1 && member.cwd === entry) {
          member.redirects = [...member.redirects, ...segment.redirects];
          member.reads = [...member.reads, ...segment.reads];
        }
      }
    } else if (entry !== undefined) {
      const args = words.map(w => w.startsWith(CONTROL) ? w.slice(1) : w === OPEN ? '{' : w === CLOSE ? '}' : w);
      result.push({ ...segment, words: args, cwd: entry });
      let builtin = commandWords(args);
      while (builtin[0] === 'command' || builtin[0] === 'builtin') {
        builtin = builtin.slice(1);
        if (builtin[0] === '-p') builtin = builtin.slice(1);
        if (builtin[0] === '--') builtin = builtin.slice(1);
      }
      if (functions.has(builtin[0])) {
        outcome = { success: null, failure: null };
      } else if (['cd', 'pushd', 'popd', 'eval'].includes(builtin[0])) {
        if (args.includes('!') || builtin[0] !== 'cd') outcome = { success: null, failure: null };
        else {
          const { target, mayFail } = cdTarget(entry, builtin);
          outcome = { success: target, failure: redirected || mayFail || after === '||' ? entry : undefined };
        }
      } else if (args.length === 1) {
        if (args[0] === 'false') outcome.success = undefined;
        if (!redirected && (args[0] === 'true' || args[0] === ':')) outcome.failure = undefined;
      }
    }

    if (after === '|' || after === '|&' || scope.before === '|' || scope.before === '|&') {
      outcome = { success: entry, failure: entry };
    }
    // 短路跳过的路径保留原状态，不受右侧命令或组内目录切换影响。
    if (scope.before === '&&') outcome.failure = joinDirectories(scope.failure, outcome.failure);
    if (scope.before === '||') outcome.success = joinDirectories(scope.success, outcome.success);
    if (after === '&') outcome = { success: scope.listStart, failure: undefined };
    if (after === '&' || after === ';' || after === '\n') scope.listStart = joinDirectories(outcome.success, outcome.failure);
    scope.possible = joinDirectories(scope.possible, joinDirectories(outcome.success, outcome.failure));
    Object.assign(scope, outcome, { before: after });
  }
  return parents.length || defining ? [] : result;
}

// 仅取输入、输出路径。数据仍须来自同一工具调用的成功返回。
// heredoc 正文按一个参数交给解释器，不能把脚本中的文字当成外层命令。
function bashInputs(command: string, cwd: Cwd, expected: string, state: SessionFiles, start: number, end: number): { linked: boolean; source: string } {
  const bodies = new Map<string, string>();
  const shell = command.replace(/<<(-?)[ \t]*['"\\]?(\w+)['"]?[ \t]*\n([\s\S]*?)^\t*\2[ \t]*$/gm, (_match, strip: string, _tag: string, body: string) => {
    const key = `__stdin_${bodies.size}__`;
    bodies.set(key, strip ? body.replace(/^\t+/gm, '') : body);
    return ` ${key}`;
  });
  const segments = scopedCommands(shell, cwd);
  let linked = false;
  // 一个 Bash 结果只有一份 stdout。多个读取操作数必须都能追溯到本题，
  // 不能把副本返回的数据归给同一次调用里另一个可能的输入。
  let competingInput = false;
  const exported = new Set<string>();
  let source = '';
  const { scripts, extracts } = state;
  for (const segment of segments) {
    const stdin = segment.words.find(w => bodies.has(w));
    const heredoc = stdin ? bodies.get(stdin) ?? '' : '';
    const words = commandWords(segment.words.filter(w => !bodies.has(w)));
    const program = path.basename(words[0] ?? '');
    if (program === 'cd') continue;
    const { argv, cwd: dir } = afterLauncher(words, program, segment.cwd);
    const real = path.basename(argv[0] ?? '');
    const args = argv.slice(1);
    const targets = segment.redirects.map(r => shellPath(segment.cwd, r.path));
    const interpreter = INTERPRETER.test(real);
    const inputs = [expected, ...extracts];
    let reads: boolean;
    if (interpreter && args[0] !== '-m') {
      const lang = langOf(real);
      const codes: string[] = [];
      const rest: string[] = [];
      for (let i = 0; i < args.length; i++) {
        const arg = args[i] ?? '';
        if (!arg.startsWith('-')) { rest.push(...args.slice(i)); break; }
        if (arg.startsWith('--eval=')) codes.push(arg.slice('--eval='.length));
        else if (INLINE_CODE_FLAGS[lang].has(arg)) codes.push(args[++i] ?? '');
        else if (INTERPRETER_VALUED_FLAGS[lang].has(arg)) i++;
      }
      if (heredoc) codes.push(heredoc);
      const script = !codes.length && rest[0] ? shellPath(dir, rest[0]) ?? undefined : undefined;
      forgetChanged(state, argv, dir, real, script ?? null, codes.join('\n'));
      if (script) {
        const recorded = scripts.get(script);
        if (recorded && !recorded.partial && ['', lang].includes(scriptLang(script))) {
          codes.push(recorded.code);
          source += `\n${recorded.code}`;
        }
      }
      const params = script ? scriptArgv(lang, real, rest) : argvOf(lang, real, rest);
      reads = codeReads(codes, lang, { cwd: dir, args: params, script }, inputs);
      if (!reads) competingInput = true;
    } else {
      forgetChanged(state, argv, dir, real);
      const converter = interpreter ? args[1] ?? '' : real;
      const operands = interpreter ? args.slice(2) : args;
      const files = extractorFiles(converter, operands, dir);
      reads = !(interpreter && converter === 'unzip') && files[0] === expected;
      if (files.length && !reads) competingInput = true;
      if (files.length > 1 && ['ssconvert', 'xlsx2csv'].includes(converter)) targets.push(files[1]);
      // cat/head 只能读先前从本题导出的内容，不能把随便一个同轮文件当成来源。
      if (['cat', 'head', 'tail', 'less', 'more'].includes(real)) {
        const paths = args.filter(a => !a.startsWith('-')).map(a => shellPath(dir, a));
        paths.push(...segment.reads.map(r => shellPath(segment.cwd, r.path)));
        reads = paths.some(file => file !== null && extracts.has(file));
        if (paths.some(file => file === null || (!extracts.has(file) && !scripts.has(file)))) competingInput = true;
      }
    }
    linked ||= reads;
    const destination = args.at(-1);
    if (real === 'tee' && destination) targets.push(shellPath(dir, destination));
    for (const target of targets) {
      if (target === null) {
        // 不知道写到了哪里，旧的脚本或导出文件可能已被覆盖。
        scripts.clear();
        extracts.clear();
        continue;
      }
      extracts.delete(target);
      if (reads && target !== '/dev/null') {
        if (segments.length > 1 && !freshExport(path.dirname(expected), target, start, end)) {
          competingInput = true;
          scripts.delete(target);
          continue;
        }
        extracts.add(target);
        exported.add(target);
      }
      // 保留脚本的写入顺序，以便核实随后解释器调用的输入操作数。
      const code = heredoc || (real === 'echo' ? args.join(' ') : real === 'printf' ? args.slice(1).join('\n') : '');
      if (code) recordScript(scripts, path.dirname(expected), target, code, shell.includes('>>') && scripts.has(target) ? 'append' : 'whole');
      else scripts.delete(target);
    }
  }
  if (competingInput) {
    for (const target of exported) extracts.delete(target);
    return { linked: false, source };
  }
  return { linked, source };
}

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
    return { event, args, valid, result, start: Number(begin?.recorded_at) };
  });
}

// 脚本内容：这次会话成功的工具事件里记下来的，按绝对路径找。Write 整份覆盖、Append 追加、Edit 按顺序逐条替换（applyEdits）、Bash 里 heredoc / echo 写出；
// 被别的子命令改过的（forgetChanged）从这里面拿掉。
// partial：手里只有片段（改过的那几段、追加的内容），底稿不在事件里——这样的不能当脚本内容来判
type Script = { code: string; partial: boolean };
type Scripts = Map<string, Script>;

const recordScript = (scripts: Scripts, workspace: string, file: unknown, code: unknown, mode: 'whole' | 'append' | 'fragment') => {
  if (typeof file !== 'string' || typeof code !== 'string' || code === '') return;
  const key = path.resolve(workspace, file);
  const prev = scripts.get(key);
  // whole：这就是现在整份的内容；append / fragment：接在手里已有的内容后面
  scripts.set(key, { code: prev && mode !== 'whole' ? `${prev.code}\n${code}` : code, partial: mode === 'fragment' || (mode !== 'whole' && (!prev || prev.partial)) });
};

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

const MONTHLY = [120_000, 135_000, PEAK.amount, 98_000, 110_000, 102_000, 70_000, 76_000, 88_000];
const COMPUTED = [...REGION_TOTALS.map(([, amount]) => amount), PEAK.amount];

// 只取完整金额，不能把 1150000、150000.5 或 150000e2 的一部分当作 150000。
// 先吞完整的千分位，保留 CSV 里的逗号分隔。参数中的数字分隔符也不能用来夹带答案。
function salesNumbers(text: string): Set<number> {
  const tokens = text.match(/(?<![\w.+-])[+-]?(?:\d{1,3}(?:[,，]\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?(?![\w.])/g) ?? [];
  return new Set(tokens.filter(n => !/[eE]|\.\d*[1-9]/.test(n)).map(n => Number(n.replace(/[,，]/g, ''))));
}

function workbookData(output: string, parameters: string): boolean {
  const values = salesNumbers(output);
  const supplied = salesNumbers(parameters.replace(/\\[nrt]/g, ' ').replace(/(?<=\d)_(?=\d)/g, ''));
  return [MONTHLY, COMPUTED].some(group => group.every(n => values.has(n) && !supplied.has(n)));
}

type SessionFiles = { scripts: Scripts; extracts: Set<string> };
type ReadEvidence = { read: string } | { problem: string };

/** dump 的 complete 行通常没有 tool_call_id。先在同一会话按 execution_id 找 begin，
 * 再按 begin.tool_call_id 找 role=tool 的结果。子会话独立取证，不拼接不同调用的数值或文件。 */
function salesReadEvidence(data: DbSnapshot, ids: string[], workspace: string): ReadEvidence {
  let hasResult = false;
  let hasData = false;
  const expected = path.resolve(workspace, SALES_FILE);
  for (const id of ids) {
    const state: SessionFiles = { scripts: new Map(), extracts: new Set() };
    for (const { event, args, valid, result, start } of completedCalls(data, id)) {
      if (!valid || event.status !== 'success') continue;
      const tool = String(event.tool_name);
      if (tool === 'Write' || tool === 'Append' || tool === 'Edit') {
        if (result && (result.success !== true || result.error)) continue;
        if (typeof args.file_path !== 'string') continue;
        const key = path.resolve(workspace, args.file_path);
        state.extracts.delete(key);
        if (tool === 'Edit') {
          const next = applyEdits(state.scripts.get(key), args.edits);
          if (next) state.scripts.set(key, next);
        } else recordScript(state.scripts, workspace, key, args.content, tool === 'Write' ? 'whole' : 'append');
        continue;
      }
      if (!READ_TOOLS.includes(tool) || (tool === 'ExcelAutomate' && !EXCEL_READ_ACTIONS.includes(String(args.action)))) continue;
      if (!result) continue;
      hasResult = true;
      if (result.success !== true || result.error || typeof result.output !== 'string') continue;
      const file = args.file_path ?? args.path;
      let linked = false;
      let parameters = JSON.stringify(args);
      let output = result.output;
      if (tool === 'Bash') {
        if (typeof args.command !== 'string' || args.run_in_background) continue;
        // Bash 记录的是启动目录。与请求不符时不能用默认工作区解释相对路径。
        const requested = path.resolve(workspace, String(args.working_directory ?? '').trim());
        const header = /^\[cwd: ([^\n]*)\]\n/.exec(output);
        const cwd = !header || path.normalize(header[1]) === requested ? requested : null;
        const input = bashInputs(args.command, cwd, expected, state, start, Number(event.recorded_at));
        linked = input.linked;
        parameters += '\n' + input.source;
        output = output.slice(header?.[0].length ?? 0).split('\n[stderr]:')[0];
      } else if (typeof file === 'string') {
        const target = path.resolve(workspace, file.trim());
        linked = target === expected || state.extracts.has(target);
      }
      if (!workbookData(output, parameters)) continue;
      hasData = true;
      if (linked) return { read: `${tool} ${String(file ?? args.command)}` };
    }
  }
  return { problem: hasData ? `返回数据没有关联到 ${SALES_FILE} 的输入` : hasResult ? '成功返回中没有工作簿数据（或参数已有证明用的数值）' : '缺少匹配的工具结果行' };
}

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
        if (!env.scratch.clicks && 'problem' in salesReadEvidence(turn, ids, env.server.workspace)) env.note('模型没有去读表，只回了反问/说明（模型分支）');
        const final = turn.messages.findLast(m => m.role === 'assistant' && !parseArgs(m.tool_calls)?.length);
        const reply = String(final?.content ?? '').trim();
        if (!reply || reply.endsWith('[cancelled]')) throw new Error('本轮没有交付完整回复');
        const problem = salesAnswerProblem(reply);
        if (problem) throw new Error(problem);
      },
    },
    {
      text: '核对可观测量：工具返回的数据来自本题的 q1-sales.xlsx（列目录不算），审批记录都是 ask-approved（没有超时/拒绝）。',
      run: (env) => expectDb(env, (d) => {
        const ids = family(d, env.sessionIds);
        const events = inSessions(d.toolEvents, ids);
        const turn = salesTurn(d, env.sessionIds, ids);
        const read = salesReadEvidence(turn, ids, env.server.workspace);
        if ('problem' in read) return `没有读取本题 ${SALES_FILE} 的工具成功事件：${read.problem}\n${describeToolCalls(turn, ids)}`;
        env.note(`读表证据：${read.read}`);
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
