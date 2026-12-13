import React from 'react';
import type {
  AudioCaptureMissingPrerequisiteCode,
  AudioCaptureMode,
  AudioCapturePrepareFailureReason,
  AudioCapturePrepareStep,
} from '@shared/contract/audioCapture';
import { GhostButton, SecondaryButton } from '../../../primitives/Button';
import { interpolate } from '../../../../i18n/interpolate';
import type { AudioCaptureStatus } from '../../../../services/nativeDesktop';

interface AudioReadinessText {
  recorderMissing: string;
  recorderMissingRetry: string;
  recorderMissingManual: string;
  systemAudioHelperMissing: string;
  transcriptionEngineMissing: string;
  transcriptionEngineMissingRetry: string;
  transcriptionEngineMissingManual: string;
  transcriptionEngineMissingManualRecordingBlocked: string;
  transcriptionModelMissing: string;
  transcriptionModelMissingRetry: string;
  transcriptionModelMissingManual: string;
  defaultTranscriptionModelAvailable: string;
  transcriptionModelMissingManualRecordingBlocked: string;
  voiceDetectionMissing: string;
  voiceDetectionUnsupported: string;
  recheck: string;
  prepare: string;
  preparing: string;
  retry: string;
  prepareFailedTemplate: string;
  prepareStepRecorder: string;
  prepareStepTranscriptionEngine: string;
  prepareStepTranscriptionModel: string;
  prepareReasonMissingBundled: string;
  prepareReasonOsTooOld: string;
  prepareReasonAssetUnavailable: string;
  prepareReasonChecksumMismatch: string;
  prepareReasonDiskFull: string;
  prepareReasonPermissionDenied: string;
  prepareReasonDownloadFailed: string;
}

const KNOWN_CODES: ReadonlySet<AudioCaptureMissingPrerequisiteCode> = new Set([
  'recorder_missing',
  'system_audio_helper_missing',
  'transcription_engine_missing',
  'transcription_model_missing',
  'voice_detection_missing',
  'voice_detection_unsupported',
]);

const PREPARABLE_CODES: ReadonlySet<AudioCaptureMissingPrerequisiteCode> = new Set([
  'recorder_missing',
  'transcription_engine_missing',
  'transcription_model_missing',
]);

export function isAudioPrerequisiteCode(value: string): value is AudioCaptureMissingPrerequisiteCode {
  return KNOWN_CODES.has(value as AudioCaptureMissingPrerequisiteCode);
}

export async function loadDayAndHourAudioSegments(
  date: Date,
  hour: number,
  fetchSegments: (from: number, to: number) => Promise<Array<{ start_at_ms: number; end_at_ms: number }>>,
): Promise<{ dayCount: number; hourSegments: unknown[] }> {
  const dayStart = new Date(date);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(date);
  dayEnd.setHours(23, 59, 59, 999);
  const hourStart = new Date(date);
  hourStart.setHours(hour, 0, 0, 0);
  const hourEnd = new Date(date);
  hourEnd.setHours(hour, 59, 59, 999);
  const segs = await fetchSegments(dayStart.getTime(), dayEnd.getTime());
  return {
    dayCount: segs.length,
    hourSegments: segs.filter((s) => s.start_at_ms <= hourEnd.getTime() && s.end_at_ms >= hourStart.getTime()),
  };
}

