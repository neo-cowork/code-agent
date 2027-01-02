// ============================================================================
// RealtimeCodriveBar — Compact Skydive-Style Co-Drive Control Bar (ADR-092)
// ============================================================================

import React, { useState } from 'react';
import {
  Hand,
  Mic,
  Pause,
  Play,
  Send,
  ShieldCheck,
  Square,
} from 'lucide-react';
import type {
  RealtimeCodriveMode,
  RealtimeCodriveSessionSnapshot,
  RealtimeCodriveSpeedTier,
  RealtimeCodriveStatus,
} from '@shared/contract/realtimeCodrive';
import { useI18n } from '../../../hooks/useI18n';
import { useRealtimeCodrive } from '../../../hooks/useRealtimeCodrive';
import { getRealtimeCodriveTranslations } from '../../../i18n';
import { Badge, Button, Input } from '../../primitives';

const SPEED_TIERS: readonly RealtimeCodriveSpeedTier[] = ['careful', 'balanced', 'fast'];
const MODES: readonly RealtimeCodriveMode[] = ['operate', 'tutor'];

function statusDotClass(status: RealtimeCodriveStatus): string {
  if (status === 'driving') return 'bg-mark-success';
  if (status === 'tutoring' || status === 'listening') return 'bg-mark-info';
  if (status === 'human_control' || status === 'paused') return 'bg-mark-warning';
  if (status === 'stopped') return 'bg-mark-danger';
  return 'bg-mark-neutral';
}

function statusBadgeToneClass(status: RealtimeCodriveStatus): string {
  if (status === 'driving') return 'border-zinc-700 bg-zinc-900 text-badge-success';
  if (status === 'tutoring' || status === 'listening') {
    return 'border-badge-info bg-zinc-900 text-badge-info';
  }
  if (status === 'human_control' || status === 'paused') {
    return 'border-badge-warning bg-zinc-900 text-badge-warning';
  }
  if (status === 'stopped') return 'border-zinc-700 bg-zinc-900 text-badge-danger';
  return 'border-zinc-700 bg-zinc-900 text-zinc-400';
}

interface RealtimeCodriveBarProps {
  conversationId: string;
  surfaceSessionId: string;
  initialSnapshot?: RealtimeCodriveSessionSnapshot | null;
  hideWhenIdle?: boolean;
  onVoiceCapture?: () => Promise<string | null> | string | null;
  className?: string;
}

