import type { BigIntStats, Dirent } from 'fs';
import { readdir } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import type { GlobOptions } from 'glob';
import { minimatch } from 'minimatch';
import type { ProgramPort } from '../../../protocol/tools';
import { filePermissionCode } from '../../file/pathUtils';

type ReaddirCallback = (er: NodeJS.ErrnoException | null, entries?: Dirent[]) => void;

const OUTSIDE = 'OUTSIDE_WORKSPACE';
// The engine needs an errno to skip a path the host excluded. This is not an
// operating-system denial: nothing outside was admitted to the walk.
class OutsideWorkspace extends Error {
  readonly code = 'EACCES';
  constructor() { super(OUTSIDE); }
}
const stamp = (stat: BigIntStats) => [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join('/');

/**
 * Watches one Glob walk for everything that keeps a listing from being the whole
 * scope. The walker itself swallows these: unreadable folders come back empty and
 * folder links are skipped without a word.
 */
export class ListingAudit {
  private readonly root: string;
  private readonly folders = new Map<string, { real: string; before: string }>();
  private readonly links = new Set<string>();
  private readonly found = new Map<string, Set<string>>();
  private denial?: NodeJS.ErrnoException;

  constructor(root: string, private readonly program: ProgramPort) {
    this.root = path.resolve(root);
  }

  /** Every filesystem call the walker makes for names it was not handed by a folder. */
  get fs(): GlobOptions['fs'] {
    return { readdir: this.readdir, promises: { lstat: target => this.lstat(target) } };
  }

  /** Codes and paths relative to the listed root, in a stable order. */
  get gaps(): Array<{ code: string; paths: string[] }> {
    return [...this.found].map(([code, paths]) => ({ code, paths: [...paths].sort() }))
      .sort((a, b) => a.code < b.code ? -1 : 1);
  }

  note(code: string, target?: string): void {
    const paths = this.found.get(code) ?? new Set<string>();
    this.found.set(code, paths);
    if (target !== undefined) paths.add(path.relative(this.root, target) || '.');
  }

  private rememberDenial(error: NodeJS.ErrnoException): void {
    if (!(error instanceof OutsideWorkspace) && filePermissionCode(error)) this.denial ??= error;
  }

  private throwIfDenied(): void {
    if (this.denial) throw this.denial;
  }

  private readonly readdir = (folder: string, options: { withFileTypes: true }, cb: ReaddirCallback): void => {
    const fail = (error: NodeJS.ErrnoException) => {
      this.folders.delete(folder);
      this.rememberDenial(error);
      // The walker also probes links to files. Those are not folders that failed.
      if (error.code !== 'ENOTDIR' || folder === this.root) this.note(error instanceof OutsideWorkspace ? OUTSIDE : 'UNREADABLE_FOLDER', folder);
      cb(error);
    };
    void this.enter(folder).then(async real => {
      this.throwIfDenied();
      const entries = await new Promise<Dirent[]>((resolve, reject) => {
        readdir(real, options, (error, found) => { if (error) reject(error); else resolve(found); });
      });
      this.throwIfDenied();
      // The names came from whatever was there while reading. Drop them if that lies outside.
      const now = await fs.realpath(folder);
      if (now !== real && !this.program.allows(now)) throw new OutsideWorkspace();
      for (const entry of entries) if (entry.isSymbolicLink()) this.links.add(path.join(folder, entry.name));
      return entries;
    }).then(entries => { cb(null, entries); }, fail);
  };

  private async lstat(target: string) {
    this.throwIfDenied();
    if (target !== this.root && !this.inside(path.dirname(target))) {
      // Said before looking, so it does not reveal whether the target exists.
      this.note(OUTSIDE, target);
      throw new OutsideWorkspace();
    }
    return fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
      this.rememberDenial(error);
      throw error;
    });
  }

  private inside(folder: string): boolean {
    // A plain entry of a folder already walked cannot leave the workspace.
    return this.folders.has(folder) || (this.folders.has(path.dirname(folder)) && !this.links.has(folder))
      || this.program.allows(folder);
  }

  /**
   * Resolves every match to the file it names and drops what this program could
   * not read as a file. Each drop leaves a gap, except an alias of a folder that
   * was walked under its own name.
   */
  async settle(matches: readonly string[], pattern: string, ignore: readonly string[]) {
    // glob swallowed any errno handed to it. Do not publish those matches on a denial.
    this.throwIfDenied();
    const listed = new Set(matches.map(match => path.resolve(this.root, match)));
    const kept = new Map<string, string>();
    const walked = new Set([...this.folders.values()].map(({ real }) => real));
    for (const file of listed) {
      const parent = this.folders.get(path.dirname(file));
      // Only a walked folder vouches for the spelling of its plain entries.
      if (parent && !this.links.has(file)) kept.set(file, path.join(parent.real, path.basename(file)));
      else await this.resolve(file, kept, walked);
    }
    for (const link of this.links) {
      if (listed.has(link) || this.folders.has(link)) continue;
      const relative = path.relative(this.root, link);
      if (ignore.some(rule => minimatch(`${relative}/x`, rule, { dot: true }) || minimatch(relative, rule, { dot: true }))) continue;
      // Skip only links the pattern certainly could not have entered.
      if (!pattern.includes('./') && !path.isAbsolute(pattern) && !minimatch(relative, pattern, { partial: true })) continue;
      await this.resolve(link, undefined, walked);
    }
    for (const [folder, { before }] of this.folders) {
      const after = await fs.stat(folder, { bigint: true }).then(stamp, (error: unknown) => {
        if (filePermissionCode(error)) throw error;
      });
      if (after !== before) this.note('CHANGED_WHILE_LISTING', folder);
    }
    return kept;
  }

  /** Without `kept` only folders matter: the walker already judged file names. */
  private async resolve(file: string, kept: Map<string, string> | undefined, walked: ReadonlySet<string>): Promise<void> {
    try {
      const real = await fs.realpath(file);
      if (!this.program.allows(real)) {
        this.note(OUTSIDE, file);
        return;
      }
      const folder = (await fs.stat(real)).isDirectory();
      if (!folder) kept?.set(file, real);
      else if (!walked.has(real)) this.note('UNFOLLOWED_LINK', file);
    } catch (error) {
      if (filePermissionCode(error)) throw error;
      this.note('BROKEN_LINK', file);
    }
  }

  private async enter(folder: string): Promise<string> {
    this.throwIfDenied();
    if (!this.inside(folder)) throw new OutsideWorkspace();
    const real = await fs.realpath(folder);
    // It may have become a link since its parent was read. Read it by its own name from here on.
    const parent = this.folders.get(path.dirname(folder));
    if (real !== (parent && path.join(parent.real, path.basename(folder))) && !this.program.allows(real)) throw new OutsideWorkspace();
    // Taken before reading: any later add, remove or rename moves the folder's times.
    this.folders.set(folder, { real, before: stamp(await fs.stat(real, { bigint: true })) });
    return real;
  }
}
