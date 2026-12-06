type SentrySearchEnv = Partial<Pick<NodeJS.ProcessEnv, 'SENTRY_ORG_SLUG' | 'SENTRY_PROJECT_ID' | 'SENTRY_WEB_BASE_URL'>>;

export function buildSentrySearchLink(
  env: SentrySearchEnv,
  session: { id: string; start_time: number | null; uploaded_at: string },
): string | null {
  const slug = env.SENTRY_ORG_SLUG?.trim() ?? '';
  if (!slug) return null;
  if (slug === '.' || slug === '..') return null;

  const base = URL.parse(env.SENTRY_WEB_BASE_URL?.trim() || 'https://sentry.io');
  if (!base || !['http:', 'https:'].includes(base.protocol) || base.username || base.password) return null;

  const start = new Date(session.start_time ?? session.uploaded_at);
  const end = new Date(session.uploaded_at);
  if (!Number.isFinite(start.setUTCDate(start.getUTCDate() - 1)) ||
      !Number.isFinite(end.setUTCDate(end.getUTCDate() + 1))) return null;

  const url = new URL(`/organizations/${encodeURIComponent(slug)}/issues/`, base);
  url.searchParams.set('query', `sessionId:"${session.id.replaceAll('"', '\\"')}"`);
  const project = env.SENTRY_PROJECT_ID?.trim();
  if (project) url.searchParams.set('project', project);
  url.searchParams.set('start', start.toISOString());
  url.searchParams.set('end', end.toISOString());
  url.searchParams.set('utc', 'true');
  return url.href;
}
