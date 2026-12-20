import { expect, it, vi } from 'vitest';
import { f05 } from '../../../scripts/e2e-core/approvalFlows';
import type { AttemptEnv } from '../../../scripts/e2e-core/types';

vi.mock('../../../scripts/e2e-core/ui', () => ({
  openNewSession: async () => 'root',
  sendMessage: async () => {},
  driveTurn: async () => {},
}));

async function failWithoutCard(errorSession: string) {
  const notes: string[] = [];
  const page = {
    getByTestId: () => ({ first: () => ({ isVisible: async () => false }) }),
  } as unknown as AttemptEnv['page'];
  const env: AttemptEnv = {
    page,
    server: {} as AttemptEnv['server'],
    sessionIds: [],
    startedAtMs: Date.now(),
    sseFile: '',
    scratch: {},
    note: (text) => notes.push(text),
    readDb: async () => ({
      file: '',
      data: {
        sessions: [{ id: 'child', parent_session_id: 'root' }],
        messages: [
          { session_id: 'root', role: 'user', content: '用 curl 抓网页' },
          {
            session_id: errorSession,
            role: 'assistant',
            metadata: JSON.stringify({ agentError: { code: 'RUN_FAILED', rawMessage: 'first-byte timeout', category: 'network' } }),
          },
        ],
        toolEvents: [],
        pendingApprovals: [],
        permissionDecisions: [],
        cronJobs: [],
        cronExecutions: [],
      },
    }),
  };
  await expect(f05.steps[0].run(env)).rejects.toThrow('回合收尾了，没有出现审批卡 permission-card');
  return notes.join('；');
}

it.each(['root', 'child'])('F05 names the recorded first-byte timeout in %s before a card appears', async (session) => {
  const reason = await failWithoutCard(session);
  expect(reason).toContain('RUN_FAILED first-byte timeout');
  expect(reason).not.toContain('模型分支');
});

it('F05 keeps the model-branch note when only an unrelated session failed', async () => {
  expect(await failWithoutCard('unrelated')).toBe('回合收尾了也没出现审批卡：模型换了不需要审批的做法（模型分支）');
});
