import { createHash } from 'node:crypto';
import type { ModelConfig } from '../../../shared/contract/model';
import type { ToolContext } from '../../tools/types';
import { resolveProviderBaseUrl } from '../../model/providers/providerResolution';

export interface ScreenshotConsent {
  requestPermission: ToolContext['requestPermission'];
  signal?: AbortSignal;
  scope: 'screen' | 'window' | 'region';
  toolCallId?: string;
}

export function resolveScreenshotRecipient(candidate: ModelConfig) {
  const { provider, model } = candidate;
  const baseUrl = resolveProviderBaseUrl(candidate);
  if (!URL.canParse(baseUrl)) return null;
  const endpoint = new URL(baseUrl);
  if (!provider || !model || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password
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
  if (consent.signal?.aborted || !image) return null;
  const { provider, model, baseUrl, endpoint } = route;
  const sha256 = createHash('sha256').update(image, 'base64').digest('hex');
  const screenshotSend = { provider, model, scope: consent.scope, sha256, toolCallId: consent.toolCallId };
  const config = { ...candidate, baseUrl, maxTokens: Math.min(candidate.maxTokens || 2048, 2048) };
  const approved = await consent.requestPermission({
    type: 'network', tool: 'screenshot.analyze', forceConfirm: true, dangerLevel: 'warning',
    reason: `Send this ${consent.scope} screenshot once to ${provider} / ${model} at ${endpoint.host} for analysis?`,
    details: { screenshotSend, url: endpoint.origin, method: 'POST' },
  });
  if (approved !== true || consent.signal?.aborted) return null;
  let used = false;
  function checkScreenshot(url: string, body: unknown) {
    const destination = new URL(url);
    const payload = typeof body === 'string' ? JSON.parse(body) as { model?: unknown } | null : null;
    const modelMatches = payload?.model === model || (provider === 'gemini'
      && !payload?.model && destination.pathname.endsWith('/models/' + model + ':generateContent'));
    if (used || consent.signal?.aborted || destination.origin !== endpoint.origin
      || !url.startsWith(baseUrl + '/') || !modelMatches
      || typeof body !== 'string' || !body.includes(image)) {
      throw new Error('Screenshot request does not match approval');
    }
    used = true;
  }

  // The normal chat router can change provider/model. Use its SDK transport
  // directly with the preflight candidate and keep the standard secret mask.
  return {
    recipient: { provider, model, origin: endpoint.origin },
    async send(prompt: string, timeout: AbortSignal) {
      const { inferenceViaAiSdk } = await import('../../model/adapters/aiSdkAdapter');
      const signal = consent.signal ? AbortSignal.any([timeout, consent.signal]) : timeout;
      signal.throwIfAborted();
      return inferenceViaAiSdk([{ role: 'user', content: [
        { type: 'text', text: prompt },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } },
      ] }], [], config, undefined, signal, { disableProviderTransientRetry: true, checkScreenshot });
    },
  };
}
