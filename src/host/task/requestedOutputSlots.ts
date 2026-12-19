import { realpathSync, statSync } from 'node:fs';
import { basename, extname, relative, resolve, sep } from 'node:path';
import { appendRequestedNoneProduced, runTouchedPathValues } from '../agent/runtime/deliverableDiskCheck';
import { stateAtRunStart } from '../agent/runtime/deliverableProducedFiles';
import { isPathWithinRoot } from '../runtime/workspaceScope';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('RequestedOutputSlots');
type Slot = { format: string; file?: string; edit?: true };
export type RequestedOutputs = { outputs: Slot[]; inputs: string[] };

function filename(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return;
  return value.trim().normalize('NFC');
}

export function bindRequestedOutputs(args: Record<string, unknown>): RequestedOutputs | undefined {
  if (!Array.isArray(args.outputs)) return;
  const outputs: Slot[] = [];
  for (const raw of args.outputs as unknown[]) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const format = filename(item.format)?.replace(/^\./, '').toLowerCase();
    const file = filename(item.file);
    if (!format || !/^[a-z0-9]+$/.test(format) || (item.file !== undefined && !file)
      || (item.edit !== undefined && typeof item.edit !== 'boolean')) continue;
    outputs.push({ format, ...(file ? { file } : {}), ...(item.edit ? { edit: true } : {}) });
  }
  if (!outputs.length) return;
  const inputs = Array.isArray(args.inputs) ? args.inputs.flatMap(value => filename(value) ?? []) : [];
  return { outputs, inputs: [...new Set(inputs)] };
}

type Check = Parameters<typeof appendRequestedNoneProduced>[1];
type FileMatch = { path: string; sizeBytes: number };

function identity(path: string): string | undefined {
  const info = statSync(path, { throwIfNoEntry: false });
  return info && `${info.dev}:${info.ino}`;
}

function candidates(input: Check, binding: RequestedOutputs, since: number) {
  const root = input.workingDirectory;
  const workspace = realpathSync(root);
  const sources = binding.inputs.map(name => resolve(root, name));
  const sourceIds = new Set(sources.filter(path => isPathWithinRoot(path, workspace)).map(identity));
  const files = [];
  for (const path of new Set(runTouchedPathValues(input.messages, undefined, [], true).map(raw => resolve(root, raw)))) {
    try {
      if (!isPathWithinRoot(path, workspace)) continue;
      const info = statSync(path, { throwIfNoEntry: false });
      if (!info?.isFile() || !info.size || info.mtimeMs < since) continue;
      const canonical = realpathSync(path);
      if (!canonical.startsWith(workspace + sep)) continue;
      const key = relative(workspace, canonical).split(sep).join('/').normalize('NFC');
      const start = stateAtRunStart(canonical, key, input.runBaseline, input.runStartEvidence);
      if (start === 'unknown') continue;
      const id = `${info.dev}:${info.ino}`;
      const source = sources.includes(path) || sourceIds.has(id);
      files.push({ id, path, sizeBytes: info.size, source, start });
    } catch {
      // A vanished or unreadable receipt cannot stand in for another file.
    }
  }
  return files;
}

export function checkBackgroundWrites(input: Check, binding?: RequestedOutputs, since?: number) {
  if (!binding) {
    logger.info('close-out: no requested output binding', { event: 'deliverable_binding_absent', taskId: input.taskId });
    return appendRequestedNoneProduced({ claims: [], missing: [], evidenceRefs: [] }, input).requestedWrite;
  }
  let available: ReturnType<typeof candidates> = [];
  try {
    if (since) available = candidates(input, binding, since);
  } catch {
    // Without a verifiable workspace and input set every slot stays unmet.
  }
  const matched: FileMatch[] = [];
  const used = new Set<string>();
  // Reserve specific paths before basenames, and basenames before unnamed format slots.
  const priority = ({ file }: Slot) => !file ? 0 : basename(file) === file ? 1 : 2;
  const ordered = binding.outputs.map((slot, index) => ({ slot, index }))
    .sort((a, b) => priority(b.slot) - priority(a.slot));
  for (const { slot: { format, file, edit }, index } of ordered) {
    const candidate = available.find(item => {
      if (used.has(item.id) || item.source !== Boolean(edit) || (edit && item.start !== 'present')) return false;
      if (extname(item.path).slice(1).toLowerCase() !== format) return false;
      if (!file) return true;
      return basename(file) === file ? basename(item.path).normalize('NFC') === file
        : item.path.normalize('NFC') === resolve(input.workingDirectory, file);
    });
    if (candidate) {
      used.add(candidate.id);
      matched[index] = { path: candidate.path, sizeBytes: candidate.sizeBytes };
    }
    logger.info('close-out: requested output', {
      event: 'deliverable_slot_check', slot: index, format, mode: edit ? 'edit' : 'output',
      met: !!candidate, ...(!candidate ? { reason: 'no_distinct_eligible_write' } : {}),
    });
  }
  const files = matched.filter(Boolean);
  if (files.length && files.length === binding.outputs.length) return { outcome: 'written_this_run' as const, files };
}
