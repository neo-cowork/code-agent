import { declaredDesktopReport, reviewDesktopReceipt } from './desktopClose';
import type { Message } from '../../../shared/contract';
import { getAttachmentId } from '../../../shared/utils/messageAttachments';
import { hasDesktopAppshotBlock } from '../../../shared/contract/appshot';
import { stripDesktopDeclaration } from '../../../shared/modelMarkupStrip';
import { desktopVerification } from '../../../shared/i18n/desktopVerification';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { parseCronRunDigest } from '../../../shared/cronRunDigest';
import { extractTaskOutcome } from '../../task/taskOutcomeMarkerStrip';
import { desktopReportRule, desktopWrite } from '../../task/desktopVerification';
import type { RuntimeContext } from './runtimeContext';
import { createLogger } from '../../services/infra/logger';

const logger = createLogger('DesktopSettlement');

export function hasAppshot(message?: Message): boolean {
  return Boolean((message?.content && hasDesktopAppshotBlock(message.content)) ||
    message?.attachments?.some(attachment => getAttachmentId(attachment).startsWith('appshot-')));
}

export function prepareDesktopClose(ctx: RuntimeContext, raw: string) {
  const write = desktopWrite(ctx.messages);
  const content = stripDesktopDeclaration(raw);
  const window = write?.window;
  const reminder = write && !ctx.control.isCancelled && !write.observation && !ctx.control.forceFinalResponseReason
    && !ctx.control.isInterrupted && !ctx.control.runAbortController?.signal.aborted && ctx.turn.claimDesktopLook()
    ? `Look at the same window after the last desktop change (${window ? `window_id=${window.id}, pid=${window.pid ?? 'unknown'}` : 'target unknown, do not guess'}). Use a read only. Describe the visible effect that confirms it, or say you cannot confirm. Declare the status in a final <!--neo-look:readId|confirmed|exact quote--> or <!--neo-look:readId|unconfirmed--> line using the observation call ID.${desktopReportRule(write)} Do not ask the user or repeat the action.`
    : undefined;
  return { content, reminder, settle(message: Message, modelText = message.content) {
    if (content !== raw || write) delete message.responsesOutput;
    if (content !== raw) {
      message.content = stripDesktopDeclaration(message.content);
      message.contentParts = [{ type: 'text', text: message.content }];
    }
    if (!write) return;
    const report = extractTaskOutcome(message.content);
    const declaration = /(?:^|\n)<!--neo-look:([\w.:-]{1,128})\|([a-z]{1,16})(?:\|([^|\r\n]{4,160}))?-->\s*$/.exec(raw);
    const [, readId, status, quote] = declaration ?? [];
    const verdict = !declaration || raw.indexOf('<!--neo-look') !== raw.lastIndexOf('<!--neo-look') ? 'declaration'
      : reviewDesktopReceipt(write, { writeId: write.id, readId, status }, report.text, quote ?? '');
    if (verdict === 'confirmed') {
      message.metadata = { ...message.metadata, desktopEvidence: { writeId: write.id, readId, status: 'confirmed' } };
      return;
    }
    logger.warn('Desktop result left unverified', { rule: verdict, writeId: write.id, readId: write.observation?.id });
    message.metadata = { ...message.metadata, desktopVerification: 'unverified' };
    const warning = desktopVerification[getHostUiLocale()].explanation;
    // Host gates either wrap the model text or replace it. Their notices stay, and so do failure accounts and
    // cron signals. A partial outcome already carries its reason in the marker.
    const own = stripDesktopDeclaration(modelText);
    const at = message.content.indexOf(own);
    const { status: outcome, reason } = report.outcome ?? {};
    if (at < 0 || outcome === 'failed' || (outcome === 'partial' && !reason) || parseCronRunDigest(message.content).notDone) {
      message.content = [message.content, warning].join('\n\n');
    } else {
      const marker = report.outcome ? message.content.trimStart().split('\n', 1)[0] : '';
      // No other model text is published, wherever it stands, because the host cannot tell a claim by its wording.
      const body = declaredDesktopReport(write, raw);
      message.content = (marker ? marker + '\n' : '') + [warning, message.content.slice(0, at).trim(),
        report.text.includes(body) ? body : '', message.content.slice(at + own.length).trim()].filter(Boolean).join('\n\n');
    }
    message.contentParts = [{ type: 'text', text: message.content }];
  } };
}
