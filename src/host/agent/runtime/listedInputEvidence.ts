// 请求里列出、只被读取的现有文件不算欠交的产物。要的是「只读」的正面证据加盘上事实，不看清单标题怎么写。
// 改动要求的说法列不完，所以任何一项说不准都按欠交处理：漏查会把做了一半的活报成完成。
import { basename } from 'node:path';

const FILE_NAME_RE = /[^\s，,。；;：:！？（）()「」『』“”"'`、【】[\]<>|*]+?\.(?:md|markdown|txt|csv|json|html?|pdf|docx|xlsx|pptx|png|jpe?g|svg|gif|webp|mp4|mov|webm|zip)(?![A-Za-z0-9])/giu;
const SENTENCE_SPLIT_RE = /[。！？；!?;\n]+|\.\s/u;
// 「不要覆盖原页面」「不得新增数字」是保护说明，不是改动要求。同一句里转折出来的要求不归它管。
const NEGATED_RE = /(?:不要|不得|请勿|切勿|勿|无需|不用|不必|禁止|不能|不可|不许|不做|不进行|\bdon'?t\b|\bdo\s+not\b|\bnever\b|\bwithout\b)(?:(?!但|而|不过|却|请|然后|并|\b(?:but|instead|then|please|just|only)\b)[^，,。；;！？!?\n（）()])*/giu;
const QUOTED_RE = /「[^」\n]*」|『[^』\n]*』|“[^”\n]*”/gu;
// 「输出要求」「生成格式」是小节名。
const PRODUCE_RE = /(?:生成|制作|创建|新建|输出|导出|保存|另存|存为|产出|交付|写(?=出|入|到|成|作|好|一|下|以|这|两|三|[：:])|文件名|目标文件|(?<!已)(?:下载|抓取)(?!的)|(?<=\s)-o(?=\s)|--output|\b(?:create|generate|produce|make|build|write|save|export|output|deliver|download|fetch)\b)(?!要求|结构|格式|说明|建议|规范)/iu;

const COUNT = String.raw`[一二两三四五六七八九十\d]+\s*[个份]`;
/** 明指手上那几页的说法；单说「页面」多半指要做的成品。 */
const DEFINITE_PAGES = String.raw`(?:它们|逐页|各页|每页|(?:这些|那些|上述|以上|上面|下面|每个|每一个|各个|全部|所有|[这那]?${COUNT})[^，,。；;]{0,8}?(?:页面|网页|文件)|\b(?:them|both|these|(?:the|each|every|all)\s+(?:\w+\s+){0,2}(?:pages?|files))\b)`;
/** 「生成两个文件」数的是新成品，不是手上的页面。 */
const NEW_COUNT_RE = new RegExp(String.raw`(?<!重新)(?:生成|制作|创建|新建|输出|导出|交付|另存|写)\s*${COUNT}[^，,。；;]{0,8}?(?:页面|网页|文件)`, 'gu');
/** 指着那几页说话时，只有读取、取材和保护算只读。 */
const READS_RE = /读|提取|整理|汇总|合并|总结|归纳|整合|提炼|梳理|根据|基于|参考|内容|內容|数据|信息|事实|原文|保留|保持|原样|不动|分别是|分别为|有\s*[一二两三四五六七八九十\d]+\s*个|\b(?:read|summar\w*|merg\w*|combin\w*|from|source|keep|unchanged)\b/iu;
/** 整个请求得是在把材料归纳成别的东西（含「根据这些资料写一份」），单是「另外写份说明」不算。 */
const CONDENSE_RE = /整理|汇总|合并|总结|归纳|整合|提炼|梳理|(?:根据|基于|参考|参照)\s*(?:这些|那些|上述|以上|下面|这[两三几\d]\s*[个份])[^，,。；;]{0,6}?(?:资料|材料|文件|页面|网页|内容|数据)[^，,。；;]{0,6}?(?:写|撰写|起草|做|生成)\s*[一出]|\b(?:summar\w*|merg\w*|combin\w*|consolidat\w*|compil\w*)\b/iu;
/** 「合并成 X」「汇总出一份周报 X」：紧跟着的文件名是成品。 */
const CONDENSED_INTO_RE = /(?:整理|汇总|合并|总结|归纳|整合|提炼|梳理)(?:出|成|为)(?!的|了|过)[^，,。；;、：:]{0,10}$/u;
const CHANGE_RE = /(?:改(?![善进])|重做|重写|重新(?:生成|做|写|排|设计)|更新|换(?:成|为|掉|个|一)|替换|加(?:上|个|一|入|到)|添加|添上|增加|插入|追加|删|去掉|移除|补(?:充|全|齐|上)|填|翻译|润色|美化|调整|优化|统一|修复|修正|修订|订正|编辑|覆盖(?=掉|原|这|那|它们|上述|两|现有)|设(?:为|成|置)|变(?:成|为)|(?:整理|整合|梳理|合并|统一|归纳)(?:成|为)[^，,。；;]{0,8}?(?:色|风格|样式|主题|版式|布局|排版))(?!的|了|过|\s*\d)|\b(?:update|modify|change|edit|rewrite|redo|restyle|redesign|add|remove|delete|replace|fix|convert|translate|overwrite|regenerate|apply|insert|append)\b/iu;
const PAGES_RE = /页面|网页|\b(?:pages?|files)\b/iu;
/** 「请全部重做」「都改成深色」没带宾语，说的是整份清单。 */
const BULK_CHANGE_RE = new RegExp(String.raw`(?:全部|都|分别|逐个|逐一|统一|一起|直接)\s*(?:重新)?\s*(?:${CHANGE_RE.source})`, 'iu');
/** 「再生成一遍」「generate it again」不管宾语是谁，都当作手上的文件要重做。 */
const REDO_RE = /重新\s*(?:生成|做|写|排|设计|输出|导出|制作|创建|产出|出)|重生成|重做|再(?:生成|做|写|输出|导出|制作)一(?:遍|次)|\b(?:re-?generate|re-?create|re-?build|redo)\b|\b(?:generate|create|build|write|make|produce|export|save|output)\b[^.;!?。；\n]{0,30}?\bagain\b/iu;
/** 「结尾可加一条观察」说的是成品版式，不是改手上的页面。 */
const REPORT_LAYOUT_RE = /(^\s*(?:[-*•]\s*)?|[，,；;：:]\s*)(?:结尾|开头|末尾|文末|文首)[^，,。；;]*/gu;
/** 清单条目、出处行、单独一行文件名本身只是在列东西。 */
const LISTING_LINE_RE = /^\s*(?:[-*•]|\d+[.)、）]|（\d+）|【)|^\s*\S+\.[A-Za-z]{2,4}\s*$/u;
/** 清单的引言只在交代手上有什么时不算要求；带这些词就还要看。 */
const REQUEST_WORD_RE = /请|需|要|应|让|把|给|为|对|向|支持|\b(?:please|should|must|need)/iu;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 这句话可能要改动或新建清单里的文件。 */
function touchesListedFiles(sentence: string, isListingLine: boolean, names: RegExp): boolean {
  if (BULK_CHANGE_RE.test(sentence) || REDO_RE.test(sentence)) return true;
  const rest = sentence.replace(NEW_COUNT_RE, ' ').replace(/(?:输出|生成的|交付的)文件/gu, ' ');
  const pointsAtThem = names.test(rest) || new RegExp(DEFINITE_PAGES, 'iu').test(rest);
  if (CHANGE_RE.test(rest.replace(REPORT_LAYOUT_RE, '$1')) && (pointsAtThem || PAGES_RE.test(rest))) return true;
  return !isListingLine && pointsAtThem && !READS_RE.test(rest) && !PRODUCE_RE.test(rest);
}

/** 请求里写在产出动词后面、或挂在「生成这些：」清单下的文件名。 */
function namedOutputs(lines: readonly string[]): { names: string[]; fromProduceList: boolean } {
  const names: string[] = [];
  let fromProduceList = false;
  let underProduceHeading = false;
  for (const line of lines) {
    for (const sentence of line.split(SENTENCE_SPLIT_RE)) {
      for (const match of sentence.matchAll(FILE_NAME_RE)) {
        if (underProduceHeading) fromProduceList = true;
        if (underProduceHeading || PRODUCE_RE.test(sentence.slice(0, match.index + match[0].length))
          || CONDENSED_INTO_RE.test(sentence.slice(0, match.index))) names.push(match[0]);
      }
    }
    if (/[：:]\s*$/u.test(line)) {
      const heading = line.split(SENTENCE_SPLIT_RE).filter((part) => part.trim()).pop() ?? '';
      underProduceHeading = PRODUCE_RE.test(heading) && !heading.match(FILE_NAME_RE);
    }
  }
  return { names, fromProduceList };
}

/**
 * missing 里哪些只是读取输入。同时满足才算：请求要把材料归纳成另一个点名的产出（写在产出动词后面），
 * 或把新产出另列一张清单；每个点名产出都有着落（本轮写出，或自己仍记欠交），本轮确实写出了别的文件，该文件早于本轮就在盘上
 * 且非空，请求里指着它说的话都只是读取或保护。
 */
export function findReadOnlyListedInputs(input: {
  request: string;
  missing: readonly string[];
  produced: readonly string[];
  isUntouchedExistingFile: (name: string) => boolean;
}): Set<string> {
  const none = new Set<string>();
  const existing = input.missing.filter(input.isUntouchedExistingFile);
  if (existing.length === 0 || input.produced.length === 0) return none;
  const lines = input.request.replace(NEGATED_RE, ' ').replace(QUOTED_RE, (quoted) => (quoted.match(FILE_NAME_RE) ? quoted : ' ')).split('\n');
  const names = new RegExp(existing.map((name) => escapeRegExp(basename(name))).join('|'), 'iu');
  const filled = lines.filter((line) => line.trim());
  const introducesList = (index: number) => /[：:]\s*$/u.test(filled[index])
    && LISTING_LINE_RE.test(filled[index + 1] ?? '') && !REQUEST_WORD_RE.test(filled[index]);
  if (filled.some((line, index) => line.split(SENTENCE_SPLIT_RE)
    .some((sentence) => touchesListedFiles(sentence, LISTING_LINE_RE.test(line) || introducesList(index), names)))) return none;
  const { names: outputs, fromProduceList } = namedOutputs(lines);
  if (!fromProduceList && !filled.some((line) => CONDENSE_RE.test(line))) return none;
  const endsWithName = (token: string, name: string) => token.normalize('NFC').endsWith(basename(name).normalize('NFC'));
  const inputs = new Set(existing.filter((name) => !outputs.some((output) => endsWithName(output, name))));
  const separate = outputs.filter((output) => !existing.some((name) => endsWithName(output, name)));
  const accounted = [...input.produced, ...input.missing.filter((name) => !inputs.has(name))];
  if (separate.length === 0 || !separate.every((output) => accounted.some((name) => endsWithName(output, name)))) return none;
  return inputs;
}
