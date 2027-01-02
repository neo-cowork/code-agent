// Chinese needs no space between the wording and a file name, so the parser takes 读取季度销售.xlsx for one long name.
// What the task knows comes first, whatever the words are. A name that ends with an output of the task means that output:
// 出一份区域汇总.xlsx. Once the task saved what it had to, a name that ends with a file of the project means that file:
// 瞅瞅季度销售.xlsx. Words we do not know never make a file missing. Only words that clearly ask for another file do:
// 生成华东季度销售.xlsx, or 华东汇总.xlsx next to 汇总.xlsx in one request.
// Wording decides alone where the task knows nothing: which name a missing file has, and which old files are to change.
import { analyzeRequestedOutputs } from './requestedOutputParser';

type Analysis = ReturnType<typeof analyzeRequestedOutputs>;

interface KnownFiles {
  /** The task lists it as an output, or a task of this request saved it. */
  isOutput: (file: string) => boolean;
  /** Any of the above, a listed input, or a file that is older than the request. */
  isKnown: (file: string) => boolean;
  /** The task saved what it had to: a file and everything on its list, or nothing when the list says read-only. */
  hasDelivered: boolean;
}

const SAVE_WORD = '存|写|放[到在进入]|输出|导出|生成|制作|创建|新建|交付|产出|命名|叫|整理出|拆出|做(?=[成出一个]|\\s*$)|(?<!完)成(?!都)|(?<![因以认])为';
const EDIT_WORD = '更新|修改|编辑|覆盖|替换|改|加|删|去掉|补|填|插入|标|调整|排序';
const EDITS_RE = new RegExp(EDIT_WORD, 'u');
/** 不要改动, 别覆盖: the opposite of a change. */
const NO_EDIT = '(?:不要|不能|不得|不可|不用|无需|请勿|不|别|勿)(?:再|去)?(?:改动|更改|动|碰|' + EDIT_WORD + ')';
const NO_EDITS_RE = new RegExp(`${NO_EDIT}|\\b(?:do\\s+not|don['’]t|never|without)\\s+(?:chang|edit|modif|touch|overwrit|updat|alter|delet|replac)\\w*`, 'giu');
const SOURCE = '附件|数据源|来源|[源原](?:始)?(?:文件|数据|表)';
const CHANGES_RE = new RegExp(`${SAVE_WORD}|更新|修改|编辑|覆盖|替换`, 'u');
/** 结果存为, 汇总成, 生成一份: the file to save comes next. */
const SAVE_END_RE = new RegExp(`(?:${SAVE_WORD}|(?:结果|最终)的?(?:文件|版本?)?(?:是|在|[:：])|文件名(?:必须|统一|[要得就请用]|应该?)*|给我|[需还只想]要|要(?=一[份个张]))(?:到|至|进|入|在|成|为|作|名|是|给我|附件|一[份个张]|个|新的?|文件|表格|工作簿|[:：]|\\s)*$`, 'u');
const AFTER_READ = '(?:一下|下|了|我的|这[份个张]|那[份个张]|文件|表格?|工作簿|数据|里的|中的|的|[“"「『《]|\\s)*$';
/** 源文件：, 数据在, 我上传了, 不要改动: says so by itself, whatever else the clause asks for. */
const SOURCE_END_RE = new RegExp(`(?:(?:${SOURCE})(?:在|是|为|叫|[:：])|(?:数据|内容)在|这[份个张]?(?:文件|表格?)?是|(?:来|取|源)自|(?:上传|发|给)[你我]?[了过的]|^\\s*输入(?:文件)?(?:是|为|[:：])?|(?<![要需应还])有(?:一?[个份张])?(?:文件|表格?|工作簿)?叫?|${NO_EDIT})${AFTER_READ}`, 'u');
const READ_END_RE = new RegExp(`(?:${SOURCE}|读取?|打开|查看|看|浏览|根据|基于|依据|参考|使用|利用|(?<![费信备])用|加载|导入|扫描|依照|按照?|知道|了解|保留|[把将对从拿取给在])${AFTER_READ}`, 'u');
/** 更新, 把合计加到: an existing file is to change. */
const EDIT_END_RE = new RegExp(`(?:更新|修改|编辑|覆盖|替换|改|写入|输入|(?:加|填|补|插|合并|复制|粘贴)[到进入])${AFTER_READ}`, 'u');
/** Also words that file names start with, such as 汇总季度销售.xlsx. */
const WORK_ON_END_RE = new RegExp(`(?:汇总|统计|分析|计算|合并|整理|对比|比较|处理|检查|核对)${AFTER_READ}`, 'u');
const READ_ONLY_END_RE = /读取(?:一下|下|了)?$/u;
const JOINED = '(?:、|和|与|及|以及|跟|还有)';
const JOINED_ONLY_RE = new RegExp(`^${JOINED}$`, 'u');
/** "A.xlsx和": what stands in front of the whole list decides about its last file as well. One dot per name keeps it fast.
 *  In 生成region-summary.xlsx和 only the Latin part is the name. */
