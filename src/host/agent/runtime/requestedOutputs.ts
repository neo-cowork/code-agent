import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import type { Message } from '../../../shared/contract';
import { collectToolArtifactsFromMetadata } from '../../../shared/contract/artifactBlob';
import { realpathSync, statSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import os from 'node:os';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { TURN_OUTCOME } from '../../../shared/constants/agent';
import { isReadOnlyArtifactTool, SCRIPT_EXTENSIONS } from '../../../shared/contract/artifactRoleRegistry';
import { SESSION_TASK_UNVERIFIED_REPORT_LEAD } from '../../../shared/i18n/sessionTaskClosingCopy';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';
import { runTouchedPathValues } from './deliverableDiskCheck';
import type { RuntimeContext } from './runtimeContext';

const DELIVERABLE_EXTENSIONS_SOURCE = 'mp4|mov|webm|png|jpe?g|svg|pptx|html?|pdf|docx|xlsx|zip';
const DELIVERABLE_NAME_CORE = `(?:\\.[\\\\/])?(?:[\\p{L}\\p{N}_-]+[\\\\/])*[\\p{L}\\p{N}_-]+\\.(?:${DELIVERABLE_EXTENSIONS_SOURCE})`;
const DELIVERABLE_NAME_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_./\\\\-])${DELIVERABLE_NAME_CORE}(?![\\p{L}\\p{N}_/\\\\-]|\\.[A-Za-z0-9_])`,
  'giu',
);
const EXACT_DELIVERABLE_NAME_RE = new RegExp(`^${DELIVERABLE_NAME_CORE}$`, 'iu');
const STRIP_NON_RELATIVE_PATH_TOKEN_BOUNDARY = String.raw`[^\s"'` + '`' + String.raw`<>()[\]{}，。；：！？、：「」『』【】《》（）“”‘’]`;
const STRIP_URL_RE = new RegExp(`[a-zA-Z][a-zA-Z0-9+.-]*:\\/\\/${STRIP_NON_RELATIVE_PATH_TOKEN_BOUNDARY}+`, 'g');
const STRIP_PROTOCOL_RELATIVE_RE = new RegExp(`(?<![\\p{L}\\p{N}_-])\\/\\/${STRIP_NON_RELATIVE_PATH_TOKEN_BOUNDARY}+`, 'gu');
const STRIP_HOST_PORT_RE = new RegExp(`[a-zA-Z][\\w.-]*:\\d+\\/${STRIP_NON_RELATIVE_PATH_TOKEN_BOUNDARY}*`, 'g');
const STRIP_WINDOWS_DRIVE_RE = new RegExp(`[A-Za-z]:[\\\\/]${STRIP_NON_RELATIVE_PATH_TOKEN_BOUNDARY}+`, 'g');
const STRIP_HOME_PATH_RE = new RegExp(`(?<![\\p{L}\\p{N}_.-])~[\\\\/]${STRIP_NON_RELATIVE_PATH_TOKEN_BOUNDARY}+`, 'gu');
const STRIP_ABS_POSIX_PATH_RE = new RegExp(`(?<![\\p{L}\\p{N}_./\\\\-])\\/${STRIP_NON_RELATIVE_PATH_TOKEN_BOUNDARY}+`, 'gu');
const STRIP_TRAVERSAL_PATH_RE = new RegExp(`(?:[\\p{L}\\p{N}_.-]+[\\\\/])*\\.\\.(?:[\\\\/]${STRIP_NON_RELATIVE_PATH_TOKEN_BOUNDARY}*)*`, 'gu');
const REVISION_REQUEST_RE = /改稿|修订|二稿|新版|另存|保留原|原件不变|原稿不变|不改原|不要改原|v2\b|revise|revision|keep\s+originals?|without\s+modifying\s+the\s+original/i;
const DELIVERABLE_PRODUCING_TOOLS: ReadonlySet<string> = new Set([
  'write', 'write_file', 'edit', 'edit_file', 'append', 'append_file', 'multiedit',
  'bash', 'notebookedit', 'notebook_edit',
  'ppt_generate', 'docx_generate', 'excel_generate', 'pdf_generate', 'chart_generate',
  'excelautomate', 'pdfautomate', 'docedit',
  'image_generate', 'qrcode_generate', 'mermaid_export', 'text_to_speech', 'image_process',
  'proposecanvasops', 'proposeslidesops', 'proposevideoops',
]);
const FAILED_WAKE_PROMPT_RE = /^后台任务 [^\n]* 已失败，结果摘要：/u;
const PROCESS_SCRIPT_EXTRA_EXTENSIONS: ReadonlySet<string> = new Set([
  '.swift', '.rb', '.go', '.rs', '.c', '.cc', '.cpp', '.h', '.java',
  '.ps1', '.bat', '.cmd', '.command', '.applescript', '.scpt', '.log',
]);
const PROCESS_DIRECTORY_SEGMENTS: ReadonlySet<string> = new Set([
  'inspection', 'inspections', 'frames', 'keyframes', 'renders', 'render',
  'preview', 'previews', 'check', 'checks', 'debug', 'scratch', 'tmp', 'temp',
  'slides_preview', 'theme-samples', 'contact-sheets', 'ocr', 'ocr-up',
]);
const PROCESS_BASENAME_RE = /^(?:outline\.md|slides\.json|prompts\.json|.*contact[-_]?sheet.*\.(?:png|jpe?g|webp))$/i;

export interface FindMissingRequestedOutputsOptions {
  /** 本轮请求起始时间戳（ms）；盘上文件未进 producedPaths 时必须 mtimeMs >= turnStartedAt 才可归属本轮。 */
  turnStartedAt?: number;
  /** 仅当本轮实际执行过真实产出动作（Bash/生成工具/已完成后台任务）时为 true。 */
  hasProducingAction?: boolean;
  /** 显式允许核对历史轮次已存在原件（如多轮改稿的 prior-turn originals）；绝不用于本轮新产物。 */
  allowPreexistingOnDisk?: boolean;
}

function safeRealpath(filePath: string): string | undefined {
  try {
    return realpathSync(filePath).normalize('NFC');
  } catch {
    return undefined;
  }
}

function isWithinDirectory(candidatePath: string, rootDir: string): boolean {
  const normalizedRoot = rootDir.normalize('NFC');
  const normalizedCandidate = candidatePath.normalize('NFC');
  return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}${sep}`);
}

/**
 * 提取请求文本中明确写出的、位于工作目录之外且真实存在的目标目录（如「输出到 /Users/.../记账/ 下」）。
 * 仅用于把显式外部目标目录拼成精确规范路径（resolve(externalDir, name)），
 * 绝不放宽工作目录内的跨子目录 basename 匹配（preview/absent.mp4 仍绝不能冒充根目录 absent.mp4）。
 */
function extractExplicitExternalRoots(request: string, resolvedRoot: string, realRoot: string | undefined): string[] {
  const cleaned = request
    .replace(STRIP_URL_RE, ' ')
    .replace(STRIP_PROTOCOL_RELATIVE_RE, ' ')
    .replace(STRIP_HOST_PORT_RE, ' ');
  const rawTokens = [
    ...(cleaned.match(STRIP_WINDOWS_DRIVE_RE) ?? []),
    ...(cleaned.match(STRIP_HOME_PATH_RE) ?? []),
    ...(cleaned.match(STRIP_ABS_POSIX_PATH_RE) ?? []),
  ];
  const dirs: string[] = [];
  const seen = new Set<string>();
  const tryAddDir = (dirPath: string) => {
    const resolvedDir = resolve(dirPath).normalize('NFC');
    if (seen.has(resolvedDir)) return;
    if (isWithinDirectory(resolvedDir, resolvedRoot)) return;
    const realDir = safeRealpath(resolvedDir);
    if (realRoot && realDir && isWithinDirectory(realDir, realRoot)) return;
    seen.add(resolvedDir);
    dirs.push(resolvedDir);
  };
  for (const raw of rawTokens) {
    const expanded = raw.startsWith('~/') || raw.startsWith('~\\')
      ? join(os.homedir(), raw.slice(2))
      : raw;
    const normalized = expanded.replace(/[\\/]+$/, '');
    if (!normalized) continue;
    try {
      const info = statSync(normalized);
      if (info.isDirectory()) {
        tryAddDir(normalized);
      } else if (info.isFile()) {
        tryAddDir(dirname(normalized));
      }
    } catch {
      // 忽略不存在的路径
    }
  }
  return dirs;
}

const QUOTED_SPAN_RE = /`([^`\n]+)`|"([^"\n]+)"|(?<![A-Za-z])'([^'\n]+)'(?![A-Za-z])|「([^」\n]+)」|『([^』\n]+)』|“([^”\n]+)”|‘([^’\n]+)’/g;
const NON_RELATIVE_PATH_RES: readonly { re: RegExp; isLocalPath: boolean }[] = [
  { re: STRIP_URL_RE, isLocalPath: false },
  { re: STRIP_PROTOCOL_RELATIVE_RE, isLocalPath: false },
  { re: STRIP_HOST_PORT_RE, isLocalPath: false },
  { re: STRIP_WINDOWS_DRIVE_RE, isLocalPath: true },
  { re: STRIP_HOME_PATH_RE, isLocalPath: true },
  { re: STRIP_ABS_POSIX_PATH_RE, isLocalPath: true },
  { re: STRIP_TRAVERSAL_PATH_RE, isLocalPath: true },
];

const ASCII_PATH_OR_FILE_BODY = `(?:(?:\\.[\\\\/])+[A-Za-z0-9_.-]+(?:[\\\\/][A-Za-z0-9_./\\\\-]+)?|[A-Za-z0-9_.-]+[\\\\/][A-Za-z0-9_./\\\\-]+|[A-Za-z0-9_-]+\\.(?:${DELIVERABLE_EXTENSIONS_SOURCE})\\b)`;
const ASCII_NON_NUMERIC_PATH_BODY = `(?:(?:\\.[\\\\/])+[A-Za-z0-9_.-]+(?:[\\\\/][A-Za-z0-9_./\\\\-]+)?|(?![0-9]+(?:\\.|[\\\\/])|v[0-9]+(?:\\.|[\\\\/]))[A-Za-z][A-Za-z0-9_.-]*(?:[\\\\/][A-Za-z0-9_./\\\\-]+|\\.(?:${DELIVERABLE_EXTENSIONS_SOURCE})\\b))`;

const NAMING_PREFIX_GUARD = '(?<!(?:文件名(?:固定|指定)?为|文件名为|文件名必须是|路径(?:固定|指定)?为|路径为|命名为|分别命名为|叫做?)\\s*)';
const NEGATED_BIE = '(?<!分|个|特|区|识|鉴|告|离|辨|差|类|级|性|国|派|各)别';
const NEGATION_HEAD_SOURCE = `(?:不要|不|勿|请勿|切勿|无需|不用|不需要|禁止|${NEGATED_BIE}|don't|do\\s+not|never)`;
const NEGATION_ADVERB_SOURCE = '(?:(?:再|再次|帮我|帮忙|同时|额外|顺带|顺便|自动|另外|另行|擅自|主动|直接|一起|一并|重复|多|提前)\\s*)*';
const NEGATABLE_PRODUCE_VERBS_SOURCE = '(?:生成|制作|创建|新建|做|输出|导出|保存|另存为?|存为|写入|写出|填充|交付|另附|附上|附带|create|make|produce|generate|export|save|fill|write|deliver)';
const MODIFY_VERB_SOURCE = '(?:覆盖|修改|改动|更改|改写|改(?!为|做|成|变|造|进|善|良|正|换|名))';
const PRESERVE_CORE_SOURCE = `(?:(?:不要|不|勿|请勿|切勿|禁止|${NEGATED_BIE})\\s*${NEGATION_ADVERB_SOURCE}(?:${MODIFY_VERB_SOURCE}|动)|不做(?:任何)?(?:修改|改动|更改)|原样保留|保留原(?:件|稿|文件|视频|片|图|音频)?|保持不变|do\\s+not\\s+(?:overwrite|modify|edit)|keep\\s+(?:original|unchanged)|preserve)`;

// 第一步（边界分离）：
// 规则 A1：明确禁止/保护短语、带连接/副词前缀的动作短语、以及不可作文件名前缀的动作短语（只做/仅做/保存为/另存为/导出为/存为/新建/写入/另附/附上/附带），
// 紧贴任意 ASCII 路径/文件名（含数字 2026.pdf 与版本路径 v2/...）时均补空格（左界含闭合括号，修复 R10-I3 / R11-I4）。
const CJK_STRONG_ACTION_BEFORE_PATH_RE = new RegExp(
  `(^|[\\s，,、。；;！!：:？?（()）\\[\\]\\n])${NAMING_PREFIX_GUARD}((?:(?:并|且|并且|而且|但是?|不过|而是|改为|另外|再|然后|以及|同时|也|请|帮我|帮忙|另|另请)\\s*)*(?:${PRESERVE_CORE_SOURCE}|${NEGATION_HEAD_SOURCE}\\s*${NEGATION_ADVERB_SOURCE}${NEGATABLE_PRODUCE_VERBS_SOURCE}|(?:只|仅)做(?!验证|校验|核验|核对|检查|测试|审查|排查)|(?:保存为|另存为?|导出为|存为|新建|写入|写出|另附|附上|附带))|(?:(?:并|且|并且|而且|但是?|不过|而是|改为|另外|再|然后|以及|同时|也|请|帮我|帮忙|另|另请)\\s*)+要?(?:生成|制作|创建|输出|导出|保存|交付(?!物|标准|清单|状态|情况)|另附|附上|附带))(${ASCII_PATH_OR_FILE_BODY})`,
  'giu',
);
// 规则 A2：裸双字动作词（生成/制作/创建/输出/导出/保存/交付/另附）仅在非命名语境且后续非数字/非版本号开头时分离，
// 保护 输出2026.pdf / 生成2026.pdf / 生成v2/absent.mp4 等混排原名（R9-I5）。
const CJK_BARE_ACTION_BEFORE_PATH_RE = new RegExp(
  `(^|[\\s，,、。；;！!：:？?（()）\\[\\]\\n])${NAMING_PREFIX_GUARD}(要?(?:生成|制作|创建|输出|导出|保存|交付(?!物|标准|清单|状态|情况)|另附|附上|附带))(${ASCII_NON_NUMERIC_PATH_BODY})`,
  'giu',
);
// 规则 B：只读/验证类动词仅在句首或标点后、且紧贴目标非数字/版本号开头时分离（保护 测试2026.pdf / 设计验证v2.pdf）
const CJK_VERIFY_LEAD_BEFORE_PATH_RE = new RegExp(
  `(^|[，,。；;！!：:？?（()）\\n]\\s*)${NAMING_PREFIX_GUARD}((?:(?:并|且|并且|而且|但是?|不过|再|然后|以及|同时|请|帮我|帮忙)\\s*)*(?:验证|校验|核验|核对|检查|测试|读取|查看|打开))(${ASCII_NON_NUMERIC_PATH_BODY})`,
  'giu',
);
// 规则 C：纯连接词在空白或标点后分离紧邻 ASCII 路径/文件名（如「和dist/absent.mp4」）
const CJK_CONJUNCTION_BEFORE_PATH_RE = new RegExp(
  `(^|[\\s，,、。；;！!：:？?）)\\n])(和|与|及|以及|还有|并|并且|或|或者)(${ASCII_PATH_OR_FILE_BODY})`,
  'giu',
);
// 规则 D：已闭合的交付扩展名紧贴汉字（如「game.html并生成absent.mp4」「moon.mp4不要覆盖」）时在扩展名后补空格
const EXT_BEFORE_CJK_RE = new RegExp(
  `(?<=\\.(?:${DELIVERABLE_EXTENSIONS_SOURCE}))(?=[\\u4e00-\\u9fff])`,
  'giu',
);

const READ_ONLY_FORBIDS_MODIFY_RE = new RegExp(
  `(?:(?:不要|不|勿|请勿|切勿|禁止|${NEGATED_BIE})\\s*${NEGATION_ADVERB_SOURCE}(?:修改|改动|更改|改写|改(?!为|做|成|变|造|进|善|良|正|换|名))(?:文件|原文件|原件|原稿|原视频|原片|页面|网页|任何文件)?|不做(?:任何)?(?:修改|改动|更改)|只做验证|仅做验证|仅验证|只验证|do\\s+not\\s+modify(?:\\s+(?:the|any)\\s+files?)?|read[- ]?only\\s+verif)`,
  'iu',
);
// 排除「测试报告/验证报告/检查报告/测试用途/测试用例」等名词短语，但保留「检查文件 X / 验证文件 X」读取意图（R10-I2）
const READ_ONLY_VERIFICATION_INTENT_RE = /(?:验证(?!报告)|校验(?!报告)|核验|核对|检查(?!报告)|测试(?!报告|用途|数据|用例)|审查(?!报告)|排查|只读|verify|verif(?:y|ication)|check|inspect|test(?!\s+report)|validate|audit|read[- ]?only)/iu;
const NEGATED_PRODUCE_CLAUSE_RE = new RegExp(
  `${NEGATION_HEAD_SOURCE}\\s*${NEGATION_ADVERB_SOURCE}${NEGATABLE_PRODUCE_VERBS_SOURCE}`,
  'iu',
);
const PRESERVE_CLAUSE_RE = new RegExp(PRESERVE_CORE_SOURCE, 'iu');
const TEMPORAL_POST_ACTION_HEAD_RE = /(?:(?:生成|制作|创建|新建|输出|导出|写入|写完|做好|完成|产出)(?:完|好)?(?:后|之后|以后)|(?:验证|检查|测试|核验)时)/iu;
const TEMPORAL_POST_ACTION_ONLY_RE = new RegExp(`^\\s*${TEMPORAL_POST_ACTION_HEAD_RE.source}\\s*$`, 'iu');
const POST_CREATION_PRESERVE_RE = new RegExp(
  `${TEMPORAL_POST_ACTION_HEAD_RE.source}[\\s请也务必千万都]*(?:不要|不|勿|请勿|切勿|禁止|${NEGATED_BIE})\\s*${NEGATION_ADVERB_SOURCE}(?:${MODIFY_VERB_SOURCE}|动)`,
  'iu',
);
const EXPLICIT_NEW_OUTPUT_VERB_RE = /(?:(?<![已原旧刚])(?<!已经|之前|先前|此前)(?:生成|制作|创建|交付(?!物|标准|清单|状态|情况)|另附|附上|附带)|新建|另存为?|保存为|存为|导出为?|写出|写入新|\b(?:(?<!already\s)(?:create|make|produce|generate|deliver)|export)\b|save\s+as|write\s+new)/iu;
const PRODUCE_ONLY_DO_VERB_RE = /(?:只做|仅做)(?!验证|校验|核验|核对|检查|测试|审查|排查|任何修改|任何改动|修改|改动|更改)/iu;
const PRODUCE_QUANTIFIED_DO_VERB_RE = /(?<![已原旧刚照])(?:做成|做(?:出|成)?\s*一[个份张段支条])/iu;
const PRODUCE_BARE_DO_VERB_RE = /(?<![已原旧刚照])做(?!验证|校验|核验|核对|检查|测试|审查|排查|任何修改|任何改动|修改|改动|更改)/iu;
const OUTPUT_ACTION_VERB_RE = /(?:输出|\boutput\b|\bwrite\b)/iu;
const TEXT_ONLY_CONCLUSION_RE = /(?:输出|给出|提供|返回)\s*(?:文字|文本|简短|简要|纯文字|测试|验证|检查|排查|分析)*结论(?!到|为|至)/iu;
const NAMING_COMPLEMENT_RE = /(?:文件名(?:固定|指定)?(?:为|是)|文件名必须是|(?:视频|图片|文档|输出|保存)?路径(?:固定|指定)?(?:为|是)|(?:待验证|待测|目标|原)?(?:页面|网页|文件)(?:为|是)|分别命名为|命名为|\bnamed\b|\bcalled\b)/iu;
// 跨句回指命名补语必须以无新主语的指代开头（如「文件名为」「视频路径为」「页面是」「目标文件是」），
// 绝不吞掉引入新交付主语的句子（如「报告文件名为」「测试报告文件名为」「新报告的文件名为」，R11-I2 / R11-I6）
const BARE_BACKREF_NAMING_START_RE = /^\s*(?:(?:(?:其|该|此)(?:文件|视频|页面|网页|原文件|原件)?的?|原(?:文件|视频|片|图|件|稿|音频|页面|网页|报告)?的?)?(?:文件名|路径|视频路径|名称)(?:固定|指定)?(?:为|是)|(?:待验证|待测|待检查|待核验|目标|原)?(?:页面|网页|文件)(?:的)?(?:文件名|路径|名称)?(?:固定|指定)?(?:为|是)|(?:分别)?命名为)/iu;
// 明确指代待验证对象或已有原件的命名子句（如「待验证页面为 firefly.html」「原视频文件名为 moon.mp4」），始终按读取输入处理
const EXPLICIT_VERIFY_OR_ORIGINAL_NAMING_RE = /^\s*(?:(?:待验证|待测|待检查|待核验)(?:的)?(?:页面|网页|文件|视频)(?:的)?(?:文件名|路径|名称)?|原(?:文件|视频|片|图|件|稿|音频|页面|网页|报告)(?:的)?(?:文件名|路径|名称))(?:固定|指定)?(?:为|是)/iu;
// 引入新交付物主语的命名子句（如「报告文件名为」「测试报告文件名为」「新报告的文件名为」），在同句逗号分隔时不继承前句对原文件的 preserve/read_input
const NEW_DELIVERABLE_SUBJECT_NAMING_RE = /^\s*(?:(?:新|测试|验证|检查|分析|最终|汇总|总结|输出|交付|另附)(?:的)?(?:测试|验证|检查|分析)?报告|报告|新(?:文件|页面|网页|视频|图片|演示文稿|幻灯片))(?:的)?(?:文件名|路径|名称)(?:固定|指定)?(?:为|是)/iu;
const OUTPUT_FILE_FORMAT_RE = /(?:文件(?!夹)|\b(?:pdf|docx|pptx|xlsx|html?|mp4|mov|webm|png|jpe?g|svg|csv|zip|json|md|txt)\b|表格文件|文档文件|视频文件|图片文件|演示文稿|幻灯片)/iu;

const FILE_TOKEN_RE = /__REQFILE_(\d+)__/g;
const EXT_TOKEN_RE = /__REQEXT_(\d+)__/g;
const HARD_SENTENCE_SPLIT_RE = /[。！？；!?;；\n]+/;
const COMMA_CLAUSE_SPLIT_RE = /[，,]+/;
// 仅当括注内部含明确动作/否定/保护/只读谓词时才独立拆出；纯列表/同位语（如「（absent.mp4，draft.pdf）」「（如 draft.pdf）」「（report.pdf）」）脱括号并入父句
const PAREN_CLAUSE_PREDICATE_RE = new RegExp(
  `${NEGATED_PRODUCE_CLAUSE_RE.source}|${PRESERVE_CLAUSE_RE.source}|${READ_ONLY_FORBIDS_MODIFY_RE.source}|${READ_ONLY_VERIFICATION_INTENT_RE.source}|${EXPLICIT_NEW_OUTPUT_VERB_RE.source}|${PRODUCE_ONLY_DO_VERB_RE.source}|${OUTPUT_ACTION_VERB_RE.source}`,
  'iu',
);
const INLINE_CONNECTOR_SOURCE = '(?:(?<![并而])且|并且|而且|但是?|不过|而是|改为|同时|(?<!合)并|以及|然后|也|\\b(?:but|however|while|and)\\b)';
const INLINE_ACTION_HEAD_SOURCE = `(?:${NEGATION_HEAD_SOURCE}|原样保留|保留原(?:件|稿|文件|视频|片)?|keep|preserve|(?:(?:要|需|需要|请|另|另请|仅|只)\\s*)*(?:生成|制作|创建|新建|输出|导出|保存|另存|存为|写入|写出|交付(?!物|标准|清单|状态|情况)|另附|附上|附带|做(?!验证|校验|核验|核对|检查|测试|审查|排查)|create|make|produce|generate|export|save|output|write|deliver)|只做验证|仅做验证|验证(?!报告)|校验(?!报告)|核验|核对|检查(?!报告)|测试(?!报告|用途)|verify|check|inspect)`;
const INLINE_ACTION_SWITCH_RE = new RegExp(
  `(?<=\\S)\\s*(?<!(?:不要|不|勿|请勿|切勿|无需|不用|不需要|禁止|${NEGATED_BIE})\\s*)(?=${INLINE_CONNECTOR_SOURCE}\\s*${INLINE_ACTION_HEAD_SOURCE})`,
  'giu',
);
const INLINE_SPACE_NEGATION_HEAD_RE = new RegExp(
  `\\s+(?=(?:不要|不|勿|请勿|切勿|无需|不用|不需要|禁止|${NEGATED_BIE}|don't|do\\s+not|never)\\s*${NEGATION_ADVERB_SOURCE}(?:生成|制作|创建|新建|做|输出|导出|保存|另存|存为|写入|写出|交付|另附|附上|附带|${MODIFY_VERB_SOURCE}|create|make|produce|generate|export|save|overwrite|modify))`,
  'giu',
);
const NEGATION_HAS_OBJECT_AFTER_RE = new RegExp(
  `^(?:不要|不|勿|请勿|切勿|无需|不用|不需要|禁止|${NEGATED_BIE}|don't|do\\s+not|never)\\s*${NEGATION_ADVERB_SOURCE}(?:生成|制作|创建|新建|做|输出|导出|保存|另存为?|存为|写入|写出|交付|另附|附上|附带|${MODIFY_VERB_SOURCE}|create|make|produce|generate|export|save|overwrite|modify)\\s*\\S`,
  'iu',
);
const ANY_CLAUSE_VERB_RE = new RegExp(
  `${EXPLICIT_NEW_OUTPUT_VERB_RE.source}|${PRODUCE_ONLY_DO_VERB_RE.source}|${PRODUCE_QUANTIFIED_DO_VERB_RE.source}|${PRODUCE_BARE_DO_VERB_RE.source}|${OUTPUT_ACTION_VERB_RE.source}|${NEGATED_PRODUCE_CLAUSE_RE.source}|${PRESERVE_CLAUSE_RE.source}|${READ_ONLY_VERIFICATION_INTENT_RE.source}`,
  'iu',
);

const NON_FILE_QUOTED_PROSE_RE = /「[^」\n]+」|『[^』\n]+』|“[^”\n]+”|‘[^’\n]+’|"[^"\n]+"/g;

