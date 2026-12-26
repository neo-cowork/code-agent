// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { UserBrowserLinkService } from '../../../../src/host/services/surfaceExecution/UserBrowserLinkService';
import type { ManagedBrowserProviderAdapter } from '../../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter';

const id = 'report';
async function setup(markup: string, onPress?: () => void) {
  document.body.innerHTML = markup;
  const field = (document.querySelector('input') ?? document.body.firstElementChild) as HTMLInputElement;
  field.focus();
  document.elementFromPoint = () => field;
  const context = new EventEmitter();
  let url = 'https://example.org/report';
  const dispatched: string[] = [];
  function delivered(text = '') {
    dispatched.push(service.demo(id, 'state').state);
    if (text) (document.activeElement as HTMLInputElement).value += text;
  }
  const frame = { url: () => url };
  const page = Object.assign(new EventEmitter(), {
    mainFrame: () => frame, title: async () => 'Results',
    context: () => context, url: () => url, isClosed: () => false,
    evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => fn(arg),
    mouse: { click: () => delivered(), wheel: () => undefined },
    keyboard: { insertText: delivered, press: () => { delivered(); onPress?.(); } },
  });
  const browser = {
    noteUserActivity: vi.fn(),
    getActiveTab: () => ({ id: 'page', page }),
    onSessionChanged: () => () => undefined,
    getSessionState: () => ({ viewport: { width: 800, height: 600 } }),
  };
  const adapter = {
    execute: async ({ executeProvider }: { executeProvider: (signal: AbortSignal, b: typeof browser) => Promise<unknown> }) =>
      executeProvider(new AbortController().signal, browser),
  } as unknown as Pick<ManagedBrowserProviderAdapter, 'execute'>;
  const service = new UserBrowserLinkService(new RunRegistry(), {
    endRun: vi.fn(), snapshotConversation: vi.fn(),
  }, adapter);
  const send = (input: unknown) => service.dispatchUserInput({ conversationId: id, workspace: process.cwd(), input });
  await send({ kind: 'wheel', deltaX: 0, deltaY: 1 });
  service.demo(id, 'start');
  return { service, send, dispatched, field, context,
    navigate: () => page.emit('framenavigated', frame),
    changeOrigin: () => { url = 'https://other.example'; } };
}

afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); document.title = ''; });

