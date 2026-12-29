import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import type { WriteRecord } from '../checkpoint/writeRecords';
import { noteUnavailable } from './itemCopies';

/** What a run knows about its own writes: its calls, and each file with the content it left there. */
export interface OwnWrites {
  calls: string[];
  files: { path: string; at: number; bytes?: Buffer }[];
}

/**
 * Whose content a file on disk holds.
 * `undefined`: the writer's own, or nobody else is on record. A command can write without leaving a record.
 * `'other'`: somebody else wrote it. A Buffer: so they did, but this is what the writer had left there before.
 */
export type FileOrigin = (file: string, digest: string) => Buffer | 'other' | undefined;

interface Writer {
  mine: (record: WriteRecord) => boolean;
  /** Writes by others count from here on. */
  since: number;
  held?: OwnWrites['files'];
  /**
   * Nobody else is working in the session any more. What the others left is then the common state of the
   * folder, and only a digest can show that one of them replaced the writer's own file.
   */
  alone?: boolean;
}

const digestOf = (content: Buffer | string) => createHash('sha256').update(content).digest('hex');

/** What a write left in a file that has been written since. The next record found it there, and the digest proves it. */
function recovered(touching: readonly WriteRecord[], write: WriteRecord | undefined): Buffer | undefined {
  if (!write?.digest) return undefined;
  const found = touching.flatMap(record => record.before ?? []).find(content => digestOf(content) === write.digest);
  return found === undefined ? undefined : Buffer.from(found);
}

function changedAfter(file: string, since: number): boolean {
  try {
    // Copying can keep an old modification time. The change time cannot be set.
    return statSync(file).ctimeMs > since;
  } catch (error) {
    noteUnavailable('artifact', error);
    return false;
  }
}

/**
 * The one place that decides who wrote a file. Runs and chat turns share a folder, so neither the
 * modification time nor the content on disk says whose result it is. The write records do.
 */
export function fileOrigins(records: readonly WriteRecord[], writer: Writer, locate: (name: string) => string | undefined): FileOrigin {
  const { mine, since, held = [], alone = false } = writer;
  const places = new Map([...records.map(record => record.file), ...held.map(file => file.path)].map(name => [name, locate(name)]));
  return (file, digest) => {
    const touching = records.filter(record => places.get(record.file) === file);
    // Only the last write of each side counts: a file can be put back to what an earlier one had left.
    const own = touching.findLast(mine);
    // A call recorded before `since` can still finish after it. Its digest gives it away.
    const others = touching.filter(record => !mine(record) && (record.at >= since || record.digest === digest));
    const last = others.at(-1);
    const kept = held.findLast(entry => places.get(entry.path) === file);
    const left = recovered(touching, own) ?? kept?.bytes;
    if (!last || !changedAfter(file, since) || own?.digest === digest || (left && digestOf(left) === digest)) return undefined;
    if (!others.some(record => record.digest === digest)) {
      // No digest settles it, so the order of the writes does.
      if (alone) return undefined;
      const proven = Math.max(own?.at ?? 0, kept?.bytes ? kept.at - 1 : kept?.at ?? 0);
      if (proven >= last.at) return undefined;
    }
    return left ?? 'other';
  };
}
