// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityRegistry', () => ({
  useWorkbenchCapabilityRegistry: () => ({
    skills: [{ kind: 'skill', id: 'alpha', label: 'Alpha skill', description: '写作', selected: false, mounted: true, libraryId: 'builtin' }],
    connectors: [],
    mcpServers: [],
    items: [],
  }),
}));
vi.mock('../../../src/renderer/stores/agentRegistryStore', () => ({
  useAgentRegistryStore: () => [],
}));
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => null,
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' as const }) };
});
import { InputAddMenu } from '../../../src/renderer/components/features/chat/ChatInput/InputAddMenu';

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const row = (kind: string) => document.querySelector<HTMLElement>(`[data-submenu-row="${kind}"]`)!;
const button = (kind: string) => row(kind).querySelector('button')!;
const expanded = (kind: string) => button(kind).getAttribute('aria-expanded');

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('innerWidth', 390);
  render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: '更多输入选项' }));
  ['experts', 'teams', 'skills', 'connectors'].forEach((kind, index) => {
    row(kind).getBoundingClientRect = () => new DOMRect(16, 300 + index * 40, 220, 40);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('InputAddMenu narrow dock', () => {
  it('waits 200 ms on entry and geometric switches, including motion within a band', () => {
    fireEvent.mouseEnter(row('skills'));
    advance(100);
    expect(expanded('skills')).toBe('false');
    advance(100);
    expect(expanded('skills')).toBe('true');
    const menu = row('teams').parentElement!.parentElement!;
    fireEvent.mouseMove(menu, { clientX: 80, clientY: 350 });
    advance(100);
    expect(expanded('skills')).toBe('true');
    fireEvent.mouseMove(menu, { clientX: 81, clientY: 351 });
    advance(100);
    expect(expanded('teams')).toBe('true');
    expect(screen.getByRole('button', { name: '按任务分工' })).toBeTruthy();
  });

  it('cancels a pending switch on panel entry and switches immediately on click', () => {
    fireEvent.click(button('skills'));
    fireEvent.mouseEnter(row('teams'));
    advance(100);
    fireEvent.mouseEnter(screen.getByRole('textbox'));
    advance(200);
    expect(expanded('skills')).toBe('true');
    fireEvent.mouseEnter(row('teams'));
    fireEvent.click(button('experts'));
    expect(expanded('experts')).toBe('true');
    advance(200);
    expect(expanded('experts')).toBe('true');
  });

  it('keeps the dock open while crossing Upload after leaving the category rows', () => {
    fireEvent.click(button('skills'));
    const upload = screen.getByRole('button', { name: '上传图片或文件' });
    fireEvent.mouseLeave(row('skills'), { relatedTarget: upload });
    fireEvent.mouseEnter(upload);
    advance(250);
    expect(expanded('skills')).toBe('true');
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('cancels on leaving a band or closing the menu', () => {
    fireEvent.mouseEnter(row('teams'));
    fireEvent.mouseLeave(row('teams'));
    advance(250);
    expect(expanded('teams')).toBe('false');
    fireEvent.mouseEnter(row('skills'));
    const plus = screen.getByRole('button', { name: '更多输入选项' });
    fireEvent.click(plus);
    advance(250);
    fireEvent.click(plus);
    expect(expanded('skills')).toBe('false');
  });
});
