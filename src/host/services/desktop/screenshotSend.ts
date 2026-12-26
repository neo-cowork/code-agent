import { createHash } from 'node:crypto';
import { isLanPeer } from '../../../shared/companion/lanProtocol';
import { ROUTED_VISION_MAX_TOKENS } from '../../../shared/constants';
import type { ModelConfig } from '../../../shared/contract/model';
import type { ToolContext } from '../../tools/types';
import { applyOutboundSecretMask } from '../../security/outboundSecretMask';
import { getConfigService } from '../core/configService';
import { resolveModelCapabilities } from '../../model/modelCapabilityMatrix';
import { resolveProviderBaseUrl } from '../../model/providers/providerResolution';

export interface ScreenshotConsent {
  requestPermission: ToolContext['requestPermission'];
  signal?: AbortSignal;
  scope: 'screen' | 'window' | 'region';
  toolCallId?: string;
}

function usesResponsesProtocol(config: ModelConfig): boolean {
  const matrixProtocol = resolveModelCapabilities(config.provider, config.model).protocol;
  const effective = matrixProtocol === 'responses' && config.protocol !== 'claude'
    ? 'responses'
    : config.protocol ?? matrixProtocol;
  if (effective === 'responses') return true;
  if (config.protocol) return false;
  try {
    return getConfigService().getSettings().models?.providers?.[config.provider]?.protocol === 'responses';
  } catch {
    return false;
  }
}

function expectedResponsesEndpoint(baseUrl: string, atApiRoot: boolean): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return `${atApiRoot ? trimmed.replace(/\/v\d+$/, '') : trimmed}/responses`;
}

export function resolveScreenshotRecipient(candidate: ModelConfig) {
  const { provider, model } = candidate;
  const baseUrl = resolveProviderBaseUrl(candidate);
  if (!URL.canParse(baseUrl)) return null;
  const endpoint = new URL(baseUrl);
  const localHttp = endpoint.protocol === 'http:'
    && (endpoint.hostname === 'localhost' || isLanPeer(endpoint.hostname.replace(/^\[|\]$/g, '')))
    && getConfigService().getSettings().models?.providers?.[provider]?.baseUrl?.replace(/\/+$/, '') === baseUrl;
  if (!provider || !model || (endpoint.protocol !== 'https:' && !localHttp) || endpoint.username || endpoint.password
    || endpoint.search || endpoint.hash) return null;
  return { provider, model, baseUrl, endpoint };
}

// Capture immutable values before waiting for the user. Never hand the adapter
// a grant that can be replayed on a retry, redirect or a different base URL.
export async function approveScreenshot(
  consent: ScreenshotConsent, candidate: ModelConfig, image: string,
) {
  const route = resolveScreenshotRecipient(candidate);
  if (!route) return 'unverified_destination' as const;
  if (consent.signal?.aborted || !image) return 'approval_unavailable' as const;
  const { provider, model, baseUrl, endpoint } = route;
  const sha256 = createHash('sha256').update(image, 'base64').digest('hex');
  const screenshotSend = { provider, model, scope: consent.scope, sha256, toolCallId: consent.toolCallId };
  const config = { ...candidate, baseUrl, maxTokens: Math.min(candidate.maxTokens || ROUTED_VISION_MAX_TOKENS, ROUTED_VISION_MAX_TOKENS) };
  const isResponses = usesResponsesProtocol(config);
  const responsesUrl = isResponses
    ? expectedResponsesEndpoint(baseUrl, resolveModelCapabilities(provider, model).responsesAtApiRoot === true)
    : null;
  const approved = await consent.requestPermission({
    type: 'network', tool: 'screenshot.analyze', forceConfirm: true, dangerLevel: 'warning',
    reason: `Send this ${consent.scope} screenshot once to ${provider} / ${model} at ${endpoint.host} for analysis?`,
    details: { screenshotSend, url: endpoint.origin, method: 'POST' },
  });
  if (consent.signal?.aborted) return 'approval_unavailable' as const;
  if (approved !== true) return null;
  let used = false;
  function checkScreenshot(url: string, body: unknown) {
    const destination = new URL(url);
    const payload = typeof body === 'string' ? JSON.parse(body) as { model?: unknown } | null : null;
    const modelMatches = payload?.model === model || (provider === 'gemini'
      && !payload?.model && destination.pathname.endsWith('/models/' + model + ':generateContent'));
    const pathMatches = responsesUrl ? url === responsesUrl : url.startsWith(baseUrl + '/');
    if (used || consent.signal?.aborted || destination.origin !== endpoint.origin
      || !pathMatches || !modelMatches
      || typeof body !== 'string' || !body.includes(image)) {
      throw new Error('Screenshot request does not match approval');
    }
    used = true;
  }

  // The normal chat router can change provider/model. Use the pinned transport
  // directly (ResponsesProvider for /responses, AI SDK otherwise) and keep the
  // standard secret mask and one-use guard.
  return {
    recipient: { provider, model, origin: endpoint.origin },
    async send(prompt: string, timeout: AbortSignal) {
      const signal = consent.signal ? AbortSignal.any([timeout, consent.signal]) : timeout;
      signal.throwIfAborted();
      const messages = [{ role: 'user' as const, content: [
        { type: 'text' as const, text: prompt },
        { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: image } },
      ] }];
      if (isResponses) {
        const { ResponsesProvider } = await import('../../model/providers/responsesProvider');
        const mask = applyOutboundSecretMask(messages, undefined, { provider, model });
        const response = await new ResponsesProvider().inference(
          mask?.messages ?? messages, [], config, undefined, signal, { searchEnabled: false, checkScreenshot },
        );
        return mask ? mask.restore(response) : response;
      }
      const { inferenceViaAiSdk } = await import('../../model/adapters/aiSdkAdapter');
      return inferenceViaAiSdk(messages, [], config, undefined, signal, { disableProviderTransientRetry: true, checkScreenshot });
    },
  };
}
