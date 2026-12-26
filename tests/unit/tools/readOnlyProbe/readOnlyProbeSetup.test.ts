import { expect, it, vi } from 'vitest';

// Vitest has already run tests/setup.ts. Replay it during collection so its hooks can register.
async function replaySetupWithForcedColor() {
  vi.stubEnv('CLICOLOR', '1');
  vi.stubEnv('CLICOLOR_FORCE', '1');
  vi.stubEnv('TERM', 'xterm-256color');
  try {
    vi.resetModules();
    await import('../../../setup');
    const { CLICOLOR, CLICOLOR_FORCE, TERM } = process.env;
    return { CLICOLOR, CLICOLOR_FORCE, TERM };
  } finally {
    vi.unstubAllEnvs();
  }
}

const env = await replaySetupWithForcedColor();

it('tests/setup.ts clears forced color for read-only probe pipes while preserving terminal settings', () => {
  expect(env.CLICOLOR_FORCE).toBeUndefined();
  expect(env.CLICOLOR).toBe('1');
  expect(env.TERM).toBe('xterm-256color');
});
