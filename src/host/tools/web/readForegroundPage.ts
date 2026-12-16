import type { ToolExecutionResult } from '../types';
import { fetchNativeDocument } from './fetchDocument';
import { extractHtmlTitle, smartHtmlToText, smartTruncate } from './htmlUtils';

function unavailable(signIn = false): ToolExecutionResult {
  const reason = signIn ? 'This page requires sign-in.' : 'I could not read this page.';
  return { success: false, error: reason + ' Would you like me to open it in the background?' };
}

// Return static text directly to the normal external-result scanner. No extraction
// model, browser, or tool call is made on behalf of the page.
export async function readForegroundPage(url?: string): Promise<ToolExecutionResult> {
  if (!url) return unavailable();
  try {
    const page = await fetchNativeDocument(url);
    const html = page.contentType.includes('html');
    if (html && /<input\b[^>]*\btype\s*=\s*["']?password\b/i.test(page.content)) return unavailable(true);
    const title = html && extractHtmlTitle(page.content);
    const body = html ? smartHtmlToText(page.content, page.finalUrl) : page.content;
    if (!title && !body.trim()) return unavailable();
    return { success: true, output: smartTruncate((title ? 'Title: ' + title + '\n' : '') + body, 8000) };
  } catch (error) {
    return unavailable(error instanceof Error && /^HTTP 401\b/.test(error.message));
  }
}
