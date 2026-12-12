// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TraceNode } from '../../../src/shared/contract/trace';
import { TraceNodeRenderer } from '../../../src/renderer/components/features/chat/TraceNodeRenderer';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const USER_NODE: TraceNode = {
  id: 'user-prompt-1',
  type: 'user',
  content: 'Write 120 numbered fictional garden names in English.',
  timestamp: 100,
};

const STEERED_ASSISTANT_NODE: TraceNode = {
  id: 'assistant-partial-1',
  type: 'assistant_text',
  content: '1. Moonlit Glasshouse — A quiet glass garden where silver ferns bloom at dusk.\n\n[已被新消息打断]',
  timestamp: 101,
};

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('TraceNodeRenderer steered interruption tail and rewind hint i18n', () => {
  it('renders English rewind tooltip/aria-label and replaces the trailing steer marker in English UI', () => {
    useAppStore.setState({ language: 'en' });

    const { container, rerender } = render(
      <>
        <TraceNodeRenderer node={USER_NODE} onRewindUserPrompt={vi.fn()} />
        <TraceNodeRenderer node={STEERED_ASSISTANT_NODE} />
      </>,
    );

    const rewindButton = screen.getByRole('button', { name: 'Return to this prompt' });
    expect(rewindButton.getAttribute('aria-label')).toBe('Return to this prompt');
    expect(rewindButton.getAttribute('title')).toBe('Return to this prompt');

    const assistantNode = container.querySelector('[aria-label="Assistant message"]');
    expect(assistantNode).not.toBeNull();
    expect(assistantNode?.textContent).toContain('[Interrupted by a new message]');
    expect(assistantNode?.textContent).not.toContain('[已被新消息打断]');
    expect(assistantNode?.textContent).not.toMatch(/[\u4e00-\u9fff]/u);

    rerender(
      <>
        <TraceNodeRenderer node={USER_NODE} onRewindUserPrompt={vi.fn()} rewindDisabled={true} />
        <TraceNodeRenderer node={STEERED_ASSISTANT_NODE} />
      </>,
    );

    const disabledRewindButton = screen.getByRole('button', { name: 'Return to this prompt' });
    expect(disabledRewindButton.getAttribute('aria-label')).toBe('Return to this prompt');
    expect(disabledRewindButton.getAttribute('title')).toBe(
      'You can return to this prompt when the turn finishes',
    );
    expect(disabledRewindButton.hasAttribute('disabled')).toBe(true);
  });

  it('keeps Chinese rewind tooltip/aria-label and trailing steer marker in Chinese UI', () => {
    useAppStore.setState({ language: 'zh' });

    const { container, rerender } = render(
      <>
        <TraceNodeRenderer node={USER_NODE} onRewindUserPrompt={vi.fn()} />
        <TraceNodeRenderer node={STEERED_ASSISTANT_NODE} />
      </>,
    );

    const rewindButton = screen.getByRole('button', { name: '回到这条提示词' });
    expect(rewindButton.getAttribute('aria-label')).toBe('回到这条提示词');
    expect(rewindButton.getAttribute('title')).toBe('回到这条提示词');

    expect(container.textContent).toContain('[已被新消息打断]');
    expect(container.textContent).not.toContain('[Interrupted by a new message]');

    rerender(
      <>
        <TraceNodeRenderer node={USER_NODE} onRewindUserPrompt={vi.fn()} rewindDisabled={true} />
        <TraceNodeRenderer node={STEERED_ASSISTANT_NODE} />
      </>,
    );

    const disabledRewindButton = screen.getByRole('button', { name: '回到这条提示词' });
    expect(disabledRewindButton.getAttribute('aria-label')).toBe('回到这条提示词');
    expect(disabledRewindButton.getAttribute('title')).toBe('会话运行中，暂不能回退');
    expect(disabledRewindButton.hasAttribute('disabled')).toBe(true);
  });

  it('leaves non-trailing occurrences of the marker untouched in body text', () => {
    useAppStore.setState({ language: 'en' });

    const midBodyNode: TraceNode = {
      id: 'assistant-mid-body',
      type: 'assistant_text',
      content: 'The literal token [已被新消息打断] appears mid-sentence and is followed by normal text.',
      timestamp: 102,
    };

    const { container } = render(<TraceNodeRenderer node={midBodyNode} />);
    expect(container.textContent).toContain('The literal token [已被新消息打断] appears mid-sentence');
    expect(container.textContent).not.toContain('[Interrupted by a new message]');
  });
});
