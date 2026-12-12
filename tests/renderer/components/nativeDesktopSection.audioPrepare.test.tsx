// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import type {
  AudioCapturePrerequisites,
  AudioCaptureStatus,
  PrepareAudioCaptureResult,
} from '../../../src/shared/contract/audioCapture';
import type * as NativeDesktop from '../../../src/renderer/services/nativeDesktop';

const services = vi.hoisted(() => ({
  getAudioCaptureStatus: vi.fn<() => Promise<AudioCaptureStatus | null>>(),
  prepareAudioCapture: vi.fn<() => Promise<PrepareAudioCaptureResult>>(),
  clearAudioRecordings: vi.fn(),
  getNativeDesktopCollectorStatus: vi.fn(async () => ({ running: false })),
  listRecentNativeDesktopEvents: vi.fn(async () => []),
  listAudioSegments: vi.fn<typeof NativeDesktop.listAudioSegments>(async () => []),
  startNativeDesktopCollector: vi.fn(),
  stopNativeDesktopCollector: vi.fn(),
  startAudioCapture: vi.fn(),
  stopAudioCapture: vi.fn(),
}));

const facade = vi.hoisted(() => ({
  openNativePath: vi.fn(async () => undefined),
}));

const i18nState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => (i18nState.language === 'en'
    ? { t: en, language: 'en' }
    : { t: zh, language: 'zh' }),
}));

vi.mock('../../../src/renderer/services/nativeDesktop', () => ({
  getAudioCaptureStatus: () => services.getAudioCaptureStatus(),
  prepareAudioCapture: () => services.prepareAudioCapture(),
  clearAudioRecordings: () => services.clearAudioRecordings(),
  getNativeDesktopCollectorStatus: () => services.getNativeDesktopCollectorStatus(),
  listRecentNativeDesktopEvents: () => services.listRecentNativeDesktopEvents(),
  listAudioSegments: (from: number, to: number) => services.listAudioSegments(from, to),
  startNativeDesktopCollector: () => services.startNativeDesktopCollector(),
  stopNativeDesktopCollector: () => services.stopNativeDesktopCollector(),
  startAudioCapture: (mode: 'microphone' | 'system-audio' | 'meeting') => services.startAudioCapture(mode),
  stopAudioCapture: () => services.stopAudioCapture(),
}));

vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({
  openNativePath: facade.openNativePath,
}));

import { NativeDesktopSection } from '../../../src/renderer/components/features/settings/sections/NativeDesktopSection';

const JARGON_RE = /OpenChronicle|sox|ffmpeg|VAD|ASR|whisper|onnx|brew|npm|\/opt\/|\/usr\//i;

function makeStatus(overrides: Partial<AudioCapturePrerequisites> = {}, capturing = false): AudioCaptureStatus {
  const prerequisites: AudioCapturePrerequisites = {
    recorder: { microphone: 'ready', systemAudio: 'ready' },
    transcriptionEngine: 'ready',
    voiceDetection: 'ready',
    missing: [],
    oneClickPrepareSupported: true,
    ...overrides,
  };
  return {
    capturing,
    captureMode: 'microphone',
    vadReady: capturing,
    soxAvailable: prerequisites.recorder.microphone === 'ready',
    systemAudioAvailable: prerequisites.recorder.systemAudio === 'ready',
    asrEngine: prerequisites.transcriptionEngine === 'ready' ? 'whisper-cpp' : 'none',
    powerMode: 'full',
    totalSegments: 0,
    audioDir: '/tmp/audio',
    queueLength: 0,
    prerequisites,
    missingPrerequisites: prerequisites.missing,
  };
}

