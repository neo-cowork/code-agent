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

const SAVE_WORD = '存|写|放[到在进入]|输出|导出|生成|制作|创建|新建|交付|产出|命名|叫|做(?=[成一个])|(?<!完)成(?!都)|(?<![因以认])为';
const EDIT_WORD = '更新|修改|编辑|覆盖|替换|改|加|删|去掉|补|填|插入|标|调整|排序';
const EDITS_RE = new RegExp(EDIT_WORD, 'u');
const CHANGES_RE = new RegExp(`${SAVE_WORD}|更新|修改|编辑|覆盖|替换`, 'u');
/** 结果存为, 汇总成, 生成一份: the file to save comes next. */
const SAVE_END_RE = new RegExp(`(?:${SAVE_WORD})(?:到|至|进|入|在|成|为|作|名|给我|一[份个张]|个|新的?|文件|表格|工作簿|[:：]|\\s)*$`, 'u');
const AFTER_READ = '(?:一下|下|了|我的|这[份个张]|那[份个张]|文件|表格?|工作簿|数据|里的|中的|的|[“"「『《]|\\s)*$';
const READ_END_RE = new RegExp(`(?:读取?|打开|查看|看|浏览|根据|基于|依据|参考|使用|利用|(?<![费信备])用|加载|导入|扫描|依照|按照?|[把将对从拿取])${AFTER_READ}`, 'u');
/** Also words that file names start with, such as 汇总季度销售.xlsx. */
const WORK_ON_END_RE = new RegExp(`(?:汇总|统计|分析|计算|合并|整理|对比|比较|处理|检查|核对)${AFTER_READ}`, 'u');
const READ_ONLY_END_RE = /读取(?:一下|下|了)?$/u;
const JOINED = '(?:、|和|与|及|以及|跟|还有)';
const JOINED_ONLY_RE = new RegExp(`^${JOINED}$`, 'u');
/** "A.xlsx和": what stands in front of the whole list decides about its last file as well. */
const LIST_BEFORE_RE = new RegExp(`(?:[^\\s，。；、]+\\.[A-Za-z]{2,5}["”」』》]?\\s*${JOINED}\\s*["“「『《]?)+$`, 'u');
/** Far more than the words of one clause. Keeps the patterns fast on a long request. */
const NEAR = 300;
const CLAUSE_END_RE = /[，,。；;！!？?\n]|\.\s/u;

/** What the words in front of a file name say about the file. */
function roleAfter(before: string): 'save' | 'read' | undefined {
  const clause = before.slice(-NEAR).replace(LIST_BEFORE_RE, '').split(CLAUSE_END_RE).at(-1) ?? '';
  if (SAVE_END_RE.test(clause)) return 'save';
  if (CHANGES_RE.test(clause)) return undefined;
  if (READ_END_RE.test(clause)) return 'read';
  return WORK_ON_END_RE.test(clause) && !CHANGES_RE.test(before) && !/[:：]/u.test(clause) ? 'read' : undefined;
}

/** 把 X 加一行合计: nothing else is asked for, so the change belongs in X itself. */
function isEditedInPlace(targets: ReadonlySet<string> | readonly string[], file: string, after: string): boolean {
  return [...targets].every((target) => target.endsWith(file)) && EDITS_RE.test(after);
}

/** The request with a space around file names that stand right behind their wording. */
export function separateFileNames(request: string, { isOutput, isKnown }: KnownFiles): string {
  if (!/\p{Script=Han}/u.test(request)) return request;
  const { targetFiles, excludedFiles } = analyzeRequestedOutputs(request);
  let text = request;
  for (const written of new Set([...targetFiles, ...excludedFiles])) {
    const at = text.indexOf(written);
    if (at < 0 || !/^\p{Script=Han}/u.test(written) || isKnown(written)) continue;
    const before = text.slice(0, at);
    const after = text.slice(at + written.length);
    const longest = (written.includes('/') ? written.indexOf('/') : written.lastIndexOf('.')) - 1;
    const lengths = Array.from({ length: Math.max(longest, 0) }, (_, index) => index + 1);
    const fits = (length: number): boolean => {
      const [wording, file] = [written.slice(0, length), written.slice(length)];
      if (!isKnown(file)) return false;
      if (JOINED_ONLY_RE.test(wording)) return true;
      const role = roleAfter(before + wording);
      return isOutput(file) ? role !== undefined : role === 'read' && !isEditedInPlace(targetFiles, file, after);
    };
    // A name that is not known yet begins behind wording that no file name starts with: 结果存为, 读取.
    const length = lengths.find(fits)
      ?? lengths.findLast((end) => roleAfter(written.slice(0, end)) === 'save' && roleAfter(before + written.slice(0, end)) === 'save')
      ?? lengths.findLast((end) => READ_ONLY_END_RE.test(written.slice(0, end)) && roleAfter(before + written.slice(0, end)) === 'read'
        && !isEditedInPlace(targetFiles, written.slice(end), after));
    if (length === undefined) continue;
    text = `${before}${written.slice(0, length)} ${written.slice(length)} ${after}`;
  }
  return text;
}

/** Every mention of the file asks to read it: 用 季度销售.xlsx 做一份汇总. */
export function isOnlyRead(request: string, file: string): boolean {
  const parts = request.split(file);
  return parts.length > 1 && parts.slice(0, -1).every((_, index) => roleAfter(parts.slice(0, index + 1).join(file)) === 'read')
    && !isEditedInPlace(analyzeRequestedOutputs(request).targetFiles, file, parts.slice(1).join(' '));
}
