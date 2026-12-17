// ============================================================================
// Deliverable content exhaustion resolution
//
// Converts non-exempt content findings (placeholder / markdown_residue) that
// survived the bounded repair round into a single user-facing host reply and
// a structured partial TaskOutcome so terminal verdict marks the run error.
// Preserves background task outcome markers when the original reply carried
// one so background-run settlement still classifies the run as failed/partial.
// ============================================================================

import type { TaskOutcome } from '../../../shared/contract/backgroundTask';
import {
  formatDeliverableContentExhaustedReply,
  type DeliverableContentExhaustedItem,
  type DeliverableOtherMissingItem,
} from '../../../shared/i18n/deliverableExhaustedReply';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { stripSpecialTokenLiterals } from '../../security/untrustedContentBoundary';
import { extractTaskOutcome, TASK_OUTCOME_MARKER } from '../../task/taskOutcomeMarkerStrip';
import type { DeliverableMissing } from './deliverableDiskCheck';

const BOUNDARY_TAG_PATTERN = /<\/?(?:untrusted-content|security-warning|deliverable-disk-check)(?=[\s/>]|$)[^>]*>?/gi;

function sanitizeFragment(fragment: string): string {
  return stripSpecialTokenLiterals(fragment.replace(BOUNDARY_TAG_PATTERN, '')).text.trim();
}

function fileNameOnly(claim: { claimed: string; resolved: string }): string {
  const source = claim.resolved || claim.claimed;
  return source.replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.replace(/[\r\n]+/g, ' ').trim() || claim.claimed;
}

interface DeliverableContentExhaustionResolution {
  content: string;
  taskOutcome: TaskOutcome;
}

export function resolveDeliverableContentExhaustion(
  findings: readonly DeliverableMissing[] | undefined,
  options?: {
    originalContent?: string;
    otherMissing?: readonly DeliverableMissing[];
  },
): DeliverableContentExhaustionResolution | undefined {
  if (!findings || findings.length === 0) return undefined;
  const items: DeliverableContentExhaustedItem[] = [];
  for (const finding of findings) {
    if (finding.kind !== 'placeholder' && finding.kind !== 'markdown_residue') continue;
    items.push({
      fileName: fileNameOnly(finding.claim),
      kind: finding.kind,
      hits: (finding.placeholderHits ?? []).map((hit) => ({
        location: hit.location,
        fragment: sanitizeFragment(hit.fragment),
      })),
    });
  }
  if (items.length === 0) return undefined;
  const otherItems: DeliverableOtherMissingItem[] = [];
  for (const finding of options?.otherMissing ?? []) {
    if (finding.kind !== 'not_on_disk' && finding.kind !== 'empty' && finding.kind !== 'none_produced') continue;
    otherItems.push({
      fileName: fileNameOnly(finding.claim),
      kind: finding.kind,
      requestedFormat: finding.requestedFormat,
    });
  }
  const formatted = formatDeliverableContentExhaustedReply(getHostUiLocale(), items, otherItems);
  const existingOutcome = extractTaskOutcome(options?.originalContent);
  const status: TaskOutcome['status'] = existingOutcome.outcome?.status === 'failed' ? 'failed' : 'partial';
  const taskOutcome: TaskOutcome = { status, reason: formatted.reason };
  const content = existingOutcome.outcome
    ? `${TASK_OUTCOME_MARKER} ${JSON.stringify({
      ...taskOutcome,
      ...(existingOutcome.remainingWork ? { remainingWork: true } : {}),
      ...(existingOutcome.otherWork ? { otherWork: existingOutcome.otherWork } : {}),
    })}\n${formatted.reply}`
    : formatted.reply;
  return { content, taskOutcome };
}
