// ============================================================================
// Deliverable content exhaustion resolution
//
// Converts non-exempt content findings (placeholder / markdown_residue) that
// survived the bounded repair round into a single user-facing host reply and
// a structured partial TaskOutcome so terminal verdict marks the run error.
// Preserves background task outcome markers when the original reply carried
// one so background-run settlement still classifies the run as failed/partial.
// ============================================================================

import { basename, isAbsolute, relative, sep } from 'node:path';
import type { ToolArtifact } from '../../../shared/contract/artifactBlob';
import type { TaskOutcome } from '../../../shared/contract/backgroundTask';
import {
  formatDeliverableContentExhaustedReply,
  type DeliverableContentExhaustedItem,
  type DeliverableOtherMissingItem,
} from '../../../shared/i18n/deliverableExhaustedReply';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { isPathWithinRoot } from '../../runtime/workspaceScope';
import { stripSpecialTokenLiterals } from '../../security/untrustedContentBoundary';
import { extractTaskOutcome, TASK_OUTCOME_MARKER } from '../../task/taskOutcomeMarkerStrip';
import { withCronResultBlocks } from './cronResultBlocks';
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

// Rebuild links from checked files only. Never copy model claims or link labels.
function siblingLinks(artifacts: readonly ToolArtifact[], root: string): string {
  const links: string[] = [];
  for (const { path, role } of artifacts) {
    if (!path || role !== 'deliverable' || !isPathWithinRoot(path, root)) continue;
    const local = relative(root, path);
    if (isAbsolute(local) || local.startsWith('..' + sep) || /[\r\n]/.test(local)) continue;
    const target = local.split(sep).map(encodeURIComponent).join('/').replaceAll('(', '%28').replaceAll(')', '%29');
    const label = basename(path).replace(/[\\[\]<>*`_]/g, '\\$&');
    // Chat's preview action decodes the path once and resolves it against the workspace.
    links.push(`[${label}](!preview:${target})`);
  }
  return links.length ? `\n\n${links.join('\n\n')}` : '';
}

export function resolveDeliverableContentExhaustion(
  findings: readonly DeliverableMissing[] | undefined,
  options: {
    workingDirectory: string;
    replyFileArtifacts?: readonly ToolArtifact[];
    originalContent: string;
    otherMissing?: readonly DeliverableMissing[];
  },
): DeliverableContentExhaustionResolution | undefined {
  if (!findings || findings.length === 0) return undefined;
  const locale = getHostUiLocale();
  const items: DeliverableContentExhaustedItem[] = [];
  for (const finding of findings) {
    if (finding.kind !== 'placeholder' && finding.kind !== 'markdown_residue') continue;
    items.push({
      fileName: fileNameOnly(finding.claim),
      kind: finding.kind,
      hits: (finding.placeholderHits ?? []).map((hit) => ({
        location: locale === 'en' ? hit.locationEn ?? hit.location : hit.location,
        fragment: sanitizeFragment(hit.fragment),
      })),
    });
  }
  if (items.length === 0) return undefined;
  const otherItems: DeliverableOtherMissingItem[] = [];
  for (const finding of options.otherMissing ?? []) {
    if (finding.kind !== 'not_on_disk' && finding.kind !== 'empty' && finding.kind !== 'none_produced' && finding.kind !== 'unexecuted_delegation') continue;
    otherItems.push({
      fileName: fileNameOnly(finding.claim),
      kind: finding.kind === 'unexecuted_delegation' ? 'none_produced' : finding.kind,
      requestedFormat: finding.requestedFormat,
    });
  }
  const formatted = formatDeliverableContentExhaustedReply(locale, items, otherItems);
  const existingOutcome = extractTaskOutcome(options.originalContent);
  const status: TaskOutcome['status'] = existingOutcome.outcome?.status === 'failed' ? 'failed' : 'partial';
  const taskOutcome: TaskOutcome = { status, reason: formatted.reason };
  const content = existingOutcome.outcome
    ? `${TASK_OUTCOME_MARKER} ${JSON.stringify({
      ...taskOutcome,
      ...(existingOutcome.remainingWork ? { remainingWork: true } : {}),
      ...(existingOutcome.otherWork ? { otherWork: existingOutcome.otherWork } : {}),
    })}\n${formatted.reply}`
    : formatted.reply;
  const reply = content + siblingLinks(options.replyFileArtifacts ?? [], options.workingDirectory);
  return { content: withCronResultBlocks(reply, options.originalContent), taskOutcome };
}
