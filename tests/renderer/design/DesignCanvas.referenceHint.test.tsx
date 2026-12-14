// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// DesignCanvas 参考图提示与 3 图加选顺序钉板（N-IMAGE-MULTI-REF-IMPL-FU1-FIX）：
// 1) 选中 1 张参考图（role=reference）→ 顶条左槽渲染 design.referenceHint；
// 2) 选中 1 张普通产物图 → 不显示参考图提示；
// 3) Shift 加选 2-3 张图 → 保持最多 3 张按点击顺序选中并显示参考图提示（第 4 张挤掉最早那张）；
// 4) 画图解连线/形状工具激活时让出左槽，不与图解提示叠压。
// ---------------------------------------------------------------------------
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const captured = vi.hoisted(() => ({
  onSelectById: new Map<string, (additive: boolean) => void>(),
  setTool: null as null | ((tool: string) => void),
}));

vi.mock('react-konva', () => ({
  Stage: ({ children }: { children?: React.ReactNode }) => <div data-testid="konva-stage">{children}</div>,
  Layer: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Rect: () => null,
}));

vi.mock('../../../src/renderer/components/design/DesignCanvasNodes', () => ({
  CanvasImage: (props: { node: { id: string }; onSelect: (additive: boolean) => void }) => {
    captured.onSelectById.set(props.node.id, props.onSelect);
    return (
      <button
        type="button"
        data-testid={`canvas-node-${props.node.id}`}
        onClick={(e) => props.onSelect(e.shiftKey || e.metaKey)}
      >
        {props.node.id}
      </button>
    );
  },
  KonvaVideoNode: () => null,
}));

vi.mock('../../../src/renderer/components/design/designCanvasPersistence', () => ({
  saveCanvasDoc: vi.fn(async () => true),
  loadCanvasDoc: vi.fn(async () => null),
}));

vi.mock('../../../src/renderer/components/design/designFiles', () => ({
  readWorkspaceImageAsDataUrl: vi.fn(),
  exportImagePdf: vi.fn(),
  exportCanvasPptx: vi.fn(),
}));

vi.mock('../../../src/renderer/components/design/useRestoreCanvasFromDisk', () => ({
  useRestoreCanvasFromDisk: vi.fn(),
}));

vi.mock('../../../src/renderer/components/design/useDesignCanvasGeneration', () => ({
  useDesignCanvasGeneration: () => ({
    editRegion: vi.fn(),
    expand: vi.fn(),
    removeWatermark: vi.fn(),
    editByAnnotation: vi.fn(),
    generateVideo: vi.fn(),
  }),
}));

vi.mock('../../../src/renderer/components/design/useDesignCanvasImport', () => ({
  useDesignCanvasImport: () => ({ importFiles: vi.fn() }),
}));

vi.mock('../../../src/renderer/components/design/useCanvasProposalReview', () => ({
  useCanvasProposalReview: () => ({ pending: null, apply: vi.fn(), reject: vi.fn() }),
}));

vi.mock('../../../src/renderer/components/design/useAutonomyEnvelopeReview', () => ({
  useAutonomyEnvelopeReview: () => ({
    pendingRequest: null,
    grant: vi.fn(),
    decline: vi.fn(),
  }),
}));

vi.mock('../../../src/renderer/components/design/useCanvasVideoRequest', () => ({
  useCanvasVideoRequest: vi.fn(),
}));

vi.mock('../../../src/renderer/components/design/DesignImageToolbar', () => ({
  DesignImageToolbar: () => <div data-testid="design-image-toolbar-mock" />,
}));

vi.mock('../../../src/renderer/components/design/AnnotationLayer', () => ({
  AnnotationLayer: () => null,
  reduceAnnot: () => [],
}));

vi.mock('../../../src/renderer/components/design/DiagramLayer', () => ({
  DiagramLayer: () => null,
}));

vi.mock('../../../src/renderer/components/design/CanvasProposalGhostLayer', () => ({
  CanvasProposalGhostLayer: () => null,
}));

vi.mock('../../../src/renderer/components/design/CanvasProposalReviewBar', () => ({
  CanvasProposalReviewBar: () => null,
}));

vi.mock('../../../src/renderer/components/design/CanvasAutonomyReviewBar', () => ({
  CanvasAutonomyReviewBar: () => null,
}));

vi.mock('../../../src/renderer/components/design/DiscardedNodesTray', () => ({
  DiscardedNodesTray: () => null,
}));

vi.mock('../../../src/renderer/components/design/DiagramToolbar', () => ({
  DiagramToolbar: (props: { onToolChange: (tool: string) => void }) => {
    captured.setTool = props.onToolChange;
    return <div data-testid="diagram-toolbar-mock" />;
  },
}));

vi.mock('../../../src/renderer/components/design/DesignCanvasOverlays', () => ({
  VideoPlayOverlay: () => null,
  DiffEvidenceOverlay: () => null,
}));

