import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createManagedJevBrowserHost, isStaleTargetRefError } from '../../../../../src/host/agent/runtime/browser/jevBrowserHost';
import { browserPool, getBrowserService } from '../../../../../src/host/services/infra/browserPool';
import { resolveBrowserJevStep } from '../../../../../src/host/agent/runtime/browser/jevBrowserStep';
import { MissingBrowserTargetRefError } from '../../../../../src/host/services/infra/browser/targetRefRegistry';
import { BrowserTargetRefError } from '../../../../../src/host/services/infra/browser/types';
import { context } from '../../../agent/runtime/browser/jevBrowserTestKit';

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  return `http://127.0.0.1:${address.port}`;
}

function nonDataCount(value: unknown): number {
  if (typeof value === 'function') return 1;
  if (!value || typeof value !== 'object') return 0;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return 1;
  return Object.values(value).reduce<number>((sum, child) => sum + nonDataCount(child), 0);
}

describe('Jev session in Chromium', () => {
  const agentId = randomUUID();
  const service = getBrowserService(agentId);
  const ops: string[] = [];
  const dispatch = service.dispatchSessionCommand.bind(service);
  service.dispatchSessionCommand = async (command, resource) => {
    ops.push(command.op);
    expect(nonDataCount(command)).toBe(0);
    const result = await dispatch(structuredClone(command), resource);
    expect(nonDataCount(result)).toBe(0);
    return structuredClone(result);
  };
  const host = createManagedJevBrowserHost(service);
  const posts = new Map<string, number>();
  const server = createServer((req, res) => {
    const path = req.url!;
    if (req.method === 'POST') {
      posts.set(path, (posts.get(path) ?? 0) + 1);
      req.resume();
      if (path.includes('held')) return;
      return res.writeHead(303, { Location: path }).end();
    }
    res.setHeader('Content-Type', 'text/html');
    res.end(path.includes('empty') ? '<main>Welcome</main>' :
      '<form method="post"><input name="name"><button>Next</button></form>');
  });
  let origin: string;
  beforeAll(async () => {
    origin = await listen(server);
    await service.launch({ provider: 'playwright-bundled', mode: 'headless', profileMode: 'isolated' });
    await service.newTab(origin);
  }, 30000);
  afterAll(async () => {
    server.close();
    server.closeAllConnections();
    await browserPool.releaseAgent(agentId);
  });

  for (const scenario of ['success', 'empty', 'stale', 'held', 'busy', 'enter', 'copy', 'busyFill']) {
    it.each(['enter', 'copy', 'busyFill'].includes(scenario) ? [1] : [1, 2, 3, 4, 5])(scenario + ' %i', async round => {
      ops.length = 0;
      const path = '/' + scenario + round;
      await host.navigate(origin + path);
      const page = service.getActiveTab()!.page as import('playwright').Page & { listenerCount(event: string): number };
      const counts = () => ['request', 'response', 'requestfailed', 'framenavigated']
        .map(event => page.listenerCount(event));
      const before = counts();
      const commits: unknown[] = [];
      const record = (value: unknown) => { commits.push(value); };
      let ms = 0;
      if (scenario === 'empty') {
        vi.stubEnv('CODE_AGENT_BROWSER_JEV_STEP', '1');
        try {
          const systemOne = vi.fn();
          const driver = resolveBrowserJevStep({ browserService: service, systemOne, quickType: null });
          const result = await driver!.run({ task: 'Click Next' }, context());
          expect(result.metadata?.reason).toBe('no_candidates');
          expect(systemOne).not.toHaveBeenCalled();
        } finally {
          vi.unstubAllEnvs();
        }
      } else {
        const { snapshot } = await host.capture();
        const [input, button] = snapshot.interactiveElements.map(element => element.targetRef);
        if (scenario === 'success' || scenario === 'enter') {
          await host.typeTargetRef(input, 'Alex');
          const start = performance.now();
          if (scenario === 'enter') {
            await page.focus('input');
            await host.pressEnter(record);
          } else {
            expect(await host.clickTargetRef(button, record)).toBe('navigated');
          }
          ms = Math.round(performance.now() - start);
          expect(commits).toEqual([{ leftDocument: true, sent: expect.arrayContaining([expect.objectContaining({ body: 'name=Alex' })]) }]);
        } else if (scenario === 'copy') {
          await service.getDomSnapshot();
          await expect(service.typeTargetRef(input, 'public')).rejects.toMatchObject({ code: 'STALE_TARGET_REF' });
          await expect(service.clickTargetRef(button)).rejects.toMatchObject({ code: 'STALE_TARGET_REF' });
          await expect(service.resolveTargetRef(input)).rejects.toMatchObject({ code: 'STALE_TARGET_REF' });
          await host.typeTargetRef(input, 'inner');
          expect(await host.getFormValues()).toEqual({ name: 'inner' });
          for (const field of ['tabId', 'frameId', 'snapshotId', 'backendNodeId', 'documentRevision']) {
            const error = await host.typeTargetRef({ ...input, [field]: 'wrong' }, 'invalid').catch(e => e);
            expect(error).toBeInstanceOf(BrowserTargetRefError);
            expect(error).not.toBeInstanceOf(MissingBrowserTargetRefError);
          }
          await host.capture();
          const error = await host.typeTargetRef(input, 'old').catch(e => e);
          expect(error).toBeInstanceOf(MissingBrowserTargetRefError);
          expect(error).toMatchObject({ code: 'STALE_TARGET_REF', refId: input.refId, snapshotId: input.snapshotId });
          expect(await host.getFormValues()).toEqual({ name: 'inner' });
        } else if (scenario === 'stale') {
          await page.evaluate(() => {
            const node = document.querySelector('button')!;
            node.replaceWith(node.cloneNode(true));
          });
          const error = await host.clickTargetRef(button, record).catch(e => e);
          expect(isStaleTargetRefError(error)).toBe(true);
          expect(error).toBeInstanceOf(BrowserTargetRefError);
          expect(error).not.toBeInstanceOf(MissingBrowserTargetRefError);
        } else if (scenario === 'held') {
          const start = performance.now();
          await expect(host.clickTargetRef(button, record)).rejects.toThrow('timeout');
          ms = Math.round(performance.now() - start);
        } else {
          const busy = page.evaluate(() => {
            const end = performance.now() + 4000;
            while (performance.now() < end) { /* block renderer */ }
          });
          await new Promise(resolve => setTimeout(resolve, 100));
          const start = performance.now();
          const action = scenario === 'busy' ? host.clickTargetRef(button, record) : host.typeTargetRef(input, 'late');
          await expect(action).rejects.toThrow('timeout');
          ms = Math.round(performance.now() - start);
          await busy;
          await new Promise(resolve => setTimeout(resolve, 2000));
          expect(await host.getFormValues()).toEqual({ name: '' });
        }
      }
      const submitted = ['success', 'enter', 'held'].includes(scenario);
      if (!submitted || scenario === 'held') expect(commits).toEqual([]);
      expect(ops).toContain('jevCapture');
      if (scenario !== 'empty') {
        expect(ops).toContain(scenario === 'enter' ? 'jevPressEnter' :
          ['copy', 'busyFill'].includes(scenario) ? 'jevType' : 'jevClick');
      }
      const after = counts();
      const total = posts.get(path) ?? 0;
      console.log(JSON.stringify({ path, ms, total, before, after, ops, commits }));
      expect(after).toEqual(before);
      expect(total).toBe(submitted ? 1 : 0);
    }, 30000);
  }
});
