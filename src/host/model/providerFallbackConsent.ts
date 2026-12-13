import { getModelErrorStatus } from '../../shared/modelErrorDiagnostics';
import { classifyModelEnvBlockerClass, resolveModelNearQuotaResetDueAt } from '../permissions/envAssist/classify';
import { createLogger } from '../services/infra/logger';
import { classifyProviderFallbackReason, type ProviderFallbackTarget } from './modelRouterPolicy';
import { describeFallbackError, isQuotaWaitSuspendError } from './providers/retryStrategy';

const logger = createLogger('ProviderFallback');

// Keep the failed provider for the ask flow without modifying or wrapping the original error.
const refusedProviders = new WeakMap<object, string>();

export function getRefusedProvider(error: unknown): string | undefined {
  return error && typeof error === 'object' ? refusedProviders.get(error) : undefined;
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
export function assertCrossProviderFallbackAllowed(error: unknown, failed: ProviderFallbackTarget): void {
  // Primary waits are propagated by both entry points. A candidate's wait only skips that candidate.
  if (isQuotaWaitSuspendError(error)) return;
  const category = failureCategory(error);
  const blocker = classifyModelEnvBlockerClass(error)
    ?? (category === 'quota' ? 'quota_exhausted' : category === 'rate_limit' ? 'rate_limit' : null);
  if (!blocker) return;

  if (error && typeof error === 'object') refusedProviders.set(error, failed.provider);
  logger.warn(
    `Cross-provider fallback refused (consent_required): ${failed.provider}/${failed.model} (category=${category}, blocker=${blocker})`,
  );
  throw error;
}
