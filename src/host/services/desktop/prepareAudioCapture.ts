import type {
  AudioCapturePrepareFailureReason,
  AudioCapturePrepareStep,
  PrepareAudioCaptureResult,
} from '@shared/contract/audioCapture';
import { meetsMinDarwinRelease, RUNTIME_ASSET_DEFINITIONS } from '../../runtime/runtimeAssetRegistry';
import { prepareRuntimeAssetOnDemand } from '../cloud/updateService';
import { createLogger } from '../infra/logger';
import { findWhisperBinary, hasWhisperModel } from '../media/whisperBinary';
import { downloadDefaultWhisperModel, WHISPER_MODEL_HASH_MISMATCH } from '../media/whisperModelDownload';
import { getAudioCaptureStatus } from './desktopAudioCapture';
import { findMicrophoneRecorder } from './microphoneRecorder';

const logger = createLogger('AudioCapturePrepare');
const MANAGED_WHISPER_ASSET_ID = 'whisper-cli';

let inFlightPrepare: Promise<PrepareAudioCaptureResult> | null = null;

function extractErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const record = error as { code?: unknown; cause?: unknown };
  if (typeof record.code === 'string') return record.code;
  if (record.cause && typeof record.cause === 'object') {
    const causeCode = (record.cause as { code?: unknown }).code;
    if (typeof causeCode === 'string') return causeCode;
  }
  return undefined;
}

function classifyPrepareError(
  error: unknown,
  step: AudioCapturePrepareStep,
): AudioCapturePrepareFailureReason {
  const code = extractErrorCode(error);
  const message = error instanceof Error ? error.message : String(error);

  if (
    step === 'transcription_engine'
    && /unavailable|not distributed|missing archiveSha256|missing a valid sha256|not initialized/i.test(message)
  ) {
    return 'asset_unavailable';
  }
  if (
    message === WHISPER_MODEL_HASH_MISMATCH
    || /hash.?mismatch|sha256|checksum|digest mismatch/i.test(message)
  ) {
    return 'checksum_mismatch';
  }
  if (code === 'ENOSPC' || /ENOSPC|no space left/i.test(message)) {
    return 'disk_full';
  }
  if (
    code === 'EACCES'
    || code === 'EPERM'
    || /EACCES|EPERM|permission denied/i.test(message)
  ) {
    return 'permission_denied';
  }
  return 'download_failed';
}

function fail(
  step: AudioCapturePrepareStep,
  reason: AudioCapturePrepareFailureReason,
  error: string,
): PrepareAudioCaptureResult {
  logger.warn('[AudioCapturePrepare] Preparation failed', { step, reason, error });
  return {
    ok: false,
    step,
    reason,
    status: getAudioCaptureStatus(),
  };
}

async function runPrepareAudioCapture(): Promise<PrepareAudioCaptureResult> {
  logger.info('[AudioCapturePrepare] Starting sequential preparation');

  // Step 1: check bundled or installed microphone recorder
  if (findMicrophoneRecorder() === null) {
    return fail('recorder', 'missing_bundled', 'microphone recorder not found');
  }

  // Step 2: check or prepare managed whisper-cli transcription engine
  if (findWhisperBinary() === null) {
    const minDarwinRelease = RUNTIME_ASSET_DEFINITIONS.find(
      (asset) => asset.id === MANAGED_WHISPER_ASSET_ID,
    )?.minDarwinRelease;
    if (!meetsMinDarwinRelease({ minDarwinRelease })) {
      return fail(
        'transcription_engine',
        'os_too_old',
        `darwinRelease below required ${minDarwinRelease ?? 'unknown'}`,
      );
    }
    try {
      await prepareRuntimeAssetOnDemand(MANAGED_WHISPER_ASSET_ID);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return fail('transcription_engine', classifyPrepareError(error, 'transcription_engine'), message);
    }
    if (findWhisperBinary() === null) {
      return fail(
        'transcription_engine',
        'asset_unavailable',
        'whisper-cli binary still not found after preparation',
      );
    }
  } else {
    logger.info('[AudioCapturePrepare] Step skipped (already ready)', { step: 'transcription_engine' });
  }

  // Step 3: check or download verified default speech model
  if (!hasWhisperModel()) {
    try {
      await downloadDefaultWhisperModel();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return fail('transcription_model', classifyPrepareError(error, 'transcription_model'), message);
    }
    if (!hasWhisperModel()) {
      return fail(
        'transcription_model',
        'download_failed',
        'default whisper model still not found after download',
      );
    }
  } else {
    logger.info('[AudioCapturePrepare] Step skipped (already ready)', { step: 'transcription_model' });
  }

  const status = getAudioCaptureStatus();
  logger.info('[AudioCapturePrepare] Preparation succeeded');
  return { ok: true, status };
}

export async function prepareAudioCapture(): Promise<PrepareAudioCaptureResult> {
  if (inFlightPrepare) return inFlightPrepare;
  const run = runPrepareAudioCapture();
  inFlightPrepare = run;
  try {
    return await run;
  } finally {
    inFlightPrepare = null;
  }
}
