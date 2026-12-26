// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createHttpCodeAgentAPI } from '../../../src/renderer/api/httpTransport';
import { ProjectTrustConfirmCard } from '../../../src/renderer/components/features/chat/ProjectTrustConfirmCard';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { languages } from '../../../src/renderer/i18n';
import ipcService from '../../../src/renderer/services/ipcService';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useMessageActionStore } from '../../../src/renderer/stores/messageActionStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import type { Message } from '../../../src/shared/contract';

const copy = languages.en.turnCard.projectTrustConfirm;
const sessionId = 'weekly';
const clientMessageId = 'original-id';
const prompt = 'Summarize the weekly report';
const messages: Message[] = [
  { id: clientMessageId, role: 'user', content: prompt, timestamp: 1 },
  { id: 'rejected', role: 'assistant', content: 'Confirm folder', timestamp: 2,
    metadata: { retryPrompt: prompt, retryClientMessageId: clientMessageId,
      retrySessionId: sessionId, sendFailureCode: 'PROJECT_SOURCE_TRUST' } },
];
const node = projectTurns(messages, sessionId, false).turns.flatMap(turn => turn.nodes)
  .find(item => item.messageId === 'rejected')!;
const confirmPath = '/api/project/confirm-source-trust';
const requests: { method?: string; path: string; body: unknown }[] = [];
const confirmRequest = { method: 'POST', path: confirmPath, body: { sessionId } };
const success = () => Response.json({ confirmed: true, sources: 1 });
let confirmResponse: () => Response;
const button = () => screen.getByRole<HTMLButtonElement>('button', { name: copy.button });

beforeEach(() => {
  requests.length = 0;
  confirmResponse = success;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    requests.push({ method: init.method, path, body: JSON.parse(String(init.body)) });
    if (path === confirmPath) return confirmResponse();
    return new Response(null, { status: 204 });
  });
  window.codeAgentAPI = createHttpCodeAgentAPI('http://localhost:8180');
  useAppStore.setState({ language: 'en' });
  useSessionStore.setState({ currentSessionId: sessionId, messages });
  useMessageActionStore.getState().register(async (content, context) => {
    const envelope = {
      content, sessionId: useSessionStore.getState().currentSessionId ?? undefined, clientMessageId: context?.clientMessageId,
    };
    await ipcService.invoke('agent:send-message', envelope);
  }, () => useSessionStore.getState().messages);
  render(<ProjectTrustConfirmCard node={node} sessionId={sessionId} />);
});

afterEach(() => {
  cleanup();
  useMessageActionStore.getState().unregister();
  delete window.codeAgentAPI;
  vi.unstubAllGlobals();
});

describe('project trust confirmation over HTTP', () => {
  it('resends only after confirming, keeping the original message ID', async () => {
    fireEvent.click(button());
    await waitFor(() => expect(requests).toEqual([
      confirmRequest,
      { method: 'POST', path: '/api/run', body: expect.objectContaining({ sessionId, prompt, clientMessageId }) },
    ]));
    expect(screen.queryByTestId('project-trust-confirm')).toBeNull();
  });

  it.each([
    ['unknown rejection', () => Response.json({ confirmed: false, reason: 'unknown' }),
      "Neo declined to confirm this folder, and this version of the page can't show why. Refresh the page and click again."],
    ['rejection without a reason', () => Response.json({ confirmed: false }),
      "Neo declined to confirm this folder, and this version of the page can't show why. Refresh the page and click again."],
    ['empty JSON 200', () => Response.json(null), 'Neo ran into an error while confirming this folder. Try again in a moment.'],
    ['malformed JSON 200', () => new Response('{"confirmed":', {
      status: 200, headers: { 'content-type': 'application/json' },
    }), 'Neo ran into an error while confirming this folder. Try again in a moment.'],
    ['known rejection', () => Response.json({ confirmed: false, reason: 'not_trusted' }), copy.reasons.not_trusted],
    ['missing session ID', () => Response.json({
      error: 'sessionId is required', code: 'PROJECT_TRUST_CONFIRM_INVALID_BODY',
    }, { status: 400 }), 'Conversation details are missing. Reopen the conversation and try again.'],
    ['session 404', () => Response.json({
      error: 'Session not found', code: 'PROJECT_TRUST_CONFIRM_SESSION_NOT_FOUND',
    }, { status: 404 }), 'Neo could not find this conversation or its project. Reopen the conversation from the project.'],
    ['server error', () => Response.json({
      error: 'Local server request failed', code: 'INTERNAL_SERVER_ERROR',
    }, { status: 500 }), 'Neo ran into an error while confirming this folder. Try again in a moment.'],
    ['uncoded 500', () => Response.json({
      error: 'Internal error',
    }, { status: 500 }), 'Neo ran into an error while confirming this folder. Try again in a moment.'],
    ['plain text 502', () => new Response('Bad Gateway', {
      status: 502, headers: { 'content-type': 'text/plain' },
    }), 'Neo ran into an error while confirming this folder. Try again in a moment.'],
    ['HTTP rejection', () => Response.json({ code: 'HTTP_403' }, { status: 403 }), 'Neo rejected the confirmation request. Refresh the page and try again.'],
    ['uncoded auth 403', () => Response.json({
      error: 'Invalid auth token',
    }, { status: 403 }), 'Neo rejected the confirmation request. Refresh the page and try again.'],
    ['uncoded rate-limit 429', () => Response.json({
      error: 'Too many requests. Please try again later.', retryAfterSeconds: 30,
    }, { status: 429 }), 'Too many requests in a short time. Wait a moment and try again.'],
    ['non-JSON 200', () => new Response('<!doctype html><html></html>', {
      status: 200, headers: { 'content-type': 'text/html' },
    }), 'Neo ran into an error while confirming this folder. Try again in a moment.'],
    ['network error', () => { throw new TypeError('Failed to fetch'); }, copy.reasons.request_failed],
  ] as const)('keeps retry available after %s', async (_, response, expected) => {
    confirmResponse = response;
    fireEvent.click(button());
    await screen.findByText(expected);
    expect(screen.getByTestId('project-trust-confirm').textContent).toBe(expected + copy.button);
    expect(document.body.textContent).not.toContain('Neo could not complete the request');
    expect(button().disabled).toBe(false);
    expect(requests).toEqual([confirmRequest]);
    confirmResponse = success;
    fireEvent.click(button());
    await waitFor(() => expect(requests.map(r => r.path)).toEqual([confirmPath, confirmPath, '/api/run']));
  });

  it('returns to idle if the active session changed during confirmation', async () => {
    confirmResponse = () => {
      useSessionStore.setState({ currentSessionId: 'other' });
      return success();
    };
    fireEvent.click(button());
    await waitFor(() => expect(button().disabled).toBe(false));
    expect(requests).toEqual([confirmRequest]);
    expect(screen.getByTestId('project-trust-confirm').textContent).toBe(copy.button);
  });
});
