import type { CDPSession, ElementHandle, Page } from 'playwright';
import type { BrowserTargetRefRegistry } from './targetRefRegistry';
import type { BrowserTab } from './types';
import { BROWSER_TIMEOUTS } from '../../../../shared/constants';
import { createLogger } from '../logger';
import { withTimeout } from '../timeoutController';

const logger = createLogger('BrowserSubmitProbe');

type BrowserClickControlKind =
  | 'native_submit'
  | 'script_button'
  | 'link'
  | 'excluded'
  | 'other';

interface BrowserSubmitClickProbeResult {
  status: 'known';
  isSubmit: boolean;
  method: string | null;
  actionCrossOrigin: boolean;
  targetHost: string | null;
  controlLabel?: string;
  pageHost?: string | null;
  visibleText?: string;
  ariaLabel?: string;
  /** Script-button labels of a form that a key press submits without any native submit control. */
  formButtonLabels?: string[];
  controlKind?: BrowserClickControlKind;
  isNonSubmittingControl?: boolean;
}

interface BrowserSubmitClickProbeUnknown {
  status: 'unknown';
  cause: string;
  /** Labels Neo read itself for the clicked target (its snapshot or the live page), never the model-supplied ones. */
  snapshotLabels?: string[];
  /** The page is open, but whatever would receive the key press could not be read. */
  focusUnreadable?: boolean;
}

export type BrowserSubmitClickProbeOutcome =
  | BrowserSubmitClickProbeResult
  | BrowserSubmitClickProbeUnknown;

type BrowserActivationKey = 'enter' | 'space';
type BrowserActivationInput = 'click' | BrowserActivationKey;

interface SubmitProbeContext {
  getTab: (tabId?: string) => BrowserTab;
  targetRefs: BrowserTargetRefRegistry;
}

type CdpNode = Awaited<ReturnType<typeof describeNode>>;

const BROWSER_KEY_MODIFIER_FLAGS = new Map<string, number>([
  ['alt', 1],
  ['option', 1],
  ['control', 2],
  ['ctrl', 2],
  ['command', 4],
  ['cmd', 4],
  ['meta', 4],
  ['shift', 8],
  // Playwright (managed browser) also accepts ShiftLeft / ShiftRight; keeping them here
  // keeps the managed browser approval check at least as strict as before.
  ['shiftleft', 8],
  ['shiftright', 8],
]);
const SHIFT_MODIFIER_FLAG = 8;

function resolveBrowserKeyModifiers(modifiers: string[]): number | null {
  let mask = 0;
  for (const modifier of modifiers) {
    const flag = BROWSER_KEY_MODIFIER_FLAGS.get(modifier.toLowerCase());
    if (!flag) return null;
    mask |= flag;
  }
  return mask;
}

/**
 * Keys with which the browser itself activates the focused control. Shift is the only modifier
 * that keeps the native behaviour; Control/Alt/Meta+Enter neither submit a form nor press a button.
 * Normalizes `+`-separated chords (trimming parts, ignoring case, and accepting the same modifier
 * names as the relay extension's `keyStroke`) so approval and execution never disagree.
 */
export function browserActivationKey(key: unknown): BrowserActivationKey | null {
  if (typeof key !== 'string') return null;

  // Preserve literal whitespace keys (' ', '\r', '\n', optionally with Shift+) used by Playwright,
  // which `.trim()` below would otherwise remove.
  const rawParts = key.split('+');
  const rawLast = rawParts[rawParts.length - 1];
  if (rawLast === ' ' || rawLast === '\r' || rawLast === '\n') {
    const rawModifiers = rawParts.slice(0, -1).map((part) => part.trim()).filter(Boolean);
    const mask = resolveBrowserKeyModifiers(rawModifiers);
    if (mask === 0 || mask === SHIFT_MODIFIER_FLAG) {
      return rawLast === ' ' ? 'space' : 'enter';
    }
  }

  // Match the relay extension's `keyStroke` tokenization: split on '+', trim each part, drop empty parts.
  const parts = rawParts.map((part) => part.trim()).filter(Boolean);
  const requestedKey = parts.pop()?.toLowerCase();
  if (!requestedKey) return null;

  const modifiers = resolveBrowserKeyModifiers(parts);
  if (modifiers !== 0 && modifiers !== SHIFT_MODIFIER_FLAG) return null;

  if (requestedKey === 'enter' || requestedKey === 'numpadenter') return 'enter';
  return requestedKey === 'space' ? 'space' : null;
}

