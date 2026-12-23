import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import type { WorkspaceScope } from '../../shared/contract/project';
import type { ProgramPage, ProgramPort, ProgramRange, ProgramSource } from '../protocol/tools';
import { resolveCanonicalRunPath } from '../runtime/runContext';
import { resolveInputPath, stripEmbeddedPathParams } from './utils/resolveInputPath';

type Args = Record<string, unknown>;
type OpenRange = readonly [number, number | null];

interface Entry {
  /** Canonical path of a text source. Listings have none. */
  readonly file?: string;
  readonly query: string;
  ref?: string;
  snapshot?: string;
  ranges: readonly ProgramRange[];
  total?: number;
  /** Doubts about this version. A later clean page does not remove them. */
  flaws: readonly string[];
  /** The latest attempt failed. The next accepted page replaces this. */
  failure?: string;
  /** Since the last page, a handler could not get as far as a version. Meeting this one again settles it. */
  doubt?: string;
  targets: readonly string[];
}

/** Safe to persist: references, counts and codes, never paths or content. */
interface ProgramEvidence {
  state: 'complete' | 'partial' | 'unknown';
  calls: number;
  sourceRefs: string[];
  checked: Array<{ ref: string; kind: 'text' | 'listing'; ranges: readonly ProgramRange[]; total?: number; complete: boolean }>;
  /** A null range end is open: the source was never followed to its end. */
  unresolved: Array<{ code: string; ref?: string; ranges?: OpenRange[]; count?: number }>;
}

// Earlier pages describe a version that no longer exists.
const SUPERSEDED = new Set(['ENOENT', 'SCAN_SOURCE_CHANGED', 'SCAN_NO_PROGRESS', 'SCAN_UNSTABLE_SIZE', 'LISTING_CHANGED']);
// About the request alone, so they cast no doubt on a source already read whole.
const REQUEST_ONLY = new Set(['SCAN_INVALID_CURSOR', 'INVALID_ARGS']);

