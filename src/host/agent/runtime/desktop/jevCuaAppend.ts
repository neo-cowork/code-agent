const APPEND_INTENT = /(?:^|[,:.!?]\s+|\bplease\s+)append\b|\b(?:add|insert|type|write)\b[^\r\n]*\b(?:at|to) the end\b/i;
const QUOTED_LINE = /\b(?:append|add) (?:the )?line (?:'([^'\r\n]+)'|"([^"\r\n]+)"|“([^”\r\n]+)”)(?=\s|[.,]|$)/gi;
const INLINE_LINE = /\bappend (?:the )?line ([^\r\n.]+?) to the only editable document text area, preserving its existing text\./i;
const REFERENTIAL_LINE = /\bappend the requested\b[^.\r\n]*\bline at the end of the document\b/i;

export function isAppendIntent(task: string): boolean {
  return APPEND_INTENT.test(task.replace(/"[^"\r\n]*"|“[^”\r\n]*”|'[^'\r\n]*'/g, ''));
}

export function appendLiteral(task: string): string | undefined {
  const matches = [...task.matchAll(QUOTED_LINE)];
  if (matches.length > 1) return undefined;
  const [quoted] = matches;
  return quoted?.[1] ?? quoted?.[2] ?? quoted?.[3] ?? INLINE_LINE.exec(task)?.[1];
}

export function carryAppendLiteral(task: string, userRequest: string): string {
  if (appendLiteral(task) || !REFERENTIAL_LINE.test(task)) return task;
  // Use the user's request before any supplied tool-call JSON or fixture instructions.
  const request = userRequest.split(/\r?\n\s*\r?\n/, 1)[0] ?? '';
  const line = isAppendIntent(request) ? appendLiteral(request) : undefined;
  if (!line) return task;
  const delimiter = line.includes('"') ? "'" : '"';
  return task.replace(REFERENTIAL_LINE, () => `append the line ${delimiter}${line}${delimiter} at the end of the document`);
}