/**
 * Runs inside the element's own frame, so it must stay self-contained: it is serialized with
 * `toString()` and may not reference anything outside its body.
 */
function inspectSubmitControl(
  element: Element,
  input: BrowserActivationInput,
): BrowserSubmitClickProbeResult {
  const MAX_FALLBACK_TEXT_LENGTH = 60;
  const EXCLUDED_ROLES = new Set([
    'tab',
    'checkbox',
    'radio',
    'switch',
    'menuitemcheckbox',
    'menuitemradio',
    'searchbox',
    'combobox',
    'textbox',
    'spinbutton',
    'slider',
    'option',
    'treeitem',
  ]);
  const BUTTON_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'image']);
  // Enter opens a picker on these instead of submitting the form.
  const PICKER_INPUT_TYPES = new Set(['file', 'color']);
  // Fields the browser counts when a form without a submit button is submitted by Enter.
  const TEXT_INPUT_TYPES = new Set(['text', 'search', 'tel', 'url', 'email', 'password', 'number']);
  const STRUCTURAL_TAGS = new Set([
    'html',
    'body',
    'main',
    'form',
    'section',
    'article',
    'header',
    'footer',
    'nav',
    'aside',
    'ul',
    'ol',
    'table',
    'tbody',
    'thead',
    'tfoot',
    'tr',
  ]);
  const INTERACTIVE_SELECTOR = 'button, input, a, select, textarea, label, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="searchbox"], [role="combobox"], [role="textbox"], [role="spinbutton"], [role="slider"], [role="option"], [role="treeitem"]';
  const NESTED_CONTROL_SELECTOR = 'button, input, a, select, textarea, [role="button"], [role="link"], [role="tab"]';

  // A form exposes its fields as properties, so a field named "matches" hides the real method.
  // Members are read from the prototype instead, on every element that may be a form.
  const dom = <K extends keyof HTMLElement>(el: Element, key: K): HTMLElement[K] => {
    const value: unknown = Reflect.get(HTMLElement.prototype, key, el);
    return (typeof value === 'function' ? value.bind(el) : value) as HTMLElement[K];
  };

  const normalize = (value: string | null | undefined): string | undefined => {
    const cleaned = value?.replace(/\s+/g, ' ').trim();
    return cleaned ? cleaned : undefined;
  };

  // An event also reaches ancestors on the other side of a shadow root or slot; closest() stops there.
  const closestAcrossShadow = (start: Element, selector: string): Element | null => {
    let node: Element | null = start;
    while (node) {
      if (dom(node, 'matches')(selector)) return node;
      const root = dom(node, 'getRootNode')();
      node = dom(node, 'assignedSlot')
        ?? dom(node, 'parentElement')
        ?? (root instanceof ShadowRoot ? root.host : null);
    }
    return null;
  };

  // innerText skips slotted text and shadow content, which is all the text many web components have.
  const composedText = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (node instanceof Element) {
      if (/^(?:script|style|template|noscript)$/.test(dom(node, 'localName'))) return '';
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return '';
      const slotted = node instanceof HTMLSlotElement ? node.assignedNodes({ flatten: true }) : [];
      const children = slotted.length > 0 ? slotted : Array.from(dom(node, 'shadowRoot')?.childNodes ?? dom(node, 'childNodes'));
      const text = children.map(composedText).join('');
      return /^(?:inline|contents)/.test(style.display) ? text : ` ${text} `;
    }
    return '';
  };

  const readButtonText = (el: Element): string | undefined => {
    if (el instanceof HTMLInputElement) {
      const inputType = el.type.toLowerCase();
      if (inputType === 'image') return normalize(el.getAttribute('alt'));
      // The browser paints its own "Submit" on a submit input that has no value attribute.
      return inputType === 'submit' && !el.hasAttribute('value') ? 'Submit' : normalize(el.value);
    }
    const composed = [el, ...Array.from(dom(el, 'querySelectorAll')('*'))]
      .some((node) => dom(node, 'shadowRoot') !== null || dom(node, 'localName') === 'slot');
    if (composed) return normalize(composedText(el));
    return normalize(el instanceof HTMLElement ? dom(el, 'innerText') : el.textContent);
  };

  // A srcdoc or about:blank frame has no location host, but it acts with the origin it inherited.
  const isWebPage = window.location.protocol === 'http:' || window.location.protocol === 'https:';
  const pageOrigin = isWebPage ? window.location.origin : self.origin;
  const pageHost = isWebPage
    ? (window.location.host || null)
    : (/^https?:/.test(pageOrigin) ? new URL(pageOrigin).host : null);

  const isDisclosingOrSearch = (el: Element, form?: HTMLFormElement | null): boolean => {
    if (dom(el, 'hasAttribute')('aria-expanded')) return true;
    const hasPopup = dom(el, 'getAttribute')('aria-haspopup')?.trim().toLowerCase();
    if (hasPopup && hasPopup !== 'false') return true;
    if (closestAcrossShadow(el, 'search, [role="search"]')) return true;
    if (form && dom(form, 'querySelector')('input[type="search"]')
      && !dom(form, 'querySelector')('input:not([type="hidden"]):not([type="search"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]), textarea, select')) {
      return true;
    }
    return false;
  };

  const roleOf = (el: Element): string => dom(el, 'getAttribute')('role')?.trim().toLowerCase() || '';

  const nonSubmit = (
    controlKind: BrowserClickControlKind,
    isNonSubmittingControl: boolean,
    label: { visibleText?: string; ariaLabel?: string } = {},
  ): BrowserSubmitClickProbeResult => ({
    status: 'known',
    isSubmit: false,
    method: null,
    actionCrossOrigin: false,
    targetHost: null,
    pageHost,
    controlLabel: label.ariaLabel || label.visibleText,
    visibleText: label.visibleText,
    ariaLabel: label.ariaLabel,
    controlKind,
    isNonSubmittingControl,
  });

  const labelOf = (el: Element): { visibleText?: string; ariaLabel?: string } => ({
    visibleText: readButtonText(el),
    ariaLabel: normalize(dom(el, 'getAttribute')('aria-label')),
  });

  const describeSubmit = (
    form: HTMLFormElement,
    submitter: HTMLButtonElement | HTMLInputElement | null,
  ): BrowserSubmitClickProbeResult => {
    const attribute = (name: 'method' | 'action'): string | null =>
      submitter?.getAttribute(`form${name}`) ?? dom(form, 'getAttribute')(name);
    const method = attribute('method')?.toLowerCase();
    const action = attribute('action') || window.location.href;
    const actionUrl = URL.canParse(action, dom(form, 'baseURI')) ? new URL(action, dom(form, 'baseURI')) : null;
    const crossOrigin = !actionUrl || (actionUrl.protocol !== 'about:' && actionUrl.origin !== pageOrigin);
    const label = submitter ? labelOf(submitter) : {};
    return {
      ...nonSubmit(
        'native_submit',
        (submitter ? EXCLUDED_ROLES.has(roleOf(submitter)) : false)
          || isDisclosingOrSearch(submitter ?? form, form),
        label,
      ),
      isSubmit: true,
      method: method === 'post' || method === 'dialog' ? method.toUpperCase() : 'GET',
      actionCrossOrigin: crossOrigin,
      // mailto: and the like have no host; naming the current site instead would mislead the user.
      targetHost: actionUrl?.host || (crossOrigin ? null : pageHost),
      ...(submitter ? {} : {
        formButtonLabels: Array.from(dom(form, 'querySelectorAll')('button, input[type="button"], [role="button"]'))
          .flatMap((button) => Object.values(labelOf(button)))
          .filter((text): text is string => Boolean(text)),
      }),
    };
  };

  const isSubmitControl = (el: Element): el is HTMLButtonElement | HTMLInputElement =>
    (el instanceof HTMLButtonElement && el.type === 'submit')
    || (el instanceof HTMLInputElement && (el.type === 'submit' || el.type === 'image'));

  if (input !== 'click') {
    const editable = element instanceof HTMLElement && dom(element, 'isContentEditable');
    if (editable || element instanceof HTMLTextAreaElement) return nonSubmit('excluded', true);
    const isField = element instanceof HTMLSelectElement
      || (element instanceof HTMLInputElement && !BUTTON_INPUT_TYPES.has(element.type));
    if (isField) {
      const { form, type } = element;
      if (input === 'space' || !form || PICKER_INPUT_TYPES.has(type)) return nonSubmit('excluded', true);
      // Mirror the browser: a text field presses the first submit button and stops if it is disabled,
      // any other field presses the first enabled one, and a lone text field submits without a button.
      const root = dom(form, 'getRootNode')();
      const { querySelectorAll } = (root instanceof ShadowRoot ? ShadowRoot : Document).prototype;
      const controls = Array.from<Element>(querySelectorAll.call(root as Document, 'button, input'))
        .filter((el): el is HTMLButtonElement | HTMLInputElement =>
          (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) && el.form === form);
      const isTextField = TEXT_INPUT_TYPES.has(type);
      const submitters = controls.filter(isSubmitControl);
      const submitter = isTextField
        ? submitters[0]
        : submitters.find((el) => !el.matches(':disabled'));
      if (submitter) {
        return submitter.matches(':disabled') ? nonSubmit('excluded', true) : describeSubmit(form, submitter);
      }
      const textFields = controls.filter((el) => el instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(el.type));
      return isTextField && textFields.length === 1
        ? describeSubmit(form, null)
        : nonSubmit('excluded', true);
    }
  }

  const control = closestAcrossShadow(element, 'button, input');
  if (control && isSubmitControl(control) && control.form) return describeSubmit(control.form, control);

  const interactive = closestAcrossShadow(element, INTERACTIVE_SELECTOR);
  if (interactive instanceof HTMLLabelElement) {
    const labeledControl = interactive.control;
    if (
      labeledControl instanceof HTMLSelectElement
      || labeledControl instanceof HTMLTextAreaElement
      || (labeledControl instanceof HTMLInputElement && !BUTTON_INPUT_TYPES.has(labeledControl.type.toLowerCase()))
    ) {
      return nonSubmit('excluded', true);
    }
  } else if (interactive) {
    const role = roleOf(interactive);
    if (
      EXCLUDED_ROLES.has(role)
      || interactive instanceof HTMLSelectElement
      || interactive instanceof HTMLTextAreaElement
      || (interactive instanceof HTMLInputElement && !BUTTON_INPUT_TYPES.has(interactive.type.toLowerCase()))
    ) {
      return nonSubmit('excluded', true);
    }
    const rawHref = interactive instanceof HTMLAnchorElement
      ? (interactive.getAttribute('href')?.trim() ?? '')
      : '';
    const isNavigatingLink = role !== 'button' && (
      role === 'link'
      || (rawHref.length > 0 && !rawHref.startsWith('#') && !/^javascript:/i.test(rawHref))
    );
    return isNavigatingLink
      ? nonSubmit('link', true, labelOf(interactive))
      : nonSubmit('script_button', isDisclosingOrSearch(interactive), labelOf(interactive));
  }

  const isContainer = STRUCTURAL_TAGS.has(dom(element, 'localName'))
    || Boolean(dom(element, 'querySelector')(NESTED_CONTROL_SELECTOR))
    || Boolean(dom(element, 'shadowRoot')?.querySelector(NESTED_CONTROL_SELECTOR));
  const label = isContainer ? {} : labelOf(element);
  const short = (text?: string): string | undefined =>
    text && text.length <= MAX_FALLBACK_TEXT_LENGTH ? text : undefined;
  return nonSubmit('other', isDisclosingOrSearch(element), {
    visibleText: short(label.visibleText),
    ariaLabel: short(label.ariaLabel),
  });
}

