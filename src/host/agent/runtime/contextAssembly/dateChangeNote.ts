import { formatTodayAnchor } from '../../../../shared/todayAnchor';
import { appendPromptBlockWithinBudget } from './promptBudget';
import { logger, type ContextAssemblyCtx } from './shared';

function buildDateChangeNote(messages: ContextAssemblyCtx['runtime']['messages']) {
  // Tool iterations may already have assistant messages in the current turn.
  let index = messages.length - 1;
  while (index >= 0 && messages[index].role !== 'user') index--;
  for (index--; index >= 0; index--) {
    if (messages[index].role !== 'assistant') continue;
    const previous = new Date(messages[index].timestamp);
    if (!Number.isFinite(previous.getTime())) return '';
    const previousDate = formatTodayAnchor(previous).isoDate;
    const today = formatTodayAnchor().isoDate;
    if (previousDate === today) return '';
    const block = `<date_change>
The previous turn of this conversation was on ${previousDate}; today is ${today}. Time has passed since then. Dates in earlier replies were right for their day, so do not present today's date as a correction of an earlier reply; just answer for today.
</date_change>`;
    return { block, previousDate, today };
  }
  return '';
}

export function appendDateChangeNote(tailWorking: string, ctx: ContextAssemblyCtx): string {
  const note = buildDateChangeNote(ctx.runtime.messages);
  if (!note) return tailWorking;
  const { block, previousDate, today } = note;
  const next = appendPromptBlockWithinBudget(tailWorking, block, 'date change', ctx);
  if (next !== tailWorking) {
    logger.info('[ContextAssembly] date change note appended', { previousDate, today });
  }
  return next;
}
