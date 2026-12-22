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

const DELIVERABLE_NAME_RE = /(?<![\p{L}\p{N}_./\\-])(?:\.[\\/])?(?:[\p{L}\p{N}_-]+[\\/])*[\p{L}\p{N}_-]+\.(?:mp4|mov|webm|png|jpe?g|svg|pptx|html?|pdf|docx|xlsx|zip)(?![\p{L}\p{N}_/\\-]|\.[A-Za-z0-9_])/giu;
const STRIP_NON_RELATIVE_PATH_TOKEN_BOUNDARY = String.raw`[^\s"'` + '`' + String.raw`<>()[\]{}，。；：！？、：「」『』【】《》（）]`;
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

const QUOTED_SPAN_SPLIT_RE = /(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|「[^」\n]+」|『[^』\n]+』)/g;
const ASCII_PATH_OR_FILE_BODY = '(?:(?:\\.[\\\\/])+[A-Za-z0-9_.-]+(?:[\\\\/][A-Za-z0-9_./\\\\-]+)?|[A-Za-z0-9_.-]+[\\\\/][A-Za-z0-9_./\\\\-]+|[A-Za-z0-9_-]+\\.(?:mp4|mov|webm|png|jpe?g|svg|pptx|html?|pdf|docx|xlsx|zip)\\b)';
// 规则 A：句首或标点（允许标点后可选空白及连接/礼貌前缀）之后的明确动作/保护/禁止短语后分离紧邻 ASCII 路径/文件名
// （绝不拆分「测试2026.pdf」「设计验证v2.pdf」内部汉字）
const CJK_CLAUSE_LEAD_ACTION_BEFORE_PATH_RE = new RegExp(
  `(^|[，,。；;！!：:？?\\n]\\s*)((?:(?:并|且|并且|而且|但是?|再|然后|以及|同时|请|帮我|帮忙)\\s*)*(?:不要覆盖|不覆盖|勿覆盖|不要修改|不修改|不要改动|不改动|原样保留|保留原(?:件|稿|文件)?|不要生成|不生成|勿生成|禁止生成|不要创建|不要制作|不要输出|生成|制作|创建|输出|导出为?|保存为?|另存为?|写入|验证|校验|核验|核对|检查|测试|读取|查看|打开))(${ASCII_PATH_OR_FILE_BODY})`,
  'giu',
);
// 规则 B：仅允许纯连接词在空白或标点之后分离紧邻 ASCII 路径/文件名（如「和dist/absent.mp4」）
const CJK_CONJUNCTION_BEFORE_PATH_RE = new RegExp(
  `(^|[\\s，,、。；;！!：:？?\\n])(和|与|及|以及|还有|并|并且|或|或者)(${ASCII_PATH_OR_FILE_BODY})`,
  'giu',
);