/**
 * Where a selector click will land, as fractions of the element's box: Playwright scrolls the element
 * into view and clicks the middle of its first visible box. Returns null when something else would
 * receive that click. Self-contained for the same reason as `inspectSubmitControl`.
 */
function locateClickPoint(element: Element): { x: number; y: number } | null {
  // See inspectSubmitControl: the fields of a form may hide its DOM members.
  const dom = <K extends keyof HTMLElement>(el: Element, key: K): HTMLElement[K] => {
    const value: unknown = Reflect.get(HTMLElement.prototype, key, el);
    return (typeof value === 'function' ? value.bind(el) : value) as HTMLElement[K];
  };
  const root = dom(element, 'getRootNode')();
  const { elementFromPoint } = (root instanceof ShadowRoot ? ShadowRoot : Document).prototype;
  (Element.prototype as Element & { scrollIntoViewIfNeeded?: () => void }).scrollIntoViewIfNeeded?.call(element);
  const box = dom(element, 'getBoundingClientRect')();
  for (const rect of Array.from(dom(element, 'getClientRects')())) {
    const left = Math.max(rect.left, 0);
    const right = Math.min(rect.right, window.innerWidth);
    const top = Math.max(rect.top, 0);
    const bottom = Math.min(rect.bottom, window.innerHeight);
    if (right <= left || bottom <= top || (right - left) * (bottom - top) <= 0.99) continue;
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    let node = elementFromPoint.call(root as Document, x, y);
    while (node && node !== element) {
      const scope = dom(node, 'getRootNode')();
      node = dom(node, 'assignedSlot')
        ?? dom(node, 'parentElement')
        ?? (scope instanceof ShadowRoot ? scope.host : null);
    }
    return node ? { x: (x - box.left) / box.width, y: (y - box.top) / box.height } : null;
  }
  return null;
}