type RequestClausePolarity = 'produce' | 'negated_produce' | 'preserve' | 'read_input' | 'neutral';

interface AnalyzedRequestClause {
  /** 文件名占位后的子句（所有识别出的目标/引用文件名已替换为 __REQFILE_k__，供动词/否定判断） */
  maskedText: string;
  /** 用于格式推断的子句文本（目标文件保留目录斜杠与扩展名、剥离中文主干；排除/输入文件整体占位；保留本地绝对路径） */
  formatText: string;
  /** 本子句自身显式动作极性 */
  ownPolarity: RequestClausePolarity;
  /** 考虑同句内逗号延续后的有效极性 */
  effectivePolarity: RequestClausePolarity;
  /** 本子句中出现的规范化相对文件名（按出现顺序） */
  files: string[];
  /** 本子句是否构成新建/导出/输出文件义务 */
  hasNewOutputObligation: boolean;
}

interface RequestedOutputsAnalysis {
  /** 去重后的全部点名相对文件名（按出现顺序） */
  allFiles: string[];
  /** 经肯定/否定/保护/输入引用过滤后的本轮应交付目标文件集合（单一真源） */
  targetFiles: string[];
  /** 明确被禁止生成/保护原样/仅作输入的排除文件名集合 */
  excludedFiles: Set<string>;
  /** 拆分后的所有子句（按父句与括注独立切段） */
  clauses: AnalyzedRequestClause[];
  /** 是否存在任意新建/导出/输出文件义务 */
  hasNewOutputObligation: boolean;
  /** 是否为纯只读验证请求（单一真源） */
  isReadOnlyVerification: boolean;
  /** 是否存在否定生成子句且没有任何肯定交付子句（供收尾闸共享） */
  allDeliverablesNegated: boolean;
  /** 仅含肯定/候选子句且已剥离文件名中文主干的格式推断文本（供收尾闸共享） */
  affirmativeFormatText: string;
  /** 掩码后的全文（所有文件名已占位，防止文件名内部词误触发正则） */
  maskedFullText: string;
}

