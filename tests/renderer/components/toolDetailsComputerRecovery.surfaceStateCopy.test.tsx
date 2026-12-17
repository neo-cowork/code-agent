// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import type { ToolCall } from '../../../src/shared/contract';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const uiLanguage = vi.hoisted(() => ({ current: 'zh' as 'zh' | 'en' }));
const currentState = vi.hoisted(() => ({
  value: null as Record<string, unknown> | null,
}));

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: Object.assign(
    (selector: (state: unknown) => unknown) => selector({ openPreview: vi.fn(), openSettingsTab: vi.fn() }),
    { getState: () => ({ language: uiLanguage.current }) },
  ),
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  const translations = { zh, en };
  return {
    useI18n: () => {
      const t = translations[uiLanguage.current];
      return { t, language: uiLanguage.current };
    },
  };
});

import { ToolDetails } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails';

const modeValues = [
  'background_ax',
  'background_cgevent',
  'foreground_fallback',
  'background_surface_unavailable',
] as const;
const approvalScopeValues = ['session_app', 'per_action', 'blocked'] as const;
const snakeCaseInternalIdentifier = /\b[a-z]+(?:_[a-z]+)+\b/;

const invokeMock = vi.fn(async (_domain: string, action: string) => {
  if (action === 'getComputerSurfaceState') {
    return { success: true, data: currentState.value };
  }
  if (action === 'observeComputerSurface') {
    return {
      success: true,
      data: {
        snapshot: { appName: 'Finder', windowTitle: 'Documents' },
        state: currentState.value,
      },
    };
  }
  return { success: false, error: { code: 'UNEXPECTED', message: action } };
});
const originalDomainAPI = window.domainAPI;

function makeFailedDesktopCall(): ToolCall {
  return {
    id: 'tool-1',
    name: 'computer_use',
    arguments: { action: 'click', targetApp: 'Finder', x: 120, y: 80 },
    result: {
      toolCallId: 'tool-1',
      success: false,
      error: 'Computer Surface blocked',
      metadata: { code: 'COMPUTER_SURFACE_BLOCKED' },
    },
  };
}

function makeSurfaceState(mode: string, approvalScope: string): Record<string, unknown> {
  return {
    id: 'default-computer-surface',
    mode,
    platform: 'darwin',
    ready: true,
    background: mode !== 'foreground_fallback',
    requiresForeground: mode === 'foreground_fallback',
    approvalScope,
    targetApp: 'Finder',
    blockedReason: null,
    approvedApps: [],
    deniedApps: [],
    lastAction: null,
    lastSnapshot: null,
    failureKind: null,
    recommendedAction: null,
    axQuality: null,
  };
}

async function clickRecoveryButton(title: string): Promise<void> {
  const button = screen.getByRole('button', { name: (name) => name.startsWith(title) });
  await act(async () => {
    fireEvent.click(button);
  });
}

function expectNoSnakeCaseInternalIdentifier(text: string): void {
  expect(text).not.toMatch(snakeCaseInternalIdentifier);
}

beforeEach(() => {
  invokeMock.mockClear();
  Object.defineProperty(window, 'domainAPI', {
    configurable: true,
    value: { invoke: invokeMock },
  });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, 'domainAPI', {
    configurable: true,
    value: originalDomainAPI,
  });
});

for (const language of ['zh', 'en'] as const) {
  const t = language === 'zh' ? zh : en;
  const recovery = t.rendererHumanPipe.toolDetails.recovery;
  const actionTitles = {
    open: recovery.openStatusTitle,
    observe: recovery.observeWindowTitle,
  } as const;

  for (const mode of modeValues) {
    for (const approvalScope of approvalScopeValues) {
      for (const actionKind of ['open', 'observe'] as const) {
        it(`${language} ${actionKind} maps ${mode} and ${approvalScope} to plain words`, async () => {
          uiLanguage.current = language;
          currentState.value = makeSurfaceState(mode, approvalScope);
          render(<ToolDetails toolCall={makeFailedDesktopCall()} />);

          await clickRecoveryButton(actionTitles[actionKind]);

          const text = screen.getByTestId('browser-computer-recovery-outcome').textContent || '';
          expect(text).toContain(`${recovery.mode}: ${recovery.modeValues[mode]}`);
          expect(text).toContain(`${recovery.approvalScope}: ${recovery.approvalScopeValues[approvalScope]}`);
          expect(text).not.toContain(`${recovery.mode}: ${mode}`);
          expect(text).not.toContain(`${recovery.approvalScope}: ${approvalScope}`);
          expectNoSnakeCaseInternalIdentifier(text);
          expect(invokeMock).toHaveBeenCalledWith(
            IPC_DOMAINS.DESKTOP,
            actionKind === 'open' ? 'getComputerSurfaceState' : 'observeComputerSurface',
            actionKind === 'open' ? { targetApp: 'Finder' } : { includeScreenshot: false },
          );
        });
      }
    }
  }

  for (const actionKind of ['open', 'observe'] as const) {
    it(`${language} ${actionKind} describes session scope without implying permission was granted`, async () => {
      uiLanguage.current = language;
      currentState.value = makeSurfaceState('background_ax', 'session_app');
      render(<ToolDetails toolCall={makeFailedDesktopCall()} />);

      await clickRecoveryButton(actionTitles[actionKind]);

      const text = screen.getByTestId('browser-computer-recovery-outcome').textContent || '';
      expect(text).toContain(language === 'zh'
        ? '授权方式: 授权后，仅在本次对话中可操作该应用'
        : 'Permission: If granted, permission applies only to this app during this chat');
      expect(text).not.toMatch(/本次对话内允许操作该应用|Allowed for this app during this chat/);
      expectNoSnakeCaseInternalIdentifier(text);
    });

    it(`${language} ${actionKind} neutralizes unknown mode and approval scope values`, async () => {
      uiLanguage.current = language;
      currentState.value = makeSurfaceState('unexpected_mode', 'unexpected_scope');
      render(<ToolDetails toolCall={makeFailedDesktopCall()} />);

      await clickRecoveryButton(actionTitles[actionKind]);

      const text = screen.getByTestId('browser-computer-recovery-outcome').textContent || '';
      expect(text).toContain(`${recovery.mode}: ${recovery.modeValues.unknown}`);
      expect(text).toContain(`${recovery.approvalScope}: ${recovery.approvalScopeValues.unknown}`);
      expect(text).not.toContain('unexpected_mode');
      expect(text).not.toContain('unexpected_scope');
      expectNoSnakeCaseInternalIdentifier(text);
      expect(invokeMock).toHaveBeenCalledWith(
        IPC_DOMAINS.DESKTOP,
        actionKind === 'open' ? 'getComputerSurfaceState' : 'observeComputerSurface',
        actionKind === 'open' ? { targetApp: 'Finder' } : { includeScreenshot: false },
      );
    });
  }
}
