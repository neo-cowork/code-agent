import type { ToolDefinition } from '../../../../shared/contract';
import type { ModelConfig } from '../../../../shared/contract/model';
import type { ModelMessage } from '../../loopTypes';
import { getConfiguredApplicationRunRegistry } from '../../../app/applicationRunRegistry';
import { getRefusedProvider, getRefusedQuotaWait } from '../../../model/providerFallbackConsent';
import { QuotaWaitSuspendError } from '../../../model/providers/quotaWaitSuspend';
import {
  classifyModelEnvBlocker,
  classifyModelEnvBlockerClass,
  resolveModelNearQuotaResetDueAt,
} from '../../../permissions/envAssist/classify';
import { publishEnvAssistNotice } from '../../../permissions/envAssist/toolNotice';
import { isQuotaWaitParkableRun } from '../../../runtime/quotaWaitParkability';
import { getConfigService } from '../../../services';
import { markProviderExhaustedForRun, pickAvailableModel } from '../../orchestrator/modelConfigResolver';
import { settleEnvBlockedModel } from '../envBlockedTurn';
import { settleQuotaWaitInference } from './quotaWaitTurn';
import type { ContextAssemblyCtx } from './shared';
import { contentHasImageParts } from './visionPreflight';

/**
 * Settle a model-call quota/capability failure on a parkable run:
 * 1. Near 429 usage_limit resetAt keeps using quota_wait auto-resume.
 * 2. Otherwise marks the failed provider exhausted for this run, picks one local candidate
 *    via pickAvailableModel (zero probes), publishes the single EnvAssistNotice card, and
 *    parks the run as env_blocked (waiting for the user's confirm click).
 */
export async function settleModelEnvBlockedInference(input: {
  ctx: ContextAssemblyCtx;
  error: unknown;
  failedConfig: ModelConfig;
  messages: ModelMessage[];
  tools: ToolDefinition[];
}): Promise<boolean> {
  const { ctx, error, failedConfig, messages, tools } = input;
  const nearResetDueAt = resolveModelNearQuotaResetDueAt(error);
  if (nearResetDueAt !== undefined && settleQuotaWaitInference(
    new QuotaWaitSuspendError(nearResetDueAt, nearResetDueAt - Date.now()),
    { runId: ctx.runtime.runId, markCancelled: () => ctx.runtime.control.markCancelled() },
  )) {
    return true;
  }

  const quotaWait = getRefusedQuotaWait(error);
  const blockerClass = classifyModelEnvBlockerClass(error, Date.now(), quotaWait);
  if (!blockerClass) return false;

  const runId = ctx.runtime.runId;
  if (!runId || !isQuotaWaitParkableRun(getConfiguredApplicationRunRegistry(), runId)) {
    return false;
  }

  const failedProvider = getRefusedProvider(error) ?? failedConfig.provider;
  markProviderExhaustedForRun(runId, failedProvider);
  const configService = getConfigService();
  const candidate = pickAvailableModel({
    currentProvider: failedProvider,
    messages,
    configService,
    runId,
    requiredCapabilities: {
      vision: messages.some((message) => contentHasImageParts(message.content)),
      tool: tools.length > 0,
    },
    getModelInfo: (provider, model) => ctx.runtime.modelRouter.getModelInfo(provider, model) ?? undefined,
  });
  let providerDisplayName: string | undefined;
  try {
    providerDisplayName = configService.getSettings().models?.providers?.[failedProvider]?.displayName;
  } catch {
    providerDisplayName = undefined;
  }
  const notice = classifyModelEnvBlocker({
    error,
    quotaWait,
    provider: failedProvider,
    providerDisplayName,
    sessionId: ctx.runtime.sessionId,
    runId,
    candidate,
  });
  if (!notice) return false;

  await publishEnvAssistNotice(notice, ctx.runtime.onEvent);
  return settleEnvBlockedModel({
    runId,
    block: { class: blockerClass, target: failedProvider },
    markCancelled: () => ctx.runtime.control.markCancelled(),
  });
}
