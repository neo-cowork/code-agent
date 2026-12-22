import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Message, ToolCall, ToolResult } from '../../shared/contract';
import { parseReadDigest } from '../context/readResultProjection';
import { computeContentDigest, fileReadTracker } from '../tools/fileReadTracker';
import { getFileMutationActorId } from '../tools/modules/file/fileMutationIdentity';
import type { ToolExecutionResult } from '../tools/types';
import { parseEmbeddedParams, resolveInputPath } from '../tools/utils/resolveInputPath';

function latestRead(messages: Message[], parked: Message, target: string, cwd: string) {
  const reads = new Set<string>();
  let latest: ToolResult | undefined;
  for (const message of messages) {
    if (message === parked) break;
    if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) {
        if (!/^(read|read_file)$/i.test(call.name)) continue;
        const raw = call.arguments?.file_path ?? call.arguments?.path;
        if (typeof raw !== 'string' || !raw) continue;
        const { inputPath } = parseEmbeddedParams(raw, 1, 0);
        if (path.resolve(resolveInputPath(inputPath, cwd)) === target) reads.add(call.id);
      }
    } else if (message.role === 'tool') {
      for (const result of message.toolResults ?? []) {
        if (reads.delete(result.toolCallId) && result.success === true) latest = result;
      }
    }
  }
  return latest;
}

type ReadFailure = ToolExecutionResult & { success: false };

function failure(code: 'NOT_READ' | 'STALE_FILE'): ReadFailure {
  return { success: false, error: code, metadata: { code, executionStarted: false, restartReadCheck: true } };
}

/** Restore only the read evidence. The tool still checks for changes under its own lock. */
export async function restoreParkedFileRead(
  messages: Message[], parked: Message, call: ToolCall, sessionId: string, cwd: string,
): Promise<ReadFailure | undefined> {
  const write = /^(write|write_file)$/i.test(call.name);
  if (!write && !/^(edit|edit_file|multi_?edit)$/i.test(call.name)) return;
  const raw = call.arguments.file_path ?? call.arguments.path;
  if (typeof raw !== 'string' || !raw || call.arguments.force) return failure('NOT_READ');
  const target = write ? path.resolve(resolveInputPath(raw, cwd)) : path.resolve(cwd, raw);
  const read = latestRead(messages, parked, target, cwd);
  try {
    const stats = await lstat(target);
    if (!stats.isFile() || typeof read?.output !== 'string') return failure('NOT_READ');
    const recordedPath = read.metadata?.filePath;
    if (typeof recordedPath === 'string' && path.resolve(resolveInputPath(recordedPath, cwd)) !== target) {
      return failure('NOT_READ');
    }
    const header = read.output.split('\n', 1)[0].trimEnd();
    const expected = parseReadDigest(header);
    if (header !== `Read version digest: ${expected}`) return failure('NOT_READ');
    if (!expected || (read.metadata?.digest !== undefined && read.metadata.digest !== expected)) {
      return failure('NOT_READ');
    }
    const digest = computeContentDigest(await readFile(target));
    if (digest !== expected) return failure('STALE_FILE');
    // executeRecoveredLedgerTool supplies no agentId or spawnDepth (ToolExecutor root).
    const actorId = getFileMutationActorId({ sessionId, agentId: 'primary' });
    fileReadTracker.recordRead(target, stats.mtimeMs, stats.size, { actorId, digest });
  } catch (error) {
    // A prior successful Read distinguishes a deleted overwrite target from a new file.
    if (write && !read && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
    return failure('NOT_READ');
  }
}
