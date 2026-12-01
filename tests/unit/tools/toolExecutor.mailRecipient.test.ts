// N-FIX-MAIL-DRAFT-INVALID-ARGS-AFTER-APPROVAL-CONTRADICT：没有真实收件人的 mail_draft 在审批卡之前就被拦下，
// 用户不会先点「允许」再看到失败；工具结果给模型稳定码 MAIL_RECIPIENT_REQUIRED 和「去问用户要地址」的下一步。
// 生产入口 ToolExecutor.execute + 真实 resolver / mail_draft schema 与模块；只把 Mail 连接器换成假的（AppleScript 边界）。
// 证据档位：hermetic-protocol。反向变异：删掉 toolExecutor 里那段 mail_draft 收件人预检，前三条用例的
// 「审批未被请求」断言必红（变成先弹卡、批了再失败）。
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { mailDraftSchema } from '../../../src/host/tools/modules/connectors/mailDraft.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { PermissionRequest } from '../../../src/shared/contract';

const saveDraft = vi.fn(async (_action: string, payload: Record<string, unknown>) => ({
  data: { subject: payload.subject, to: payload.to, cc: [], bcc: [], attachments: [], saved: true },
}));
const fakeMail = {
  id: 'mail', label: 'Mail', capabilities: ['draft_message'],
  getStatus: async () => ({ connected: true, capabilities: [] }),
  execute: saveDraft,
};

const draft = (to: unknown) => ({ subject: '本周进度', to, content: '- 完成登录页\n- 修复导出\n- 准备评审' });

describe('mail_draft recipient pre-check through ToolExecutor', () => {
  // 连接器工具只在 darwin 注册；Linux CI 上显式注册真实 schema 与模块（同 envResumeHarness）。
  const registeredHere = !getProtocolRegistry().has('mail_draft');
  const requests: PermissionRequest[] = [];
  let executor: ToolExecutor;

  beforeAll(() => {
    if (registeredHere) {
      getProtocolRegistry().register(mailDraftSchema, async () =>
        (await import('../../../src/host/tools/modules/connectors/mailDraft')).mailDraftModule);
    }
    getConnectorRegistry().register(fakeMail);
  });
  afterAll(() => {
    getConnectorRegistry().unregister('mail');
    if (registeredHere) getProtocolRegistry().unregister('mail_draft');
  });
  afterEach(() => {
    requests.length = 0;
    saveDraft.mockClear();
    vi.restoreAllMocks();
    resetPermissionModeManager();
  });

  function setup() {
    // 用户在卡上点「允许」：去掉预检时，这几条就会重现 realrun137 的「先批准、后失败」。
    executor = new ToolExecutor({
      workingDirectory: process.cwd(),
      requestPermission: async (request) => { requests.push(request); return { approved: true, approvalSource: 'user' as const }; },
    });
    executor.setAuditEnabled(false);
    return vi.spyOn(getToolResolver(), 'execute');
  }

  it.each([
    ['empty to', []],
    ['placeholder to', ['请填写同事邮箱']],
    ['reserved-domain to', ['colleague@example.com']],
  ])('%s: stops before the approval card with MAIL_RECIPIENT_REQUIRED and never reaches the handler', async (_case, to) => {
    const handler = setup();
    const result = await executor.execute('mail_draft', draft(to), { sessionId: 'mail-recipient', currentToolCallId: 'call-draft' });

    expect(result.success).toBe(false);
    expect(result.metadata?.code).toBe('MAIL_RECIPIENT_REQUIRED');
    expect(result.error).toContain('Ask the user in chat for the recipient\'s email address, then call mail_draft again');
    expect(result.error).toContain('Do not invent an address or use a placeholder');
    expect(result.error).toContain('Do not save the draft to a text file instead');
    expect(result.error).not.toContain('to must be a non-empty array');
    expect(requests).toHaveLength(0);
    expect(handler).not.toHaveBeenCalled();
    expect(saveDraft).not.toHaveBeenCalled();
  });

  it('names the placeholder it rejected so the model knows which recipient to replace', async () => {
    setup();
    const result = await executor.execute('mail_draft', draft(['张三 <zhangsan@acme.com>', '请填写同事邮箱']), { sessionId: 'mail-recipient' });
    expect(result.metadata?.code).toBe('MAIL_RECIPIENT_REQUIRED');
    expect(result.error).toContain('these recipients are not real email addresses: "请填写同事邮箱"');
    expect(result.error).not.toContain('zhangsan@acme.com');
    expect(requests).toHaveLength(0);
  });

  it('a real address still reaches the approval request, and only then the draft is saved', async () => {
    const handler = setup();
    const result = await executor.execute('mail_draft', draft(['li.wei@acme.com']), { sessionId: 'mail-recipient', currentToolCallId: 'call-draft-ok' });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ tool: 'mail_draft' });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
    expect(saveDraft).toHaveBeenCalledExactlyOnceWith('draft_message', expect.objectContaining({ to: ['li.wei@acme.com'] }));
  });

  it('without an approval card (acceptEdits), the handler itself rejects with the same code and saves nothing', async () => {
    getPermissionModeManager().setMode('acceptEdits');
    const handler = setup();
    const result = await executor.execute('mail_draft', draft(['请填写同事邮箱']), { sessionId: 'mail-recipient-accept-edits' });

    expect(requests).toHaveLength(0);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(false);
    expect(result.metadata?.code).toBe('MAIL_RECIPIENT_REQUIRED');
    expect(saveDraft).not.toHaveBeenCalled();
  });
});
