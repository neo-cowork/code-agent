// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { f05 } from '../../../scripts/e2e-core/approvalFlows';
import type { AttemptEnv } from '../../../scripts/e2e-core/types';

vi.mock('../../../scripts/e2e-core/ui', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../scripts/e2e-core/ui')>(),
  currentPermissionCard: async (page: AttemptEnv['page']) => page.getByTestId('permission-card'),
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

function foldedCard(copies: number) {
  const command = 'curl https://example.com -o example.html';
  document.body.innerHTML = `<section data-testid="permission-card">
    <details data-testid="permission-command-details"><summary>查看命令</summary>
      ${copies ? '<div class="font-mono">curl…</div><span data-testid="permission-command-fold"></span>' : ''}
      <details><summary>原始命令</summary><pre>${copies ? command : ''}</pre></details>
    </details>${copies === 2 ? command : ''}
  </section>`;
  const details = document.querySelector('details')!;
  // Emulate the separate React toggle update only when the script waits for it.
  const reveal = () => {
    if (!details.open) throw new Error('still closed');
    const block = details.querySelector('.font-mono');
    if (block) block.textContent = command;
    details.querySelector('span')?.remove();
  };
  function locate(find: () => Element[]) {
    return {
      count: async () => find().length,
      first: () => locate(() => find().slice(0, 1)),
      locator: (selector: string) => locate(() => find().flatMap(el => [...el.querySelectorAll(selector)])),
      getByTestId: (id: string) => locate(() => find().flatMap(el => [...el.querySelectorAll(`[data-testid="${id}"]`)])),
      getAttribute: async (name: string) => find()[0].getAttribute(name),
      click: async () => {
        expect(find()).toHaveLength(1);
        (find()[0] as HTMLElement).click();
      },
      waitFor: async ({ state }: { state: string }) => {
        if (state === 'detached') reveal();
        expect(find()).toHaveLength(state === 'attached' ? 1 : 0);
      },
      innerText: async () => {
        const el = find()[0];
        if (el.closest('details:not([open])')) return '';
        const copy = el.cloneNode(true) as Element;
        copy.querySelectorAll('details:not([open])').forEach(node => node.remove());
        return copy.textContent;
      },
    };
  }
  const page = locate(() => [document.body]);
  return { details, env: { page } as unknown as AttemptEnv };
}

it('F05 opens only the command disclosure and checks the full command once', async () => {
  const { env, details } = foldedCard(1);
  expect(details.open).toBe(false);
  await f05.steps[1].run(env);
  expect(details.open).toBe(true);
  expect(details.querySelector('details')?.open).toBe(false);
  expect(details.querySelector('.font-mono')?.textContent).toBe('curl https://example.com -o example.html');
  await f05.steps[1].run(env);
  expect(details.open).toBe(true);
});

it.each([[2, '出现了 2 次'], [0, '审批卡里没有命令正文']] as const)('F05 rejects %i visible commands', async (copies, error) => {
  const { env } = foldedCard(copies);
  await expect(f05.steps[1].run(env)).rejects.toThrow(error);
});
