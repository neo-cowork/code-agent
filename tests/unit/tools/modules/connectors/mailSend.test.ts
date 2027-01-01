// ============================================================================
// MailSend (native ToolModule) Tests — P0-6.3 Batch 4
// ============================================================================

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, it, expect, vi, beforeEach, onTestFinished } from 'vitest';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';
import { collectToolArtifactsFromMetadata } from '../../../../../src/shared/contract/artifactBlob';
import { resolveArtifactRole } from '../../../../../src/shared/contract/artifactRoleRegistry';

const execMock = vi.fn();
const getMock = vi.fn();

vi.mock('../../../../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({
    get: getMock,
  }),
}));

import { mailSendModule } from '../../../../../src/host/tools/modules/connectors/mailSend';
import { withPrivateMailDraftDiagnostics } from '../../../../../src/host/tools/outboundGuard';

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
  const handler = await mailSendModule.createHandler();
  return handler.execute(args, ctx, canUseTool, onProgress as never);
}

const validArgs = { subject: 'Hi', to: ['a@x.com'] };

beforeEach(() => {
  execMock.mockReset();
  getMock.mockReset();
  getMock.mockReturnValue({ execute: execMock });
});

describe('mailSendModule (native)', () => {
  describe('schema', () => {
    it('has correct metadata', () => {
      expect(mailSendModule.schema.name).toBe('mail_send');
      expect(mailSendModule.schema.category).toBe('mcp');
      expect(mailSendModule.schema.permissionLevel).toBe('write');
      expect(mailSendModule.schema.readOnly).toBe(false);
      expect(mailSendModule.schema.allowInPlanMode).toBe(false);
      expect(mailSendModule.schema.inputSchema.required).toEqual(['subject', 'to']);
      const properties = mailSendModule.schema.inputSchema.properties as Record<string, { type?: string }>;
      expect(properties.inReplyTo?.type).toBe('string');
      expect(properties.references?.type).toBe('array');
    });
  });

  describe('Mail app thread headers', () => {
    it('refuses to send a threaded reply through the Mail app', async () => {
      const result = await run({ ...validArgs, inReplyTo: '<m1@example.com>' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('MAIL_APP_THREADING_UNSUPPORTED');
      expect(execMock).not.toHaveBeenCalled();
    });

    it('reports a sender mismatch before the thread-header refusal', async () => {
      const result = await run({ ...validArgs, from: 'other@example.com', references: ['<m1@example.com>'] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('MAIL_APP_SENDER_UNSUPPORTED');
      expect(execMock).not.toHaveBeenCalled();
    });

    it('still sends through the Mail app when the thread headers are blank', async () => {
      execMock.mockResolvedValue({
        data: { subject: 'Hi', to: ['a@x.com'], cc: [], bcc: [], attachments: [], sent: false, deliveryState: 'handed_off' },
      });
      const result = await run({ ...validArgs, inReplyTo: ' \n ', references: [''] });
      expect(result.ok).toBe(true);
      expect(execMock).toHaveBeenCalledOnce();
    });
  });

  describe('validation & errors', () => {
    it('rejects missing files and directories before calling the connector', async () => {
      const result = await run({ ...validArgs, attachments: ['missing-a', 'src', 'missing-b'] });
      expect(result).toMatchObject({ ok: false, code: 'MAIL_ATTACHMENT_UNAVAILABLE', error: expect.stringContaining('missing-a, src, missing-b') });
      expect(execMock).not.toHaveBeenCalled();
    });
    it('keeps requested paths in the tool error but only file names on the failure card', async () => {
      const file = join(tmpdir(), 'weekly-report-fixture', 'missing-final.md');
      const result = await run({ ...validArgs, attachments: [file, 'also-gone.txt'] });
      expect(result).toMatchObject({
        ok: false, code: 'MAIL_ATTACHMENT_UNAVAILABLE',
        error: expect.stringContaining(file), userMessage: expect.stringContaining('missing-final.md, also-gone.txt'),
      });
      if (!result.ok) expect(result.userMessage).not.toContain(file);
      expect(JSON.stringify(result.meta?.artifact)).not.toContain(file);
      expect(execMock).not.toHaveBeenCalled();
    });

    it('rejects missing subject', async () => {
      const result = await run({ to: ['a@x.com'] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects empty subject', async () => {
      const result = await run({ subject: '', to: ['a@x.com'] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects missing to', async () => {
      const result = await run({ subject: 'Hi' });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects empty to array', async () => {
      const result = await run({ subject: 'Hi', to: [] });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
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
        expect(result.error).toContain('Mail is not connected on this computer, so email cannot be sent');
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
        'mail_send osascript failed',
        { connector: 'mail', code: 'not_authorized', detail: 'Not authorized to send Apple events to Mail.' },
      );
    });

    it('treats a timeout as an unconfirmed write instead of recommending a retry', async () => {
      const ctx = makeCtx();
      const rawError = Object.assign(
        new Error("Command failed: osascript -e 'tell application \"Mail\" to send message'"),
        { killed: true, signal: 'SIGTERM' },
      );
      execMock.mockRejectedValue(rawError);
      const result = await run(validArgs, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/结果无法确认|could not be confirmed/i);
        expect(result.error).toMatch(/不要直接重试|do not retry/i);
        expect(result.error).not.toMatch(/请稍后重试|Please try again later/i);
        expect(result.error).not.toContain('osascript -e');
      }
      expect(ctx.logger.warn).toHaveBeenCalledWith(
        'mail_send osascript failed',
        expect.objectContaining({ connector: 'mail', code: 'timeout' }),
      );
    });

    it('keeps saved draft text out of connector failures and their warning details', async () => {
      const ctx = makeCtx();
      const content = 'The confidential draft message';
      const failure = Object.assign(new Error(`Command failed: osascript -e ${content}`), {
        stderr: `Not authorized to send Apple events to Mail. ${content}`,
      });
      execMock.mockRejectedValueOnce(failure).mockRejectedValueOnce(new Error(content));

      const send = () => withPrivateMailDraftDiagnostics(() => run({ ...validArgs, content }, ctx));
      const scriptFailure = await send();
      expect(scriptFailure.ok).toBe(false);
      expect(JSON.stringify(scriptFailure)).not.toContain(content);
      expect(ctx.logger.warn).toHaveBeenCalledExactlyOnceWith(
        'mail_send osascript failed',
        { connector: 'mail', code: 'not_authorized' },
      );

      await expect(send()).resolves.toMatchObject({ ok: false, error: 'Mail send failed' });
    });

    it('wraps connector errors', async () => {
      execMock.mockRejectedValue(new Error('smtp down'));
      const result = await run(validArgs);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('Mail send failed: smtp down');
      expect((result as { meta?: { artifact?: unknown } }).meta?.artifact).toMatchObject({
        role: 'receipt',
        preview: expect.stringContaining('smtp down'),
        metadata: { success: false, failureReason: expect.stringContaining('smtp down') },
      });
    });
  });

  describe('happy path', () => {
    it('formats minimal send result', async () => {
      execMock.mockResolvedValue({
        data: {
          subject: 'Hi',
          to: ['a@x.com'],
          cc: [],
          bcc: [],
          attachments: [],
          sent: false, deliveryState: 'handed_off',
        },
      });
      const result = await run(validArgs);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('已交给「邮件」应用，尚未确认发出：Hi');
        expect(result.output).toContain('To: a@x.com');
        expect(result.output).not.toContain('CC:');
        expect(result.output).not.toContain('BCC:');
        expect(result.output).not.toContain('Attachments:');
        expect(result.meta).toMatchObject({
          action: 'send_message',
          connector: 'mail',
          sent: false, deliveryState: 'handed_off',
          subject: 'Hi',
          toCount: 1,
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
          name: '已交给「邮件」应用，尚未确认发出：Hi',
        });
        expect(artifact.name).not.toContain('@');
        expect(artifact.metadata?.action).toBe('send_message');
        const [normalized] = collectToolArtifactsFromMetadata(result.meta);
        expect(normalized).toMatchObject({
          kind: 'text',
          role: 'receipt',
          label: '已交给「邮件」应用，尚未确认发出：Hi',
        });
        expect(resolveArtifactRole(normalized)).toBe('receipt');
      }
      expect(execMock).toHaveBeenCalledWith('send_message', validArgs);
    });

    it('formats full send result with cc/bcc/attachments', async () => {
      execMock.mockResolvedValue({
        data: {
          subject: 'Report',
          to: ['a@x.com', 'b@x.com'],
          cc: ['c@x.com'],
          bcc: ['d@x.com'],
          attachments: ['report.pdf'],
          sent: false, deliveryState: 'handed_off',
        },
      });
      const workingDir = mkdtempSync(join(tmpdir(), 'mail-report-'));
      onTestFinished(() => rmSync(workingDir, { recursive: true, force: true }));
      writeFileSync(join(workingDir, 'report.pdf'), 'report');
      const result = await run({
        subject: 'Report',
        to: ['a@x.com', 'b@x.com'],
        cc: ['c@x.com'],
        bcc: ['d@x.com'],
        attachments: ['report.pdf'],
      }, makeCtx({ workingDir }));
      expect(execMock).toHaveBeenCalledWith('send_message', expect.objectContaining({
        attachments: [join(workingDir, 'report.pdf')],
      }));
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.output).toContain('已交给「邮件」应用，尚未确认发出：Report');
        expect(result.output).toContain('To: a@x.com, b@x.com');
        expect(result.output).toContain('CC: c@x.com');
        expect(result.output).toContain('BCC: d@x.com');
        expect(result.output).toContain('Attachments: report.pdf');
      }
    });
  });

  describe('onProgress', () => {
    it('emits starting progress', async () => {
      execMock.mockResolvedValue({
        data: { subject: 'Hi', to: ['a@x.com'], cc: [], bcc: [], attachments: [], sent: false, deliveryState: 'handed_off' },
      });
      const onProgress = vi.fn();
      await run(validArgs, makeCtx(), allowAll, onProgress);
      const stages = onProgress.mock.calls.map((c) => c[0].stage);
      expect(stages).toContain('starting');
    });
  });
});
