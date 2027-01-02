import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CDPSession, Page } from 'playwright';
import type { ToolDefinition } from '../../../src/shared/contract';
import type { ToolResolver } from '../../../src/host/tools/dispatch/toolResolver';

const resolverState = vi.hoisted(() => ({
  definition: undefined as ToolDefinition | undefined,
  execute: vi.fn<ToolResolver['execute']>(),
}));
const loggerState = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => {
  const definitions = () => (resolverState.definition ? [resolverState.definition] : []);
  const resolver: ToolResolver = {
    list: () => definitions().map(({ name }) => name),
    listDefinitions: definitions,
    getDefinition: (name) => definitions().find((definition) => definition.name === name),
    has: (name) => definitions().some((definition) => definition.name === name),
    execute: resolverState.execute,
  };
  return { getToolResolver: () => resolver };
});

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: loggerState,
  createLogger: () => loggerState,
}));

import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { browserPool } from '../../../src/host/services/infra/browserPool';
import { browserService } from '../../../src/host/services/infra/browserService';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { resolveToolPermissionClassification } from '../../../src/host/tools/toolPermissionClassification';
import { browserActionTool } from '../../../src/host/tools/vision/browserAction';
import { HostReasonCode } from '../../../src/shared/contract';

const SITE = 'forms.example.test';
const OTHER_SITE = 'payments.example.test';

/** Counts clicks and submits in the document that owns the control, and never leaves the page. */
const COUNTER = `<script>
  document.addEventListener('submit', (event) => { event.preventDefault(); top.__count += 1; });
  function hit() { top.__count += 1; }
</script>`;

const shadow = (inner: string, options: { mode?: 'open' | 'closed'; light?: string; tag?: string } = {}): string => {
  const tag = options.tag ?? 'x-host';
  return `<${tag} style="display:inline-block">${options.light ?? ''}</${tag}><script>
    (() => {
      const root = document.querySelector('${tag}').attachShadow({ mode: '${options.mode ?? 'open'}' });
      root.innerHTML = ${JSON.stringify(inner)};
      root.addEventListener('submit', (event) => { event.preventDefault(); top.__count += 1; });
      const focus = root.querySelector('[data-focus]');
      if (focus) focus.focus();
    })();
  </script>`;
};

