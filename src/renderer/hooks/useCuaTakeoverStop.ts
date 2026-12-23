import { useEffect } from 'react';
import { CUA_TAKEOVER_STOP } from '@shared/constants';
import { IPC_CHANNELS } from '@shared/ipc';
import { getSurfaceExecutionTranslations } from '../i18n/surfaceExecution';
import ipcService from '../services/ipcService';
import { isNativeCommandRuntimeAvailable, invokeNativeCommandAction } from '../services/nativeCommandFacade';
import { listenTauriEvent } from '../services/tauriPluginFacade';
import { useAppStore } from '../stores/appStore';
import { useServerConnectionStore } from '../stores/serverConnectionStore';
import { useSessionStore } from '../stores/sessionStore';
import { useTakeoverStopStore } from '../stores/takeoverStopStore';
import { isTerminalAgentError } from './agent/effects/useSessionLifecycleEffects';
import { deliverAgentCancel } from './agent/usePendingStopReplay';
import { createTakeoverWindows } from './takeoverWindows';
import { RUN_END_EVENTS } from './useAgentHalo';

/**
 * Emergency stop: while Neo operates the computer the desktop shell listens for two Esc presses,
 * and for the real mouse while Neo holds the pointer. Either one runs the ordinary Stop for the
 * conversation that operated the computer at that moment. Mounted once at the top of the app.
 */
export function useCuaTakeoverStop(): void {
  useEffect(() => {
    if (!isNativeCommandRuntimeAvailable()) return;
    const windows = createTakeoverWindows();
    let armed = false;
    let installed = false;
    let pointerSent = false;
    let disposed = false;
    const copy = () => getSurfaceExecutionTranslations(useAppStore.getState().language).emergencyStop;
    const { setListening, showStopped, resetStopped } = useTakeoverStopStore.getState();

    // One command at a time, so an arm can never overtake the disarm before it.
    let queue: Promise<unknown> = Promise.resolve();
    const enqueue = (step: () => Promise<unknown>) => {
      queue = queue.then(step).catch((error) => console.warn('Takeover stop signal failed', error));
      return queue;
    };
    const release = (notice?: string) => {
      armed = false;
      pointerSent = false;
      return invokeNativeCommandAction('disarmTakeoverStop', notice ? { notice } : {});
    };
    const sync = () => {
      if (!windows.hasOpen()) setListening(false);
      return enqueue(async () => {
        if (disposed) return;
        if (!windows.hasOpen()) {
          if (armed) await release();
          return;
        }
        if (!armed) {
          armed = true;
          installed = await invokeNativeCommandAction('armTakeoverStop', { hint: copy().hint });
        }
        setListening(installed && windows.hasOpen() && !disposed);
        const held = windows.pointerHeld();
        if (held !== pointerSent) {
          pointerSent = held;
          await invokeNativeCommandAction('setTakeoverPointer', { held });
        }
      });
    };

    const stop = async (sessionId: string | undefined) => {
      if (!sessionId || disposed) return;
      windows.stop(sessionId);
      resetStopped();
      void sync();
      const outcome = await deliverAgentCancel({
        sessionId,
        origin: 'computer_takeover',
        ...(sessionId === useSessionStore.getState().currentSessionId ? {} : { userMessageId: null }),
        setSessionProcessing: useAppStore.getState().setSessionProcessing,
      }).catch((error) => {
        console.warn('Takeover stop failed', error);
        return 'http_error' as const;
      });
      if (outcome === 'settled' || outcome === 'already_settled') return;
      // Neo may still be operating the computer.
      if (useTakeoverStopStore.getState().announcedSessionId === sessionId) resetStopped();
      windows.resume(sessionId, outcome === 'offline');
      void sync();
    };

    // The host knows which runs really operate the desktop. Ask it whenever a signal may be missing.
    const resync = async (endedSessionId?: string) => {
      const asked = Date.now();
      const snapshot = await ipcService.invoke(IPC_CHANNELS.AGENT_LIST_CUA_TAKEOVERS).catch(() => undefined);
      if (disposed) return;
      if (snapshot) windows.reconcile(snapshot);
      else if (endedSessionId) windows.endSession(endedSessionId, asked);
      void sync();
      if (snapshot) windows.undelivered().forEach((sessionId) => void stop(sessionId));
    };

    const listener = listenTauriEvent<{ reason: 'escape' | 'pointer_moved'; atMs: number }>(
      'cua-takeover-stop',
      ({ payload }) => {
        if (payload.reason === 'escape') {
          void stop(windows.ownerAt(payload.atMs, false));
          return;
        }
        // The signal that Neo let go may still be on its way.
        window.setTimeout(() => void stop(windows.ownerAt(payload.atMs, true)), CUA_TAKEOVER_STOP.POINTER_CONFIRM_MS);
      },
    ).catch((error) => console.warn('Takeover stop listener failed', error));

    const off = ipcService.on(IPC_CHANNELS.AGENT_EVENT, (event) => {
      if (event.type === 'cua_takeover') {
        const { phase, takeoverId, ownerSessionId, at } = event.data;
        if (phase !== 'end') windows.signal(event.data);
        // Neo has let go of the desktop. The rest of the run may take seconds to wind down.
        else if (windows.end(takeoverId, at)) showStopped(ownerSessionId);
        void sync();
        return;
      }
      // Safety net for a run that died without closing its window. Its background work may go on.
      if (!RUN_END_EVENTS.has(event.type) || !event.sessionId || !windows.hasOpen(event.sessionId)) return;
      if (event.type === 'error' && !isTerminalAgentError(event.data)) return;
      void resync(event.sessionId);
    });

    // Some events never arrived. A start or an end may be among them.
    const offMissed = ipcService.on(IPC_CHANNELS.AGENT_STREAM_SNAPSHOT_REQUIRED, () => void resync());
    const offConnection = useServerConnectionStore.subscribe((state, previous) => {
      if (state.eventStreamRevision !== previous.eventStreamRevision) void resync();
    });

    // Also reached when a stop that waited for the connection finally got through.
    const offStopped = useTakeoverStopStore.subscribe((state, previous) => {
      if (!state.announcedSessionId || state.announcedSessionId === previous.announcedSessionId) return;
      windows.stop(state.announcedSessionId);
      void sync();
      if (!windows.hasOpen()) void enqueue(() => release(copy().stopped));
    });

    // A page that reloaded mid-run may have left the listener installed, and must listen again.
    void enqueue(() => release());
    void resync();

    return () => {
      disposed = true;
      off?.();
      offMissed?.();
      offConnection();
      offStopped();
      setListening(false);
      void enqueue(() => release());
      void listener.then((unlisten) => unlisten?.());
    };
  }, []);
}
