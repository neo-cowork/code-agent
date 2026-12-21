// Generated pages can be checked with a single expression mixing labels,
// tags and DOM attributes. Keep that expression out of the process heading.
export function isHtmlMarkupSearch(name: string, args?: Record<string, unknown>): boolean {
  if (name !== 'Grep' && name !== 'grep') return false;
  return typeof args?.path === 'string' && /\.html?$/i.test(args.path)
    && typeof args.pattern === 'string' && /<[a-z][\w-]*\b|\b(?:id|class|type)=["']/i.test(args.pattern);
}