describe('demo through dispatchUserInput', () => {
  it.each([
    '<input type="password">', '<input autocomplete="one-time-code">',
    '<input aria-label="验证码">', '<canvas></canvas>', '<iframe></iframe>',
  ])('pauses before dispatch for %s', async markup => {
    const { service, send, dispatched } = await setup(markup);
    await send({ kind: 'click', x: 4, y: 6 });
    expect(dispatched).toEqual(['paused']);
    expect(service.demo(id, 'state').reason).toBe('sensitive-input');
    await send({ kind: 'insertText', text: 'secret' });
    expect(service.demo(id, 'finish').steps).toEqual([]);
  });

  it.each([
    ['autocomplete="username"', ''],
    ['aria-label="账户"', '登录'],
    ['aria-label="帳戶"', ''],
    ['aria-label="Member ID"', 'Sign in'],
    ['aria-label="Member ID"', '<div>Sign in</div>'],
    ['aria-label="Reference"', '<p>Sign <span>in</span></p>'],
  ])('never commits an account on Next in username-first login: %s %s', async (attrs, title) => {
    const { service, send, dispatched, field } = await setup(`<input ${attrs}><button>下一步</button>`);
    document.title = 'Acme';
    if (title.startsWith('<')) {
      const form = document.createElement('form');
      form.innerHTML = title;
      const next = document.querySelector('button')!;
      next.textContent = 'Next';
      form.append(field, next);
      document.body.append(form);
      field.focus();
    } else if (title) {
      const heading = document.createElement('h2');
      heading.textContent = title;
      document.body.prepend(heading);
    }
    const click = { kind: 'click', x: 4, y: 6 };
    await send(click);
    await send({ kind: 'insertText', text: 'sample-account' });
    document.elementFromPoint = () => document.querySelector('button');
    await send(click);
    field.type = 'password';
    document.elementFromPoint = () => field;
    await send(click);
    const finish = service.demo(id, 'finish');
    const state = service.demo(id, 'state');
    expect(finish.steps).toEqual([]);
    expect(state.steps).toEqual([]);
    expect(dispatched).toEqual(['paused', 'paused', 'paused', 'paused']);
  });

  it.each([
    ['main', 'main'],
    ['div', 'div'],
    ['section', 'section'],
    ['dialog open', 'dialog'],
    ['div role="dialog"', 'div'],
    ['section role="form"', 'section'],
  ])('checks plain prompts outside the inner form in %s', async (open, close) => {
    document.title = 'Acme';
    const { service, send, dispatched } = await setup(
      `<${open}><div>Sign in</div><form><input aria-label="Member ID"><button type="button">Next</button></form></${close}>`,
    );
    const click = { kind: 'click', x: 4, y: 6 };
    await send(click);
    await send({ kind: 'insertText', text: 'sample-member' });
    document.elementFromPoint = () => document.querySelector('button');
    await send(click);
    document.querySelector('form')!.innerHTML = '<input type="password">';
    const password = document.querySelector('input')!;
    password.focus();
    document.elementFromPoint = () => password;
    await send(click);
    expect.soft(dispatched).toEqual(['paused', 'paused', 'paused', 'paused']);
    expect.soft(service.demo(id, 'finish').steps).toEqual([]);
    expect(service.demo(id, 'state').steps).toEqual([]);
  });

  it('keeps filters in a sibling report panel independent of a plain login prompt', async () => {
    const { service, send } = await setup(
      '<main><section><form><input name="status"></form></section>' +
      '<section><div>Sign in</div><form><input aria-label="Member ID"></form></section></main>',
    );
    const filter = document.querySelector<HTMLInputElement>('[name=status]')!;
    filter.focus();
    await send({ kind: 'insertText', text: 'refunded' });
    expect(service.demo(id, 'finish').steps).toEqual([
      expect.objectContaining({ kind: 'field', name: 'status', value: 'refunded' }),
    ]);
  });

  it('keeps a report filter outside the sign-in form', async () => {
    const { service, send, field } = await setup('<input name="filter" form="report"><form id="report">Filter</form><form><div>Sign in</div></form><dialog open><div>Sign in</div><form></form></dialog>');
    await send({ kind: 'insertText', text: 'refunded' });
    expect(field.value).toBe('refunded');
    expect(service.demo(id, 'finish').steps).toEqual([
      expect.objectContaining({ kind: 'field', name: 'filter', value: 'refunded' }),
    ]);
  });

  it.each(['Tab', 'Enter'])('keeps the previous filter when %s moves focus', async key => {
    const { service, send } = await setup('<input name="status"><input name="note">', () => {
      document.querySelector<HTMLInputElement>('[name=note]')!.focus();
    });
    await send({ kind: 'insertText', text: 'refunded' });
    await send({ kind: 'key', key });
    expect.soft(service.demo(id, 'state').state).toBe('recording');
    await send({ kind: 'insertText', text: 'checked' });
    expect(service.demo(id, 'finish').steps).toEqual([
      expect.objectContaining({ name: 'status', value: 'refunded' }),
      expect.objectContaining({ name: 'note', value: 'checked' }),
    ]);
  });

  it('keeps the filter when Enter submits and blurs the search box', async () => {
    const { service, send } = await setup('<input type="search" name="status">', () => {
      (document.activeElement as HTMLElement).blur();
    });
    await send({ kind: 'insertText', text: 'refunded' });
    await send({ kind: 'key', key: 'Enter' });
    expect.soft(service.demo(id, 'state').state).toBe('recording');
    expect(service.demo(id, 'finish').steps).toEqual([
      expect.objectContaining({ name: 'status', value: 'refunded' }),
    ]);
  });

  it('does not read the destination field when Enter navigates on the same origin', async () => {
    const { service, send, navigate } = await setup('<input name="status">', () => {
      document.body.innerHTML = '<input name="status" value="default">';
      document.querySelector('input')!.focus();
      navigate();
    });
    await send({ kind: 'insertText', text: 'refunded' });
    await send({ kind: 'key', key: 'Enter' });
    expect(service.demo(id, 'finish').steps).toEqual([
      expect.objectContaining({ name: 'status', value: 'refunded' }),
      expect.objectContaining({ kind: 'navigation' }),
    ]);
  });

  it('drops pending typing when Tab lands on a password in another form', async () => {
    const { service, send } = await setup(
      '<form><input name="status"></form><form><input type="password"></form>',
      () => document.querySelector<HTMLInputElement>('[type=password]')!.focus(),
    );
    await send({ kind: 'insertText', text: 'refunded' });
    expect(service.demo(id, 'state').state).toBe('recording');
    await send({ kind: 'key', key: 'Tab' });
    expect(service.demo(id, 'state').reason).toBe('sensitive-input');
    expect(service.demo(id, 'finish').steps).toEqual([]);
  });

  it('drops pending typing on sensitive focus and refuses a changed origin', async () => {
    const { service, send, dispatched, field, changeOrigin } = await setup('<input name="note">');
    await send({ kind: 'insertText', text: 'sample' });
    field.type = 'password';
    await send({ kind: 'key', key: 'a' });
    expect(dispatched).toEqual(['recording', 'paused']);
    changeOrigin();
    expect(service.demo(id, 'resume')).toMatchObject({ state: 'stopped', reason: 'left-page', steps: [] });
  });

  it('merges the final value, clears the card and detaches on discard', async () => {
    const { service, send, context } = await setup('<input name="note">');
    for (const text of ['a', 'b']) await send({ kind: 'insertText', text });
    expect(service.demo(id, 'finish').steps).toEqual([{ kind: 'field', name: 'note', role: 'text', region: '', value: 'ab' }]);
    service.demo(id, 'discard');
    expect(service.demo(id, 'state')).toMatchObject({ state: 'idle', steps: [] });
    expect(context.listenerCount('page')).toBe(0);
  });

  it('stops at ten minutes including time paused', async () => {
    vi.useFakeTimers();
    const { service, send } = await setup('<input name="note">');
    await send({ kind: 'click', x: 4, y: 6 });
    service.demo(id, 'pause');
    vi.advanceTimersByTime(599999);
    expect(service.demo(id, 'state').state).toBe('paused');
    vi.advanceTimersByTime(1);
    expect(service.demo(id, 'resume')).toMatchObject({ state: 'stopped', reason: 'time-limit' });
  });

  it('interrupts on run end', async () => {
    const { service } = await setup('<input>');
    await service.end(id);
    expect(service.demo(id, 'state').reason).toBe('interrupted');
  });
});
