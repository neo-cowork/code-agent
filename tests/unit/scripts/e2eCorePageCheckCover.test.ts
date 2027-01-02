import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Page } from 'playwright';
import { driveTurn, settleBackground } from '../../../scripts/e2e-core/ui';

type Screen = 'running' | 'page-check' | 'done';

/** 一轮任务的画面随时间走：在跑 → 网页自查页盖住聊天（右栏条目、停止键都不在画面上）→ 回到聊天继续跑 → 完成。 */
function fakeRun() {
  const startedAt = Date.now();
  const screen = (): Screen => {
    const seconds = (Date.now() - startedAt) / 1_000;
    if (seconds >= 2 && seconds < 14) return 'page-check';
    return seconds < 17 ? 'running' : 'done';
  };
  const hidden = { first: () => ({ isVisible: async () => false }) };
  const panel = { running: '后台任务 1 后台 进行中 周报', 'page-check': '返回对话 iframe 预览（沙箱）', done: '后台任务 1 后台 完成 周报' };
  const page = {
    locator: () => ({ innerText: async () => panel[screen()] }),
    getByRole: () => hidden,
    getByText: () => hidden,
    getByTestId: (id: string) => ({
      count: async () => (id === 'composer-stop-button' && screen() === 'running' ? 1 : 0),
      first: () => ({ isVisible: async () => id === 'in-app-validation-workspace' && screen() === 'page-check' }),
    }),
  } as unknown as Page;
  return { page, screen };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it.each([
  ['a background task', (page: Page) => settleBackground(page, async () => {}, 60_000)],
  ['a foreground turn', (page: Page) => driveTurn(page, {}, 60_000)],
])('%s hidden behind the page check is not read as finished', async (_label, wait) => {
  const { page, screen } = fakeRun();
  let endedOn: Screen | undefined;
  const waiting = wait(page).then(() => { endedOn = screen(); });

  await vi.advanceTimersByTimeAsync(30_000);
  await waiting;

  expect(endedOn).toBe('done');
});
