// ============================================================================
// MailSend (P0-6.3 Batch 4 — connectors: native ToolModule rewrite)
//
// 旧版: src/host/tools/connectors/mailSend.ts (legacy Tool + wrapLegacyTool)
// ============================================================================

import { isReadableMailAttachment, MailSendFailure } from '../../../connectors/native/mail';
import { mailHandoff } from '../../../../shared/i18n/mailHandoff';
import path from 'node:path';
import { isMailDraftDispatch } from '../../outboundGuard';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { MailQueueTimeout } from '../../../connectors/native/mailWriteBudget';
import { stoppableWhileWaiting } from '../../../connectors/native/waitStop';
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
import { MAILBOX_CONNECTOR_ID } from '../../../../shared/constants';
import { formatConnectorUnavailableMessage } from './connectorStatusText';
import { normalizeInReplyTo, normalizeReferences } from '../../../connectors/mailbox/messageHeaders';
import { accountNotConnected, chooseMailRoute, isMailForwardSession, mailboxFailure, readDirectMailbox } from './mailboxRoute';
import { createFailedReceiptArtifact, createVirtualArtifact } from '../../artifacts/artifactMeta';
import {
  appleScriptFailureForDisplay,
  appleScriptWriteFailureCode,
  describeAppleScriptWriteFailure,
} from './appleScriptWriteFailure';
import { shouldLogMailFailureDetail } from '../../outboundGuard';
import { mailboxWaitReplyCopy } from '../../../../shared/i18n/mailboxWaitReply';
import { mailSendSchema as schema } from './mailSend.schema';

function sentOutput(
  copy: { sent: string },
  separator: string,
  sent: { subject: string; to: string[]; cc: string[]; bcc: string[]; attachments: string[] },
  missingAttachments: string[] = [],
): string {
  return [
    `${copy.sent}${separator}${sent.subject}`,
    `To: ${sent.to.join(', ')}`,
    sent.cc.length > 0 ? `CC: ${sent.cc.join(', ')}` : null,
    sent.bcc.length > 0 ? `BCC: ${sent.bcc.join(', ')}` : null,
    sent.attachments.length > 0 ? `Attachments: ${sent.attachments.join(', ')}` : null,
    missingAttachments.length > 0 ? `Not attached (no such file): ${missingAttachments.join(', ')}` : null,
  ].filter(Boolean).join('\n');
}

