import { basename, extname } from 'node:path';
import {
  appendRequestedNoneProduced, FORMAT_REDIRECT, requestedFormatMentions, VERB_OBJECT_BRIDGE, type DeliverableDiskCheckResult,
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

function oldNames(input: Check): Set<string> {
  const names = new Set<string>();
  if (input.runBaseline && !input.runBaseline.truncated) {
    for (const path of input.runBaseline.entries.keys()) names.add(nameOf(path));
  }
  for (const [path, state] of input.runStartEvidence?.entries ?? []) {
    if (state === 'present') names.add(nameOf(path));
  }
  return names;
}

export function checkUndeclaredWrites(input: Check, writes?: Write[], since?: number): Decision {
  const request = input.delegatedRequest?.normalize('NFC') ?? '';
  const analysis = analyzeRequestedOutputs(request);
  if (!request || analysis.isReadOnlyVerification || analysis.allDeliverablesNegated) return { reason: 'no_write_request' };
  if (!since || !writes) return { reason: 'unverified_workspace' };
  if (!writes.length) return { reason: 'no_verified_write' };
  if (new Set(writes.map(file => file.id)).size !== writes.length) return { reason: 'aliased_write' };

  const names = writes.map(file => nameOf(file.path));
  const edit = writes.every(file => file.start === 'present');
  if (edit && !names.every(name => asksToRewrite(request, name, names, analysis))) {
    return { reason: 'unrequested_rewrite' };
  }

  // Mask filenames longest first. Keep only output extensions so a format in
  // a filename stem cannot create an obligation or hide a source redirect.
  const extensions = new Set(names.map(name => extname(name).toLowerCase()));
  const namedAtStart = [...oldNames(input)].filter(name => request.includes(name));
  const old = namedAtStart.filter(name => !names.includes(name));
  let words = request;
  for (const name of [...names, ...old].sort((a, b) => b.length - a.length)) {
    if (!words.includes(name)) continue;
    const written = writes.find(file => nameOf(file.path) === name);
    const output = written && (edit || written.start === 'absent');
    words = words.replaceAll(name, output ? ' ' + extname(name) + ' ' : ' ');
    if (written) continue;
    if (!extensions.has(extname(name).toLowerCase())) continue;
    const end = request.indexOf(name) + name.length;
    const redirected = names.some(target => {
      const at = request.indexOf(target, end);
      return at >= end && FORMAT_REDIRECT.test(request.slice(end, at));
    });
    if (!redirected && !isMaterialFor(request, name, names, analysis) && !isOnlyRead(request, name, analysis)) {
      return { reason: 'untouched_target' };
    }
  }

  const check = appendRequestedNoneProduced({ claims: [], missing: [], evidenceRefs: [] }, input);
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
      since, eligible, input.runBaseline, input.runStartEvidence, input.taskId);
    if (!matched.length) return { reason: 'missing_format' };
    for (const file of matched) files.set(file.path, file);
  }
  if (!files.size || (edit && files.size !== writes.length)) return { reason: 'missing_name' };
  // A format match alone cannot establish how many files were requested.
  // Only count names on verified outputs, never an untouched source.
  const targets = [...files.keys()];
  if (!edit && !targets.some(path => request.includes(nameOf(path)))) {
    // A plan can name an image made from known inputs. It cannot turn an
    // unspecified set of outputs into a single obligation.
    const [target] = targets;
    const plannedConversion = namedAtStart.some(name => formatOf(name) === 'image')
      && input.delegatedPlan?.normalize('NFC').includes(nameOf(target));
    // For an unnamed image, reuse the disk checker's direct-object grammar.
    // Reject unparsed modifiers between the producing verb and the format.
    const first = mentions[0];
    const directImage = first?.format === 'image' && VERB_OBJECT_BRIDGE.test(words.slice(0, first.index));
    if (targets.length !== 1 || formatOf(target) !== 'image' || !(plannedConversion || directImage)) {
      return { reason: 'unverified_output_count' };
    }
    const results = currentMessages(input.messages).flatMap(message => message.toolResults ?? []);
    const artifacts = collectDeliverableFileArtifacts(results.filter(result => result.success));
    if (!artifacts.some(artifact => artifact.kind === 'image' && artifact.path === target)) {
      return { reason: 'no_image_artifact' };
    }
  }
  return { reason: edit ? 'explicit_edit' : 'complete', receipt: { outcome: 'written_this_run', files: [...files.values()] } };
}
