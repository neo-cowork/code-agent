// Paths the user wrote out in a request that `analyzeRequestedOutputs` leaves aside: files outside the project, and
// the folders the files are to be saved in. A slash alone does not make a folder: words ("and/or", 元/吨), dates and
// folders the user only reads from are left out. A folder described in words ("the reports folder") is not a path.
import { analyzeRequestedOutputs, EXACT_DELIVERABLE_NAME_RE, maskAndNormalizeRequest, NON_RELATIVE_PATH_RES, PATH_TOKEN_RE, QUOTED_SPAN_RE } from './requestedOutputParser';

interface WrittenFolder {
  /** "north/ and south/" are two places. Each has its possible spellings: a sentence may end right behind the path, and Chinese text runs into it. */
  places: string[][];
  /** The files the user wants there. Absent: every file of the request that is not given a folder of its own. */
  files?: string[];
  /** The files stand right with the folder, so another folder does not make up for this one. */
  isNamedWithFile: boolean;
  /** The wording also fits a folder to read from, and what it rather sounds like. */
  unclear?: 'to save' | 'to read';
}

interface WrittenPaths {
  /** `named`: the user asks to save exactly this file. Otherwise it may be one to read. */
  outsideOutputs: Array<{ path: string; named: boolean }>;
  folders: WrittenFolder[];
  /** Files in "save a.xlsx to reports/" and 把 a.xlsx 存到 reports/, which the parser reads as inputs. */
  savedToFolder: string[];
}

type Role = 'output' | 'none' | NonNullable<WrittenFolder['unclear']>;

const DATA_FILE_RE = /\.(?:csv|tsv|json|md|txt|xml|ya?ml|log|py|js|ts|xls|doc|ppt|parquet)$/iu;
const UNIT_RE = /^(?:[$€£¥]|USD|CNY|RMB|EUR|GBP|JPY|HKD|\p{Script=Han}?元|kg|t|pcs|units?|[件吨台人])\//iu;
const SHORTHAND_RE = /^(?:w|and|or)\/$/iu;
const PATH_START_RE = /^(?:[/~]|\.{1,2}\/|[A-Za-z]:)/u;

// Chinese written without spaces: 存到reports/里, 读取data/的表.
const GLUED_LEAD_RE = /^([^/]*(?:存|放|写|输出|导出|归档|复制|拷贝|移|读取?|汇总|统计|分析|合并|根据|基于|打开|用(?!户)|从|把|将|在|到|至|进|入|和|与|及))([^/]+\/.*)$/u;
const GLUED_TAIL_RE = /^(.*\/)((?:里|内|底下|下(?![半周月季一])|中(?![国文心期间])|文件夹|目录|的|另存|保存|生成|新建|创建|存|放).*)$/u;
const ASCII_THEN_CHINESE_RE = /^(\p{ASCII}+)(\P{ASCII}.*)$/u;

const FOLDER_WORD = '(?:sub)?folder|directory|子?文件夹|目录';
const FOLDER_WORD_AFTER_RE = new RegExp(`^\\s*(?:${FOLDER_WORD})`, 'iu');
const FOLDER_WORD_RE = new RegExp(FOLDER_WORD, 'iu');
const INSIDE_RE = new RegExp(`^["”」』'’\`]?\\s*(?:${FOLDER_WORD})?\\s*(?:里面?|中|下面?|内|底下)?`, 'iu');
const LOCATION_BEFORE_RE = new RegExp(
  `(?:\\b(?:in|into|to|under|inside|within|at|on)\\s+(?:(?:the|a|an|my|our|your|new|existing|this|project|path|called|named|${FOLDER_WORD})\\s+)*`
  + `|(?:在|到|至|进|入|往|于|存|放)\\s*(?:项目|工作区|当前|本地|这个|新的?|${FOLDER_WORD}|里|的)*\\s*`
  + `|(?:${FOLDER_WORD}|location|位置|路径)\\s*(?:is|:|：|为|是)\\s*|(?:output|target|destination|输出|保存|存放|目标)\\s*(?:${FOLDER_WORD}|location|位置|路径)\\s*)["“「『'‘\`]?\\s*$`,
  'iu',
);
const SAVE_VERB = '\\b(?:sav(?:e|ing)|put|plac(?:e|ing)|writ(?:e|ing)|export(?:ing)?|creat(?:e|ing)|mak(?:e|ing)|produc(?:e|ing)|generat(?:e|ing)|deliver|drop|keep|leave|move|copy|belongs?|goes'
  + '|store(?=\\s+(?:it|them|this|everything|the)\\b)|output(?=\\s*:|\\s+(?:to|in|into|it|them|the|folder|directory)\\b)|be\\s+\\p{L}+(?:ed|en|ut))\\b'
  + '|(?:[保另转]存|存放|转移|移动|(?<![库留现])存(?![货量款])|放|写|输出|导出|生成|制作|创建|新建|交付|归档|移|复制|拷贝|做成)(?!的)';
