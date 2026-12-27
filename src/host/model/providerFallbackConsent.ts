import { getModelErrorStatus } from '../../shared/modelErrorDiagnostics';
import { classifyModelEnvBlockerClass, resolveModelNearQuotaResetDueAt } from '../permissions/envAssist/classify';
import { createLogger } from '../services/infra/logger';
import { classifyProviderFallbackReason, type ProviderFallbackTarget } from './modelRouterPolicy';
import type { QuotaWaitSuspendError } from './providers/quotaWaitSuspend';
import { describeFallbackError, isQuotaWaitSuspendError } from './providers/retryStrategy';

const logger = createLogger('ProviderFallback');

// Keep the failed provider for the ask flow without modifying or wrapping the original error.
const refusals = new WeakMap<object, { provider: string; wait?: QuotaWaitSuspendError }>();

export function getRefusedQuotaWait(error: unknown): QuotaWaitSuspendError | undefined {
  return error && typeof error === 'object' ? refusals.get(error)?.wait : undefined;
}

export function getRefusedProvider(error: unknown): string | undefined {
  return error && typeof error === 'object' ? refusals.get(error)?.provider : undefined;
}

function failureCategory(error: unknown) {
  const { message, code } = describeFallbackError(error);
  const status = getModelErrorStatus(error);
  return status === 429 ? 'rate_limit' : status === 402 ? 'quota'
    : classifyProviderFallbackReason(message, code);
}

export function isBareProviderRateLimit(error: unknown): boolean {
  return failureCategory(error) === 'rate_limit'
    && classifyModelEnvBlockerClass(error) === null
    && resolveModelNearQuotaResetDueAt(error) === undefined;
}

// ADR-090 applies to the provider that just failed, including intermediate candidates.
export function assertCrossProviderFallbackAllowed(failure: unknown, failed: ProviderFallbackTarget): void {
  // Both entry points propagate primary waits before this guard. Never park on a candidate's timer.
  const wait = isQuotaWaitSuspendError(failure) ? failure : undefined;
  const error = wait ? wait.cause : failure;
  const category = wait?.failureCategory ?? failureCategory(error);
  const blocker = classifyModelEnvBlockerClass(error)
    ?? (category === 'quota' || category === 'billing' ? 'quota_exhausted' : category === 'rate_limit' ? 'rate_limit' : null);
  if (!blocker) return;

  if (error && typeof error === 'object') refusals.set(error, { provider: failed.provider, wait });
  logger.warn(
    `Cross-provider fallback refused (consent_required): ${failed.provider}/${failed.model} (category=${category}, blocker=${blocker})`,
  );
  throw error;
}