async function describeNode(
  session: CDPSession,
  target: { backendNodeId: number } | { objectId: string },
) {
  return (await session.send('DOM.describeNode', target)).node;
}

async function resolveNode(session: CDPSession, backendNodeId: number): Promise<string> {
  const { object } = await session.send('DOM.resolveNode', { backendNodeId });
  if (!object.objectId) throw new Error('page node no longer resolves');
  return object.objectId;
}

function authorShadowRoot(node: CdpNode): CdpNode | undefined {
  return node.shadowRoots?.find((root) => root.shadowRootType !== 'user-agent');
}

/** An out-of-process frame keeps its document in another session, so nothing in it can be read here. */
function isUnreadableFrame(node: CdpNode): boolean {
  // The root element also reports a frame id: its own.
  return Boolean(node.frameId) && !node.contentDocument && node.localName !== 'html';
}

/** An icon or a word inside a clickable block says less than the block Neo actually targeted. */
function preferTargetLabel(
  hit: BrowserSubmitClickProbeOutcome,
  target: BrowserSubmitClickProbeOutcome,
): BrowserSubmitClickProbeOutcome {
  return target.status === 'known' && target.controlLabel ? target : hit;
}

function hitNoControl(outcome: BrowserSubmitClickProbeOutcome): boolean {
  return outcome.status === 'known' && outcome.controlKind === 'other';
}

