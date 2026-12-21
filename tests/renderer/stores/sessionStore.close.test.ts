import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';

describe('close conversation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    useSessionStore.setState(useSessionStore.getInitialState());
  });

  it('keeps the saved row and only clears the view after a successful receipt', async () => {
    const sessions = [{ id: 'A', title: 'Seats' }] as SessionWithMeta[];
    const invoke = vi.fn().mockResolvedValueOnce({ success: false, error: { code: 'SESSION_BUSY' } })
      .mockResolvedValueOnce({ success: true, data: null });
    vi.stubGlobal('window', { domainAPI: { invoke } });
    useSessionStore.setState({ sessions, currentSessionId: 'A' });
    const { closeSession } = useSessionStore.getState();
    await expect(closeSession('A')).rejects.toMatchObject({ code: 'SESSION_BUSY' });
    expect(useSessionStore.getState().currentSessionId).toBe('A');
    await closeSession('A');
    expect(useSessionStore.getState()).toMatchObject({ currentSessionId: null, sessions, messages: [] });
  });

  it('does not invalidate a newer load even when reopening the same conversation', async () => {
    const receipt = Promise.withResolvers<unknown>();
    const load = Promise.withResolvers<unknown>();
    const invoke = vi.fn((_domain, action) => {
      if (action === 'close') return receipt.promise;
      if (action === 'load') return load.promise;
      return Promise.resolve({ success: true, data: [] });
    });
    vi.stubGlobal('window', { domainAPI: { invoke } });
    const session = { id: 'A', title: 'Seats' } as SessionWithMeta;
    useSessionStore.setState({ sessions: [session], currentSessionId: session.id });
    const { closeSession, switchSession } = useSessionStore.getState();
    const closing = closeSession('A');
    const reopening = switchSession('A', { force: true });
    receipt.resolve({ success: true, data: null });
    await closing;
    expect(useSessionStore.getState()).toMatchObject({ currentSessionId: 'A', isHydratingSession: true });
    load.resolve({ success: true, data: { ...session, messages: [] } });
    await reopening;
    expect(useSessionStore.getState()).toMatchObject({ currentSessionId: 'A', isHydratingSession: false, error: null });
  });
});
