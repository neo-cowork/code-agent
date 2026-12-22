import { extractUserRequest } from '../../../shared/utils/turnScaffold';
import type { Message } from '../../../shared/contract';
import { statSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { basename, extname, resolve } from 'node:path';
import { TURN_OUTCOME } from '../../../shared/constants/agent';
import { SCRIPT_EXTENSIONS } from '../../../shared/contract/artifactRoleRegistry';
import { runTouchedPathValues } from './deliverableDiskCheck';
import type { RuntimeContext } from './runtimeContext';

const DELIVERABLE_NAME_RE = /(?<![\p{L}\p{N}_./\\-])[\p{L}\p{N}_-]+\.(?:mp4|mov|webm|png|jpe?g|svg|pptx|html?|pdf|docx|xlsx|zip)\b/giu;
const REVISION_REQUEST_RE = /改稿|修订|二稿|新版|另存|保留原|原件不变|原稿不变|不改原|不要改原|v2\b|revise|revision|keep\s+originals?|without\s+modifying\s+the\s+original/i;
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

export function namedDeliverableFiles(request: string): string[] {
  return [...new Set(request.match(DELIVERABLE_NAME_RE) ?? [])];
}

function isInputReferenceInRequest(request: string, filename: string): boolean {
  const escaped = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 紧跟在「原片/原件/原文件/源文件/素材/附件/对照」或「把/将/从/convert/from ... 转成/into」后的源文件名，视为输入而非待生成产物
  const inputCue = new RegExp(`(?:原片|原件|原文件|源文件|源素材|素材|附件|输入文件|已有|把|将|从|读取|基于|根据|existing|source|original|attachment|attached|convert|turn|transform|from|read|inspect|based\\s+on|using)\\s*[\`"'「『(（]?${escaped}`, 'iu');
  const redirectAfter = new RegExp(`${escaped}[\`"'」』)）]?\\s*(?:转成|转为|转换成|转换为|做成|导出成|导出为|改成|into|to)\\b`, 'iu');
  const outputCue = new RegExp(`(?:生成|制作|输出|导出|交付|另存为|保存为|写入|做成|产出|create|make|produce|generate|export|save|deliver|into|as)\\s*(?:一份|一个|一张|一段|a|an|the)?\\s*[\`"'「『(（]?${escaped}`, 'iu');
  if (redirectAfter.test(request)) return true;
  return inputCue.test(request) && !outputCue.test(request);
}

/**
 * 核对用户请求中明确点名的目标交付物在盘上的缺失项（仅在工作目录真实存在时核对）。
 * 不把盘上已存在且非空的输入/已完成文件（或本轮已在子目录/指定目录落盘的同名文件）当缺失。
 */
export function findMissingRequestedOutputsOnDisk(
  request: string,
  workingDirectory: string | undefined,
  producedPaths: readonly string[] = [],
): string[] {
  if (!request.trim() || !workingDirectory?.trim()) return [];
  try {
    if (!statSync(workingDirectory).isDirectory()) return [];
  } catch {
    return [];
  }
  const names = namedDeliverableFiles(request).filter((name) => !isInputReferenceInRequest(request, name));
  if (names.length === 0) return [];
  const producedBasenames = new Set<string>();
  for (const p of producedPaths) {
    try {
      const info = statSync(p);
      if (info.isFile() && info.size > 0) producedBasenames.add(basename(p).normalize('NFC').toLowerCase());
    } catch {
      // ignore missing produced path
    }
  }
  const missing: string[] = [];
  for (const name of names.slice(0, TURN_OUTCOME.MAX_DELIVERABLE_CLAIMS)) {
    if (producedBasenames.has(name.normalize('NFC').toLowerCase())) continue;
    const filePath = resolve(workingDirectory, name);
    try {
      const info = statSync(filePath);
      if (!info.isFile() || info.size <= 0) missing.push(name);
    } catch {
      missing.push(name);
    }
  }
  return missing;
}

/**
 * 多轮改稿场景（NEO-086）：当本轮要求修订/保留原件时，检查此前轮次用户明确请求的原稿是否也在盘上齐全。
 */
export function findMissingPriorTurnOriginals(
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
    for (const name of findMissingRequestedOutputsOnDisk(priorText, workingDirectory)) {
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

  const requestedNames = request ? namedDeliverableFiles(request) : [];
  const requestedLower = new Set(requestedNames.map((name) => name.toLowerCase()));
  // 用户明确点名要这个文件本身时，绝不降级
  if (requestedLower.has(lowerName)) return false;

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
    const reqExt = extname(requested);
    const reqStem = reqExt ? requested.slice(0, -reqExt.length) : requested;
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

export async function stoppedFileSummary(
  ctx: RuntimeContext,
  request: string,
  english: boolean,
  reply = '',
  options?: { trustNonEmptyDiskFiles?: boolean },
): Promise<string> {
  if (ctx.channelGuest || !ctx.workingDirectory) return '';
  const names = namedDeliverableFiles(request).filter((name) => !isInputReferenceInRequest(request, name));
  if (names.length === 0) return '';
  const written = new Set(runTouchedPathValues(ctx.messages, ctx.nudgeManager, [], true)
    .map(file => resolve(ctx.workingDirectory, file)));
  const trustDisk = options?.trustNonEmptyDiskFiles === true;
  const lines = (await Promise.all(names.slice(0, TURN_OUTCOME.MAX_DELIVERABLE_CLAIMS).map(async name => {
    const file = resolve(ctx.workingDirectory, name);
    const unverified = english ? 'not verified' : '未核实';
    const stat = await lstat(file).catch(() => undefined);
    const existsNonEmpty = Boolean(stat?.isFile() && stat.size > 0);
    if (trustDisk && existsNonEmpty) {
      // 文件确实已在盘上非空生成（如经 Bash/Python/ffmpeg 或后台任务写出），绝不误标「未核实」
      if (reply.includes(name)) return '';
      return '- [' + name + '](!open:' + name + ')';
    }
    const alreadyCovered = reply.includes(name) && (written.has(file) || reply.includes(name + ' · '));
    if (alreadyCovered) return '';
    if (!written.has(file)) return '- ' + name + ' · ' + unverified;
    if (!existsNonEmpty) return '- ' + name + ' · ' + unverified;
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
  const files = namedDeliverableFiles(request);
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
  const names = namedDeliverableFiles(request).filter((name) => !isInputReferenceInRequest(request, name));
  if (names.length < 1) return '';
  return (await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request))).trim();
}

export async function reconcileFinalOutputs(ctx: RuntimeContext, message: Message): Promise<void> {
  if (!message.content.trim() || !ctx.workingDirectory || ctx.channelGuest) return;
  const request = lastUserText(ctx);
  if (!request || isReadOnlyMention(request)) return;
  const names = namedDeliverableFiles(request).filter((name) => !isInputReferenceInRequest(request, name));
  const missingOriginals = findMissingPriorTurnOriginals(ctx.messages, ctx.workingDirectory, request);
  if (names.length < 2 && missingOriginals.length === 0) return;
  const extra = await stoppedFileSummary(ctx, request, !/[一-鿿]/.test(request), message.content, { trustNonEmptyDiskFiles: true });
  if (!extra) return;
  message.content += extra;
  if (message.contentParts?.length) message.contentParts = [...message.contentParts, { type: 'text', text: extra }];
  delete message.responsesOutput;
}
