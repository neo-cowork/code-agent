import { readSlideText } from './readSlideText';
// ============================================================================
// Read (P0-6.3 Batch 1 — file-core: native ToolModule rewrite)
//
// 旧版: src/host/tools/file/read.ts (legacy Tool + wrapLegacyTool)
// 改造点：
// - 4 参数签名 (args, ctx, canUseTool, onProgress)
// - inline canUseTool 闸门 + onProgress 事件
// - 走 ctx.logger（不 import services/infra/logger）
// - 行为保真：
//   * offset/limit 按行分页（1-indexed，默认 offset=1, limit=2000）
//   * file_path 内嵌参数兼容（"file offset=N limit=N" / "file lines 7-9" 等）
//   * 每行 6 位对齐行号（cat -n 风格），超长行截断到 2000 字符
//   * endLine < 总行数时 fail-loud：已读行数、未读行数、下一次 offset，并以 "... (N more lines)" 收尾
//   * 二进制格式：xlsx/docx/pdf 重定向到专用工具；图片/压缩包/音视频/wasm/
//     数据库/原生库返回短拒绝（见 binaryNotText.ts，不解码）
//   * fileReadTracker.recordRead 记录（mtime + size，供 Edit 做外改检测）
//   * dataFingerprintStore.recordFact 提取文件指纹
//   * ENOENT 明确错误码
// ============================================================================

import { READ_SCAN } from '../../../../shared/constants/readScan';
import { pageSlides } from './pageSlides';
import { pageText } from './pageText';
import { scanText, SourceNotOpened } from './scanText';
import * as fs from 'fs/promises';
import * as path from 'path';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
  ProgramPort,
} from '../../../protocol/tools';
import { makeEvidenceRef } from '../../../../shared/contract/evidence';
import { computeContentDigest, fileReadTracker } from '../../fileReadTracker';
import { buildExpiredChatUploadResult, confineEvalPath, filePermissionCode, isChatUploadPath } from '../../file/pathUtils';
import { guardUnattendedInputPath, parseEmbeddedParams, resolveInputPath } from '../../utils/resolveInputPath';
import { getFileMutationActorId } from './fileMutationIdentity';
import { extractFileFacts, dataFingerprintStore } from '../../dataFingerprint';
import { createFileArtifact } from '../../artifacts/artifactMeta';
import { readSchema as schema } from './read.schema';
import { binaryRefusalForExtension, guardBinaryNotText, isMediaPath } from './binaryNotText';
import { decodeGb18030, decodeUtf8, TextDecodeError } from '../../../utils/decodeText';

/** 默认按 UTF-8 读；坏字节显示为 U+FFFD 时在结果顶部告知，由模型决定是否用 encoding: 'gbk' 重读（不做编码猜测） */
const invalidUtf8ReadNotice = (count: number): string =>
  `[此文件有 ${count} 处不是合法 UTF-8 的字节（已显示为 \uFFFD）。如果它是 GBK/GB18030 编码（如国内 Excel 导出的 CSV、旧 Windows 文本），请用 encoding: 'gbk' 重新读取。]\n`;

const DEFAULT_OFFSET = 1;
const DEFAULT_LIMIT = 2000;
const MAX_LINE_WIDTH = 2000;

/** 超长行截断必须说出没返回的字符数，不能只留一个省略号。 */
function formatReadLine(line: string, lineNum: number): string {
  const paddedNum = String(lineNum).padStart(6, ' ');
  if (line.length <= MAX_LINE_WIDTH) return `${paddedNum}\t${line}`;
  const unread = line.length - MAX_LINE_WIDTH;
  return `${paddedNum}\t${line.substring(0, MAX_LINE_WIDTH)}... [line truncated; ${unread} chars on this line were not returned]`;
}

/**
 * 窗口没盖住文件结尾时的 fail-loud 尾标。
 * 末行必须仍是 "... (N more lines)"，survivorManifest 靠这个收尾判断截断。
 */