function normalizeRelativeDeliverableName(raw: string): string | undefined {
  const normalized = raw.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  if (!normalized || normalized.startsWith('/')) return undefined;
  const segments = normalized.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return undefined;
  return normalized;
}

function maskStemKeepExtension(fileName: string): string {
  const normalized = fileName.replace(/\\/g, '/');
  const slashIdx = normalized.lastIndexOf('/');
  const dir = slashIdx >= 0 ? normalized.slice(0, slashIdx + 1) : '';
  const base = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : normalized;
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx <= 0) return 'f____';
  const ext = base.slice(dotIdx);
  const maskedDir = dir
    ? dir.split('/').filter(Boolean).map((seg) => (/^[A-Za-z0-9_.-]+$/.test(seg) ? seg : 'd___')).join('/') + '/'
    : '';
  return `${maskedDir}f____${ext}`;
}

interface MaskedRequestState {
  maskedText: string;
  fileTokens: string[];
  extTokens: Array<{ raw: string; isLocalPath: boolean }>;
}

/**
 * 第一步：保护引号/反引号内文件名、隔离非相对路径、在引号外分离紧贴 ASCII 路径的动作/连接词边界，
 * 并将所有识别出的相对文件名统一替换为 __REQFILE_k__ 占位符，杜绝文件名内部汉字被否定/动作正则误扫。
 */