const LIST_BEFORE_RE = new RegExp(`(?:(?:[\\w-]+|[^\\s，。；、.]*\\p{Script=Han})\\.[A-Za-z]{2,5}["”」』》]?\\s*${JOINED}\\s*["“「『《]?)+$`, 'u');
/** 生成华东, 一份华东, "a.xlsx和华东": what stands last here is the start of a longer name. 生成的, 一份最新的 are not. */
const NAME_START_RE = new RegExp(`(?:生成|制作|创建|新建|导出|输出|[存名]为|一[份个张]|\\.[A-Za-z]{2,5}["”」』》]?\\s*${JOINED})\\s*((?![的了完好后])[^\\s，,。；;]+)(?<!的)$`, 'u');
/** “华东汇总.xlsx”, 文件名是华东汇总.xlsx: the user marks where the name starts, so nothing in it is wording. */
const QUOTED_START_RE = /[“"「『《`]([^\s，,。；;“”"「」『』《》`]+)$/u;
const QUOTE_END_RE = /^["”」』》`]/u;
const TOLD_START_RE = /文件名(?:必须|统一|[要得就请用]|应该?)*(?:是|为|叫|[:：])\s*([^\s，,。；;“”"「」『』《》`]+)$/u;
/** “按区域出一份汇总.xlsx” quotes a whole wish, not a name. */
const WISH_RE = new RegExp(`(?:一|[出弄搞做来])[份个张]|(?:${SAVE_WORD})(?:到|成|为|[:：])?$`, 'u');
/** Far more than the words of one clause or a file name can have. Keeps a long request fast. */
export const NEAR = 300;
const CLAUSE_END_RE = /[，,。；;！!？?\n]|\.\s/u;

/** 不要另存为, 别生成. */
const NO_SAVE_RE = new RegExp(`(?:不要|不用|不必|无需|别|勿|禁止)(?:再|去)?[另保直接]*(?:${SAVE_WORD})`, 'u');

const lastClause = (text: string) => text.slice(-NEAR).replace(LIST_BEFORE_RE, '').split(CLAUSE_END_RE).at(-1) ?? '';

/** What the words in front of a file name say about the file. */
function roleAfter(before: string): 'save' | 'edit' | 'read' | undefined {
  const clause = lastClause(before);
  if (SOURCE_END_RE.test(clause)) return 'read';
  if (SAVE_END_RE.test(clause)) return 'save';
  // 给我一份 汇总季度销售.xlsx, 另存为 更新季度销售.xlsx: the verb belongs to the name of the file to save.
  if ([EDIT_END_RE, WORK_ON_END_RE].some((verb) => verb.test(clause) && SAVE_END_RE.test(clause.replace(verb, '')))) return undefined;
  if (EDIT_END_RE.test(clause)) return 'edit';
  if (CHANGES_RE.test(clause)) return undefined;
  if (READ_END_RE.test(clause)) return 'read';
  return WORK_ON_END_RE.test(clause) && !CHANGES_RE.test(before) && !/[:：]/u.test(clause) ? 'read' : undefined;
}

/** 把 X 加一行合计: nothing else is asked for, so the change belongs in X itself. 更新 in 更新记录.xlsx is only a name. */
function isEditedInPlace({ targetFiles, excludedFiles }: Analysis, file: string, after: string): boolean {
  const names = [...targetFiles, ...excludedFiles].sort((a, b) => b.length - a.length);
  return [...targetFiles].every((name) => name.endsWith(file))
    && EDITS_RE.test(names.reduce((text, name) => text.replaceAll(name, ' '), after.replace(NO_EDITS_RE, '')));
}

/**
 * The request with a space around file names that stand right behind their wording, and the files it asks for.
 * The parser may read the separated text differently, so `targets` keeps every file that it took for an output before.
 */
export function separateFileNames(userRequest: string, { isOutput, isKnown, hasDelivered }: KnownFiles): { request: string; targets: string[] } {
  // The parser finds no file at all in 保存到./汇总.xlsx.
  const request = userRequest.replace(/(?<=\p{Script=Han})(?=\.\/)/gu, ' ');
  const analysis = analyzeRequestedOutputs(request);
  const { targetFiles, excludedFiles } = analysis;
  if (!/\p{Script=Han}/u.test(request)) return { request, targets: [...targetFiles] };
  const targets = new Set(targetFiles);
  let text = request;
  for (const written of new Set([...targetFiles, ...excludedFiles])) {
    const at = text.indexOf(written);
    if (at < 0 || isKnown(written)) continue;
    const before = text.slice(0, at);
    const after = text.slice(at + written.length);
    const longest = (written.includes('/') ? written.indexOf('/') : written.lastIndexOf('.')) - 1;
    const lengths = Array.from({ length: Math.max(longest, 0) }, (_, index) => index + 1).slice(-NEAR);
    /** The known file at the end is the one the user means. */
    const isMeant = (length: number): boolean => {
      const [wording, file] = [written.slice(0, length), written.slice(length)];
      const words = (before + wording).slice(-NEAR);
      const marked = (QUOTE_END_RE.test(after) ? QUOTED_START_RE : TOLD_START_RE).exec(words)?.[1];
      if (marked !== undefined && !WISH_RE.test(marked)) return false;
      const nameStart = SAVE_END_RE.test(words) ? undefined : NAME_START_RE.exec(words)?.[1];
      // 汇总.xlsx和华东汇总.xlsx are two files. With 华东汇总.xlsx alone, the file on the task's list is the one meant.
      if (isOutput(file)) return nameStart === undefined || !request.replaceAll(nameStart + file, ' ').includes(file);
      if (!/^\p{Script=Han}/u.test(written) || roleAfter(before) === 'save') return false;
      const role = roleAfter(before + wording);
      if (JOINED_ONLY_RE.test(wording) || role === 'edit') return true;
      if (role === 'read') return !isEditedInPlace(analysis, file, after);
      return hasDelivered && role === undefined && nameStart === undefined && !CHANGES_RE.test(lastClause(words));
    };
    // a.csv is no part of data.csv.
    const known = lengths.find((end) => !/^[\w-]{2}/.test(written.slice(end - 1)) && isKnown(written.slice(end)));
    const meant = known !== undefined && isMeant(known) ? known : undefined;
    // 另存为 结果汇总.xlsx: with a space in front, this is the whole name. A file that is not there yet cannot be an
    // input, although the parser takes 不要改动它，保存到 X for one.
    if (meant === undefined && roleAfter(before) === 'save') {
      if (!NO_SAVE_RE.test(lastClause(before))) targets.add(written);
      continue;
    }
    if (meant === undefined && !/^\p{Script=Han}/u.test(written)) continue;
    // A name that is not known yet begins behind wording that no file name starts with: 结果存为, 读取.
    const length = meant
      ?? lengths.findLast((end) => roleAfter(written.slice(0, end)) === 'save' && roleAfter(before + written.slice(0, end)) === 'save')
      ?? lengths.find((end) => JOINED_ONLY_RE.test(written.slice(0, end)) && LIST_BEFORE_RE.test((before + written.slice(0, end)).slice(-NEAR)) && roleAfter(before + written.slice(0, end)) !== 'read')
      ?? lengths.findLast((end) => READ_ONLY_END_RE.test(written.slice(0, end)) && !isEditedInPlace(analysis, written.slice(end), after));
    if (length === undefined) continue;
    const [wording, file] = [written.slice(0, length), written.slice(length)];
    const role = roleAfter(before + wording);
    const wasTarget = targets.delete(written);
    // The same for 再保存到X without a space.
    const isAskedFor = wasTarget ? isOutput(file) || role === 'save' || role === 'edit' || (role === undefined && !isKnown(file)) : role === 'save' && !isKnown(file);
    if (isAskedFor && !NO_SAVE_RE.test(lastClause(before + wording))) targets.add(file);
    // 把 X 加一行合计，另外生成 Y: the caller decides about files of the project, see isMaterialFor.
    if (wasTarget && role !== 'save' && isKnown(file) && !isOutput(file)) targets.add(file);
    text = `${before}${wording} ${file} ${after}`;
  }
  return { request: text, targets: [...targets] };
}

/** Every mention of the file asks to read it: 用 季度销售.xlsx 做一份汇总. 华东季度销售.xlsx does not mention it. */
export function isOnlyRead(request: string, file: string, analysis: Analysis): boolean {
  const mentions: number[] = [];
  for (let at = request.indexOf(file); at >= 0; at = request.indexOf(file, at + file.length)) {
    if (!/[\p{L}\p{N}]$/u.test(request.slice(Math.max(0, at - 2), at))) mentions.push(at);
  }
  return mentions.length > 0 && mentions.every((at) => roleAfter(request.slice(0, at)) === 'read')
    && !isEditedInPlace(analysis, file, request.slice(mentions[0] + file.length));
}

const ENGLISH_EDIT = '\\b(?:updat|edit|modif|chang|append|insert|remov|delet|replac|overwrit|correct|fix|renam|fill|extend)\\w*|\\badd(?:s|ed|ing)?\\b(?!(?:\\s+\\w+)?\\s+up\\b)';
/** A change to the file itself. 按区域加总 is none. */
const CHANGE_RE = new RegExp(`更新|修改|编辑|覆盖|替换|改|(?<![增累])加(?!总|起来|和)|删|去掉|补|填|插入|${ENGLISH_EDIT}`, 'iu');
/** Could be a change, or a step on the way to the other file. */
const MAYBE_CHANGE_RE = /排序|调整|标[注记红黄]|需要|应该|\b(?:sort|format|highlight|clean)\w*|\b(?:needs?|should|must)\b/iu;
/** "The product sales per store" saves nothing. */
const ENGLISH_SAVE_RE = /\b(?:sav|writ|creat|mak|produc(?!ts?\b)|generat|export|(?<!\b(?:per|by|each|every|the|a|which|of)\s+)stor(?!es\b)|put|output|deliver)\w*\b/iu;
const ENGLISH_SOURCE_END_RE = /\b(?:(?:from|of|with|using|based\s+on)|(?:do\s+not|don['’]t|never|without)\s+(?:chang|edit|modif|touch|overwrit|updat|alter|delet|replac)\w*)\s+(?:(?:the|my|our)\s+)?$/iu;
/** X不要动, X是原始数据, "X stays unchanged": says about X that it is kept as it is. */
const KEPT_AFTER_RE = new RegExp(`^[\\s"”」』》]*(?:(?:文件|表格?)?(?:请|也|里的?|中的?|都|本身|必须)*(?:${NO_EDIT}(?:它|了|的)?(?=\\s*(?:[，,。；;、！!]|$))|(?:保持|维持)(?:不变|原样|原状)|不变|(?:[只仅]?(?:是|作为?|当作?)|[仅只]?供)(?:一[份个张])?(?:${SOURCE}|参考|输入))|(?:(?:must|should|has\\s+to|is\\s+to)\\s+)?(?:stays?|remains?|keeps?)\\b|(?:is|are)\\s+(?:only\\s+|just\\s+)?(?:the|my|our|a)\\s+(?:source|input|reference|original))`, 'iu');
/** 帮我做个汇总：, what follows is the material. */
const WORK_COLON_END_RE = /(?:汇总|统计|分析|合并|整理|对比|比较|总结|报告|报表)\s*[:：]\s*$/u;
const CREATE_END_RE = /(?:生成|制作|创建|新建|输出|导出|给我|做[成出个]?)(?:一[份个张])?\s*$/u;
/** 加一行合计，另存为, "save it as": the changed content goes to the other file. */
const STORE_ELSEWHERE_RE = /(?:[另保转]?存|写)(?:为|成|到|进|入)|\b(?:sav|stor|writ|export|put)\w*\s+(?:it|them|this|that|(?:the\s+)?(?:results?|output|new\s+version))\b/iu;
/** 另外生成, "also create": a wish of its own, so a change named before it is meant for the first file. */
const OWN_WISH_RE = /另外|同时|此外|顺便|还要|再单独|\b(?:also|additionally|in\s+addition|as\s+well|separately|another)\b/iu;
/** 不要动，只更新数字: kept apart from this. */
const ONLY_CHANGE_RE = new RegExp(`(?:只|仅|但)[^，,。；;]*(?:${CHANGE_RE.source})`, 'iu');
/** 瞅瞅 A，B 给我就行: a comma can end a clause, and B starts one of its own. 更新 A，B is a list. */
const COMMA_ONLY_RE = /^[\s，,；;"“”「」『』《》]*[，,；;][\s，,；;"“”「」『』《》]*$/u;
const OWN_CLAUSE_RE = /^\s*(?:(?![的里中到成为至并后也]|然后|之后|再告诉)\p{Script=Han}|(?:should|must|is|are|has|have|needs?|will|goes|gets|shows|contains|belongs)\b)/iu;
/** 把 A，B 改一下, A，B 都要更新: what stands behind counts for both. */
const VERB_BEHIND_RE = /^\s*$|[把将给对]\s*$/u;
const BOTH_RE = /^\s*(?:都|全|均|两|一起|(?:\w+\s+)?(?:both|all|each)\b)/iu;
/** 需要的文件：A，B */
export const NEEDED_FILES = '要(?:更新|修改|编辑|改动?|生成|导出|输出|交付|保存)?的(?:文件|表格?)[是为:：]';
const NEEDED_END_RE = new RegExp(`${NEEDED_FILES}\\s*$`, 'u');
const SEPARATORS_ONLY_RE = new RegExp(`^(?:[\\s，,、;；&"“”「」『』《》]|\\band\\b|${JOINED})*$`, 'iu');

function fileLists(request: string, file: string, others: readonly string[], analysis: Analysis) {
  const names = [...new Set([...analysis.allFiles, ...others, file])].sort((a, b) => b.length - a.length);
  const mentions: Array<{ name: string; start: number; end: number }> = [];
  for (let at = 0; at < request.length; at += 1) {
    const name = names.find((candidate) => request.startsWith(candidate, at));
    if (!name) continue;
    mentions.push({ name, start: at, end: at + name.length });
    at += name.length - 1;
  }
  const gapBehind = (index: number) => (index >= 0 && index + 1 < mentions.length ? request.slice(mentions[index].end, mentions[index + 1].start) : '.');
  /** First and last file of the list around this one. */
  const listAround = (index: number, isJoined: (gap: string) => boolean) => {
    let [first, last] = [index, index];
    while (isJoined(gapBehind(first - 1))) first -= 1;
    while (isJoined(gapBehind(last))) last += 1;
    return [first, last] as const;
  };
  return { mentions, listAround };
}

/** Apply the same edit instruction to every member of a joined list. */
export function asksToRewrite(request: string, file: string, others: readonly string[], analysis: Analysis): boolean {
  const { mentions, listAround } = fileLists(request, file, others, analysis);
  return mentions.some(({ name }, index) => {
    if (name !== file) return false;
    const [first, last] = listAround(index, gap => SEPARATORS_ONLY_RE.test(gap));
    const before = request.slice(0, mentions[first].start);
    const after = request.slice(mentions[last].end, mentions[last + 1]?.start);
    return isEditedInPlace(analysis, file, after) || asksToWrite(before, after);
  });
}

/**
 * No mention of a file from the project asks to save or change it, and the request names other files to save:
 * 季度销售.xlsx按区域汇总，另存为 region-summary.xlsx. Where the wording is unclear, the answer is no.
 */
export function isMaterialFor(request: string, file: string, others: readonly string[], analysis: Analysis): boolean {
  if (others.length === 0) return false;
  const { mentions, listAround } = fileLists(request, file, others, analysis);
  const isTight = (gap: string) => SEPARATORS_ONLY_RE.test(gap) && !COMMA_ONLY_RE.test(gap);
  const hasOther = (first: number, last: number) => mentions.slice(first, last + 1).some((mention) => others.includes(mention.name));
  return mentions.some(({ name }) => name === file) && mentions.every(({ name }, index) => {
    if (name !== file) return true;
    const after = request.slice(mentions[index].end, mentions[index + 1]?.start);
    if (KEPT_AFTER_RE.test(after) && !ONLY_CHANGE_RE.test(after)) return true;
    // "a.xlsx, b.xlsx": the words around the whole list count for each file in it.
    let [first, last] = listAround(index, (gap) => SEPARATORS_ONLY_RE.test(gap));
    if (hasOther(first, last)) {
      const words = request.slice(0, mentions[first].start);
      const then = request.slice(mentions[last].end, mentions[last + 1]?.start).split(CLAUSE_END_RE)[0].replace(/^["”」』》]/u, '');
      const isShared = hasOther(...listAround(index, isTight)) || BOTH_RE.test(then) || VERB_BEHIND_RE.test(lastClause(words));
      if (isShared || !OWN_CLAUSE_RE.test(then)) return !asksToWrite(words, '') && !NEEDED_END_RE.test(words) && !(isShared && (CHANGE_RE.test(then) || CHANGES_RE.test(then)));
      const [lastStart] = listAround(last, isTight);
      [first, last] = index < lastStart ? [first, lastStart - 1] : [lastStart, last];
    }
    const before = request.slice(0, mentions[first].start);
    const behind = request.slice(mentions[last].end, mentions[last + 1]?.start);
    // 生成 X 的汇总: the summary is to be saved, not X.
    return !asksToWrite(/^\s*的/u.test(behind) ? before.replace(CREATE_END_RE, '') : before, behind);
  });
}

/** What stands in front of a file, or behind it up to the next file, asks to save or change it. */
function asksToWrite(before: string, behind: string): boolean {
  const words = lastClause(before);
  const clause = words.replace(NO_EDITS_RE, '');
  const role = roleAfter(before);
  if (role === 'save' || role === 'edit' || CHANGE_RE.test(clause)) return true;
  // 生成目录后读取 X, "a summary of X": the verb has another object.
  const isSource = role === 'read' || READ_END_RE.test(clause) || WORK_COLON_END_RE.test(clause) || ENGLISH_SOURCE_END_RE.test(words);
  if (!isSource && (CHANGES_RE.test(clause) || ENGLISH_SAVE_RE.test(clause))) return true;
  const after = behind.replace(NO_EDITS_RE, '');
  const isOwnWish = OWN_WISH_RE.test(after);
  if (isOwnWish && (CHANGE_RE.test(after) || MAYBE_CHANGE_RE.test(after))) return true;
  return role !== 'read' && CHANGE_RE.test(after) && !STORE_ELSEWHERE_RE.test(after);
}

/** 把 X 加一行合计，另外生成 Y: X is to change as well, although the parser takes it for an input. */
export function isChangedAsWell(request: string, file: string): boolean {
  const at = request.indexOf(file);
  if (at < 0 || !/[把将给在]\s*$/u.test(request.slice(Math.max(0, at - 4), at))) return false;
  const after = request.slice(at + file.length);
  const wish = OWN_WISH_RE.exec(after);
  const own = after.slice(0, wish?.index).replace(NO_EDITS_RE, '');
  return Boolean(wish) && CHANGE_RE.test(own) && !/\.[A-Za-z]{2,5}/u.test(own);
}

/** Documents and data the parser does not know. Code is left out: Node.js is no file. */
const OTHER_FORMAT_RE = /[^\s，,。；;：:！!？?、“”"'`「」『』《》()（）]{1,300}?\.(?:csv|tsv|json|md|txt|xml|xls|doc|ppt|rtf)(?![\w/-]|\.\w)/giu;
const LINK_RE = /\b[a-z]+:\/\/[^\s，。；、]+/giu;
const ENGLISH_READ_END_RE = /\b(?:read|open|load|import|see|use|check|from|in|of|using|with|like|on)\s+(?:(?:the|my|our|your)\s+)?(?:file\s+)?$/iu;
const REFUSED_END_RE = /(?:\b(?:not|never|without)\b|n['’]t\b)[^.,;!?\n]*$/iu;
/** 存成 X 或 Y: one of them is enough. */
const EITHER_BEFORE_RE = /(?:或者?是?|还是|\bor\b)\s*(?:as\s+)?$/iu;
const EITHER_AFTER_RE = /^\s*(?:或|还是|\bor\b)/iu;

/** 另存为明细.csv: files to save in a format the parser does not know. One that was there before, or is to be read, is none. */
export function filesOfOtherFormats(request: string, { isOutput, isKnown }: Pick<KnownFiles, 'isOutput' | 'isKnown'>): string[] {
  // a.xlsx和b.csv are two names.
  const text = request.replace(LINK_RE, ' ').replace(/(?<=\.[A-Za-z]{2,5})(?=\p{Script=Han})/gu, ' ');
  return [...text.matchAll(OTHER_FORMAT_RE)].flatMap((match) => {
    const [written, before, after] = [match[0], text.slice(0, match.index), text.slice(match.index + match[0].length)];
    const starts = Array.from({ length: (written.includes('/') ? written.indexOf('/') : written.lastIndexOf('.')) + 1 }, (_, at) => at);
    const known = starts.find((at) => (at === 0 || !/^[\w-]{2}/.test(written.slice(at - 1))) && isKnown(written.slice(at)));
    if (known !== undefined) return isOutput(written.slice(known)) ? [written.slice(known)] : [];
    const roles = starts.map((at) => roleAfter(before + written.slice(0, at)));
    const start = Math.max(roles.lastIndexOf('save'), /^(?:和|与|及|以及|跟|还有|或者?是?|还是)/u.exec(written)?.[0].length ?? 0);
    const wording = before + written.slice(0, start);
    const isToRead = roles[start] !== 'save' && (roles.includes('read') || ENGLISH_READ_END_RE.test(wording));
    const isRefused = NO_SAVE_RE.test(lastClause(wording)) || REFUSED_END_RE.test(wording);
    // Absolute paths are read by `analyzeWrittenPaths`.
    const isOutside = /^(?:[/~]|[A-Za-z]:)/.test(written.slice(start));
    return isToRead || isRefused || isOutside || EITHER_BEFORE_RE.test(wording) || EITHER_AFTER_RE.test(after) ? [] : [written.slice(start)];
  });
}
