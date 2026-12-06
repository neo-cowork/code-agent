import { describe, expect, it } from 'vitest';
import { buildSentrySearchLink } from '../../src/host/services/admin/sentrySearchLink';

const session = {
  id: 'session"42',
  start_time: Date.parse('2026-10-10T03:30:00-07:00'),
  uploaded_at: '2026-10-12T07:00:00+02:00',
};

describe('buildSentrySearchLink', () => {
  it('returns null with no organization or only whitespace', () => {
    expect(buildSentrySearchLink({}, session)).toBeNull();
    expect(buildSentrySearchLink({ SENTRY_ORG_SLUG: '  ', SENTRY_PROJECT_ID: '42' }, session)).toBeNull();
  });

  it('escapes quotes and uses the UTC session window without a project', () => {
    const href = buildSentrySearchLink({ SENTRY_ORG_SLUG: ' demo-org ' }, session);
    expect(href).toBe('https://sentry.io/organizations/demo-org/issues/?query=sessionId%3A%22session%5C%2242%22&start=2026-10-09T10%3A30%3A00.000Z&end=2026-10-13T05%3A00%3A00.000Z&utc=true');
  });

  it('uses the configured host and project and falls back to upload time for the start', () => {
    const env = {
      SENTRY_ORG_SLUG: ' demo/org ',
      SENTRY_PROJECT_ID: ' 42 ',
      SENTRY_WEB_BASE_URL: ' https://errors.example.test/?token=example ',
    };
    const href = buildSentrySearchLink(env, { ...session, start_time: null });
    expect(href).toBe('https://errors.example.test/organizations/demo%2Forg/issues/?query=sessionId%3A%22session%5C%2242%22&project=42&start=2026-10-11T05%3A00%3A00.000Z&end=2026-10-13T05%3A00%3A00.000Z&utc=true');
  });

  it.each(['file:///tmp', 'https://account:example@errors.example.test', 'invalid'])(
    'ignores an unusable web base (%s)', (base) => {
      expect(buildSentrySearchLink({ SENTRY_ORG_SLUG: 'demo-org', SENTRY_WEB_BASE_URL: base }, session)).toBeNull();
    },
  );
});
