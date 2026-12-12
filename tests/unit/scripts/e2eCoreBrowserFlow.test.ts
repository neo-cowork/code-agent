import { expect, it, vi } from 'vitest';
import { f12 } from '../../../scripts/e2e-core/browserFlow';
import type { AttemptEnv } from '../../../scripts/e2e-core/types';
import { openNewSession, sendMessage } from '../../../scripts/e2e-core/ui';

vi.mock('../../../scripts/e2e-core/ui', () => ({
  approveCard: vi.fn(),
  driveTurn: vi.fn(),
  openNewSession: vi.fn().mockResolvedValue('f12-session'),
  sendMessage: vi.fn(),
  sleep: vi.fn(),
  waitFor: vi.fn(),
}));

it('F12 requests takeover from the login redirect before a page read, including when delegated', async () => {
  const env: AttemptEnv = {
    page: {} as AttemptEnv['page'],
    server: {} as AttemptEnv['server'],
    sessionIds: [],
    startedAtMs: 0,
    sseFile: '',
    scratch: {},
    note: vi.fn(),
    readDb: vi.fn(),
  };
  await f12.prepare?.(env.server);
  try {
    await f12.steps[0].run(env);
    expect(openNewSession).toHaveBeenCalledWith(env.page);
    expect(env.sessionIds).toEqual(['f12-session']);
    const [, prompt] = vi.mocked(sendMessage).mock.lastCall!;
    const url = prompt.match(/http:\/\/127\.0\.0\.1:\d+\/vault/u)?.[0];
    expect(url).toBeDefined();
    const redirect = await fetch(url!, { redirect: 'manual' });
    expect(redirect.status).toBe(302);
    const login = await fetch(new URL(redirect.headers.get('location')!, url));
    expect(await login.text()).toContain('<title>需要登录</title>');
    expect(prompt).toMatch(/显示「需要登录」.*直接启用浏览器人工接管.*登录前不用再读取页面或轮询.*点「好了」.*再读取页面上的专属口令.*交给后台任务.*这个操作顺序/u);
  } finally {
    await f12.cleanup?.(env.server, env);
  }
});
