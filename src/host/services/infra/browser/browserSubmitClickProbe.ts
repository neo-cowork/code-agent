import type { ElementHandle, Page } from 'playwright';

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
  controlKind?: BrowserClickControlKind;
  isNonSubmittingControl?: boolean;
}

interface BrowserSubmitClickProbeUnknown {
  status: 'unknown';
  cause: string;
}

export type BrowserSubmitClickProbeOutcome =
  | BrowserSubmitClickProbeResult
  | BrowserSubmitClickProbeUnknown;

export type BrowserSubmitClickTarget =
  | { selector: string }
  | { text: string }
  | { point: { x: number; y: number } };

function inspectSubmitControl(element: Element): BrowserSubmitClickProbeResult {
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

  const normalize = (value: string | null | undefined): string | undefined => {
    const cleaned = value?.replace(/\s+/g, ' ').trim();
    return cleaned ? cleaned : undefined;
  };

  const pageHost = (window.location.protocol === 'http:' || window.location.protocol === 'https:')
    ? (window.location.host || null)
    : null;

  const isDisclosingOrSearch = (el: Element, form?: HTMLFormElement | null): boolean => {
    if (el.hasAttribute('aria-expanded')) return true;
    const hasPopup = el.getAttribute('aria-haspopup')?.trim().toLowerCase();
    if (hasPopup && hasPopup !== 'false') return true;
    if (el.closest('search, [role="search"]')) return true;
    if (form?.querySelector('input[type="search"]')
      && !form.querySelector('input:not([type="hidden"]):not([type="search"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="image"]), textarea, select')) {
      return true;
    }
    return false;
  };

  const readButtonText = (el: Element): string | undefined => {
    if (el instanceof HTMLInputElement) {
      const inputType = el.type.toLowerCase();
      return normalize(inputType === 'image' ? el.getAttribute('alt') : el.value);
    }
    return normalize(el instanceof HTMLElement ? el.innerText : el.textContent);
  };

  const control = element.closest('button, input');
  let submitter: HTMLButtonElement | HTMLInputElement | null = null;
  if (control instanceof HTMLButtonElement || control instanceof HTMLInputElement) {
    submitter = control;
  }
  const isButton = submitter instanceof HTMLButtonElement;
  const isInput = submitter instanceof HTMLInputElement;
  const inputType = submitter?.type.toLowerCase() || '';
  const isSubmitControl = isButton
    ? inputType === 'submit'
    : isInput && (inputType === 'submit' || inputType === 'image');
  const form = submitter?.form;
  if (isSubmitControl && submitter && form) {
    const method = (
      submitter.hasAttribute('formmethod') ? submitter.formMethod : form.method
    ).toUpperCase() || 'GET';
    const action = submitter.hasAttribute('formaction') ? submitter.formAction : form.action;
    const actionUrl = new URL(action || document.URL, document.baseURI);
    const ariaLabel = normalize(submitter.getAttribute('aria-label'));
    const visibleText = readButtonText(submitter);
    const role = submitter.getAttribute('role')?.trim().toLowerCase() || '';
    return {
      status: 'known',
      isSubmit: true,
      method,
      actionCrossOrigin: actionUrl.origin !== window.location.origin,
      targetHost: actionUrl.host || null,
      pageHost,
      controlLabel: ariaLabel || visibleText,
      visibleText,
      ariaLabel,
      controlKind: 'native_submit',
      isNonSubmittingControl: EXCLUDED_ROLES.has(role) || isDisclosingOrSearch(submitter, form),
    };
  }

  const interactive = element.closest(
    'button, input, a, select, textarea, label, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="searchbox"], [role="combobox"], [role="textbox"], [role="spinbutton"], [role="slider"], [role="option"], [role="treeitem"]',
  );

  if (interactive) {
    if (interactive instanceof HTMLLabelElement) {
      const labeledControl = interactive.control;
      if (
        labeledControl instanceof HTMLSelectElement
        || labeledControl instanceof HTMLTextAreaElement
        || (labeledControl instanceof HTMLInputElement && !BUTTON_INPUT_TYPES.has(labeledControl.type.toLowerCase()))
      ) {
        return {
          status: 'known',
          isSubmit: false,
          method: null,
          actionCrossOrigin: false,
          targetHost: null,
          pageHost,
          controlKind: 'excluded',
          isNonSubmittingControl: true,
        };
      }
    } else {
      const role = interactive.getAttribute('role')?.trim().toLowerCase() || '';
      if (
        EXCLUDED_ROLES.has(role)
        || interactive instanceof HTMLSelectElement
        || interactive instanceof HTMLTextAreaElement
      ) {
        return {
          status: 'known',
          isSubmit: false,
          method: null,
          actionCrossOrigin: false,
          targetHost: null,
          pageHost,
          controlKind: 'excluded',
          isNonSubmittingControl: true,
        };
      }

      if (interactive instanceof HTMLInputElement) {
        const type = interactive.type.toLowerCase() || 'text';
        if (!BUTTON_INPUT_TYPES.has(type)) {
          return {
            status: 'known',
            isSubmit: false,
            method: null,
            actionCrossOrigin: false,
            targetHost: null,
            pageHost,
            controlKind: 'excluded',
            isNonSubmittingControl: true,
          };
        }
        const ariaLabel = normalize(interactive.getAttribute('aria-label'));
        const visibleText = readButtonText(interactive);
        return {
          status: 'known',
          isSubmit: false,
          method: null,
          actionCrossOrigin: false,
          targetHost: null,
          pageHost,
          controlLabel: ariaLabel || visibleText,
          visibleText,
          ariaLabel,
          controlKind: 'script_button',
          isNonSubmittingControl: isDisclosingOrSearch(interactive),
        };
      }

      if (interactive instanceof HTMLAnchorElement || role === 'link') {
        const ariaLabel = normalize(interactive.getAttribute('aria-label'));
        const visibleText = readButtonText(interactive);
        const rawHref = interactive instanceof HTMLAnchorElement
          ? (interactive.getAttribute('href')?.trim() ?? '')
          : '';
        const isNavigatingLink = role !== 'button' && (
          role === 'link'
          || (rawHref.length > 0 && !rawHref.startsWith('#') && !/^javascript:/i.test(rawHref))
        );
        if (isNavigatingLink) {
          return {
            status: 'known',
            isSubmit: false,
            method: null,
            actionCrossOrigin: false,
            targetHost: null,
            pageHost,
            controlLabel: ariaLabel || visibleText,
            visibleText,
            ariaLabel,
            controlKind: 'link',
            isNonSubmittingControl: true,
          };
        }
        return {
          status: 'known',
          isSubmit: false,
          method: null,
          actionCrossOrigin: false,
          targetHost: null,
          pageHost,
          controlLabel: ariaLabel || visibleText,
          visibleText,
          ariaLabel,
          controlKind: 'script_button',
          isNonSubmittingControl: isDisclosingOrSearch(interactive),
        };
      }

      if (interactive instanceof HTMLButtonElement || role === 'button') {
        const ariaLabel = normalize(interactive.getAttribute('aria-label'));
        const visibleText = readButtonText(interactive);
        return {
          status: 'known',
          isSubmit: false,
          method: null,
          actionCrossOrigin: false,
          targetHost: null,
          pageHost,
          controlLabel: ariaLabel || visibleText,
          visibleText,
          ariaLabel,
          controlKind: 'script_button',
          isNonSubmittingControl: isDisclosingOrSearch(interactive),
        };
      }
    }
  }

  const tag = element.tagName.toLowerCase();
  const isContainer = STRUCTURAL_TAGS.has(tag)
    || Boolean(element.querySelector('button, input, a, select, textarea, [role="button"], [role="link"], [role="tab"]'));
  const rawVisible = isContainer ? undefined : readButtonText(element);
  const rawAria = isContainer ? undefined : normalize(element.getAttribute('aria-label'));
  const visibleText = rawVisible && rawVisible.length <= MAX_FALLBACK_TEXT_LENGTH ? rawVisible : undefined;
  const ariaLabel = rawAria && rawAria.length <= MAX_FALLBACK_TEXT_LENGTH ? rawAria : undefined;
  return {
    status: 'known',
    isSubmit: false,
    method: null,
    actionCrossOrigin: false,
    targetHost: null,
    pageHost,
    controlLabel: ariaLabel || visibleText,
    visibleText,
    ariaLabel,
    controlKind: 'other',
    isNonSubmittingControl: isDisclosingOrSearch(element),
  };
}

async function resolveTargetHandle(
  page: Page,
  target: BrowserSubmitClickTarget,
): Promise<ElementHandle<Element> | null> {
  if ('selector' in target) return await page.$(target.selector);
  if ('text' in target) return await page.$(`text=${target.text}`);

  const handle = await page.evaluateHandle(
    ({ x, y }) => document.elementFromPoint(x, y),
    target.point,
  );
  const element = handle.asElement() as ElementHandle<Element> | null;
  if (!element) await handle.dispose();
  return element;
}

export async function probeBrowserSubmitClick(
  page: Page,
  target: BrowserSubmitClickTarget,
): Promise<BrowserSubmitClickProbeOutcome> {
  let element: ElementHandle<Element> | null = null;
  try {
    element = await resolveTargetHandle(page, target);
    if (!element) {
      return { status: 'unknown', cause: 'click target did not resolve to a live element' };
    }
    return await element.evaluate(inspectSubmitControl);
  } catch (error) {
    return {
      status: 'unknown',
      cause: error instanceof Error ? error.message : String(error),
    };
  } finally {
    await element?.dispose().catch(() => undefined);
  }
}
