import { existsSync } from 'node:fs';
import path from 'node:path';
import { normalizeDeliverablePath, resolveClaimedPath } from '../agent/runtime/deliverablePath';
import type { Message } from '../../shared/contract/message';
import type { CronRunDigest } from '../../shared/cronRunDigest';

export interface CronRunArtifactContext {
  messages: readonly Pick<Message, 'role' | 'toolCalls' | 'toolResults'>[];
  workingDirectory?: string;
  /** Files placed in the folder before the run (a forwarded mail's attachments): input, never this run's output. */
  inputFiles?: readonly string[];
}

/** Tools that only read the file they are given (document readers included). */
const FILE_READ_TOOLS = new Set(['read', 'read_file', 'readdocument', 'read_pdf', 'read_docx', 'read_xlsx']);

/** New run settlement only: keep model text and historical stored digests intact. */
export function filterReadOnlyCronArtifacts(digest: CronRunDigest, context: CronRunArtifactContext): CronRunDigest {
  const cwd = path.resolve(context.workingDirectory ?? '.');
  const canonicalPath = (value: string): string => path.resolve(normalizeDeliverablePath(value, cwd));
  const calls = new Map(context.messages.flatMap((message) => message.toolCalls ?? []).map((call) => [call.id, call]));
  const reads = new Set<string>((context.inputFiles ?? []).map((file) => canonicalPath(file)));
  const writes = new Set<string>();
  let hasUntrackedShellWrite = false;
  for (const message of context.messages) {
    for (const result of message.toolResults ?? []) {
      if (!result.success) continue;
      const call = calls.get(result.toolCallId);
      if (!call) continue;
      const name = call.name.toLowerCase();
      // Shell effects have no per-file provenance in these messages. Preserve
      // candidates rather than mislabel a file changed through a command as input-only.
      if (['bash', 'terminal_write', 'process', 'code_execute'].includes(name)) hasUntrackedShellWrite = true;
      const target = call.arguments.file_path ?? call.arguments.path ?? call.arguments.notebook_path;
      if (typeof target !== 'string' || !target.trim()) continue;
      if (FILE_READ_TOOLS.has(name)) reads.add(canonicalPath(target));
      if (['write', 'write_file', 'edit', 'edit_file', 'append', 'append_file', 'notebookedit'].includes(name)) {
        writes.add(canonicalPath(target));
      }
    }
  }
  const written = [...writes];
  return {
    ...digest,
    artifacts: digest.artifacts.flatMap((artifact) => {
      if (/^[a-z][a-z\d+.-]*:\/\//i.test(artifact)) return [artifact];
      // Models sometimes append an explanatory parenthesis to the artifact path.
      const unquoted = artifact.replace(/^`(.*)`$/, '$1');
      const candidates = [unquoted, unquoted.replace(/\s*(?:（[^）]*）|\([^)]*\))$/, '')];
      // Every view joins a relative name to the task folder. A file written elsewhere is stored with
      // its full path, by the same rule that let the reply name it that way.
      const inTaskFolder = (candidate: string): boolean => writes.has(canonicalPath(candidate))
        || (hasUntrackedShellWrite && existsSync(canonicalPath(candidate)));
      if (!candidates.some(inTaskFolder)) {
        const elsewhere = candidates.map((candidate) => resolveClaimedPath(candidate, written, cwd)).find((file) => writes.has(file));
        if (elsewhere) return [elsewhere];
      }
      if (hasUntrackedShellWrite) return [artifact];
      return candidates.some((candidate) => reads.has(canonicalPath(candidate)) && !writes.has(canonicalPath(candidate))) ? [] : [artifact];
    }),
  };
}
