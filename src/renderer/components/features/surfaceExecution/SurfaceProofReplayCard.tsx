import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Film, Pause, Play, ShieldCheck } from 'lucide-react';
import type {
  SurfaceFramePayloadV1,
  SurfaceFrameRequestV1,
} from '@shared/contract/surfaceExecution';
import type {
  SurfaceProofKeyframeV1,
  SurfaceProofReplayManifestV1,
  SurfaceProofReplayVerificationStateV1,
} from '@shared/contract/surfaceProofReplay';
import { formatSurfaceExecutionCopy, type SurfaceExecutionTranslationsV1 } from '../../../i18n/surfaceExecution';
import { getSurfaceExecutionFrame, getSurfaceProofReplay } from '../../../services/surfaceExecutionClient';
import type { SurfaceExecutionScopeV1 } from '../../../utils/surfaceExecutionProjection';
import { Badge, Button } from '../../primitives';
import { formatSurfaceDuration } from './surfaceExecutionPresentation';

export interface SurfaceProofReplayCardProps {
  scope: Pick<SurfaceExecutionScopeV1, 'conversationId' | 'surfaceSessionId'>;
  copy: SurfaceExecutionTranslationsV1;
  language: 'zh' | 'en';
  initialManifest?: SurfaceProofReplayManifestV1 | null;
  fetchFrame?: (request: SurfaceFrameRequestV1) => Promise<SurfaceFramePayloadV1>;
  refreshKey?: number;
}

type ReplaySpeed = 1 | 2 | 4;

const SPEED_OPTIONS: readonly ReplaySpeed[] = [1, 2, 4];
const BASE_STEP_INTERVAL_MS = 1_200;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const OPAQUE_FRAME_REF_RE = /^surface-frame:\/\/[a-zA-Z0-9._:-]+$/;

function verificationBadgeTone(state: SurfaceProofReplayVerificationStateV1): string {
  if (state === 'verified') return 'border-badge-success/30 bg-badge-success/10 text-badge-success';
  if (state === 'failed') return 'border-badge-danger/30 bg-badge-danger/10 text-badge-danger';
  return 'border-badge-info/30 bg-badge-info/10 text-badge-info';
}

function markerDotTone(state: SurfaceProofReplayVerificationStateV1, active: boolean): string {
  const base = state === 'verified'
    ? 'bg-badge-success'
    : state === 'failed'
      ? 'bg-badge-danger'
      : 'bg-badge-info';
  return active ? `${base} ring-2 ring-zinc-300/70 scale-110` : `${base} opacity-65 hover:opacity-100`;
}

function formatOffsetLabel(elapsedMs: number): string {
  const seconds = Math.max(0, elapsedMs) / 1_000;
  return `+${seconds.toFixed(1)}s`;
}

function useReplayManifest(
  scope: SurfaceProofReplayCardProps['scope'],
  initialManifest: SurfaceProofReplayCardProps['initialManifest'],
  refreshKey: number | undefined,
): SurfaceProofReplayManifestV1 | null {
  const [loaded, setLoaded] = useState<SurfaceProofReplayManifestV1 | null>(initialManifest ?? null);

  useEffect(() => {
    if (initialManifest !== undefined) {
      setLoaded(initialManifest);
      return undefined;
    }
    let active = true;
    void Promise.resolve()
      .then(() => getSurfaceProofReplay({
        version: 1,
        conversationId: scope.conversationId,
        surfaceSessionId: scope.surfaceSessionId,
      }))
      .then((manifest) => {
        if (active) setLoaded(manifest);
      })
      .catch(() => {
        if (active) setLoaded(null);
      });
    return () => { active = false; };
  }, [initialManifest, refreshKey, scope.conversationId, scope.surfaceSessionId]);

  return loaded;
}

