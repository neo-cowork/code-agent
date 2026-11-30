import type { Nodes } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { remarkMathPandoc } from './remarkMathPandoc';
import { parseFileActionHref } from './fileActionHref';

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMathPandoc);
const actionSuffix = /\(!(?:open|preview)(?=[:?)])/y;
const fileActionMarkup = /\(!(?:open|preview)[:?)]/;

function destinationEnd(source: string, start: number, limit: number): number | undefined {
  actionSuffix.lastIndex = start;
  if (!actionSuffix.test(source)) return;

  let depth = 1;
  for (let pos = actionSuffix.lastIndex; pos < limit; pos++) {
    const char = source[pos];
    if (/[\s<>`]/.test(char)) return;
    if (char === '\\' && /[()\\]/.test(source[pos + 1] ?? '')) {
      pos++;
    } else if (char === '(') {
      depth++;
    } else if (char === ')' && --depth === 0) {
      return pos + 1;
    }
  }
}

/** Repair an inline code label followed by a file action destination in prose. */
export function normalizeFileActionLinks(source: string): string {
  if (!/`\(!(?:open|preview)[:?)]/.test(source)) return source;

  let cursor = 0;
  let result = '';
  const visit = (node: Nodes) => {
    if (!('children' in node) || node.type === 'link' || node.type === 'linkReference') return;
    node.children.forEach((child, index) => {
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

      const suffixEnd = destinationEnd(source, end, limit);
      if (suffixEnd === undefined) return;

      // An inline code label is literal, including Markdown punctuation in the filename.
      const label = child.value.replace(/[\\[\]*_~<&$`]/g, (char) => `&#${char.charCodeAt(0)};`);
      result += source.slice(cursor, start) + '[' + label + ']' + source.slice(end, suffixEnd);
      cursor = suffixEnd;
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