import { DesignCanvasTab } from '../../../src/renderer/components/design/DesignCanvasTab';
import { useDesignCanvasStore } from '../../../src/renderer/components/design/designCanvasStore';
import type { CanvasImageNode, DesignCanvasDoc } from '../../../src/renderer/components/design/designCanvasTypes';
import { zh } from '../../../src/renderer/i18n/zh';

const RUN_DIR = '/tmp/design-ref-hint-run';

const makeImage = (id: string, role?: 'reference' | 'output'): CanvasImageNode => ({
  id,
  kind: 'image',
  src: `assets/${id}.png`,
  x: 0,
  y: 0,
  width: 320,
  height: 180,
  createdAt: 1,
  createdBy: 'user',
  ...(role ? { role } : {}),
  label: `Layer ${id}`,
});

function seed(nodes: CanvasImageNode[]): void {
  const doc: DesignCanvasDoc = { version: 1, nodes, camera: { x: 0, y: 0, scale: 1 } };
  useDesignCanvasStore.getState().loadDoc(RUN_DIR, doc);
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  captured.onSelectById.clear();
  captured.setTool = null;
  seed([
    makeImage('ref-1', 'reference'),
    makeImage('out-1', 'output'),
    makeImage('out-2', 'output'),
    makeImage('out-3', 'output'),
  ]);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DesignCanvas 参考图提示与 3 图加选', () => {
  it('单选参考图显示 design.referenceHint，单选产物图隐藏提示并打开图级工具条', () => {
    render(<DesignCanvasTab />);
    expect(screen.queryByTestId('design-canvas-reference-hint')).toBeNull();

    fireEvent.click(screen.getByTestId('canvas-node-ref-1'));
    expect(useDesignCanvasStore.getState().selectedIds).toEqual(['ref-1']);
    const hint = screen.getByTestId('design-canvas-reference-hint');
    expect(hint.textContent).toBe(zh.design.referenceHint);
    expect(screen.queryByTestId('design-image-toolbar-mock')).toBeNull();

    fireEvent.click(screen.getByTestId('canvas-node-out-1'));
    expect(useDesignCanvasStore.getState().selectedIds).toEqual(['out-1']);
    expect(screen.queryByTestId('design-canvas-reference-hint')).toBeNull();
    expect(screen.getByTestId('design-image-toolbar-mock')).toBeTruthy();
  });

  it('Shift 加选 2-3 张图保持选择顺序并显示提示，第 4 张按上限 3 保留后三张', () => {
    render(<DesignCanvasTab />);

    fireEvent.click(screen.getByTestId('canvas-node-ref-1'));
    fireEvent.click(screen.getByTestId('canvas-node-out-1'), { shiftKey: true });
    expect(useDesignCanvasStore.getState().selectedIds).toEqual(['ref-1', 'out-1']);
    expect(screen.getByTestId('design-canvas-reference-hint').textContent).toBe(zh.design.referenceHint);

    fireEvent.click(screen.getByTestId('canvas-node-out-2'), { shiftKey: true });
    expect(useDesignCanvasStore.getState().selectedIds).toEqual(['ref-1', 'out-1', 'out-2']);
    expect(screen.getByTestId('design-canvas-reference-hint').textContent).toBe(zh.design.referenceHint);

    fireEvent.click(screen.getByTestId('canvas-node-out-3'), { shiftKey: true });
    expect(useDesignCanvasStore.getState().selectedIds).toEqual(['out-1', 'out-2', 'out-3']);
    expect(screen.getByTestId('design-canvas-reference-hint').textContent).toBe(zh.design.referenceHint);
  });

  it('窄栏从打开的图层面板单选和 Shift 加选时显示完整参考图提示', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(383);
    render(<DesignCanvasTab />);
    const toggle = screen.getByTestId('design-canvas-sidepanel-toggle');
    fireEvent.click(toggle);
    fireEvent.click(screen.getByText('Layer ref-1'));
    expect(screen.getByTestId('design-canvas-reference-hint').textContent).toBe(zh.design.referenceHint);

    fireEvent.click(screen.getByText('Layer out-2'), { shiftKey: true });
    fireEvent.click(screen.getByText('Layer out-1'), { shiftKey: true });
    expect(useDesignCanvasStore.getState().selectedIds).toEqual(['ref-1', 'out-2', 'out-1']);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('design-canvas-reference-hint').textContent).toBe(zh.design.referenceHint);
  });

  it.each(['connect', 'rect', 'text'])('图解工具 %s 激活时隐藏参考图提示', (tool) => {
    render(<DesignCanvasTab />);
    fireEvent.click(screen.getByTestId('canvas-node-ref-1'));
    expect(screen.getByTestId('design-canvas-reference-hint')).toBeTruthy();

    act(() => captured.setTool?.(tool));
    if (tool !== 'text') expect(screen.getByTestId('design-canvas-diagram-hint')).toBeTruthy();
    fireEvent.click(screen.getByTestId('canvas-node-ref-1'));
    expect(useDesignCanvasStore.getState().selectedIds).toEqual(['ref-1']);
    expect(screen.queryByTestId('design-canvas-reference-hint')).toBeNull();
  });
});