function maskAndNormalizeRequest(request: string): MaskedRequestState {
  const fileTokens: string[] = [];
  const extTokens: Array<{ raw: string; isLocalPath: boolean }> = [];
  const pushFile = (normalized: string): string => {
    const id = fileTokens.length;
    fileTokens.push(normalized);
    return ` __REQFILE_${id}__ `;
  };
  const pushExt = (raw: string, isLocalPath: boolean): string => {
    const id = extTokens.length;
    extTokens.push({ raw, isLocalPath });
    return ` __REQEXT_${id}__ `;
  };

  // 1a. 优先保护引号/反引号内完整交付文件名（如 `禁止生成说明.pdf` / `不生成示例.pdf` / `测试2026.pdf` / “测试2026.pdf”）
  let working = request.replace(QUOTED_SPAN_RE, (full, ...groups: Array<string | undefined>) => {
    const inner = groups.slice(0, 7).find((g): g is string => typeof g === 'string')?.trim();
    if (!inner) return full;
    if (EXACT_DELIVERABLE_NAME_RE.test(inner)) {
      const normalized = normalizeRelativeDeliverableName(inner);
      if (normalized) return pushFile(normalized);
    }
    return full;
  });

  // 1b. 隔离非相对路径（URL / 协议相对 / host:port / 盘符 / ~ / 绝对路径 / .. 穿越）
  for (const { re, isLocalPath } of NON_RELATIVE_PATH_RES) {
    working = working.replace(re, (match) => pushExt(match, isLocalPath));
  }

  // 1c. 在引号外统一分离动作/保护/禁止词与紧邻 ASCII 路径/文件名的边界
  working = working
    .replace(EXT_BEFORE_CJK_RE, ' ')
    .replace(CJK_STRONG_ACTION_BEFORE_PATH_RE, '$1$2 $3')
    .replace(CJK_BARE_ACTION_BEFORE_PATH_RE, '$1$2 $3')
    .replace(CJK_VERIFY_LEAD_BEFORE_PATH_RE, '$1$2 $3')
    .replace(CJK_CONJUNCTION_BEFORE_PATH_RE, '$1$2 $3');

  // 1d. 抽取并占位其余未加引号的相对交付文件名（保持 测试2026.pdf / 设计验证v2.pdf / 报告2026.pdf / 版本v2/absent.mp4 完整原名）
  working = working.replace(DELIVERABLE_NAME_RE, (match) => {
    const normalized = normalizeRelativeDeliverableName(match);
    return normalized ? pushFile(normalized) : match;
  });

  return { maskedText: working, fileTokens, extTokens };
}

/**
 * 平衡括号栈扫描（由内向外）：
 * - 不含谓词的纯列表/同位语括注（如「（absent.mp4，draft.pdf）」「（如 draft.pdf）」「（report.pdf）」）脱去括号并入父句，
 *   既让外层否定/保护延续到列表全部目标，也避免内层括注阻挡外层限制括注匹配；
 * - 含明确动作/否定/保护谓词的括注（如「（不生成其他文件）」「（不生成其他文件（如 draft.pdf））」）独立拆出为单独子句单元。
 */
function extractParentheticalUnits(maskedText: string): string[] {
  const detached: string[] = [];
  let current = maskedText;
  for (let pass = 0; pass < 6; pass += 1) {
    const stack: Array<{ idx: number; close: string }> = [];
    let match: { start: number; end: number } | undefined;
    for (let i = 0; i < current.length; i += 1) {
      const ch = current[i];
      if (ch === '\n') {
        stack.length = 0;
        continue;
      }
      if (ch === '（') {
        stack.push({ idx: i, close: '）' });
      } else if (ch === '(') {
        stack.push({ idx: i, close: ')' });
      } else if (stack.length > 0 && ch === stack[stack.length - 1].close) {
        const open = stack.pop();
        if (open) match = { start: open.idx, end: i };
        break;
      }
    }
    if (!match) break;
    const inner = current.slice(match.start + 1, match.end).trim();
    const innerWithoutQuoted = inner.replace(NON_FILE_QUOTED_PROSE_RE, ' ');
    if (inner && PAREN_CLAUSE_PREDICATE_RE.test(innerWithoutQuoted)) {
      detached.push(inner);
      current = `${current.slice(0, match.start)} ${current.slice(match.end + 1)}`;
    } else {
      // 纯列表/同位语脱括号并入父句时将内部逗号/分号转为顿号，防止列表末项被后续并列动词接管（R11-I3）
      const inlineList = inner.replace(/[，,；;]+/g, '、');
      current = `${current.slice(0, match.start)} ${inlineList} ${current.slice(match.end + 1)}`;
    }
  }
  return [current, ...detached];
}

function splitSpaceNegationIfIndependent(part: string): string[] {
  const results: string[] = [];
  let cursor = 0;
  for (const m of part.matchAll(INLINE_SPACE_NEGATION_HEAD_RE)) {
    const splitAt = m.index ?? -1;
    if (splitAt <= cursor) continue;
    const before = part.slice(cursor, splitAt).trim();
    const after = part.slice(splitAt + m[0].length).trim();
    // 只有前半句本身已有动作动词、且后半句否定动词带明确宾语时才切分，
    // 绝不把后置保护/否定主谓结构（如「oldabsent.mp4 不要覆盖」「absent.mp4 不要生成」）拆成两段。
    if (before && ANY_CLAUSE_VERB_RE.test(before.replace(NON_FILE_QUOTED_PROSE_RE, ' ')) && NEGATION_HAS_OBJECT_AFTER_RE.test(after)) {
      results.push(before);
      cursor = splitAt + m[0].length;
    }
  }
  const tail = part.slice(cursor).trim();
  if (tail) results.push(tail);
  return results;
}

function splitInlineActionSwitchesIfValid(part: string): string[] {
  const results: string[] = [];
  let cursor = 0;
  for (const m of part.matchAll(INLINE_ACTION_SWITCH_RE)) {
    const splitAt = m.index ?? -1;
    if (splitAt <= cursor) continue;
    const before = part.slice(cursor, splitAt).trim();
    const after = part.slice(splitAt + m[0].length).trim();
    // 只有前半句本身已有动作动词时才按连接词切分（防止「moon.mp4 也不要覆盖」「完成后也不要覆盖」把主语/时间状语和后置动作切开，R10-I5）
    if (before && ANY_CLAUSE_VERB_RE.test(before.replace(NON_FILE_QUOTED_PROSE_RE, ' ')) && after) {
      results.push(before);
      cursor = splitAt + m[0].length;
    }
  }
  const tail = part.slice(cursor).trim();
  if (tail) results.push(tail);
  return results;
}

function splitSentenceIntoClauses(sentence: string): string[] {
  const clauses: string[] = [];
  for (const commaPart of sentence.split(COMMA_CLAUSE_SPLIT_RE)) {
    const trimmedPart = commaPart.trim();
    if (!trimmedPart) continue;
    for (const actionPart of splitInlineActionSwitchesIfValid(trimmedPart)) {
      for (const spaceNegPart of splitSpaceNegationIfIndependent(actionPart)) {
        const cleaned = spaceNegPart.trim();
        if (cleaned) clauses.push(cleaned);
      }
    }
  }
  return clauses;
}