describe('browser submit classification on the element that really receives the action', () => {
  let page: Page;
  let tabId: string;
  let frameBody = '';

  beforeAll(async () => {
    await browserService.launch({ mode: 'headless', profileMode: 'isolated', provider: 'playwright-bundled' });
    tabId = await browserService.newTab();
    const activeTab = browserService.getActiveTab();
    if (!activeTab) throw new Error('managed browser test tab did not launch');
    page = activeTab.page;
    await page.route(/https:\/\/(?:forms|payments)\.example\.test\//u, (route) => route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><meta charset="utf-8">${route.request().url().includes('/frame') ? COUNTER + frameBody : ''}`,
    }));
  });

  afterAll(async () => {
    await browserService.close();
  });

  beforeEach(() => {
    resetPermissionModeManager();
    loggerState.warn.mockClear();
    resolverState.execute.mockReset();
  });

  async function openPage(html: string, frame = ''): Promise<void> {
    frameBody = frame;
    await page.goto(`https://${SITE}/page`);
    await page.setContent(`<!doctype html><script>window.__count = 0;</script>${COUNTER}${html}`);
  }

  async function snapshotRef(label: string) {
    const { interactiveElements } = await browserService.getDomSnapshot(tabId);
    const element = interactiveElements.find((entry) => entry.text === label || entry.targetRef.name === label);
    if (!element) throw new Error(`no reference for ${label} in ${JSON.stringify(interactiveElements.map(({ tag, text }) => ({ tag, text })))}`);
    // Only the id travels: the model does not have to repeat the label.
    return { refId: element.targetRef.refId, snapshotId: element.targetRef.snapshotId };
  }

  async function classify(params: Record<string, unknown>) {
    const onFormSubmitAsk = vi.fn();
    const result = await resolveToolPermissionClassification({
      executionToolName: 'browser_action',
      policyToolName: 'browser_action',
      params: { ...params, tabId },
      onFormSubmitAsk,
      policyForcesConfirmation: false,
      boundaryViolation: undefined,
      workingDirectory: '/test/workspace',
      permissionLevel: 'execute',
      permStartTime: 0,
      readOnlyForcesConfirmation: false,
      sessionPermissionMode: 'default',
    });
    return { result, cardLabel: onFormSubmitAsk.mock.calls.at(-1)?.[0] as string | undefined };
  }

  const count = () => page.evaluate(() => (window as unknown as { __count: number }).__count);
  const printTable = (title: string, rows: string[]) =>
    process.stdout.write(`\n${title}\n| Case | Decision | Card label | Fired |\n| --- | --- | --- | --- |\n${rows.join('\n')}\n`);

  interface ClickCase {
    name: string;
    html: string;
    frame?: string;
    ref?: string;
    selector?: string;
    text?: string;
    /** A reference to another element sent along with `text`; click_text ignores it. */
    strayRef?: string;
    straySelector?: string;
    /** Label the card must show; absent means the click stays without a card. */
    asks?: string;
    form?: 'GET' | 'POST';
    /** `unknown, cross-origin` is a form whose destination has no host to name. */
    site?: string;
    fired?: number;
  }

  const SCRIPT_BUTTON = '<button type="button" onclick="hit()">确认发布</button>';
  const POST_FORM = '<form method="post" action="/register"><button>Continue</button></form>';
  const IFRAME = '<iframe id="frame" src="/frame" style="width:320px;height:160px"></iframe>';
  const WRAPPED_BUTTON = '<button type="button" onclick="hit()">确认发布</button>';
  // A form exposes its fields as properties, so these hide the DOM members of the same name.
  const shadowingFields = (...names: string[]) => names.map((name) => `<input type="hidden" name="${name}">`).join('');
  const SHADOWING_FIELDS = shadowingFields(
    'querySelector', 'querySelectorAll', 'getAttribute', 'hasAttribute', 'matches', 'getRootNode', 'parentElement',
    'assignedSlot', 'localName', 'shadowRoot', 'baseURI', 'getClientRects', 'getBoundingClientRect',
  );
  // Playwright's own selector click fails on the other names, so only these can reach the page that way.
  const SELECTOR_SAFE_FIELDS = shadowingFields('querySelector', 'querySelectorAll', 'baseURI');
  // The frame is offset, and the page has a harmless button where the frame's own coordinates point.
  const OFFSET_FRAME = `<button type="button" style="position:absolute;left:0;top:0;width:200px;height:60px">Next</button>
    <div style="position:absolute;left:260px;top:180px">${IFRAME}</div>`;
  const IN_FRAME = '#frame >> internal:control=enter-frame >> ';

  const clickCases: ClickCase[] = [
    { name: 'plain page: script button (targetRef)', html: SCRIPT_BUTTON, ref: '确认发布', asks: '确认发布' },
    { name: 'open shadow: script button (targetRef)', html: shadow(SCRIPT_BUTTON), ref: '确认发布', asks: '确认发布' },
    { name: 'open shadow: POST form (targetRef)', html: shadow(POST_FORM), ref: 'Continue', asks: 'Continue', form: 'POST' },
    { name: 'open shadow: GET form (targetRef)', html: shadow('<form><input name="n"><button>提交报名</button></form>'), ref: '提交报名', asks: '提交报名', form: 'GET' },
    { name: 'open shadow: selector on the host', html: shadow(SCRIPT_BUTTON), selector: 'x-host', asks: '确认发布' },
    { name: 'closed shadow: script button, selector on the host', html: shadow(SCRIPT_BUTTON, { mode: 'closed' }), selector: 'x-host', asks: '确认发布' },
    { name: 'closed shadow: POST form, selector on the host', html: shadow(POST_FORM, { mode: 'closed' }), selector: 'x-host', asks: 'Continue', form: 'POST' },
    { name: 'open shadow: slotted label in a script button', html: shadow('<button type="button" onclick="hit()"><slot></slot></button>', { light: '确认发布' }), selector: 'x-host', asks: '确认发布' },
    { name: 'open shadow: slotted label in a POST form', html: shadow('<form method="post" action="/register"><button><slot></slot></button></form>', { light: 'Continue' }), text: 'Continue', asks: 'Continue', form: 'POST' },
    { name: 'closed shadow: slotted label in a POST form', html: shadow('<form method="post" action="/register"><button><slot></slot></button></form>', { mode: 'closed', light: 'Continue' }), selector: 'x-host', asks: 'Continue', form: 'POST' },
    { name: 'button whose label lives in a shadow root', html: `<button id="target" type="button" onclick="hit()">${shadow('<span>确认发布</span>')}</button>`, selector: '#target', asks: '确认发布' },
    { name: 'same-origin iframe: script button (targetRef)', html: IFRAME, frame: SCRIPT_BUTTON, ref: '确认发布', asks: '确认发布' },
    { name: 'same-origin iframe: POST form (targetRef)', html: IFRAME, frame: POST_FORM, ref: 'Continue', asks: 'Continue', form: 'POST' },
    { name: 'same-origin iframe: selector on the frame', html: IFRAME, frame: '<style>button{position:fixed;inset:0}</style>' + SCRIPT_BUTTON, selector: '#frame', asks: '确认发布' },
    { name: 'srcdoc iframe: GET form names the page host', html: '<iframe srcdoc="<form><input name=n><button>提交报名</button></form>"></iframe>', ref: '提交报名', asks: '提交报名', form: 'GET', fired: -1 },
    { name: 'scrolled and scaled iframe (targetRef)', html: `<div style="height:3000px"></div><div style="transform:scale(1.4);transform-origin:0 0">${IFRAME}</div><div style="height:900px"></div>`, frame: SCRIPT_BUTTON, ref: '确认发布', asks: '确认发布' },
    { name: 'shadow root inside an iframe (targetRef)', html: IFRAME, frame: shadow(SCRIPT_BUTTON), ref: '确认发布', asks: '确认发布' },
    { name: 'cross-origin iframe names the frame host', html: `<iframe src="https://${OTHER_SITE}/frame"></iframe>`, frame: '<button type="button">确认发布</button>', ref: '确认发布', asks: '确认发布', site: OTHER_SITE, fired: -1 },
    ...['div', 'form', 'li', 'section'].map((tag): ClickCase => ({
      name: `wrapper <${tag}> around a script button`,
      html: `<style>#target{display:inline-block}</style><${tag} id="target">${WRAPPED_BUTTON}</${tag}>`,
      selector: '#target',
      asks: '确认发布',
    })),
    { name: 'wrapper <div> around a POST form', html: `<div id="target" style="display:inline-block">${POST_FORM}</div>`, selector: '#target', asks: 'Continue', form: 'POST' },
    { name: 'link wrapped around a script button', html: `<a id="target" href="/page#done" style="display:inline-block">${WRAPPED_BUTTON}</a>`, selector: '#target', asks: '确认发布' },
    { name: 'form with fields named action and method', html: '<form method="post" action="/register"><input type="hidden" name="action" value="x"><input type="hidden" name="method" value="get"><button>Continue</button></form>', ref: 'Continue', asks: 'Continue', form: 'POST' },
    { name: 'POST form whose fields hide DOM methods', html: `<form method="post" action="/register">${SELECTOR_SAFE_FIELDS}<button id="target">Go</button></form>`, selector: '#target', asks: 'Go', form: 'POST' },
    { name: 'GET form whose fields hide DOM methods', html: `<form>${SHADOWING_FIELDS}<button>提交报名</button></form>`, ref: '提交报名', asks: '提交报名', form: 'GET' },
    { name: 'wrapper <form> whose fields hide DOM methods', html: `<form id="target" style="display:inline-block">${SELECTOR_SAFE_FIELDS}${WRAPPED_BUTTON}</form>`, selector: '#target', asks: '确认发布' },
    { name: 'offset iframe: selector on the inner submit button', html: OFFSET_FRAME, frame: POST_FORM, selector: `${IN_FRAME}button`, asks: 'Continue', form: 'POST' },
    { name: 'offset iframe: selector on an inner wrapper', html: OFFSET_FRAME, frame: `<div id="target" style="display:inline-block">${WRAPPED_BUTTON}</div>`, selector: `${IN_FRAME}#target`, asks: '确认发布' },
    { name: 'POST form that opens a mail program', html: '<form method="post" action="mailto:events@example.test"><button>Continue</button></form>', ref: 'Continue', asks: 'Continue', form: 'POST', site: 'unknown, cross-origin' },
    { name: 'POST form with an unparsable action', html: '<form method="post" action="http://["><button>Continue</button></form>', ref: 'Continue', asks: 'Continue', form: 'POST', site: 'unknown, cross-origin' },
    { name: 'click_text with a stray reference', html: `<button type="button">下一页</button>${POST_FORM}`, text: 'Continue', strayRef: '下一页', asks: 'Continue', form: 'POST' },
    { name: 'click_text with a missing selector', html: '<button type="button" onclick="hit()">Confirm order</button>', text: 'Confirm order', straySelector: '#missing', asks: 'Confirm order' },
    { name: 'click_text with a missing selector: GET form', html: '<form><button>Confirm order</button></form>', text: 'Confirm order', straySelector: '#missing', asks: 'Confirm order', form: 'GET' },

    { name: 'clickable block whose centre is an icon (selector)', html: '<div id="target" onclick="hit()" style="display:inline-block;width:300px"><svg width="300" height="40"></svg><span>确认发布</span></div>', selector: '#target', asks: '确认发布' },
    { name: 'clickable block whose centre is an icon (targetRef)', html: '<div id="target" onclick="hit()" style="display:inline-block;width:300px"><svg width="300" height="40"></svg><span>确认发布</span></div>', ref: '确认发布', asks: '确认发布' },

    { name: 'disclosure block with an inner word (selector)', html: '<div id="target" aria-expanded="false" onclick="hit()" style="display:inline-block"><span>确认发布</span></div>', selector: '#target' },
    { name: 'open shadow: pagination', html: shadow('<button type="button" onclick="hit()">下一页</button>'), ref: '下一页' },
    { name: 'open shadow: tab', html: shadow('<div role="tab" onclick="hit()" tabindex="0">确认发布</div>'), ref: '确认发布' },
    { name: 'open shadow: state label', html: shadow('<button type="button" onclick="hit()">已发布</button>'), ref: '已发布' },
    { name: 'shadow label inside an ordinary link', html: `<a id="target" href="/page#next">${shadow('<span onclick="hit()">确认发布</span>')}</a>`, selector: '#target' },
    { name: 'shadow search form inside role=search', html: `<div role="search">${shadow('<form><input name="q"><button>Submit</button></form>')}</div>`, ref: 'Submit' },
    { name: 'same-origin iframe: search form', html: IFRAME, frame: '<form action="/search"><input type="search" name="q"><button>Search</button></form>', ref: 'Search' },
    { name: 'wrapper around pagination', html: '<div id="target" style="display:inline-block"><button type="button" onclick="hit()">Next</button></div>', selector: '#target' },
    { name: 'wrapper whose centre is not the button', html: '<div id="target" style="width:600px;height:300px" onclick="hit()"><button type="button">确认发布</button></div>', selector: '#target' },
  ];

  it('asks by the inner button across shadow roots, iframes and wrappers, and keeps other controls approved', async () => {
    const rows: string[] = [];
    for (const tc of clickCases) {
      await openPage(tc.html, tc.frame);
      const params: Record<string, unknown> = tc.text
        ? { action: 'click_text', text: tc.text, ...(tc.strayRef ? { targetRef: await snapshotRef(tc.strayRef) } : {}), ...(tc.straySelector ? { selector: tc.straySelector } : {}) }
        : { action: 'click', ...(tc.ref ? { targetRef: await snapshotRef(tc.ref) } : { selector: tc.selector }) };
      const { result, cardLabel } = await classify(params);
      if (tc.ref) await browserService.clickTargetRef(params.targetRef, tabId);
      else await browserService.click(tc.text ? `text=${tc.text}` : tc.selector!, tabId, 2_000);
      const fired = await count();
      rows.push(`| ${tc.name} | ${result.decision} | ${cardLabel ?? ''} | ${fired} |`);

      expect.soft(result.decision, tc.name).toBe(tc.asks ? 'ask' : 'approve');
      if (tc.fired !== -1) expect.soft(fired, `${tc.name}: the inspected click fires`).toBe(tc.fired ?? 1);
      if (!tc.asks) continue;
      const site = tc.site ?? SITE;
      expect.soft(cardLabel, `${tc.name}: card label`).toBe(tc.asks);
      // The trace is stored with the decision, so page text belongs on the card only.
      expect.soft(JSON.stringify(result.traceStep), `${tc.name}: stored trace`).not.toContain(tc.asks);
      if (tc.form) expect.soft(result.reason, tc.name).toContain(`Browser click submits a form (${tc.form} to ${site})`);
      else {
        expect.soft(result.traceStep?.reason, tc.name).toMatchObject({
          code: HostReasonCode.PermissionBrowserSubmitClickConfirmationRequired,
          metadata: { site },
        });
      }
    }
    printTable('Click target -> decision table:', rows);
  });

  interface KeyCase {
    name: string;
    html: string;
    frame?: string;
    key?: string;
    /** CSS selector focused before the key press; shadow and iframe cases focus themselves. */
    focus?: string;
    asks?: string | null;
    form?: { method: string; site?: string; crossOrigin?: boolean };
    /** The form's destination has no host, so the card must not name one. */
    unknownSite?: boolean;
    fired: number;
  }

  const GET_FORM = '<form><input id="f" name="nickname" value="小林"><button>提交报名</button></form>';
  // On macOS Enter in a select submits its form; elsewhere it opens the options. Neo asks on both.
  const SELECT_ENTER_SUBMITS = process.platform === 'darwin' ? 1 : 0;
  const keyCases: KeyCase[] = [
    { name: 'GET form, matching button', html: GET_FORM, focus: '#f', asks: '提交报名', form: { method: 'GET' }, fired: 1 },
    { name: 'POST form', html: '<form method="post" action="/r"><input id="f"><button>Go</button></form>', focus: '#f', asks: 'Go', form: { method: 'POST' }, fired: 1 },
    { name: 'cross-origin GET form', html: `<form action="https://${OTHER_SITE}/pay"><input id="f"><button>Go</button></form>`, focus: '#f', asks: 'Go', form: { method: 'GET', site: OTHER_SITE, crossOrigin: true }, fired: 1 },
    { name: 'POST form, checkbox focused', html: '<form method="post" action="/r"><input id="f" type="checkbox"><button>Go</button></form>', focus: '#f', asks: 'Go', form: { method: 'POST' }, fired: 1 },
    { name: 'GET form, select focused', html: '<form><select id="f"><option>A</select><button>提交报名</button></form>', focus: '#f', asks: '提交报名', form: { method: 'GET' }, fired: SELECT_ENTER_SUBMITS },
    { name: 'submit button outside its form', html: '<button form="g">提交报名</button><form id="g"><input id="f"><button>Go</button></form>', focus: '#f', asks: '提交报名', form: { method: 'GET' }, fired: 1 },
    { name: 'image submit button', html: '<form><input id="f"><input type="image" alt="提交报名"><button>Go</button></form>', focus: '#f', asks: '提交报名', form: { method: 'GET' }, fired: 1 },
    { name: 'submit input with the browser default label', html: '<form><input id="f"><input type="submit"></form>', focus: '#f', asks: 'Submit', form: { method: 'GET' }, fired: 1 },
    { name: 'lone field with only a script button', html: '<form><input id="f"><button type="button">取消</button><button type="button">提交报名</button></form>', focus: '#f', asks: '提交报名', form: { method: 'GET' }, fired: 1 },
    { name: 'open shadow form', html: shadow('<form><input data-focus><button>提交报名</button></form>'), asks: '提交报名', form: { method: 'GET' }, fired: 1 },
    { name: 'closed shadow POST form', html: shadow('<form method="post" action="/r"><input data-focus><button>Go</button></form>', { mode: 'closed' }), asks: 'Go', form: { method: 'POST' }, fired: 1 },
    { name: 'same-origin iframe form', html: IFRAME, frame: GET_FORM, asks: '提交报名', form: { method: 'GET' }, fired: 1 },
    { name: 'POST form whose fields hide DOM methods', html: `<form method="post" action="/r">${SHADOWING_FIELDS}<input id="f"><button>Go</button></form>`, focus: '#f', asks: 'Go', form: { method: 'POST' }, fired: 1 },
    { name: 'form named like the focus property', html: `<form name="activeElement"><input id="f"><button>提交报名</button></form><img name="querySelectorAll">`, focus: '#f', asks: '提交报名', form: { method: 'GET' }, fired: 1 },
    { name: 'POST form that opens a mail program', html: '<form method="post" action="mailto:events@example.test"><input id="f"><button>Go</button></form>', focus: '#f', asks: 'Go', fired: 1, unknownSite: true },
    { name: 'Shift+Enter', html: GET_FORM, focus: '#f', key: 'Shift+Enter', asks: '提交报名', form: { method: 'GET' }, fired: 1 },
    { name: 'NumpadEnter', html: GET_FORM, focus: '#f', key: 'NumpadEnter', asks: '提交报名', form: { method: 'GET' }, fired: 1 },
    { name: 'focus on the submit button', html: GET_FORM, focus: 'button', asks: '提交报名', form: { method: 'GET' }, fired: 1 },
    { name: 'focus on a script button', html: WRAPPED_BUTTON, focus: 'button', asks: '确认发布', fired: 1 },
    { name: 'Space on a script button', html: WRAPPED_BUTTON, focus: 'button', key: 'Space', asks: '确认发布', fired: 1 },
    { name: 'focus on a role=button', html: '<div id="f" role="button" tabindex="0" onkeydown="hit()">确认发布</div>', focus: '#f', asks: '确认发布', fired: 1 },

    { name: 'GET form, Go button', html: '<form><input id="f"><button>Go</button></form>', focus: '#f', fired: 1 },
    { name: 'search form', html: '<form action="/search"><input id="f" type="search"><button>Submit</button></form>', focus: '#f', fired: 1 },
    { name: 'role=search form', html: '<form role="search"><input id="f"><button>Submit</button></form>', focus: '#f', fired: 1 },
    { name: 'textarea in a POST form', html: '<form method="post" action="/r"><textarea id="f"></textarea><button>提交报名</button></form>', focus: '#f', fired: 0 },
    { name: 'rich text editor', html: '<form method="post"><div id="f" contenteditable>发送给小周</div><button>发送</button></form>', focus: '#f', fired: 0 },
    { name: 'field without a form', html: '<input id="f"><button type="button">提交报名</button>', focus: '#f', fired: 0 },
    { name: 'form whose submit button is disabled', html: '<form><input id="f"><button disabled>提交报名</button></form>', focus: '#f', fired: 0 },
    { name: 'two fields, no submit button', html: '<form><input id="f"><input><button type="button">提交报名</button></form>', focus: '#f', fired: 0 },
    { name: 'Control+Enter', html: GET_FORM, focus: '#f', key: 'Control+Enter', fired: 0 },
    { name: 'Space in a field', html: GET_FORM, focus: '#f', key: 'Space', fired: 0 },
    { name: 'Tab', html: GET_FORM, focus: '#f', key: 'Tab', fired: 0 },
    { name: 'ordinary link focused', html: '<a id="f" href="/page#signup">Sign up</a>', focus: '#f', fired: 0 },
    { name: 'nothing focused', html: GET_FORM, fired: 0 },
  ];

  it('treats Enter as the submit or button press the browser turns it into', async () => {
    const rows: string[] = [];
    for (const tc of keyCases) {
      await openPage(tc.html, tc.frame);
      if (tc.frame) {
        const frame = page.frames().find((entry) => entry !== page.mainFrame());
        await frame!.focus('#f');
      } else if (tc.focus) await page.focus(tc.focus);
      const key = tc.key ?? 'Enter';
      const { result, cardLabel } = await classify({ action: 'press_key', key });
      await browserService.pressKey(key, tabId);
      const fired = await count();
      rows.push(`| ${tc.name} (${key}) | ${result.decision} | ${cardLabel ?? ''} | ${fired} |`);

      expect.soft(fired, `${tc.name}: what the browser does`).toBe(tc.fired);
      expect.soft(result.decision, tc.name).toBe(tc.asks ? 'ask' : 'approve');
      if (!tc.asks) continue;
      expect.soft(cardLabel, `${tc.name}: card label`).toBe(tc.asks);
      if (tc.unknownSite) {
        expect.soft(result.hostReason, tc.name).toMatchObject({ code: HostReasonCode.PermissionBrowserKeySubmitConfirmationRequired });
        expect.soft(result.hostReason?.metadata?.site, tc.name).toBeUndefined();
        continue;
      }
      expect.soft(result.traceStep?.reason, tc.name).toMatchObject(tc.form
        ? {
            code: HostReasonCode.PermissionBrowserKeySubmitConfirmationRequired,
            metadata: { site: tc.form.site ?? SITE, method: tc.form.method, crossOrigin: tc.form.crossOrigin ?? false },
          }
        : {
            code: HostReasonCode.PermissionBrowserSubmitClickConfirmationRequired,
            metadata: { site: SITE },
          });
    }
    printTable('Key press -> decision table:', rows);
  });

  it('falls back to the label in Neo\'s own snapshot when the clicked element cannot be read', async () => {
    for (const [label, decision] of [['确认发布', 'ask'], ['下一页', 'approve']] as const) {
      await openPage(`<button type="button">${label}</button>`);
      const targetRef = await snapshotRef(label);
      const context = page.context();
      const openSession = context.newCDPSession.bind(context);
      // The first session resolves the reference, the second one reads the element under the pointer.
      const spy = vi.spyOn(context, 'newCDPSession')
        .mockImplementationOnce(openSession)
        .mockRejectedValueOnce(new Error('frame is unreadable'));
      try {
        const { result, cardLabel } = await classify({ action: 'click', targetRef });
        expect(result.decision, label).toBe(decision);
        expect(cardLabel, label).toBe(decision === 'ask' ? label : undefined);
      } finally {
        spy.mockRestore();
      }
    }
  });

  it('asks on Enter and releases its browser session when the page never answers', async () => {
    await openPage(GET_FORM);
    const detach = vi.fn(async () => undefined);
    const spy = vi.spyOn(page.context(), 'newCDPSession')
      .mockResolvedValue({ send: () => new Promise(() => undefined), detach } as unknown as CDPSession);
    try {
      expect((await classify({ action: 'press_key', key: 'Enter' })).result.decision).toBe('ask');
      await vi.waitFor(() => expect(detach).toHaveBeenCalledTimes(1));
    } finally {
      spy.mockRestore();
    }
  });

  it('asks on Enter when the focused element cannot be read, asks fail-closed for relay without touching the managed page, and stays quiet without a page', async () => {
    await openPage(GET_FORM);
    await page.focus('#f');
    const spy = vi.spyOn(page.context(), 'newCDPSession').mockRejectedValue(new Error('frame is unreadable'));
    try {
      const { result } = await classify({ action: 'press_key', key: 'Enter' });
      expect(result.decision).toBe('ask');
      expect(result.hostReason).toMatchObject({ code: HostReasonCode.PermissionBrowserKeySubmitConfirmationRequired });
      expect(result.hostReason?.metadata?.site).toBeUndefined();
      const cdpCallsBeforeRelay = spy.mock.calls.length;
      const relayResult = (await classify({ action: 'press_key', key: 'Enter', engine: 'relay' })).result;
      expect(relayResult.decision).toBe('ask');
      expect(relayResult.hostReason).toMatchObject({
        code: HostReasonCode.PermissionBrowserRelayTargetUnknownConfirmationRequired,
      });
      expect(spy.mock.calls.length).toBe(cdpCallsBeforeRelay);
    } finally {
      spy.mockRestore();
    }
    const missing = await resolveToolPermissionClassification({
      executionToolName: 'browser_action', policyToolName: 'browser_action',
      params: { action: 'press_key', key: 'Enter', tabId: 'missing-tab' },
      policyForcesConfirmation: false, boundaryViolation: undefined, workingDirectory: '/test/workspace',
      permissionLevel: 'execute', permStartTime: 0, readOnlyForcesConfirmation: false, sessionPermissionMode: 'default',
    });
    expect(missing.decision).toBe('approve');
  });

  it.each([
    { name: 'shadow button click', html: shadow(SCRIPT_BUTTON), ref: '确认发布' },
    { name: 'Enter in a registration field', html: GET_FORM, ref: undefined },
  ])('ToolExecutor: Deny keeps the counter at 0, Allow makes it 1, the next one asks again ($name)', async ({ html, ref }) => {
    await openPage(html);
    if (!ref) await page.focus('#f');
    const args = ref
      ? { action: 'click', targetRef: await snapshotRef(ref), tabId }
      : { action: 'press_key', key: 'Enter', tabId };
    resolverState.definition = browserActionTool;
    resolverState.execute.mockImplementation(async (_name, params) => {
      if (params.action === 'click') await browserService.clickTargetRef(params.targetRef, tabId);
      else await browserService.pressKey(String(params.key), tabId);
      return { success: true, output: 'ok' };
    });
    const peek = vi.spyOn(browserPool, 'peek').mockReturnValue(browserService);
    const answers = [false, true, false];
    const requestPermission = vi.fn(async () => answers.shift() ?? false);
    const executor = new ToolExecutor({ requestPermission, workingDirectory: '/test/workspace' });
    try {
      const before = await page.content();
      expect((await executor.execute('browser_action', args, {})).success).toBe(false);
      expect(await count()).toBe(0);
      expect(await page.content()).toBe(before);
      expect((await executor.execute('browser_action', args, {})).success).toBe(true);
      expect(await count()).toBe(1);
      expect((await executor.execute('browser_action', args, {})).success).toBe(false);
      expect(await count()).toBe(1);
      expect(requestPermission).toHaveBeenCalledTimes(3);
    } finally {
      peek.mockRestore();
    }
  });
});
