// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MermaidDiagram } from '../../../src/renderer/components/features/chat/MessageBubble/MermaidDiagram';

const renderSvg = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/components/features/chat/MessageBubble/mermaidLoader', () => ({
  loadMermaid: async () => ({ render: renderSvg }),
}));

const code = `flowchart TD
  A[员工在系统里提交请假申请] --> B{直属经理是否批准？}
  B -- 批准 --> C[HR 核对假期余额和公司请假制度是否允许本次请假]
  B -- 驳回 --> D[退回员工修改]
  D --> A
  C --> E[HR 归档审批记录]
  E --> F[薪资系统扣减年假余额]
  F --> G[员工收到审批通过通知]`;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([
  [483, 775, 528 / 775],
  [1600, 200, 702 / 1600],
  [300, 150, 1],
])('fits a %dx%d SVG on first render and reset', async (width, height, expectedScale) => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(734);
  renderSvg.mockResolvedValue({ svg: `<svg viewBox="0 0 ${width} ${height}"></svg>` });
  const { container, getByRole } = render(<MermaidDiagram code={code} />);
  const svg = await waitFor(() => {
    const element = container.querySelector('svg[viewBox^="0 0 ' + width + ' "]');
    expect(element).toBeTruthy();
    return element!;
  });
  const inner = svg.parentElement!;
  const viewport = inner.parentElement!;
  const initial = inner.style.transform;
  const match = /^translate\((.*)px, (.*)px\) scale\((.*)\)$/.exec(initial);
  expect(match).toBeTruthy();
  const [x, y, scale] = match!.slice(1).map(Number);
  const viewportHeight = parseFloat(viewport.style.height);
  expect(viewportHeight).toBeLessThanOrEqual(560);
  expect(x).toBeGreaterThanOrEqual(0);
  expect(y).toBeGreaterThanOrEqual(0);
  expect(x + width * scale).toBeLessThanOrEqual(viewport.clientWidth);
  expect(y + height * scale).toBeLessThanOrEqual(viewportHeight);
  expect(scale).toBeCloseTo(expectedScale);
  expect(x * 2 + width * scale).toBeCloseTo(viewport.clientWidth);
  expect(y * 2 + height * scale).toBeCloseTo(viewportHeight);

  fireEvent.click(getByRole('button', { name: /%$/ }).nextElementSibling!);
  expect(inner.style.transform).not.toBe(initial);
  fireEvent.click(getByRole('button', { name: /%$/ }));
  expect(inner.style.transform).toBe(initial);
});
