// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { useAppStore } from '../../../src/renderer/stores/appStore';

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

it.each([
  [false, 'Return to this prompt'],
  [true, 'You can return to this prompt when the turn finishes'],
])('localizes the prompt rewind action in English (disabled=%s)', (rewindDisabled, title) => {
  useAppStore.setState({ language: 'en' });
  render(
    <TraceNodeRenderer
      node={{
        id: 'user-rewind',
        type: 'user',
        content: 'Remind me to call the dentist tomorrow at 9am',
        timestamp: 324,
      }}
      onRewindUserPrompt={vi.fn()}
      rewindDisabled={rewindDisabled}
    />,
  );

  const button = screen.getByTitle(title);
  expect(button.getAttribute('aria-label')).toBe('Return to this prompt');
  expect(button.hasAttribute('disabled')).toBe(rewindDisabled);
});
