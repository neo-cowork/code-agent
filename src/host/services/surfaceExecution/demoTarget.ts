import type { DemoControl } from '../../../shared/contract/demoObservation';

// Serialized by Playwright. Never pass keys or text into this probe. Only read
// a value on the second pass, after checking the same field again.
export function probeDemoTarget(query: { point?: [number, number]; readIndex?: number; match?: DemoControl }): {
  control: DemoControl; index: number; value?: string; count?: number; element?: HTMLElement;
} | null {
  if (query.match) {
    const { role, name, region } = query.match;
    const all: { element: HTMLElement; region: string }[] = [];
    for (const element of Array.from(document.querySelectorAll<HTMLElement>('input,textarea,select,button,a,[role]'))) {
      if (!element.getClientRects().length || getComputedStyle(element).visibility !== 'visible') continue;
      const result = inspect(element);
      if (result?.control.role === role && result.control.name === name) {
        all.push({ element, region: result.control.region });
      }
    }
    const local = all.filter(item => item.region === region);
    const matches = local.length ? local : all;
    return { control: query.match, index: -1, count: matches.length,
      element: matches.length === 1 ? matches[0].element : undefined };
  }
  return inspect(query.point ? document.elementFromPoint(...query.point) : document.activeElement);

  function inspect(hit: Element | null) {
    if (!hit || hit.closest('canvas,iframe,object,embed') || hit.shadowRoot) return null;
    const el = hit.closest('label')?.control ??
      hit.closest('input,textarea,select,button,a,[role],[contenteditable]') ?? hit;
    if (!(el instanceof HTMLElement) || el.isContentEditable || el.shadowRoot ||
        el.localName.includes('-')) return null;
    const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement;
    const input = el instanceof HTMLInputElement ? el : null;
    const label = field ? Array.from(el.labels ?? [], node => {
      // A wrapping label also contains every option and possibly textarea defaults.
      const copy = node.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('input,textarea,select,script,style').forEach(child => child.remove());
      return copy.textContent?.trim();
    }).join(' ') : '';
    const aria = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/)
      .map(id => document.getElementById(id)?.innerText).join(' ').trim();
    const names = [el.getAttribute('aria-label'), aria, label, el.getAttribute('placeholder'),
      el.title, el.getAttribute('name')];
    // Identifier-first sign-in can commit a username on Next before a
    // password control exists. Treat the identifier itself as sensitive.
    const login = /登[录錄入]|(?:sign|log)[\s-]*in/i;
    // A prompt need not be a heading. Inspect only the container's static text,
    // never the values, editable contents or options of its controls.
    function hasLoginPrompt(scope: Element | null) {
      if (!scope) return false;
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      let prefix = '';
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement?.closest('script,style,textarea,select,option,[contenteditable]')) continue;
        const text = prefix + (node.textContent ?? '').replace(/\s+/g, ' ');
        if (login.test(text)) return true;
        prefix = text.slice(-8);
      }
      return false;
    }
    // A form can own the input while a surrounding dialog supplies the prompt.
    // Check both, including ARIA containers, without scanning unrelated panels.
    function hasLoginContext(control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) {
      if (hasLoginPrompt(control.form)) return true;
      const containers = '[role=form],dialog,[role=dialog],[role=alertdialog]';
      let scope = control.closest(containers);
      while (scope) {
        if (hasLoginPrompt(scope)) return true;
        scope = scope.parentElement?.closest(containers) ?? null;
      }
      // A plain page may put the prompt beside the form or one of its
      // wrappers. Follow the control's branch, excluding other input groups.
      const separate = 'form,[role=form],dialog,[role=dialog],[role=alertdialog],input,textarea,select,nav,[role=navigation]';
      let branch: Element = control;
      while (branch.parentElement && branch !== document.body) {
        const parent = branch.parentElement;
        for (const sibling of Array.from(parent.childNodes)) {
          if (sibling === branch) continue;
          if (sibling.nodeType === Node.TEXT_NODE && login.test(sibling.textContent ?? '')) return true;
          if (!(sibling instanceof HTMLElement) || sibling.matches(separate) ||
              sibling.querySelector(separate) || sibling.matches('a,button,script,style,[contenteditable]')) continue;
          if (hasLoginPrompt(sibling)) return true;
        }
        if (parent.matches('dialog,[role=dialog],[role=alertdialog]')) break;
        branch = parent;
      }
      return false;
    }
    const evidence = [...names, el.id].join(' ');
    const identifier = field && (
      input?.type === 'email' || login.test(evidence) ||
      /用[户戶]名|[账帐帳][号號户戶]|郵箱|邮箱|手机|手機|user[-_ ]?(name|id)|account|e-?mail/i.test(evidence) ||
      login.test(document.title) ||
      hasLoginContext(el) ||
      Array.from(document.querySelectorAll('h1,h2,h3,[role=heading]')).some(heading =>
        login.test(heading.textContent ?? ''))
    );
    if (identifier || input?.type === 'password' || input?.type === 'file' ||
        /username|email|current-password|new-password|one-time-code|cc-number|cc-csc/i.test(el.getAttribute('autocomplete') ?? '') ||
        /密[码碼]|验[证證]码|驗證碼|password|passcode|otp|2fa/i.test(evidence) ||
        (field && (el.form ?? document).querySelector('input[type=password i],input[autocomplete~=one-time-code i]'))) return null;
    const role = el.getAttribute('role') || input?.type || el.localName;
    const text = el.matches('button,a,[role=button],[role=link]') ? el.innerText : '';
    const control: DemoControl = {
      role: role.slice(0, 60),
      name: (aria || el.getAttribute('aria-label') || text || names.find(n => n?.trim()) || '').trim().slice(0, 160),
      region: el.closest('header,main,nav,aside,footer,form,dialog')?.localName ?? '',
    };
    const index = field ? Array.from(document.querySelectorAll('input,textarea,select')).indexOf(el) : -1;
    // After blur the browser reports body as active. Only accept this on
    // readback, never as the target of a new keyboard input.
    const blurred = query.readIndex !== undefined && el === document.body;
    if (!query.match && !query.point && !field && !blurred && !el.matches('button,a,[role=button]')) return null;
    // A different, classified control is a focus change. Never read its value.
    if (!field || query.readIndex !== index) return { control, index };
    const value = el instanceof HTMLSelectElement ? el.selectedOptions[0]?.text ?? '' : el.value;
    return { control, index, value };
  }
}
