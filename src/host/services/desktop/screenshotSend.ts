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

// Capture immutable values before waiting for the user. Never hand the adapter
// a grant that can be replayed on a retry, redirect or a different base URL.
export async function approveScreenshot(
  consent: ScreenshotConsent, candidate: ModelConfig, image: string,
) {
  const { provider, model } = candidate;
  const baseUrl = resolveProviderBaseUrl(candidate);
  const endpoint = new URL(baseUrl);
  if (consent.signal?.aborted || !provider || !model || !image
    || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password
    || endpoint.search || endpoint.hash) return null;
  const sha256 = createHash('sha256').update(image, 'base64').digest('hex');
  const screenshotSend = { provider, model, scope: consent.scope, sha256, toolCallId: consent.toolCallId };
  const approved = await consent.requestPermission({
    type: 'network', tool: 'screenshot.analyze', forceConfirm: true, dangerLevel: 'warning',
    reason: `Send this ${consent.scope} screenshot once to ${provider} / ${model} at ${endpoint.host} for analysis?`,
    details: { screenshotSend, url: endpoint.origin, method: 'POST' },
  });
  if (approved !== true || consent.signal?.aborted) return null;
  let used = false;
  return {
    config: { ...candidate, provider, model, baseUrl },
    check(url: string, body: unknown) {
      const destination = new URL(url);
      const payload = typeof body === 'string' ? JSON.parse(body) : null;
      const modelMatches = payload?.model === model || (provider === 'gemini'
        && !payload?.model && destination.pathname.endsWith('/models/' + model + ':generateContent'));
      if (used || consent.signal?.aborted || destination.origin !== endpoint.origin
        || !url.startsWith(baseUrl + '/') || !modelMatches
        || typeof body !== 'string' || !body.includes(image)) {
        throw new Error('Screenshot request does not match approval');
      }
      used = true;
    },
  };
}
