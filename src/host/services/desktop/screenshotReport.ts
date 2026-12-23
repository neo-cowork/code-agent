import type { ToolResult } from '../../../shared/contract';
import { screenshotDisclosure, type ScreenshotScope } from '../../../shared/i18n/screenshotDisclosure';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { redactSecrets } from '../../security/secretRedaction';

interface RecipientRecord {
  provider?: string;
  model?: string;
  origin?: string;
}

function resolveScope(meta: Record<string, unknown> | undefined): ScreenshotScope {
  if (meta?.scope === 'window' || meta?.scope === 'region' || meta?.scope === 'screen') {
    return meta.scope;
  }
  return meta?.target === 'window' ? 'window' : 'screen';
}

function formatRecipient(recipient: RecipientRecord | undefined): string | null {
  if (!recipient?.provider || !recipient.model || !recipient.origin) return null;
  return `${recipient.provider} / ${recipient.model} (${recipient.origin})`;
}

export function isBuiltInScreenshotAnalysisResult(result: ToolResult): boolean {
  const meta = result.metadata as Record<string, unknown> | undefined;
  if (!meta) return false;
  return meta.analysisRequested === true
    || meta.approvedRecipient != null
    || meta.attemptedRecipient != null
    || meta.captureFailure === 'window_unverified'
    || meta.captureFailure === 'unverified_destination';
}

export function screenshotTaskReport(result: ToolResult): string {
  const copy = screenshotDisclosure[getHostUiLocale()];
  const meta = result.metadata as Record<string, unknown> | undefined;
  const scopeLabel = copy.scopes[resolveScope(meta)];
  if (!result.success && meta?.captureFailure === 'window_unverified') return copy.unverified;
  const approved = formatRecipient(meta?.approvedRecipient as RecipientRecord | undefined);
  const analysis = typeof meta?.analysis === 'string' ? redactSecrets(meta.analysis.trim()) : '';
  if (result.success && approved && analysis) {
    return copy.sent(scopeLabel, approved, analysis);
  }
  // Check earlier approved egress BEFORE unverified_destination / not_approved:
  // if candidate 1 already received an approved image POST and failed, a blocked
  // or declined fallback candidate must never emit a false zero-send claim.
  const attempted = formatRecipient(meta?.attemptedRecipient as RecipientRecord | undefined);
  if (!result.success && attempted) return copy.attempted(scopeLabel, attempted);
  if (!result.success && meta?.captureFailure === 'unverified_destination') return copy.unavailable;
  const visionReason = (meta?.visionAnalysis as { reason?: unknown } | undefined)?.reason;
  if (!result.success && visionReason === 'not_approved') return copy.declined(scopeLabel);
  return copy.stopped;
}

export interface ScreenshotTaskState {
  screenshotReport?: { success: boolean; content: string };
  screenshotCallCount?: number;
  nonScreenshotToolSeen?: true;
}

// A single screenshot receipt cannot summarize a multi-step task.
export function trackScreenshotCall(task: ScreenshotTaskState, tool: string): void {
  if (tool === 'screenshot') {
    task.screenshotCallCount = (task.screenshotCallCount ?? 0) + 1;
  } else if (tool !== 'tool_search' && tool !== 'ToolSearch') {
    task.nonScreenshotToolSeen = true;
  }
  if (task.nonScreenshotToolSeen || (task.screenshotCallCount ?? 0) > 1) delete task.screenshotReport;
}
