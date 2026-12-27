// ============================================================================
// MailDraft (P0-6.3 Batch 4 — connectors: native ToolModule rewrite)
//
// 旧版: src/host/tools/connectors/mailDraft.ts (legacy Tool + wrapLegacyTool)
// ============================================================================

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
import { formatConnectorUnavailableMessage } from './connectorStatusText';
import { createFailedReceiptArtifact, createVirtualArtifact } from '../../artifacts/artifactMeta';
import { appleScriptFailureForDisplay, appleScriptWriteFailureCode, describeAppleScriptWriteFailure } from './appleScriptWriteFailure';
import { mailDraftSchema as schema } from './mailDraft.schema';
import { mailDraftRecipientError } from './mailRecipientCheck';

function normalizeAddresses(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value
      .split(/[,\n;]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function textArg(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

async function executeMailDraft(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  if (typeof args.subject !== 'string' || args.subject.length === 0) {
    return { ok: false, error: 'subject must be a non-empty string', code: 'INVALID_ARGS' };
  }
  const recipientError = mailDraftRecipientError(args);
  if (recipientError) return { ok: false, error: recipientError, code: 'MAIL_RECIPIENT_REQUIRED' };

  const permit = await canUseTool(schema.name, args);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: schema.name });

  const connector = getConnectorRegistry().get('mail');
  if (!connector) {
    return { ok: false, error: formatConnectorUnavailableMessage('mail', 'create'), code: 'NOT_INITIALIZED' };
  }

  const locale = getHostUiLocale();
  const { separator, mail: copy, appleScriptFailure } = getHostConnectorCopy(locale);
  try {
    const result = await stoppableWhileWaiting(ctx.abortSignal, () => connector.execute('draft_message', args));
    const draft = result.data as {
      subject: string;
      to: string[];
      cc: string[];
      bcc: string[];
      attachments: string[];
      saved: boolean;
    };
    ctx.logger.debug('mail_draft', { subject: draft.subject, saved: draft.saved });

    const to = normalizeAddresses(draft.to);
    const cc = normalizeAddresses(draft.cc);
    const bcc = normalizeAddresses(draft.bcc);
    const output = [
      `${copy.drafted}${separator}${draft.subject}`,
      `To: ${to.join(', ')}`,
      cc.length > 0 ? `CC: ${cc.join(', ')}` : null,
      bcc.length > 0 ? `BCC: ${bcc.join(', ')}` : null,
      draft.attachments.length > 0 ? `Attachments: ${draft.attachments.join(', ')}` : null,
      `${copy.status}${separator}${draft.saved ? copy.saved : copy.unsaved}`,
    ].filter(Boolean).join('\n');

    return {
      ok: true,
      output,
      meta: {
        action: 'draft_message',
        connector: 'mail',
        saved: draft.saved,
        subject: draft.subject,
        to,
        cc,
        bcc,
        attachments: draft.attachments,
        previewItem: {
          kind: 'message_draft',
          title: draft.subject,
          subtitle: to.join(', '),
          status: draft.saved ? 'ready' : 'draft',
          content: {
            text: [
              `To: ${to.join(', ')}`,
              cc.length > 0 ? `CC: ${cc.join(', ')}` : null,
              bcc.length > 0 ? `BCC: ${bcc.join(', ')}` : null,
              `Subject: ${draft.subject}`,
              '',
              textArg(args.content),
            ].filter((line) => line !== null).join('\n'),
            summary: `To: ${to.join(', ')}`,
          },
          actions: [
            { kind: 'copy', label: 'Copy' },
            { kind: 'send', label: 'Send' },
          ],
          priority: 80,
        },
        artifact: createVirtualArtifact({
          sourceTool: schema.name,
          kind: 'text',
          role: 'receipt',
          sessionId: ctx.sessionId,
          name: `${copy.drafted}${separator}${draft.subject}`,
          mimeType: 'text/markdown',
          contentLength: output.length,
          preview: output.slice(0, 500),
          metadata: {
            connector: 'mail',
            action: 'draft_message',
            subject: draft.subject,
            saved: draft.saved,
            toCount: to.length,
            attachmentCount: draft.attachments.length,
          },
        }),
      },
    };
  } catch (error) {
    const failure = describeAppleScriptWriteFailure(
      'Mail',
      'Mail draft failed',
      error,
      ctx.logger,
      schema.name,
    );
    const to = normalizeAddresses(args.to);
    const title = String(args.subject);
    const failureName = title ? `${copy.draftFailed}${separator}${title}` : copy.draftFailed;
    const userMessage = error instanceof MailQueueTimeout ? copy.draftBusy
      : locale === 'en' ? appleScriptFailureForDisplay(error, 'Mail', appleScriptFailure) : undefined;
    const recipientLine = `To: ${to.join(', ')}`;
    return {
      ok: false,
      error: error instanceof MailQueueTimeout ? copy.draftBusy : failure,
      ...(userMessage ? { userMessage } : {}),
      ...(error instanceof MailQueueTimeout ? { code: error.code } : appleScriptWriteFailureCode(error)),
      meta: {
        action: 'draft_message',
        connector: 'mail',
        subject: args.subject,
        to,
        toCount: to.length,
        failureReason: failure,
        artifact: createFailedReceiptArtifact({
          sourceTool: schema.name,
          sessionId: ctx.sessionId,
          action: 'draft_message',
          name: failureName,
          ...(userMessage ? { preview: [`${failureName}${separator}${userMessage}`, recipientLine].join('\n') } : {}),
          error: error instanceof MailQueueTimeout ? copy.draftBusy : failure,
          metadata: { connector: 'mail', subject: args.subject, toCount: to.length },
          detailLines: [recipientLine],
        }),
      },
    };
  }
}

class MailDraftHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeMailDraft(args, ctx, canUseTool, onProgress);
  }
}

export const mailDraftModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new MailDraftHandler();
  },
};