type TokenRoleInClause = 'output' | 'strong_excluded' | 'read_input';

function classifyTokenInClause(clauseMasked: string, tokenId: number): TokenRoleInClause {
  const token = `__REQFILE_${tokenId}__`;
  const preserveBefore = new RegExp(`(?:${PRESERVE_CORE_SOURCE})\\s*(?:原(?:件|稿|文件|片|视频)?\\s*)?${token}\\b`, 'iu');
  const preserveAfter = new RegExp(`\\b${token}\\s*(?:也|都)?\\s*(?:不变|未修改|保持不变|原样保留|(?:不要|不|勿|请勿|切勿|禁止|${NEGATED_BIE})\\s*${NEGATION_ADVERB_SOURCE}(?:${MODIFY_VERB_SOURCE}|动)|unchanged)`, 'iu');
  if (!POST_CREATION_PRESERVE_RE.test(clauseMasked) && (preserveBefore.test(clauseMasked) || preserveAfter.test(clauseMasked))) {
    return 'strong_excluded';
  }

  const negatedBefore = new RegExp(`${NEGATION_HEAD_SOURCE}\\s*${NEGATION_ADVERB_SOURCE}${NEGATABLE_PRODUCE_VERBS_SOURCE}\\s*(?:任何|其他|其它|别的|草稿)?\\s*${token}\\b`, 'iu');
  const negatedAfter = new RegExp(`\\b${token}\\s*(?:也|都)?\\s*${NEGATION_HEAD_SOURCE}\\s*${NEGATION_ADVERB_SOURCE}${NEGATABLE_PRODUCE_VERBS_SOURCE}`, 'iu');
  if (negatedBefore.test(clauseMasked) || negatedAfter.test(clauseMasked)) return 'strong_excluded';

  const redirectAfter = new RegExp(`\\b${token}\\s*(?:（[^（）\\n]*）\\s*|\\([^()\\n]*\\)\\s*)?(?:转成|转为|转换成|转换为|做成|导出成|导出为|改成|另存为?|into|to\\b)`, 'iu');
  if (redirectAfter.test(clauseMasked)) return 'read_input';

  const inputCue = new RegExp(`(?:原片|原件|原文件|原视频|源文件|源素材|素材|附件(?:中|里)?的?|输入文件|已有的?|已生成的?|现有|工作目录(?:中|里)?的|当前目录(?:中|里)?的|把|将|从|读取|检查(?:文件|原文件|原视频|测试报告)?|验证(?:文件|原文件|原视频)?|校验|核验|核对|测试(?!报告|用途|数据|用例)|查看|分析|基于|根据|existing|source|original|attachment|attached|in\\s+the\\s+working\\s+directory|convert|turn|transform|from|read|inspect|verify|validate|test|based\\s+on|using)\\s*${token}\\b`, 'iu');
  const outputCue = new RegExp(`(?:(?<![已原旧刚])(?:生成|制作|创建|交付|另附|附上|附带)|输出|导出|另存为?|保存为|存为|写入|做成|产出|只做|仅做|create|make|produce|generate|export|save|deliver|into|as)\\s*(?:一份|一个|一张|一段|测试报告|报告|结果到|结论到|到|a|an|the)?\\s*${token}\\b`, 'iu');
  if (inputCue.test(clauseMasked) && !outputCue.test(clauseMasked)) return 'read_input';
  return 'output';
}

function classifyClauseOwnPolarity(
  clauseMasked: string,
  nonInputTokenCount: number,
  hasFormatWord: boolean,
  hasPendingUnnamedOutput: boolean,
  hasPendingTemporalAfter: boolean,
): { ownPolarity: RequestClausePolarity; hasNewOutputObligation: boolean; isPostCreationPreserve: boolean } {
  const withoutQuotedProse = clauseMasked.replace(NON_FILE_QUOTED_PROSE_RE, ' ');
  const isPostCreationPreserve = POST_CREATION_PRESERVE_RE.test(withoutQuotedProse)
    || (hasPendingTemporalAfter && PRESERVE_CLAUSE_RE.test(withoutQuotedProse));
  if (isPostCreationPreserve) {
    // 仍标为 preserve 以便同句逗号列表（如「完成后不要覆盖 moon.mp4，moon.png」）延续保护极性，
    // 仅对先前已明确要求新建的同名目标豁免排除（R10-I4）
    return { ownPolarity: 'preserve', hasNewOutputObligation: false, isPostCreationPreserve: true };
  }
  if (NEGATED_PRODUCE_CLAUSE_RE.test(withoutQuotedProse)) {
    return { ownPolarity: 'negated_produce', hasNewOutputObligation: false, isPostCreationPreserve: false };
  }
  const hasExplicitNewVerb = EXPLICIT_NEW_OUTPUT_VERB_RE.test(withoutQuotedProse);
  const hasOnlyDoVerb = PRODUCE_ONLY_DO_VERB_RE.test(withoutQuotedProse);
  const hasQuantifiedDoVerb = PRODUCE_QUANTIFIED_DO_VERB_RE.test(withoutQuotedProse);
  const hasBareDoWithTarget = (nonInputTokenCount > 0 || hasFormatWord) && PRODUCE_BARE_DO_VERB_RE.test(withoutQuotedProse);
  const hasOutputWithTarget = OUTPUT_ACTION_VERB_RE.test(withoutQuotedProse) && (nonInputTokenCount > 0 || hasFormatWord);
  const hasContrastiveReplacement = (nonInputTokenCount > 0 || hasFormatWord) && /^\s*(?:而是|改为|改做)/.test(withoutQuotedProse);
  const hasNamingForPendingOutput = hasPendingUnnamedOutput && nonInputTokenCount > 0 && NAMING_COMPLEMENT_RE.test(withoutQuotedProse);

  if (
    hasExplicitNewVerb
    || hasOnlyDoVerb
    || hasQuantifiedDoVerb
    || hasBareDoWithTarget
    || hasOutputWithTarget
    || hasContrastiveReplacement
    || hasNamingForPendingOutput
  ) {
    return { ownPolarity: 'produce', hasNewOutputObligation: true, isPostCreationPreserve: false };
  }
  if (PRESERVE_CLAUSE_RE.test(withoutQuotedProse)) {
    return { ownPolarity: 'preserve', hasNewOutputObligation: false, isPostCreationPreserve: false };
  }
  if (READ_ONLY_VERIFICATION_INTENT_RE.test(withoutQuotedProse) || EXPLICIT_VERIFY_OR_ORIGINAL_NAMING_RE.test(withoutQuotedProse)) {
    return { ownPolarity: 'read_input', hasNewOutputObligation: false, isPostCreationPreserve: false };
  }
  return { ownPolarity: 'neutral', hasNewOutputObligation: false, isPostCreationPreserve: false };
}

/**
 * 单遍结构化解析请求文本中的目标交付物、排除项、子句极性与只读验证判定。
 * `deliverableDiskCheck.ts`、`foregroundWake.ts` 与本模块所有收尾函数共用此单一真源。
 */
