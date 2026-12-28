// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { submitSteerEnvelope } from '../../../src/renderer/components/features/chat/chatViewSteer';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

describe('ChatView mid-turn adjustment boundary', () => {
  const invoke = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.setState({ currentSessionId: 'session-running', messages: [], streamSnapshot: null });
    window.codeAgentDomainAPI = { invoke } as typeof window.codeAgentDomainAPI;
    window.domainAPI = undefined;
  });

  afterEach(() => {
    window.codeAgentDomainAPI = undefined;
    window.domainAPI = undefined;
  });

  it('optimistically projects an accepted redirect as a normal user bubble', async () => {
      invoke.mockResolvedValue({
        success: true,
        data: { outcome: 'steered' },
      });

      const outcome = await submitSteerEnvelope({
        content: '改用简洁方案',
        attachments: [],
        context: { workingDirectory: '/repo', runtimeInput: { mode: 'redirect' } },
      }, 'session-running', 'turn-visible');

      expect(outcome?.outcome).toBe('steered');
      expect(invoke).toHaveBeenCalledWith(
        IPC_DOMAINS.AGENT,
        'interrupt',
        expect.objectContaining({ content: '改用简洁方案', sessionId: 'session-running', expectedTurnId: 'turn-visible' }),
      );
      expect(useSessionStore.getState().messages).toEqual([
        expect.objectContaining({ role: 'user', content: '改用简洁方案' }),
      ]);
      expect(useSessionStore.getState().messages[0].id).toBe(
        (invoke.mock.calls[0][2] as { clientMessageId: string }).clientMessageId,
      );
  });

  it('removes the optimistic bubble when the redirect races into the durable queue', async () => {
    invoke.mockResolvedValue({
      success: true,
      data: { outcome: 'queued', queuedInputId: 'buffered-1', code: 'TURN_CHANGED', message: '这条先排上了，手头这轮做完就做' },
    });

    const outcome = await submitSteerEnvelope({
      content: '改用简洁方案',
      attachments: [],
      context: { workingDirectory: '/repo', runtimeInput: { mode: 'redirect' } },
    }, 'session-running', 'turn-visible');

    expect(outcome?.outcome).toBe('queued');
    expect(useSessionStore.getState().messages).toEqual([]);
  });

  describe('next-message expert receipt handling (I4)', () => {
    const SESSION_1 = 'session-running';
    const SESSION_2 = 'session-other';
    const ownerOpts1 = { metadata: { expertThread: { roleId: 'owner-1', setAt: 1 } } };
    const ownerOpts2 = { metadata: { expertThread: { roleId: 'owner-2', setAt: 2 } } };

    beforeEach(() => {
      useAppStore.getState().syncActiveAgentForSession(SESSION_1, ownerOpts1);
      useAppStore.getState().setActiveAgentId('expert-b');
    });

    afterEach(() => {
      useAppStore.getState().clearActiveAgentForSession(SESSION_1);
      useAppStore.getState().clearActiveAgentForSession(SESSION_2);
      useAppStore.getState().syncActiveAgentForSession(null);
    });

    it('keeps B when queued outcome reports kept record for A', async () => {
      invoke.mockResolvedValueOnce({
        success: true,
        data: {
          outcome: 'queued',
          queuedInputId: 'same-id-1',
          code: 'TURN_CHANGED',
          message: 'queued',
          acceptedPreferredAgentId: 'expert-a',
        },
      });

      await submitSteerEnvelope({
        content: '改用简洁方案',
        clientMessageId: 'same-id-1',
        context: { preferredAgentId: 'expert-b', runtimeInput: { mode: 'redirect' } },
      }, SESSION_1, 'turn-visible');

      expect(useAppStore.getState().activeAgentId).toBe('expert-b');
    });

    it.each([
      ['missing (unconfirmed)', undefined],
      ['null (accepted with no expert)', null],
    ] as const)('keeps B when queued outcome acceptedPreferredAgentId is %s', async (_label, acceptedPreferredAgentId) => {
      invoke.mockResolvedValueOnce({
        success: true,
        data: {
          outcome: 'queued',
          queuedInputId: 'same-id-2',
          code: 'TURN_CHANGED',
          message: 'queued',
          ...(acceptedPreferredAgentId !== undefined ? { acceptedPreferredAgentId } : {}),
        },
      });

      await submitSteerEnvelope({
        content: '改用简洁方案',
        context: { preferredAgentId: 'expert-b', runtimeInput: { mode: 'redirect' } },
      }, SESSION_1, 'turn-visible');

      expect(useAppStore.getState().activeAgentId).toBe('expert-b');
    });

    it('clears B when queued outcome confirms B', async () => {
      invoke.mockResolvedValueOnce({
        success: true,
        data: {
          outcome: 'queued',
          queuedInputId: 'q-b',
          code: 'TURN_CHANGED',
          message: 'queued',
          acceptedPreferredAgentId: 'expert-b',
        },
      });

      await submitSteerEnvelope({
        content: '改用简洁方案',
        context: { preferredAgentId: 'expert-b', runtimeInput: { mode: 'redirect' } },
      }, SESSION_1, 'turn-visible');

      expect(useAppStore.getState().activeAgentId).toBe('owner-1');
    });

    it('preserves r2 steered rule: keeps B when message joins running turn', async () => {
      invoke.mockResolvedValueOnce({ success: true, data: { outcome: 'steered' } });

      await submitSteerEnvelope({
        content: '补充说明',
        context: { preferredAgentId: 'expert-b', runtimeInput: { mode: 'redirect' } },
      }, SESSION_1, 'turn-visible');

      expect(useAppStore.getState().activeAgentId).toBe('expert-b');
    });

    it('does not change session 2 selection when session 1 receipt arrives after switch', async () => {
      let resolveInterrupt!: (value: unknown) => void;
      invoke.mockImplementationOnce(() => new Promise((resolve) => { resolveInterrupt = resolve; }));

      const pending = submitSteerEnvelope({
        content: '改用简洁方案',
        context: { preferredAgentId: 'expert-b', runtimeInput: { mode: 'redirect' } },
      }, SESSION_1, 'turn-visible');

      useSessionStore.setState({ currentSessionId: SESSION_2, messages: [], streamSnapshot: null });
      useAppStore.getState().syncActiveAgentForSession(SESSION_2, ownerOpts2);
      useAppStore.getState().setActiveAgentId('expert-b');

      resolveInterrupt({
        success: true,
        data: {
          outcome: 'queued',
          queuedInputId: 'q-late',
          code: 'TURN_CHANGED',
          message: 'queued',
          acceptedPreferredAgentId: 'expert-b',
        },
      });
      await pending;

      expect(useAppStore.getState().activeAgentId).toBe('expert-b');
      useAppStore.getState().syncActiveAgentForSession(SESSION_1, ownerOpts1);
      expect(useAppStore.getState().activeAgentId).toBe('owner-1');
    });
  });
});
