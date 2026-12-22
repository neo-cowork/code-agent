import React from 'react';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Browser, Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MessageContent } from '../../../src/renderer/components/features/chat/MessageBubble/MessageContent';
import { loadPlaywrightChromium } from '../../../src/host/agent/runtime/browser/playwrightRuntime';
import { waitForGlobalCss } from '../fixtures/waitForGlobalCss';
import { renderToStaticMarkupAsync } from './renderToStaticMarkupAsync';

function numberedList(count: number, item: (index: number) => string): string {
  return Array.from({ length: count }, (_, index) => `${index + 1}. ${item(index + 1)}`).join('\n');
}

async function renderAssistantList(content: string): Promise<string> {
  return renderToStaticMarkupAsync(
    <MessageContent content={content} isUser={false} isStreaming={false} messageId="assistant-ordered-list" />,
  );
}

function orderedListClass(html: string): string {
  const match = html.match(/<ol class="([^"]+)"/);
  expect(match, html).not.toBeNull();
  return match![1];
}

describe('MessageContent ordered-list marker width', () => {
  it('keeps the existing pl-5 indent for a 3-item single-digit list', async () => {
    const html = await renderAssistantList(numberedList(3, (index) => `Short step ${index}`));
    const className = orderedListClass(html);
    expect(className).toContain('pl-5');
    expect(className).not.toContain('pl-7');
    expect(className).not.toContain('pl-9');
  });

  it('uses pl-7 for a 12-item English ordered list', async () => {
    const html = await renderAssistantList(numberedList(12, (index) => `Reading corner idea ${index}`));
    const className = orderedListClass(html);
    expect(className).toContain('pl-7');
    expect(className).not.toContain('pl-5');
  });

  it('uses pl-7 for a 12-item Chinese ordered list', async () => {
    const html = await renderAssistantList(numberedList(12, (index) => `社区读书角活动点子 ${index}`));
    const className = orderedListClass(html);
    expect(className).toContain('pl-7');
    expect(className).not.toContain('pl-5');
  });

  it('uses pl-9 for a 100-item ordered list', async () => {
    const html = await renderAssistantList(numberedList(100, (index) => `Item ${index}`));
    expect(orderedListClass(html)).toContain('pl-9');
  });

  describe('measured two-digit marker fit', () => {
    let vite: ViteDevServer | undefined;
    let browser: Browser | undefined;
    let page: Page | undefined;
    let origin: string;
    let cacheDir: string;

    async function layout(markup: string): Promise<void> {
      // CSS only: Vite's close() does not wait for an in-flight dependency pre-bundle,
      // so deleting cacheDir would race with it. Keep pre-bundling off.
      vite ??= await createServer({
        configFile: false,
        root: 'src/renderer',
        cacheDir,
        optimizeDeps: { noDiscovery: true },
        server: { host: '127.0.0.1', port: 0, strictPort: false },
        logLevel: 'error',
      });
      if (!vite.httpServer?.listening) await vite.listen();
      origin ||= vite.resolvedUrls?.local[0] ?? '';
      if (!origin) throw new Error('Vite test origin unavailable');
      if (!browser) {
        const runtime = await loadPlaywrightChromium();
        if (!runtime.ok || !runtime.chromium) throw new Error('Playwright Chromium unavailable');
        browser = await runtime.chromium.launch({ headless: true });
        page = await browser.newPage({ viewport: { width: 960, height: 720 } });
      }
      await page!.setContent(
        `<!doctype html><html><head><link rel="stylesheet" href="${origin}styles/global.css"></head>`
        + `<body style="margin:0;padding:24px">${markup}</body></html>`,
        { waitUntil: 'networkidle' },
      );
      await waitForGlobalCss(page!);
      expect(readdirSync(cacheDir).filter((entry) => entry.startsWith('deps'))).toEqual([]);
    }

    beforeAll(async () => {
      cacheDir = mkdtempSync(path.join(os.tmpdir(), 'message-content-ol-marker-'));
    }, 30_000);

    afterAll(async () => {
      await browser?.close();
      await vite?.close();
      if (cacheDir) rmSync(cacheDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });

    it('for a 12-item list, the ordered list left padding is not smaller than a measured two-digit marker', async () => {
      const html = await renderAssistantList(numberedList(12, (index) => `Reading corner idea ${index}`));
      await layout(html);
      const geometry = await page!.locator('ol').first().evaluate((ol) => {
        const li = ol.querySelector('li');
        if (!li) throw new Error('ordered list has no li');
        const liStyle = getComputedStyle(li);
        const probe = document.createElement('span');
        probe.textContent = '12. ';
        probe.style.position = 'absolute';
        probe.style.visibility = 'hidden';
        probe.style.whiteSpace = 'pre';
        probe.style.fontFamily = liStyle.fontFamily;
        probe.style.fontSize = liStyle.fontSize;
        probe.style.fontWeight = liStyle.fontWeight;
        probe.style.fontStyle = liStyle.fontStyle;
        probe.style.letterSpacing = liStyle.letterSpacing;
        li.appendChild(probe);
        const markerWidth = probe.getBoundingClientRect().width;
        probe.remove();
        return {
          className: ol.className,
          paddingLeft: parseFloat(getComputedStyle(ol).paddingLeft),
          markerWidth,
          font: { family: liStyle.fontFamily, size: liStyle.fontSize, weight: liStyle.fontWeight, style: liStyle.fontStyle, letterSpacing: liStyle.letterSpacing },
        };
      });
      expect(geometry.className).toContain('pl-7');
      expect(geometry.paddingLeft).toBeGreaterThanOrEqual(geometry.markerWidth);
      console.info('ordered-list two-digit marker geometry', geometry);
    }, 30_000);
  });
});
