import { HTTP_MAX_RESPONSE_SIZE } from '../../../shared/constants';
import type { ToolExecutionResult } from '../types';
import { fetchNativeDocument } from './fetchDocument';
import { extractHtmlTitle, smartHtmlToText, smartTruncate } from './htmlUtils';

const SIGN_IN = 'This page requires sign-in.';

function unavailable(reason = 'I could not read this page.'): ToolExecutionResult {
  return {
    success: false, error: reason + ' Would you like me to open it in the background?',
    ...(reason === SIGN_IN ? { metadata: { foregroundSignInRequired: true } } : {}),
  };
}

// Name only the cause the response status proves, so the reply does not guess one.
function failureReason(error: unknown): string | undefined {
  const status = Number(error instanceof Error && /^HTTP (\d{3})\b/.exec(error.message)?.[1]);
  if (status === 401) return SIGN_IN;
  if (status === 404 || status === 410) return 'This page does not exist at that address.';
  if (status >= 500) return 'The site is having a temporary problem, so I could not read this page.';
  return undefined;
}

// Check the final response before decoding. The header may be absent or
// describe compressed bytes, so enforce the limit on the decoded stream too.
async function readPageText(response: Response): Promise<string> {
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const body = response.body;
  if (!body) return '';
  if (!(type?.startsWith('text/') || type === 'application/xhtml+xml' || type === 'application/json')
    || Number(response.headers.get('content-length')) > HTTP_MAX_RESPONSE_SIZE) {
    await body.cancel();
    return '';
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > HTTP_MAX_RESPONSE_SIZE) {
        await reader.cancel();
        return '';
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

// Return static text directly to the normal external-result scanner. No extraction
// model, browser, or tool call is made on behalf of the page.
export async function readForegroundPage(url?: string): Promise<ToolExecutionResult> {
  if (!url) return unavailable();
  try {
    const page = await fetchNativeDocument(url, readPageText);
    const html = page.contentType.toLowerCase().includes('html');
    if (html && /<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(page.content)) return unavailable(SIGN_IN);
    const title = html && extractHtmlTitle(page.content);
    const body = html ? smartHtmlToText(page.content, page.finalUrl) : page.content;
    if (!title && !body.trim()) return unavailable();
    return { success: true, output: smartTruncate((title ? 'Title: ' + title + '\n' : '') + body, 8000) };
  } catch (error) {
    return unavailable(failureReason(error));
  }
}
