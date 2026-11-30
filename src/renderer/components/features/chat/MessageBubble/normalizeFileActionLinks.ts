import type { Nodes } from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { remarkMathPandoc } from './remarkMathPandoc';
import { parseFileActionHref } from './fileActionHref';

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMathPandoc);
const actionSuffix = /\(!(?:open|preview)(?=[:?)])/y;
const fileActionMarkup = /\(!(?:open|preview)[:?)]/;
const pathContinuation = /[\p{L}\p{N}\p{M}._/%~+\\()\-]/u;

function readActionSuffix(source: string, start: number, limit: number, label: string) {
  actionSuffix.lastIndex = start;
  if (!actionSuffix.test(source)) return;

  const payloadStart = actionSuffix.lastIndex;
  const literalCloses: number[] = [];
  let end: number | undefined;
  let depth = 1;
  for (let pos = payloadStart; pos < limit; pos++) {
    const char = source[pos];
    if (/[\s<>`]/.test(char)) break;
    if (end !== undefined && !pathContinuation.test(char)) break;
    if (char === '\\' && /[()\\]/.test(source[pos + 1] ?? '')) {
      pos++;
    } else if (char === '(') {
      depth++;
    } else if (char === ')' && --depth === 0) {
      if (end !== undefined) {
        const tail = source.slice(end, pos);
        // A bare word beside the link could be prose. Recover it only if it completes the label's path.
        if (!/[./\\]/.test(tail) && parseFileActionHref(source.slice(start + 1, pos))?.target !== label) break;
        literalCloses.push(end - 1);
      } else if (parseFileActionHref(source.slice(start + 1, pos))?.target === label) {
        // The first close already gives the exact filename. The following text is prose.
        end = pos + 1;
        break;
      }
      end = pos + 1;
      // Only a contiguous path continuation with another close can turn this
      // delimiter into a literal parenthesis. Bare actions have no payload.
      const next = source[end];
      if (pos === payloadStart || next === ')' || !pathContinuation.test(next ?? '')) break;
      depth = 1;
    }
  }
  if (end === undefined) return;

  let suffix = '';
  let cursor = start;
  for (const pos of literalCloses) {
    suffix += source.slice(cursor, pos) + '\\';
    cursor = pos;
  }
  return { end, suffix: suffix + source.slice(cursor, end) };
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
