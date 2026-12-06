// ============================================================================
// RoleDetailPage 主动性区：「实时介入 / Real-time involvement」说明与真实宿主行为一致
// （与每日简报同时间醒来 + 有新内容时发桌面通知 + 每天上限 MAX_WAKES_PER_DAY 次），
// 不再承诺页面上不存在的「自定义频率 / Custom schedule」控件。经组件公开入口验证。
// ============================================================================
// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PROACTIVITY } from '../../../src/shared/constants';
import type { RolePanelDetail } from '../../../src/shared/contract/roleAssets';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const invokeDomain = vi.fn();

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: (...args: unknown[]) => invokeDomain(...args),
    on: () => () => {},
  },
}));

vi.mock('../../../src/renderer/services/libraryClient', () => ({
  listLibraryItems: () => Promise.resolve([]),
}));

import { RoleDetailPage } from '../../../src/renderer/components/features/expert/RoleDetailPage';

function realtimeRoleDetail(): RolePanelDetail {
  return {
    roleId: '研究员',
    definition: '---\nname: 研究员\n---\n你是调研专家',
    definitionPath: '/roles/研究员.md',
    memories: [],
    history: [],
    proactivity: { level: 'realtime' },
    visual: {
      displayName: '研究员',
      profession: '调研专家',
      icon: 'ClipboardList',
      category: 'research',
      tags: [],
      quickPrompts: [],
    },
    isBuiltin: false,
    personalization: {
      userExpectation: '',
      soul: '',
      boundaries: { disallowExternalSending: false },
    },
    equipment: {
      skills: [],
      tools: [],
      model: 'balanced',
      maxIterations: 20,
      availableSkills: [],
      availableTools: [],
    },
  };
}

async function renderRecordsTab(language: 'zh' | 'en'): Promise<void> {
  useAppStore.setState({ language });
  const detail = realtimeRoleDetail();
  invokeDomain.mockImplementation((_domain: string, action: string) => {
    if (action === 'detail') return Promise.resolve(detail);
    if (action === 'listBoundCronJobs') return Promise.resolve([]);
    if (action === 'listBindings') return Promise.resolve([]);
    return Promise.resolve(undefined);
  });
  render(<RoleDetailPage roleId="研究员" />);
  fireEvent.click(await screen.findByTestId('role-detail-tab-records'));
}

describe('RoleDetailPage 实时介入说明与无频率控件契约', () => {
  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: 'zh' });
    vi.clearAllMocks();
  });

  it('zh：实时介入按钮说明含「每日简报」、桌面通知与 MAX_WAKES_PER_DAY，不含自定义频率', async () => {
    await renderRecordsTab('zh');
    const realtimeButton = await screen.findByRole('button', { name: /实时介入/ });
    expect(realtimeButton.getAttribute('aria-pressed')).toBe('true');
    const text = realtimeButton.textContent ?? '';
    expect(text).toContain('「每日简报」');
    expect(text).toContain('桌面通知');
    expect(text).toContain(String(ROLE_PROACTIVITY.MAX_WAKES_PER_DAY));
    expect(text).not.toContain('自定义频率');
  });

  it('en：Real-time involvement 按钮说明含 Daily brief、desktop notification 与 MAX_WAKES_PER_DAY，不含 Custom schedule', async () => {
    await renderRecordsTab('en');
    const realtimeButton = await screen.findByRole('button', { name: /Real-time involvement/ });
    expect(realtimeButton.getAttribute('aria-pressed')).toBe('true');
    const text = realtimeButton.textContent ?? '';
    expect(text).toContain('Daily brief');
    expect(text).toContain('desktop notification');
    expect(text).toContain(String(ROLE_PROACTIVITY.MAX_WAKES_PER_DAY));
    expect(text).not.toContain('Custom schedule');
  });

  it.each(['zh', 'en'] as const)(
    '%s：主动性区仅渲染 3 个 aria-pressed 等级按钮，整区无含「频率 / frequency」的文本、label 或 placeholder',
    async (language) => {
      await renderRecordsTab(language);
      const quietHours = await screen.findByTestId('role-quiet-hours');
      const proactivitySection = quietHours.closest('section');
      expect(proactivitySection).not.toBeNull();
      expect(proactivitySection?.querySelector('[data-testid="role-topic-preferences"]')).not.toBeNull();

      const levelButtons = Array.from(proactivitySection!.querySelectorAll('button[aria-pressed]'));
      expect(levelButtons).toHaveLength(3);
      expect(levelButtons.map((button) => button.getAttribute('aria-pressed'))).toEqual([
        'false',
        'false',
        'true',
      ]);

      expect(proactivitySection!.textContent ?? '').not.toMatch(/频率|frequency/i);
      const elements = [proactivitySection!, ...Array.from(proactivitySection!.querySelectorAll('*'))];
      for (const element of elements) {
        expect(element.getAttribute('aria-label') ?? '').not.toMatch(/频率|frequency/i);
        expect(element.getAttribute('placeholder') ?? '').not.toMatch(/频率|frequency/i);
        expect(element.getAttribute('title') ?? '').not.toMatch(/频率|frequency/i);
      }
    },
  );
});
