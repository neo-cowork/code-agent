// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { runPreviewFrameUserState } from '../../../src/renderer/utils/previewFrameUserStateDriver';

const checkboxKey = JSON.stringify(['checkbox', 'first', 0]);
const noteKey = (id: string) => JSON.stringify(['note', id, 0]);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function start() {
  const frame = document.body.appendChild(document.createElement('iframe')).contentWindow!;
  const doc = frame.document;
  const send = vi.fn();
  const port = { onmessage: null as ((event: MessageEvent) => void) | null, close: vi.fn() };
  vi.stubGlobal('document', doc);
  vi.stubGlobal('window', frame);
  vi.stubGlobal('Element', Reflect.get(frame, 'Element'));
  vi.stubGlobal('HTMLInputElement', Reflect.get(frame, 'HTMLInputElement'));
  vi.stubGlobal('parent', { postMessage: send });
  vi.stubGlobal('MessageChannel', class { port1 = port; port2 = {}; });
  const listeners = vi.spyOn(frame, 'addEventListener');
  runPreviewFrameUserState('test-nonce', { key: 256, note: 4096 });
  return {
    doc, frame, send,
    edit(target: Element) {
      const listener = listeners.mock.calls.find(([type]) => type === 'input')?.[1] as EventListener;
      listener({ target, isTrusted: true } as unknown as Event);
    },
    restore(state: Record<string, boolean | string>) {
      port.onmessage?.(new MessageEvent('message', { data: { nonce: 'test-nonce', state } }));
    },
  };
}

it.each(['DOMContentLoaded', 'load', 'async'])('connects and restores a checkbox rendered during %s', async (phase) => {
  const { doc, frame, send, restore } = start();
  const render = () => { doc.body.innerHTML = '<input type="checkbox" id="first">'; };
  if (phase === 'DOMContentLoaded') doc.addEventListener(phase, render);
  if (phase === 'load') frame.addEventListener(phase, render);
  doc.dispatchEvent(new Event('DOMContentLoaded'));
  frame.dispatchEvent(new Event('load'));
  if (phase === 'async') await new Promise<void>((resolve) => setTimeout(() => { render(); resolve(); }, 0));

  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  restore({ [checkboxKey]: true });
  expect(doc.querySelector('input')?.checked).toBe(true);
});

it('restores ordinary text inputs and excludes other input types', () => {
  const { doc, edit, restore, send } = start();
  const excludedTypes = ['password', 'search', 'hidden', 'file', 'email', 'url', 'tel', 'number',
    'date', 'datetime-local', 'month', 'week', 'time', 'color', 'range', 'radio', 'button',
    'submit', 'reset', 'image'];
  doc.body.innerHTML = '<input type="text" id="explicit"><input id="implicit">' +
    excludedTypes.map((type) => `<input type="${type}" id="${type}">`).join('');
  doc.dispatchEvent(new Event('DOMContentLoaded'));
  const excluded = excludedTypes.map((type) => doc.querySelector<HTMLInputElement>(`#${type}`)!);
  const defaults = excluded.map((field) => field.value);

  restore(Object.fromEntries(['explicit', 'implicit', ...excludedTypes].map((id) => [noteKey(id), 'saved'])));
  expect(doc.querySelector<HTMLInputElement>('#explicit')?.value).toBe('saved');
  expect(doc.querySelector<HTMLInputElement>('#implicit')?.value).toBe('saved');
  expect(excluded.map((field) => field.value)).toEqual(defaults);

  for (const field of excluded) edit(field);
  expect(send).toHaveBeenCalledTimes(1);
  for (const id of ['explicit', 'implicit']) {
    const field = doc.querySelector<HTMLInputElement>(`#${id}`)!;
    field.value = 'edited';
    edit(field);
    expect(send).toHaveBeenLastCalledWith({
      type: 'neo-artifact-state-edit', nonce: 'test-nonce', edits: { [noteKey(id)]: 'edited' },
    }, '*');
  }
});

it('restores later controls once per element', async () => {
  const { doc, restore } = start();
  doc.body.innerHTML = '<textarea id="initial"></textarea>';
  doc.dispatchEvent(new Event('DOMContentLoaded'));
  restore({ [noteKey('initial')]: 'initial note', [noteKey('later')]: 'later note' });
  const initial = doc.querySelector('textarea')!;
  expect(initial.value).toBe('initial note');
  initial.value = 'changed after hydration';
  doc.body.insertAdjacentHTML('beforeend', '<textarea id="later"></textarea>');
  const later = doc.querySelector<HTMLTextAreaElement>('#later')!;
  await vi.waitFor(() => expect(later.value).toBe('later note'));
  expect(initial.value).toBe('changed after hydration');
});

it('keeps an edit made before the saved state arrives, including after replacing the field', async () => {
  const { doc, edit, restore } = start();
  doc.body.innerHTML = '<textarea id="note"></textarea>';
  doc.dispatchEvent(new Event('DOMContentLoaded'));
  const note = doc.querySelector('textarea')!;
  note.value = 'current edit';
  edit(note);
  restore({ [noteKey('note')]: 'old value' });
  expect(note.value).toBe('current edit');

  const replacement = note.cloneNode() as HTMLTextAreaElement;
  replacement.value = 'rendered value';
  note.replaceWith(replacement);
  await Promise.resolve();
  expect(replacement.value).toBe('rendered value');
});

it.each([false, true])('handles a late checkbox id after state arrives (edited: %s)', async (edited) => {
  const { doc, send, restore, edit } = start();
  const field = doc.createElement('input');
  field.type = 'checkbox';
  field.checked = edited;
  doc.body.append(field);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  restore({ [checkboxKey]: true });
  if (edited) {
    field.checked = false;
    edit(field);
  }
  expect(field.checked).toBe(false);

  field.id = 'first';
  await Promise.resolve();
  expect(doc.activeElement).toBe(doc.body);
  expect(field.checked).toBe(!edited);

  field.checked = false;
  field.name = 'later';
  await Promise.resolve();
  expect(field.checked).toBe(false);
});

it('connects when an existing hidden field becomes eligible', async () => {
  const { doc, send, restore } = start();
  const field = doc.createElement('input');
  field.type = 'hidden';
  field.id = 'first';
  doc.body.append(field);
  await Promise.resolve();
  expect(send).not.toHaveBeenCalled();
  field.type = 'checkbox';
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  restore({ [checkboxKey]: true });
  expect(field.checked).toBe(true);
});