export function analyzeRequestedOutputs(request: string): RequestedOutputsAnalysis {
  if (!request.trim()) {
    return {
      allFiles: [],
      targetFiles: [],
      excludedFiles: new Set(),
      clauses: [],
      hasNewOutputObligation: false,
      isReadOnlyVerification: false,
      allDeliverablesNegated: false,
      affirmativeFormatText: '',
      maskedFullText: '',
    };
  }
  const { maskedText, fileTokens, extTokens } = maskAndNormalizeRequest(request);
  // 按原文首次出现顺序收集全部点名文件（修复混用引号与裸写时首次出现顺序错乱，R9-M2）
  const allFiles: string[] = [];
  const seenAll = new Set<string>();
  for (const m of maskedText.matchAll(FILE_TOKEN_RE)) {
    const name = fileTokens[Number(m[1])];
    if (name && !seenAll.has(name)) {
      seenAll.add(name);
      allFiles.push(name);
    }
  }

  const explicitlyAffirmative = new Set<string>();
  const neutralAffirmative = new Set<string>();
  const strongExcluded = new Set<string>();
  const readInputExcluded = new Set<string>();
  const analyzedClauses: AnalyzedRequestClause[] = [];
  let seenProduceObligation = false;

  for (const unit of extractParentheticalUnits(maskedText)) {
    // 跨句命名补语（如「输出测试报告。文件名为 report.pdf。」或「不要覆盖原文件。文件名为 moon.mp4。」）：
    // 仅在上一句末为未命名动作、且下一句句首为无新主语的指代命名补语时延续极性归属（R10-I1 / R11-I2 / R11-I6）
    let prevSentenceUnnamedPolarity: RequestClausePolarity | undefined;
    for (const sentence of unit.split(HARD_SENTENCE_SPLIT_RE)) {
      const trimmedSentence = sentence.trim();
      if (!trimmedSentence) continue;
      let activePolarity: RequestClausePolarity = 'neutral';
      let activePolarityMentionsReport: boolean = false;
      let activePostCreationPreserve: boolean = false;
      let hasPendingUnnamedOutput = false;
      let hasPendingTemporalAfter = false;
      let sentenceEndedUnnamedPolarity: RequestClausePolarity | undefined;
      const sentenceClauses = splitSentenceIntoClauses(trimmedSentence);
      for (let idx = 0; idx < sentenceClauses.length; idx += 1) {
        const clauseMasked = sentenceClauses[idx];
        const withoutQuoted = clauseMasked.replace(NON_FILE_QUOTED_PROSE_RE, ' ');
        // 跨句 carry-over 只对句首的无新主语回指命名补语有效，避免污染新交付主语（如「报告文件名为…」）
        if (idx === 0 && prevSentenceUnnamedPolarity && BARE_BACKREF_NAMING_START_RE.test(withoutQuoted) && !EXPLICIT_VERIFY_OR_ORIGINAL_NAMING_RE.test(withoutQuoted)) {
          if (prevSentenceUnnamedPolarity === 'produce') {
            hasPendingUnnamedOutput = true;
          } else {
            activePolarity = prevSentenceUnnamedPolarity;
          }
        }
        // 同句内引入新交付物主语（如「测试报告文件名为 report.pdf」）时，不继承前序对原文件/非报告对象的 preserve/read_input
        if (
          (activePolarity === 'preserve' || activePolarity === 'read_input')
          && !activePolarityMentionsReport
          && NEW_DELIVERABLE_SUBJECT_NAMING_RE.test(withoutQuoted)
        ) {
          activePolarity = 'neutral';
          activePostCreationPreserve = false;
        }
        const tokenIds = [...clauseMasked.matchAll(FILE_TOKEN_RE)].map((m) => Number(m[1]));
        const tokenRoles = tokenIds.map((id) => ({ id, name: fileTokens[id], role: classifyTokenInClause(clauseMasked, id) }));
        const nonInputCount = tokenRoles.filter((t) => t.role === 'output').length;
        const hasFormatWord = OUTPUT_FILE_FORMAT_RE.test(clauseMasked);
        const { ownPolarity, hasNewOutputObligation, isPostCreationPreserve } = classifyClauseOwnPolarity(
          clauseMasked,
          nonInputCount,
          hasFormatWord,
          hasPendingUnnamedOutput,
          hasPendingTemporalAfter,
        );
        if (hasNewOutputObligation) seenProduceObligation = true;
        const effectivePolarity: RequestClausePolarity = ownPolarity !== 'neutral' ? ownPolarity : activePolarity;
        // 同一句内的并列生成后保护（如「完成后不要修改 game.html，也不要覆盖 absent.mp4」）延续后置保护时序（R11-I5）
        const effectivePostCreationPreserve: boolean = ownPolarity === 'preserve'
          ? (isPostCreationPreserve || activePostCreationPreserve)
          : (ownPolarity === 'neutral' ? activePostCreationPreserve : false);
        if (ownPolarity !== 'neutral') {
          activePolarity = ownPolarity;
          activePolarityMentionsReport = /报告/u.test(withoutQuoted);
          activePostCreationPreserve = effectivePostCreationPreserve;
        }

        // 更新最近子句的未命名动作状态：一旦遇到保护/禁止/读取/已命名产出，立即清空未命名产出标记，避免后续命名补语跨过保护动作误认成产出（R10-I1）
        if (ownPolarity === 'negated_produce' || ownPolarity === 'preserve' || ownPolarity === 'read_input') {
          hasPendingUnnamedOutput = false;
          sentenceEndedUnnamedPolarity = tokenIds.length === 0 ? ownPolarity : undefined;
        } else if (
          tokenIds.length === 0
          && (hasNewOutputObligation || (OUTPUT_ACTION_VERB_RE.test(withoutQuoted) && !TEXT_ONLY_CONCLUSION_RE.test(withoutQuoted)))
        ) {
          hasPendingUnnamedOutput = true;
          sentenceEndedUnnamedPolarity = 'produce';
        } else if (tokenIds.length > 0) {
          hasPendingUnnamedOutput = false;
          sentenceEndedUnnamedPolarity = undefined;
        }
        hasPendingTemporalAfter = TEMPORAL_POST_ACTION_ONLY_RE.test(withoutQuoted);

        const clauseFiles: string[] = [];
        const clauseExcludedTokenIds = new Set<number>();
        for (const { id, name, role } of tokenRoles) {
          clauseFiles.push(name);
          if (effectivePostCreationPreserve) {
            // 生成后/完成后不要修改/覆盖：对先前已明确要求新建（含跨句/换行列举）的同名目标豁免排除；对其余已有原件按保护排除（R10-I4 / R11-I5）
            const alreadyRequestedToCreate = explicitlyAffirmative.has(name)
              || (seenProduceObligation && neutralAffirmative.has(name) && !readInputExcluded.has(name));
            if (!alreadyRequestedToCreate) {
              strongExcluded.add(name);
              clauseExcludedTokenIds.add(id);
            }
            continue;
          }
          if (effectivePolarity === 'negated_produce' || effectivePolarity === 'preserve' || role === 'strong_excluded') {
            strongExcluded.add(name);
            clauseExcludedTokenIds.add(id);
          } else if (effectivePolarity === 'read_input' || role === 'read_input') {
            readInputExcluded.add(name);
            clauseExcludedTokenIds.add(id);
          } else if (effectivePolarity === 'produce') {
            explicitlyAffirmative.add(name);
          } else {
            neutralAffirmative.add(name);
          }
        }

        const formatText = clauseMasked
          .replace(FILE_TOKEN_RE, (_match, rawId: string) => {
            const id = Number(rawId);
            const name = fileTokens[id];
            if (!name || clauseExcludedTokenIds.has(id)) return 'f____';
            return maskStemKeepExtension(name);
          })
          .replace(EXT_TOKEN_RE, (_match, rawId: string) => {
            const entry = extTokens[Number(rawId)];
            return entry?.isLocalPath ? entry.raw : ' ';
          });

        analyzedClauses.push({
          maskedText: clauseMasked,
          formatText,
          ownPolarity,
          effectivePolarity,
          files: clauseFiles,
          hasNewOutputObligation,
        });
      }
      prevSentenceUnnamedPolarity = sentenceEndedUnnamedPolarity;
    }
  }

  const targetFiles = allFiles.filter(
    (name) => !strongExcluded.has(name) && (explicitlyAffirmative.has(name) || (neutralAffirmative.has(name) && !readInputExcluded.has(name))),
  );
  const targetSet = new Set(targetFiles);
  const excludedFiles = new Set<string>(allFiles.filter((name) => !targetSet.has(name)));
  const hasNewOutputObligation = analyzedClauses.some((clause) => clause.hasNewOutputObligation);
  const maskedWithoutQuotedProse = maskedText.replace(NON_FILE_QUOTED_PROSE_RE, ' ');
  const isReadOnlyVerification = READ_ONLY_FORBIDS_MODIFY_RE.test(maskedWithoutQuotedProse)
    && READ_ONLY_VERIFICATION_INTENT_RE.test(maskedWithoutQuotedProse)
    && !hasNewOutputObligation;
  const hasNegatedClause = analyzedClauses.some((clause) => clause.effectivePolarity === 'negated_produce');
  const allDeliverablesNegated = hasNegatedClause
    && !analyzedClauses.some(
      (clause) => clause.effectivePolarity !== 'negated_produce'
        && clause.effectivePolarity !== 'preserve'
        && (clause.hasNewOutputObligation || /填充|\bfill\b/i.test(clause.maskedText)),
    );
  // 保留所有肯定极性子句及含目标文件名的分句（如「请生成游戏和视频，分别命名为 game.html 和 absent.mp4」），
  // 避免收尾闸因下一分句才出现目标扩展名而漏掉格式判断（R9-I2）
  const affirmativeClauses = analyzedClauses.filter(
    (clause) => clause.hasNewOutputObligation
      || clause.effectivePolarity === 'produce'
      || (hasNewOutputObligation && clause.effectivePolarity === 'neutral' && clause.files.some((f) => targetSet.has(f))),
  );
  const formatClauses = affirmativeClauses.length > 0
    ? affirmativeClauses
    : analyzedClauses.filter(
      (clause) => clause.effectivePolarity !== 'negated_produce'
        && clause.effectivePolarity !== 'preserve'
        && clause.effectivePolarity !== 'read_input',
    );
  const affirmativeFormatText = formatClauses.map((clause) => clause.formatText).join('，');

  return {
    allFiles,
    targetFiles,
    excludedFiles,
    clauses: analyzedClauses,
    hasNewOutputObligation,
    isReadOnlyVerification,
    allDeliverablesNegated,
    affirmativeFormatText,
    maskedFullText: maskedText,
  };
}

/**
 * 识别只读验证类请求（同时满足禁止修改、存在验证意图且没有任何肯定子句要求新建/另存/导出/输出新文件）。
 * 交付收尾闸与前台唤醒续派共用此单一真源，防止只读验证被误判为缺件或续派制作。
 */
export function isReadOnlyVerificationRequest(text: string): boolean {
  return analyzeRequestedOutputs(text).isReadOnlyVerification;
}

export function namedDeliverableFiles(request: string): string[] {
  return analyzeRequestedOutputs(request).allFiles;
}

/**
 * 核对用户请求中明确点名的目标交付物在本轮是否缺失（仅在工作目录真实存在时核对）。
 * 本轮目标必须具备精确规范路径的本轮产出归属证据（producedPaths，或本轮执行过真实产出动作且 mtimeMs >= turnStartedAt）；
 * 严禁用裸 basename 跨目录冒充，绝不因目录里已有旧文件而误判为本轮已交付。
 */
