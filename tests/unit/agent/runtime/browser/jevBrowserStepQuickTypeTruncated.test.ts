import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveBrowserJevStep } from '../../../../../src/host/agent/runtime/browser/jevBrowserStep';
import { answers, button, context, FakeHost, snapshot, stubSystemOne } from './jevBrowserTestKit';

const { getConfigService } = vi.hoisted(() => ({ getConfigService: vi.fn() }));

// Only the settings read is substituted. quickTask stays real, so the step sees what the
// quick model lane really returns for finish_reason: 'length'.
vi.mock('../../../../../src/host/services/core/configService', () => ({ getConfigService }));

describe('browser Jev step quick type on a truncated quick-model reply', () => {
  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_BROWSER_JEV_STEP', '1');
    getConfigService.mockReturnValue({
      onSettingsUpdated: vi.fn(),
      getSettings: () => ({
        models: {
          providers: {},
          routing: {
            fast: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
            code: { provider: 'xiaomi', model: 'mimo-v2.5-pro' },
          },
        },
      }),
      getApiKey: (provider: string) => (provider === 'xiaomi' ? 'xk' : undefined),
      getZhipuOfficialKey: () => undefined,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('hands back type_value_truncated and never types the half value', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'bench@exam' }, finish_reason: 'length' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const host = new FakeHost([snapshot('Form', [{ ...button('tref_email', 'Email'), tag: 'input' }])]);
    const systemOne = stubSystemOne(() => answers({ operation: 'type', target: 'tref_email' }));
    const warn = vi.fn();
    const driver = resolveBrowserJevStep({ systemOne, host });
    if (!driver) throw new Error('driver unarmed');
    const result = await driver.run(
      { task: 'Fill the email field with `bench@example.test` and submit.' },
      { ...context(), logger: { warn } },
    );

    expect(host.types).toEqual([]);
    expect(result.output).toBe('Jev browser step fallback: type_value_truncated');
    expect(result.metadata).toMatchObject({ status: 'fallback', reason: 'type_value_truncated', steps: 0 });
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      'browser jev step quick type returned truncated content', { failureReason: 'truncated_response' },
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