function computeMissingAudioPrerequisites(
  status: AudioCaptureStatus | null,
  selectedMode: AudioCaptureMode,
  failedCode?: AudioCaptureMissingPrerequisiteCode | null,
): AudioCaptureMissingPrerequisiteCode[] {
  const codes: AudioCaptureMissingPrerequisiteCode[] = [];
  const add = (code: AudioCaptureMissingPrerequisiteCode) => {
    if (!codes.includes(code)) codes.push(code);
  };

  if (failedCode) add(failedCode);
  if (!status || status.capturing) return codes;

  const prereqs = status.prerequisites;
  if (prereqs) {
    const micReady = prereqs.recorder.microphone === 'ready';
    const sysReady = prereqs.recorder.systemAudio === 'ready';
    if (selectedMode !== 'microphone') {
      if (!sysReady && !micReady) add('recorder_missing');
      else if (!sysReady) add('system_audio_helper_missing');
    } else if (!micReady) {
      add('recorder_missing');
    }
    if (prereqs.transcriptionEngine === 'missing') {
      add(prereqs.missing.includes('transcription_model_missing') ? 'transcription_model_missing' : 'transcription_engine_missing');
    }
    if (prereqs.voiceDetection === 'unsupported') {
      add('voice_detection_unsupported');
    } else if (prereqs.voiceDetection !== 'ready') {
      add('voice_detection_missing');
    }
  } else if (status.missingPrerequisites) {
    for (const item of status.missingPrerequisites) {
      if (selectedMode === 'microphone' && item === 'system_audio_helper_missing') continue;
      add(item);
    }
  }

  return codes;
}

function messageForCode(
  code: AudioCaptureMissingPrerequisiteCode,
  text: AudioReadinessText,
  useManualCopy: boolean,
  useRetryCopy: boolean,
  recordingBlocked: boolean,
): string {
  switch (code) {
    case 'recorder_missing':
      if (useManualCopy) return text.recorderMissingManual;
      return useRetryCopy ? text.recorderMissingRetry : text.recorderMissing;
    case 'system_audio_helper_missing':
      return text.systemAudioHelperMissing;
    case 'transcription_engine_missing':
      if (useManualCopy) {
        return recordingBlocked ? text.transcriptionEngineMissingManualRecordingBlocked : text.transcriptionEngineMissingManual;
      }
      return useRetryCopy ? text.transcriptionEngineMissingRetry : text.transcriptionEngineMissing;
    case 'transcription_model_missing':
      if (useManualCopy) {
        return recordingBlocked ? text.transcriptionModelMissingManualRecordingBlocked : text.transcriptionModelMissingManual;
      }
      return useRetryCopy ? text.transcriptionModelMissingRetry : text.transcriptionModelMissing;
    case 'voice_detection_missing':
      return text.voiceDetectionMissing;
    case 'voice_detection_unsupported':
      return text.voiceDetectionUnsupported;
  }
}

function formatPrepareFailure(
  failure: { step: AudioCapturePrepareStep; reason: AudioCapturePrepareFailureReason },
  text: AudioReadinessText,
): string {
  const step = failure.step === 'recorder'
    ? text.prepareStepRecorder
    : failure.step === 'transcription_engine'
      ? text.prepareStepTranscriptionEngine
      : text.prepareStepTranscriptionModel;
  const reason = (() => {
    switch (failure.reason) {
      case 'missing_bundled':
        return text.prepareReasonMissingBundled;
      case 'os_too_old':
        return text.prepareReasonOsTooOld;
      case 'asset_unavailable':
        return text.prepareReasonAssetUnavailable;
      case 'checksum_mismatch':
        return text.prepareReasonChecksumMismatch;
      case 'disk_full':
        return text.prepareReasonDiskFull;
      case 'permission_denied':
        return text.prepareReasonPermissionDenied;
      case 'download_failed':
        return text.prepareReasonDownloadFailed;
    }
  })();
  return interpolate(text.prepareFailedTemplate, { step, reason });
}

export const NativeDesktopEmptyView: React.FC<{
  message: string;
  icon: React.ReactNode;
}> = ({ message, icon }) => {
  return (
    <div className="flex items-center justify-center h-full text-zinc-600">
      <div className="text-center">
        {icon}
        <div className="text-sm">{message}</div>
      </div>
    </div>
  );
};

export function getAudioCaptureReadiness(
  status: AudioCaptureStatus | null,
  mode: AudioCaptureMode,
  failedCode?: AudioCaptureMissingPrerequisiteCode | null,
) {
  const missing = computeMissingAudioPrerequisites(status, mode, failedCode);
  const intelUnsupported =
    status?.prerequisites?.oneClickPrepareSupported === false
    || status?.prerequisites?.voiceDetection === 'unsupported'
    || missing.includes('voice_detection_unsupported');

  const displayMissing = !status?.capturing && intelUnsupported && !missing.includes('voice_detection_unsupported')
    ? [...missing, 'voice_detection_unsupported' as const]
    : missing;

  const recordingBlocked = missing.includes('recorder_missing');
  const canOfferDefaultModel = !intelUnsupported && !status?.capturing
    && status?.prerequisites?.transcriptionEngine === 'ready'
    && status.prerequisites.canPrepareDefaultTranscriptionModel === true;
  return { displayMissing, intelUnsupported, recordingBlocked, canOfferDefaultModel };
}

