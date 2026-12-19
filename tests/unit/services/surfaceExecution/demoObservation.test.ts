// @vitest-environment jsdom
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { UserBrowserLinkService } from '../../../../src/host/services/surfaceExecution/UserBrowserLinkService';
import type { ManagedBrowserProviderAdapter } from '../../../../src/host/services/surfaceExecution/ManagedBrowserProviderAdapter';

const id = 'report';
async function setup(markup: string) {
  document.body.innerHTML = markup;
  const field = document.body.firstElementChild as HTMLInputElement;
  field.focus();
  document.elementFromPoint = () => field;
  const context = new EventEmitter();
  let url = 'https://example.org/report';
  const dispatched: string[] = [];
  function delivered(text = '') {
    dispatched.push(service.demo(id, 'state').state);
    field.value += text;
  }
  const page = Object.assign(new EventEmitter(), {
    context: () => context, url: () => url, isClosed: () => false,
    evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => fn(arg),
    mouse: { click: () => delivered(), wheel: () => undefined },
    keyboard: { insertText: delivered, press: () => delivered() },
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
  return { service, send, dispatched, field, context, changeOrigin: () => { url = 'https://other.example'; } };
}

afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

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
  ])('never commits an account on Next in username-first login: %s', async (attrs, title) => {
    const { service, send, dispatched, field } = await setup(`<input ${attrs}><button>下一步</button>`);
    if (title) {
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
    expect(service.demo(id, 'finish').steps).toEqual([]);
    expect(dispatched).toEqual(['paused', 'paused', 'paused', 'paused']);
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
