import { BROWSER_TIMEOUTS } from '../../../../shared/constants/timeouts';
import {
  browserActivationKey,
  type BrowserSubmitClickProbeOutcome,
} from './browserSubmitClickProbe';
import {
  browserRelayService,
  BrowserRelayProtocolError,
} from '../browserRelayService';
import { getRelayBrowserProviderAdapter } from '../../surfaceExecution/RelayBrowserProviderAdapter';

interface RelaySubmitProbeRouteContext {
  relayIdentity: {
    conversationId: string;
    runId: string;
    agentId: string;
  } | null;
  sourceRouteTarget: {
    identityStatus?: 'verified' | 'host_derived' | 'ambiguous' | 'mismatch' | 'stale';
  } | null;
  ownerBoundSourceTargetRef: unknown;
  route: {
    recovery?: {
      reason?: string | null;
    } | null;
  };
}

export type RelaySubmitProbeUnknownCause = 'old_extension' | 'timeout' | 'unreadable';

export type RelaySubmitClickProbeOutcome =
  | Extract<BrowserSubmitClickProbeOutcome, { status: 'known' }>
  | (Extract<BrowserSubmitClickProbeOutcome, { status: 'unknown' }> & {
      relayUnknownCause: RelaySubmitProbeUnknownCause;
    });

const VALID_CONTROL_KINDS = new Set([
  'native_submit',
  'script_button',
  'link',
  'excluded',
  'other',
] as const);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function parseRelayInspectOutcome(raw: unknown): RelaySubmitClickProbeOutcome {
  if (!isRecord(raw)) {
    return {
      status: 'unknown',
      cause: 'Relay target inspection returned an invalid payload',
      relayUnknownCause: 'unreadable',
    };
  }
  if (raw.status === 'known'
    && typeof raw.isSubmit === 'boolean'
    && typeof raw.actionCrossOrigin === 'boolean') {
    const controlKind = typeof raw.controlKind === 'string'
      && VALID_CONTROL_KINDS.has(raw.controlKind as 'native_submit' | 'script_button' | 'link' | 'excluded' | 'other')
      ? raw.controlKind as 'native_submit' | 'script_button' | 'link' | 'excluded' | 'other'
      : undefined;
    const formButtonLabels = Array.isArray(raw.formButtonLabels)
      ? raw.formButtonLabels.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : undefined;
    return {
      status: 'known',
      isSubmit: raw.isSubmit,
      method: nullableString(raw.method),
      actionCrossOrigin: raw.actionCrossOrigin,
      targetHost: nullableString(raw.targetHost),
      pageHost: nullableString(raw.pageHost),
      controlLabel: optionalString(raw.controlLabel),
      visibleText: optionalString(raw.visibleText),
      ariaLabel: optionalString(raw.ariaLabel),
      ...(formButtonLabels && formButtonLabels.length > 0 ? { formButtonLabels } : {}),
      ...(controlKind ? { controlKind } : {}),
      isNonSubmittingControl: raw.isNonSubmittingControl === true,
    };
  }
  return {
    status: 'unknown',
    cause: typeof raw.cause === 'string' && raw.cause.trim()
      ? raw.cause
      : 'Relay target could not be confirmed',
    relayUnknownCause: 'unreadable',
  };
}

/**
 * Inspects the target of a Relay click, click_text, or Enter/Space press using
 * the extension's fixed read-only `input.inspect_target` command. Never reads
 * Neo's managed browser and always classifies missing/outdated/timed-out targets
 * as unknown so approval fails closed.
 */
export async function probeRelayBrowserSubmitAction(
  params: Record<string, unknown>,
  routeContext?: RelaySubmitProbeRouteContext,
  abortSignal?: AbortSignal,
): Promise<RelaySubmitClickProbeOutcome> {
  const action = params.action === 'click' || params.action === 'click_text' || params.action === 'press_key'
    ? params.action
    : null;
  if (!action) {
    return {
      status: 'unknown',
      cause: 'Unsupported relay action for submit inspection',
      relayUnknownCause: 'unreadable',
    };
  }

  let inspectParams: Record<string, unknown>;
  if (action === 'press_key') {
    const key = browserActivationKey(params.key);
    if (!key) {
      return {
        status: 'unknown',
        cause: 'key does not activate a control',
        relayUnknownCause: 'unreadable',
      };
    }
    inspectParams = { input: key };
  } else if (action === 'click_text') {
    inspectParams = {
      input: 'click',
      ...(typeof params.text === 'string' ? { text: params.text } : {}),
    };
  } else {
    const targetRef = routeContext?.ownerBoundSourceTargetRef;
    inspectParams = {
      input: 'click',
      ...(isRecord(targetRef) ? { targetRef } : {}),
      ...(typeof params.selector === 'string' && params.selector ? { selector: params.selector } : {}),
    };
  }

  const relayState = browserRelayService.getState();
  if (relayState.status !== 'connected') {
    return {
      status: 'unknown',
      cause: 'Browser Relay extension is not connected',
      relayUnknownCause: 'unreadable',
    };
  }
  if (!browserRelayService.supportsTargetInspect()) {
    return {
      status: 'unknown',
      cause: 'Browser Relay extension does not support target inspection',
      relayUnknownCause: 'old_extension',
    };
  }
  const identity = routeContext?.relayIdentity;
  if (!identity) {
    return {
      status: 'unknown',
      cause: 'No active Relay owner identity for target inspection',
      relayUnknownCause: 'unreadable',
    };
  }
  const sourceStatus = routeContext.sourceRouteTarget?.identityStatus;
  if (action === 'click' && (sourceStatus === 'stale' || sourceStatus === 'mismatch' || sourceStatus === 'ambiguous')) {
    return {
      status: 'unknown',
      cause: routeContext.route.recovery?.reason || 'Relay target reference is stale or mismatched',
      relayUnknownCause: 'unreadable',
    };
  }

  try {
    const raw = await getRelayBrowserProviderAdapter().inspectTargetForApproval({
      identity,
      action,
      params: inspectParams,
      deadlineMs: BROWSER_TIMEOUTS.APPROVAL_SUBMIT_PROBE,
      abortSignal,
    });
    return parseRelayInspectOutcome(raw);
  } catch (error) {
    if (error instanceof BrowserRelayProtocolError && error.relayError.code === 'RELAY_OPERATION_TIMEOUT') {
      return {
        status: 'unknown',
        cause: error.message,
        relayUnknownCause: 'timeout',
      };
    }
    return {
      status: 'unknown',
      cause: error instanceof Error ? error.message : String(error),
      relayUnknownCause: 'unreadable',
    };
  }
}