/** 桌面采集页会不会给出「一键准备」按钮——页面自己的按钮和语音输入错误卡共用这一条判据。 */
function offersAudioCapturePrepare(
  readiness: ReturnType<typeof getAudioCaptureReadiness>,
  hasPrepareFailure: boolean,
): boolean {
  return !readiness.intelUnsupported && (
    readiness.canOfferDefaultModel
    || hasPrepareFailure
    || readiness.displayMissing.some((code) => PREPARABLE_CODES.has(code))
  );
}

/**
 * 语音输入缺转写程序或默认语音模型时，打开桌面采集页按「一键准备」能不能补齐。
 * 页面得给出按钮：Intel Mac 不给；已有 Qwen 识别时页面认为转写已就绪、也可能不给。
 * 准备流程第一步要麦克风录音组件，缺了会在那一步失败，同样算补不齐。
 * 有麦克风组件时录音模式不影响这条判据，所以按麦克风模式算。
 */
export function desktopPrepareCanFixLocalTranscription(status: AudioCaptureStatus | null): boolean {
  if (status?.prerequisites?.recorder.microphone !== 'ready') return false;
  return offersAudioCapturePrepare(getAudioCaptureReadiness(status, 'microphone'), false);
}

export const AudioCaptureReadinessLine: React.FC<{
  readiness: ReturnType<typeof getAudioCaptureReadiness>;
  prepareFailure?: { step: AudioCapturePrepareStep; reason: AudioCapturePrepareFailureReason } | null;
  preparing?: boolean;
  text: AudioReadinessText;
  onRecheck: () => void;
  onPrepare?: () => void;
}> = ({ readiness, prepareFailure, preparing = false, text, onRecheck, onPrepare }) => {
  const { displayMissing, intelUnsupported, recordingBlocked } = readiness;
  const activeFailure = intelUnsupported ? null : (prepareFailure ?? null);
  const offerDefaultModel = readiness.canOfferDefaultModel && Boolean(onPrepare);
  if (displayMissing.length === 0 && !activeFailure && !offerDefaultModel) return null;

  const showPrepareButton = Boolean(onPrepare) && offersAudioCapturePrepare(readiness, Boolean(activeFailure));

  return (
    <div
      data-testid="audio-capture-readiness"
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-zinc-800/50 px-5 py-1.5 text-[11px] text-badge-warning shrink-0"
    >
      <div className="flex flex-col gap-0.5">
        {displayMissing.map((code) => (
          <span key={code} data-prerequisite-code={code}>
            {messageForCode(code, text, intelUnsupported, Boolean(activeFailure), recordingBlocked)}
          </span>
        ))}
        {offerDefaultModel ? (
          <span>{interpolate(text.defaultTranscriptionModelAvailable, {
            action: activeFailure ? text.retry : text.prepare,
          })}</span>
        ) : null}
        {activeFailure ? (
          <span
            data-testid="audio-capture-prepare-failure"
            data-prepare-step={activeFailure.step}
            data-prepare-reason={activeFailure.reason}
            className="text-badge-danger"
          >
            {formatPrepareFailure(activeFailure, text)}
          </span>
        ) : null}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {showPrepareButton ? (
          <SecondaryButton
            type="button"
            size="sm"
            data-testid="audio-capture-prepare-btn"
            loading={preparing}
            disabled={preparing}
            onClick={onPrepare}
          >
            {preparing ? text.preparing : activeFailure ? text.retry : text.prepare}
          </SecondaryButton>
        ) : null}
        <GhostButton type="button" size="sm" disabled={preparing} onClick={onRecheck}>
          {text.recheck}
        </GhostButton>
      </div>
    </div>
  );
};
