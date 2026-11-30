const FILE_ACTION = /^!(open|preview)(?:([:?])(.*))?$/;

export function parseFileActionHref(href: string | undefined) {
  const match = href?.match(FILE_ACTION);
  if (!match) return null;
  const [, action, separator, payload] = match;
  if (separator === '?') {
    // File paths use percent escapes. A literal plus is part of the filename.
    return { action, target: new URLSearchParams(payload.replace(/\+/g, '%2B')).get('path') };
  }
  if (separator === ':') {
    try {
      return { action, target: decodeURIComponent(payload) };
    } catch {
      return { action, target: payload };
    }
  }
  return { action, target: null };
}