const READ_VERB = '\\b(?:read|open|load|us(?:e|ing)|from|based\\s+on|(?<!\\b(?:the|a|grand)\\s)total|sum|summari[sz](?:e|ing)|analy[sz](?:e|ing)|compar(?:e|ing)|merg(?:e|ing)|combin(?:e|ing)|process|check|review|inspect|look|scan|find|take|import|convert|source|input|count|calculate|compute)\\b'
  + '|读|打开|查看|汇总|统计|分析|计算|合并|整理|对比|比较|根据|基于|依据|参考|使用|利用|用(?![户途])|从|处理|检查|扫描|加载|导入|来自|找|源|原始';
// "The sales are saved in data/", 销售表放在 data/ 里: the same words tell where files already are.
const UNCLEAR_CUE = '\\b(?:of|for|with|about)\\b|(?<!\\bbe\\s)\\b(?:saved|stored|placed|kept|exported|written|created|generated|produced)\\b|(?:保存|存放|存|放|写)在';
const CUE_RE = new RegExp(`__REQFILE_(?<file>\\d+)__|(?<unclear>${UNCLEAR_CUE})|(?<save>${SAVE_VERB})|(?<read>${READ_VERB})`, 'giu');
const CUE_RE_ONCE = new RegExp(CUE_RE.source, 'iu');
const SAVE_EXACTLY_RE = new RegExp(`(?:${SAVE_VERB}|\\b(?:overwrite|replace|update)\\b|覆盖|更新|替换)\\s*(?:it|them|this|that|everything)?\\s*(?:(?:as|to|into|in|at)\\b|[到为成至进入在]){0,2}\\s*$`, 'iu');
const NEGATED_RE = /(?:不要|不能|不用|勿|别|禁止|\b(?:don't|not|never|without|except)\b)[^，,。.;；]*$/iu;
const FILE_LIST_COMMA_RE = /(__REQFILE_\d+__\s*)[,，](?=\s*(?:and|和|以及)?\s*__REQFILE_)/gu;
const FILE_LIST = '(?:(?:\\s|、|&|\\band\\b|和|与|及)*__REQFILE_\\d+__)+\\s*';
const FILE_LISTS_RE = new RegExp(FILE_LIST, 'giu');
const FILES_ONLY_RE = new RegExp(`^(?:\\s*the\\b)?${FILE_LIST}$`, 'iu');
const EVERY_FILE_RE = new RegExp(`\\b(?:them|all|everything|both|files)\\b|它们|都|全部|所有|(?:${FOLDER_WORD}|location|位置|路径)\\s*(?:is|:|：|为|是)?\\s*$`, 'iu');
/** "Put it in reports/ and also create b.pdf": the second file is not meant for the folder. */
const NEW_WISH_RE = /\b(?:also|creat|mak|produc|generat|export|writ)|生成|制作|创建|新建|导出|另外|还/iu;
const MOVE_RE = /\bmov(?:e|ing)\b|移/iu;
const OR_RE = /\bor\b|或/iu;
const TAKE_FILES_RE = new RegExp(`[把将]${FILE_LIST}$`, 'u');
// What may stand between the verb and the place: "save the results in", 导出结果到.
const OBJECT_RE = /^\s*(?:(?:it|them|this|that|everything|(?:the|all|your)\s+(?:results?|files?|reports?|workbooks?|summary|totals|output|spreadsheets?|copy))|它们?|(?:汇总|统计)?(?:结果|文件|表格?|报告))?\s*$/iu;
// Q1/Q2 两个工作表 goes on after the words. A folder name ends there.
const NAME_ENDS_RE = new RegExp(`^["”」』'’\`]?\\s*(?:$|[，,、)）]|里|下|内|中|并|然后|再|后|即可|${FOLDER_WORD}|(?:as|and|then|when|once|after)\\b)`, 'iu');
const CONNECTOR_ONLY_RE = /^["”」』'’`\s]*(?:and|or|和|与|及|以及|或|、|&)?(?:\s+(?:in|to|into|also))*["“「『'‘`\s]*$/iu;

interface MaskedFolder {
  paths: string[];
  isPath: boolean;
  /** Set by "save a.xlsx to reports/". */
  files?: string[];
}

function toFolder(raw: string): MaskedFolder | undefined {
  if (/^[./]?\/*$/.test(raw) || SHORTHAND_RE.test(raw) || DATA_FILE_RE.test(raw.replace(/[.,;:!?]+$/, ''))) return undefined;
  const paths = [...new Set([raw, raw.replace(/[.,;:!?]+$/, '')])];
  const isPath = PATH_START_RE.test(raw) || paths.some((path) => path.endsWith('/'));
  return !isPath && UNIT_RE.test(raw) ? undefined : { paths, isPath };
}

/** Replaces every path in the text by a token, so the wording around it can be read. */
function maskFolders(request: string): { files: string[]; masked: string; folders: MaskedFolder[]; outside: Map<string, string>; fileText: string } {
  const outside = new Map<string, string>();
  const folders: MaskedFolder[] = [];
  const token = (folder: MaskedFolder) => ` __FOLDER_${folders.push(folder) - 1}__ `;
  // Quotes keep a folder name with spaces together.
  let text = request.replace(QUOTED_SPAN_RE, (full) => {
    const inner = full.slice(1, -1).trim().replace(/\\/g, '/');
    const isFolder = /^[^,;:，。；：\n]+$/u.test(inner) && (PATH_START_RE.test(inner) || inner.endsWith('/')) && !EXACT_DELIVERABLE_NAME_RE.test(inner.split('/').at(-1) ?? '');
    const folder = isFolder ? toFolder(inner) : undefined;
    return folder ? token(folder) : full;
  });
  for (const { re, isLocalPath } of NON_RELATIVE_PATH_RES) {
    text = text.replace(re, (raw) => {
      if (!isLocalPath || !/[\\/]/.test(raw)) return ' ';
      const path = raw.replace(/[.,;:!?]+$/, '');
      const name = path.split(/[\\/]/).at(-1) ?? '';
      if (EXACT_DELIVERABLE_NAME_RE.test(name)) {
        // A relative stand-in lets the parser tell an output from an input.
        const standIn = `outside-${outside.size}/${name}`;
        outside.set(standIn, path);
        return standIn + raw.slice(path.length);
      }
      const folder = toFolder(raw);
      return (folder ? token(folder) : ' ') + raw.slice(path.length);
    });
  }
  const { maskedText, fileTokens } = maskAndNormalizeRequest(text);
  const masked = maskedText.replace(/\\/g, '/').replace(PATH_TOKEN_RE, (raw) => {
    if (!raw.includes('/')) return raw;
    const [, lead = '', body = raw] = GLUED_LEAD_RE.exec(raw) ?? [];
    const [, path = body, tail = ''] = GLUED_TAIL_RE.exec(body) ?? ASCII_THEN_CHINESE_RE.exec(body) ?? [];
    const folder = toFolder(path);
    if (!folder) return raw;
    // 报表2026/ may be one name, or a word in front of 2026/.
    if (lead) folder.paths.push(lead + path);
    return `${lead}${token(folder)}${path.slice(path.replace(/[.,;:!?]+$/, '').length)}${tail}`;
  });
  return { files: fileTokens, masked: masked.replace(FILE_LIST_COMMA_RE, '$1、'), folders, outside, fileText: text.replace(/__FOLDER_\d+__/g, ' ') };
}

export function analyzeWrittenPaths(request: string): WrittenPaths {
  if (!/[\\/]/.test(request)) return { outsideOutputs: [], folders: [], savedToFolder: [] };
  const { files, masked, folders, outside, fileText } = maskFolders(request);
  const { targetFiles } = analyzeRequestedOutputs(fileText);
  const isOutput = (id: string | undefined) => id !== undefined && targetFiles.includes(files[Number(id)]);
  const namesIn = (text: string, counts = isOutput) => [...text.matchAll(/__REQFILE_(\d+)__/g)].filter(([, id]) => counts(id)).map(([, id]) => files[Number(id)]);
  /** "a.xlsx and b.xlsx" next to each other belong together. "Create a.pdf and save b.xlsx" are two wishes. */
  const listsIn = (text: string) => [...text.matchAll(FILE_LISTS_RE)].map(([list]) => namesIn(list)).filter((names) => names.length > 0);

  /** A folder name may hold spaces: /home/me/Sales Reports. Longer spellings only widen where the file may be. */
  const spellings = ({ paths, isPath }: MaskedFolder, behind: string): string[] => {
    const words = /^(?: +[\p{L}\p{N}_-]+){1,3}/u.exec(behind)?.[0].trim().split(/ +/) ?? [];
    const longer = isPath && !paths[0].endsWith('/') ? words.map((_, index) => [paths[0], ...words.slice(0, index + 1)].join(' ')) : [];
    return [...paths, ...longer];
  };

  const roleOf = (folder: MaskedFolder, before: string, after: string): Role => {
    const inside = INSIDE_RE.exec(after)?.[0] ?? '';
    const rest = after.slice(inside.length);
    const place = LOCATION_BEFORE_RE.exec(before);
    const isPath = folder.isPath || FOLDER_WORD_AFTER_RE.test(after) || FOLDER_WORD_RE.test(place?.[0] ?? '');
    // Words such as "Q1/Q2" are a folder only where nothing else fits: right behind the file or the verb.
    const isNamed = isPath || (NAME_ENDS_RE.test(after) && !/[存放]\s*$/u.test(before));
    if (NEGATED_RE.test(before) || !isNamed) return 'none';
    const cues = [...before.matchAll(CUE_RE)];
    const cue = cues.at(-1);
    if (cue?.groups?.read) return 'none';
    // data/ 里的销售表 is something to read. reports/ 里的 region-summary.xlsx is the file to save.
    if (/^\s*的/u.test(rest)) return (isPath || inside.trim()) && isOutput(/^\s*的\s*__REQFILE_(\d+)__/u.exec(rest)?.[1]) ? 'output' : 'none';
    if (!cue) {
      const next = rest.replace(/^[\s，,]+/u, '').matchAll(CUE_RE).next().value;
      const placed = isPath ? place || /[里中下内]/u.test(inside) : place && /[里中下内]/u.test(inside);
      return placed && (next?.groups?.save || isOutput(next?.groups?.file)) ? 'output' : 'none';
    }
    if (!place) return 'none';
    const cueEnd = cue.index + cue[0].length;
    const isNextTo = OBJECT_RE.test(before.slice(cueEnd, Math.max(cueEnd, place.index)));
    // The verb in front of the nearest file names, or the nearest verb with its files in front of it.
    const verb = cues.findLast(({ groups }) => !groups?.file);
    const list = [verb && before.slice(verb.index + verb[0].length, place.index), before.slice(0, cue.index)]
      .find((text, index) => text !== undefined && (index === 0 ? Boolean(verb?.groups?.save) && FILES_ONLY_RE.test(text) : !cue.groups?.file && TAKE_FILES_RE.test(text)));
    if (list !== undefined) {
      folder.files = namesIn(list, () => true);
      return 'output';
    }
    if (cue.groups?.file && !isOutput(cue.groups.file)) return 'none';
    if (cue.groups?.unclear && isOutput(cues.at(-2)?.groups?.file) && /在$/u.test(cue[0])) return 'output';
    if (isNextTo && !cue.groups?.unclear) return 'output';
    // "Save the sales in data/ as region-summary.xlsx" also fits a folder to read from.
    if (!isPath) return 'none';
    return cue.groups?.save ? 'to save' : 'to read';
  };

  /** The files a folder is meant for: named with it, else earlier in the request, else later in the sentence. */
  const filesFor = (folder: MaskedFolder, before: string, since: string, after: string, earlier: string): Pick<WrittenFolder, 'files' | 'isNamedWithFile'> => {
    const near = folder.files ?? (CUE_RE_ONCE.test(before) ? listsIn(before).at(-1) ?? listsIn(since).at(-1) : undefined);
    // A file that is moved ends up in one of its folders only.
    if (near) return { files: near, isNamedWithFile: !MOVE_RE.test(before) };
    if (!CUE_RE_ONCE.test(before)) return { files: listsIn(after).at(0), isNamedWithFile: false };
    if (EVERY_FILE_RE.test(before)) return { isNamedWithFile: false };
    const sameWish = NEW_WISH_RE.exec(after);
    return { files: listsIn(sameWish ? after.slice(0, sameWish.index) : after).at(0) ?? listsIn(earlier).at(-1), isNamedWithFile: false };
  };

  const found: WrittenFolder[] = [];
  let earlier = '';
  for (const sentence of masked.split(/[。！？；!?;\n]+|\.(?=\s|$)/u)) {
    let previous: { end: number; folder?: WrittenFolder } = { end: 0 };
    const tokens = [...sentence.matchAll(/__FOLDER_(\d+)__/g)];
    tokens.forEach((match, index) => {
      const folder = folders[Number(match[1])];
      const end = match.index + match[0].length;
      const between = sentence.slice(previous.end, match.index).replace(/[（(][^()（）]*[)）]/gu, ' ');
      if (previous.folder && CONNECTOR_ONLY_RE.test(between)) {
        const { places } = previous.folder;
        if (OR_RE.test(between)) places[places.length - 1] = [...places[places.length - 1], ...folder.paths];
        else places.push(folder.paths);
        previous = { ...previous, end };
        return;
      }
      const before = between.slice(Math.max(...['，', ',', '(', '（'].map((mark) => between.lastIndexOf(mark))) + 1);
      const after = sentence.slice(end, tokens[index + 1]?.index);
      const role = roleOf(folder, before, after);
      const written = role === 'none' ? undefined : {
        places: [spellings(folder, sentence.slice(end))], unclear: role === 'output' ? undefined : role, ...filesFor(folder, before, between, after, earlier),
      };
      if (written) found.push(written);
      previous = { end, folder: written };
    });
    earlier += `${sentence} `;
  }
  const outsideOutputs = targetFiles.flatMap((name) => {
    const path = outside.get(name);
    const at = masked.indexOf(`__REQFILE_${files.indexOf(name)}__`);
    return path ? [{ path, named: SAVE_EXACTLY_RE.test(masked.slice(0, at)) }] : [];
  });
  return { outsideOutputs, folders: found, savedToFolder: folders.flatMap(({ files: saved }) => saved ?? []) };
}
