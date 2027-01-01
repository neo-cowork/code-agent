import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Locator } from 'playwright';
import { build } from 'vite';
import { afterAll, beforeAll, expect, it } from 'vitest';

const file = ['', 'home', 'fixture-user', 'project', 'src', 'Hero.tsx'].join('/');
const relativeFile = 'src/Hero.tsx';
const target = {
  tag: 'button', text: 'Book', componentName: 'Hero',
  rect: { x: 10, y: 20, width: 90, height: 32 },
};
const location = { file, line: 42, column: 7 };
const selection = { ...target, ...location, relativeFile };
// The opened file lives only in memory. Line 42 holds the selected button.
const source = Array.from({ length: 60 }, (_, i) => i === 41 ? '       <button>Book</button>' : `// Hero line ${i + 1}`).join('\n');
const sessionId = 'booking-page';
const output = process.env.PREVIEW_PROOF;
const assets = new Map<string, string | Buffer>();
let browser: Browser;

// Build the renderer with its normal Vite plugins and Tailwind sources. Nothing
// in it is replaced: jumps and sends run through the HTTP transport, and the
// test answers only the last hop (readFile and /api/run).
const entry = `
  import { createElement } from 'react';
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { initTransport } from '@renderer/api';
  import { WorkbenchViewContent } from '@renderer/components/WorkbenchViewContent';
  import { ChatView } from '@renderer/components/ChatView';
  import { useAppStore as app } from '@renderer/stores/appStore';
  import { useMessageActionStore as actions } from '@renderer/stores/messageActionStore';
  import { useSessionStore as session } from '@renderer/stores/sessionStore';
  import '@renderer/styles/global.css';

  initTransport();
  session.setState({ currentSessionId: '${sessionId}' });
  const url = 'https://preview.invalid';
  const state = app.getState;
  const jumps = [], keys = [];
  const jump = state().jumpToFileLine;
  app.setState({jumpToFileLine(path, line) {
    jump(path, line);
    const active = state().previewTabs.find(t => t.id === state().activePreviewTabId);
    jumps.push([path, line, active.path, active.jumpToLine]);
  }});
  document.addEventListener('keydown', e => {
    if (e.key === 'Enter') keys.push([e.key, e.isComposing, e.isTrusted]);
  }, true);
  state().openLivePreview('https://decoy.invalid', 'decoy');
  const decoy = state().activePreviewTabId;
  state().openLivePreview(url, 'demo-preview');
  const id = state().activePreviewTabId;
  const Workbench = () => createElement(WorkbenchViewContent, {
    activeView: app(s => s.activeWorkbenchTab), onCloseFiles() {},
  });
  flushSync(() => {
    createRoot(document.querySelector('aside')).render(createElement(ChatView));
    createRoot(document.querySelector('main')).render(createElement(Workbench));
  });
  window.fixture = {
    locale(language) { app.setState({ language }); },
    show() { state().openLivePreview(url, 'demo-preview'); },
    seed(value) {
      if (!actions.getState()._send) throw Error('ChatView sender missing');
      state().setSelectedElement(decoy, {...value, file:'decoy.tsx', line:1});
      state().setSelectedElement(id, value);
    },
    trace() { return { jumps, keys, live:state().activePreviewTabId === id }; },
    chat() {
      return {
        busy: state().isSessionProcessing('${sessionId}'),
        messages: session.getState().messages.map(({role, content}) => [role, content]),
      };
    }
  };
`;

beforeAll(async () => {
  const input = resolve('src/renderer/selection-fixture.js');
  const result = await build({
    configFile: resolve('vite.config.ts'), logLevel: 'error',
    plugins: [{
      name: 'offline-preview', enforce: 'pre',
      resolveId: source => source === input ? input : undefined,
      load: id => id === input ? entry : undefined,
    }],
    build: { write: false, minify: false, cssCodeSplit: false, rollupOptions: { input } },
  });
  for (const bundle of [result].flat()) {
    if (!('output' in bundle)) throw Error('Expected in-memory renderer build');
    for (const asset of bundle.output) {
      assets.set('/' + asset.fileName, asset.type === 'chunk' ? asset.code : Buffer.from(asset.source));
      if (asset.type === 'chunk' && asset.isEntry) {
        const css = bundle.output.find(item => item.fileName.endsWith('.css'))!;
        assets.set('/', `<!doctype html><html data-theme="dark" class="dark">
          <link rel="stylesheet" href="/${css.fileName}"><body>
          <aside hidden></aside><main style="height:100vh"></main>
          <script type="module" src="/${asset.fileName}"></script></body></html>`);
      }
    }
  }
  browser = await chromium.launch({
    executablePath: existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined,
  });
  if (output) mkdirSync(output, { recursive: true });
}, 120_000);
afterAll(async () => browser?.close());

