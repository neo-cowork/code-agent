// @vitest-environment jsdom
// ============================================================================
// 失败的电脑操作卡片 × 被动窗口读取被跳过（N-FIX-ENV-ASSIST-S2-PROBES-REST2-FU1）
// ----------------------------------------------------------------------------
// 真实 ToolDetails 组件 + 真实点击：window 桥返回已注册 desktop 路由在被动 Automation
// 探测 -1744 时给出的跳过结果（只带 windowReadCode，不读窗口）。钉死两张卡上两个恢复按钮
// 都把「没有读取窗口内容的权限」这句原样上屏，而不是把空读当成「当前窗口已观察 /
// 可操作项: 0」。反向变异（ToolDetails 摘掉 windowReadSkippedOutcome）会让本文件变红。
// ============================================================================

import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC_DOMAINS, type IPCResponse } from '../../../src/shared/ipc';
import {
  SYSTEM_EVENTS_NOT_GRANTED,
  type ComputerSurfaceSnapshot,
  type ComputerSurfaceState,
} from '../../../src/shared/contract/desktop';
import type { ToolCall } from '../../../src/shared/contract';
import type {
  ComputerSurfaceElementsResult,
  ComputerSurfaceObservationResult,
} from '../../../src/renderer/services/nativeDesktop';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const uiLanguage = vi.hoisted(() => ({ current: 'zh' as 'zh' | 'en' }));

// ToolDetails 依赖 appStore 的两个 selector 与 getState().language，mock 掉即可
// （同 toolDetailsComputerRecovery.test.ts / toolDetailsHighlight.test.tsx 先例）。
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: Object.assign(
    (selector: (state: unknown) => unknown) => selector({ openPreview: vi.fn(), openSettingsTab: vi.fn() }),
    { getState: () => ({ language: uiLanguage.current }) },
  ),
}));
// useI18n 按用例设置的语言出 zh/en（同 turnDiffSummary.confirmation.test.tsx 的 mock 先例）。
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

const CAPTURED_AT_MS = Date.parse('2026-12-01T23:34:11.088Z');

// 已注册 desktop 路由在被动读取被跳过时给出的形状：成功响应，但只有 windowReadCode 说明没读到。
const skippedSnapshot: ComputerSurfaceSnapshot = {
  capturedAtMs: CAPTURED_AT_MS,
  appName: 'Finder',
  windowTitle: null,
  windowReadCode: SYSTEM_EVENTS_NOT_GRANTED,
};
const surfaceState: ComputerSurfaceState = {
  id: 'default-computer-surface',
  mode: 'background_ax',
  platform: 'darwin',
  ready: true,
  background: true,
  requiresForeground: false,
  approvalScope: 'session_app',
  targetApp: 'Finder',
  blockedReason: null,
  approvedApps: [],
  deniedApps: [],
  lastAction: null,
  lastSnapshot: skippedSnapshot,
  failureKind: null,
  recommendedAction: null,
  axQuality: null,
};
const skippedResults = {
  observeComputerSurface: {
    success: true,
    data: { snapshot: skippedSnapshot, state: surfaceState },
  } satisfies IPCResponse<ComputerSurfaceObservationResult>,
  listComputerSurfaceElements: {
    success: true,
    data: {
      state: surfaceState,
      metadata: { backgroundSurface: true, targetApp: 'Finder', elements: [], windowReadCode: SYSTEM_EVENTS_NOT_GRANTED },
    },
  } satisfies IPCResponse<ComputerSurfaceElementsResult>,
};

const invokeMock = vi.fn(async (_domain: string, action: keyof typeof skippedResults) => {
  if (!(action in skippedResults)) throw new Error(`Unexpected desktop IPC action: ${action}`);
  return skippedResults[action];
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

async function clickRecoveryButton(title: string): Promise<void> {
  const button = screen.getByRole('button', { name: (name) => name.startsWith(title) });
  await act(async () => {
    fireEvent.click(button);
  });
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

it.each([
  ['zh', zh, '观察当前窗口', '查看可操作项', 'Neo 还没有读取窗口内容的权限。操作电脑前，Neo 会先征求你的同意。'],
  ['en', en, 'Observe current window', 'View available controls', "Neo isn't allowed to read window contents yet. Neo will ask you before it operates your computer."],
] as const)('%s failed desktop card: both recovery clicks show the missing window-read permission, not an empty success', async (language, t, observeTitle, listTitle, sentence) => {
  uiLanguage.current = language;
  const recovery = t.rendererHumanPipe.toolDetails.recovery;
  render(<ToolDetails toolCall={makeFailedDesktopCall()} />);
  const outcome = () => screen.getByTestId('browser-computer-recovery-outcome');
  expect(screen.queryByTestId('browser-computer-recovery-outcome')).toBeNull();

  await clickRecoveryButton(observeTitle);

  expect(outcome().textContent).toBe(`${sentence}\n${recovery.frontmostApp}: Finder`);
  expect(outcome().textContent).not.toContain(recovery.observeWindowSuccess);
  expect(outcome().className).toContain('text-badge-danger');

  await clickRecoveryButton(listTitle);

  expect(outcome().textContent).toBe(`${sentence}\n${recovery.targetApp}: Finder`);
  expect(outcome().textContent).not.toContain(recovery.listCandidatesSuccess);
  expect(outcome().textContent).not.toContain(`${recovery.candidateCount}: 0`);
  expect(outcome().className).toContain('text-badge-danger');

  // Only the two read-only routes were asked; no action was retried.
  expect(invokeMock.mock.calls).toEqual([
    [IPC_DOMAINS.DESKTOP, 'observeComputerSurface', { includeScreenshot: false }],
    [IPC_DOMAINS.DESKTOP, 'listComputerSurfaceElements', { targetApp: 'Finder', limit: 12 }],
  ]);
});
