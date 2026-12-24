import { expect, it, vi } from 'vitest';
import { approveScreenshot } from '../../../../src/host/services/desktop/screenshotSend';

const infer = vi.hoisted(() => vi.fn().mockResolvedValue({ content: 'rows' }));
vi.mock('../../../../src/host/model/adapters/aiSdkAdapter', () => ({ inferenceViaAiSdk: infer }));
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({}) }),
}));

it.each([[16384, 8192], [4096, 4096]])('approved screenshot caps vision output for maxTokens=%i', async (maxTokens, expected) => {
  const approval = await approveScreenshot(
    { scope: 'window', requestPermission: vi.fn().mockResolvedValue(true) },
    { provider: 'zhipu', model: 'vision-model', baseUrl: 'https://vision.example.test', maxTokens },
    'aW1hZ2U=',
  );
  if (!approval || typeof approval === 'string') throw new Error('Expected screenshot approval');
  await approval.send('read rows', new AbortController().signal);
  expect(infer.mock.calls.at(-1)?.[2].maxTokens).toBe(expected);
});
