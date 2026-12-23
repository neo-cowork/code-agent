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
import { RUN_END_EVENTS } from './useAgentHalo';

interface TakeoverWindow {
  sessionId: string;
  pointerHeld: boolean;
}

interface PointerHold {
  from: number;
  to?: number;
}

const HOLDS_KEPT = 8;

/**
 * Emergency stop: while Neo operates the computer the desktop shell listens for two Esc presses,
 * and for the real mouse while Neo holds the pointer. Either one runs the ordinary Stop for the
 * conversation that operates the computer. Mounted once at the top of the app.
 */
export function useCuaTakeoverStop(): void {
  useEffect(() => {
    if (!isNativeCommandRuntimeAvailable()) return;
    const open = new Map<string, TakeoverWindow>();
    /** Already stopped by the user. Their late signals must not start the listener again. */
    const stopped = new Map<string, TakeoverWindow>();
    const holds: PointerHold[] = [];
    let armed = false;
    let pointerSent = false;
    let disposed = false;
    const copy = () => getSurfaceExecutionTranslations(useAppStore.getState().language).emergencyStop;
    const { setListening, showStopped } = useTakeoverStopStore.getState();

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
    const sync = () => enqueue(async () => {
      if (open.size === 0) {
        if (armed) await release();
        return;
      }
      if (!armed) {
        armed = true;
        const installed = await invokeNativeCommandAction('armTakeoverStop', { hint: copy().hint });
        setListening(installed && open.size > 0 && !disposed);
      }
      const held = [...open.values()].some((window) => window.pointerHeld);
      if (held !== pointerSent) {
        pointerSent = held;
        await invokeNativeCommandAction('setTakeoverPointer', { held });
      }
    });
    const settle = (at: number) => {
      const held = [...open.values()].some((window) => window.pointerHeld);
      const last = holds.at(-1);
      const holding = last !== undefined && last.to === undefined;
      if (held && !holding) {
        holds.push({ from: at });
        if (holds.length > HOLDS_KEPT) holds.shift();
      } else if (!held && holding) {
        last.to = at;
      }
      if (open.size === 0) setListening(false);
      void sync();
    };

    const stop = async () => {
      const taken = [...open];
      if (taken.length === 0) return;
      taken.forEach(([id, window]) => stopped.set(id, window));
      open.clear();
      settle(Date.now());
      const owners = [...new Set(taken.map(([, window]) => window.sessionId))];
      await Promise.all(owners.map(async (sessionId) => {
        const outcome = await deliverAgentCancel({
          sessionId,
          origin: 'computer_takeover',
          ...(sessionId === useSessionStore.getState().currentSessionId ? {} : { userMessageId: null }),
          setSessionProcessing: useAppStore.getState().setSessionProcessing,
        }).catch((error) => {
          console.warn('Takeover stop failed', error);
          return 'http_error' as const;
        });
        if (outcome === 'settled' || outcome === 'already_settled') {
          showStopped(sessionId);
          if (!disposed && open.size === 0) void enqueue(() => release(copy().stopped));
          return;
        }
        // Neo may still be operating the computer, so the user must be able to try again.
        for (const [id, window] of taken) {
          if (window.sessionId === sessionId && stopped.delete(id)) open.set(id, window);
        }
        if (!disposed) settle(Date.now());
      }));
    };

    const listener = listenTauriEvent<{ reason: 'escape' | 'pointer_moved'; atMs: number }>(
      'cua-takeover-stop',
      ({ payload }) => {
        if (payload.reason === 'escape') {
          void stop();
          return;
        }
        window.setTimeout(() => {
          const held = holds.some(({ from, to }) => from <= payload.atMs && (to === undefined || payload.atMs < to));
          if (held && !disposed) void stop();
        }, CUA_TAKEOVER_STOP.POINTER_CONFIRM_MS);
      },
    ).catch((error) => console.warn('Takeover stop listener failed', error));

    const off = ipcService.on(IPC_CHANNELS.AGENT_EVENT, (event) => {
      if (event.type === 'cua_takeover') {
        const { phase, takeoverId, ownerSessionId, pointerHeld, at } = event.data;
        if (phase === 'end') {
          stopped.delete(takeoverId);
          open.delete(takeoverId);
        } else if (stopped.has(takeoverId)) {
          return;
        } else {
          open.set(takeoverId, { sessionId: ownerSessionId, pointerHeld });
        }
        settle(at);
        return;
      }
      // Safety net for a run that died without closing its window. A sub-agent that is still
      // working announces itself again with its next desktop write.
      if (open.size === 0 || !RUN_END_EVENTS.has(event.type)) return;
      if (event.type === 'error' && !isTerminalAgentError(event.data)) return;
      for (const [id, window] of open) {
        if (window.sessionId === event.sessionId) open.delete(id);
      }
      settle(Date.now());
    });

    // Signals sent while the event stream was down are lost. Start over from the next one.
    const offConnection = useServerConnectionStore.subscribe((state, previous) => {
      if (state.eventStreamRevision === previous.eventStreamRevision || open.size + stopped.size === 0) return;
      open.clear();
      stopped.clear();
      settle(Date.now());
    });

    // A page that reloaded mid-run may have left the listener installed.
    void enqueue(() => release());

    return () => {
      disposed = true;
      off?.();
      offConnection();
      open.clear();
      setListening(false);
      void enqueue(() => release());
      void listener.then((unlisten) => unlisten?.());
    };
  }, []);
}
