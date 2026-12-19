import type { DemoControl } from '../../../shared/contract/demoObservation';

// Serialized by Playwright. Never pass keys or text into this probe. Only read
// a value on the second pass, after checking the same field again.
export function probeDemoTarget(query: { point?: [number, number]; readIndex?: number }) {
  const hit = query.point ? document.elementFromPoint(...query.point) : document.activeElement;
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
  const identifier = field && (
    input?.type === 'email' ||
    /用户名|账号|帐号|登录名|邮箱|手机号|user[-_ ]?name|login|account|e-?mail/i.test([...names, el.id].join(' '))
  );
  if (identifier || input?.type === 'password' || input?.type === 'file' ||
      /username|email|current-password|new-password|one-time-code|cc-number|cc-csc/i.test(el.getAttribute('autocomplete') ?? '') ||
      /密码|验证码|password|passcode|otp|2fa/i.test([...names, el.id].join(' ')) ||
      (field && (el.form ?? document).querySelector('input[type=password i],input[autocomplete~=one-time-code i]'))) return null;
  const role = el.getAttribute('role') || input?.type || el.localName;
  const text = el.matches('button,a,[role=button],[role=link]') ? el.innerText : '';
  const control: DemoControl = {
    role: role.slice(0, 60),
    name: (aria || el.getAttribute('aria-label') || text || names.find(n => n?.trim()) || '').trim().slice(0, 160),
    region: el.closest('header,main,nav,aside,footer,form,dialog')?.localName ?? '',
  };
  const index = field ? Array.from(document.querySelectorAll('input,textarea,select')).indexOf(el) : -1;
  if (!query.point && !field && !el.matches('button,a,[role=button]')) return null;
  if (query.readIndex !== undefined && (!field || index !== query.readIndex)) return null;
  if (query.readIndex === undefined || !field) return { control, index };
  const value = el instanceof HTMLSelectElement ? el.selectedOptions[0]?.text ?? '' : el.value;
  return { control, index, value };
}
