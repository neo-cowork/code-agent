// ============================================================================
// useRealtimeCodrive — Renderer Hook for Real-Time Video + Voice Co-Driving
// ============================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  RealtimeCodriveMode,
  RealtimeCodriveSessionSnapshot,
  RealtimeCodriveSpeedTier,
  RealtimeCodriveStatus,
  RealtimeCodriveSteerSource,
  RealtimeCodriveYieldReason,
} from '@shared/contract/realtimeCodrive';
import {
  getRealtimeCodriveState,
  pauseRealtimeCodrive,
  resumeRealtimeCodrive,
  startRealtimeCodrive,
  steerRealtimeCodrive,
  stopRealtimeCodrive,
  updateRealtimeCodriveConfig,
  yieldRealtimeCodriveToHuman,
} from '../services/realtimeCodriveClient';

const DOUBLE_ESCAPE_WINDOW_MS = 450;

const ACTIVE_OBSERVING_STATUSES = new Set<RealtimeCodriveStatus>([
  'listening',
  'driving',
  'tutoring',
]);

interface UseRealtimeCodriveOptions {
  conversationId: string;
  surfaceSessionId: string;
  initialSnapshot?: RealtimeCodriveSessionSnapshot | null;
  enableDoubleEscapeYield?: boolean;
}

export function useRealtimeCodrive({
  conversationId,
  surfaceSessionId,
  initialSnapshot,
  enableDoubleEscapeYield = true,
}: UseRealtimeCodriveOptions) {
  const [snapshot, setSnapshot] = useState<RealtimeCodriveSessionSnapshot | null>(
    initialSnapshot ?? null,
  );
  const [pending, setPending] = useState(false);
  const [hasError, setHasError] = useState(false);
  const lastEscapeAtRef = useRef<number>(0);
  const initialSnapshotRef = useRef(initialSnapshot);
  initialSnapshotRef.current = initialSnapshot;

  useEffect(() => {
    if (initialSnapshotRef.current !== undefined) {
      setSnapshot(initialSnapshotRef.current);
      return;
    }
    let cancelled = false;
    void getRealtimeCodriveState({
      version: 1,
      conversationId,
      surfaceSessionId,
    })
      .then((next) => {
        if (!cancelled) setSnapshot(next);
      })
      .catch(() => {
        if (!cancelled) setSnapshot(null);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, surfaceSessionId]);

  const runAction = useCallback(
    async (task: () => Promise<RealtimeCodriveSessionSnapshot | null>) => {
      setPending(true);
      setHasError(false);
      try {
        const next = await task();
        setSnapshot(next);
        return next;
      } catch {
        setHasError(true);
        return null;
      } finally {
        setPending(false);
      }
    },
    [],
  );

  const start = useCallback(
    async (options?: {
      goal?: string;
      mode?: RealtimeCodriveMode;
      speedTier?: RealtimeCodriveSpeedTier;
    }) => (
      await runAction(() => startRealtimeCodrive({
        version: 1,
        conversationId,
        surfaceSessionId,
        ...(options?.goal !== undefined ? { goal: options.goal } : {}),
        ...(options?.mode !== undefined ? { mode: options.mode } : {}),
        ...(options?.speedTier !== undefined ? { speedTier: options.speedTier } : {}),
      }))
    ),
    [conversationId, surfaceSessionId, runAction],
  );

  const steer = useCallback(
    async (utterance: string, source: RealtimeCodriveSteerSource) => {
      const trimmed = utterance.trim();
      if (!trimmed) return null;
      return await runAction(() => steerRealtimeCodrive({
        version: 1,
        conversationId,
        surfaceSessionId,
        utterance: trimmed,
        source,
      }));
    },
    [conversationId, surfaceSessionId, runAction],
  );

  const yieldToHuman = useCallback(
    async (reason: RealtimeCodriveYieldReason) => (
      await runAction(() => yieldRealtimeCodriveToHuman({
        version: 1,
        conversationId,
        surfaceSessionId,
        reason,
      }))
    ),
    [conversationId, surfaceSessionId, runAction],
  );

  const pause = useCallback(
    async () => (
      await runAction(() => pauseRealtimeCodrive({
        version: 1,
        conversationId,
        surfaceSessionId,
      }))
    ),
    [conversationId, surfaceSessionId, runAction],
  );

  const resume = useCallback(
    async () => (
      await runAction(() => resumeRealtimeCodrive({
        version: 1,
        conversationId,
        surfaceSessionId,
      }))
    ),
    [conversationId, surfaceSessionId, runAction],
  );

  const stop = useCallback(
    async () => (
      await runAction(() => stopRealtimeCodrive({
        version: 1,
        conversationId,
        surfaceSessionId,
      }))
    ),
    [conversationId, surfaceSessionId, runAction],
  );

  const setMode = useCallback(
    async (mode: RealtimeCodriveMode) => (
      await runAction(() => updateRealtimeCodriveConfig({
        version: 1,
        conversationId,
        surfaceSessionId,
        mode,
      }))
    ),
    [conversationId, surfaceSessionId, runAction],
  );

  const setSpeedTier = useCallback(
    async (speedTier: RealtimeCodriveSpeedTier) => (
      await runAction(() => updateRealtimeCodriveConfig({
        version: 1,
        conversationId,
        surfaceSessionId,
        speedTier,
      }))
    ),
    [conversationId, surfaceSessionId, runAction],
  );

  const status: RealtimeCodriveStatus = snapshot?.status ?? 'idle';
  const isObserving = ACTIVE_OBSERVING_STATUSES.has(status);

  useEffect(() => {
    if (!enableDoubleEscapeYield || !isObserving) {
      lastEscapeAtRef.current = 0;
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      const now = Date.now();
      if (lastEscapeAtRef.current > 0 && now - lastEscapeAtRef.current <= DOUBLE_ESCAPE_WINDOW_MS) {
        lastEscapeAtRef.current = 0;
        void yieldToHuman('double_escape');
      } else {
        lastEscapeAtRef.current = now;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [enableDoubleEscapeYield, isObserving, yieldToHuman]);

  return {
    snapshot,
    status,
    mode: snapshot?.mode ?? 'operate',
    speedTier: snapshot?.speedTier ?? 'balanced',
    pending,
    hasError,
    isObserving,
    start,
    steer,
    yieldToHuman,
    pause,
    resume,
    stop,
    setMode,
    setSpeedTier,
  };
}
