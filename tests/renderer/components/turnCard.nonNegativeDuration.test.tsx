// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { formatTurnDuration } from '../../../src/renderer/utils/toolStepGrouping';
import { useAppStore } from '../../../src/renderer/stores/appStore';

describe('formatTurnDuration', () => {
  it.each([
    [3_999, '3 秒', '3s'],
    [60_999, '1 分', '1m 0s'],
    [80_999, '1 分 20 秒', '1m 20s'],
  ])('formats %i ms in both UI languages', (ms, zh, en) => {
    expect(formatTurnDuration(ms, 'zh')).toBe(zh);
    expect(formatTurnDuration(ms, 'en')).toBe(en);
  });
});

describe('TurnCard non-negative projected duration', () => {
  afterEach(() => {
    cleanup();
    useAppStore.setState({ disclosureLevel: 'standard', language: 'zh' });
  });

  it.each([
    ['zh', '用时 0 秒'],
    ['en', 'Worked for 0s'],
  ] as const)('renders a non-negative duration in %s when the last node predates the user message', (language, label) => {
    const messages: Message[] = [
      { id: 'user-1', role: 'user', content: '读取并完成', timestamp: 10_000 },
      {
        id: 'assistant-old',
        role: 'assistant',
        content: '完成',
        timestamp: 9_000,
        toolCalls: [{
          id: 'read-old',
          name: 'Read',
          arguments: { file_path: '/work/notes.md' },
          result: { toolCallId: 'read-old', success: true, output: 'ok' },
        }],
      },
    ];
    const projection = projectTurns(messages, 'session-1', false);
    expect(projection.turns).toHaveLength(1);
    expect(projection.turns[0].endTime).toBe(10_000);

    useAppStore.setState({ disclosureLevel: 'simple', language });
    render(<TurnCard turn={projection.turns[0]} />);

    const text = screen.getByRole('button', { name: /用时|Worked for/ }).textContent ?? '';
    expect(text).not.toMatch(/-\s*\d/);
    expect(text).toBe(label);
  });
});
