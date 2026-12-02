// ============================================================================
// MailDraft (native ToolModule) Tests — P0-6.3 Batch 4
// ============================================================================

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';

const execMock = vi.fn();
const getMock = vi.fn();

vi.mock('../../../../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({
    get: getMock,
  }),
}));

import { mailDraftModule } from '../../../../../src/host/tools/modules/connectors/mailDraft';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'test-session',
    workingDir: process.cwd(),
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });
const denyAll: CanUseToolFn = async () => ({ allow: false, reason: 'blocked' });

async function run(
  args: Record<string, unknown>,
  ctx: ToolContext = makeCtx(),
  canUseTool: CanUseToolFn = allowAll,
  onProgress?: (p: { stage: string }) => void,
) {
  const handler = await mailDraftModule.createHandler();
  return handler.execute(args, ctx, canUseTool, onProgress as never);
}

const validArgs = { subject: 'Draft', to: ['a@x.com'] };

beforeEach(() => {
  execMock.mockReset();
  getMock.mockReset();
  getMock.mockReturnValue({ execute: execMock });
});

describe('mailDraftModule (native)', () => {
  describe('schema', () => {
    it('has correct metadata', () => {
      expect(mailDraftModule.schema.name).toBe('mail_draft');
      expect(mailDraftModule.schema.category).toBe('mcp');
      expect(mailDraftModule.schema.permissionLevel).toBe('write');
      expect(mailDraftModule.schema.readOnly).toBe(false);
      expect(mailDraftModule.schema.allowInPlanMode).toBe(false);
      expect(mailDraftModule.schema.inputSchema.required).toEqual(['subject', 'to']);
    });
  });

  describe('validation & errors', () => {
    it('rejects missing subject', async () => {
      const result = await run({ to: ['a@x.com'] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects missing to', async () => {
      const result = await run({ subject: 'Draft' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('MAIL_RECIPIENT_REQUIRED');
    });

    it('rejects empty to array', async () => {
      const result = await run({ subject: 'Draft', to: [] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('MAIL_RECIPIENT_REQUIRED');
    });

    // N-FIX-MAIL-DRAFT-INVALID-ARGS-AFTER-APPROVAL-CONTRADICT：占位串、保留域名都不是收件人，
    // 不问权限、不碰 Mail，给模型「去问用户要地址」的下一步。
    it.each([
      ['a placeholder', ['请填写同事邮箱']],
      ['text without @', ['colleague']],
      ['whitespace inside the address', ['li wei@acme.com']],
      ['a bracketed placeholder', ['同事 <请填写邮箱>']],
      ['example.com', ['colleague@example.com']],
      ['example.net', ['colleague@example.net']],
      ['example.org', ['colleague@mail.example.org']],
      ['*.example', ['colleague@corp.example']],
      ['*.invalid', ['colleague@corp.invalid']],
      ['*.test', ['colleague@acme.test']],
      ['localhost', ['colleague@localhost']],
      ['a placeholder in cc', { to: ['li.wei@acme.com'], cc: ['请填写抄送人邮箱'] }],
    ])('rejects %s without asking permission or touching Mail', async (_case, recipients) => {
      const canUseTool = vi.fn(allowAll);
      const args = Array.isArray(recipients) ? { subject: 'Draft', to: recipients } : { subject: 'Draft', ...recipients };
      const result = await run(args, makeCtx(), canUseTool);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('MAIL_RECIPIENT_REQUIRED');
        expect(result.error).toContain('Ask the user in chat for the recipient\'s email address');
      }
      expect(canUseTool).not.toHaveBeenCalled();
      expect(execMock).not.toHaveBeenCalled();
    });

    it.each([
      ['a bare address', ['a@x.com']],
      ['a display name with address', ['李伟 <li.wei@acme.com>']],
      ['a comma-separated string', 'a@x.com, b@x.com'],
    ])('accepts %s', async (_case, to) => {
      execMock.mockResolvedValue({ data: { subject: 'Draft', to, cc: [], bcc: [], attachments: [], saved: true } });
      const result = await run({ subject: 'Draft', to });
      expect(result.ok).toBe(true);
      expect(execMock).toHaveBeenCalledWith('draft_message', { subject: 'Draft', to });
    });

    it('returns PERMISSION_DENIED when canUseTool denies', async () => {
      const result = await run(validArgs, makeCtx(), denyAll);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
    });

    it('returns ABORTED when signal aborted', async () => {
      const ctrl = new AbortController();
      ctrl.abort();
      const ctx = makeCtx({ abortSignal: ctrl.signal });
      const result = await run(validArgs, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('ABORTED');
    });

    it('returns NOT_INITIALIZED when connector missing', async () => {
      getMock.mockReturnValue(undefined);
      const result = await run(validArgs);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('NOT_INITIALIZED');
        expect(result.error).toContain('Mail is not connected on this computer, so email cannot be created');
        expect(result.error).toContain('Connectors page');
        expect(result.error).not.toContain('connector is not available');
      }
    });

    it('sanitizes osascript failures and preserves the raw detail only in the warning', async () => {
      const ctx = makeCtx();
      const rawError = Object.assign(
        new Error("Command failed: osascript -e 'tell application \"Mail\" to get every item'\n1: execution error: denied"),
        { stderr: 'Not authorized to send Apple events to Mail.', code: 1 },
      );
      execMock.mockRejectedValue(rawError);
      const result = await run(validArgs, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).not.toContain('osascript -e');
        expect(result.error).not.toContain('tell application');
        expect(result.error).toContain('Do not work around this by running osascript or AppleScript through Bash or any script; tell the user what failed.');
        const failed = result as typeof result & { meta?: { failureReason?: string; artifact?: { preview?: string; metadata?: { failureReason?: string } } } };
        expect(failed.meta?.failureReason).toBe(result.error);
        expect(failed.meta?.artifact?.preview).not.toContain('osascript -e');
        expect(failed.meta?.artifact?.preview).not.toContain('tell application');
        expect(failed.meta?.artifact?.metadata?.failureReason).toBe(result.error);
      }
      expect(ctx.logger.warn).toHaveBeenCalledWith(
        'mail_draft osascript failed',
        { connector: 'mail', code: 'not_authorized', detail: 'Not authorized to send Apple events to Mail.' },
      );
      expect((result as { code?: string }).code).toBe('not_authorized');
    });

    it('does not read a refusal out of the script body or a killed run (the draft may already be saved)', async () => {
      const body = Object.assign(new Error("Command failed: osascript -e 'make new outgoing message with content \"Not authorized to send Apple events (-1743)\"'"), { stderr: 'execution error: Mail got an error: timed out (-1712)' });
      execMock.mockRejectedValue(body);
      expect((await run(validArgs) as { code?: string }).code).toBeUndefined();
      const killed = Object.assign(new Error('Command failed: osascript'), { killed: true, signal: 'SIGTERM', stderr: 'Not authorized to send Apple events to Mail. (-1743)' });
      execMock.mockRejectedValue(killed);
      expect((await run(validArgs) as { code?: string }).code).toBeUndefined();
    });

    it('carries no code for a timeout or a plain connector error (only a refusal parks)', async () => {
      execMock.mockRejectedValue(Object.assign(new Error('Command failed: osascript'), { killed: true, signal: 'SIGTERM' }));
      expect((await run(validArgs) as { code?: string }).code).toBeUndefined();
      execMock.mockRejectedValue(new Error('mail locked'));
      expect((await run(validArgs) as { code?: string }).code).toBeUndefined();
    });

    it('wraps connector errors', async () => {
      execMock.mockRejectedValue(new Error('mail locked'));
      const result = await run(validArgs);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('Mail draft failed: mail locked');
      expect((result as { meta?: { artifact?: unknown } }).meta?.artifact).toMatchObject({
        role: 'receipt',
        preview: expect.stringContaining('mail locked'),
        metadata: { success: false, failureReason: expect.stringContaining('mail locked') },
      });
    });
  });

  describe('happy path', () => {
    it('formats minimal saved draft', async () => {
      execMock.mockResolvedValue({
        data: {
          subject: 'Draft',
          to: ['a@x.com'],
          cc: [],
          bcc: [],
          attachments: [],
          saved: true,
        },
      });
      const result = await run(validArgs);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('已创建邮件草稿：Draft');
        expect(result.output).toContain('To: a@x.com');
        expect(result.output).toContain('状态：已保存到草稿');
        expect(result.output).not.toContain('CC:');
        expect(result.meta?.previewItem).toMatchObject({
          kind: 'message_draft',
          title: 'Draft',
          subtitle: 'a@x.com',
          status: 'ready',
          content: {
            summary: 'To: a@x.com',
          },
        });
        expect(result.meta).toMatchObject({
          action: 'draft_message',
          connector: 'mail',
          saved: true,
          subject: 'Draft',
          to: ['a@x.com'],
        });
        const artifact = result.meta?.artifact as {
          kind?: string;
          role?: string;
          name?: string;
          metadata?: Record<string, unknown>;
        };
        expect(artifact).toMatchObject({
          kind: 'text',
          role: 'receipt',
          name: '已创建邮件草稿：Draft',
        });
        expect(artifact.name).not.toContain('@');
        expect(artifact.metadata?.action).toBe('draft_message');
      }
      expect(execMock).toHaveBeenCalledWith('draft_message', validArgs);
    });

    it('formats full draft with cc/bcc/attachments', async () => {
      execMock.mockResolvedValue({
        data: {
          subject: 'Big',
          to: ['a@x.com'],
          cc: ['c@x.com'],
          bcc: ['d@x.com'],
          attachments: ['doc.pdf'],
          saved: true,
        },
      });
      const result = await run({
        subject: 'Big',
        to: ['a@x.com'],
        cc: ['c@x.com'],
        bcc: ['d@x.com'],
        attachments: ['doc.pdf'],
      });
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('CC: c@x.com');
        expect(result.output).toContain('BCC: d@x.com');
        expect(result.output).toContain('Attachments: doc.pdf');
        expect(result.output).toContain('状态：已保存到草稿');
        const previewItem = result.meta?.previewItem as { content?: { text?: string } } | undefined;
        expect(previewItem?.content?.text).toContain('CC: c@x.com');
        expect(previewItem?.content?.text).toContain('BCC: d@x.com');
      }
    });

    it('normalizes string address into array', async () => {
      execMock.mockResolvedValue({
        data: {
          subject: 'S',
          to: 'a@x.com, b@x.com;c@x.com',
          cc: [],
          bcc: [],
          attachments: [],
          saved: false,
        },
      });
      const result = await run(validArgs);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('To: a@x.com, b@x.com, c@x.com');
        expect(result.output).toContain('状态：未保存');
      }
    });
  });

  describe('onProgress', () => {
    it('emits starting progress', async () => {
      execMock.mockResolvedValue({
        data: { subject: 'D', to: ['a@x.com'], cc: [], bcc: [], attachments: [], saved: true },
      });
      const onProgress = vi.fn();
      await run(validArgs, makeCtx(), allowAll, onProgress);
      const stages = onProgress.mock.calls.map((c) => c[0].stage);
      expect(stages).toContain('starting');
    });
  });
});
