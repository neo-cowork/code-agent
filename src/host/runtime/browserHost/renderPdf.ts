import { loadPlaywrightChromium, type PlaywrightLoadOptions } from '../playwrightRuntime';

export async function renderPdf(html: string, options: PlaywrightLoadOptions, signal: AbortSignal): Promise<Buffer> {
  const playwright = await loadPlaywrightChromium(options);
  if (!playwright.ok || !playwright.chromium) {
    throw new Error(playwright.missingPackage ? 'browser-unavailable' : 'browser-load-failed', {
      cause: playwright.error,
    });
  }
  signal.throwIfAborted();
  const { chromium } = playwright;
  let browser: import('playwright').Browser | null = null;
  const close = () => browser?.close().catch(() => undefined);
  try {
    browser = await chromium.launch({ headless: true });
    signal.throwIfAborted();
    signal.addEventListener('abort', close, { once: true });
    // 静态打印隔离（安全加固）：① 关 JS——打印不需要运行原型脚本，杜绝脚本 SSRF/exfil；
    // ② newContext 承载该开关后再开 page。
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    // ③ setContent 之前拦截所有请求：只放行 data:/about:（内联资源/页面本身），其余一律
    // abort——阻断外链子资源（图片/字体/CSS/信标）回连网络。打印导出可接受外链缺失。
    await page.route('**/*', (route) => {
      const u = route.request().url();
      if (u.startsWith('data:') || u.startsWith('about:')) {
        void route.continue();
      } else {
        void route.abort();
      }
    });
    // load 而非 networkidle：原型是 srcDoc 单文件，无外链长轮询，networkidle 可能因
    // 内联资源/字体轮询不收敛导致超时；load 足以等到 DOM + 样式就绪。
    await page.setContent(html, { waitUntil: 'load' });
    const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true });
    return Buffer.from(pdf);
  } finally {
    signal.removeEventListener('abort', close);
    await close();
  }
}
