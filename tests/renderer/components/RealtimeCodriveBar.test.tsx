// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeCodriveSessionSnapshot } from '@shared/contract/realtimeCodrive';

const invokeDomainMock = vi.fn();
let currentLanguage: 'zh' | 'en' = 'en';

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: (...args: unknown[]) => invokeDomainMock(...args),
  },
}));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ language: currentLanguage }),
}));

import { RealtimeCodriveBar } from '../../../src/renderer/components/features/surfaceExecution/RealtimeCodriveBar';

function makeSnapshot(
  overrides: Partial<RealtimeCodriveSessionSnapshot> = {},
): RealtimeCodriveSessionSnapshot {
  return {
    version: 1,
    conversationId: 'conv-ui-1',
    surfaceSessionId: 'surf-ui-1',
    status: 'driving',
    mode: 'operate',
    speedTier: 'balanced',
    targetFps: 2,
    activeGoal: 'Prepare weekly summary',
    queuedSteerCount: 0,
    pendingSafetyConfirmation: false,
    tutorAnnotationCount: 0,
    budget: {
      framesAccepted: 4,
      framesDeduplicated: 2,
      framesDroppedPrivacy: 1,
      framesDroppedPacing: 1,
      maxFramesPerSession: 360,
      tokensEstimated: 1280,
      maxTokenBudget: 120_000,
      windowFramesBuffered: 4,
      maxWindowFrames: 6,
      zeroRetentionEnforced: true,
    },
    startedAtMs: 1000,
    updatedAtMs: 2500,
    ...overrides,
  };
}

describe('RealtimeCodriveBar', () => {
  beforeEach(() => {
    invokeDomainMock.mockReset();
    currentLanguage = 'en';
  });

  afterEach(() => {
    cleanup();
  });

  it('hides cleanly when hideWhenIdle is set and session is idle', () => {
    const { container } = render(
      <RealtimeCodriveBar
        conversationId="conv-ui-1"
        surfaceSessionId="surf-ui-1"
        initialSnapshot={null}
        hideWhenIdle
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('renders live status, zero-retention badge, mode/speed toggles, text/voice steer, and takeover controls', async () => {
    const driving = makeSnapshot({ status: 'driving', mode: 'operate', speedTier: 'balanced' });
    const steered = makeSnapshot({
      status: 'driving',
      lastSteer: { seq: 1, utterance: 'Focus on the chart section', source: 'text', receivedAtMs: 2600, applied: true },
    });
    const voiceSteered = makeSnapshot({
      status: 'driving',
      lastSteer: { seq: 2, utterance: 'Highlight the revenue row', source: 'voice', receivedAtMs: 2700, applied: true },
    });
    const humanControlled = makeSnapshot({
      status: 'human_control',
      yieldReason: 'user_click',
    });

    invokeDomainMock
      .mockResolvedValueOnce({ version: 1, snapshot: steered })
      .mockResolvedValueOnce({ version: 1, snapshot: voiceSteered })
      .mockResolvedValueOnce({ version: 1, snapshot: humanControlled });

    render(
      <RealtimeCodriveBar
        conversationId="conv-ui-1"
        surfaceSessionId="surf-ui-1"
        initialSnapshot={driving}
        onVoiceCapture={() => 'Highlight the revenue row'}
      />,
    );

    const bar = screen.getByTestId('realtime-codrive-bar');
    expect(bar.getAttribute('data-status')).toBe('driving');
    expect(screen.getByTestId('codrive-status-badge').textContent).toContain('Driving');
    expect(screen.getByTestId('codrive-privacy-badge').textContent).toContain('zero frame retention');
    // Internal IDs must never leak into rendered text
    expect(bar.textContent).not.toContain('conv-ui-1');
    expect(bar.textContent).not.toContain('surf-ui-1');

    // Submit text steer
    const input = screen.getByLabelText('Live steering instruction');
    fireEvent.change(input, { target: { value: 'Focus on the chart section' } });
    fireEvent.click(screen.getByRole('button', { name: 'Steer' }));

    await waitFor(() => expect(screen.getByTestId('codrive-last-steer').textContent).toContain('Focus on the chart section'));

    // Submit voice steer
    fireEvent.click(screen.getByRole('button', { name: 'Voice Steer' }));
    await waitFor(() => expect(screen.getByTestId('codrive-last-steer').textContent).toContain('Highlight the revenue row'));

    // Click Take Over -> human_control with yield notice
    fireEvent.click(screen.getByRole('button', { name: 'Take Over' }));
    await waitFor(() => expect(screen.getByTestId('codrive-yield-notice').textContent).toContain('You have control now'));
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
  });

  it('switches mode and speed tier and displays safety pause notice in Chinese', async () => {
    currentLanguage = 'zh';
    const pausedSafety = makeSnapshot({
      status: 'paused',
      mode: 'operate',
      speedTier: 'careful',
      pendingSafetyConfirmation: true,
    });
    const tutorFast = makeSnapshot({
      status: 'paused',
      mode: 'tutor',
      speedTier: 'fast',
      targetFps: 4,
      pendingSafetyConfirmation: false,
    });

    invokeDomainMock
      .mockResolvedValueOnce({ version: 1, snapshot: { ...pausedSafety, mode: 'tutor', pendingSafetyConfirmation: false } })
      .mockResolvedValueOnce({ version: 1, snapshot: tutorFast });

    render(
      <RealtimeCodriveBar
        conversationId="conv-ui-1"
        surfaceSessionId="surf-ui-1"
        initialSnapshot={pausedSafety}
      />,
    );

    expect(screen.getByTestId('codrive-safety-pause').textContent).toContain('不可逆操作');

    fireEvent.click(screen.getByRole('button', { name: '只标注指导' }));
    await waitFor(() => expect(invokeDomainMock).toHaveBeenCalledWith(
      'domain:surfaceExecution',
      'codriveUpdateConfig',
      {
        version: 1,
        conversationId: 'conv-ui-1',
        surfaceSessionId: 'surf-ui-1',
        mode: 'tutor',
      },
    ));

    fireEvent.click(screen.getByRole('button', { name: '快速' }));
    await waitFor(() => expect(invokeDomainMock).toHaveBeenCalledWith(
      'domain:surfaceExecution',
      'codriveUpdateConfig',
      {
        version: 1,
        conversationId: 'conv-ui-1',
        surfaceSessionId: 'surf-ui-1',
        speedTier: 'fast',
      },
    ));
  });
});
