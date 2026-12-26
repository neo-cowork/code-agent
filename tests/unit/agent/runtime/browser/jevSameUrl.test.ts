import { dispatchSessionCommand } from './jevFakeSession';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { afterEach, expect, it, vi } from 'vitest';
import { createManagedJevBrowserHost } from '../../../../../src/host/agent/runtime/browser/jevBrowserHost';
import { resolveBrowserJevStep } from '../../../../../src/host/agent/runtime/browser/jevBrowserStep';
import { captureBrowserDomSnapshot } from '../../../../../src/host/services/infra/browser/browserSurfaceInteractions';
import { captureJevPageFromTab } from '../../../../../src/host/services/infra/browser/jevBrowserSnapshotPrep';
import { BrowserTargetRefRegistry } from '../../../../../src/host/services/infra/browser/targetRefRegistry';
import type { BrowserService } from '../../../../../src/host/services/infra/browserService';
import { answers, context, stubSystemOne } from './jevBrowserTestKit';

afterEach(() => { vi.unstubAllEnvs(); });

it('reobserves Email after a delayed same-URL 303 and a competing surface snapshot', async () => {
  const posts: string[] = [];
  let previews = 0;
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body === 'preview=yes') {
        previews++;
        await delay(300);
        res.writeHead(204).end();
        return;
      }
      posts.push(body);
      await delay(350);
      res.writeHead(303, { Location: '/register/1' }).end();
      return;
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(posts.length === 2 ? '<h1>Registration complete</h1>' : `
      <form method="post"><label for="entry">${posts.length ? 'Email address' : 'Attendee name'}</label>
      <input id="entry" name="value" required><button>Next</button>
      <button type="button">Help</button></form>
      <form method="post"><button name="preview" value="yes">Preview</button></form>`);
  });
  const browser = await chromium.launch();
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('missing port');
    const page = await browser.newPage();
    const url = `http://127.0.0.1:${address.port}/register/1`;
    await page.goto(url);
    const tab = { id: 'main', title: '', url, page };
    const registry = new BrowserTargetRefRegistry();
    let snapshot = await captureJevPageFromTab({ tab, registry });
    const ref = (name: string) => {
      const item = snapshot.snapshot.interactiveElements.find(e => e.tag !== 'label' && e.targetRef?.name === name);
      if (!item?.targetRef) throw Error('missing ' + name);
      return item.targetRef;
    };
    const host = createManagedJevBrowserHost({
      getActiveTab: () => tab,
      isRunning: () => true,
      getDialogState: () => ({ pending: false }),
      getPageContent: async () => ({ title: '', text: await page.innerText('body') }),
      logger: { log: vi.fn() }, beginTrace: vi.fn(), finishTrace: vi.fn(),
      dispatchSessionCommand,
      captureJevPage: async () => (snapshot = await captureJevPageFromTab({ tab, registry })),
      clickTargetRef: (target: unknown) => registry.click(target, () => tab),
      typeTargetRef: (target: unknown, value: string) => registry.fill(target, value, () => tab),
    } as unknown as BrowserService);
    await host.clickTargetRef(ref('Help'));
    expect(posts).toEqual([]);
    await expect(host.clickTargetRef(ref('Preview'))).resolves.toBeUndefined();
    expect(previews).toBe(1);
    expect(posts).toEqual([]);
    const choices = ['Attendee name', 'Next', 'Email address', 'Email address', 'Next'];
    const ids: string[] = [];
    const systemOne = stubSystemOne(async () => {
      const name = choices[ids.length];
      const target = ref(name).refId;
      ids.push(target);
      // Organic navigation publishes a separate Surface observation during the decision.
      if (ids.length === 3) registry.clear();
      if (ids.length >= 3) {
        await captureBrowserDomSnapshot(tab, registry);
        await expect(registry.resolve({ ...ref(name) }, () => tab)).rejects.toMatchObject({
          code: 'STALE_TARGET_REF',
        });
      }
      return answers({ operation: name === 'Next' ? 'click' : 'type', target });
    });
    vi.stubEnv('CODE_AGENT_BROWSER_JEV_STEP', '1');
    const driver = resolveBrowserJevStep({
      host, systemOne,
      quickType: async prompt => prompt.includes('Field: Email') ? 'alex@example.test' : 'Alex',
    });
    const result = await driver?.run({
      task: 'Fill Attendee name then Email address and click Next after each',
      assertions: [{ id: 'done', kind: 'heading_includes', needle: 'Registration complete' }],
    }, context());
    expect(result?.metadata?.status, String(result?.metadata?.reason)).toBe('done_verified');
    expect(ids).toHaveLength(5);
    expect(ids[2]).not.toBe(ids[3]);
    expect(posts).toEqual(['value=Alex', 'value=alex%40example.test']);
    expect(page.url()).toBe(url);
  } finally {
    await browser.close();
    server.close();
  }
}, 15_000);
