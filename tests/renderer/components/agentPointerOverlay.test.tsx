// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AgentPointerEvent } from '../../../src/shared/contract';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import {
  AgentPointerGlyph,
  AgentPointerOverlay,
  AgentPointerPreviewCard,
  AgentPointerTimelineList,
} from '../../../src/renderer/components/workbench/AgentPointerOverlay';

const event: AgentPointerEvent = {
  id: 'pointer-test',
  surface: 'computer',
  tone: 'computer',
  phase: 'click',
  coordSpace: 'surfacePreview',
  point: { x: 42, y: 46, unit: 'percent' },
  targetLabel: 'Finder',
  targetSource: 'fallback',
  traceId: 'trace-test',
  success: true,
};

describe('AgentPointerOverlay', () => {
  it('renders the Neo pointer glyph with tone color', () => {
    const html = renderToStaticMarkup(
      React.createElement(AgentPointerGlyph, { tone: 'browser', phase: 'click' }),
    );

    expect(html).toContain('<svg');
    expect(html).toContain('#38BDF8');
  });

  it('renders a positioned overlay with click label', () => {
    const html = renderToStaticMarkup(
      React.createElement('div', { className: 'relative' },
        React.createElement(AgentPointerOverlay, { event }),
      ),
    );

    expect(html).toContain('aria-label="正在点击 Finder');
    expect(html).toContain('left:42%');
    expect(html).toContain('top:46%');
    expect(html).toContain('Finder');
  });

  it('applies spring transition for continuous movement between action points', () => {
    const html = renderToStaticMarkup(
      React.createElement(AgentPointerOverlay, { event }),
    );

    expect(html).toContain('transition:left 560ms');
  });

  it('dims pointer and hides label/ring when not live (idle retention)', () => {
    const html = renderToStaticMarkup(
      React.createElement(AgentPointerOverlay, { event, live: false }),
    );

    expect(html).toContain('opacity:0.38');
    // aria-label 保留完整描述，但可见标签 span 和点击脉冲环隐藏
    expect(html).not.toContain('backdrop-blur-xs');
    expect(html).not.toContain('animate-ping');
  });

  it('retains the positioning div across move/click/move rerenders', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const renderEvent = (nextEvent: AgentPointerEvent) => {
      act(() => {
        root.render(React.createElement(AgentPointerOverlay, { event: nextEvent }));
      });
      const overlay = container.firstElementChild;
      const positioningDiv = Array.from(overlay?.children ?? [])
        .find((child) => child.tagName === 'DIV');
      expect(positioningDiv).toBeInstanceOf(HTMLDivElement);
      return positioningDiv as HTMLDivElement;
    };

    try {
      const firstDiv = renderEvent({
        ...event,
        id: 'move-1',
        phase: 'move',
        point: { x: 10, y: 20, unit: 'percent' },
      });
      const clickDiv = renderEvent({
        ...event,
        id: 'click-1',
        phase: 'click',
        point: { x: 30, y: 40, unit: 'percent' },
      });
      const secondMoveDiv = renderEvent({
        ...event,
        id: 'move-2',
        phase: 'move',
        point: { x: 50, y: 60, unit: 'percent' },
      });

      expect(clickDiv).toBe(firstDiv);
      expect(secondMoveDiv).toBe(firstDiv);
      expect(secondMoveDiv.style.left).toBe('50%');
      expect(secondMoveDiv.style.top).toBe('60%');
    } finally {
      act(() => root.unmount());
      container.remove();
    }
  });

  it('renders preview card chrome around the same pointer', () => {
    const html = renderToStaticMarkup(
      React.createElement(AgentPointerPreviewCard, {
        event,
        detail: 'Preview',
      }),
    );

    expect(html).toContain('Neo 的光标');
    expect(html).toContain('Preview');
    expect(html).toContain('电脑');
    expect(html).not.toContain('Agent pointer');
  });

  it('renders recent pointer timeline entries', () => {
    const html = renderToStaticMarkup(
      React.createElement(AgentPointerTimelineList, {
        entries: [{
          event,
          receivedAtMs: 1,
          visibleUntilMs: 1000,
        }],
      }),
    );

    expect(html).toContain('操作轨迹');
    expect(html).toContain('Finder');
    expect(html).toContain('<svg');
  });
});

describe('AgentPointerTimelineList 标题', () => {
  const entries = [{
    event,
    receivedAtMs: 1,
    visibleUntilMs: 1000,
  }];

  afterEach(() => {
    cleanup();
    useAppStore.setState({ language: 'zh' });
  });

  // 走客户端渲染：界面语言来自 appStore，静态标记渲染读到的是 store 的初始快照。
  const renderHeading = (props: { title?: string } = {}) => {
    const { container } = render(React.createElement(AgentPointerTimelineList, { entries, ...props }));
    return container.querySelector('.font-medium.text-zinc-400')?.textContent ?? '';
  };

  it.each([
    ['zh', '操作轨迹'],
    ['en', 'Activity history'],
  ] as const)('默认标题跟界面语言（%s），不再露出英文默认值', (language, title) => {
    useAppStore.setState({ language });

    expect(renderHeading()).toBe(title);
  });

  it('调用方指定标题时原样显示', () => {
    expect(renderHeading({ title: '这一步的操作' })).toBe('这一步的操作');
  });

  it('没有轨迹时不渲染', () => {
    useAppStore.setState({ language: 'en' });

    const { container } = render(React.createElement(AgentPointerTimelineList, { entries: [] }));

    expect(container.innerHTML).toBe('');
  });
});