function useActiveFramePreview(
  frame: SurfaceProofKeyframeV1 | undefined,
  scope: SurfaceProofReplayCardProps['scope'],
  fetchFrame: (request: SurfaceFrameRequestV1) => Promise<SurfaceFramePayloadV1>,
): { status: 'ready' | 'loading' | 'unavailable' | 'redacted'; dataUrl?: string } {
  const cacheRef = useRef<Map<string, string>>(new Map());
  const [state, setState] = useState<{ status: 'ready' | 'loading' | 'unavailable' | 'redacted'; dataUrl?: string }>(
    { status: 'unavailable' },
  );

  useEffect(() => {
    let active = true;
    if (!frame) {
      setState({ status: 'unavailable' });
      return () => { active = false; };
    }
    if (frame.redactionStatus === 'blocked') {
      setState({ status: 'redacted' });
      return () => { active = false; };
    }
    const ref = frame.previewRef;
    if (!ref) {
      setState({ status: frame.redactionStatus === 'redacted' ? 'redacted' : 'unavailable' });
      return () => { active = false; };
    }
    if (SAFE_DATA_IMAGE_RE.test(ref)) {
      setState({ status: 'ready', dataUrl: ref });
      return () => { active = false; };
    }
    if (!OPAQUE_FRAME_REF_RE.test(ref)) {
      setState({ status: 'redacted' });
      return () => { active = false; };
    }
    const cached = cacheRef.current.get(ref);
    if (cached) {
      setState({ status: 'ready', dataUrl: cached });
      return () => { active = false; };
    }
    setState({ status: 'loading' });
    void fetchFrame({
      version: 1,
      conversationId: scope.conversationId,
      surfaceSessionId: scope.surfaceSessionId,
      assetRef: ref,
    }).then((payload) => {
      if (!active) return;
      if (!SAFE_DATA_IMAGE_RE.test(payload.dataUrl)) {
        setState({ status: 'unavailable' });
        return;
      }
      cacheRef.current.set(ref, payload.dataUrl);
      setState({ status: 'ready', dataUrl: payload.dataUrl });
    }).catch(() => {
      if (active) setState({ status: 'unavailable' });
    });
    return () => { active = false; };
  }, [fetchFrame, frame, scope.conversationId, scope.surfaceSessionId]);

  return state;
}

