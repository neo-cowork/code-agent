// ============================================================================
// Light Memory Extraction & Consolidation Watermark Guard (PM-474)
// ============================================================================
// Prevents silent degradation where skipped, empty, aborted, or missing-model
// runs get marked as extracted/consolidated, permanently hiding those turns.
// ============================================================================

export type MemoryExtractionOutcome =
  | 'extracted'
  | 'no_new_memories'
  | 'skipped_missing_model'
  | 'skipped_empty_run'
  | 'skipped_aborted'
  | 'skipped_disabled'
  | 'failed';

export interface ExtractionWatermarkDecision {
  outcome: MemoryExtractionOutcome;
  shouldAdvanceWatermark: boolean;
  reason: string;
}

export interface EvaluateExtractionWatermarkInput {
  ranModel: boolean;
  disabled?: boolean;
  missingModel?: boolean;
  aborted?: boolean;
  emptyRun?: boolean;
  error?: unknown;
  extractedCount?: number;
}

/**
 * Decides whether a memory extraction run may advance its session watermark.
 * Only a completed model run without abort, empty response, or error may
 * mark turns as extracted.
 */
export function evaluateExtractionWatermark(
  input: EvaluateExtractionWatermarkInput,
): ExtractionWatermarkDecision {
  if (input.disabled) {
    return {
      outcome: 'skipped_disabled',
      shouldAdvanceWatermark: false,
      reason: 'Memory extraction is disabled; watermark left unchanged.',
    };
  }
  if (input.aborted) {
    return {
      outcome: 'skipped_aborted',
      shouldAdvanceWatermark: false,
      reason: 'Memory extraction was aborted before completion; watermark left unchanged.',
    };
  }
  if (input.missingModel) {
    return {
      outcome: 'skipped_missing_model',
      shouldAdvanceWatermark: false,
      reason: 'No memory model configured or available; watermark left unchanged so turns can be retried.',
    };
  }
  if (input.error !== undefined && input.error !== null && input.error !== '') {
    const detail = input.error instanceof Error ? input.error.message : String(input.error);
    return {
      outcome: 'failed',
      shouldAdvanceWatermark: false,
      reason: `Memory extraction failed (${detail}); watermark left unchanged.`,
    };
  }
  if (!input.ranModel || input.emptyRun) {
    return {
      outcome: 'skipped_empty_run',
      shouldAdvanceWatermark: false,
      reason: 'Memory extraction did not produce a valid model run; watermark left unchanged.',
    };
  }
  if ((input.extractedCount ?? 0) > 0) {
    return {
      outcome: 'extracted',
      shouldAdvanceWatermark: true,
      reason: `Extracted ${input.extractedCount} memory item(s); watermark may advance.`,
    };
  }
  return {
    outcome: 'no_new_memories',
    shouldAdvanceWatermark: true,
    reason: 'Model extraction completed with no new durable memories; watermark may advance.',
  };
}

/**
 * Returns true only when a consolidation report actually applied changes
 * without dry-run, abort, skip, or error.
 */
export function canMarkConsolidated(report: {
  applied: boolean;
  dryRun: boolean;
  error?: string;
  outcome?: string;
  skipReason?: string;
}): boolean {
  if (!report.applied || report.dryRun || report.error) return false;
  if (report.outcome === 'aborted' || report.outcome === 'failed' || report.outcome === 'skipped') {
    return false;
  }
  if (report.skipReason && report.skipReason !== 'none') return false;
  return true;
}

/**
 * Detects whether an abort signal or error represents cancellation in LightMemory.
 */
export function isMemoryAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!error || typeof error !== 'object') return false;
  const record = error as { name?: unknown; code?: unknown };
  return record.name === 'AbortError' || record.code === 'ABORT_ERR' || record.code === 'ERR_ABORTED';
}