function union(ranges: readonly ProgramRange[]): ProgramRange[] {
  const merged: Array<[number, number]> = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/** What a union leaves open. Without a known total the tail stays open too. */
function missing(ranges: readonly ProgramRange[], total: number | undefined): OpenRange[] {
  const open: OpenRange[] = [];
  let expected = 1;
  for (const [from, to] of ranges) {
    if (from > expected) open.push([expected, from - 1]);
    expected = to + 1;
  }
  if (total === undefined) open.push([expected, null]);
  else if (expected <= total) open.push([expected, total]);
  return open;
}

const isWhole = (entry: Entry) => !entry.failure && !entry.doubt && !entry.flaws.length && !missing(entry.ranges, entry.total).length;

/**
 * A file as one decoding sees it. The same bytes give other lines in another
 * encoding, and slide text is not what a scan decodes, so neither answers for the other.
 */
const decoded = (file: string, query: string) => {
  const [kind, encoding] = query.split(':');
  return JSON.stringify([file, kind === 'slides' ? kind : encoding]);
};

/**
 * What one program actually read, kept by the host. A page only speaks for
 * itself. Whether the program saw everything is decided here, from the union of
 * ranges per version and from the files a finished listing named.
 */
export class ProgramCoverage {
  private readonly id = randomUUID();
  private readonly secret = randomBytes(32);
  private readonly entries = new Map<string, Entry>();
  private readonly refusals = new Set<string>();
  private readonly roots: readonly string[];

  constructor(workspace: string, private readonly cwd: string, scope?: WorkspaceScope) {
    this.roots = (scope?.roots.map(root => root.path) ?? [workspace]).map(root => resolveCanonicalRunPath(root));
  }

  /** One attempt with its final arguments. The ledger changes only on accept or fail. */
  open(name: string, args: Args) {
    let issued: { page: ProgramPage; source: ProgramSource } | undefined;
    let seen: { file: string; snapshot: string } | undefined;
    const port: ProgramPort = {
      id: this.id,
      allows: target => {
        try {
          // Works for missing paths too, so the answer never tells whether one exists.
          return this.contains(resolveCanonicalRunPath(target));
        } catch {
          return false;
        }
      },
      opened: (file, snapshot) => { seen = { file, snapshot }; },
      page: (data, source) => {
        const covered = union(source.covered);
        const observed = covered.reduce((sum, [from, to]) => sum + to - from + 1, 0);
        const { key } = this.subject(name, args, 'file' in source ? source.file : undefined);
        issued = { source, page: {
          ok: true, data,
          coverage: {
            scopeId: this.sign(key), snapshot: source.snapshot,
            state: source.next ? 'more' : source.flaws?.length ? 'unknown'
              : !missing(covered, source.total).length ? 'complete' : observed ? 'truncated' : 'unknown',
            ...(source.next ? { next: source.next } : {}),
            coveredRanges: covered, observed,
            ...(source.total === undefined ? {} : { expected: source.total }),
          },
          sourceRefs: [this.sign(key, source.snapshot)],
        } };
        return issued.page;
      },
    };
    return {
      port,
      /** By identity, not shape: a page this port did not issue means a broken handler. */
      accept: (page: unknown): ProgramPage | undefined => {
        if (!issued || issued.page !== page) return undefined;
        this.commit(name, args, issued.source, issued.page.sourceRefs[0]);
        // The program may change its copy. The ledger shares no object with it.
        return structuredClone(issued.page);
      },
      /** Leaves the target open, whatever the program does with the error. */
      fail: (code: string, ran: boolean): void => {
        const entry = this.entry(name, args, seen?.file);
        if (SUPERSEDED.has(code)) this.supersede(entry);
        // Even a rejected cursor shows which version is there now.
        else if (seen) this.supersede(entry, seen.snapshot);
        else if (ran && !REQUEST_ONLY.has(code)) for (const other of this.related(entry)) other.doubt = code;
        // What was read whole stays so while its version does.
        if (!isWhole(entry)) entry.failure = code;
      },
    };
  }

  /** The call never became an attempt on a known source. */
  refuse(code: string): void {
    this.refusals.add(code);
  }

  report(calls: number): ProgramEvidence {
    const entries = [...this.entries.values()];
    const unresolved: ProgramEvidence['unresolved'] = [...this.refusals].map(code => ({ code }));
    const wholeText = new Set<string>();
    const queries = new Map<string, Set<string>>();
    const scans = new Set<string>();
    for (const entry of entries) {
      if (entry.file === undefined) continue;
      queries.set(entry.file, (queries.get(entry.file) ?? new Set()).add(entry.query));
      if (entry.query.startsWith('scan:')) scans.add(entry.query);
      else if (isWhole(entry)) wholeText.add(decoded(entry.file, entry.query));
    }
    for (const entry of entries) {
      // Holding every line of a file, decoded the same way, also answers any search of it.
      if (isWhole(entry) || (entry.file !== undefined && wholeText.has(decoded(entry.file, entry.query)))) continue;
      const ranges = missing(entry.ranges, entry.total);
      const codes = new Set([...entry.flaws, ...(entry.failure ? [entry.failure] : []), ...(entry.doubt ? [entry.doubt] : [])]);
      for (const code of codes.size ? codes : ['UNREAD_RANGE']) {
        unresolved.push({ code, ...(entry.ref ? { ref: entry.ref } : {}), ...(ranges.length ? { ranges } : {}) });
      }
    }
    let targets = 0;
    for (const listing of entries) {
      targets += listing.targets.length;
      // Each search has to visit every listed file. Checking one file for A and
      // another for B answers neither question about the set.
      const unread = listing.targets.filter(file => {
        const seen = queries.get(file);
        return !seen || [...scans].some(query => !seen.has(query) && !wholeText.has(decoded(file, query)));
      });
      if (unread.length) {
        unresolved.push({ code: 'UNREAD_FILE', count: unread.length, ...(listing.ref ? { ref: listing.ref } : {}) });
      }
    }
    const checked: ProgramEvidence['checked'] = entries.flatMap(entry => entry.ref ? [{
      ref: entry.ref, kind: entry.file === undefined ? 'listing' : 'text', ranges: entry.ranges,
      ...(entry.total === undefined ? {} : { total: entry.total }), complete: isWhole(entry),
    }] : []);
    return {
      // Without a finished, non-empty listing the host does not know what "all" is.
      state: unresolved.length ? 'partial' : targets ? 'complete' : 'unknown',
      calls, sourceRefs: checked.map(({ ref }) => ref), checked, unresolved,
    };
  }

  private commit(name: string, args: Args, source: ProgramSource, ref: string): void {
    const entry = this.entry(name, args, 'file' in source ? source.file : undefined);
    this.supersede(entry, source.snapshot);
    entry.flaws = [...new Set([...entry.flaws, ...(source.flaws ?? [])])];
    entry.snapshot = source.snapshot;
    entry.ref = ref;
    entry.ranges = union([...entry.ranges, ...source.ranges]);
    entry.total = source.total ?? entry.total;
    entry.failure = undefined;
    if ('targets' in source) entry.targets = [...source.targets];
  }

  /** Pages of two versions never join, so every query of the old one starts over. */
  private supersede(entry: Entry, snapshot?: string): void {
    for (const other of this.related(entry)) {
      other.doubt = undefined;
      if (other.snapshot === undefined || other.snapshot === snapshot) continue;
      Object.assign(other, {
        snapshot: undefined, ranges: [], total: undefined, flaws: [],
        failure: entry.file === undefined ? 'LISTING_CHANGED' : 'SCAN_SOURCE_CHANGED',
      } satisfies Partial<Entry>);
    }
  }

  /** The entry itself and every other query of the same file. */
  private related(entry: Entry): Entry[] {
    return [...this.entries.values()].filter(other => other === entry || (entry.file !== undefined && other.file === entry.file));
  }

  private entry(name: string, args: Args, opened?: string): Entry {
    const { key, file, query } = this.subject(name, args, opened);
    const entry = this.entries.get(key) ?? { file, query, ranges: [], flaws: [], targets: [] };
    this.entries.set(key, entry);
    return entry;
  }

  private subject(name: string, args: Args, opened?: string) {
    let file: string | undefined;
    let query: string;
    if (name === 'Read') {
      file = opened ?? this.canonical(stripEmbeddedPathParams(String(args.file_path)));
      const encoding = args.encoding === 'gbk' ? 'gbk' : 'utf-8';
      const scan = args.scan as { literal?: unknown } | null | undefined;
      query = scan !== undefined ? `scan:${encoding}:${String(scan?.literal)}`
        // Read picks slide text by the name it was given, so the record does too.
        : path.extname(stripEmbeddedPathParams(String(args.file_path))).toLowerCase() === '.pptx' ? 'slides' : `text:${encoding}`;
    } else {
      query = JSON.stringify([this.canonical(typeof args.path === 'string' && args.path ? args.path : this.cwd),
        args.pattern, args.sort ?? 'path', args.respect_gitignore !== false]);
    }
    return { key: JSON.stringify([name, file, query]), file, query };
  }

  private contains(canonical: string): boolean {
    return this.roots.some(root => {
      const relative = path.relative(root, canonical);
      return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    });
  }

  private canonical(input: string): string {
    const target = resolveInputPath(input, this.cwd);
    try {
      return resolveCanonicalRunPath(target);
    } catch {
      return path.resolve(target);
    }
  }

  private sign(...parts: string[]): string {
    return createHmac('sha256', this.secret).update(JSON.stringify(parts)).digest('hex').slice(0, 32);
  }
}