function incompleteReadNotice(
  shownStart: number,
  shownEnd: number,
  totalLines: number,
  encoding: 'utf-8' | 'gbk',
): string {
  const shown = shownEnd - shownStart + 1;
  const unread = totalLines - shownEnd;
  const nextOffset = shownEnd + 1;
  const continueArgs = encoding === 'gbk' ? `offset=${nextOffset}, encoding: 'gbk'` : `offset=${nextOffset}`;
  const unreadLabel = unread === 1
    ? '1 line remains unread and was not returned.'
    : `${unread} lines remain unread and were not returned.`;
  return (
    `\n\n[Read incomplete] Showed lines ${shownStart}-${shownEnd} (${shown} lines). ` +
    `${unreadLabel} ` +
    `Continue with Read ${continueArgs} and an explicit limit. ` +
    `Do not treat this result as the whole file.\n` +
    `... (${unread} more lines)`
  );
}

async function scanRead(
  file: string, args: Record<string, unknown>, ctx: ToolContext, encoding: 'utf-8' | 'gbk',
  start: number, limit: number | undefined,
): Promise<ToolResult<string>> {
  const options = args.scan as Record<string, unknown>;
  const literal = options?.literal;
  const cursor = options?.cursor;
  const end = limit === undefined ? null : start - 1 + limit;
  if (!ctx.sessionId?.trim() || typeof literal !== 'string' || !literal || literal.length > READ_SCAN.literalLength ||
      /[\r\n]/.test(literal) || /[\uD800-\uDFFF]/u.test(literal) ||
      Object.keys(options).some(key => key !== 'literal' && key !== 'cursor') ||
      (cursor !== undefined && (typeof cursor !== 'string' || !cursor)) ||
      !Number.isSafeInteger(start) || start < 1 ||
      (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(end)))) {
    return { ok: false, code: 'INVALID_ARGS', error: 'Scan incomplete: invalid literal, cursor, session or line range' };
  }
  try {
    // Avoid blocking on a FIFO even in the magic-byte probe.
    if (!(await fs.stat(file)).isFile()) throw new Error('SCAN_UNSUPPORTED_SOURCE');
    const refusal = await guardBinaryNotText(file, '', ctx.requestToolNames, true);
    if (refusal) return refusal;
    ctx.abortSignal.throwIfAborted();
    const { result: { hits, ...coverage }, canonical, lines } =
      await scanText({ file, encoding, start, end, literal, cursor }, ctx);
    ctx.abortSignal.throwIfAborted();
    // Never put raw lines in metadata or grant an Edit read receipt for a search.
    const data = {
      kind: 'matching_lines', ...coverage,
      counting: 'case-sensitive, non-overlapping, 1-based UTF-16 columns',
      positionsTruncated: hits.some(hit => hit.occurrences > READ_SCAN.previewColumns),
      hits: hits.map(hit => {
        const columns: number[] = [];
        for (const column of hit.columns()) {
          columns.push(column);
          if (columns.length === READ_SCAN.previewColumns) break;
        }
        return { line: hit.line, columns, occurrences: hit.occurrences };
      }),
    };
    if (!ctx.program) return { ok: true, output: JSON.stringify(data) };
    return { ok: true, output: '', page: ctx.program.page(data, {
      file: canonical, snapshot: coverage.snapshot, ranges: coverage.pageRanges, covered: coverage.coveredRanges,
      next: coverage.next, total: coverage.termination === 'EOF' ? lines : undefined,
    }) };
  } catch (err) {
    const errno = (err as NodeJS.ErrnoException).code;
    const code = ctx.abortSignal.aborted ? 'ABORTED' :
      err instanceof Error && /^SCAN_[A-Z_]+$/.test(err.message) ? err.message : errno || 'SCAN_IO_ERROR';
    if (code === 'ENOENT' && isChatUploadPath(file)) return buildExpiredChatUploadResult(file);
    if (code !== 'ABORTED') ctx.logger.warn('Read scan incomplete', { code });
    return { ok: false, code, ...notStarted(err), error: JSON.stringify({
      state: 'incomplete', code, unreadRanges: [[start, end]], restart: true,
      ...(code === 'SCAN_INVALID_ENCODING' && encoding === 'utf-8' ? { hint: 'If GBK, retry with encoding: gbk' } : {}),
    }) };
  }
}

