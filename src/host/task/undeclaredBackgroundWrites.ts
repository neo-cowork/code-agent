import { statSync } from 'node:fs';
import { extractReadFilePath } from '../agent/runtime/toolObservationSanitizers';
import { isPathWithinRoot } from '../runtime/workspaceScope';
import { basename, extname, resolve } from 'node:path';
import {
  appendRequestedNoneProduced, FORMAT_REDIRECT, requestedFormatMentions, type DeliverableDiskCheckResult,
} from '../agent/runtime/deliverableDiskCheck';
import { currentMessages } from '../agent/runtime/documentEvidenceBoundary';
import { collectDeliverableFileArtifacts } from '../tools/artifacts/collectDeliverableFileArtifacts';
import { verifyRequestedWrites } from '../agent/runtime/deliverableProducedFiles';
import { asksToRewrite, isMaterialFor, isOnlyRead } from '../agent/runtime/gluedFileNames';
import { analyzeRequestedOutputs } from '../agent/runtime/requestedOutputs';

type Check = Parameters<typeof appendRequestedNoneProduced>[1];
type Write = { id: string; path: string; start: 'present' | 'absent' };
type Decision = { reason: string; receipt?: DeliverableDiskCheckResult['requestedWrite'] };

const nameOf = (path: string) => basename(path).normalize('NFC');
const formatOf = (path: string) => requestedFormatMentions(extname(path))[0]?.format;

function oldNames(input: Check, since: number): Set<string> {
  const names = new Set<string>();
  if (input.runBaseline && !input.runBaseline.truncated) {
    for (const path of input.runBaseline.entries.keys()) names.add(nameOf(path));
  }
  for (const [path, state] of input.runStartEvidence?.entries ?? []) {
    if (state === 'present') names.add(nameOf(path));
  }
  // A bounded listing can omit a source outside the output probe formats.
  // Require a successful Read and an unchanged file predating this run.
  if (input.runBaseline?.truncated) {
    const turn = currentMessages(input.messages);
    const succeeded = new Set(turn.flatMap(message => message.toolResults ?? [])
      .filter(result => result.success).map(result => result.toolCallId));
    for (const call of turn.flatMap(message => message.toolCalls ?? [])) {
      const raw = extractReadFilePath(call);
      if (!raw || !succeeded.has(call.id)) continue;
      const path = resolve(input.workingDirectory, raw);
      if (!isPathWithinRoot(path, input.workingDirectory)) continue;
      try {
        const info = statSync(path);
        if (info.isFile() && info.birthtimeMs > 0 && info.birthtimeMs < since && info.mtimeMs < since) names.add(nameOf(path));
      } catch {
        // A vanished or unreadable source proves nothing.
      }
    }
  }
  return names;
}

/**
 * Freshness bounds for the no-binding path. In live runs `startedAt` precedes
 * the run's user message, so `anchor === startedAt` and `cutoff === startedAt - 50`
 * (coarse FS tick tolerance). When the run's user message carries an earlier
 * timestamp (such as macOS birthtime-anchored fixtures), anchor to that timestamp
 * without subtracting 50 ms below it so pre-run files stamped just before the
 * request stay rejected.
 */
export function undeclaredWriteBounds(
  messages: Check['messages'],
  startedAt?: number,
): { anchor: number; cutoff: number } | undefined {
  if (!startedAt) return undefined;
  const userTimestamp = messages.findLast(message => message.role === 'user')?.timestamp;
  const anchor = typeof userTimestamp === 'number' && Number.isFinite(userTimestamp) && userTimestamp > 0
    ? Math.min(startedAt, userTimestamp)
    : startedAt;
  return { anchor, cutoff: Math.min(startedAt - 50, anchor) };
}