async function inspectNode(
  session: CDPSession,
  objectId: string,
  input: BrowserActivationInput,
): Promise<BrowserSubmitClickProbeOutcome> {
  const { result, exceptionDetails } = await session.send('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: `function(input) { return (${inspectSubmitControl.toString()})(this, input); }`,
    arguments: [{ value: input }],
    returnByValue: true,
  });
  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  }
  return result.value as BrowserSubmitClickProbeResult;
}

async function withPageSession<T>(page: Page, run: (session: CDPSession) => Promise<T>): Promise<T> {
  const session = await page.context().newCDPSession(page);
  try {
    // Detaching also ends the calls a stuck page never answers.
    return await withTimeout(run(session), BROWSER_TIMEOUTS.APPROVAL_SUBMIT_PROBE);
  } finally {
    await session.detach().catch((error) => logger.warn('Submit probe session did not detach', { cause: unreadable(error).cause }));
  }
}

/**
 * The browser's own hit test already walks shadow roots (open and closed) and in-process frames,
 * including scaled or scrolled ones, so the element inspected is the one the mouse event reaches.
 */
async function inspectClickPoint(
  page: Page,
  point: { x: number; y: number },
  targetBackendNodeId?: number,
): Promise<BrowserSubmitClickProbeOutcome> {
  return withPageSession(page, async (session) => {
    const { cssVisualViewport } = await session.send('Page.getLayoutMetrics');
    const { backendNodeId } = await session.send('DOM.getNodeForLocation', {
      x: Math.floor(point.x + cssVisualViewport.pageX),
      y: Math.floor(point.y + cssVisualViewport.pageY),
    });
    const node = await describeNode(session, { backendNodeId });
    if (isUnreadableFrame(node)) {
      return { status: 'unknown', cause: 'click lands inside a frame that cannot be read' };
    }
    const hit = await resolveNode(session, backendNodeId);
    // Slotted text reports its host as the hit, while the click also reaches the slot's own ancestors.
    const root = authorShadowRoot(node);
    const slot = root && (await session.send('Runtime.callFunctionOn', {
      objectId: hit,
      functionDeclaration: `function(root) {
        const hasText = Array.from(this.childNodes).some((node) => node.nodeType === 3 && node.data.trim());
        return hasText ? root.querySelector('slot:not([name]), slot[name=""]') : null;
      }`,
      arguments: [{ objectId: await resolveNode(session, root.backendNodeId) }],
    })).result.objectId;
    const outcome = await inspectNode(session, slot ?? hit, 'click');
    return targetBackendNodeId !== undefined && hitNoControl(outcome)
      ? preferTargetLabel(outcome, await inspectNode(session, await resolveNode(session, targetBackendNodeId), 'click'))
      : outcome;
  });
}

