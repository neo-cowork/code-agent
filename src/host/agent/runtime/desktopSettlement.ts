import { reviewDesktopReceipt } from './desktopClose';
import type { Message } from '../../../shared/contract';
import { getAttachmentId } from '../../../shared/utils/messageAttachments';
import { hasDesktopAppshotBlock } from '../../../shared/contract/appshot';
import { stripDesktopDeclaration } from '../../../shared/modelMarkupStrip';
import { desktopVerification } from '../../../shared/i18n/desktopVerification';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { extractTaskOutcome, TASK_OUTCOME_MARKER, withoutTaskOutcomeMarker } from '../../task/taskOutcomeMarkerStrip';
import { leavesOnlyHandedBackSteps } from '../../task/backgroundRunOutcome';
import { DESKTOP_UNCONFIRMED_RULE, desktopWrite, linesReadBefore } from '../../task/desktopVerification';
import { cronResultBlocks } from './deliverableDiskCheck';
import { isScheduledRun, withCronSignals } from './desktopCronReply';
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
    ? `Look at the same window after the last desktop change (${window ? `window_id=${window.id}, pid=${window.pid ?? 'unknown'}` : 'target unknown, do not guess'}). Use a read only. Describe the visible effect that confirms it, or say you cannot confirm. Declare the status in a final <!--neo-look:readId|confirmed|exact quote--> or <!--neo-look:readId|unconfirmed--> line using the observation call ID. ${DESKTOP_UNCONFIRMED_RULE} Do not ask the user or repeat the action.`
    : undefined;
  // `wrapped` is the model's text behind any host prefix, as a close check received it. Null means the check replaced it.
  return { content, reminder, settle(message: Message, modelText = message.content, wrapped: string | null = modelText) {
    if (content !== raw || write) delete message.responsesOutput;
    if (content !== raw) {
      message.content = stripDesktopDeclaration(message.content);
      message.contentParts = [{ type: 'text', text: message.content }];
    }
    if (!write) return;
    const report = extractTaskOutcome(message.content);
    const declaration = /(?:^|\n)<!--neo-look:([\w.:-]{1,128})\|([a-z]{1,16})(?:\|([^|\r\n]{1,160}))?-->\s*$/.exec(raw);
    const [, readId, status, quote] = declaration ?? [];
    const verdict = !declaration || raw.indexOf('<!--neo-look') !== raw.lastIndexOf('<!--neo-look') ? 'declaration'
      : reviewDesktopReceipt(write, { writeId: write.id, readId, status }, report.text, quote ?? '');
    if (verdict === 'confirmed') {
      message.metadata = { ...message.metadata, desktopEvidence: { writeId: write.id, readId, status: 'confirmed' } };
      return;
    }
    logger.warn('Desktop result left unverified', { rule: verdict, writeId: write.id, readId: write.observation?.id });
    message.metadata = { ...message.metadata, desktopVerification: 'unverified' };
    const { explanation: warning, earlier } = desktopVerification[getHostUiLocale()];
    // A reported failure proves nothing about the last change either, so every outcome follows one rule: host notices
    // stay, and a line of model text stays only with a source older than the write, presented as that older text.
    const { text, outcome, remainingWork } = report;
    const kept = linesReadBefore(write, stripDesktopDeclaration(modelText).replace(cronResultBlocks, ''));
    const parts = wrapped === null ? [text]
      : [wrapped.slice(0, wrapped.length - modelText.length), kept && `${earlier}\n${kept}`, message.content.slice(wrapped.length)];
    const notes = parts.map(part => part.replace(cronResultBlocks, '').trim()).filter(Boolean);
    const body = (wrapped === null ? [...notes, warning] : [warning, ...notes]).join('\n\n');
    // A reason is one more free-text account by the model. Only one the host wrote stays with the status.
    const reason = message.metadata?.taskOutcome?.reason;
    const marker = outcome && TASK_OUTCOME_MARKER + JSON.stringify({
      status: !remainingWork && leavesOnlyHandedBackSteps(ctx.messages, outcome) ? 'done' : outcome.status,
      ...(reason ? { reason } : {}), ...(remainingWork ? { remainingWork } : {}),
    });
    const reply = isScheduledRun(ctx.sessionId) ? withCronSignals(body, warning, text, ctx.workingDirectory) : body;
    message.content = marker ? `${marker}\n${reply}` : reply;
    message.contentParts = [{ type: 'text', text: message.content }];
    // Only a helper's verdict is read from its first line. A chat shows its reply as is, so there the status moves to metadata.
    if (!ctx.auxiliaryRun) Object.assign(message, withoutTaskOutcomeMarker(message));
  } };
}
