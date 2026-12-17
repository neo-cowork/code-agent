// ============================================================================
// Deliverable content exhaustion resolution
//
// Converts non-exempt content findings (placeholder / markdown_residue) that
// survived the bounded repair round into a single user-facing host reply and
// a structured partial TaskOutcome so terminal verdict marks the run error.
// ============================================================================

import type { TaskOutcome } from '../../../shared/contract/backgroundTask';
import {
  formatDeliverableContentExhaustedReply,
  type DeliverableContentExhaustedItem,
} from '../../../shared/i18n/deliverableExhaustedReply';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { stripSpecialTokenLiterals } from '../../security/untrustedContentBoundary';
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
  const formatted = formatDeliverableContentExhaustedReply(getHostUiLocale(), items);
  return {
    content: formatted.reply,
    taskOutcome: { status: 'partial', reason: formatted.reason },
  };
}
