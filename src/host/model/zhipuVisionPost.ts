import { MODEL_API_ENDPOINTS } from '../../shared/constants';
import type { ToolContext } from '../protocol/tools';
import { getConfigService } from '../services';

// These tools historically default to PAAS. Even a factory PAAS setting is
// authoritative here, unlike the Coding fallback used by image_analyze.
export function createZhipuVisionPost(
  tool: 'image_annotate' | 'screenshot_page',
  ctx: ToolContext,
  timeoutMs: number,
) {
  const config = getConfigService();
  const apiKey = config.getApiKey('zhipu');
  if (!apiKey) return undefined;
  const saved = config.getSettings().models?.providers?.zhipu?.baseUrl?.trim();
  const baseUrl = saved || MODEL_API_ENDPOINTS.zhipu;
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;

  return async (body: unknown): Promise<Response> => {
    const { host, pathname } = new URL(url);
    // A custom gateway may embed secrets in its path.
    const path = /^\/(?:api\/(?:coding\/)?paas\/v4\/|v1\/)?chat\/completions$/.test(pathname)
      ? pathname : '/[redacted]/chat/completions';
    const receipt = `${tool} vision POST ${host}${path}`;
    ctx.logger.info(receipt);
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(timeoutMs)]),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    });
    ctx.logger.info(`${receipt} status=${response.status}`);
    return response;
  };
}