async function inspectFocusedElement(
  page: Page,
  key: BrowserActivationKey,
): Promise<BrowserSubmitClickProbeOutcome> {
  return withPageSession(page, async (session) => {
    // A form or image named "activeElement" hides the document's own property, so read the prototype's.
    const activeElementOf = async (objectId: string | undefined): Promise<string | undefined> =>
      objectId && (await session.send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: `function() {
          return Reflect.get((this instanceof ShadowRoot ? ShadowRoot : Document).prototype, 'activeElement', this);
        }`,
      })).result.objectId;
    let focused = await activeElementOf((await session.send('Runtime.evaluate', { expression: 'document' })).result.objectId);
    if (!focused) throw new Error('page has no focused element');
    for (;;) {
      const node = await describeNode(session, { objectId: focused });
      if (isUnreadableFrame(node)) throw new Error('focus is inside a frame that cannot be read');
      const scope = node.contentDocument ?? authorShadowRoot(node);
      const inner = scope && await activeElementOf(await resolveNode(session, scope.backendNodeId));
      if (!inner) break;
      focused = inner;
    }
    return inspectNode(session, focused, key);
  });
}

async function probeSelector(page: Page, selector: string): Promise<BrowserSubmitClickProbeOutcome> {
  const element = await page.$(selector) as ElementHandle<Element> | null;
  if (!element) return { status: 'unknown', cause: 'click target did not resolve to a live element' };
  try {
    const own = await element.evaluate(inspectSubmitControl, 'click' as const);
    // The click reaches this element or something inside it, so a submit button stays one.
    if (own.isSubmit) return own;
    const spot = await element.evaluate(locateClickPoint);
    // boundingBox() is relative to the page even when the selector points into a frame.
    const box = spot && await element.boundingBox();
    if (spot && box) {
      const hit = await inspectClickPoint(page, { x: box.x + (box.width * spot.x), y: box.y + (box.height * spot.y) })
        .catch(unreadable);
      if (hit.status === 'unknown') return { ...hit, snapshotLabels: knownLabels(own.visibleText, own.ariaLabel) };
      return hitNoControl(hit) ? preferTargetLabel(hit, own) : hit;
    }
    // Covered or not rendered yet: Playwright waits until the element itself can take the click.
    return own.controlKind === 'other' && !own.controlLabel
      ? { status: 'unknown', cause: 'click target is covered or not visible' }
      : own;
  } finally {
    await element.dispose().catch((error) => logger.warn('Submit probe element was not released', { cause: unreadable(error).cause }));
  }
}