export function findMissingRequestedOutputsOnDisk(
  request: string,
  workingDirectory: string | undefined,
  producedPaths: readonly string[] = [],
  options?: FindMissingRequestedOutputsOptions,
): string[] {
  if (!request.trim() || !workingDirectory?.trim()) return [];
  const analysis = analyzeRequestedOutputs(request);
  if (analysis.isReadOnlyVerification) return [];
  try {
    if (!statSync(workingDirectory).isDirectory()) return [];
  } catch {
    return [];
  }
  const names = analysis.targetFiles;
  if (names.length === 0) return [];
  const resolvedRoot = resolve(workingDirectory).normalize('NFC');
  const realRoot = safeRealpath(resolvedRoot);
  const externalRoots = extractExplicitExternalRoots(request, resolvedRoot, realRoot);
  const targetRoots = [
    { resolved: resolvedRoot, real: realRoot },
    ...externalRoots.map((dir) => ({ resolved: dir, real: safeRealpath(dir) })),
  ];
  const producedResolved = new Set<string>();
  for (const p of producedPaths) {
    const resolvedPath = resolve(workingDirectory, p);
    try {
      const info = statSync(resolvedPath);
      if (info.isFile() && info.size > 0) {
        producedResolved.add(resolvedPath.normalize('NFC'));
        const realProduced = safeRealpath(resolvedPath);
        if (realProduced) producedResolved.add(realProduced);
      }
    } catch {
      // ignore missing produced path
    }
  }
  const allowPreexisting = options?.allowPreexistingOnDisk === true;
  const allowFreshProducerDisk = options?.hasProducingAction === true
    && typeof options.turnStartedAt === 'number'
    && Number.isFinite(options.turnStartedAt)
    && options.turnStartedAt > 0;
  const missing: string[] = [];
  for (const name of names.slice(0, TURN_OUTCOME.MAX_DELIVERABLE_CLAIMS)) {
    const candidateFiles: Array<{ filePath: string; normalizedFile: string; realFilePath: string | undefined }> = [];
    for (const root of targetRoots) {
      const filePath = resolve(root.resolved, name);
      if (!isWithinDirectory(filePath, root.resolved)) continue;
      candidateFiles.push({
        filePath,
        normalizedFile: filePath.normalize('NFC'),
        realFilePath: root.real ? resolve(root.real, name).normalize('NFC') : undefined,
      });
    }
    if (candidateFiles.length === 0) {
      missing.push(name);
      continue;
    }
    if (
      candidateFiles.some(
        ({ normalizedFile, realFilePath }) =>
          producedResolved.has(normalizedFile)
          || (realFilePath !== undefined && producedResolved.has(realFilePath)),
      )
    ) {
      continue;
    }
    if (!allowPreexisting && !allowFreshProducerDisk) {
      missing.push(name);
      continue;
    }
    const satisfiedOnDisk = candidateFiles.some(({ filePath }) => {
      try {
        const info = statSync(filePath);
        if (!info.isFile() || info.size <= 0) return false;
        if (!allowPreexisting && info.mtimeMs < (options?.turnStartedAt ?? Number.POSITIVE_INFINITY)) {
          return false;
        }
        return true;
      } catch {
        return false;
      }
    });
    if (!satisfiedOnDisk) {
      missing.push(name);
    }
  }
  return missing;
}

/**
 * 多轮改稿场景（NEO-086）：当本轮要求修订/保留原件时，检查此前轮次用户明确请求的原稿是否也在盘上齐全。
 */
function findMissingPriorTurnOriginals(
  messages: readonly Pick<Message, 'role' | 'content' | 'isMeta' | 'visibility'>[],
  workingDirectory: string | undefined,
  currentRequest: string,
): string[] {
  if (!workingDirectory?.trim() || !REVISION_REQUEST_RE.test(currentRequest)) return [];
  try {
    if (!statSync(workingDirectory).isDirectory()) return [];
  } catch {
    return [];
  }
  const currentNames = new Set(namedDeliverableFiles(currentRequest).map((name) => name.toLowerCase()));
  const priorVisibleUsers = messages
    .filter((message) => message.role === 'user' && !message.isMeta && message.visibility !== 'rewound' && typeof message.content === 'string')
    .map((message) => extractUserRequest(message.content).trim())
    .filter((text) => text && text !== currentRequest.trim());
  if (priorVisibleUsers.length === 0) return [];
  const missing = new Set<string>();
  for (const priorText of priorVisibleUsers) {
    for (const name of findMissingRequestedOutputsOnDisk(priorText, workingDirectory, [], { allowPreexistingOnDisk: true })) {
      if (!currentNames.has(name.toLowerCase())) missing.add(name);
    }
  }
  return [...missing];
}

/**
 * 判别一个落盘文件相对于用户原始请求是否属于过程脚本、检查目录产物或同名异格式替代稿（NEO-090 / NEO-062 / NEO-088）。
 * 被判为 true 时，宿主侧应将其降级为 `role: 'material'`，避免占据正式交付区。
 */
export function isSubstituteOrProcessFileForRequest(filePath: string, request: string | undefined): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  const fileName = segments.at(-1) ?? basename(filePath);
  const lowerName = fileName.toLowerCase();
  const ext = extname(lowerName);
  const stem = ext ? lowerName.slice(0, -ext.length) : lowerName;

  const normalizedLower = normalized.toLowerCase();
  const requestedNames = request ? namedDeliverableFiles(request) : [];
  const requestedLower = new Set(requestedNames.map((name) => name.toLowerCase()));
  // 用户明确点名要这个文件本身时，绝不降级
  for (const req of requestedLower) {
    if (req.includes('/')) {
      if (normalizedLower === req || normalizedLower.endsWith(`/${req}`)) return false;
    } else if (lowerName === req) {
      return false;
    }
  }

  // 1. 过程/脚本/日志文件（未点名）
  if (SCRIPT_EXTENSIONS.has(ext) || PROCESS_SCRIPT_EXTRA_EXTENSIONS.has(ext)) return true;

  // 2. 位于检查/帧/渲染预览/草稿等中间目录下的文件（未点名）
  const dirSegments = segments.slice(0, -1).map((segment) => segment.toLowerCase());
  if (dirSegments.some((segment) => PROCESS_DIRECTORY_SEGMENTS.has(segment))) return true;

  // 3. 常见过程提纲 / 联系表 / 诊断报告文件（未点名）
  if (PROCESS_BASENAME_RE.test(lowerName)) return true;

  if (!request) return false;

  // 4. 同名异格式替代稿：用户明确要 moon.png，模型却写了 moon.svg（且没要 moon.svg）
  for (const requested of requestedLower) {
    const reqBase = basename(requested);
    const reqExt = extname(reqBase);
    const reqStem = reqExt ? reqBase.slice(0, -reqExt.length) : reqBase;
    if (reqStem && reqStem === stem && reqExt !== ext) {
      return true;
    }
  }

  // 5. 演示稿导出中间 PDF：用户明确要求 .pptx 且未提 PDF，转换生成的 .pdf 属于过程文件
  if (ext === '.pdf' && requestedNames.some((name) => /\.pptx?$/i.test(name)) && !/\bpdf\b/i.test(request)) {
    return true;
  }

  return false;
}

function lastRealUserIndex(
  messages: readonly Pick<Message, 'role' | 'content' | 'isMeta' | 'visibility' | 'timestamp' | 'metadata'>[],
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (
      message.role === 'user'
      && !message.isMeta
      && message.visibility !== 'rewound'
      && typeof message.content === 'string'
      && !isBackgroundWakeMessage(message)
    ) {
      return i;
    }
  }
  return -1;
}

export function isCompletedBackgroundWake(message: Pick<Message, 'role' | 'content' | 'metadata'>): boolean {
  if (message.role !== 'user') return false;
  const isWake = isBackgroundWakeMessage(message) || message.metadata?.relayedInput?.source === 'background-wake';
  if (!isWake) return false;
  const content = typeof message.content === 'string' ? message.content.trim() : '';
  if (!content || FAILED_WAKE_PROMPT_RE.test(content)) return false;
  const unverifiedLeads = Object.values(SESSION_TASK_UNVERIFIED_REPORT_LEAD);
  return !unverifiedLeads.some((lead) => content.includes(lead));
}