export function checkUndeclaredWrites(input: Check, writes?: Write[], since?: number): Decision {
  const request = input.delegatedRequest?.normalize('NFC') ?? '';
  const analysis = analyzeRequestedOutputs(request);
  if (!request || analysis.isReadOnlyVerification || analysis.allDeliverablesNegated) return { reason: 'no_write_request' };
  const bounds = undeclaredWriteBounds(input.messages, since);
  if (!since || !bounds || !writes) return { reason: 'unverified_workspace' };
  if (!writes.length) return { reason: 'no_verified_write' };
  if (new Set(writes.map(file => file.id)).size !== writes.length) return { reason: 'aliased_write' };

  const names = writes.map(file => nameOf(file.path));
  const edit = writes.every(file => file.start === 'present');
  if (edit && !names.every(name => asksToRewrite(request, name, names, analysis))) {
    return { reason: 'unrequested_rewrite' };
  }

  const check = appendRequestedNoneProduced({ claims: [], missing: [], evidenceRefs: [] }, input);
  // Direct user turns have an existing single-artifact projection contract.
  // Delegate tasks carry relayedInput and cannot use this path.
  const turn = currentMessages(input.messages);
  const direct = check.requestedWrite;
  if (input.taskId && turn[0]?.role === 'user' && !turn[0].isMeta && !turn[0].metadata?.relayedInput
    && direct?.files.length === 1 && writes.some(file => file.start === 'absent' && file.path === direct.files[0].path)) {
    const results = turn.flatMap(message => message.toolResults ?? []);
    const artifacts = collectDeliverableFileArtifacts(results.filter(result => result.success));
    if (artifacts.some(artifact => artifact.path === direct.files[0].path)) {
      return { reason: 'direct_artifact', receipt: direct };
    }
  }

  // Mask filenames longest first. Keep only output extensions so a format in
  // a filename stem cannot create an obligation or hide a source redirect.
  const targets = new Set<string>();
  let hasSource = false;
  const namedAtStart = [...oldNames(input, since)].filter(name => request.includes(name));
  const old = namedAtStart.filter(name => !names.includes(name));
  let words = request;
  for (const name of [...names, ...old].sort((a, b) => b.length - a.length)) {
    if (!words.includes(name)) continue;
    const written = writes.find(file => nameOf(file.path) === name);
    const output = written && (edit || written.start === 'absent');
    words = words.replaceAll(name, output ? ' ' + extname(name) + ' ' : ' ');
    if (written) {
      if (!output) return { reason: 'rewritten_source' };
      targets.add(name);
      continue;
    }
    const end = request.indexOf(name) + name.length;
    const redirected = names.some(target => {
      const at = request.indexOf(target, end);
      return at >= end && FORMAT_REDIRECT.test(request.slice(end, at));
    });
    if (!redirected && !isMaterialFor(request, name, names, analysis) && !isOnlyRead(request, name, analysis)) {
      return { reason: 'untouched_target' };
    }
    hasSource = true;
  }

  const eligible = writes.filter(file => edit || file.start === 'absent').map(file => file.path);
  const files = new Map<string, { path: string; sizeBytes: number }>();
  for (const file of check.requestedWrite?.files ?? []) {
    if (!eligible.includes(file.path)) return { reason: 'unverified_path' };
    files.set(file.path, file);
  }

  // The disk checker selects one primary format. Check additional formats against the
  // same run evidence, preserving its path, plan, and named-file matching rules.
  const required = new Set<string>();
  const mentions = requestedFormatMentions(words);
  for (const [index, mention] of mentions.entries()) {
    const next = mentions[index + 1];
    if (next && FORMAT_REDIRECT.test(words.slice(mention.end, next.index))) continue;
    required.add(mention.format);
  }
  if (!files.size && !edit && required.size < 2) return { reason: 'no_requested_output' };
  for (const format of required) {
    if ([...files.keys()].some(path => formatOf(path) === format)) continue;
    const matched = verifyRequestedWrites(request, input.delegatedPlan, format, input.workingDirectory,
      bounds.anchor, eligible, input.runBaseline, input.runStartEvidence, input.taskId);
    if (!matched.length) return { reason: 'missing_format' };
    for (const file of matched) files.set(file.path, file);
  }
  if (!files.size || (edit && files.size !== writes.length)) return { reason: 'missing_name' };
  const receipt = { outcome: 'written_this_run' as const, files: [...files.values()] };
  if (edit) return { reason: 'explicit_edit', receipt };

  const delivered = new Set([...files.keys()].map(nameOf));
  if (hasSource && targets.size && targets.size === files.size
    && [...targets].every(name => delivered.has(name))) {
    return { reason: 'named_conversion', receipt };
  }

  return { reason: hasSource ? 'unverified_targets' : 'no_source' };
}