function geometry(bar: Locator) {
  return bar.evaluate(async node => {
    await document.fonts.ready;
    const input = node.querySelector('input')!;
    const button = input.parentElement!.querySelector('button')!;
    const style = getComputedStyle(input);
    const font = getComputedStyle(input, '::placeholder');
    const canvas = document.createElement('canvas').getContext('2d')!;
    const metrics = input.value ? style : font;
    canvas.font = [metrics.fontStyle, metrics.fontWeight, metrics.fontSize, metrics.fontFamily].join(' ');
    if (!canvas.font.includes(metrics.fontSize)) throw Error('Font measurement fallback');
    canvas.letterSpacing = metrics.letterSpacing;
    const rect = input.getBoundingClientRect();
    const send = button.getBoundingClientRect();
    const available = rect.width - [style.paddingLeft, style.paddingRight,
      style.borderLeftWidth, style.borderRightWidth].reduce((n, s) => n + parseFloat(s), 0);
    const text = input.value || input.placeholder;
    const advance = canvas.measureText(text).width;
    const clipped = [];
    for (const element of [input, button]) {
      const box = element.getBoundingClientRect();
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const bounds = parent.getBoundingClientRect();
        const css = getComputedStyle(parent);
        if ((css.overflowX !== 'visible' && (box.left < bounds.left || box.right > bounds.right))
          || (css.overflowY !== 'visible' && (box.top < bounds.top || box.bottom > bounds.bottom))) {
          clipped.push(parent.tagName);
        }
      }
      if (box.left < 0 || box.right > innerWidth || box.top < 0 || box.bottom > innerHeight) clipped.push('viewport');
    }
    const range = document.createRange();
    range.selectNodeContents(button.lastChild!);
    return {
      width: node.getBoundingClientRect().width, text, font: canvas.font, available, advance,
      prefix: Array.from(text).filter((_, i) => canvas.measureText(text.slice(0, i+1)).width <= available).join(''),
      input: [rect.x, rect.y, rect.width, rect.height], send: [send.x, send.y, send.width, send.height],
      gap: send.left - rect.right, clipped, lines: range.getClientRects().length,
      visible: input.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}) && font.opacity !== '0' && font.color !== 'rgba(0, 0, 0, 0)',
    };
  });
}

// The event order a host stream uses for one plain reply. Events without an
// epoch and a continuous sequence are dropped by the renderer.
function replyStream(n: number) {
  const turnId = 'turn-' + n;
  const content = 'Reply ' + n;
  return Object.entries({
    turn_start: { turnId },
    message_delta: { turnId, messageId: turnId, role: 'assistant', path: 'content', op: 'append', text: content, deltaSeq: 1 },
    message: { turnId, id: 'reply-' + n, role: 'assistant', content, timestamp: n },
    agent_complete: {},
  }).map(([event, data], i) => `event: ${event}\ndata: ${
    JSON.stringify({ sessionId, streamEpoch: 'http:offline', seq: (n - 1) * 4 + i + 1, ...data })}\n\n`).join('');
}

type Seed = Omit<typeof selection, 'relativeFile'> & {relativeFile?: string};
declare global {
  interface Window {
    fixture: {
      locale(language: string): void;
      show(): void;
      seed(value: Seed): void;
      trace(): { jumps: unknown[][]; keys: unknown[][]; live: boolean };
      chat(): { busy: boolean; messages: [string, string][] };
    };
  }
}

