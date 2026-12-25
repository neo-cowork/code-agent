import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { f12 } from '../../../scripts/e2e-core/browserFlow';
import type { AttemptEnv } from '../../../scripts/e2e-core/types';
import { driveTurn, openNewSession, sendMessage } from '../../../scripts/e2e-core/ui';

vi.mock('../../../scripts/e2e-core/ui', () => ({
  approveCard: vi.fn(),
  backgroundTaskRow: vi.fn().mockResolvedValue(null),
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

const start = Date.UTC(2026, 11, 24);
const bareTimeout = '等待回合收尾超时（90s）';
const modelBranch = '疑似供应商响应停滞（模型分支）';
const firstOutput = (atMs: number, firstOutputMs: number, sessionId = 'current') => JSON.stringify({
  timestamp: new Date(start + atMs).toISOString(), sessionId, turnId: `${sessionId}-${atMs}`,
  message: `stream_first_output ${JSON.stringify({ hasOutput: true, firstOutputMs })}`,
});
const completion = (atMs: number, latencyMs: number, outputTokens: number, sessionId = 'current') =>
  `data: ${JSON.stringify({ channel: 'telemetry:event', args: {
    type: 'model_call', sessionId, data: { timestamp: start + atMs, latencyMs, outputTokens },
  } })}\n\n`;
const streamEvent = (type: string, firstAtMs: number, sessionId = 'current', extra: Record<string, unknown> = {}) => `data: ${JSON.stringify({
  channel: 'agent:event', args: { type, sessionId, data: { turnId: `${sessionId}-${firstAtMs}`, ...extra } },
})}\n\n`;
const streamDelta = (firstAtMs: number, sessionId = 'current') => streamEvent('message_delta', firstAtMs, sessionId);
const tokenEstimate = (firstAtMs: number, sessionId = 'current') =>
  streamEvent('stream_token_estimate', firstAtMs, sessionId, { inputTokens: 0, outputTokens: 120 });
const firstByteTimeoutLog = JSON.stringify({
  timestamp: new Date(start + 100).toISOString(), sessionId: 'current', message: 'first-byte timeout',
});
const foregroundOpen = '前台模型请求流式输出 82 秒仍未完成（首字 6.8 秒）';
const handoff = { session_id: 'current', tool_name: 'delegate_task', phase: 'complete', status: 'success' };

it.each([
  {
    scenario: 'foreground stream never completes',
    logs: [firstOutput(8_000, 6_760)],
    sse: streamDelta(8_000),
    expected: `${foregroundOpen}，尚未交接后台，${modelBranch}`,
  },
  {
    scenario: 'trailing stream_token_estimate after message_delta confirms an active stream',
    logs: [firstOutput(8_000, 6_760)],
    sse: streamDelta(8_000) + tokenEstimate(8_000),
    expected: `${foregroundOpen}，尚未交接后台，${modelBranch}`,
  },
  {
    scenario: 'trailing stream_token_estimate after stream_tool_call_delta confirms an active stream',
    logs: [firstOutput(8_000, 6_760)],
    sse: streamEvent('stream_tool_call_delta', 8_000) + tokenEstimate(8_000),
    expected: `${foregroundOpen}，尚未交接后台，${modelBranch}`,
  },
  {
    scenario: 'stream_token_estimate alone confirms an active stream while narrationHold buffers text',
    logs: [firstOutput(8_000, 6_760)],
    sse: tokenEstimate(8_000),
    expected: `${foregroundOpen}，尚未交接后台，${modelBranch}`,
  },
  {
    scenario: 'slow completed call and unfinished delegated call',
    logs: [firstOutput(44_000, 43_236), firstOutput(70_000, 2_549)],
    sse: completion(66_000, 65_216, 866) + streamDelta(70_000),
    tools: [handoff],
    expected: `已完成的模型请求耗时 65.2 秒、输出 866 个词元（首字 43.2 秒），后台模型请求流式输出 20 秒仍未完成（首字 2.5 秒），已交接后台，${modelBranch}`,
  },
  {
    scenario: 'a child Browser event suppresses model attribution',
    logs: [firstOutput(8_000, 6_760, 'child')],
    sse: streamDelta(8_000, 'child'),
    tools: [handoff, { session_id: 'child', tool_name: 'Browser', phase: 'begin' }],
    expected: '后台模型请求流式输出 82 秒仍未完成（首字 6.8 秒），已交接后台',
  },
  {
    scenario: 'foreign and stale streams are ignored',
    logs: [firstOutput(8_000, 6_760, 'other'), firstOutput(-1, 6_760), firstOutput(8_000, 6_760, '')],
    sse: completion(66_000, 65_216, 866, 'other'),
  },
  {
    scenario: 'parallel calls do not double-count time occupied',
    logs: [firstOutput(50_000, 5_000), firstOutput(50_000, 5_000, 'child')],
  },
  {
    scenario: 'a stale capture does not prove the stream was still running',
    logs: [firstOutput(8_000, 6_760)],
    sse: streamDelta(8_000),
    sseAgeMs: 80_000,
    expected: '模型请求首字后已过 82 秒（首字 6.8 秒），未采集到完成记录，尚未交接后台',
  },
  {
    scenario: 'a capture written after the wait ended does not prove the stream was open',
    logs: [firstOutput(8_000, 6_760)],
    sse: tokenEstimate(8_000),
    sseAgeMs: -1_000,
    expected: '模型请求首字后已过 82 秒（首字 6.8 秒），未采集到完成记录，尚未交接后台',
  },
  {
    scenario: 'recent activity from another turn does not prove the stream is open',
    logs: [firstOutput(8_000, 6_760)],
    sse: streamDelta(9_000),
    expected: '模型请求首字后已过 82 秒（首字 6.8 秒），未采集到完成记录，尚未交接后台',
  },
  {
    scenario: 'stream_token_estimate from another turn does not prove the stream is open',
    logs: [firstOutput(8_000, 6_760)],
    sse: tokenEstimate(9_000),
    expected: '模型请求首字后已过 82 秒（首字 6.8 秒），未采集到完成记录，尚未交接后台',
  },
  {
    scenario: 'a different turn-driver error does not get a slow-output diagnosis',
    logs: [firstOutput(8_000, 6_760)],
    sse: streamDelta(8_000),
    reason: '页面连接已断开',
  },
  {
    scenario: 'no signal preserves the bare reason',
    logs: [],
  },
  {
    scenario: 'keeps the existing first-byte diagnostic',
    logs: [firstByteTimeoutLog],
    expected: `模型请求首字节超时 1 次，${modelBranch}`,
  },
  {
    scenario: 'unconfirmed streaming does not mask a confirmed first-byte timeout',
    logs: [firstByteTimeoutLog, firstOutput(8_000, 6_760)],
    sse: streamDelta(8_000),
    sseAgeMs: 80_000,
    expected: `模型请求首字节超时 1 次，模型请求首字后已过 82 秒（首字 6.8 秒），未采集到完成记录，尚未交接后台，${modelBranch}`,
  },
])('F12 timeout: $scenario', async ({ logs, sse = '', tools = [], expected, reason = bareTimeout, sseAgeMs = 0 }) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'f12-diagnostic-'));
  const sseFile = path.join(dataDir, 'attempt.sse');
  const env: AttemptEnv = {
    page: { getByTestId: vi.fn() } as unknown as AttemptEnv['page'],
    server: { dataDir } as AttemptEnv['server'],
    sessionIds: ['current'], startedAtMs: start, sseFile, scratch: {}, note: vi.fn(),
    readDb: async () => ({
      file: 'db.json', data: {
        sessions: [{ id: 'child', parent_session_id: 'current' }], messages: [], toolEvents: tools,
        pendingApprovals: [], permissionDecisions: [], cronJobs: [], cronExecutions: [],
      },
    }),
  };
  const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
  const timeout = new Error(reason);
  vi.mocked(driveTurn).mockImplementationOnce(async () => {
    clock.mockReturnValue(start + 90_000);
    throw timeout;
  });
  try {
    await mkdir(path.join(dataDir, 'logs'));
    await writeFile(path.join(dataDir, 'logs', 'code-agent-test.log'), logs.join('\n'));
    await writeFile(sseFile, sse);
    const lastWrite = (start + 90_000 - sseAgeMs) / 1000;
    await utimes(sseFile, lastWrite, lastWrite);
    await f12.prepare?.(env.server);
    if (expected) await expect(f12.steps[1].run(env)).rejects.toThrow(new Error(`${bareTimeout}，接管条等待失败：${expected}`));
    else await expect(f12.steps[1].run(env)).rejects.toBe(timeout);
  } finally {
    clock.mockRestore();
    await f12.cleanup?.(env.server, env);
    await rm(dataDir, { recursive: true, force: true });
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