// 子句切分：除标点与换行外，也在「且/但/不过 + 否定生成」转折边界切开，防止同句尾的「且不生成其他文件」抹掉前半句的明确报告输出
const CLAUSE_SPLIT_RE = /(?:[。！？；!?\n，,；;]+|(?=\s*(?:且|并且|而且|但是?|不过)\s*(?:不要|不|勿|禁止|无需|不用|不需要|别)))/;
const READ_ONLY_FORBIDS_MODIFY_RE = /(?:不要修改(?:文件|原文件|原稿|任何文件)?|不修改(?:文件|原文件|原稿|任何文件)?|不要改(?:动)?(?:文件|原文件|任何文件)?|只做验证|仅做验证|仅验证|只验证|do\s+not\s+modify(?:\s+(?:the|any)\s+files?)?|read[- ]?only\s+verif)/iu;
const READ_ONLY_VERIFICATION_INTENT_RE = /(?:验证|校验|核验|核对|检查|测试|审查|排查|只读|verify|verif(?:y|ication)|check|inspect|test|validate|audit|read[- ]?only)/iu;
const NEGATED_PRODUCE_CLAUSE_RE = /(?:不要|不|勿|无需|不用|不需要|禁止|别|don't|do\s+not|never)\s*(?:再|帮我)?\s*(?:生成|制作|创建|输出|导出|保存|另存为?|写入|create|make|produce|generate|export|save)/iu;
const PRESERVE_CLAUSE_RE = /(?:不要覆盖|不覆盖|勿覆盖|不要修改|不修改|不要改动|不改动|原样保留|保留原(?:件|稿)?|do\s+not\s+(?:overwrite|modify|edit)|keep|preserve)/iu;
const EXPLICIT_NEW_OUTPUT_VERB_RE = /(?:(?<![已原旧刚])(?<!已经|之前|先前|此前)(?:生成|制作|创建)|新建|另存为?|保存为|存为|导出为?|写出|写入新|\b(?:(?<!already\s)(?:create|make|produce|generate)|export)\b|save\s+as|write\s+new)/iu;
const OUTPUT_ACTION_VERB_RE = /(?:输出|\boutput\b|\bwrite\b)/iu;
const OUTPUT_FILE_FORMAT_RE = /(?:文件(?!夹)|\b(?:pdf|docx|pptx|xlsx|html?|mp4|mov|webm|png|jpe?g|svg|csv|zip|json|md|txt)\b|表格文件|文档文件|视频文件|图片文件|演示文稿|幻灯片)/iu;

function separateCjkPathBoundaries(text: string): string {
  // 严格保护引号与反引号内部内容不被改写（如 `测试2026.pdf`）
  return text
    .split(QUOTED_SPAN_SPLIT_RE)
    .map((part, idx) => (idx % 2 === 1
      ? part
      : part
          .replace(CJK_CLAUSE_LEAD_ACTION_BEFORE_PATH_RE, '$1$2 $3')
          .replace(CJK_CONJUNCTION_BEFORE_PATH_RE, '$1$2 $3')))
    .join('');
}

export function splitRequestClauses(text: string): string[] {
  return separateCjkPathBoundaries(text)
    .split(CLAUSE_SPLIT_RE)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

function collectClauseExcludedTargets(request: string): Set<string> {
  const excluded = new Set<string>();
  const affirmative = new Set<string>();
  for (const clause of splitRequestClauses(request)) {
    const files = namedDeliverableFiles(clause);
    if (files.length === 0) continue;
    if (NEGATED_PRODUCE_CLAUSE_RE.test(clause)) {
      for (const f of files) excluded.add(f);
      continue;
    }
    if (PRESERVE_CLAUSE_RE.test(clause) && !EXPLICIT_NEW_OUTPUT_VERB_RE.test(clause) && !OUTPUT_ACTION_VERB_RE.test(clause)) {
      for (const f of files) excluded.add(f);
      continue;
    }
    if (EXPLICIT_NEW_OUTPUT_VERB_RE.test(clause) || OUTPUT_ACTION_VERB_RE.test(clause)) {
      for (const f of files) affirmative.add(f);
    }
  }
  for (const f of affirmative) excluded.delete(f);
  return excluded;
}

function clauseHasNewOutputObligation(clause: string): boolean {
  const trimmed = clause.trim();
  if (!trimmed) return false;
  // 否定生成子句（如「不要生成任何文件」「不要生成 absent.mp4」「且不生成其他文件」）不构成新建交付义务
  if (NEGATED_PRODUCE_CLAUSE_RE.test(trimmed)) return false;
  if (EXPLICIT_NEW_OUTPUT_VERB_RE.test(trimmed)) return true;
  if (OUTPUT_ACTION_VERB_RE.test(trimmed)) {
    // 「输出测试结论」等纯文字输出不含文件/格式目标；「输出测试报告 report.pdf」或「输出测试结论到 report.pdf」包含明确文件目标
    const clauseFiles = namedDeliverableFiles(trimmed).filter((name) => !isInputReferenceInRequest(trimmed, name));
    if (clauseFiles.length > 0 || OUTPUT_FILE_FORMAT_RE.test(trimmed)) return true;
  }
  return false;
}

/**
 * 识别只读验证类请求（同时满足禁止修改、存在验证意图且没有任何肯定子句要求新建/另存/导出/输出新文件）。
 * 交付收尾闸与前台唤醒续派共用此单一真源，防止只读验证被误判为缺件或续派制作。
 */
export function isReadOnlyVerificationRequest(text: string): boolean {
  if (!text.trim()) return false;
  if (!READ_ONLY_FORBIDS_MODIFY_RE.test(text)) return false;
  if (!READ_ONLY_VERIFICATION_INTENT_RE.test(text)) return false;
  return !splitRequestClauses(text).some((clause) => clauseHasNewOutputObligation(clause));
}

export function namedDeliverableFiles(request: string): string[] {
  const sanitized = separateCjkPathBoundaries(
    request
      .replace(STRIP_URL_RE, ' ')
      .replace(STRIP_PROTOCOL_RELATIVE_RE, ' ')
      .replace(STRIP_HOST_PORT_RE, ' ')
      .replace(STRIP_WINDOWS_DRIVE_RE, ' ')
      .replace(STRIP_HOME_PATH_RE, ' ')
      .replace(STRIP_ABS_POSIX_PATH_RE, ' ')
      .replace(STRIP_TRAVERSAL_PATH_RE, ' '),
  );
  const results: string[] = [];
  const seen = new Set<string>();
  for (const raw of sanitized.match(DELIVERABLE_NAME_RE) ?? []) {
    const normalized = raw.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
    if (!normalized || normalized.startsWith('/')) continue;
    const segments = normalized.split('/');
    if (segments.some((segment) => !segment || segment === '.' || segment === '..')) continue;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      results.push(normalized);
    }
  }
  return results;
}

function isInputReferenceInRequest(request: string, filename: string): boolean {
  const normalizedRequest = separateCjkPathBoundaries(request);
  const escaped = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 双向边界（含目录分隔符 / 与 \）：禁止「oldabsent.mp4 不要覆盖」左邻接、
  // 「不要覆盖 absent.mp4.bak」右后缀或「不要覆盖 absent.mp4/old.png」父目录误匹配「absent.mp4」；
  // 同时允许匹配带可选 ./ 或 .\ 前缀的同一目标（如「不要覆盖 ./moon.mp4」）。
  const startBound = '(?<![\\p{L}\\p{N}_./\\\\-])';
  const endBound = '(?![\\p{L}\\p{N}_./\\\\-])';
  const fileToken = `${startBound}(?:\\.[\\\\/])*${escaped}${endBound}`;
  // 明确要求不要覆盖/不修改/保留原样的文件，必为输入文件而非待新生成的产物
  const preserveBefore = new RegExp(`(?:不要覆盖|不覆盖|勿覆盖|不要修改|不修改|不要改动|不改动|原样保留|保留原(?:件|稿)?|do\\s+not\\s+(?:overwrite|modify|edit)|keep|preserve)\\s*(?:原(?:件|稿|文件|片)?\\s*)?[\`"'「『(（]?${fileToken}`, 'iu');
  const preserveAfter = new RegExp(`${fileToken}[\`"'」』)）]?\\s*(?:不变|未修改|保持不变|原样保留|不要覆盖|不覆盖|勿覆盖|不要修改|不修改|unchanged)`, 'iu');
  if (preserveBefore.test(normalizedRequest) || preserveAfter.test(normalizedRequest)) return true;

  // 明确点名禁止生成/输出的文件（如「不要生成 absent.mp4」），不得进入待交付集合
  const negatedOutputBefore = new RegExp(`(?:不要|不|勿|无需|不用|不需要|禁止|别|don't|do\\s+not|never)\\s*(?:再|帮我)?\\s*(?:生成|制作|创建|输出|导出|保存|另存为?|写入|create|make|produce|generate|export|save)\\s*(?:任何|其他|其它|别的)?\\s*[\`"'「『(（]?${fileToken}`, 'iu');
  if (negatedOutputBefore.test(normalizedRequest)) return true;

  // 紧跟在「原片/原件/原文件/源文件/素材/附件/工作目录中的/已有的/验证/检查」或「把/将/从 ... 转成/into」后的源文件名，视为输入而非待生成产物
  const inputCue = new RegExp(`(?:原片|原件|原文件|源文件|源素材|素材|附件(?:中|里)?的?|输入文件|已有的?|已生成的?|现有|工作目录(?:中|里)?的|当前目录(?:中|里)?的|把|将|从|读取|检查|验证|校验|核验|核对|测试|查看|分析|基于|根据|existing|source|original|attachment|attached|in\\s+the\\s+working\\s+directory|convert|turn|transform|from|read|inspect|verify|validate|test|based\\s+on|using)\\s*[\`"'「『(（]?${fileToken}`, 'iu');
  const redirectAfter = new RegExp(`${fileToken}[\`"'」』)）]?\\s*(?:转成|转为|转换成|转换为|做成|导出成|导出为|改成|另存为?|into|to)\\b`, 'iu');
  const outputCue = new RegExp(`(?:(?<![已原旧刚])(?:生成|制作|创建)|输出|导出|交付|另存为?|保存为|写入|做成|产出|create|make|produce|generate|export|save|deliver|into|as)\\s*(?:一份|一个|一张|一段|a|an|the)?\\s*[\`"'「『(（]?${fileToken}`, 'iu');
  if (redirectAfter.test(normalizedRequest)) return true;
  return inputCue.test(normalizedRequest) && !outputCue.test(normalizedRequest);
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
  if (isReadOnlyVerificationRequest(request)) return [];
  try {
    if (!statSync(workingDirectory).isDirectory()) return [];
  } catch {
    return [];
  }
  const clauseExcluded = collectClauseExcludedTargets(request);
  const names = namedDeliverableFiles(request).filter((name) => !clauseExcluded.has(name) && !isInputReferenceInRequest(request, name));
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
  const clauseExcluded = collectClauseExcludedTargets(request);
  const names = namedDeliverableFiles(request).filter((name) => !clauseExcluded.has(name) && !isInputReferenceInRequest(request, name));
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
  const files = namedDeliverableFiles(request).filter((name) => !isInputReferenceInRequest(request, name));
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

function isReadOnlyMention(request: string): boolean {
  const hasProduceVerb = /制作|生成|创建|做|导出|保存|另存|输出|交付|改稿|修订|修改|写|绘制|录制|裁剪|合成|\b(?:create|make|produce|generate|export|save|deliver|write|build|edit|revise|render|record|trim|draw)\b/i.test(request);
  return !hasProduceVerb;
}

export async function failedOutputSummary(ctx: RuntimeContext): Promise<string> {
  if (!ctx.workingDirectory || ctx.channelGuest || ctx.unattendedTurn || !ctx.messages?.length) return '';
  const request = lastUserText(ctx);
  if (!request || isReadOnlyMention(request)) return '';
  const clauseExcluded = collectClauseExcludedTargets(request);
  const names = namedDeliverableFiles(request).filter((name) => !clauseExcluded.has(name) && !isInputReferenceInRequest(request, name));
  if (names.length < 1) return '';
  return (await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request))).trim();
}

export async function reconcileFinalOutputs(ctx: RuntimeContext, message: Message): Promise<void> {
  if (!message.content.trim() || !ctx.workingDirectory || ctx.channelGuest) return;
  const request = lastUserText(ctx);
  if (!request || isReadOnlyMention(request)) return;
  const clauseExcluded = collectClauseExcludedTargets(request);
  const names = namedDeliverableFiles(request).filter((name) => !clauseExcluded.has(name) && !isInputReferenceInRequest(request, name));
  const missingOriginals = findMissingPriorTurnOriginals(ctx.messages, ctx.workingDirectory, request);
  if (names.length < 2 && missingOriginals.length === 0) return;
  const extra = await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request), message.content, { trustAttributedFreshDiskFiles: true });
  if (!extra) return;
  message.content += extra;
  if (message.contentParts?.length) message.contentParts = [...message.contentParts, { type: 'text', text: extra }];
  delete message.responsesOutput;
}