describe('NativeDesktopSection one-click prepare, retry, hint copy, and Intel Mac hiding', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    services.getNativeDesktopCollectorStatus.mockResolvedValue({ running: false });
    services.listRecentNativeDesktopEvents.mockResolvedValue([]);
    services.listAudioSegments.mockResolvedValue([]);
  });

  afterEach(cleanup);

  it('points missing hints to 一键准备 / Prepare with zero jargon or paths in zh and en', () => {
    for (const [lang, copy, label] of [
      ['zh', zh.settings.nativeDesktop.audioReadiness, '一键准备'],
      ['en', en.settings.nativeDesktop.audioReadiness, 'Prepare'],
    ] as const) {
      expect(copy.prepare, `${lang} prepare`).toBe(label);
      expect(copy.recorderMissing, `${lang} recorderMissing`).toContain(label);
      expect(copy.transcriptionEngineMissing, `${lang} transcriptionEngineMissing`).toContain(label);
      expect(copy.transcriptionModelMissing, `${lang} transcriptionModelMissing`).toContain(label);
      for (const value of Object.values(copy)) {
        expect(value, `${lang} copy value`).not.toMatch(JARGON_RE);
      }
      expect(copy.recorderMissingManual).not.toContain(label);
      expect(copy.transcriptionEngineMissingManual).not.toContain(label);
      expect(copy.transcriptionModelMissingManual).not.toContain(label);
    }
  });

  for (const language of ['zh', 'en'] as const) {
    describe(language, () => {
      beforeEach(() => { i18nState.language = language; });
      const desktopText = (language === 'zh' ? zh : en).settings.nativeDesktop;
      const text = desktopText.audioReadiness;

      it('offers Prepare for same-size corruption and clears the bar after repair', async () => {
        services.getAudioCaptureStatus.mockResolvedValue(makeStatus({
          transcriptionEngine: 'missing',
          missing: ['transcription_model_missing'],
          canPrepareDefaultTranscriptionModel: true,
        }));
        services.prepareAudioCapture.mockResolvedValueOnce({ ok: true, status: makeStatus() });
        render(React.createElement(NativeDesktopSection));
        const bar = await screen.findByTestId('audio-capture-readiness');
        expect(bar.textContent).toContain(text.transcriptionModelMissing);
        expect(bar.textContent).not.toContain(text.defaultTranscriptionModelAvailable.replace('{action}', text.prepare));
        fireEvent.click(screen.getByRole('button', { name: text.prepare }));
        await waitFor(() => expect(screen.queryByTestId('audio-capture-readiness')).toBeNull());
        expect(services.prepareAudioCapture).toHaveBeenCalledTimes(1);
      });

      it('offers the default model alongside working transcription and updates the hint on retry', async () => {
        const fallbackStatus = makeStatus({ canPrepareDefaultTranscriptionModel: true });
        services.getAudioCaptureStatus.mockResolvedValue(fallbackStatus);
        services.prepareAudioCapture
          .mockResolvedValueOnce({
            ok: false,
            step: 'transcription_model',
            reason: 'download_failed',
            status: fallbackStatus,
          })
          .mockResolvedValueOnce({ ok: true, status: makeStatus() });

        render(React.createElement(NativeDesktopSection));
        const readiness = await screen.findByTestId('audio-capture-readiness');
        expect(readiness.textContent).toContain(text.defaultTranscriptionModelAvailable.replace('{action}', text.prepare));
        expect(readiness.contains(screen.getByRole('button', { name: text.recheck }))).toBe(true);

        fireEvent.click(screen.getByRole('button', { name: text.prepare }));
        const failure = await screen.findByTestId('audio-capture-prepare-failure');
        expect(failure.textContent).toContain(text.prepareReasonDownloadFailed);
        expect(readiness.textContent).toContain(text.defaultTranscriptionModelAvailable.replace('{action}', text.retry));

        fireEvent.click(screen.getByRole('button', { name: text.retry }));
        await waitFor(() => expect(screen.queryByTestId('audio-capture-readiness')).toBeNull());
      });

      it('shows Prepare beside Re-check, surfaces step+reason + Retry on model failure after engine succeeds, and clears on Retry success', async () => {
        services.getAudioCaptureStatus.mockResolvedValue(makeStatus({
          transcriptionEngine: 'missing',
          missing: ['transcription_engine_missing'],
        }));
        const afterEngineStatus = makeStatus({
          transcriptionEngine: 'missing',
          missing: ['transcription_model_missing'],
        });
        const readyStatus = makeStatus();

        let resolveFirstPrepare!: (value: PrepareAudioCaptureResult) => void;
        services.prepareAudioCapture
          .mockImplementationOnce(() => new Promise<PrepareAudioCaptureResult>((resolve) => {
            resolveFirstPrepare = resolve;
          }))
          .mockResolvedValueOnce({ ok: true, status: readyStatus });

        const { container } = render(React.createElement(NativeDesktopSection));
        const section = container.firstElementChild as HTMLElement;
        const readiness = await screen.findByTestId('audio-capture-readiness');
        expect(readiness.textContent).toContain(text.transcriptionEngineMissing);

        const prepareBtn = screen.getByRole('button', { name: text.prepare }) as HTMLButtonElement;
        const recheckBtn = screen.getByRole('button', { name: text.recheck }) as HTMLButtonElement;
        expect(readiness.contains(prepareBtn)).toBe(true);
        expect(readiness.contains(recheckBtn)).toBe(true);

        fireEvent.click(prepareBtn);
        await waitFor(() => {
          expect(screen.getByTestId('audio-capture-prepare-btn').textContent).toContain(text.preparing);
          expect((screen.getByTestId('audio-capture-prepare-btn') as HTMLButtonElement).disabled).toBe(true);
        });

        resolveFirstPrepare({
          ok: false,
          step: 'transcription_model',
          reason: 'checksum_mismatch',
          status: afterEngineStatus,
        });

        const failureEl = await screen.findByTestId('audio-capture-prepare-failure');
        expect(failureEl.getAttribute('data-prepare-step')).toBe('transcription_model');
        expect(failureEl.getAttribute('data-prepare-reason')).toBe('checksum_mismatch');
        expect(failureEl.textContent).toContain(text.prepareStepTranscriptionModel);
        expect(failureEl.textContent).toContain(text.prepareReasonChecksumMismatch);
        expect(readiness.querySelector('[data-prerequisite-code="transcription_model_missing"]')?.textContent)
          .toContain(text.retry);
        expect(readiness.textContent).not.toContain(text.transcriptionModelMissing);
        expect(section.textContent).not.toMatch(JARGON_RE);

        const retryBtn = screen.getByRole('button', { name: text.retry });
        fireEvent.click(retryBtn);

        await waitFor(() => {
          expect(screen.queryByTestId('audio-capture-readiness')).toBeNull();
        });
        expect(services.prepareAudioCapture).toHaveBeenCalledTimes(2);
      });

      it('shows recorder and engine step failures cleanly without jargon', async () => {
        const missingRecorder = makeStatus({
          recorder: { microphone: 'missing', systemAudio: 'missing' },
          transcriptionEngine: 'missing',
          missing: ['recorder_missing', 'transcription_engine_missing'],
        });
        services.getAudioCaptureStatus.mockResolvedValue(missingRecorder);
        services.prepareAudioCapture
          .mockResolvedValueOnce({
            ok: false,
            step: 'recorder',
            reason: 'missing_bundled',
            status: missingRecorder,
          })
          .mockResolvedValueOnce({
            ok: false,
            step: 'transcription_engine',
            reason: 'os_too_old',
            status: makeStatus({
              transcriptionEngine: 'missing',
              missing: ['transcription_engine_missing'],
            }),
          });

        const { container } = render(React.createElement(NativeDesktopSection));
        const readiness = await screen.findByTestId('audio-capture-readiness');
        expect(readiness.textContent).toContain(text.recorderMissing);
        expect(readiness.textContent).toContain(text.transcriptionEngineMissing);

        fireEvent.click(screen.getByRole('button', { name: text.prepare }));
        const recorderFail = await screen.findByTestId('audio-capture-prepare-failure');
        expect(recorderFail.textContent).toContain(text.prepareStepRecorder);
        expect(recorderFail.textContent).toContain(text.prepareReasonMissingBundled);
        for (const code of ['recorder_missing', 'transcription_engine_missing']) {
          const hint = readiness.querySelector(`[data-prerequisite-code="${code}"]`);
          expect(hint?.textContent).toContain(text.retry);
          expect(hint?.textContent).not.toContain(text.prepare);
        }
        expect(container.textContent).not.toMatch(JARGON_RE);

        fireEvent.click(screen.getByRole('button', { name: text.retry }));
        await waitFor(() => {
          expect(screen.getByTestId('audio-capture-prepare-failure').getAttribute('data-prepare-step')).toBe('transcription_engine');
        });
        expect(screen.getByTestId('audio-capture-prepare-failure').textContent).toContain(text.prepareStepTranscriptionEngine);
        expect(screen.getByTestId('audio-capture-prepare-failure').textContent).toContain(text.prepareReasonOsTooOld);
        expect(readiness.querySelector('[data-prerequisite-code="transcription_engine_missing"]')?.textContent)
          .toContain(text.retry);
        expect(readiness.textContent).not.toContain(text.transcriptionEngineMissing);
        expect(container.textContent).not.toMatch(JARGON_RE);
      });

      for (const [label, missingCode, expectedCopy] of [
        ['transcription_engine_missing', 'transcription_engine_missing', text.transcriptionEngineMissing],
        ['transcription_model_missing', 'transcription_model_missing', text.transcriptionModelMissing],
      ] as const) {
        it(`does not claim recording works when recorder_missing and ${label} appear together initially`, async () => {
          services.getAudioCaptureStatus.mockResolvedValue(makeStatus({
            recorder: { microphone: 'missing', systemAudio: 'missing' },
            transcriptionEngine: 'missing',
            missing: ['recorder_missing', missingCode],
          }));

          const { container } = render(React.createElement(NativeDesktopSection));
          const readiness = await screen.findByTestId('audio-capture-readiness');

          const recorderHint = readiness.querySelector('[data-prerequisite-code="recorder_missing"]')?.textContent ?? '';
          const transcriptionHint = readiness.querySelector(`[data-prerequisite-code="${missingCode}"]`)?.textContent ?? '';
          expect(recorderHint).toBe(text.recorderMissing);
          expect(transcriptionHint).toBe(expectedCopy);
          expect(recorderHint).toContain(text.prepare);
          expect(transcriptionHint).toContain(text.prepare);
          expect(readiness.textContent).not.toMatch(/可以录音|Recording works/i);
          expect(screen.getByRole('button', { name: text.prepare })).toBeTruthy();
          expect(screen.getByRole('button', { name: text.recheck })).toBeTruthy();
          expect(container.textContent).not.toMatch(JARGON_RE);
        });
      }

      for (const [missingCode, blockedCopy, availableCopy] of [
        ['transcription_engine_missing', text.transcriptionEngineMissingManualRecordingBlocked, text.transcriptionEngineMissingManual],
        ['transcription_model_missing', text.transcriptionModelMissingManualRecordingBlocked, text.transcriptionModelMissingManual],
      ] as const) {
        it(`shows Intel manual readiness for ${missingCode} before and after the recorder becomes available on Re-check`, async () => {
          const readyRecorder = makeStatus({
            transcriptionEngine: 'missing',
            voiceDetection: 'unsupported',
            missing: [missingCode, 'voice_detection_unsupported'],
            oneClickPrepareSupported: false,
          });
          services.getAudioCaptureStatus.mockResolvedValue(makeStatus({
            ...readyRecorder.prerequisites,
            recorder: { microphone: 'missing', systemAudio: 'missing' },
            missing: ['recorder_missing', missingCode, 'voice_detection_unsupported'],
          }));

          const { container } = render(React.createElement(NativeDesktopSection));
          const readiness = await screen.findByTestId('audio-capture-readiness');
          const recorderRow = () => readiness.querySelector('[data-prerequisite-code="recorder_missing"]');
          const transcriptionRow = () => readiness.querySelector(`[data-prerequisite-code="${missingCode}"]`);
          const expectManualControls = () => {
            expect(screen.queryByTestId('audio-capture-prepare-btn')).toBeNull();
            expect(screen.queryByRole('button', { name: text.prepare })).toBeNull();
            expect(screen.queryByRole('button', { name: text.retry })).toBeNull();
            expect(readiness.textContent).toContain(text.voiceDetectionUnsupported);
          };

          expect(recorderRow()?.textContent).toBe(text.recorderMissingManual);
          expect(transcriptionRow()?.textContent).toBe(blockedCopy);
          expect(container.textContent).not.toMatch(/可以录音|Recording works/i);
          expect(screen.queryByText(desktopText.emptyDay, { exact: true })).toBeNull();
          expect(screen.getByText(desktopText.emptyDayRecordingBlocked, { exact: true })).toBeTruthy();
          expect(readiness.textContent).not.toContain(text.recorderMissing);
          expectManualControls();
          expect(container.textContent).not.toMatch(JARGON_RE);

          const requestsBeforeClick = services.getAudioCaptureStatus.mock.calls.length;
          services.getAudioCaptureStatus.mockResolvedValue(readyRecorder);
          fireEvent.click(screen.getByRole('button', { name: text.recheck }));
          await waitFor(() => expect(transcriptionRow()?.textContent).toBe(availableCopy));
          expect(services.getAudioCaptureStatus).toHaveBeenCalledTimes(requestsBeforeClick + 1);
          expect(recorderRow()).toBeNull();
          expect(screen.getByText(desktopText.emptyDay, { exact: true })).toBeTruthy();
          expect(screen.queryByText(desktopText.emptyDayRecordingBlocked, { exact: true })).toBeNull();
          expect(readiness.textContent).not.toContain(text.transcriptionEngineMissing);
          expect(readiness.textContent).not.toContain(text.transcriptionModelMissing);
          expectManualControls();
          expect(container.textContent).not.toMatch(JARGON_RE);
        });
      }
    });
  }
});