async function probeTargetRef(
  args: Record<string, unknown>,
  tabId: string | undefined,
  { getTab, targetRefs }: SubmitProbeContext,
): Promise<BrowserSubmitClickProbeOutcome> {
  const { targetRef, bounds } = await targetRefs.resolveBounds(args.targetRef, getTab, tabId);
  const outcome = await inspectClickPoint(getTab(targetRef.tabId).page, {
    x: bounds.x + (bounds.width / 2),
    y: bounds.y + (bounds.height / 2),
  }, targetRef.backendNodeId).catch(unreadable);
  return outcome.status === 'known' ? outcome : {
    ...outcome,
    snapshotLabels: knownLabels(targetRef.name, targetRef.textHint),
  };
}

function knownLabels(...labels: Array<string | null | undefined>): string[] {
  return labels.filter((label): label is string => Boolean(label));
}

function unreadable(error: unknown): BrowserSubmitClickProbeUnknown {
  return { status: 'unknown', cause: error instanceof Error ? error.message : String(error) };
}

/** Reads the live control that a click, or Enter/Space on the focused element, would activate. */
export async function probeBrowserSubmitAction(
  args: Record<string, unknown>,
  context: SubmitProbeContext,
): Promise<BrowserSubmitClickProbeOutcome> {
  try {
    const tabId = typeof args.tabId === 'string' ? args.tabId : undefined;
    if (args.action === 'press_key') {
      const key = browserActivationKey(args.key);
      if (!key) return { status: 'unknown', cause: 'key does not activate a control' };
      const { page } = context.getTab(tabId);
      return await inspectFocusedElement(page, key)
        .catch((error) => ({ ...unreadable(error), focusUnreadable: true }));
    }
    // click_text goes by its text alone, whatever else the call carries.
    const byText = args.action === 'click_text';
    if (args.targetRef && !byText) return await probeTargetRef(args, tabId, context);
    const { page } = context.getTab(tabId);
    if (typeof args.selector === 'string' && args.selector && !byText) return await probeSelector(page, args.selector);
    if (typeof args.text === 'string' && args.text) return await probeSelector(page, `text=${args.text}`);
    return { status: 'unknown', cause: 'click args have no selector, targetRef, or text' };
  } catch (error) {
    return unreadable(error);
  }
}
