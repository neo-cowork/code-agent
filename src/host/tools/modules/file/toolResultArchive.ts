// ============================================================================
// read_tool_result_archive — read archived large tool results by ArchiveRef
// ============================================================================

import { TOOL_RESULT_SPILL } from '../../../../shared/constants/tools';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import { createVirtualArtifact } from '../../artifacts/artifactMeta';
import { getInputSanitizer } from '../../../security/inputSanitizer';
import { redactSecrets, rewriteBusinessStrings } from '../../../security/secretRedaction';
import { stripSpecialTokenLiterals } from '../../../security/untrustedContentBoundary';
import {
  resolveAndReadToolResultArchive,
  resolveArchivePermissionScope,
  resolveArchivePrincipal,
  type ToolResultArchiveRef,
} from '../../../utils/toolResultSpill';
import { toolResultArchiveSchema as schema } from './toolResultArchive.schema';

const DEFAULT_OFFSET = 1;
const DEFAULT_LIMIT = 2000;
const MAX_LIMIT = 5000;
const MAX_LINE_WIDTH = 2000;

function normalizePositiveInteger(value: unknown, fallback: number, max?: number): number {
  const parsed = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  const bounded = Math.max(1, parsed);
  return max ? Math.min(bounded, max) : bounded;
}

function normalizeNonNegativeInteger(value: unknown, fallback: number): number {
  const parsed = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(0, parsed);
}

/** Surrogate-safe character slice so chunks never split a UTF-16 surrogate pair. */
function sliceChunk(
  content: string,
  chunkOffset: number,
  chunkSize: number,
): { text: string; start: number; end: number; totalChars: number; hasMore: boolean; nextOffset?: number } {
  const totalChars = content.length;
  let start = Math.min(chunkOffset, totalChars);
  // If start lands on a low surrogate, step back one code unit so the pair stays intact.
  if (start > 0 && start < totalChars) {
    const code = content.charCodeAt(start);
    if (code >= 0xdc00 && code <= 0xdfff) start -= 1;
  }
  let end = Math.min(totalChars, start + chunkSize);
  // If end splits a surrogate pair (ends on a high surrogate followed by a low surrogate),
  // step back when more than one code unit was selected; if chunkSize=1 started on a high
  // surrogate, advance by 1 so the pair stays intact and nextOffset strictly progresses.
  if (end > start && end < totalChars) {
    const last = content.charCodeAt(end - 1);
    const next = content.charCodeAt(end);
    if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      end = end - 1 > start ? end - 1 : end + 1;
    }
  }
  const hasMore = end < totalChars;
  return {
    text: content.slice(start, end),
    start,
    end,
    totalChars,
    hasMore,
    ...(hasMore ? { nextOffset: end } : {}),
  };
}

function formatArchiveLines(
  content: string,
  offset: number,
  limit: number,
): { output: string; lineCount: number; totalLines: number; truncatedLines: number } {
  const lines = content.split('\n');
  const startLine = Math.max(0, offset - 1);
  const endLine = Math.min(lines.length, startLine + limit);
  const selectedLines = lines.slice(startLine, endLine);
  let truncatedLines = 0;
  const output = selectedLines
    .map((line, index) => {
      const lineNumber = startLine + index + 1;
      let lineText = line;
      if (line.length > MAX_LINE_WIDTH) {
        truncatedLines += 1;
        lineText = `${line.slice(0, MAX_LINE_WIDTH)}...`;
      }
      return `${String(lineNumber).padStart(6, ' ')}\t${lineText}`;
    })
    .join('\n');

  return { output, lineCount: selectedLines.length, totalLines: lines.length, truncatedLines };
}

/** Replacing tokens in the serialized text would merge fields whose names are different tokens. */
function stripControlTokensByField(json: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  return JSON.stringify(rewriteBusinessStrings(value, (text) => stripSpecialTokenLiterals(text).text, () => {}, '$', false));
}

function redactHostPathFromRef(archiveRef: ToolResultArchiveRef): Omit<ToolResultArchiveRef, 'filePath'> & { filePath?: string } {
  if (!archiveRef.strict) return archiveRef;
  const { filePath: _omitted, ...safeRef } = archiveRef;
  return safeRef;
}

class ToolResultArchiveHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;

  async execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    const artifactId = args.artifact_id;
    if (typeof artifactId !== 'string' || artifactId.trim().length === 0) {
      return { ok: false, error: 'artifact_id is required and must be a string', code: 'INVALID_ARGS' };
    }

    const permit = await canUseTool(schema.name, args);
    if (!permit.allow) {
      return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
    }
    if (ctx.abortSignal.aborted) {
      return { ok: false, error: 'aborted', code: 'ABORTED' };
    }

    const trimmedId = artifactId.trim();
    const deniedTools = new Set((ctx.deniedToolNames ?? []).map((name) => name.trim().toLowerCase()));
    const revoked = deniedTools.has(schema.name.toLowerCase());
    onProgress?.({ stage: 'starting', detail: `archive ${trimmedId}` });

    const archive = resolveAndReadToolResultArchive(trimmedId, {
      sessionId: ctx.sessionId,
      principalId: resolveArchivePrincipal({ agentId: ctx.agentId, channelGuest: ctx.channelGuest }),
      workspace: ctx.workspaceScope?.primaryRoot ?? ctx.workspace ?? ctx.workingDir,
      permissionScope: resolveArchivePermissionScope({ toolScope: ctx.toolScope, channelGuest: ctx.channelGuest }),
      deniedToolNames: ctx.deniedToolNames,
      allowedToolNames: ctx.allowedToolNames,
      revoked,
    });
    if (!archive.ok) {
      return {
        ok: false,
        error: `Tool result archive rejected (${archive.code}): ${trimmedId}`,
        code: archive.code,
      };
    }

    const { archiveRef } = archive;
    const isTaintedArchive = archiveRef.strict === true || archiveRef.untrusted === true;
    let content = archive.content;
    if (isTaintedArchive) {
      const sanitized = getInputSanitizer().sanitize(content, schema.name, { scope: 'lenient' });
      if (sanitized.blocked) {
        return {
          ok: false,
          error: `Tool result archive content blocked by security sanitizer: ${trimmedId}`,
          code: 'ARCHIVE_CONTENT_BLOCKED',
          meta: { memoryTainted: true },
        };
      }
      content = (sanitized.strippedSpecialTokens.length > 0 ? stripControlTokensByField(content) : null)
        ?? sanitized.sanitized;
    }
    const isChunkMode = args.chunk_offset !== undefined || args.chunk_size !== undefined;

    if (isChunkMode) {
      // Later redaction sees one chunk at a time and cannot recognize a credential cut in two.
      content = redactSecrets(content);
      const chunkOffset = normalizeNonNegativeInteger(args.chunk_offset, 0);
      const chunkSize = normalizePositiveInteger(
        args.chunk_size,
        TOOL_RESULT_SPILL.ARCHIVE_CHUNK_DEFAULT_CHARS,
        TOOL_RESULT_SPILL.ARCHIVE_CHUNK_MAX_CHARS,
      );
      const chunk = sliceChunk(content, chunkOffset, chunkSize);
      const rangeLabel = chunk.start < chunk.end
        ? `${chunk.start}-${chunk.end} of ${chunk.totalChars} chars`
        : `none; chunk_offset ${chunkOffset} is at/beyond ${chunk.totalChars} chars`;
      const header =
        `Archive: ${archiveRef.artifactId}\n` +
        `Tool: ${archiveRef.toolName}\n` +
        `Reason: ${archiveRef.reason}\n` +
        `Source: ${archiveRef.sourceMessageId || archiveRef.toolCallId || 'unknown'}\n` +
        `Bytes: ${archiveRef.bytes}\n` +
        `Chunk: ${rangeLabel}${chunk.hasMore ? ` (next_offset=${chunk.nextOffset})` : ' (end)'}`;

      onProgress?.({ stage: 'completing', percent: 100 });
      return {
        ok: true,
        output: `${header}\n\n${chunk.text}`,
        meta: {
          ...(isTaintedArchive ? { memoryTainted: true } : {}),
          archiveRef: redactHostPathFromRef(archiveRef),
          chunk: {
            offset: chunk.start,
            endOffset: chunk.end,
            length: chunk.text.length,
            totalChars: chunk.totalChars,
            totalBytes: archiveRef.bytes,
            hasMore: chunk.hasMore,
            ...(chunk.nextOffset !== undefined ? { nextOffset: chunk.nextOffset } : {}),
          },
          artifact: createVirtualArtifact({
            sourceTool: schema.name,
            kind: 'process-output',
            sessionId: ctx.sessionId,
            name: archiveRef.artifactId,
            mimeType: 'text/plain',
            contentLength: content.length,
            preview: header.slice(0, 500),
            metadata: {
              artifactId: archiveRef.artifactId,
              toolName: archiveRef.toolName,
              reason: archiveRef.reason,
            },
          }),
        },
      };
    }

    const offset = normalizePositiveInteger(args.offset, DEFAULT_OFFSET);
    const limit = normalizePositiveInteger(args.limit, DEFAULT_LIMIT, MAX_LIMIT);
    const formatted = formatArchiveLines(content, offset, limit);
    const hasLines = formatted.lineCount > 0;
    const endLine = hasLines ? offset + formatted.lineCount - 1 : 0;
    const linesLabel = hasLines
      ? `${offset}-${endLine} of ${formatted.totalLines}`
      : `none; offset ${offset} is beyond ${formatted.totalLines} lines`;
    let output =
      `Archive: ${archiveRef.artifactId}\n` +
      `Tool: ${archiveRef.toolName}\n` +
      `Reason: ${archiveRef.reason}\n` +
      `Source: ${archiveRef.sourceMessageId || archiveRef.toolCallId || 'unknown'}\n` +
      `Bytes: ${archiveRef.bytes}\n` +
      `Lines: ${linesLabel}\n\n` +
      formatted.output;
    if (formatted.truncatedLines > 0) {
      output += `\n\n... (${formatted.truncatedLines} long line(s) truncated at ${MAX_LINE_WIDTH} chars; use chunk_offset/chunk_size for lossless reading)`;
    }
    if (hasLines && endLine < formatted.totalLines) {
      output += `\n\n... (${formatted.totalLines - endLine} more lines)`;
    }

    onProgress?.({ stage: 'completing', percent: 100 });
    return {
      ok: true,
      output,
      meta: {
        ...(isTaintedArchive ? { memoryTainted: true } : {}),
        archiveRef: redactHostPathFromRef(archiveRef),
        artifact: createVirtualArtifact({
          sourceTool: schema.name,
          kind: 'process-output',
          sessionId: ctx.sessionId,
          name: archiveRef.artifactId,
          mimeType: 'text/plain',
          contentLength: content.length,
          preview: output.slice(0, 500),
          metadata: {
            artifactId: archiveRef.artifactId,
            toolName: archiveRef.toolName,
            reason: archiveRef.reason,
          },
        }),
      },
    };
  }
}

export const toolResultArchiveModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new ToolResultArchiveHandler();
  },
};
