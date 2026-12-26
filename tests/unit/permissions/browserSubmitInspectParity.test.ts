import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { browserService } from '../../../src/host/services/infra/browserService';
import { browserActivationKey } from '../../../src/host/services/infra/browser/browserSubmitClickProbe';

const SITE = 'parity.example.test';
const OTHER_SITE = 'checkout.example.test';

function extractExtensionFunctionSource(signature: string): string {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'resources', 'browser-relay-extension', 'background.js'),
    'utf8',
  );
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`${signature} not found in extension background.js`);
  let depth = 0;
  let started = false;
  for (let index = start; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === '{') {
      depth += 1;
      started = true;
    } else if (ch === '}') {
      depth -= 1;
      if (started && depth === 0) {
        return source.slice(start, index + 1);
      }
    }
  }
  throw new Error(`Could not find closing brace of ${signature} in background.js`);
}

interface ExtensionKeyStrokeResult {
  key: string;
  code: string;
  virtualKeyCode: number;
  modifiers: number;
  text: string;
}

function buildExtensionKeyStroke(): (value: unknown) => ExtensionKeyStrokeResult {
  const isNonEmptyStringSource = extractExtensionFunctionSource('function isNonEmptyString(value) {');
  const keyStrokeSource = extractExtensionFunctionSource('function keyStroke(value) {');
  const factory = new Function(`
    const ERROR_CODES = { INVALID_COMMAND: 'RELAY_INVALID_COMMAND' };
    class RelayError extends Error {
      constructor(code, message) {
        super(message);
        this.code = code;
      }
    }
    ${isNonEmptyStringSource}
    ${keyStrokeSource}
    return keyStroke;
  `) as () => (value: unknown) => ExtensionKeyStrokeResult;
  return factory();
}

const shadow = (inner: string, options: { mode?: 'open' | 'closed'; light?: string; tag?: string } = {}): string => {
  const tag = options.tag ?? 'x-host';
  return `<${tag} style="display:inline-block">${options.light ?? ''}</${tag}><script>
    (() => {
      const root = document.querySelector('${tag}').attachShadow({ mode: '${options.mode ?? 'open'}' });
      root.innerHTML = ${JSON.stringify(inner)};
      const focus = root.querySelector('[data-focus]');
      if (focus) focus.focus();
    })();
  </script>`;
};

interface ParityFixture {
  name: string;
  html: string;
  mode: 'selector' | 'enter' | 'space';
  selector?: string;
  focus?: string;
}

