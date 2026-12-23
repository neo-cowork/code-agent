// @vitest-environment jsdom
import React, { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatInput } from '../../../src/renderer/components/features/chat/ChatInput';
import { useBundledCapabilityStore } from '../../../src/renderer/stores/bundledCapabilityStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { zh } from '../../../src/renderer/i18n/zh';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const invoke = vi.fn(async (domain: string, action: string, payload: object) => ({
  success: true,
  data: domain === IPC_DOMAINS.QUEUED_INPUT && action === 'enqueue'
    ? { ...payload, status: 'queued' }
    : action === 'getTree' ? undefined : [],
}));

let sentAt = 0;

beforeEach(() => {
  // Each test starts outside the preceding composer's window.
  sentAt += 2000;
  invoke.mockClear();
  vi.stubGlobal('codeAgentDomainAPI', { invoke });
  useAppStore.setState({ settingsLoaded: true });
  useBundledCapabilityStore.setState({
    installed: { 'builtin.voice-input': false, 'builtin.voice-live': false },
    loaded: true,
  });
  useSessionStore.setState({ currentSessionId: 'double-click', messages: [] });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.setState({ currentSessionId: null, messages: [] });
});

function click(target: Element, offset = 0, detail = 1, clientX = 800) {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, detail, clientX, clientY: 640 });
  Object.defineProperty(event, 'timeStamp', { value: sentAt + offset });
  return fireEvent(target, event);
}

function draft() {
  const editor = screen.getByTestId('chat-composer-textarea');
  editor.textContent = 'Weekly update';
  fireEvent.input(editor);
}

function start({ remount = false, stopping = false, running = false, detail = 1 } = {}) {
  const onStop = vi.fn();
  const onSend = vi.fn(async () => true);
  function Composer() {
    const [processing, setProcessing] = useState(running);
    return <ChatInput
      key={remount && processing ? 'chat' : 'initial'}
      isProcessing={processing}
      isStopping={processing && stopping}
      onSend={() => {
        setProcessing(true);
        return onSend();
      }}
      onStop={onStop}
    />;
  }

  const { container } = render(<Composer />);
  draft();
  const send = container.querySelector('button[type="submit"]:enabled svg');
  if (!send) throw new Error('Missing enabled Send icon');
  click(send, 0, detail);
  return { onStop, onSend };
}

it.each([false, true])('protects Send → Stop across action replacement (remount=%s)', async remount => {
  const { onStop, onSend } = start({ remount });
  const stop = await screen.findByTestId('composer-stop-button');
  expect(onSend).toHaveBeenCalledTimes(1);
  click(stop, 175);
  expect(onStop).not.toHaveBeenCalled();
  expect(click(stop, 599, 2)).toBe(false);
  click(stop, 600, 3);
  expect(onStop).toHaveBeenCalledTimes(1);
});

it('allows keyboard Stop inside the window', async () => {
  const { onStop } = start();
  click(await screen.findByTestId('composer-stop-button'), 175, 0);
  expect(onStop).toHaveBeenCalledTimes(1);
});

it('does not arm on keyboard Send', async () => {
  const { onStop } = start({ detail: 0 });
  click(await screen.findByTestId('composer-stop-button'), 175);
  expect(onStop).toHaveBeenCalledTimes(1);
});

it('protects StoppingButton', async () => {
  const { onStop } = start({ stopping: true });
  click(await screen.findByTestId('composer-stop-stopping'), 175);
  expect(onStop).not.toHaveBeenCalled();
});

it('protects DraftingStopButton when another draft appears', async () => {
  const { onStop } = start();
  await screen.findByTestId('composer-stop-button');
  draft();
  click(screen.getByTestId('composer-stop-while-drafting'), 175);
  expect(onStop).not.toHaveBeenCalled();
});

it('queues a follow-up once and protects Stop after the draft clears', async () => {
  const { onStop, onSend } = start({ running: true });
  click(await screen.findByTestId('composer-stop-button'), 175);
  await waitFor(() => expect(invoke.mock.calls.filter(([, action]) => action === 'enqueue')).toEqual([
    [IPC_DOMAINS.QUEUED_INPUT, 'enqueue', expect.objectContaining({
      sessionId: 'double-click',
      envelope: expect.objectContaining({ content: 'Weekly update' }),
    })],
  ]));
  expect(onSend).not.toHaveBeenCalled();
  expect(onStop).not.toHaveBeenCalled();
});

const panel = zh.settings.model.models.switcherPanel;
it.each([
  ['usage', [zh.taskStatusPanels.contextHealth.usageAriaLabel]],
  ['model', [panel.triggerAria, panel.configureModel]],
] as const)('blocks only the original Send position over %s after remount', async (_, names) => {
  start({ remount: true });
  await screen.findByTestId('composer-stop-button');
  const control = screen.getByRole('button', { name: label => names.some(name => name === label) });
  expect(click(control, 450)).toBe(false);
  expect(control.getAttribute('aria-expanded')).toBe('false');
  expect(click(control, 460, 1, 700)).toBe(true);
});
