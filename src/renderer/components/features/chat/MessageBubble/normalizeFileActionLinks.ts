import type { Nodes } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { remarkMathPandoc } from './remarkMathPandoc';
import { decodeFileActionPath, parseFileActionHref } from './fileActionHref';

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMathPandoc);
const actionSuffix = /\(!(?:open|preview)(?=[:?)])/y;
const fileActionMarkup = /\(!(?:open|preview)[:?) \t]/;
const escapedDestinationPunctuation = /\\([()\\])/g;

function findActionClose(source: string, start: number, limit: number, allowSpaces = false): number | undefined {
  let depth = 1;
  for (let pos = start; pos < limit; pos++) {
    const char = source[pos];
    if (allowSpaces && /[ \t]/.test(char)) continue;
    if (/[\s<>`]/.test(char)) return;
    if (char === '\\' && /[()\\]/.test(source[pos + 1] ?? '')) {
      pos++;
    } else if (char === '(') {
      depth++;
    } else if (char === ')' && --depth === 0) {
      return pos;
    }
  }
}

function readActionTarget(suffix: string): string | null | undefined {
  const markdown = '[]' + suffix;
  const [paragraph] = parser.parse(markdown).children;
  const link = paragraph?.type === 'paragraph' ? paragraph.children[0] : undefined;
  if (link?.type === 'link' && link.position?.end.offset === markdown.length) {
    return parseFileActionHref(link.url)?.target;
  }
}

function readActionSuffix(source: string, start: number, limit: number, label: string) {
  actionSuffix.lastIndex = start;
  if (!actionSuffix.test(source)) return;
  const firstClose = findActionClose(source, actionSuffix.lastIndex, limit);
  if (firstClose === undefined) return;

  const fallback = { end: firstClose + 1, suffix: source.slice(start, firstClose + 1) };
  if (!label.includes(')')) return fallback;
  const target = readActionTarget(fallback.suffix);
  if (target == null || !label.startsWith(target + ')')) return fallback;

  // Later closes can be part of the filename only if the full href target
  // matches the label. Compare one span at a time so long input stays linear.
  let matched = target.length;
  let close = firstClose;
  let suffix = source.slice(start, close);
  while (matched < label.length) {
    const nextClose = findActionClose(source, close + 1, limit);
    if (nextClose === undefined) return fallback;
    const span = source.slice(close, nextClose);
    const decoded = decodeFileActionPath(span.replace(escapedDestinationPunctuation, '$1'));
    if (!label.startsWith(decoded, matched)) return fallback;
    matched += decoded.length;
    suffix += '\\' + span;
    close = nextClose;
  }
  const repaired = suffix + ')';
  return readActionTarget(repaired) === label ? { end: close + 1, suffix: repaired } : fallback;
}

// A wake reply can repeat the owning folder in a relative destination.
// Repair only a direct child with a matching filename, in prose, never code.
function repairTaskLinks(text: string, folder: string): string {
  return text.replace(/(?<![!\\])\[([\p{L}\p{N}_. -]+\.[\w]+)\]\((Neo(?:-[\w-]+)?\/(?:Task|任务)_\d{4}_[^/\r\n]+)\/\1\)/gu,
    (source, file: string, directory: string) =>
      directory === folder ? `[${file}](./${encodeURIComponent(file)})` : source);
}

/** Repair malformed destinations in prose, leaving code examples and links alone. */
export function normalizeFileActionLinks(source: string, workspace?: string | null): string {
  const folder = workspace?.replace(/\\/g, '/').split('/').slice(-2).join('/');
  const taskFolder = folder && source.includes(`](${folder}/`) ? folder : null;
  if (!taskFolder && !/`\(!(?:open|preview)[:?)]|\]\(!(?:open|preview)[ \t]/.test(source)) return source;

  let cursor = 0;
  let result = '';
  const visit = (node: Nodes) => {
    if (!('children' in node) || node.type === 'link' || node.type === 'linkReference') return;
    node.children.forEach((child, index) => {
      if (child.type === 'text') {
        const start = child.position?.start.offset;
        const end = child.position?.end.offset;
        if (start === undefined || end === undefined || end <= cursor) return;
        const suffix = /(?<![!\\])\[[^\][\r\n]+\]\(!(?:open|preview)(?=[ \t])/g;
        const prose = source.slice(start, end);
        // Keep offsets in the original text while repairing links between actions.
        const appendProse = (until: number) => {
          const from = Math.max(cursor, start);
          const text = source.slice(from, until);
          result += source.slice(cursor, from) + (taskFolder ? repairTaskLinks(text, taskFolder) : text);
          cursor = until;
        };
        while (suffix.test(prose)) {
          const targetStart = start + suffix.lastIndex;
          if (targetStart <= cursor) continue;
          const close = findActionClose(source, targetStart, end, true);
          if (close === undefined) continue;
          const path = source.slice(targetStart, close).trim().replace(escapedDestinationPunctuation, '$1');
          const target = encodeURIComponent(decodeFileActionPath(path)).replace(/\(/g, '%28').replace(/\)/g, '%29');
          appendProse(targetStart);
          result += ':' + target + ')';
          cursor = close + 1;
          suffix.lastIndex = cursor - start;
        }
        if (taskFolder) appendProse(end);
        return;
      }
      if (child.type !== 'inlineCode') {
        visit(child);
        return;
      }
      const start = child.position?.start.offset;
      const end = child.position?.end.offset;
      const next = node.children[index + 1];
      const limit = node.position?.end.offset;
      if (start === undefined || end === undefined || limit === undefined
        || next?.type !== 'text' || next.position?.start.offset !== end
        || source[start - 1] === '!' || /[\r\n]/.test(source.slice(start, end))) return;

      const action = readActionSuffix(source, end, limit, child.value);
      if (!action) return;

      // An inline code label is literal, including Markdown punctuation in the filename.
      const label = child.value.replace(/[\\[\]*_~<&$`]/g, (char) => `&#${char.charCodeAt(0)};`);
      result += source.slice(cursor, start) + '[' + label + ']' + action.suffix;
      cursor = action.end;
    });
  };
  visit(parser.parse(source));
  return result + source.slice(cursor);
}

/** Keep file action destinations and examples intact through the automatic path and ticket links. */
export function autoLinkAroundFileActions(source: string, autoLink: (text: string) => string): string {
  if (!fileActionMarkup.test(source)) return autoLink(source);

  let cursor = 0;
  let result = '';
  const visit = (node: Nodes) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined
      && ((node.type === 'link' && parseFileActionHref(node.url))
        || ((node.type === 'code' || node.type === 'inlineCode') && fileActionMarkup.test(node.value)))) {
      result += autoLink(source.slice(cursor, start)) + source.slice(start, end);
      cursor = end;
      return;
    }
    if ('children' in node) node.children.forEach(visit);
  };
  visit(parser.parse(source));
  return result + autoLink(source.slice(cursor));
}
