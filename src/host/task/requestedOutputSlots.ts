import { realpathSync, statSync } from 'node:fs';
import { basename, extname, relative, resolve, sep } from 'node:path';
import { appendRequestedNoneProduced, runTouchedPathValues } from '../agent/runtime/deliverableDiskCheck';
import { stateAtRunStart } from '../agent/runtime/deliverableProducedFiles';
import { isPathWithinRoot } from '../runtime/workspaceScope';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('RequestedOutputSlots');
// A format is a file extension, so a file name can supply it when the declared text is unusable.
const EXTENSION = /^[a-z0-9]+$/;
type Slot = { format: string; file?: string; edit?: true };
export type RequestedOutputs = { outputs: Slot[]; inputs: string[]; readOnly?: true };

function filename(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return;
  return value.trim().normalize('NFC');
}

function normalizeContractPath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').normalize('NFC').trim();
}

export function resolveStructuredDeliverableContract(contract: RequestedOutputs) {
  const expectedOutputs: string[] = [];
  const expectedFormats: string[] = [];
  const editTargets: string[] = [];
  const seenOutputs = new Set<string>();
  const seenFormats = new Set<string>();
  const editTargetKeys = new Set<string>();
  let hasUnnamedFormatSlot = false;
  for (const slot of contract.outputs) {
    const format = slot.format.replace(/^\./, '').toLowerCase();
    if (format && !seenFormats.has(format)) {
      seenFormats.add(format);
      expectedFormats.push(format);
    }
    if (slot.file) {
      const normalized = normalizeContractPath(slot.file);
      if (normalized) {
        const key = normalized.toLowerCase();
        if (!seenOutputs.has(key)) {
          seenOutputs.add(key);
          expectedOutputs.push(normalized);
        }
        if (slot.edit) {
          editTargetKeys.add(key);
          editTargets.push(normalized);
        }
      }
    } else {
      hasUnnamedFormatSlot = true;
    }
  }
  const hasUnnamedEditSlot = contract.outputs.some((slot) => slot.edit && !slot.file);
  const preservedInputs: string[] = [];
  const seenInputs = new Set<string>();
  for (const rawInput of contract.inputs) {
    const normalized = normalizeContractPath(rawInput);
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (editTargetKeys.has(key) || seenOutputs.has(key) || seenInputs.has(key)) continue;
    if (hasUnnamedEditSlot) {
      const inputExt = extname(normalized).slice(1).toLowerCase();
      if (inputExt && contract.outputs.some((slot) => slot.edit && !slot.file && slot.format.replace(/^\./, '').toLowerCase() === inputExt)) {
        continue;
      }
    }
    seenInputs.add(key);
    preservedInputs.push(normalized);
  }
  return {
    expectedOutputs,
    expectedFormats,
    editTargets,
    preservedInputs,
    readOnly: contract.readOnly === true && contract.outputs.length === 0,
    hasUnnamedFormatSlot,
  };
}

export function bindRequestedOutputs(args: Record<string, unknown>): RequestedOutputs | undefined {
  const outputs: Slot[] = [];
  if (Array.isArray(args.outputs)) {
    (args.outputs as unknown[]).forEach((raw, slot) => {
      // The log carries the position and the reason only, never the model's text or a file name.
      const drop = (reason: 'shape' | 'file' | 'edit' | 'format') => logger.warn('delegate_task output slot dropped', {
        event: 'deliverable_slot_dropped', slot, reason,
      });
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return drop('shape');
      const item = raw as Record<string, unknown>;
      const file = filename(item.file);
      if (item.file !== undefined && !file) return drop('file');
      if (item.edit !== undefined && typeof item.edit !== 'boolean') return drop('edit');
      const declared = filename(item.format)?.replace(/^\./, '').toLowerCase();
      // A model may describe the wanted document in `format` while still naming the file it writes.
      // The file's own extension then stands in; a usable declaration is kept as declared.
      const format = declared && EXTENSION.test(declared) ? declared : file ? extname(file).slice(1).toLowerCase() : '';
      if (!EXTENSION.test(format)) return drop('format');
      if (declared !== format) {
        logger.warn('delegate_task output format taken from the file name', { event: 'deliverable_slot_format_repaired', slot });
      }
      outputs.push({ format, ...(file ? { file } : {}), ...(item.edit ? { edit: true } : {}) });
    });
  }
  const inputs = Array.isArray(args.inputs) ? [...new Set(args.inputs.flatMap(value => filename(value) ?? []))] : [];
  const readOnly = args.read_only === true;
  if (outputs.length > 0) {
    if (readOnly) {
      logger.warn('delegate_task declared both outputs and read_only=true; ignoring read_only', {
        event: 'deliverable_binding_read_only_ignored',
        outputCount: outputs.length,
      });
    }
    return { outputs, inputs };
  }
  if (readOnly) {
    return { outputs: [], inputs, readOnly: true };
  }
  return undefined;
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
  if (binding.readOnly && binding.outputs.length === 0) {
    logger.info('close-out: skipped requested output check for read-only task', {
      event: 'deliverable_binding_read_only',
      taskId: input.taskId,
    });
    return undefined;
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
