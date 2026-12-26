// @vitest-environment jsdom
// ============================================================================
// TurnCard Hooks banner：决策原因上屏 + 颜色语义（决策 amber / 出错才红）+ running 态
// ============================================================================
// 颜色语义：「拦下」「改写输入」是 hook 的正常决策 → amber；只有 hook 自身执行
// 出错才用红。reason 是 block/modify 的单行决策摘要（host 侧已截断+脱敏），
// 折叠行和提示框展示计数，展开里每条触发一行原因。
// ============================================================================
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TraceTurn } from '../../../src/shared/contract/trace';
import type { TurnHookActivity } from '../../../src/shared/contract/turnTimeline';

vi.mock('../../../src/renderer/components/features/chat/TraceNodeRenderer', () => ({
  TraceNodeRenderer: ({ node }: { node: { type: string; content?: string } }) => (
    React.createElement('div', null, node.content || node.type)
  ),
}));

vi.mock('../../../src/renderer/components/features/chat/StreamingIndicator', () => ({
  StreamingIndicator: () => null,
  getRunningToolStartTime: () => null,
  getRunningSubagentCount: () => 0,
  getStreamingWaitingReason: () => undefined,
}));

vi.mock('../../../src/renderer/components/features/chat/MessageBubble/TurnDiffSummary', () => ({
  TurnDiffSummary: () => null,
}));

vi.mock('../../../src/renderer/components/features/chat/ToolStepGroup', () => ({
  ToolStepGroup: () => React.createElement('div', null, 'tool group'),
}));

import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';

function turnWithHookActivity(hookActivity: TurnHookActivity): TraceTurn {
  return {
    turnNumber: 1,
    turnId: 'turn-1',
    status: 'completed',
    startTime: 100,
    endTime: 220,
    nodes: [
      { id: 'user-1', type: 'user', content: '跑一下', timestamp: 100 },
      {
        id: 'turn-1-hook-activity',
        type: 'turn_timeline',
        content: '',
        timestamp: 120,
        turnTimeline: {
          id: 'turn-1-hook-activity',
          kind: 'hook_activity',
          timestamp: 120,
          tone: 'warning',
          hookActivity,
        },
      },
      { id: 'assistant-1', type: 'assistant_text', content: '好了。', timestamp: 220 },
    ],
  };
}

const blockedItem: TurnHookActivity['items'][number] = {
  timestamp: 110,
  event: 'PreToolUse',
  action: 'block',
  hookCount: 1,
  durationMs: 4,
  sources: ['project'],
  hookType: 'decision',
  names: ['命令门禁'],
  toolName: 'Bash',
  reason: '危险命令：rm -rf',
};

afterEach(cleanup);

