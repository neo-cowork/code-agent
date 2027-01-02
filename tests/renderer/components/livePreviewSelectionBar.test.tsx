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
const output = process.env.PREVIEW_PROOF;
const assets = new Map<string, string | Buffer>();
let browser: Browser;

// Build the renderer with its normal Vite plugins and Tailwind sources. Only
// replace ChatView's agent hook so the registered sender ends at sendMessage.
const entry = `
  import { createElement } from 'react';
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { LivePreviewFrame } from '@renderer/components/LivePreview/LivePreviewFrame';
  import { LocalityFeedbackBar } from '@renderer/components/LivePreview/LocalityFeedbackBar';
  import { ChatView } from '@renderer/components/ChatView';
  import { useAppStore as app } from '@renderer/stores/appStore';
  import { useMessageActionStore as actions } from '@renderer/stores/messageActionStore';
  import '@renderer/styles/global.css';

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
  const preview = createRoot(document.querySelector('main'));
  const frame = createElement(LivePreviewFrame, {tabId:id, devServerUrl:url});
  let submitted = 0;
  flushSync(() => {
    createRoot(document.querySelector('aside')).render(createElement(ChatView));
    preview.render(frame);
  });
  window.fixture = {
    locale(language) { app.setState({ language }); },
    seed(value) {
      if (!actions.getState()._send) throw Error('ChatView sender missing');
      state().setSelectedElement(decoy, {...value, file:'decoy.tsx', line:1});
      state().openLivePreview(url, 'demo-preview');
      state().setSelectedElement(id, value);
    },
    answer(outcome) { window.outcome = outcome; },
    remount() { flushSync(() => preview.render(null)); flushSync(() => preview.render(frame)); },
    cellBar() {
      flushSync(() => preview.render(createElement(LocalityFeedbackBar, {
        anchor:{kind:'sheet', filePath:'/demo/budget.xlsx', sheetName:'Q3', cell:'B7'}, locationLabel:'B7',
        onSubmitted() { submitted += 1; },
      })));
    },
    trace() { return { jumps, keys, submitted, sends:window.sends, live:state().activePreviewTabId === id }; }
  };
`;