const SHARED_FIXTURES: ParityFixture[] = [
  { name: 'POST form native submit', html: '<form method="post" action="/signup"><input name="n"><button id="t" type="submit">提交报名</button></form>', mode: 'selector', selector: '#t' },
  { name: 'GET form native submit', html: '<form action="/register"><input name="n"><button id="t" type="submit">提交报名</button></form>', mode: 'selector', selector: '#t' },
  { name: 'cross-origin POST form', html: `<form method="post" action="https://${OTHER_SITE}/pay"><button id="t">Continue</button></form>`, mode: 'selector', selector: '#t' },
  { name: 'script button 确认发布', html: '<button id="t" type="button">确认发布</button>', mode: 'selector', selector: '#t' },
  { name: 'script button Confirm order', html: '<button id="t" type="button">Confirm order</button>', mode: 'selector', selector: '#t' },
  { name: 'script button Buy now', html: '<button id="t" type="button">Buy now</button>', mode: 'selector', selector: '#t' },
  { name: 'script button 立即购买', html: '<button id="t" type="button">立即购买</button>', mode: 'selector', selector: '#t' },
  { name: 'script button 确认收货', html: '<button id="t" type="button">确认收货</button>', mode: 'selector', selector: '#t' },
  { name: 'script button Resend', html: '<button id="t" type="button">Resend</button>', mode: 'selector', selector: '#t' },
  { name: 'card-free Purchase history', html: '<button id="t" type="button">Purchase history</button>', mode: 'selector', selector: '#t' },
  { name: 'card-free 购买记录', html: '<button id="t" type="button">购买记录</button>', mode: 'selector', selector: '#t' },
  { name: 'pagination button', html: '<button id="t" type="button">下一页</button>', mode: 'selector', selector: '#t' },
  { name: 'disclosure aria-expanded', html: '<button id="t" type="button" aria-expanded="false">展开详情</button>', mode: 'selector', selector: '#t' },
  { name: 'search form submit', html: '<form action="/search"><input type="search" name="q"><button id="t" type="submit">Submit</button></form>', mode: 'selector', selector: '#t' },
  { name: 'role=search submit', html: '<div role="search"><form><input name="q"><button id="t" type="submit">Submit</button></form></div>', mode: 'selector', selector: '#t' },
  { name: 'navigating link', html: '<a id="t" href="/orders">Buy now</a>', mode: 'selector', selector: '#t' },
  { name: 'aria role=tab excluded', html: '<div id="t" role="tab" tabindex="0">确认发布</div>', mode: 'selector', selector: '#t' },
  { name: 'aria-label button', html: '<button id="t" type="button" aria-label="确认收货">✓</button>', mode: 'selector', selector: '#t' },
  { name: 'shadow slotted button', html: shadow('<button type="button"><slot></slot></button>', { light: '确认发布' }), mode: 'selector', selector: 'x-host' },
  { name: 'Enter in POST form field', html: '<form method="post" action="/signup"><input id="f" name="n"><button type="submit">提交报名</button></form>', mode: 'enter', focus: '#f' },
  { name: 'Enter in lone text field with script button', html: '<form action="/go"><input id="f"><button type="button">提交报名</button></form>', mode: 'enter', focus: '#f' },
  { name: 'Enter in textarea (excluded)', html: '<form method="post" action="/signup"><textarea id="f"></textarea><button type="submit">提交报名</button></form>', mode: 'enter', focus: '#f' },
  { name: 'Enter in contenteditable (excluded)', html: '<form method="post"><div id="f" contenteditable="true" tabindex="0">发送</div><button type="submit">发送</button></form>', mode: 'enter', focus: '#f' },
  { name: 'Enter on disabled submitter', html: '<form method="post"><input id="f"><button disabled type="submit">提交报名</button></form>', mode: 'enter', focus: '#f' },
  { name: 'Enter on focused script button', html: '<button id="f" type="button">确认发布</button>', mode: 'enter', focus: '#f' },
  { name: 'Space on focused script button', html: '<button id="f" type="button">确认发布</button>', mode: 'space', focus: '#f' },
  { name: 'Space in form text input (excluded)', html: '<form method="post"><input id="f"><button type="submit">提交报名</button></form>', mode: 'space', focus: '#f' },
  { name: 'form with fields shadowing DOM methods', html: '<form method="post" action="/signup"><input type="hidden" name="action" value="x"><input type="hidden" name="method" value="get"><input id="f"><button type="submit">Continue</button></form>', mode: 'enter', focus: '#f' },
];

