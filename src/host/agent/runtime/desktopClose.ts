import type { Message } from '../../../shared/contract';
import { getAttachmentId } from '../../../shared/utils/messageAttachments';
import { hasDesktopAppshotBlock } from '../../../shared/contract/appshot';
import { stripDesktopDeclaration } from '../../../shared/modelMarkupStrip';
import { desktopVerification } from '../../../shared/i18n/desktopVerification';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { extractTaskOutcome } from '../../task/taskOutcomeMarkerStrip';
import { desktopWrite } from '../../task/desktopVerification';
import type { RuntimeContext } from './runtimeContext';

export function hasAppshot(message?: Message): boolean {
  return Boolean((message?.content && hasDesktopAppshotBlock(message.content)) ||
    message?.attachments?.some(attachment => getAttachmentId(attachment).startsWith('appshot-')));
}

export function prepareDesktopClose(ctx: RuntimeContext, raw: string) {
  const write = desktopWrite(ctx.messages);
  const content = stripDesktopDeclaration(raw);
  const observation = write?.observation;
  const window = write?.window;
  const reminder = write && !ctx.control.isCancelled && !observation && !ctx.control.forceFinalResponseReason
    && !ctx.control.isInterrupted && !ctx.control.runAbortController?.signal.aborted && ctx.turn.claimDesktopLook()
    ? `Look at the same window after the last desktop change (${window ? `window_id=${window.id}, pid=${window.pid ?? 'unknown'}` : 'target unknown, do not guess'}). Use a read only. Describe the visible effect that confirms it, or say you cannot confirm. Do not ask the user or repeat the action.`
    : undefined;
  return { content, reminder, settle(message: Message) {
    if (content !== raw) message.contentParts = [{ type: 'text', text: message.content }];
    if (!write) return;
    const declaration = /(?:^|\n)<!--neo-look:([\w.:-]{1,128})\|([^\r\n]{4,160})-->\s*$/.exec(raw);
    const [, readId, quote] = declaration ?? [];
    if (observation && declaration && raw.indexOf('<!--neo-look') === raw.lastIndexOf('<!--neo-look')
      && readId === observation.id && quote.trim().length >= 4 && !quote.includes('-->')
      && observation.text.includes(quote) && extractTaskOutcome(message.content).text.includes(quote)) {
      message.metadata = { ...message.metadata, desktopEvidence: { writeId: write.id, readId } };
      return;
    }
    message.metadata = { ...message.metadata, desktopVerification: 'unverified' };
    const warning = desktopVerification[getHostUiLocale()].explanation;
    if (!message.content.includes(warning)) message.content = [message.content, warning].filter(Boolean).join('\n\n');
    message.contentParts = [{ type: 'text', text: message.content }];
  } };
}