const notStarted = (err: unknown) => err instanceof SourceNotOpened ? { meta: { notStarted: true } } : {};

/** The lines a direct Read numbers and clips, whole and before any formatting. */
async function pageRead(
  file: string, args: Record<string, unknown>, ctx: ToolContext, program: ProgramPort,
  encoding: 'utf-8' | 'gbk', start: number, limit: number,
): Promise<ToolResult<string>> {
  const { cursor } = args;
  if (!validPage(start, limit, cursor)) return { ok: false, code: 'INVALID_ARGS', error: 'Invalid line range or cursor' };
  try {
    const { data, digest, size, mtimeMs, ...source } = await pageText({ file, encoding, start, limit, cursor: cursor as string | undefined }, ctx);
    // Staged by the nested call and never published. It can only contradict an
    // older receipt, so a program cannot satisfy the model's read-before-edit rule.
    fileReadTracker.recordRead(path.resolve(file), mtimeMs, size, { digest, actorId: getFileMutationActorId(ctx) });
    return { ok: true, output: '', page: program.page(data, {
      ...source, ...(data.invalidSequences ? { flaws: ['INVALID_ENCODING'] } : {}),
    }) };
  } catch (err) {
    return pageFailure(err, ctx);
  }
}

function validPage(start: number, limit: number, cursor: unknown): boolean {
  return Number.isSafeInteger(start) && start >= 1 && Number.isSafeInteger(limit) && limit >= 1
    && (cursor === undefined || (typeof cursor === 'string' && cursor !== ''));
}

function pageFailure(err: unknown, ctx: ToolContext): ToolResult<string> {
  const errno = (err as NodeJS.ErrnoException).code;
  const code = ctx.abortSignal.aborted ? 'ABORTED' : err instanceof TextDecodeError ? 'BINARY_FILE_NOT_TEXT' :
    err instanceof Error && /^SCAN_[A-Z_]+$/.test(err.message) ? err.message : errno || 'FS_ERROR';
  if (code !== 'ABORTED') ctx.logger.warn('Read page incomplete', { code });
  return { ok: false, code, error: code, ...notStarted(err) };
}

/** The slide lines a direct Read shows, as pages. A file that is no deck gets the direct refusal. */
async function slideRead(
  file: string, args: Record<string, unknown>, ctx: ToolContext, program: ProgramPort,
  start: number, limit: number, refusal: ToolResult<string>,
): Promise<ToolResult<string>> {
  const { cursor } = args;
  if (!validPage(start, limit, cursor)) return { ok: false, code: 'INVALID_ARGS', error: 'Invalid line range or cursor' };
  try {
    const page = await pageSlides({ file, start, limit, cursor: cursor as string | undefined }, ctx, program);
    return page ? { ok: true, output: '', page } : refusal;
  } catch (err) {
    return pageFailure(err, ctx);
  }
}

async function directSlides(file: string) {
  const handle = await fs.open(file, 'r');
  try {
    return await readSlideText(handle);
  } finally {
    await handle.close();
  }
}

class ReadHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;

  async execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    const rawPath = args.file_path;
    if (typeof rawPath !== 'string' || !rawPath) {
      return { ok: false, error: 'file_path is required and must be a string', code: 'INVALID_ARGS' };
    }

    const scanning = args.scan !== undefined;
    if (scanning && [args.offset, args.limit].some(n => n !== undefined && (!Number.isSafeInteger(n) || Number(n) < 1))) {
      return { ok: false, code: 'INVALID_ARGS', error: 'Scan requires positive integer line bounds' };
    }
    const parsed = parseEmbeddedParams(
      rawPath,
      (args.offset as number) || DEFAULT_OFFSET,
      (args.limit as number) || (scanning ? NaN : DEFAULT_LIMIT),
    );
    const encoding = scanning && args.encoding !== undefined ? args.encoding : args.encoding || 'utf-8';
    if (encoding !== 'utf-8' && encoding !== 'gbk') {
      return { ok: false, error: "encoding must be 'utf-8' or 'gbk'", code: 'INVALID_ARGS' };
    }

    const noWorkingFolder = guardUnattendedInputPath(parsed.inputPath, ctx);
    if (noWorkingFolder) return noWorkingFolder;

    const permit = await canUseTool(schema.name, args);
    if (!permit.allow) {
      return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
    }
    if (ctx.abortSignal.aborted) {
      return { ok: false, error: 'aborted', code: 'ABORTED' };
    }

    const filePath = confineEvalPath(
      resolveInputPath(parsed.inputPath, ctx.workingDir),
      ctx.workingDir,
    );

    if (ctx.program && !ctx.program.allows(filePath)) {
      return { ok: false, code: 'RUN_WORKSPACE_BOUNDARY', error: 'RUN_WORKSPACE_BOUNDARY' };
    }

    onProgress?.({ stage: 'starting', detail: `read ${path.basename(filePath)}` });

    // 二进制/结构化格式拦截 — 防止读到乱码后幻觉
    const refusal = binaryRefusalForExtension(filePath, undefined, '', ctx.requestToolNames);
    if (refusal) {
      if (path.extname(filePath).toLowerCase() === '.pptx') {
        // Slide extraction is a preview, not a literal scan. Do not silently
        // ignore scan parameters or open the deck for either calling path.
        if (scanning) return {
          ...refusal, ok: false, code: 'SCAN_UNSUPPORTED_SOURCE',
          error: 'Scan incomplete: literal scan is not supported for slide decks. Read without scan to preview slide text.',
        };
        if (ctx.program) return slideRead(filePath, args, ctx, ctx.program, parsed.offset, parsed.limit, refusal);
        const deck = await directSlides(filePath).catch(() => undefined);
        if (deck) {
          const { lines, digest } = deck;
          const start = Math.max(0, parsed.offset - 1);
          const end = Math.min(lines.length, start + parsed.limit);
          const text = lines.slice(start, end).map((line, i) => formatReadLine(line, start + i + 1)).join('\n');
          const more = end < lines.length ? incompleteReadNotice(start + 1, end, lines.length, encoding) : '';
          return {
            ok: true, output: 'Slide text only, by part name. Layout and images not inspected.\n' + text + more,
            meta: { digest, shownRange: { startLine: start + 1, endLine: end, totalLines: lines.length } },
          };
        }
      }
      // A media extension alone is not evidence that a requested output exists.
      if (isChatUploadPath(filePath) || isMediaPath(filePath)) {
        try {
          await fs.access(filePath);
        } catch (err) {
          const code = ctx.program && filePermissionCode(err);
          if (code) return { ok: false, code, error: code };
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return isChatUploadPath(filePath)
              ? buildExpiredChatUploadResult(filePath)
              : { ok: false, error: `File not found: ${filePath}`, code: 'ENOENT' };
          }
        }
      }
      return refusal;
    }
    if (scanning) {
      const result = await scanRead(filePath, args, ctx, encoding, parsed.offset,
        Number.isNaN(parsed.limit) ? undefined : parsed.limit);
      if (result.ok) onProgress?.({ stage: 'completing', percent: 100 });
      return result;
    }

    // 无后缀/改名的图片、PDF：魔数兜底
    const sniffed = await guardBinaryNotText(filePath, '', ctx.requestToolNames, ctx.program !== undefined);
    if (sniffed) return sniffed;
    if (ctx.program) return pageRead(filePath, args, ctx, ctx.program, encoding, parsed.offset, parsed.limit);

    try {
      const stats = await fs.stat(filePath);
      const raw = await fs.readFile(filePath);
      let content: string;
      let encodingNotice = '';
      if (encoding === 'gbk') {
        try {
          content = decodeGb18030(raw);
        } catch (err) {
          if (!(err instanceof TextDecodeError)) throw err;
          return {
            ok: false,
            error: `Cannot read ${filePath} as GBK: ${err.message}. Try without encoding, or the file may be binary.`,
            code: 'BINARY_FILE_NOT_TEXT',
          };
        }
      } else {
        const decoded = decodeUtf8(raw);
        content = decoded.bom ? `\uFEFF${decoded.text}` : decoded.text; // 与直接 utf-8 读取一致：BOM 留在首行
        if (decoded.invalidSequences > 0) encodingNotice = invalidUtf8ReadNotice(decoded.invalidSequences);
      }
      const digest = computeContentDigest(raw);
      const lines = content.split('\n');

      const startLine = Math.max(0, parsed.offset - 1);
      const endLine = Math.min(lines.length, startLine + parsed.limit);
      const selectedLines = lines.slice(startLine, endLine);
      const shownRange = {
        startLine: selectedLines.length > 0 ? startLine + 1 : parsed.offset,
        endLine: selectedLines.length > 0 ? endLine : Math.max(parsed.offset - 1, 0),
        totalLines: lines.length,
      };

      // 记录到 fileReadTracker（供 Edit/Write 做外改检测）
      const resolvedAbs = path.resolve(filePath);
      // N-READ-DEDUPE 的「已读范围短路」已从本 PR 撤出（09-06 ai-review 三轮各抓到一个消费方：
      // 跨会话 tracker、子代理压缩、PTC 程序化调用拿到回执而非内容）。去重要做在面向模型的
      // 消息展示层，不在工具返回值上——归 N-READ-DEDUPE 中卡重做。
      const evidenceRef = makeEvidenceRef({
        kind: 'read',
        ref: `${resolvedAbs}#L${shownRange.startLine}-L${shownRange.endLine}`,
        source: schema.name,
        digest,
        state: 'read',
        redactionStatus: 'clean',
      });
      fileReadTracker.recordRead(resolvedAbs, stats.mtimeMs, stats.size, {
        digest,
        evidenceRef,
        shownRange,
        actorId: getFileMutationActorId(ctx),
      });

      const formatted = selectedLines
        .map((line, index) => formatReadLine(line, startLine + index + 1))
        .join('\n');

      let result = formatted;
      if (endLine < lines.length) {
        result += incompleteReadNotice(startLine + 1, endLine, lines.length, encoding);
      }

      // 源数据锚定：CSV/JSON 提取 schema 指纹
      const fileFact = extractFileFacts(filePath, result);
      if (fileFact) {
        dataFingerprintStore.recordFact(fileFact);
      }

      onProgress?.({ stage: 'completing', percent: 100 });
      ctx.logger.debug('Read done', {
        filePath,
        lines: selectedLines.length,
        totalLines: lines.length,
      });
      const artifact = await createFileArtifact(filePath, schema.name, ctx, {
        kind: 'text',
        mimeType: 'text/plain',
        preview: result.slice(0, 500),
      });

      // N-CTXCURRENT: 不再上报 fileRead token 累计账——读取结果已在消息历史里，
      // 当前态构成（contextComposition）按 Read 类工具名扫历史重算。

      return {
        ok: true,
        output: `Read version digest: ${digest}\n${encodingNotice}${result}`,
        meta: {
          artifact,
          evidenceRef,
          digest,
          shownRange,
        },
      };
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e.code === 'ENOENT') {
        if (isChatUploadPath(filePath)) {
          return buildExpiredChatUploadResult(filePath);
        }
        return {
          ok: false,
          error: `File not found: ${filePath}`,
          code: 'ENOENT',
        };
      }
      return {
        ok: false,
        error: e.message ?? 'Failed to read file',
        code: 'FS_ERROR',
      };
    }
  }
}

export const readModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new ReadHandler();
  },
};
