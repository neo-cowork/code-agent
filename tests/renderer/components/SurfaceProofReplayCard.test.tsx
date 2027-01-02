// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SurfaceProofReplayManifestV1 } from '../../../src/shared/contract/surfaceProofReplay';
import { SurfaceProofReplayCard } from '../../../src/renderer/components/features/surfaceExecution/SurfaceProofReplayCard';
import { getSurfaceExecutionTranslations, surfaceExecutionZh } from '../../../src/renderer/i18n/surfaceExecution';

const SAMPLE_PNG_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SAMPLE_PNG_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeManifest(overrides: Partial<SurfaceProofReplayManifestV1> = {}): SurfaceProofReplayManifestV1 {
  return {
    version: 1,
    conversationId: 'conv-1',
    surfaceSessionId: 'surf-1',
    surface: 'browser',
    startedAtMs: 1_000,
    endedAtMs: 5_000,
    totalDurationMs: 4_000,
    totalCapturedSteps: 3,
    skippedSensitiveCount: 2,
    dedupedCount: 1,
    keyframes: [
      {
        stepIndex: 0,
        frameId: 'proof-frame-1',
        capturedAtMs: 1_000,
        elapsedMs: 0,
        actionLabel: '打开首页',
        targetSummary: 'example.test',
        verificationState: 'captured',
        redactionStatus: 'clean',
        previewRef: SAMPLE_PNG_A,
        width: 1280,
        height: 720,
        bytes: 100,
      },
      {
        stepIndex: 1,
        frameId: 'proof-frame-2',
        capturedAtMs: 3_000,
        elapsedMs: 2_000,
        actionLabel: '点击提交',
        targetSummary: '表单页 · example.test',
        verificationState: 'verified',
        redactionStatus: 'clean',
        previewRef: SAMPLE_PNG_B,
        width: 1280,
        height: 720,
        bytes: 120,
      },
      {
        stepIndex: 2,
        frameId: 'proof-frame-3',
        capturedAtMs: 5_000,
        elapsedMs: 4_000,
        actionLabel: '校验结果',
        targetSummary: '结果页 · example.test',
        verificationState: 'failed',
        redactionStatus: 'blocked',
        bytes: 0,
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('SurfaceProofReplayCard', () => {
  it('renders nothing when manifest has no keyframes', () => {
    const { container } = render(
      <SurfaceProofReplayCard
        scope={{ conversationId: 'conv-1', surfaceSessionId: 'surf-1' }}
        copy={surfaceExecutionZh}
        language="zh"
        initialManifest={makeManifest({ keyframes: [] })}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('supports prev/next navigation, scrubber, step markers, speed toggle, and redacted frame notice', () => {
    render(
      <SurfaceProofReplayCard
        scope={{ conversationId: 'conv-1', surfaceSessionId: 'surf-1' }}
        copy={surfaceExecutionZh}
        language="zh"
        initialManifest={makeManifest()}
      />,
    );

    expect(screen.getByTestId('surface-proof-replay-card')).toBeTruthy();
    expect(screen.getByTestId('surface-proof-replay-duration').textContent).toContain('4');
    expect(screen.getByTestId('surface-proof-replay-skipped').textContent).toContain('2');
    expect(screen.getByTestId('surface-proof-replay-verification').getAttribute('data-state')).toBe('captured');
    expect(screen.getByTestId('surface-proof-replay-image').getAttribute('src')).toBe(SAMPLE_PNG_A);

    // Step forward via Next button
    fireEvent.click(screen.getByTestId('surface-proof-replay-next'));
    expect(screen.getByTestId('surface-proof-replay-verification').getAttribute('data-state')).toBe('verified');
    expect(screen.getByTestId('surface-proof-replay-image').getAttribute('src')).toBe(SAMPLE_PNG_B);

    // Jump to redacted final step via marker
    const markers = screen.getAllByTestId('surface-proof-replay-marker');
    expect(markers).toHaveLength(3);
    fireEvent.click(markers[2]);
    expect(screen.getByTestId('surface-proof-replay-verification').getAttribute('data-state')).toBe('failed');
    expect(screen.getByTestId('surface-proof-replay-redacted')).toBeTruthy();

    // Scrub back to first frame
    const scrubber = screen.getByTestId('surface-proof-replay-scrubber') as HTMLInputElement;
    fireEvent.change(scrubber, { target: { value: '0' } });
    expect(screen.getByTestId('surface-proof-replay-image').getAttribute('src')).toBe(SAMPLE_PNG_A);

    // Speed cycles 1× -> 2× -> 4× -> 1×
    const speedBtn = screen.getByTestId('surface-proof-replay-speed');
    expect(speedBtn.textContent).toBe('1×');
    fireEvent.click(speedBtn);
    expect(speedBtn.textContent).toBe('2×');
    fireEvent.click(speedBtn);
    expect(speedBtn.textContent).toBe('4×');
    fireEvent.click(speedBtn);
    expect(speedBtn.textContent).toBe('1×');
  });

  it('auto-advances during playback and stops at the last frame', () => {
    vi.useFakeTimers();
    const copy = getSurfaceExecutionTranslations('en');
    render(
      <SurfaceProofReplayCard
        scope={{ conversationId: 'conv-1', surfaceSessionId: 'surf-1' }}
        copy={copy}
        language="en"
        initialManifest={makeManifest()}
      />,
    );

    // Switch to 2× (600ms per step) and press Play
    fireEvent.click(screen.getByTestId('surface-proof-replay-speed'));
    fireEvent.click(screen.getByTestId('surface-proof-replay-toggle'));

    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByTestId('surface-proof-replay-verification').getAttribute('data-state')).toBe('verified');

    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(screen.getByTestId('surface-proof-replay-verification').getAttribute('data-state')).toBe('failed');
    expect(screen.getByTestId('surface-proof-replay-toggle').getAttribute('aria-pressed')).toBe('false');
  });

  it('fetches opaque surface-frame:// previews and caches them across scrubs', async () => {
    const fetchFrame = vi.fn(async (request: { assetRef: string }) => ({
      version: 1 as const,
      assetRef: request.assetRef,
      mimeType: 'image/png' as const,
      dataUrl: SAMPLE_PNG_B,
      bytes: 120,
      sha256: 'a'.repeat(64),
    }));

    render(
      <SurfaceProofReplayCard
        scope={{ conversationId: 'conv-1', surfaceSessionId: 'surf-1' }}
        copy={surfaceExecutionZh}
        language="zh"
        fetchFrame={fetchFrame}
        initialManifest={makeManifest({
          keyframes: [
            {
              stepIndex: 0,
              frameId: 'f1',
              capturedAtMs: 1_000,
              elapsedMs: 0,
              actionLabel: '观察',
              targetSummary: 'example.test',
              verificationState: 'captured',
              redactionStatus: 'clean',
              previewRef: 'surface-frame://frame-1',
              bytes: 100,
            },
            {
              stepIndex: 1,
              frameId: 'f2',
              capturedAtMs: 2_000,
              elapsedMs: 1_000,
              actionLabel: '点击',
              targetSummary: 'example.test',
              verificationState: 'verified',
              redactionStatus: 'clean',
              previewRef: SAMPLE_PNG_A,
              bytes: 100,
            },
          ],
        })}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('surface-proof-replay-image').getAttribute('src')).toBe(SAMPLE_PNG_B);
    });
    expect(fetchFrame).toHaveBeenCalledTimes(1);

    // Move away and back — should reuse cache instead of refetching
    fireEvent.click(screen.getByTestId('surface-proof-replay-next'));
    fireEvent.click(screen.getByTestId('surface-proof-replay-prev'));
    await waitFor(() => {
      expect(screen.getByTestId('surface-proof-replay-image').getAttribute('src')).toBe(SAMPLE_PNG_B);
    });
    expect(fetchFrame).toHaveBeenCalledTimes(1);
  });
});
