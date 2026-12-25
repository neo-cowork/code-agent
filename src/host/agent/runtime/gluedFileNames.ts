// Chinese needs no space between the wording and a file name, so the parser takes 读取季度销售.xlsx for one long name.
// The name is separated from the words in front of it where it is known otherwise (listed, saved by a task, or in the
// project already), or where no file name starts with these words (存为, 读取). 华东季度销售.xlsx stays one name, because
// 华东 is no wording. So does 汇总季度销售.xlsx in 另存为 汇总季度销售.xlsx.
import { analyzeRequestedOutputs } from './requestedOutputParser';

interface KnownFiles {
  /** The task lists it as an output, or a task of this request saved it. */
  isOutput: (file: string) => boolean;
  /** Any of the above, a listed input, or a file that is older than the request. */
  isKnown: (file: string) => boolean;
}

const SAVE_WORD = '存|写|放[到在进入]|输出|导出|生成|制作|创建|新建|交付|产出|命名|叫|整理出|拆出|做(?=[成出一个])|(?<!完)成(?!都)|(?<![因以认])为';
const EDIT_WORD = '更新|修改|编辑|覆盖|替换|改|加|删|去掉|补|填|插入|标|调整|排序';
const EDITS_RE = new RegExp(EDIT_WORD, 'u');
/** 不要改动, 别覆盖: the opposite of a change. */
const NO_EDIT = '(?:不要|不能|不得|不可|不用|无需|请勿|不|别|勿)(?:再|去)?(?:改动|更改|修改|改|动|碰|编辑|覆盖|替换|更新|删除|删)';
const NO_EDITS_RE = new RegExp(NO_EDIT, 'gu');
const SOURCE = '附件|数据源|[源原](?:始)?(?:文件|数据|表)';
const CHANGES_RE = new RegExp(`${SAVE_WORD}|更新|修改|编辑|覆盖|替换`, 'u');
/** 结果存为, 汇总成, 生成一份: the file to save comes next. */
const SAVE_END_RE = new RegExp(`(?:${SAVE_WORD}|(?:结果|最终)的?(?:文件|版本?)?(?:是|在|[:：])|文件名|给我|[需还只]要|要(?=一[份个张]))(?:到|至|进|入|在|成|为|作|名|是|给我|附件|一[份个张]|个|新的?|文件|表格|工作簿|[:：]|\\s)*$`, 'u');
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
/** Far more than the words of one clause. Keeps the patterns fast on a long request. */
const NEAR = 300;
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
function isEditedInPlace({ targetFiles, excludedFiles }: ReturnType<typeof analyzeRequestedOutputs>, file: string, after: string): boolean {
  const names = [...targetFiles, ...excludedFiles].sort((a, b) => b.length - a.length);
  return [...targetFiles].every((name) => name.endsWith(file))
    && EDITS_RE.test(names.reduce((text, name) => text.replaceAll(name, ' '), after.replace(NO_EDITS_RE, '')));
}

/**
 * The request with a space around file names that stand right behind their wording, and the files it asks for.
 * The parser may read the separated text differently, so `targets` keeps every file that it took for an output before.
 */
export function separateFileNames(request: string, { isOutput, isKnown }: KnownFiles): { request: string; targets: string[] } {
  const analysis = analyzeRequestedOutputs(request);
  const { targetFiles, excludedFiles } = analysis;
  if (!/\p{Script=Han}/u.test(request)) return { request, targets: [...targetFiles] };
  const targets = new Set(targetFiles);
  let text = request;
  for (const written of new Set([...targetFiles, ...excludedFiles])) {
    const at = text.indexOf(written);
    if (at < 0 || !/^\p{Script=Han}/u.test(written) || isKnown(written)) continue;
    const before = text.slice(0, at);
    // 另存为 结果汇总.xlsx: with a space in front, this is the whole name.
    if (roleAfter(before) === 'save') continue;
    const after = text.slice(at + written.length);
    const longest = (written.includes('/') ? written.indexOf('/') : written.lastIndexOf('.')) - 1;
    const lengths = Array.from({ length: Math.max(longest, 0) }, (_, index) => index + 1);
    const fits = (length: number): boolean => {
      const [wording, file] = [written.slice(0, length), written.slice(length)];
      if (!isKnown(file)) return false;
      if (JOINED_ONLY_RE.test(wording)) return true;
      const role = roleAfter(before + wording);
      return isOutput(file) || role === 'edit' ? role !== undefined : role === 'read' && !isEditedInPlace(analysis, file, after);
    };
    // A name that is not known yet begins behind wording that no file name starts with: 结果存为, 读取.
    const length = lengths.find(fits)
      ?? lengths.findLast((end) => roleAfter(written.slice(0, end)) === 'save' && roleAfter(before + written.slice(0, end)) === 'save')
      ?? lengths.find((end) => JOINED_ONLY_RE.test(written.slice(0, end)) && LIST_BEFORE_RE.test((before + written.slice(0, end)).slice(-NEAR)) && roleAfter(before + written.slice(0, end)) === 'save')
      ?? lengths.findLast((end) => READ_ONLY_END_RE.test(written.slice(0, end)) && !isEditedInPlace(analysis, written.slice(end), after));
    if (length === undefined) continue;
    const [wording, file] = [written.slice(0, length), written.slice(length)];
    const role = roleAfter(before + wording);
    const wasTarget = targets.delete(written);
    // The parser takes 再保存到X for an input. A file that is not there yet cannot be one.
    const isAskedFor = wasTarget ? role === 'save' || role === 'edit' : role === 'save' && !isKnown(file);
    if (isAskedFor && !NO_SAVE_RE.test(lastClause(before + wording))) targets.add(file);
    text = `${before}${wording} ${file} ${after}`;
  }
  return { request: text, targets: [...targets] };
}

/** Every mention of the file asks to read it: 用 季度销售.xlsx 做一份汇总. 华东季度销售.xlsx does not mention it. */
export function isOnlyRead(request: string, file: string): boolean {
  const mentions: number[] = [];
  for (let at = request.indexOf(file); at >= 0; at = request.indexOf(file, at + file.length)) {
    if (!/[\p{L}\p{N}]$/u.test(request.slice(Math.max(0, at - 2), at))) mentions.push(at);
  }
  return mentions.length > 0 && mentions.every((at) => roleAfter(request.slice(0, at)) === 'read')
    && !isEditedInPlace(analyzeRequestedOutputs(request), file, request.slice(mentions[0] + file.length));
}