function collectCurrentTurnOutputAttribution(ctx: RuntimeContext): {
  written: Set<string>;
  hasProducingAction: boolean;
  turnStartedAt: number | undefined;
} {
  const messages = ctx.messages ?? [];
  const userIndex = lastRealUserIndex(messages);
  const turnMessages = userIndex >= 0 ? messages.slice(userIndex) : messages;
  const userTimestamp = userIndex >= 0 ? messages[userIndex]?.timestamp : undefined;
  const ctxTurnStart = ctx.turn?.turnStartTime;
  const turnStartedAt = typeof userTimestamp === 'number' && Number.isFinite(userTimestamp) && userTimestamp > 0
    ? userTimestamp
    : typeof ctxTurnStart === 'number' && Number.isFinite(ctxTurnStart) && ctxTurnStart > 0
      ? ctxTurnStart
      : undefined;

  const written = new Set<string>();
  const addWritten = (raw: unknown) => {
    if (typeof raw !== 'string' || !raw.trim()) return;
    const resolvedPath = resolve(ctx.workingDirectory, raw.trim());
    written.add(resolvedPath.normalize('NFC'));
    const realPath = safeRealpath(resolvedPath);
    if (realPath) written.add(realPath);
  };

  for (const file of runTouchedPathValues(messages, ctx.nudgeManager, [], true)) {
    addWritten(file);
  }
  if (turnStartedAt !== undefined && typeof ctx.nudgeManager?.getModifiedFilesSince === 'function') {
    for (const file of ctx.nudgeManager.getModifiedFilesSince(turnStartedAt)) {
      addWritten(file);
    }
  }

  const toolNamesById = new Map<string, string>();
  for (const message of turnMessages) {
    for (const call of message.toolCalls ?? []) {
      toolNamesById.set(call.id, call.name.toLowerCase());
    }
  }

  let hasProducingToolCall = false;
  let hasBackgroundWake = false;
  for (let i = 0; i < turnMessages.length; i++) {
    const message = turnMessages[i];
    if (i > 0 && isCompletedBackgroundWake(message)) {
      hasBackgroundWake = true;
    }
    for (const call of message.toolCalls ?? []) {
      if (DELIVERABLE_PRODUCING_TOOLS.has(call.name.toLowerCase())) {
        hasProducingToolCall = true;
      }
    }
    for (const result of message.toolResults ?? []) {
      if (!result.success) continue;
      const toolName = toolNamesById.get(result.toolCallId);
      if (toolName && DELIVERABLE_PRODUCING_TOOLS.has(toolName)) {
        hasProducingToolCall = true;
      }
      if (Array.isArray(result.metadata?.changedFiles)) result.metadata.changedFiles.forEach(addWritten);
      addWritten(result.outputPath);
      addWritten(result.metadata?.outputPath);
      if (toolName && DELIVERABLE_PRODUCING_TOOLS.has(toolName)) {
        addWritten(result.metadata?.filePath);
      }
      if (!isReadOnlyArtifactTool(toolName)) {
        for (const artifact of collectToolArtifactsFromMetadata(result.metadata)) {
          if (!isReadOnlyArtifactTool(artifact.sourceTool)) {
            addWritten(artifact.path);
          }
        }
      }
    }
    if (message.role !== 'user' && Array.isArray(message.artifacts)) {
      for (const artifact of message.artifacts) {
        const candidatePath = (artifact as { path?: unknown }).path;
        addWritten(candidatePath);
      }
    }
  }

  return {
    written,
    hasProducingAction: written.size > 0 || hasProducingToolCall || hasBackgroundWake,
    turnStartedAt,
  };
}

export async function stoppedFileSummary(
  ctx: RuntimeContext,
  request: string,
  english: boolean,
  reply = '',
  options?: { trustAttributedFreshDiskFiles?: boolean },
): Promise<string> {
  if (ctx.channelGuest || !ctx.workingDirectory) return '';
  const analysis = analyzeRequestedOutputs(request);
  if (analysis.isReadOnlyVerification) return '';
  const names = analysis.targetFiles;
  if (names.length === 0) return '';
  const { written, hasProducingAction, turnStartedAt } = collectCurrentTurnOutputAttribution(ctx);
  const resolvedRoot = resolve(ctx.workingDirectory).normalize('NFC');
  const realRoot = safeRealpath(resolvedRoot);
  const trustFreshAttributed = options?.trustAttributedFreshDiskFiles === true;
  const lines = (await Promise.all(names.slice(0, TURN_OUTCOME.MAX_DELIVERABLE_CLAIMS).map(async name => {
    const file = resolve(ctx.workingDirectory, name);
    const unverified = english ? 'not verified' : '未核实';
    if (!isWithinDirectory(file, resolvedRoot)) {
      if (reply.includes(name + ' · ')) return '';
      return '- ' + name + ' · ' + unverified;
    }
    const normalizedFile = file.normalize('NFC');
    const realFile = realRoot ? resolve(realRoot, name).normalize('NFC') : undefined;
    const stat = await lstat(file).catch(() => undefined);
    const existsNonEmpty = Boolean(stat?.isFile() && stat.size > 0);
    const inWritten = written.has(normalizedFile) || (realFile !== undefined && written.has(realFile));
    const freshFromCurrentTurnProducer = trustFreshAttributed
      && existsNonEmpty
      && hasProducingAction
      && turnStartedAt !== undefined
      && (stat?.mtimeMs ?? 0) >= turnStartedAt;
    if (trustFreshAttributed && existsNonEmpty && (inWritten || freshFromCurrentTurnProducer)) {
      // 仅在目标规范路径真实落盘非空且具备本轮归属证据（本轮写入账/产物路径，或本轮执行过真实生成工具/后台任务且 mtimeMs >= turnStartedAt）时确认交付
      if (reply.includes(name)) return '';
      return '- [' + name + '](!open:' + name + ')';
    }
    const alreadyCovered = reply.includes(name) && ((inWritten && existsNonEmpty) || reply.includes(name + ' · '));
    if (alreadyCovered) return '';
    if (!inWritten || !existsNonEmpty) return '- ' + name + ' · ' + unverified;
    return '- [' + name + '](!open:' + name + ') · ' + (english ? 'written, checks incomplete' : '已写入，未完成检查');
  }))).filter(Boolean);
  const missingOriginals = findMissingPriorTurnOriginals(ctx.messages, ctx.workingDirectory, request);
  for (const orig of missingOriginals) {
    if (!reply.includes(orig)) {
      lines.push('- ' + orig + ' · ' + (english ? 'earlier-turn original missing' : '首版原件缺失'));
    }
  }
  if (/附上|附带|随附/.test(request) && /对照|对比/.test(request)) {
    const normalized = (text: string) => text.replace(/\s+/g, '').toUpperCase();
    for (const label of ['原网页', '原PPTX']) {
      if (normalized(request).includes(label) && !normalized(reply).includes(label)) {
        lines.push('- ' + label + ' · 未核实');
      }
    }
  }
  if (!lines.length) return '';
  return '\n\n' + lines.join('\n');
}

export function requestedOutputs(
  request: string,
  options?: {
    workingDirectory?: string;
    messages?: readonly Pick<Message, 'role' | 'content' | 'isMeta' | 'visibility'>[];
  },
): string {
  const analysis = analyzeRequestedOutputs(request);
  const files = analysis.isReadOnlyVerification ? [] : analysis.targetFiles;
  const missingOriginals = options?.messages
    ? findMissingPriorTurnOriginals(options.messages, options.workingDirectory, request)
    : [];
  const parts: string[] = [];
  if (files.length >= 2) {
    parts.push(
      'Reconcile the entire user request, including prior turns and any interrupted work. '
      + 'For each requested output (including originals requested for comparison), report a verified link or explicitly say missing, failed or pending. '
      + 'Do not count inputs, process scripts, or substitute formats as completed outputs. Check these filenames from the request: '
      + files.join(', ') + '.',
    );
  }
  if (missingOriginals.length > 0) {
    parts.push(
      'Earlier-turn originals missing on disk: ' + missingOriginals.join(', ') + '. '
      + 'Preserve any existing original files unchanged, and either produce or explicitly report these missing earlier-turn originals.',
    );
  }
  return parts.length ? '\n' + parts.join('\n') : '';
}

export function lastUserText(ctx: RuntimeContext): string {
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    const message = ctx.messages[i];
    if (message.role === 'user' && !message.isMeta && message.visibility !== 'rewound' && typeof message.content === 'string') return extractUserRequest(message.content);
  }
  return '';
}

function isReadOnlyMention(analysis: RequestedOutputsAnalysis): boolean {
  if (analysis.isReadOnlyVerification) return true;
  const hasProduceVerb = /制作|生成|创建|做|导出|保存|另存|输出|交付|改稿|修订|修改|写|绘制|录制|裁剪|合成|\b(?:create|make|produce|generate|export|save|deliver|write|build|edit|revise|render|record|trim|draw)\b/i.test(analysis.maskedFullText);
  return !hasProduceVerb;
}

export async function failedOutputSummary(ctx: RuntimeContext): Promise<string> {
  if (!ctx.workingDirectory || ctx.channelGuest || ctx.unattendedTurn || !ctx.messages?.length) return '';
  const request = lastUserText(ctx);
  if (!request) return '';
  const analysis = analyzeRequestedOutputs(request);
  if (isReadOnlyMention(analysis)) return '';
  const names = analysis.targetFiles;
  if (names.length < 1) return '';
  return (await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request))).trim();
}

export async function reconcileFinalOutputs(ctx: RuntimeContext, message: Message): Promise<void> {
  if (!message.content.trim() || !ctx.workingDirectory || ctx.channelGuest) return;
  const request = lastUserText(ctx);
  if (!request) return;
  const analysis = analyzeRequestedOutputs(request);
  if (isReadOnlyMention(analysis)) return;
  const names = analysis.targetFiles;
  const missingOriginals = findMissingPriorTurnOriginals(ctx.messages, ctx.workingDirectory, request);
  if (names.length < 2 && missingOriginals.length === 0) return;
  const extra = await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request), message.content, { trustAttributedFreshDiskFiles: true });
  if (!extra) return;
  message.content += extra;
  if (message.contentParts?.length) message.contentParts = [...message.contentParts, { type: 'text', text: extra }];
  delete message.responsesOutput;
}