/** Attachment paths as the model wrote them, each resolved against the task folder when relative. */
function taskFolderAttachments(value: unknown, workingDir: string): Array<{ asked: string; file: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((asked) => ({ asked, file: path.resolve(workingDir, asked.trim()) }));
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
  const requested = taskFolderAttachments(args.attachments, ctx.workingDir);
  try {
    const result = await connector.execute('send_message', {
      ...args,
      attachments: requested.map((item) => item.file),
    });
    const sent = result.data as {
      subject: string;
      to: string[];
      cc: string[];
      bcc: string[];
      attachments: string[];
      sent: boolean;
      messageId?: string;
      sendingAccount?: string;
      acceptedPrimaryRecipients?: string[];
    };
    const attached = new Set(sent.attachments);
    const missingAttachments = requested.filter((item) => !attached.has(item.file)).map((item) => item.asked);
    ctx.logger.debug('mail_send', { connector: MAILBOX_CONNECTOR_ID, subject: sent.subject, toCount: sent.to.length });
    const output = sentOutput(copy, separator, sent, missingAttachments);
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
        ...(args.waitForReply === true ? {
          mailboxWaitRequested: true,
          sendingAccount: sent.sendingAccount,
          acceptedPrimaryRecipients: sent.acceptedPrimaryRecipients,
        } : {}),
        ...(typeof sent.messageId === 'string' && sent.messageId ? { messageId: sent.messageId } : {}),
        ...(missingAttachments.length > 0 ? { missingAttachments } : {}),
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
    const failure = mailboxFailure(error, 'send');
    const uncertain = args.waitForReply === true && (failure.code === 'network' || failure.code === 'server_error');
    if (uncertain) {
      failure.text = mailboxWaitReplyCopy[locale].unknownSend;
    }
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
        ...(uncertain ? { mailboxWaitOutcomeUncertain: true } : {}),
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

  // A detached draft has no original turn to persist the wait or handle uncertain delivery.
  if (args.waitForReply === true && isMailDraftDispatch()) {
    return { ok: false, code: 'ORIGINAL_TASK_REQUIRED', error: mailboxWaitReplyCopy[getHostUiLocale()].originalTaskRequired };
  }

  const permit = await canUseTool(schema.name, args);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: schema.name });

  const direct = await readDirectMailbox();
  // A forwarded mail's result goes back out from the mailbox it came in on, never the Mail app's account.
  const forwardSession = isMailForwardSession(ctx.sessionId);
  const route = chooseMailRoute(direct, args.from, forwardSession);
  if (args.waitForReply === true) {
    if (!direct?.connected || (args.from && route.kind !== 'direct')) {
      return { ok: false, code: 'ACCOUNT_NOT_CONNECTED', error: mailboxWaitReplyCopy[getHostUiLocale()].unavailable };
    }
    return executeDirectMailboxSend({ ...args, from: direct.address }, ctx);
  }
  if (route.kind === 'direct') return executeDirectMailboxSend(args, ctx);
  if (route.kind === 'not_connected') return accountNotConnected(route, 'from');
  if (forwardSession) {
    return {
      ok: false,
      code: 'ACCOUNT_NOT_CONNECTED',
      error: 'This task came in by mail, and its mail can only be sent from the mailbox it came in on, which is not connected now. Nothing was sent. That mailbox can be connected again on the Connectors page.',
    };
  }
  const from = typeof args.from === 'string' ? args.from.trim() : '';
  if (from) {
    // The Mail app always sends from its own default account; sending anyway would put another
    // sender on a message approved as coming from this one.
    const instead = direct ? `, or pass ${direct.address} as from to send from the directly connected mailbox` : '';
    return {
      ok: false,
      code: 'MAIL_APP_SENDER_UNSUPPORTED',
      error: `The Mail app sends from its own default account and cannot send as ${from}. Nothing was sent. Leave from out to send from the Mail app's account${instead}.`,
    };
  }
  // AppleScript Mail cannot set RFC reply headers. Dropping them would send a new mail
  // outside the exchange the user approved, so this path refuses instead.
  if (normalizeInReplyTo(args.inReplyTo) || normalizeReferences(args.references).length > 0) {
    return {
      ok: false,
      code: 'MAIL_APP_THREADING_UNSUPPORTED',
      error: 'The Mail app cannot place this reply in the original exchange. Nothing was sent. Send it from the connected mailbox instead.',
    };
  }

  const connector = getConnectorRegistry().get('mail');
  if (!connector) {
    return { ok: false, error: formatConnectorUnavailableMessage('mail', 'send'), code: 'NOT_INITIALIZED' };
  }

  const locale = getHostUiLocale();
  const { separator, mail: copy, appleScriptFailure } = getHostConnectorCopy(locale);
  const handoff = mailHandoff[locale];
  try {
    const requested = taskFolderAttachments(args.attachments, ctx.workingDir);
    const missing = requested.filter(item => !isReadableMailAttachment(item.file)).map(item => item.asked);
    if (missing.length) throw MailSendFailure.unavailable(handoff.missing, missing);
    const payload = requested.length ? { ...args, attachments: requested.map(item => item.file) } : args;
    const result = await stoppableWhileWaiting(ctx.abortSignal, () => connector.execute('send_message', payload));
    const sent = result.data as {
      subject: string;
      to: string[];
      cc: string[];
      bcc: string[];
      attachments: string[];
      sent: false;
      deliveryState: 'handed_off';
    };
    const delivery = { sent: sent.sent, deliveryState: sent.deliveryState };
    ctx.logger.debug('mail_send', { subject: sent.subject, toCount: sent.to.length });
    const preview = sentOutput({ sent: handoff.summary }, separator, {
      ...sent, attachments: sent.attachments.map(file => path.basename(file)),
    });
    const output = [preview, handoff.guidance].join('\n');

    return {
      ok: true,
      output,
      meta: {
        action: 'send_message',
        connector: 'mail',
        ...delivery,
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
          name: `${handoff.summary}${separator}${sent.subject}`,
          mimeType: 'text/markdown',
          contentLength: output.length,
          preview: preview.slice(0, 500),
          metadata: {
            connector: 'mail',
            action: 'send_message',
            subject: sent.subject,
            ...delivery,
            toCount: sent.to.length,
            attachmentCount: sent.attachments.length,
          },
        }),
      },
    };
  } catch (error) {
    const failure = error instanceof MailSendFailure ? error.message : describeAppleScriptWriteFailure(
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
    const failureText = error instanceof MailQueueTimeout ? copy.sendBusy : failure;
    const userMessage = error instanceof MailSendFailure ? error.userMessage
      : error instanceof MailQueueTimeout ? failureText
      : locale === 'en' ? appleScriptFailureForDisplay(error, 'Mail', appleScriptFailure) : undefined;
    const recipientLine = `To: ${to.join(', ')}`;
    return {
      ok: false,
      error: failureText,
      ...(userMessage ? { userMessage } : {}),
      ...(error instanceof MailQueueTimeout || error instanceof MailSendFailure ? { code: error.code } : appleScriptWriteFailureCode(error)),
      meta: {
        action: 'send_message',
        connector: 'mail',
        subject: args.subject,
        to,
        toCount: to.length,
        failureReason: error instanceof MailSendFailure ? error.userMessage : failure,
        artifact: createFailedReceiptArtifact({
          sourceTool: schema.name,
          sessionId: ctx.sessionId,
          action: 'send_message',
          name: failureName,
          ...(userMessage ? { preview: [`${failureName}${separator}${userMessage}`, recipientLine].join('\n') } : {}),
          error: error instanceof MailSendFailure ? error.userMessage : failureText,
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
