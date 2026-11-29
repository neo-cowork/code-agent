// ============================================================================
// MailSend (P0-6.3 Batch 4 — connectors: native ToolModule rewrite)
//
// 旧版: src/host/tools/connectors/mailSend.ts (legacy Tool + wrapLegacyTool)
// ============================================================================

import { getHostUiLocale } from '../../../config/hostUiLocale';
import { getHostConnectorCopy } from '../../../../shared/i18n/hostConnectorCopy';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import { getConnectorRegistry } from '../../../connectors';
import { MailboxOperationError } from '../../../connectors/mailbox/errors';
import { MAILBOX_CONNECTOR_ID } from '../../../../shared/constants';
import { formatConnectorUnavailableMessage } from './connectorStatusText';
import { shouldSendViaDirectMailbox } from './mailboxRoute';
import { createFailedReceiptArtifact, createVirtualArtifact } from '../../artifacts/artifactMeta';
import {
  appleScriptFailureForDisplay,
  appleScriptWriteFailureCode,
  describeAppleScriptWriteFailure,
} from './appleScriptWriteFailure';
import { shouldLogMailFailureDetail } from '../../outboundGuard';
import { mailSendSchema as schema } from './mailSend.schema';

function mailboxSendFailure(error: unknown): { text: string; code: string } {
  const code = error instanceof MailboxOperationError ? error.code : 'CONNECTOR_FAILED';
  const text = code === 'auth_failed'
    ? 'The mailbox authorization code was rejected.'
    : code === 'imap_disabled'
      ? 'IMAP or SMTP is turned off for this mailbox.'
      : 'The mailbox server could not be reached.';
  return { text, code };
}

function sentOutput(
  copy: { sent: string },
  separator: string,
  sent: { subject: string; to: string[]; cc: string[]; bcc: string[]; attachments: string[] },
): string {
  return [
    `${copy.sent}${separator}${sent.subject}`,
    `To: ${sent.to.join(', ')}`,
    sent.cc.length > 0 ? `CC: ${sent.cc.join(', ')}` : null,
    sent.bcc.length > 0 ? `BCC: ${sent.bcc.join(', ')}` : null,
    sent.attachments.length > 0 ? `Attachments: ${sent.attachments.join(', ')}` : null,
  ].filter(Boolean).join('\n');
}

