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

const missingBar = '未出现人工接管提示条 browser-human-takeover-bar';
const refusal = JSON.stringify({
  agentError: { code: 'RUN_FAILED', category: 'bad_request', httpStatus: 400, rawMessage: '请求参数被拒绝' },
});

it.each([
  {
    scenario: 'preserves RUN_FAILED before navigation',
    messages: [{ session_id: 'current', role: 'assistant', metadata: refusal }],
    expected: `${missingBar}（接管前运行失败：RUN_FAILED 请求参数被拒绝）`,
  },
  {
    scenario: 'preserves the delegated failure from continuation context',
    messages: [{
      session_id: 'child', role: 'system',
      content: '<failed-run-continuation-context>\n失败错误：请求参数被拒绝\n</failed-run-continuation-context>',
    }],
    expected: `${missingBar}（接管前运行失败：请求参数被拒绝）`,
  },
  {
    scenario: 'keeps a genuine missing bar red without attributing stale failures',
    messages: [{ session_id: 'other', role: 'assistant', metadata: refusal }],
    expected: missingBar,
  },
])('F12 missing bar $scenario', async ({ messages, expected }) => {
  const env: AttemptEnv = {
    page: { getByTestId: () => ({ isVisible: async () => false }) } as unknown as AttemptEnv['page'],
    server: {} as AttemptEnv['server'],
    sessionIds: ['current'],
    startedAtMs: 0,
    sseFile: '',
    scratch: {},
    note: vi.fn(),
    readDb: async () => ({
      file: 'db.json',
      data: {
        sessions: [{ id: 'child', parent_session_id: 'current' }],
        messages: [
          { session_id: 'current', role: 'assistant', metadata: refusal },
          { session_id: 'current', role: 'user', content: '打开登录页' },
          ...messages,
        ],
        toolEvents: [], pendingApprovals: [], permissionDecisions: [], cronJobs: [], cronExecutions: [],
      },
    }),
  };
  await f12.prepare?.(env.server);
  try {
    await expect(f12.steps[1].run(env)).rejects.toThrow(new Error(expected));
  } finally {
    await f12.cleanup?.(env.server, env);
  }
});
