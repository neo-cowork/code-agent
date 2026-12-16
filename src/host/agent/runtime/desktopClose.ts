import type { Message } from '../../../shared/contract';
import { getAttachmentId } from '../../../shared/utils/messageAttachments';
import { hasDesktopAppshotBlock } from '../../../shared/contract/appshot';
import { stripDesktopDeclaration } from '../../../shared/modelMarkupStrip';
import { desktopVerification } from '../../../shared/i18n/desktopVerification';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { parseCronRunDigest } from '../../../shared/cronRunDigest';
import { extractTaskOutcome } from '../../task/taskOutcomeMarkerStrip';
import { desktopWrite } from '../../task/desktopVerification';
import type { RuntimeContext } from './runtimeContext';

export function hasAppshot(message?: Message): boolean {
  return Boolean((message?.content && hasDesktopAppshotBlock(message.content)) ||
    message?.attachments?.some(attachment => getAttachmentId(attachment).startsWith('appshot-')));
}

// A declaration must preserve the whole observed value. Only a native role
// label and final punctuation can be omitted, never a clause or another line.
function matchesStatement(value: string, quote: string): boolean {
  return value === quote || value === quote + '.' || value === quote + '。';
}

// An exact quote can itself be a question, a hedge or a pending check.
// Apply both languages regardless of UI locale or the native role label.
const inconclusiveZh = /无法|不能|尚未|未能|未(?:知|明|定|确认|确定|核实|核对|验证)|不(?:确定|清楚|明确|详|明|知道|肯定)|是否|能否|有待|待(?:确认|确定|定|核实|核对|验证|检查)|仍需|可能|似乎|或许|也许/;
const inconclusiveEn = /\b(?:cannot|unable|not|uncertain|unclear|unconfirmed|unverified|unsure|unknown|undetermined|inconclusive|indeterminate|pending|awaiting|whether|maybe|possibly|perhaps|appears|seems|might|may|could|yet|tbd)\b|n['’]t\b/i;

function matchesObservedEffect(text: string, quote: string): boolean {
  const value = text.replace(/^AX(?:TextArea|TextField|StaticText)[ \t]+/, '');
  if (!matchesStatement(value, quote)) return false;
  return !/[?？]/.test(value) && !inconclusiveZh.test(value) && !inconclusiveEn.test(value);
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
    const report = extractTaskOutcome(message.content);
    const declaration = /(?:^|\n)<!--neo-look:([\w.:-]{1,128})\|([^\r\n]{4,160})-->\s*$/.exec(raw);
    const [, readId, quote] = declaration ?? [];
    if (observation && declaration && raw.indexOf('<!--neo-look') === raw.lastIndexOf('<!--neo-look')
      && readId === observation.id && quote.trim().length >= 4 && !quote.includes('-->')
      && matchesObservedEffect(observation.text, quote) && !write.priorState?.includes(quote)
      && matchesStatement(report.text, quote)) {
      message.metadata = { ...message.metadata, desktopEvidence: { writeId: write.id, readId } };
      return;
    }
    message.metadata = { ...message.metadata, desktopVerification: 'unverified' };
    const warning = desktopVerification[getHostUiLocale()].explanation;
    // Keep structured failure/cron signals intact, but never publish an unsupported success claim.
    if ((report.outcome && report.outcome.status !== 'done') || parseCronRunDigest(message.content).notDone) {
      message.content = [message.content, warning].join('\n\n');
    } else {
      const marker = report.outcome ? message.content.trimStart().split('\n', 1)[0] : '';
      message.content = marker ? marker + '\n' + warning : warning;
    }
    message.contentParts = [{ type: 'text', text: message.content }];
  } };
}