async function executeDirectMailboxSend(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolResult<string>> {
  const connector = getConnectorRegistry().get(MAILBOX_CONNECTOR_ID);
  if (connector?.id !== MAILBOX_CONNECTOR_ID) {
    return { ok: false, error: formatConnectorUnavailableMessage('mail', 'send'), code: 'NOT_INITIALIZED' };
  }
  const locale = getHostUiLocale();
  const { separator, mail: copy } = getHostConnectorCopy(locale);
  try {
    const result = await connector.execute('send_message', args);
    const sent = result.data as {
      subject: string;
      to: string[];
      cc: string[];
      bcc: string[];
      attachments: string[];
      sent: boolean;
    };
    ctx.logger.debug('mail_send', { connector: MAILBOX_CONNECTOR_ID, subject: sent.subject, toCount: sent.to.length });
    const output = sentOutput(copy, separator, sent);
    return {
      ok: true,
      output,
      meta: {
        action: 'send_message',
        connector: MAILBOX_CONNECTOR_ID,
        sent: sent.sent,
        subject: sent.subject,
        to: sent.to,
        cc: sent.cc,
        bcc: sent.bcc,
        attachments: sent.attachments,
        toCount: sent.to.length,
        artifact: createVirtualArtifact({
          sourceTool: schema.name,
          kind: 'text',
          role: 'receipt',
          sessionId: ctx.sessionId,
          name: `${copy.sent}${separator}${sent.subject}`,
          mimeType: 'text/markdown',
          contentLength: output.length,
          preview: output.slice(0, 500),
          metadata: {
            connector: MAILBOX_CONNECTOR_ID,
            action: 'send_message',
            subject: sent.subject,
            sent: sent.sent,
            toCount: sent.to.length,
            attachmentCount: sent.attachments.length,
          },
        }),
      },
    };
  } catch (error) {
    const failure = mailboxSendFailure(error);
    ctx.logger.warn('mailbox send failed', { connector: MAILBOX_CONNECTOR_ID, code: failure.code });
    const to = (args.to as unknown[]).filter((item): item is string => typeof item === 'string');
    const title = String(args.subject);
    const failureName = title ? `${copy.sendFailed}${separator}${title}` : copy.sendFailed;
    const recipientLine = `To: ${to.join(', ')}`;
    return {
      ok: false,
      error: failure.text,
      code: failure.code,
      meta: {
        action: 'send_message',
        connector: MAILBOX_CONNECTOR_ID,
        subject: args.subject,
        to,
        toCount: to.length,
        failureReason: failure.text,
        artifact: createFailedReceiptArtifact({
          sourceTool: schema.name,
          sessionId: ctx.sessionId,
          action: 'send_message',
          name: failureName,
          error: failure.text,
          metadata: { connector: MAILBOX_CONNECTOR_ID, subject: args.subject, toCount: to.length },
          detailLines: [recipientLine],
        }),
      },
    };
  }
}

async function executeMailSend(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  if (typeof args.subject !== 'string' || args.subject.length === 0) {
    return { ok: false, error: 'subject must be a non-empty string', code: 'INVALID_ARGS' };
  }
  if (!Array.isArray(args.to) || args.to.length === 0) {
    return { ok: false, error: 'to must be a non-empty array of strings', code: 'INVALID_ARGS' };
  }

  const permit = await canUseTool(schema.name, args);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: schema.name });

  if (await shouldSendViaDirectMailbox(args.from)) {
    return executeDirectMailboxSend(args, ctx);
  }

  const connector = getConnectorRegistry().get('mail');
  if (!connector) {
    return { ok: false, error: formatConnectorUnavailableMessage('mail', 'send'), code: 'NOT_INITIALIZED' };
  }

  const locale = getHostUiLocale();
  const { separator, mail: copy, appleScriptFailure } = getHostConnectorCopy(locale);
  try {
    const result = await connector.execute('send_message', args);
    const sent = result.data as {
      subject: string;
      to: string[];
      cc: string[];
      bcc: string[];
      attachments: string[];
      sent: boolean;
    };
    ctx.logger.debug('mail_send', { subject: sent.subject, toCount: sent.to.length });
    const output = sentOutput(copy, separator, sent);

    return {
      ok: true,
      output,
      meta: {
        action: 'send_message',
        connector: 'mail',
        sent: sent.sent,
        subject: sent.subject,
        to: sent.to,
        cc: sent.cc,
        bcc: sent.bcc,
        attachments: sent.attachments,
        toCount: sent.to.length,
        artifact: createVirtualArtifact({
          sourceTool: schema.name,
          kind: 'text',
          role: 'receipt',
          sessionId: ctx.sessionId,
          name: `${copy.sent}${separator}${sent.subject}`,
          mimeType: 'text/markdown',
          contentLength: output.length,
          preview: output.slice(0, 500),
          metadata: {
            connector: 'mail',
            action: 'send_message',
            subject: sent.subject,
            sent: sent.sent,
            toCount: sent.to.length,
            attachmentCount: sent.attachments.length,
          },
        }),
      },
    };
  } catch (error) {
    const failure = describeAppleScriptWriteFailure(
      'Mail',
      'Mail send failed',
      error,
      ctx.logger,
      schema.name,
      shouldLogMailFailureDetail(),
    );
    const to = (args.to as unknown[]).filter((item): item is string => typeof item === 'string');
    const title = String(args.subject);
    const failureName = title ? `${copy.sendFailed}${separator}${title}` : copy.sendFailed;
    const userMessage = locale === 'en' ? appleScriptFailureForDisplay(error, 'Mail', appleScriptFailure) : undefined;
    const recipientLine = `To: ${to.join(', ')}`;
    return {
      ok: false,
      error: failure,
      ...(userMessage ? { userMessage } : {}),
      ...appleScriptWriteFailureCode(error),
      meta: {
        action: 'send_message',
        connector: 'mail',
        subject: args.subject,
        to,
        toCount: to.length,
        failureReason: failure,
        artifact: createFailedReceiptArtifact({
          sourceTool: schema.name,
          sessionId: ctx.sessionId,
          action: 'send_message',
          name: failureName,
          ...(userMessage ? { preview: [`${failureName}${separator}${userMessage}`, recipientLine].join('\n') } : {}),
          error: failure,
          metadata: { connector: 'mail', subject: args.subject, toCount: to.length },
          detailLines: [recipientLine],
        }),
      },
    };
  }
}

class MailSendHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeMailSend(args, ctx, canUseTool, onProgress);
  }
}

export const mailSendModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new MailSendHandler();
  },
};
