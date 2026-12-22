import type { JevCommitEvidence } from '../../../../../src/host/services/infra/browser/jevSessionCommands';
import { dispatchSessionCommand } from './jevFakeSession';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createManagedJevBrowserHost } from '../../../../../src/host/agent/runtime/browser/jevBrowserHost';
import { resolveBrowserJevStep } from '../../../../../src/host/agent/runtime/browser/jevBrowserStep';
import { captureJevPageFromTab, type JevCapturedSnapshot } from '../../../../../src/host/services/infra/browser/jevBrowserSnapshotPrep';
import { BrowserTargetRefRegistry } from '../../../../../src/host/services/infra/browser/targetRefRegistry';
import type { BrowserService } from '../../../../../src/host/services/infra/browserService';
import { answers, context, stubSystemOne } from './jevBrowserTestKit';

// Real Chromium against a local server shaped like the realrun fixture: what one click or
// Enter sends is read from the page's own network events, whatever the submit mechanism.
const FIELDS = [
  ['Attendee name', 'Alex Chen'],
  ['Email address', 'alex.chen@example.test'],
  ['Workshop preference', 'Design Systems'],
] as const;

const registrations: Array<{ value: string; done: boolean }> = [];
let step = 0;
let done = false;
const stored = ['', '', ''];

function resetRegistration() {
  registrations.length = 0;
  step = 0;
  done = false;
  stored.fill('');
}

function html(res: ServerResponse, body: string, status = 200) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><title>Workshop Registration</title><main><h1>Workshop Registration</h1>${body}</main>`);
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/register' && req.method === 'POST') {
    const value = new URLSearchParams(await readBody(req)).get('value') ?? '';
    if (value && !done) {
      stored[step] = value;
      if (step === 2) done = true;
      else step += 1;
    }
    registrations.push({ value, done });
    res.writeHead(303, { Location: '/register' }).end();
    return;
  }
  if (url.pathname === '/register') {
    if (done) {
      html(res, `<h2>Registration complete</h2><dl>${FIELDS.map(([label], index) => `<dt>${label}</dt><dd>${stored[index]}</dd>`).join('')}</dl>`);
      return;
    }
    const button = step === 2 ? 'Complete registration' : 'Next';
    html(res, `<h2 style="display:none">Registration complete</h2><p>Step ${step + 1} of 3</p>
      <form method="post" action="/register"><label for="entry">${FIELDS[step][0]}</label>
      <input id="entry" name="value" autocomplete="off" required><button type="submit">${button}</button></form>
      <script>entry.addEventListener('input', () => fetch('/observe', { method: 'POST', body: entry.value, keepalive: true }));</script>`);
    return;
  }
  if (url.pathname === '/observe') {
    await readBody(req);
    res.writeHead(204).end();
    return;
  }
  if (url.pathname === '/search') {
    html(res, '<form action="/results"><label for="q">Query</label><input id="q" name="q"></form>');
    return;
  }
  if (url.pathname === '/results') {
    html(res, `<h2>Results for ${url.searchParams.get('q') ?? ''}</h2>`);
    return;
  }
  if (url.pathname === '/spa') {
    html(res, `<label for="name">Name</label><input id="name" name="name"><button type="button" id="save">Save</button>
      <script>save.addEventListener('click', async () => {
        const response = await fetch('/api/save', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ profile: { name: document.querySelector('#name').value } }) });
        if (response.ok) document.querySelector('main').innerHTML = '<h2>Saved</h2>';
      });</script>`);
    return;
  }
  if (url.pathname === '/api/save') {
    await readBody(req);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true}');
    return;
  }
  if (url.pathname === '/help-form') {
    html(res, '<label for="name">Name</label><input id="name" name="name"><a href="/help">Help</a>');
    return;
  }
  if (url.pathname === '/help') {
    html(res, '<h2>Help</h2>');
    return;
  }
  if (url.pathname === '/reject' || url.pathname === '/crash') {
    if (req.method === 'POST') {
      await readBody(req);
      html(res, '<h2>Thanks!</h2>', url.pathname === '/reject' ? 422 : 500);
      return;
    }
    html(res, `<form method="post"><label for="name">Name</label><input id="name" name="name"><button>Send</button></form>`);
    return;
  }
  res.writeHead(404).end();
});

let browser: Browser;
let origin = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing port');
  origin = `http://127.0.0.1:${address.port}`;
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
  server.close();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function open(path: string) {
  const page: Page = await browser.newPage();
  await page.goto(`${origin}${path}`);
  const tab = { id: 'main', title: '', url: page.url(), page };
  const registry = new BrowserTargetRefRegistry();
  let snapshot: JevCapturedSnapshot = await captureJevPageFromTab({ tab, registry });
  const host = createManagedJevBrowserHost({
    getActiveTab: () => ({ ...tab, url: page.url() }),
    isRunning: () => true,
    getDialogState: () => ({ pending: false }),
    getPageContent: async () => ({ title: await page.title(), text: await page.innerText('body') }),
    logger: { log: vi.fn() },
    beginTrace: vi.fn(),
    finishTrace: vi.fn(),
    dispatchSessionCommand,
    captureJevPage: async () => (snapshot = await captureJevPageFromTab({ tab, registry })),
    clickTargetRef: (target: unknown) => registry.click(target, () => tab),
    typeTargetRef: (target: unknown, value: string) => registry.fill(target, value, () => tab),
    pressKey: (key: string) => page.keyboard.press(key),
    scroll: async () => undefined,
  } as unknown as BrowserService);
  const ref = (name: string) => {
    const item = snapshot.snapshot.interactiveElements.find((element) => element.tag !== 'label' && element.targetRef?.name === name);
    if (!item?.targetRef) throw new Error(`missing ${name}`);
    return item.targetRef;
  };
  return { page, host, ref };
}