beforeAll(async () => {
  const input = resolve('src/renderer/selection-fixture.js');
  const result = await build({
    configFile: resolve('vite.config.ts'), logLevel: 'error',
    plugins: [{
      name: 'offline-preview', enforce: 'pre',
      resolveId(source, importer) {
        if (source === input) return input;
        if (importer?.endsWith('/ChatView.tsx') && source === '../hooks/useAgent') return '\0capture';
      },
      load(id) {
        if (id === input) return entry;
        if (id === '\0capture') return `
          window.sends = [];
          window.outcome = 'sent';
          const agent = {messages:[], sendMessage: async envelope => {
            window.sends.push(envelope);
            return {outcome: window.outcome};
          }};
          export const useAgent = () => agent;
        `;
      },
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

type Seed = Omit<typeof selection, 'relativeFile'> & {relativeFile?: string};
declare global {
  interface Window {
    fixture: {
      locale(language: string): void;
      seed(value: Seed): void;
      answer(outcome: 'sent' | 'failed'): void;
      remount(): void;
      cellBar(): void;
      trace(): { jumps: unknown[][]; keys: unknown[][]; live: boolean; submitted: number; sends: {
        content: string; clientMessageId: string; context: { livePreviewSelection: unknown };
      }[] };
    };
  }
}

const unsafe = /fixture-user|(?:^|[\s"'(])(?:\/|\\|[a-z]:|file:)/i;
const alias = (value: unknown) => JSON.stringify(value).replaceAll(file, '[PROJECT]/src/Hero.tsx');

async function openFixture(width: number) {
  const context = await browser.newContext({ viewport: { width, height: 700 }, serviceWorkers: 'block', offline: true });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    const body = assets.get(url.pathname);
    if (url.origin !== 'https://frame.invalid' || !body) return route.abort();
    const contentType = url.pathname === '/' ? 'text/html' : url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript';
    return route.fulfill({ body, contentType: contentType + '; charset=utf-8' });
  });
  const page = await context.newPage();
  page.on('pageerror', error => console.error(error.message));
  await page.goto('https://frame.invalid', { waitUntil: 'commit' });
  await page.waitForFunction(() => !!window.fixture);
  page.setDefaultTimeout(5000);
  return { context, page };
}

for (const language of ['zh', 'en']) {
  for (const width of [390, 900]) {
    const id = language + '-' + width;
    it(id + ' private label, complete hint, jump and targeted feedback', async () => {
      const { context, page } = await openFixture(width);
      try {
        const bar = page.getByTestId('live-preview-selection-bar');
        const input = bar.getByRole('textbox');
        const zh = language === 'zh';
        const jump = bar.getByRole('button', {name: zh ? '跳转源码' : 'Open source code'});
        const send = bar.getByRole('button', {name: zh ? '发送' : 'Send', exact: true});
        const seed = async (value: Seed = selection) => {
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
              console.log(id, 'composition', alias(composing.keys), composing.sends.length);
              expect(composing.keys.at(-1)).toEqual(['Enter',true,true]);
              expect(composing.sends).toHaveLength(index);
              await cdp.send('Input.insertText', {text});
            }
            await input.press('Enter');
          }
          const {keys, sends} = await trace();
          console.log(id, ['click','enter','commit'][index], alias({keys,count:sends.length,envelope:sends.at(-1)}));
          expect(sends).toHaveLength(index+1);
          expect(sends[index].content).toBe(text);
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

it('refused feedback survives a remount and goes out once as the same message', async () => {
  const { context, page } = await openFixture(390);
  try {
    const trace = () => page.evaluate(() => window.fixture.trace());
    const bar = page.getByTestId('live-preview-selection-bar');
    const input = bar.getByRole('textbox');
    await page.evaluate(value => { window.fixture.locale('en'); window.fixture.answer('failed'); window.fixture.seed(value); }, selection);
    await input.fill('Make the button blue');
    // WebKit reports the Enter that commits a composition as key code 229 with isComposing already false.
    await input.evaluate(node => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true })));
    expect((await trace()).sends).toHaveLength(0);

    await input.press('Enter');
    await expect.poll(() => input.isEnabled()).toBe(true);
    expect((await trace()).sends).toHaveLength(1);
    await page.evaluate(() => window.fixture.remount());
    expect(await input.inputValue()).toBe('Make the button blue');
    expect(await bar.innerText()).toContain('src/Hero.tsx:42:7');

    await page.evaluate(() => window.fixture.answer('sent'));
    await bar.getByRole('button', { name: 'Send', exact: true }).dblclick();
    await expect.poll(() => input.inputValue()).toBe('');
    const { sends } = await trace();
    expect(sends).toHaveLength(2);
    expect(sends[1].clientMessageId).toBe(sends[0].clientMessageId);
    expect(sends[1].context.livePreviewSelection).toEqual({ ...target, location });
  } finally {
    await context.close();
  }
}, 30_000);

it('the cell feedback bar shares the sender and keeps refused text', async () => {
  const { context, page } = await openFixture(390);
  try {
    const trace = () => page.evaluate(() => window.fixture.trace());
    await page.evaluate(() => { window.fixture.locale('en'); window.fixture.answer('failed'); window.fixture.cellBar(); });
    const input = page.locator('main').getByRole('textbox');
    await input.fill('Use bold');
    await input.press('Enter');
    await expect.poll(() => input.isEnabled()).toBe(true);
    expect(await input.inputValue()).toBe('Use bold');
    expect(await trace()).toMatchObject({ submitted: 0, sends: [{}] });
    await page.evaluate(() => window.fixture.answer('sent'));
    await page.locator('main').getByRole('button').dblclick();
    await expect.poll(() => input.inputValue()).toBe('');
    const { submitted, sends } = await trace();
    expect([submitted, sends.length]).toEqual([1, 2]);
    expect(sends[1].content).toContain('Use bold');
  } finally {
    await context.close();
  }
}, 30_000);