describe('TurnCard Hooks banner — 决策原因与颜色语义', () => {
  it('单条拦截：折叠行和提示框仅展示状态和计数，徽章是 amber 不是红', () => {
    render(React.createElement(TurnCard, {
      turn: turnWithHookActivity({
        summary: '拦下 1 次 · 开始操作前 · 1 次检查',
        items: [blockedItem],
      }),
    }));

    const collapsed = screen.getByRole('button', { name: /自动规则/, expanded: false });
    expect(collapsed.textContent).toContain('拦下 1 次');
    expect(collapsed.title).toBe('拦下 1 次');
    expect(collapsed.textContent).not.toContain(blockedItem.reason);
    // 决策色 amber；红色只留给 hook 自身执行出错
    expect(collapsed.innerHTML).toContain('bg-amber-500/10');
    expect(collapsed.innerHTML).not.toContain('bg-red-500/10');

    fireEvent.click(collapsed);

    expect(screen.getByText('原因：' + blockedItem.reason, { exact: true })).toBeTruthy();
  });

  it('多条拦截：折叠行只计数不带原因', () => {
    render(React.createElement(TurnCard, {
      turn: turnWithHookActivity({
        summary: '拦下 2 次 · 2 个阶段 · 2 次检查',
        items: [
          blockedItem,
          { ...blockedItem, timestamp: 150, event: 'Stop' },
        ],
      }),
    }));

    const collapsed = screen.getByRole('button', { name: /自动规则/, expanded: false });
    expect(collapsed.textContent).toContain('拦下 2 次');
    expect(collapsed.textContent).not.toContain('原因：');
  });

  it('展开后每条拦截带一行原因；Stop 拦下措辞是「要求继续」', () => {
    render(React.createElement(TurnCard, {
      turn: turnWithHookActivity({
        summary: '拦下 1 次 · 完成前 · 1 次检查',
        items: [
          {
            ...blockedItem,
            event: 'Stop',
            names: ['完成度检查'],
            toolName: undefined,
            reason: '还有测试没跑完',
          },
        ],
      }),
    }));

    fireEvent.click(screen.getByRole('button', { name: /自动规则/, expanded: false }));

    expect(document.body.textContent).toContain('要求继续');
    expect(document.body.textContent).toContain('原因：还有测试没跑完');
    // 「要求继续」是决策不是错误
    expect(document.body.innerHTML).not.toContain('bg-red-500/10');
  });

  it('按来源提示检查访问权限，只有临时请求失败提示稍后重试', () => {
    render(<TurnCard turn={turnWithHookActivity({
      summary: '3 个出错',
      items: [{
        timestamp: 110, event: 'SessionEnd', action: 'allow', hookCount: 3, durationMs: 4,
        sources: ['global', 'project'], hookType: 'observer', errorCount: 3,
        failures: [
          { kind: 'access_denied', source: 'project', name: '报告发送检查' },
          { kind: 'access_denied', source: 'global' },
          { kind: 'request_failed', source: 'project' },
        ],
      }],
    })} />);
    fireEvent.click(screen.getByRole('button', { name: /自动规则/ }));
    const lines = screen.getAllByTestId('hook-failure-detail').map(node => node.textContent);
    expect(lines[0]).toMatch(/报告发送检查.*拒绝.*项目维护者.*访问权限/);
    expect(lines[1]).toMatch(/拒绝.*设置 → 高级 → 自动规则.*访问权限/);
    expect(lines.slice(0, 2).join('')).not.toMatch(/重试|access_denied/);
    expect(lines[2]).toContain('稍后重试');
  });

  it('hook 自身执行出错才用红徽章', () => {
    render(React.createElement(TurnCard, {
      turn: turnWithHookActivity({
        summary: '1 个出错 · 操作完成后 · 1 次检查',
        items: [
          {
            timestamp: 110,
            event: 'PostToolUse',
            action: 'allow',
            hookCount: 1,
            durationMs: 4,
            sources: ['global'],
            hookType: 'observer',
            names: ['审计'],
            errorCount: 1,
          },
        ],
      }),
    }));

    const collapsed = screen.getByRole('button', { name: /自动规则/, expanded: false });
    expect(collapsed.textContent).toContain('1 个出错');
    expect(collapsed.innerHTML).toContain('bg-red-500/10');
  });

  it('running 态：无落账事件时也有一行 shimmer 指示', () => {
    render(React.createElement(TurnCard, {
      turn: turnWithHookActivity({
        summary: '',
        items: [],
        running: { event: 'PreToolUse', names: ['命令门禁'] },
      }),
    }));

    const indicator = screen.getByTestId('hook-running-indicator');
    expect(indicator.textContent).toContain('开始操作前 · 正在检查…');
    expect(indicator.className).toContain('hook-running-enter');
    // >300ms 阈值用 CSS animation-delay 实现，不是 JS 定时器
    expect(indicator.querySelector('.streaming-thinking-shimmer')).toBeTruthy();
    // 没有落账事件时不渲染折叠行
    expect(screen.queryByRole('button', { name: /自动规则/ })).toBeNull();
  });

  it('running 批次正常放行落账后（running 消失、无异常/干预）保持安静不渲染 banner', () => {
    render(React.createElement(TurnCard, {
      turn: turnWithHookActivity({
        summary: '开始操作前 · 1 次检查',
        items: [{ ...blockedItem, action: 'allow', reason: undefined }],
      }),
    }));

    expect(screen.queryByTestId('hook-running-indicator')).toBeNull();
    expect(screen.queryByRole('button', { name: /自动规则/ })).toBeNull();
  });

  it('running 批次落账有拦截/改写时（running 消失、items 到位）保留常驻 banner', () => {
    render(React.createElement(TurnCard, {
      turn: turnWithHookActivity({
        summary: '拦下 1 次 · 开始操作前 · 1 次检查',
        items: [blockedItem],
      }),
    }));

    expect(screen.queryByTestId('hook-running-indicator')).toBeNull();
    expect(screen.getByRole('button', { name: /自动规则/, expanded: false })).toBeTruthy();
  });

  it('非阻塞超时（global）显示 amber 警告、说明未影响本次操作，并提供直达自动规则设置的入口', () => {
    const openSettingsSpy = vi.spyOn(useAppStore.getState(), 'openSettingsTab').mockImplementation(() => {});
    try {
      render(React.createElement(TurnCard, {
        turn: turnWithHookActivity({
          summary: '1 个超时 · 收到请求时 · 1 次检查',
          items: [{
            timestamp: 110,
            event: 'UserPromptSubmit',
            action: 'allow',
            hookCount: 1,
            durationMs: 5000,
            sources: ['global'],
            hookType: 'observer',
            errorCount: 1,
            failures: [{ kind: 'timeout', source: 'global' }],
          }],
        }),
      }));

      const collapsed = screen.getByRole('button', { name: /自动规则/, expanded: false });
      expect(collapsed.textContent).toContain('1 个超时');
      expect(collapsed.textContent).not.toContain('1 个出错');
      expect(collapsed.innerHTML).toContain('bg-amber-500/10');
      expect(collapsed.innerHTML).not.toContain('bg-red-500/10');
      expect(collapsed.parentElement?.className).toContain('text-xs');

      fireEvent.click(collapsed);

      const detail = screen.getByTestId('hook-failure-detail').textContent ?? '';
      expect(detail).toContain('未影响本次操作');
      expect(detail).toContain('设置 → 高级 → 自动规则');

      const openSettingsButton = screen.getByTestId('hook-failure-open-settings');
      expect(openSettingsButton.textContent).toBe('前往自动规则设置');
      fireEvent.click(openSettingsButton);
      expect(openSettingsSpy).toHaveBeenCalledWith('hooks');
    } finally {
      openSettingsSpy.mockRestore();
    }
  });

  it('仅项目规则超时时不显示全局设置跳转按钮', () => {
    render(React.createElement(TurnCard, {
      turn: turnWithHookActivity({
        summary: '1 个超时 · 收到请求时 · 1 次检查',
        items: [{
          timestamp: 110,
          event: 'UserPromptSubmit',
          action: 'allow',
          hookCount: 1,
          durationMs: 5000,
          sources: ['project'],
          hookType: 'observer',
          errorCount: 1,
          failures: [{ kind: 'timeout', source: 'project' }],
        }],
      }),
    }));

    fireEvent.click(screen.getByRole('button', { name: /自动规则/, expanded: false }));
    expect(screen.getByTestId('hook-failure-detail').textContent).toContain('项目维护者');
    expect(screen.queryByTestId('hook-failure-open-settings')).toBeNull();
  });
});