export function SurfaceProofReplayCard({
  scope,
  copy,
  language,
  initialManifest,
  fetchFrame = getSurfaceExecutionFrame,
  refreshKey,
}: SurfaceProofReplayCardProps) {
  const manifest = useReplayManifest(scope, initialManifest, refreshKey);
  const keyframes = useMemo(() => manifest?.keyframes ?? [], [manifest]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<ReplaySpeed>(1);

  const maxIndex = Math.max(0, keyframes.length - 1);
  const safeIndex = Math.min(currentIndex, maxIndex);
  const activeFrame = keyframes[safeIndex];
  const preview = useActiveFramePreview(activeFrame, scope, fetchFrame);

  useEffect(() => {
    if (currentIndex > maxIndex) setCurrentIndex(maxIndex);
  }, [currentIndex, maxIndex]);

  useEffect(() => {
    if (!isPlaying || keyframes.length <= 1) return undefined;
    if (safeIndex >= keyframes.length - 1) {
      setIsPlaying(false);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      const nextIndex = Math.min(keyframes.length - 1, safeIndex + 1);
      setCurrentIndex(nextIndex);
      if (nextIndex >= keyframes.length - 1) {
        setIsPlaying(false);
      }
    }, Math.round(BASE_STEP_INTERVAL_MS / speed));
    return () => window.clearTimeout(timer);
  }, [isPlaying, keyframes.length, safeIndex, speed]);

  const handleTogglePlay = useCallback(() => {
    if (keyframes.length <= 1) return;
    setIsPlaying((playing) => {
      if (!playing && safeIndex >= keyframes.length - 1) {
        setCurrentIndex(0);
      }
      return !playing;
    });
  }, [keyframes.length, safeIndex]);

  const handlePrev = useCallback(() => {
    setIsPlaying(false);
    setCurrentIndex((previous) => Math.max(0, previous - 1));
  }, []);

  const handleNext = useCallback(() => {
    setIsPlaying(false);
    setCurrentIndex((previous) => Math.min(maxIndex, previous + 1));
  }, [maxIndex]);

  const handleCycleSpeed = useCallback(() => {
    setSpeed((current) => {
      const nextPos = (SPEED_OPTIONS.indexOf(current) + 1) % SPEED_OPTIONS.length;
      return SPEED_OPTIONS[nextPos];
    });
  }, []);

  if (!manifest || !activeFrame) return null;

  const durationText = formatSurfaceDuration(manifest.totalDurationMs, language);
  const stepText = formatSurfaceExecutionCopy(copy.replay.stepOf, {
    current: safeIndex + 1,
    total: keyframes.length,
  });
  const frameAlt = formatSurfaceExecutionCopy(copy.replay.frameAlt, {
    step: activeFrame.stepIndex + 1,
    action: activeFrame.actionLabel,
  });
  const speedText = `${speed}×`;

  return (
    <section
      role="region"
      aria-label={copy.replay.title}
      data-testid="surface-proof-replay-card"
      data-surface={manifest.surface}
      className="border-t border-white/[0.06] px-4 py-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Film className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
          <h4 className="text-[11px] font-medium text-zinc-300">{copy.replay.title}</h4>
          <span className="whitespace-nowrap shrink-0 text-[10px] text-zinc-500">{stepText}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {manifest.skippedSensitiveCount > 0 && (
            <Badge
              data-testid="surface-proof-replay-skipped"
              className="border-badge-warning/30 bg-badge-warning/10 text-[10px] text-badge-warning"
            >
              <ShieldCheck className="h-3 w-3 shrink-0" aria-hidden="true" />
              {formatSurfaceExecutionCopy(copy.replay.skippedSensitive, {
                count: manifest.skippedSensitiveCount,
              })}
            </Badge>
          )}
          <Badge
            data-testid="surface-proof-replay-duration"
            className="border-white/[0.08] bg-white/[0.03] text-[10px] text-zinc-400"
          >
            {formatSurfaceExecutionCopy(copy.replay.durationBadge, { time: durationText })}
          </Badge>
        </div>
      </div>

      <div className="mt-2 overflow-hidden rounded-lg border border-white/[0.06] bg-black/30">
        <div className="relative flex min-h-36 items-center justify-center bg-zinc-950/70">
          {preview.status === 'ready' && preview.dataUrl && (
            <img
              data-testid="surface-proof-replay-image"
              src={preview.dataUrl}
              alt={frameAlt}
              width={activeFrame.width}
              height={activeFrame.height}
              className="max-h-60 w-full object-contain"
            />
          )}
          {preview.status === 'loading' && (
            <div data-testid="surface-proof-replay-loading" className="px-4 py-10 text-[11px] text-zinc-500">
              {copy.replay.frameLoading}
            </div>
          )}
          {preview.status === 'redacted' && (
            <div data-testid="surface-proof-replay-redacted" className="px-4 py-10 text-[11px] text-badge-warning">
              {copy.replay.frameRedacted}
            </div>
          )}
          {preview.status === 'unavailable' && (
            <div data-testid="surface-proof-replay-unavailable" className="px-4 py-10 text-[11px] text-zinc-500">
              {copy.replay.frameUnavailable}
            </div>
          )}
        </div>

        <div
          data-testid="surface-proof-replay-caption"
          className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] bg-zinc-950/80 px-3 py-2"
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge
                data-testid="surface-proof-replay-verification"
                data-state={activeFrame.verificationState}
                className={`text-[10px] ${verificationBadgeTone(activeFrame.verificationState)}`}
              >
                {copy.replay.verification[activeFrame.verificationState]}
              </Badge>
              <span className="truncate text-[11px] font-medium text-zinc-200">
                {activeFrame.actionLabel}
              </span>
            </div>
            {activeFrame.targetSummary && (
              <p className="mt-0.5 truncate text-[10px] text-zinc-500">
                {activeFrame.targetSummary}
              </p>
            )}
          </div>
          <span className="shrink-0 whitespace-nowrap font-mono text-[10px] text-zinc-500">
            {formatOffsetLabel(activeFrame.elapsedMs)}
          </span>
        </div>
      </div>

      <div className="mt-2.5 space-y-2">
        <input
          type="range"
          min={0}
          max={maxIndex}
          step={1}
          value={safeIndex}
          disabled={keyframes.length <= 1}
          aria-label={copy.replay.scrubberLabel}
          aria-valuemin={0}
          aria-valuemax={maxIndex}
          aria-valuenow={safeIndex}
          aria-valuetext={`${stepText} · ${activeFrame.actionLabel}`}
          data-testid="surface-proof-replay-scrubber"
          onChange={(event) => {
            setIsPlaying(false);
            setCurrentIndex(Number(event.target.value));
          }}
          className="h-1.5 w-full cursor-pointer accent-zinc-300 disabled:cursor-default disabled:opacity-50"
        />

        <div
          data-testid="surface-proof-replay-markers"
          className="flex flex-wrap items-center gap-1.5"
        >
          {keyframes.map((frame, index) => {
            const active = index === safeIndex;
            const markerLabel = formatSurfaceExecutionCopy(copy.replay.stepMarker, {
              step: index + 1,
              action: frame.actionLabel,
            });
            return (
              <Button
                key={frame.frameId}
                type="button"
                variant="ghost"
                size="sm"
                aria-label={markerLabel}
                aria-current={active ? 'step' : undefined}
                data-testid="surface-proof-replay-marker"
                data-state={frame.verificationState}
                onClick={() => {
                  setIsPlaying(false);
                  setCurrentIndex(index);
                }}
                className="h-6 min-w-0 shrink-0 gap-1 whitespace-nowrap rounded px-1.5 text-[10px] text-zinc-400 hover:bg-white/[0.06]"
              >
                <span className={`h-2 w-2 rounded-full transition-transform ${markerDotTone(frame.verificationState, active)}`} />
                <span className="whitespace-nowrap shrink-0">{index + 1}</span>
              </Button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={copy.replay.prev}
              disabled={safeIndex <= 0}
              data-testid="surface-proof-replay-prev"
              onClick={handlePrev}
              className="h-7 gap-1 px-2 text-[10px] text-zinc-300"
            >
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="whitespace-nowrap shrink-0">{copy.replay.prev}</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              aria-label={isPlaying ? copy.replay.pause : copy.replay.play}
              aria-pressed={isPlaying}
              disabled={keyframes.length <= 1}
              data-testid="surface-proof-replay-toggle"
              onClick={handleTogglePlay}
              className="h-7 gap-1 px-2.5 text-[10px]"
            >
              {isPlaying
                ? <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                : <Play className="h-3.5 w-3.5" aria-hidden="true" />}
              <span className="whitespace-nowrap shrink-0">
                {isPlaying ? copy.replay.pause : copy.replay.play}
              </span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={copy.replay.next}
              disabled={safeIndex >= maxIndex}
              data-testid="surface-proof-replay-next"
              onClick={handleNext}
              className="h-7 gap-1 px-2 text-[10px] text-zinc-300"
            >
              <span className="whitespace-nowrap shrink-0">{copy.replay.next}</span>
              <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={formatSurfaceExecutionCopy(copy.replay.speed, { speed: speedText })}
            data-testid="surface-proof-replay-speed"
            onClick={handleCycleSpeed}
            className="h-7 px-2 font-mono text-[10px] text-zinc-300"
          >
            <span className="whitespace-nowrap shrink-0">{speedText}</span>
          </Button>
        </div>
      </div>
    </section>
  );
}
