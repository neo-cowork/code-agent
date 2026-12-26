import { BROWSER_TIMEOUTS } from '../../shared/constants/timeouts';
import {
  createHostReason,
  HostReasonCode,
  type HostReasonPayload,
} from '../../shared/contract/permission';
import { withTimeout } from '../services/infra/timeoutController';
import { createTraceStep } from '../security/decisionTraceBuilder';
import {
  matchBrowserSubmitClickLabel,
  matchesBrowserSubmitFallbackText,
} from '../permissions/browserSubmitClickPolicy';
import type { BrowserService } from '../services/infra/browserService';
import { browserActivationKey } from '../services/infra/browser/browserSubmitClickProbe';
import type {
  RelaySubmitClickProbeOutcome,
  RelaySubmitProbeUnknownCause,
} from '../services/infra/browser/relaySubmitClickProbe';
import type { ClassificationResult } from './permissionClassifier';
import { createLogger } from '../services/infra/logger';

const BROWSER_COMPUTER_CONSEQUENCE_TRACE_RULE = 'browser_computer_consequence';
const SUBMIT_SELECTOR_PATTERN = /\[\s*type\s*=\s*["']?(?:submit|image)(?:["']|\s*\])/iu;
const logger = createLogger('ToolPermissionClassification');

export type BrowserSubmitProbe = {
  probeSubmitClick: (
    params: Record<string, unknown>,
  ) => ReturnType<BrowserService['probeSubmitClick']> | Promise<RelaySubmitClickProbeOutcome>;
};
export type BrowserSubmitProbeResolver = () => BrowserSubmitProbe | undefined | Promise<BrowserSubmitProbe | undefined>;

export function browserConsequenceDecision(
  entry: { tool: string; action: string },
  decision: 'approve' | 'ask',
  reason: string,
  startedAt: number,
): ClassificationResult {
  return {
    decision,
    reason,
    hostReason: createHostReason(
      decision === 'approve'
        ? HostReasonCode.PermissionClassifierAllowed
        : HostReasonCode.PermissionClassifierConfirmationRequired,
      reason,
      { toolName: entry.tool },
    ),
    confidence: 1,
    cached: false,
    traceStep: createTraceStep(
      'permission_classifier',
      BROWSER_COMPUTER_CONSEQUENCE_TRACE_RULE,
      decision === 'approve' ? 'allow' : 'ask',
      reason,
      startedAt,
    ),
  };
}

/** An ask whose card the renderer picks by `code`; the trace step carries the same payload. */
function browserCodedAsk(
  entry: { tool: string },
  code: HostReasonCode,
  reason: string,
  metadata: NonNullable<HostReasonPayload['metadata']>,
  startedAt: number,
): ClassificationResult {
  const hostReason = createHostReason(code, reason, { toolName: entry.tool, ...metadata });
  return {
    decision: 'ask',
    reason,
    hostReason,
    confidence: 1,
    cached: false,
    traceStep: createTraceStep(
      'permission_classifier',
      BROWSER_COMPUTER_CONSEQUENCE_TRACE_RULE,
      'ask',
      hostReason,
      startedAt,
    ),
  };
}

function browserKeySubmitAsk(
  entry: { tool: string; action: string },
  submit: { method: string; site: string | null; crossOrigin: boolean } | null,
  startedAt: number,
): ClassificationResult {
  const reason = submit
    ? `Browser key press submits a form (${submit.method} to ${submit.site ?? 'unknown'}${submit.crossOrigin ? ', cross-origin' : ''}) and requires confirmation: ${entry.tool}.${entry.action}`
    : `Neo could not confirm whether this browser key press submits a form, so it requires confirmation: ${entry.tool}.${entry.action}`;
  return browserCodedAsk(entry, HostReasonCode.PermissionBrowserKeySubmitConfirmationRequired, reason, {
    ...(submit?.site ? { site: submit.site, method: submit.method, crossOrigin: submit.crossOrigin } : {}),
  }, startedAt);
}

function relayTargetUnknownAsk(
  entry: { tool: string; action: string },
  cause: RelaySubmitProbeUnknownCause,
  startedAt: number,
): ClassificationResult {
  const reason = cause === 'old_extension'
    ? `Neo could not confirm the Chrome relay target because the bundled extension needs to be reloaded: ${entry.tool}.${entry.action}`
    : cause === 'timeout'
      ? `Neo could not confirm the Chrome relay target before the inspection timed out: ${entry.tool}.${entry.action}`
      : `Neo could not confirm the Chrome relay target, so this action requires confirmation: ${entry.tool}.${entry.action}`;
  return browserCodedAsk(
    entry,
    HostReasonCode.PermissionBrowserRelayTargetUnknownConfirmationRequired,
    reason,
    { cause },
    startedAt,
  );
}

function clickArgsLookLikeSubmit(params: Record<string, unknown>): boolean {
  const candidates = [params.text, params.selector];
  if (params.targetRef && typeof params.targetRef === 'object' && !Array.isArray(params.targetRef)) {
    const targetRef = params.targetRef as Record<string, unknown>;
    candidates.push(targetRef.name, targetRef.textHint, targetRef.selector);
  }
  return candidates.some((value) => typeof value === 'string' && (
    matchesBrowserSubmitFallbackText(value)
      || (value === params.selector && SUBMIT_SELECTOR_PATTERN.test(value))
  ));
}

export async function classifyBrowserSubmitAction(input: {
  entry: { tool: string; action: string };
  params: Record<string, unknown>;
  startedAt: number;
  browserSubmitEngine?: 'managed' | 'relay';
  browserSubmitProbe?: BrowserSubmitProbeResolver;
  onFormSubmitAsk?: (controlLabel?: string) => void;
}): Promise<ClassificationResult | null> {
  const { entry, params, startedAt, browserSubmitProbe, onFormSubmitAsk } = input;
  const byKey = entry.action === 'press_key' && browserActivationKey(params.key) !== null;
  if (
    entry.tool !== 'browser_action'
    || (entry.action !== 'click' && entry.action !== 'click_text' && !byKey)
  ) {
    return null;
  }

  const isRelay = input.browserSubmitEngine
    ? input.browserSubmitEngine === 'relay'
    : params.engine === 'relay';

  let expired = false;
  const lookup = async (): Promise<Awaited<ReturnType<BrowserService['probeSubmitClick']>> | RelaySubmitClickProbeOutcome> => {
    try {
      if (isRelay) {
        if (browserSubmitProbe) {
          const service = await browserSubmitProbe();
          if (!service || expired) {
            return {
              status: 'unknown',
              cause: 'No relay browser probe available',
              relayUnknownCause: 'unreadable',
            };
          }
          return await service.probeSubmitClick(params);
        }
        return await (await import('../services/infra/browser/relaySubmitClickProbe')).probeRelayBrowserSubmitAction(params);
      }
      const service = browserSubmitProbe
        ? await browserSubmitProbe()
        : (await import('../services/infra/browserService')).browserService;
      if (!service || expired) return { status: 'unknown', cause: 'No browser page to probe' };
      return await service.probeSubmitClick(params);
    } catch (error) {
      return isRelay
        ? {
            status: 'unknown',
            cause: error instanceof Error ? error.message : String(error),
            relayUnknownCause: 'unreadable',
          }
        : { status: 'unknown', cause: error instanceof Error ? error.message : String(error) };
    }
  };

  let probe: Awaited<ReturnType<BrowserService['probeSubmitClick']>> | RelaySubmitClickProbeOutcome;
  try {
    probe = await withTimeout(lookup(), BROWSER_TIMEOUTS.APPROVAL_SUBMIT_PROBE);
  } catch {
    expired = true;
    const heuristicMatched = !isRelay && clickArgsLookLikeSubmit(params);
    logger.warn('Browser click submit probe timed out', {
      action: entry.action, engine: isRelay ? 'relay' : 'managed', failureKind: 'timeout', heuristicMatched,
    });
    if (isRelay) {
      onFormSubmitAsk?.();
      return relayTargetUnknownAsk(entry, 'timeout', startedAt);
    }
    if (heuristicMatched || byKey) onFormSubmitAsk?.();
    if (byKey) return browserKeySubmitAsk(entry, null, startedAt);
    const reason = 'The page did not respond, so Neo could not confirm whether this click submits a form.';
    return browserConsequenceDecision(entry, 'ask', reason, startedAt);
  }

  let matchedLabel = probe.status === 'known' && !probe.isNonSubmittingControl
    ? matchBrowserSubmitClickLabel(probe.visibleText, probe.ariaLabel)
      ?? probe.formButtonLabels?.find((label) => matchBrowserSubmitClickLabel(label))
    : null;
  // click_text goes by its text; a selector or reference sent along makes the intent unclear,
  // so the wider words used for unreadable targets still ask.
  if (
    probe.status === 'known' && !matchedLabel
    && entry.action === 'click_text' && (params.selector || params.targetRef)
    && clickArgsLookLikeSubmit(params)
  ) {
    matchedLabel = probe.controlLabel ?? String(params.text);
  }
  if (probe.status === 'known' && probe.isSubmit) {
    const method = probe.method || 'GET';
    const targetHost = probe.targetHost || 'unknown';
    const alwaysAsks = method !== 'GET' || probe.actionCrossOrigin;
    if (alwaysAsks || matchedLabel) {
      onFormSubmitAsk?.(alwaysAsks ? probe.controlLabel : matchedLabel ?? undefined);
      if (byKey) {
        return browserKeySubmitAsk(
          entry,
          { method, site: probe.targetHost, crossOrigin: probe.actionCrossOrigin },
          startedAt,
        );
      }
      const crossOrigin = probe.actionCrossOrigin ? ', cross-origin' : '';
      const reason = `Browser click submits a form (${method} to ${targetHost}${crossOrigin}) and requires confirmation: ${entry.tool}.${entry.action}`;
      return browserConsequenceDecision(entry, 'ask', reason, startedAt);
    }
    const reason = `Browser ${byKey ? 'key press' : 'click'} submits a same-origin GET form to ${targetHost}; no confirmation required: ${entry.tool}.${entry.action}`;
    return browserConsequenceDecision(entry, 'approve', reason, startedAt);
  }
  if (probe.status === 'known' && matchedLabel) {
    const site = probe.pageHost?.trim() || null;
    // Stored with the decision, so the page's own text stays out of it; the card shows the label.
    const reason = `Browser ${byKey ? 'key press activates' : 'click targets'} a submit/publish control on ${site ?? 'a page whose host could not be confirmed'} and requires confirmation: ${entry.tool}.${entry.action}`;
    onFormSubmitAsk?.(matchedLabel);
    return browserCodedAsk(
      entry,
      HostReasonCode.PermissionBrowserSubmitClickConfirmationRequired,
      reason,
      site ? { site } : {},
      startedAt,
    );
  }
  if (probe.status === 'unknown') {
    if (isRelay) {
      const relayUnknownCause: RelaySubmitProbeUnknownCause = 'relayUnknownCause' in probe && probe.relayUnknownCause
        ? probe.relayUnknownCause
        : 'unreadable';
      logger.warn('Browser relay submit probe unavailable; failing closed to user confirmation', {
        action: entry.action,
        failureKind: relayUnknownCause,
        cause: probe.cause,
      });
      onFormSubmitAsk?.();
      return relayTargetUnknownAsk(entry, relayUnknownCause, startedAt);
    }
    const snapshotLabel = probe.snapshotLabels?.find(matchesBrowserSubmitFallbackText);
    const heuristicMatched = Boolean(snapshotLabel) || clickArgsLookLikeSubmit(params);
    logger.warn('Browser click submit probe unavailable; applying argument heuristic', {
      action: entry.action,
      failureKind: 'error',
      cause: probe.cause,
      heuristicMatched,
    });
    // A key press carries no label to fall back on. Without an open page nothing holds focus either.
    if (byKey && probe.focusUnreadable) {
      onFormSubmitAsk?.();
      return browserKeySubmitAsk(entry, null, startedAt);
    }
    if (heuristicMatched && !byKey) {
      const reason = `Browser click may submit a form (target host unknown; live-target probe unavailable) and requires confirmation: ${entry.tool}.${entry.action}`;
      onFormSubmitAsk?.(snapshotLabel);
      return browserConsequenceDecision(entry, 'ask', reason, startedAt);
    }
  }
  return null;
}