describe('Host and Relay extension inspectSubmitControl fixture parity', () => {
  const extensionInspectSource = extractExtensionFunctionSource('function inspectSubmitControl(element, input) {');
  let page: Page;
  let tabId: string;

  beforeAll(async () => {
    await browserService.launch({ mode: 'headless', profileMode: 'isolated', provider: 'playwright-bundled' });
    tabId = await browserService.newTab();
    const activeTab = browserService.getActiveTab();
    if (!activeTab) throw new Error('Managed browser tab did not launch');
    page = activeTab.page;
    await page.route(/https:\/\/parity\.example\.test\//u, (route) => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8">',
    }));
  });

  afterAll(async () => {
    await browserService.close();
  });

  it('produces identical target facts in Host probe and extension inspectSubmitControl across the shared fixture table', async () => {
    for (const fixture of SHARED_FIXTURES) {
      await page.goto(`https://${SITE}/fixture`);
      await page.setContent(`<!doctype html><meta charset="utf-8">${fixture.html}`);
      if (fixture.focus) await page.focus(fixture.focus);

      const hostOutcome = fixture.mode === 'selector'
        ? await browserService.probeSubmitClick({ action: 'click', selector: fixture.selector, tabId })
        : await browserService.probeSubmitClick({
            action: 'press_key',
            key: fixture.mode === 'enter' ? 'Enter' : 'Space',
            tabId,
          });

      const cdp = await page.context().newCDPSession(page);
      try {
        let objectId: string;
        const inputMode = fixture.mode === 'selector' ? 'click' : fixture.mode;
        if (fixture.mode === 'selector') {
          const doc = await cdp.send('DOM.getDocument', { depth: 1, pierce: true });
          const queried = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: fixture.selector! });
          const box = await cdp.send('DOM.getBoxModel', { nodeId: queried.nodeId });
          const quad = box.model.content;
          const cx = (quad[0] + quad[2]) / 2;
          const cy = (quad[1] + quad[5]) / 2;
          const metrics = await cdp.send('Page.getLayoutMetrics');
          const located = await cdp.send('DOM.getNodeForLocation', {
            x: Math.floor(cx + metrics.cssVisualViewport.pageX),
            y: Math.floor(cy + metrics.cssVisualViewport.pageY),
          });
          const hitNode = (await cdp.send('DOM.describeNode', { backendNodeId: located.backendNodeId })).node;
          const resolved = await cdp.send('DOM.resolveNode', { backendNodeId: located.backendNodeId });
          objectId = resolved.object.objectId!;
          const authorShadow = hitNode.shadowRoots?.find((r) => r.shadowRootType !== 'user-agent');
          if (authorShadow) {
            const rootResolved = await cdp.send('DOM.resolveNode', { backendNodeId: authorShadow.backendNodeId });
            const slotRes = await cdp.send('Runtime.callFunctionOn', {
              objectId,
              functionDeclaration: `function(root) {
                const hasText = Array.from(this.childNodes).some((node) => node.nodeType === 3 && node.data.trim());
                return hasText ? root.querySelector('slot:not([name]), slot[name=""]') : null;
              }`,
              arguments: [{ objectId: rootResolved.object.objectId }],
            });
            if (slotRes.result.objectId) objectId = slotRes.result.objectId;
          }
        } else {
          const doc = await cdp.send('DOM.getDocument', { depth: 0, pierce: true });
          const docObj = (await cdp.send('DOM.resolveNode', { nodeId: doc.root.nodeId })).object.objectId!;
          const active = await cdp.send('Runtime.callFunctionOn', {
            objectId: docObj,
            functionDeclaration: `function() { return Reflect.get(Document.prototype, 'activeElement', this); }`,
          });
          objectId = active.result.objectId!;
        }

        const evalRes = await cdp.send('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: `function(input) { return (${extensionInspectSource})(this, input); }`,
          arguments: [{ value: inputMode }],
          returnByValue: true,
        });
        const extensionOutcome = evalRes.result.value;
        expect(extensionOutcome, fixture.name).toEqual(hostOutcome);
      } finally {
        await cdp.detach();
      }
    }
  });
});

