import path from 'node:path';
import { contractFormatExtensions, formatMatchesFileExtension, isKnownContractFormat } from '../../agent/runtime/requestedOutputs';
import type { RequestedOutputs } from '../../task/requestedOutputSlots';

type OutputSlot = RequestedOutputs['outputs'][number];

// An item keeps a format it still waits for beside its file names, written the way the card shows it.
const OPEN_FORMAT = '*.';

export function splitExpected(expected: string): { names: string[]; owed: string[] } {
  const entries = JSON.parse(expected) as string[];
  return { names: entries.filter(entry => !entry.startsWith(OPEN_FORMAT)),
    owed: entries.filter(entry => entry.startsWith(OPEN_FORMAT)).map(entry => entry.slice(OPEN_FORMAT.length)) };
}

export function joinExpected(names: readonly string[], owed: readonly string[]): string {
  return JSON.stringify([...new Set(names), ...owed.map(openFormat)]);
}

export function openFormat(format: string): string {
  return OPEN_FORMAT + format.replace(/^\./, '');
}

function resolveNamedSlot(workspace: string, file: string, candidates: readonly string[]): string | undefined {
  if (path.basename(file) !== file) {
    const target = path.resolve(workspace, file);
    return candidates.find(name => path.resolve(workspace, name) === target);
  }
  const target = file.normalize('NFC');
  return candidates.find(name => path.basename(name).normalize('NFC') === target);
}

function take(formats: string[], test: (format: string) => boolean): boolean {
  const index = formats.findIndex(test);
  if (index >= 0) formats.splice(index, 1);
  return index >= 0;
}

const unrecognised = (format: string) => !isKnownContractFormat(format);
const sameGroup = (one: string, other: string) =>
  contractFormatExtensions(one).some(extension => contractFormatExtensions(other).includes(extension));

interface SlotRound {
  workspace: string;
  /** Everything this run declared. A chat turn declares nothing. */
  outputs: readonly OutputSlot[];
  /** Formats earlier rounds left open. Only a file written in this round closes one. */
  owed: readonly string[];
  /** Files the item already has. */
  item: readonly string[];
  /** Documents this round wrote. */
  written: readonly string[];
  /** Data and scripts this round wrote. They only answer a slot that asks for their own format. */
  working: readonly string[];
  /** Declared names that were not on the item before. */
  added: number;
  /**
   * What a file the item already has can answer. While a run is open, or once it was stopped, any declared format.
   * After a failure, only a format that can be compared. A finished run must have written something for the item;
   * a silent one, which wrote nothing, answers no format at all.
   */
  phase: 'open' | 'failed' | 'finished' | 'silent';
}

/**
 * Match format-only slots to files. Returns the files that answered one, and the formats still open.
 * A declared slot and an open format can name the same file: the later round repeats what is missing.
 */
export function settleSlots({ workspace, outputs, owed, item, written, working, added, phase }: SlotRound) {
  const claim = (claimed: Set<string>, format: string, documents: readonly string[]) => {
    const free = (name: string) => !claimed.has(path.resolve(workspace, name));
    const hit = [...documents, ...working].find(name => free(name) && formatMatchesFileExtension(format, name))
      ?? (unrecognised(format) ? documents.find(free) : undefined);
    if (hit) claimed.add(path.resolve(workspace, hit));
    return hit;
  };
  const files: string[] = [];
  const open = [...owed];
  // An unrecognised name cannot be compared with another one. The next output the item has nothing for
  // takes its place, so a job renamed between rounds is not owed twice.
  for (let index = 0; index < added; index++) take(open, unrecognised);

  const used = new Set<string>();
  for (const slot of outputs) {
    const named = slot.file && resolveNamedSlot(workspace, slot.file, [...item, ...written]);
    if (named) used.add(path.resolve(workspace, named));
  }
  const unmet: string[] = [];
  const formats = outputs.filter(slot => !slot.file).map(slot => slot.format);
  // An unrecognised name accepts any document, so the recognised ones choose first.
  for (const format of [...formats.filter(isKnownContractFormat), ...formats.filter(unrecognised)]) {
    const replaces = unrecognised(format)
      ? take(open, other => other === format) || take(open, unrecognised)
      : !open.some(other => sameGroup(other, format)) && !item.some(name => formatMatchesFileExtension(format, name))
        && take(open, unrecognised);
    const waits = phase === 'silent' || (phase !== 'finished' && unrecognised(format) && (replaces || phase === 'failed'));
    const hit = claim(used, format, waits ? written : phase === 'finished' ? [...written, ...item] : [...item, ...written]);
    if (hit) files.push(hit);
    else unmet.push(format);
  }
  // Rewriting a file the item had all along is not the arrival of an unrecognised format.
  const arrived = new Set<string>();
  const fresh = written.filter(name => !item.includes(name));
  const late = open.filter(format => {
    const hit = claim(arrived, format, unrecognised(format) ? fresh : written);
    if (hit) files.push(hit);
    return !hit;
  });
  const repeated = [...late];
  return { files: [...new Set(files)], open: [...late, ...unmet.filter(format => !take(repeated, other => sameGroup(other, format)))] };
}
