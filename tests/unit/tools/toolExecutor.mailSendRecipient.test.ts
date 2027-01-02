// N-FIX-MAIL-SEND-EMPTY-RECIPIENT-APPROVAL-FIRST：没有真实收件人的 mail_send 在审批卡之前就被拦下，
// 用户不会先点「允许」再看到失败；工具结果给模型稳定码 MAIL_RECIPIENT_REQUIRED 和「去问用户要地址」的下一步。
// 生产入口 ToolExecutor.execute + 真实 resolver / mail_send schema 与模块；只把 Mail 连接器换成假的（AppleScript 边界）。
// 证据档位：hermetic-protocol。反向变异：删掉 approvalRequestDetails 里那段 mail_send 收件人预检，前三条用例的
// 「审批未被请求」断言必红（变成先弹卡、批了再失败）。
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { mailSendSchema } from '../../../src/host/tools/modules/connectors/mailSend.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

const lifecycle: string[] = [];
const sendMessage = vi.fn(async (_action: string, payload: Record<string, unknown>) => {
  lifecycle.push('connector');
  return {
    data: {
      subject: payload.subject,
      to: payload.to,
      cc: payload.cc ?? [],
      bcc: payload.bcc ?? [],
      attachments: payload.attachments ?? [],
      sent: false, deliveryState: 'handed_off',
    },
  };
});
const fakeMail = {
  id: 'mail', label: 'Mail', capabilities: ['draft_message', 'send_message'],
  getStatus: async () => ({ connected: true, capabilities: [] }),
  execute: sendMessage,
};

function sendArgs(to: unknown): Record<string, unknown> {
  const args: Record<string, unknown> = { subject: '本周进度', content: '- 完成登录页\n- 修复导出\n- 准备评审' };
  if (to !== undefined) args.to = to;
  return args;
}

describe('mail_send recipient pre-check through ToolExecutor', () => {
  // 连接器工具只在 darwin 注册；Linux CI 上显式注册真实 schema 与模块（同 envResumeHarness）。
  const registeredHere = !getProtocolRegistry().has('mail_send');
  const requests: unknown[] = [];
  let executor: ToolExecutor;

  beforeAll(() => {
    if (registeredHere) {
      getProtocolRegistry().register(mailSendSchema, async () =>
        (await import('../../../src/host/tools/modules/connectors/mailSend')).mailSendModule);
    }
    getConnectorRegistry().register(fakeMail);
  });
  afterAll(() => {
    getConnectorRegistry().unregister('mail');
    if (registeredHere) getProtocolRegistry().unregister('mail_send');
  });
  afterEach(() => {
    requests.length = 0;
    lifecycle.length = 0;
    sendMessage.mockClear();
    vi.restoreAllMocks();
    resetPermissionModeManager();
  });

  function setup() {
    // 用户在卡上点「允许」：去掉预检时，这几条就会重现「先批准、后失败」。
    executor = new ToolExecutor({
      workingDirectory: process.cwd(),
      requestPermission: async (request) => {
        lifecycle.push('approval');
        requests.push(request);
        return { approved: true, approvalSource: 'user' as const };
      },
    });
    executor.setAuditEnabled(false);
    return vi.spyOn(getToolResolver(), 'execute');
  }

  it.each([
    ['empty to', []],
    ['missing to', undefined],
    ['whitespace-only to', ['  ']],
  ])('%s: stops before the approval card with MAIL_RECIPIENT_REQUIRED and never reaches the handler', async (_case, to) => {
    const handler = setup();
    const result = await executor.execute('mail_send', sendArgs(to), { sessionId: 'mail-send-recipient', currentToolCallId: 'call-send' });

    expect(requests).toHaveLength(0);
    expect(handler).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.metadata?.code).toBe('MAIL_RECIPIENT_REQUIRED');
    expect(result.error).toContain('mail_send did not run');
    expect(result.error).toContain('Ask the user in chat for the recipient\'s email address, then call mail_send again with it');
    expect(result.error).toContain('Do not invent an address or use a placeholder');
    expect(result.error).not.toContain('to must be a non-empty array');
  });

  it('a real address still reaches exactly one approval request, and only then the mail is sent', async () => {
    const handler = setup();
    const result = await executor.execute('mail_send', sendArgs(['li.wei@acme.com']), { sessionId: 'mail-send-recipient', currentToolCallId: 'call-send-ok' });

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ tool: 'mail_send' });
    expect(lifecycle).toEqual(['approval', 'connector']);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith('send_message', expect.objectContaining({ to: ['li.wei@acme.com'] }));
  });
});
