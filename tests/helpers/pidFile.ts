import { readFileSync } from 'node:fs';

/**
 * Reads a pid file written by a fixture or a child process, or returns null when it
 * does not yet hold a usable pid. `writeFileSync` creates the file before its content
 * lands, so waiting for the file to exist is not enough: `Number('')` is 0 and
 * `process.kill(0, …)` signals the caller's own process group. Values of 1 or less are
 * therefore rejected along with blank, partial and non-numeric content.
 * Read errors other than ENOENT are rethrown.
 */
export function readPidFile(file: string): number | null {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const pid = Number(raw.trim());
  return Number.isInteger(pid) && pid > 1 ? pid : null;
}
