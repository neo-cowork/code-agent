import type { ProgramPort, ProgramRange, ToolContext } from '../../../protocol/tools';
import { READ_SCAN as limits } from '../../../../shared/constants/readScan';
import { PageCursors, pageBinding } from './pageCursors';
import { readSlideText } from './readSlideText';
import { withStableSource } from './scanText';

interface Request {
  file: string;
  start: number;
  limit: number;
  cursor?: string;
}

interface State {
  line: number;
  /** UTF-16 units of `line` already returned. */
  column: number;
  /** Last line returned to its end, or `start - 1`. */
  done: number;
}

const cursors = new PageCursors<State>();
const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;

/**
 * The slide lines a direct Read numbers, cut into pages under the same limits as
 * text pages. Undefined when the file is not a deck a direct Read could show.
 */
export async function pageSlides(req: Request, ctx: ToolContext, program: ProgramPort) {
  const result = await withStableSource(req.file, ctx, async source => {
    program.opened(source.canonical, source.snapshot);
    const binding = pageBinding(ctx, ['slides', source.source, source.snapshot, req.start, req.limit]);
    const resumed = req.cursor === undefined ? undefined : cursors.claim(binding, req.cursor);
    const deck = await readSlideText(source.handle);
    if (!deck) return undefined;
    const { lines, digest } = deck;
    // Like a text page, `limit` sizes each page and the cursor goes on to the last line.
    const end = lines.length;
    const rows: Array<{ line: number; text: string; column?: number; continues?: true }> = [];
    let { line, column, done } = resumed ?? { line: req.start, column: 0, done: req.start - 1 };
    let completed: [number, number] | undefined;
    let next: State | undefined;
    let used = 0;
    while (line <= end) {
      if (rows.length >= Math.min(req.limit, limits.programRows)) {
        next = { line, column, done };
        break;
      }
      const rest = lines[line - 1].slice(column);
      const room = limits.programChars - used;
      if (rest.length > room) {
        // A line that fits on a page of its own is never split.
        if (rows.length) {
          next = { line, column, done };
          break;
        }
        const cut = isHighSurrogate(rest.charCodeAt(room - 1)) ? room - 1 : room;
        rows.push({ line, text: rest.slice(0, cut), ...(column ? { column: column + 1 } : {}), continues: true });
        next = { line, column: column + cut, done };
        break;
      }
      rows.push({ line, text: rest, ...(column ? { column: column + 1 } : {}) });
      used += rest.length;
      completed = [completed?.[0] ?? line, line];
      done = line;
      line++;
      column = 0;
    }
    return {
      binding, next, file: source.canonical, snapshot: source.snapshot, total: lines.length,
      ranges: completed ? [completed as ProgramRange] : [],
      covered: done >= req.start ? [[req.start, done] as const] : [],
      data: {
        kind: 'slide_text', notice: 'Slide text only, by part name. Layout and images not inspected.',
        rows, version: digest, totalRows: lines.length,
      },
    };
  });
  if (!result) return undefined;
  const { binding, next, data, ...source } = result;
  return program.page(data, { ...source, ...(next ? { next: cursors.issue(binding, next) } : {}) });
}