const unsafe = /fixture-user|(?:^|[\s"'(])(?:\/|\\|[a-z]:|file:)/i;
const alias = (value: unknown) => JSON.stringify(value).replaceAll(file, '[PROJECT]/src/Hero.tsx');

for (const language of ['zh', 'en']) {
  for (const width of [390, 900]) {
    const id = language + '-' + width;
    it(id + ' private label, complete hint, jump and targeted feedback', async () => {
      const context = await browser.newContext({ viewport: { width, height: 700 }, serviceWorkers: 'block', offline: true });
      const sends: { prompt: string; context: { livePreviewSelection: unknown } }[] = [];
      const reads: string[] = [];
      try {
        await context.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin !== 'https://frame.invalid') return route.abort();
          if (url.pathname === '/api/run') {
            sends.push(route.request().postDataJSON());
            return route.fulfill({ contentType: 'text/event-stream', body: replyStream(sends.length) });
          }
          if (url.pathname === '/api/domain/workspace/readFile') {
            const { filePath } = route.request().postDataJSON().payload;
            reads.push(filePath);
            if (filePath === file) return route.fulfill({ json: { success: true, data: source } });
          }
          if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 404, json: { success: false } });
          const body = assets.get(url.pathname);
          if (!body) return route.abort();
          const contentType = url.pathname === '/' ? 'text/html' : url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript';
          return route.fulfill({ body, contentType: contentType + '; charset=utf-8' });
        });
        const page = await context.newPage();
        page.on('pageerror', error => console.error(error.message));
        await page.goto('https://frame.invalid', { waitUntil: 'commit' });
        await page.waitForFunction(() => !!window.fixture);
        page.setDefaultTimeout(5000);
        const bar = page.getByTestId('live-preview-selection-bar');
        const input = bar.getByRole('textbox');
        const zh = language === 'zh';
        const jump = bar.getByRole('button', {name: zh ? '跳转源码' : 'Open source code'});
        const send = bar.getByRole('button', {name: zh ? '发送' : 'Send', exact: true});
        const seed = async (value: Seed = selection) => {
          // Mounting the frame clears any selection, so select once it has settled.
          await page.evaluate(() => window.fixture.show());
          await page.getByRole('textbox', { name: zh ? /地址/ : /address/i }).waitFor();
          await page.evaluate(() => new Promise(done => requestAnimationFrame(() => setTimeout(done))));
          await page.evaluate(data => window.fixture.seed(data), value);
          await jump.waitFor();
          await send.waitFor();
        };
        const locale = async (lang: string) => {
          await page.evaluate(l => window.fixture.locale(l), lang);
          await bar.getByText(lang === 'zh' ? '清除' : 'Clear', {exact:true}).waitFor();
        };
        const trace = () => page.evaluate(() => window.fixture.trace());
        await page.evaluate(l => window.fixture.locale(l), language);
        await seed();
        const cdp = await context.newCDPSession(page);
        const surfaces = async () => {
          const {root} = await cdp.send('DOM.getDocument');
          const {nodeId} = await cdp.send('DOM.querySelector', {nodeId:root.nodeId, selector:'[data-testid="live-preview-selection-bar"]'});
          const {nodes} = await cdp.send('Accessibility.getFullAXTree');
          const {node} = await cdp.send('DOM.describeNode', {nodeId, depth:-1});
          const ids = new Set<number>();
          function collect(n: typeof node) {
            ids.add(n.backendNodeId);
            n.children?.forEach(collect);
          }
          collect(node);
          const ax = nodes.filter(n => n.backendDOMNodeId && ids.has(n.backendDOMNodeId))
            .flatMap(n => [n.name?.value, n.description?.value]).filter(Boolean);
          const attrs = await bar.locator('*').evaluateAll(elements => elements.flatMap(el =>
            ['title','aria-label','aria-description','placeholder'].map(key => el.getAttribute(key)).filter(Boolean)));
          const text = await bar.innerText();
          const hover = await page.getByRole('tooltip').allInnerTexts();
          return {text, attrs, ax, hover};
        };
        const checkLayout = async () => {
          const g = await geometry(bar);
          console.log(id, alias(g));
          expect(g.width).toBe(width);
          expect.soft(g.advance, id + ' text advance exceeds ' + g.available).toBeLessThanOrEqual(g.available);
          expect(g.visible).toBe(true);
          expect(g.clipped).toEqual([]);
          expect(g.gap).toBeGreaterThan(0);
          expect(g.send[2]).toBeGreaterThan(24);
          expect(g.send[3]).toBeGreaterThanOrEqual(24);
          expect(g.lines).toBe(1);
          return g.text;
        };
        const hint = await checkLayout();
        expect.soft(hint).toMatch(zh ? /回车发送/ : /Enter to send/i);
        const png = await bar.screenshot({path: output ? resolve(output, id + '.png') : undefined});
        expect(png.length).toBeGreaterThan(1000);
        for (const lang of [language, zh ? 'en' : 'zh', language]) {
          await locale(lang);
          await bar.getByText(/Hero\.tsx/).hover();
          const info = await surfaces();
          console.log(id, lang, alias(info));
          expect(info.ax.length).toBeGreaterThan(0);

          expect.soft(Object.values(info).flat().join('\n')).not.toMatch(unsafe);
          expect.soft(alias(info.text).slice(1,-1).split('\\n').map(s => s.trim())).toContain('src/Hero.tsx:42:7');
        }
        await jump.click();
        const navigation = await trace();
        console.log(id, alias(navigation));
        expect(navigation.jumps).toEqual([[file,42,file,42]]);
        expect(navigation.live).toBe(false);
        // The real editor shows the requested file. Its cursor is not checked: on a
        // first open CodeEditor ignores jumpToLine and stays on line 1.
        const editor = page.locator('.cm-content');
        await editor.getByText('// Hero line 1', { exact: true }).waitFor();
        expect(await editor.locator('.cm-line').nth(41).innerText()).toBe(source.split('\n')[41]);
        expect(new Set(reads)).toEqual(new Set([file]));

        const blue = zh ? '把按钮改成蓝色' : 'Make the button blue';
        const green = zh ? '把按钮改成绿色' : 'Make the button green';
        for (const [index, text] of [blue, green, green].entries()) {
          await seed();
          expect((await trace()).live).toBe(true);
          await input.fill(text);
          expect(await checkLayout()).toBe(text);
          expect(await send.isEnabled()).toBe(true);
          if (index === 0) await send.click();
          else {
            if (index === 2) {
              await input.selectText();
              await cdp.send('Input.imeSetComposition', {text, selectionStart:text.length, selectionEnd:text.length});
              await input.press('Enter');
              const composing = await trace();
              console.log(id, 'composition', alias(composing.keys), sends.length);
              expect(composing.keys.at(-1)).toEqual(['Enter',true,true]);
              expect(sends).toHaveLength(index);
              await cdp.send('Input.insertText', {text});
            }
            await input.press('Enter');
          }
          // Delivered means the transport answered and the chat holds both sides of the turn.
          await page.waitForFunction(n => {
            const { busy, messages } = window.fixture.chat();
            return !busy && messages.at(-1)?.[1] === 'Reply ' + n;
          }, index + 1);
          const {keys} = await trace();
          const {messages} = await page.evaluate(() => window.fixture.chat());
          console.log(id, ['click','enter','commit'][index], alias({keys,count:sends.length,request:sends.at(-1),messages}));
          expect(sends).toHaveLength(index+1);
          expect(messages.slice(-2)).toEqual([['user', text], ['assistant', 'Reply ' + (index+1)]]);
          expect(sends[index].prompt).toBe(text);
          expect(sends[index].context.livePreviewSelection).toEqual({...target, location});
          if (index) expect(keys.at(-1)).toEqual(['Enter',false,true]);
          expect(await input.inputValue()).toBe('');
        }

        for (const [kind, bad] of Object.entries({
          missing: undefined, empty:'', posix:file, drive:'C:\\private\\Hero.tsx',
          unc:'\\\\server\\share\\Hero.tsx', url:'file://' + file, padded:'  ' + file,
        })) {
          await seed({...selection, relativeFile:bad});
          await bar.getByText(/42:7/).hover();
          const info = await surfaces();
          console.log(id, kind, alias(info));
          expect.soft(Object.values(info).flat().join('\n'), kind).not.toMatch(unsafe);
          expect.soft(info.text, kind).toContain('42:7');
          expect.soft(info.text, kind).not.toContain('Hero.tsx');
        }
      } finally {
        await context.close();
      }
    }, 60_000);
  }
}
