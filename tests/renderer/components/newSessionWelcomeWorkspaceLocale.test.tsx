// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NewSessionWelcome } from '../../../src/renderer/components/features/chat/NewSessionWelcome';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { deriveSessionWorkbenchSnapshot } from '../../../src/shared/contract/sessionWorkspace';

describe('NewSessionWelcome workspace locale', () => {
  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: 'zh' });
  });

  it.each([
    ['en', 'Inherited: Workspace'],
    ['zh', '继承：工作区'],
  ] as const)('shows the inherited workspace in %s', async (language, inheritedLine) => {
    useAppStore.setState({ language });
    const workingDirectory = '/tmp/demo';
    const workbenchSnapshot = deriveSessionWorkbenchSnapshot([], { workingDirectory, locale: language });

    const { container } = render(
      <NewSessionWelcome
        onFillDraft={vi.fn()}
        onSend={vi.fn()}
        workingDirectory={workingDirectory}
        workbenchSnapshot={workbenchSnapshot}
      />,
    );

    expect(await screen.findByText(inheritedLine)).toBeTruthy();
    if (language === 'en') {
      expect(container.textContent).not.toMatch(/[一-鿿]/);
    }
  });
});
