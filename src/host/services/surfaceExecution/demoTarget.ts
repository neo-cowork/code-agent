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
  const label = field ? Array.from(el.labels ?? [], node => node.innerText).join(' ') : '';
  const aria = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/)
    .map(id => document.getElementById(id)?.innerText).join(' ').trim();
  const names = [el.getAttribute('aria-label'), aria, label, el.getAttribute('placeholder'),
    el.getAttribute('name'), el.title, el.id];
  if (input?.type === 'password' || input?.type === 'file' ||
      /current-password|new-password|one-time-code/i.test(el.getAttribute('autocomplete') ?? '') ||
      /密码|验证码|password|passcode|otp|2fa/i.test(names.join(' ')) ||
      (field && (el.form ?? document).querySelector('input[type=password i],input[autocomplete~=one-time-code i]'))) return null;
  const role = el.getAttribute('role') || input?.type || el.localName;
  const text = el.matches('button,a,[role=button],[role=link]') ? el.innerText : '';
  const control: DemoControl = {
    role: role.slice(0, 60),
    name: (names.find(n => n?.trim()) || text).trim().slice(0, 160),
    region: el.closest('header,main,nav,aside,footer,form,dialog')?.localName ?? '',
  };
  const index = field ? Array.from(document.querySelectorAll('input,textarea,select')).indexOf(el) : -1;
  if (!query.point && !field && !el.matches('button,a,[role=button]')) return null;
  if (query.readIndex !== undefined && (!field || index !== query.readIndex)) return null;
  return { control, index, value: field && query.readIndex !== undefined ? el.value : undefined };
}