describe('Host browserActivationKey and Relay extension keyStroke parity', () => {
  const extensionKeyStroke = buildExtensionKeyStroke();

  function classifyExtensionKeyStroke(rawKey: unknown): 'enter' | 'space' | null {
    try {
      const stroke = extensionKeyStroke(rawKey);
      const plainOrShift = stroke.modifiers === 0 || stroke.modifiers === 8;
      if (!plainOrShift) {
        expect(stroke.text, `non-Shift modifier must not emit CR text (${JSON.stringify(rawKey)})`).not.toBe('\r');
        return null;
      }
      if (stroke.key === 'Enter' || stroke.code === 'Enter' || stroke.text === '\r') {
        expect(stroke.text, `plain/Shift Enter must emit CR text (${JSON.stringify(rawKey)})`).toBe('\r');
        return 'enter';
      }
      if (stroke.key === ' ' || stroke.code === 'Space') {
        return 'space';
      }
      return null;
    } catch {
      return null;
    }
  }

  const KEY_PARITY_TABLE: Array<{
    key: unknown;
    expectedHost: 'enter' | 'space' | null;
    expectedExtension: 'enter' | 'space' | null;
  }> = [
    // Plain & Shift Enter spellings accepted by extension keyStroke
    { key: 'Enter', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'enter', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'ENTER', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'Enter ', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: '  enter  ', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'Shift+Enter', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'shift+Enter', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'Shift + Enter', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'SHIFT + ENTER ', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'Shift+Shift+Enter', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'Shift++Enter', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: '+Enter', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'Enter+', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'Enter+ ', expectedHost: 'enter', expectedExtension: 'enter' },
    { key: 'Shift+Enter+', expectedHost: 'enter', expectedExtension: 'enter' },
    // Plain & Shift Space spellings accepted by extension keyStroke
    { key: 'Space', expectedHost: 'space', expectedExtension: 'space' },
    { key: 'space', expectedHost: 'space', expectedExtension: 'space' },
    { key: 'SPACE', expectedHost: 'space', expectedExtension: 'space' },
    { key: 'Space ', expectedHost: 'space', expectedExtension: 'space' },
    { key: 'shift+space', expectedHost: 'space', expectedExtension: 'space' },
    { key: 'Shift + Space', expectedHost: 'space', expectedExtension: 'space' },
    { key: 'Shift + Space ', expectedHost: 'space', expectedExtension: 'space' },
    { key: 'Space+', expectedHost: 'space', expectedExtension: 'space' },
    { key: '+space', expectedHost: 'space', expectedExtension: 'space' },
    // Managed-browser-only strict keys (extension rejects, host keeps asking for Playwright)
    { key: ' ', expectedHost: 'space', expectedExtension: null },
    { key: '\r', expectedHost: 'enter', expectedExtension: null },
    { key: '\n', expectedHost: 'enter', expectedExtension: null },
    { key: 'Shift+ ', expectedHost: 'space', expectedExtension: null },
    { key: 'Shift+\r', expectedHost: 'enter', expectedExtension: null },
    { key: 'Shift+\n', expectedHost: 'enter', expectedExtension: null },
    { key: 'NumpadEnter', expectedHost: 'enter', expectedExtension: null },
    { key: 'Shift+NumpadEnter', expectedHost: 'enter', expectedExtension: null },
    { key: 'ShiftLeft+Enter', expectedHost: 'enter', expectedExtension: null },
    { key: 'ShiftRight+Space', expectedHost: 'space', expectedExtension: null },
    // Non-Shift modifiers do NOT activate controls on either side
    { key: 'Control+Enter', expectedHost: null, expectedExtension: null },
    { key: 'ctrl+enter', expectedHost: null, expectedExtension: null },
    { key: 'Ctrl + Enter', expectedHost: null, expectedExtension: null },
    { key: 'Alt+Enter', expectedHost: null, expectedExtension: null },
    { key: 'option+enter', expectedHost: null, expectedExtension: null },
    { key: 'Meta+Enter', expectedHost: null, expectedExtension: null },
    { key: 'cmd+enter', expectedHost: null, expectedExtension: null },
    { key: 'command+enter', expectedHost: null, expectedExtension: null },
    { key: 'Shift+Control+Enter', expectedHost: null, expectedExtension: null },
    { key: 'Control+Shift+Enter', expectedHost: null, expectedExtension: null },
    { key: 'Control+Space', expectedHost: null, expectedExtension: null },
    { key: 'Alt+Space', expectedHost: null, expectedExtension: null },
    { key: 'Meta+Space', expectedHost: null, expectedExtension: null },
    { key: 'Control+ ', expectedHost: null, expectedExtension: null },
    // Other keys / malformed strings
    { key: 'Tab', expectedHost: null, expectedExtension: null },
    { key: 'Escape', expectedHost: null, expectedExtension: null },
    { key: 'esc', expectedHost: null, expectedExtension: null },
    { key: 'ArrowDown', expectedHost: null, expectedExtension: null },
    { key: 'a', expectedHost: null, expectedExtension: null },
    { key: 'Shift+a', expectedHost: null, expectedExtension: null },
    { key: 'Bogus+Enter', expectedHost: null, expectedExtension: null },
    { key: 'Return', expectedHost: null, expectedExtension: null },
    { key: 'Spacebar', expectedHost: null, expectedExtension: null },
    { key: '', expectedHost: null, expectedExtension: null },
    { key: '   ', expectedHost: null, expectedExtension: null },
    { key: '+', expectedHost: null, expectedExtension: null },
    { key: null, expectedHost: null, expectedExtension: null },
  ];

  it('guarantees every key string the extension turns into plain/Shift Enter or Space is classified identically by browserActivationKey', () => {
    for (const row of KEY_PARITY_TABLE) {
      const extActivation = classifyExtensionKeyStroke(row.key);
      const hostActivation = browserActivationKey(row.key);
      expect(extActivation, `extension keyStroke(${JSON.stringify(row.key)})`).toBe(row.expectedExtension);
      expect(hostActivation, `host browserActivationKey(${JSON.stringify(row.key)})`).toBe(row.expectedHost);
      // Core safety invariant: nothing the extension turns into plain/Shift Enter or Space can ever bypass the host check.
      if (extActivation !== null) {
        expect(hostActivation, `bypass guard for ${JSON.stringify(row.key)}`).toBe(extActivation);
      }
    }
  });
});
