import React from 'react';
import type { PermissionRequest } from '../../../shared/contract/permission';

type QuoteDetails = Pick<PermissionRequest['details'], 'userRequest' | 'startedByAutomation' | 'startedByFirstWake' | 'scheduledTaskName'>;

interface UserRequestQuoteProps {
  details: QuoteDetails;
  labels: { userRequestQuote: string; startedByScheduledTask: string; startedByScheduledTaskGeneric: string; startedByFirstWake: string };
  pathDisplays?: readonly { raw: string; display: string }[];
}

function applyPathDisplays(
  text: string,
  pathDisplays?: readonly { raw: string; display: string }[],
): string {
  if (!pathDisplays || pathDisplays.length === 0) return text;
  const ordered = [...pathDisplays]
    .filter((entry) => entry.raw.length > 0 && entry.raw !== entry.display)
    .sort((a, b) => b.raw.length - a.raw.length);
  let next = text;
  for (const { raw, display } of ordered) {
    if (next.includes(raw)) {
      next = next.split(raw).join(display);
    }
  }
  return next;
}

/** Scheduled-task name rendered in `scheduled-task-origin`, or `undefined` when that line is not shown. */
export function scheduledTaskOriginName(
  details: QuoteDetails,
): string | undefined {
  if (details.userRequest?.text || details.startedByFirstWake) return undefined;
  if (details.startedByAutomation) return details.scheduledTaskName?.trim() || undefined;
  return undefined;
}

/** Host-quoted user words (or the automatic origin) so the user can check the action is theirs. */
export function UserRequestQuote({ details, labels, pathDisplays }: UserRequestQuoteProps) {
  if (details.startedByFirstWake) {
    return (
      <p data-testid="first-wake-origin" className="break-words text-sm text-zinc-300">
        {labels.startedByFirstWake}
      </p>
    );
  }
  const quote = details.userRequest;
  if (quote?.text) {
    const text = applyPathDisplays(quote.text, pathDisplays);
    return (
      <p data-testid="user-request-quote" className="break-words text-sm text-zinc-300">
        {labels.userRequestQuote.replace('{text}', () => (quote.truncated ? `${text}…` : text))}
      </p>
    );
  }
  if (details.startedByAutomation) {
    const name = details.scheduledTaskName?.trim();
    return (
      <p data-testid="scheduled-task-origin" className="break-words text-sm text-zinc-300">
        {name ? labels.startedByScheduledTask.replace('{name}', name) : labels.startedByScheduledTaskGeneric}
      </p>
    );
  }
  return null;
}