export function RealtimeCodriveBar({
  conversationId,
  surfaceSessionId,
  initialSnapshot,
  hideWhenIdle = false,
  onVoiceCapture,
  className = '',
}: RealtimeCodriveBarProps) {
  const { language } = useI18n();
  const copy = getRealtimeCodriveTranslations(language);
  const {
    snapshot,
    status,
    mode,
    speedTier,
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
  } = useRealtimeCodrive({
    conversationId,
    surfaceSessionId,
    initialSnapshot,
  });

  const [steerDraft, setSteerDraft] = useState('');

  if (hideWhenIdle && status === 'idle') {
    return null;
  }

  const isStarted = status !== 'idle' && status !== 'stopped';
  const canResume = status === 'human_control' || status === 'paused';

  const handleTextSteer = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = steerDraft.trim();
    if (!text || pending || !isStarted) return;
    const updated = await steer(text, 'text');
    if (updated) setSteerDraft('');
  };

  const handleVoiceSteer = async () => {
    if (pending || !isStarted) return;
    const captured = onVoiceCapture ? await onVoiceCapture() : steerDraft;
    const text = captured?.trim() ?? '';
    if (!text) return;
    const updated = await steer(text, 'voice');
    if (updated && !onVoiceCapture) setSteerDraft('');
  };

  const handleModeSelect = (nextMode: RealtimeCodriveMode) => {
    if (pending || nextMode === mode) return;
    if (isStarted) {
      void setMode(nextMode);
    } else {
      void start({ mode: nextMode, speedTier });
    }
  };

  const handleSpeedSelect = (nextTier: RealtimeCodriveSpeedTier) => {
    if (pending || nextTier === speedTier) return;
    if (isStarted) {
      void setSpeedTier(nextTier);
    } else {
      void start({ mode, speedTier: nextTier });
    }
  };

  return (
    <section
      aria-label={copy.title}
      data-testid="realtime-codrive-bar"
      data-status={status}
      data-mode={mode}
      data-speed={speedTier}
      className={`rounded-xl border border-white/[0.08] bg-zinc-950/70 px-3 py-2.5 shadow-sm ${className}`.trim()}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-zinc-200">{copy.title}</span>
          <Badge
            data-testid="codrive-status-badge"
            dot={statusDotClass(status)}
            className={`text-[11px] font-medium ${statusBadgeToneClass(status)}`}
          >
            {copy.status[status]}
          </Badge>
          <Badge
            data-testid="codrive-privacy-badge"
            className="border-zinc-800 bg-zinc-900/80 text-[10px] text-zinc-400"
          >
            <ShieldCheck className="h-3 w-3 shrink-0 text-badge-success" aria-hidden />
            <span>{copy.zeroRetention}</span>
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label={copy.modeLabel}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-0.5"
          >
            {MODES.map((candidate) => {
              const active = mode === candidate;
              return (
                <Button
                  key={candidate}
                  type="button"
                  size="sm"
                  variant={active ? 'secondary' : 'ghost'}
                  aria-pressed={active}
                  title={copy.modeHint[candidate]}
                  disabled={pending}
                  onClick={() => handleModeSelect(candidate)}
                  className="whitespace-nowrap px-2 py-1 text-[11px]"
                >
                  {copy.mode[candidate]}
                </Button>
              );
            })}
          </div>

          <div
            role="group"
            aria-label={copy.speedLabel}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-0.5"
          >
            {SPEED_TIERS.map((tier) => {
              const active = speedTier === tier;
              return (
                <Button
                  key={tier}
                  type="button"
                  size="sm"
                  variant={active ? 'secondary' : 'ghost'}
                  aria-pressed={active}
                  title={copy.speedHint[tier]}
                  disabled={pending}
                  onClick={() => handleSpeedSelect(tier)}
                  className="whitespace-nowrap px-2 py-1 text-[11px]"
                >
                  {copy.speed[tier]}
                </Button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {isStarted && (
          <form onSubmit={(event) => { void handleTextSteer(event); }} className="flex min-w-[200px] flex-1 items-center gap-1.5">
            <Input
              type="text"
              inputSize="sm"
              value={steerDraft}
              onChange={(event) => setSteerDraft(event.target.value)}
              placeholder={copy.steerPlaceholder}
              aria-label={copy.steerInputLabel}
              disabled={pending}
            />
            <Button
              type="submit"
              size="sm"
              variant="secondary"
              disabled={pending || !steerDraft.trim()}
              aria-label={copy.actions.sendSteer}
              leftIcon={<Send className="h-3.5 w-3.5" aria-hidden />}
              className="whitespace-nowrap shrink-0 text-[11px]"
            >
              {copy.actions.sendSteer}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending || (!onVoiceCapture && !steerDraft.trim())}
              aria-label={copy.actions.voiceSteer}
              onClick={() => { void handleVoiceSteer(); }}
              leftIcon={<Mic className="h-3.5 w-3.5" aria-hidden />}
              className="whitespace-nowrap shrink-0 text-[11px]"
            >
              {copy.actions.voiceSteer}
            </Button>
          </form>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {!isStarted ? (
            <Button
              type="button"
              size="sm"
              variant="primary"
              disabled={pending}
              onClick={() => { void start({ mode, speedTier }); }}
              leftIcon={<Play className="h-3.5 w-3.5" aria-hidden />}
              className="whitespace-nowrap shrink-0 text-[11px]"
            >
              {copy.actions.start}
            </Button>
          ) : (
            <>
              {isObserving && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={pending}
                  onClick={() => { void pause(); }}
                  leftIcon={<Pause className="h-3.5 w-3.5" aria-hidden />}
                  className="whitespace-nowrap shrink-0 text-[11px]"
                >
                  {copy.actions.pause}
                </Button>
              )}
              {canResume && (
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  disabled={pending}
                  onClick={() => { void resume(); }}
                  leftIcon={<Play className="h-3.5 w-3.5" aria-hidden />}
                  className="whitespace-nowrap shrink-0 text-[11px]"
                >
                  {copy.actions.resume}
                </Button>
              )}
              {isObserving && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={pending}
                  onClick={() => { void yieldToHuman('user_click'); }}
                  leftIcon={<Hand className="h-3.5 w-3.5" aria-hidden />}
                  className="whitespace-nowrap shrink-0 text-[11px]"
                >
                  {copy.actions.takeOver}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="danger"
                disabled={pending}
                onClick={() => { void stop(); }}
                leftIcon={<Square className="h-3.5 w-3.5" aria-hidden />}
                className="whitespace-nowrap shrink-0 text-[11px]"
              >
                {copy.actions.stop}
              </Button>
            </>
          )}
        </div>
      </div>

      {snapshot?.pendingSafetyConfirmation && (
        <p role="status" data-testid="codrive-safety-pause" className="mt-2 text-[11px] text-badge-warning">
          {copy.safetyPauseNotice}
        </p>
      )}

      {status === 'human_control' && snapshot?.yieldReason && (
        <p role="status" data-testid="codrive-yield-notice" className="mt-2 text-[11px] text-badge-warning">
          {copy.yieldReason[snapshot.yieldReason]}
        </p>
      )}

      {snapshot?.lastSteer && (
        <div
          data-testid="codrive-last-steer"
          className="mt-2 flex items-center gap-1.5 text-[11px] text-zinc-400"
        >
          <span className="shrink-0 text-zinc-500">{copy.lastSteerLabel}:</span>
          <Badge className="border-zinc-800 bg-zinc-900 text-[10px] text-zinc-300">
            {snapshot.lastSteer.source === 'voice' ? copy.voiceSourceBadge : copy.textSourceBadge}
          </Badge>
          <span className="min-w-0 truncate text-zinc-300">{snapshot.lastSteer.utterance}</span>
        </div>
      )}

      {hasError && (
        <p role="status" data-testid="codrive-error" className="mt-2 text-[11px] text-badge-danger">
          {copy.actionFailed}
        </p>
      )}
    </section>
  );
}