function recorder() {
  const seen: JevCommitEvidence[] = [];
  return { seen, onCommit: (evidence: JevCommitEvidence) => seen.push(evidence) };
}

describe('Jev browser host commit evidence (real Chromium)', () => {
  it('reports the same-URL form POST with its urlencoded value', async () => {
    resetRegistration();
    const { page, host, ref } = await open('/register');
    try {
      await host.typeTargetRef(ref('Attendee name'), 'Alex Chen');
      const { seen, onCommit } = recorder();
      await expect(host.clickTargetRef(ref('Next'), onCommit)).resolves.toBe('navigated');
      expect(seen).toHaveLength(1);
      expect(seen[0].leftDocument).toBe(true);
      expect(seen[0].sent).toContainEqual({ url: `${origin}/register`, body: 'value=Alex+Chen' });
    } finally {
      await page.close();
    }
  });

  it('reports a GET form submitted with Enter through its query string', async () => {
    const { page, host, ref } = await open('/search');
    try {
      await host.typeTargetRef(ref('Query'), 'design systems');
      // The inner fill sets the value without moving the caret; Enter needs focus in the field.
      await page.focus('#q');
      const { seen, onCommit } = recorder();
      await host.pressEnter(onCommit);
      expect(seen[0].leftDocument).toBe(true);
      expect(seen[0].sent.map((request) => request.url)).toContain(`${origin}/results?q=design+systems`);
    } finally {
      await page.close();
    }
  });

  it('reports a fetch submit that keeps the document', async () => {
    const { page, host, ref } = await open('/spa');
    try {
      await host.typeTargetRef(ref('Name'), 'Alex Chen');
      const { seen, onCommit } = recorder();
      await expect(host.clickTargetRef(ref('Save'), onCommit)).resolves.toBeUndefined();
      expect(seen[0].leftDocument).toBe(false);
      expect(seen[0].sent).toContainEqual({ url: `${origin}/api/save`, body: '{"profile":{"name":"Alex Chen"}}' });
    } finally {
      await page.close();
    }
  });

  it('reports a Help link as leaving the document without sending the typed value', async () => {
    const { page, host, ref } = await open('/help-form');
    try {
      await host.typeTargetRef(ref('Name'), 'Alex Chen');
      const { seen, onCommit } = recorder();
      await expect(host.clickTargetRef(ref('Help'), onCommit)).resolves.toBe('navigated');
      expect(seen[0]).toEqual({ leftDocument: true, sent: [{ url: `${origin}/help`, body: '' }] });
    } finally {
      await page.close();
    }
  });

  it('does not report a 422 form POST as sent', async () => {
    const { page, host, ref } = await open('/reject');
    try {
      await host.typeTargetRef(ref('Name'), 'Alex Chen');
      const { seen, onCommit } = recorder();
      await host.clickTargetRef(ref('Send'), onCommit);
      expect(seen[0].leftDocument).toBe(true);
      expect(seen[0].sent).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('throws on a 5xx answer to a form POST so the loop stops', async () => {
    const { page, host, ref } = await open('/crash');
    try {
      await host.typeTargetRef(ref('Name'), 'Alex Chen');
      const onCommit = vi.fn();
      await expect(host.clickTargetRef(ref('Send'), onCommit)).rejects.toThrow('navigation_http_error');
      expect(onCommit).not.toHaveBeenCalled();
    } finally {
      await page.close();
    }
  });

  it('waits for a just-launched blank tab to load the page before the first recapture', async () => {
    const page: Page = await browser.newPage();
    try {
      const tab = { id: 'main', title: '', url: page.url(), page };
      const host = createManagedJevBrowserHost({ dispatchSessionCommand, getActiveTab: () => tab } as unknown as BrowserService);
      const opened = new Promise<void>((resolve) => {
        setTimeout(() => {
          void page.goto(`${origin}/search`).then(() => resolve());
        }, 400);
      });
      await expect(host.waitForLoad()).resolves.toBe('complete');
      expect(page.url()).toBe(`${origin}/search`);
      await opened;
    } finally {
      await page.close();
    }
  });

  it('runs the three-step registration to done_verified with one final register', async () => {
    resetRegistration();
    const { page, host } = await open('/register');
    try {
      vi.stubEnv('CODE_AGENT_BROWSER_JEV_STEP', '1');
      const systemOne = stubSystemOne(async (state) => {
        const targets = state.targets as Record<string, { tag: string; has_value: boolean }>;
        const ids = Object.keys(targets);
        const field = ids.find((id) => targets[id].tag === 'input');
        const submit = ids.find((id) => targets[id].tag === 'button');
        if (field && !targets[field].has_value) return answers({ operation: 'type', target: field });
        return answers({ operation: 'click', target: submit ?? 'no_target' });
      });
      const driver = resolveBrowserJevStep({
        host,
        systemOne,
        quickType: async (prompt) => FIELDS.find(([label]) => prompt.includes(`Field: ${label}`))?.[1] ?? '',
      });
      const result = await driver?.run({
        task: 'Fill Attendee name with Alex Chen and click Next. Fill Email address with alex.chen@example.test and click Next. '
          + 'Fill Workshop preference with Design Systems and click Complete registration. Verify Registration complete is shown.',
        assertions: [
          ...FIELDS.map(([name, needle]) => ({ kind: 'form_value_equals', name, needle })),
          { kind: 'element_text_includes', needle: 'Registration complete' },
        ],
      }, context());
      expect(result?.metadata?.status, String(result?.metadata?.reason)).toBe('done_verified');
      expect(registrations).toEqual([
        { value: 'Alex Chen', done: false },
        { value: 'alex.chen@example.test', done: false },
        { value: 'Design Systems', done: true },
      ]);
      expect(result?.output).toContain('do not submit it again');
    } finally {
      await page.close();
    }
  }, 20_000);
});
