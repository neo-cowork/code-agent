// 地址栏展示：常态只显示域名，聚焦/编辑展开完整 URL。

const BROWSER_ERROR_PAGE_URL_RE = /^(?:chrome-error:\/\/|about:neterror|edge-error:\/\/)|^chromewebdata$/i;
const BROWSER_ERROR_PAGE_TITLE_RE = /this site can['’]t be reached|err_connection_refused|err_connection_reset|err_name_not_resolved|err_empty_response|127\.0\.0\.1.*refused|localhost.*refused/i;

/** 识别浏览器内部连接错误页（如 chrome-error://chromewebdata / ERR_CONNECTION_REFUSED，NEO-074）。 */
export function isBrowserErrorPageState(input: {
  url?: string | null;
  title?: string | null;
}): boolean {
  const url = input.url?.trim() ?? '';
  const title = input.title?.trim() ?? '';
  if (url && BROWSER_ERROR_PAGE_URL_RE.test(url)) return true;
  if (title && BROWSER_ERROR_PAGE_TITLE_RE.test(title)) return true;
  return false;
}

export function extractBrowserHostname(url: string | null | undefined): string | null {
  if (!url || BROWSER_ERROR_PAGE_URL_RE.test(url.trim())) return null;
  try {
    const parsed = new URL(url);
    return parsed.hostname || null;
  } catch {
    return null;
  }
}

/** 地址栏 input 的展示值：聚焦时完整 URL，失焦时优先域名；屏蔽 chromewebdata 等内部错误页标识。 */
export function formatAddressBarDisplay(input: {
  raw: string;
  focused: boolean;
}): string {
  if (BROWSER_ERROR_PAGE_URL_RE.test(input.raw.trim())) return '';
  if (input.focused) return input.raw;
  const host = extractBrowserHostname(input.raw);
  return host || input.raw;
}
