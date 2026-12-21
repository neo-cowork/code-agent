// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';

it('keeps the live document on offline reload and lets recovery load a fresh root once', async () => {
  const worker = readFileSync('public/offline-reload.js');
  let loads = 0;
  const server = createServer((req, res) => {
    if (req.url === '/offline-reload.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(worker);
    } else if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Cache-Control', 'no-store');
      res.end(`<body>boot ${++loads}<script>
        navigator.serviceWorker.register('/offline-reload.js');
        window.addEventListener('online', () => location.reload(), { once: true });
      </script></body>`);
    } else {
      res.writeHead(403).end();
    }
  });
  const browser = await chromium.launch();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/`);
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.context().setOffline(true);
    const [cancelled] = await Promise.all([
      page.waitForResponse(response => response.request().isNavigationRequest()),
      expect(page.reload()).rejects.toThrow('ERR_ABORTED'),
    ]);
    expect(cancelled.fromServiceWorker()).toBe(true);
    expect(cancelled.status()).toBe(204);
    expect(await page.locator('body').innerText()).toBe('boot 1');

    const recovered = page.waitForEvent('framenavigated');
    await page.context().setOffline(false);
    await recovered;
    expect(await page.locator('body').innerText()).toBe('boot 2');
    expect(loads).toBe(2);
    expect(await page.evaluate(async () => (await fetch('/api/run', { method: 'POST' })).status)).toBe(403);
  } finally {
    await browser.close();
    server.close();
  }
}, 30_000);
