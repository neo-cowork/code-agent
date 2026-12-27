import { describe, expect, it } from 'vitest';
import { getPostHogDistinctId } from '../../../src/host/observability/posthogNode';

describe('PostHog Node privacy helpers', () => {
  it('derives a stable distinct_id without exposing the raw user id', () => {
    const rawUserId = '00000000-0000-4000-8000-000000000001';
    const distinctId = getPostHogDistinctId(rawUserId);

    expect(distinctId).toBe(getPostHogDistinctId(rawUserId));
    expect(distinctId).toMatch(/^user_[a-f0-9]{32}$/);
    expect(distinctId).not.toContain(rawUserId);
  });
});

import { vi } from 'vitest';
import { initPostHogNode, trackNode } from '../../../src/host/observability/posthogNode';

const capture = vi.hoisted(() => vi.fn());
vi.mock('posthog-node', () => ({
  PostHog: class { capture = capture; },
}));

it('overrides source IP, even if supplied by a caller', () => {
  vi.stubEnv('POSTHOG_KEY', 'test');
  try {
    initPostHogNode();
    trackNode('test', { count: 1, $ip: '192.0.2.1' });
    expect(capture).toHaveBeenCalledWith(expect.objectContaining({
      disableGeoip: true, properties: { count: 1, $ip: '0.0.0.0' },
    }));
  } finally {
    vi.unstubAllEnvs();
  }
});
