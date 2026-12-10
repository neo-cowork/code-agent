// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasAutonomyReviewBar } from '../../../src/renderer/components/design/CanvasAutonomyReviewBar';
import { useDesignCanvasStore } from '../../../src/renderer/components/design/designCanvasStore';
import { emptyCanvasDoc } from '../../../src/renderer/components/design/designCanvasTypes';
import { useDesignStore } from '../../../src/renderer/components/design/designStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { zh } from '../../../src/renderer/i18n/zh';
import { DESIGN_IMAGE_MODELS } from '../../../src/shared/constants/pricing';
import { IMAGE_MULTI_REF } from '../../../src/shared/constants/visualModels';
import { estimateImageCostCny } from '../../../src/shared/media/imageCost';
import type { AutonomyEnvelopeRequest } from '../../../src/shared/contract';

vi.mock('../../../src/renderer/components/design/designFiles', () => ({
  listCustomImageModels: vi.fn(async () => [
    { id: 'custom-hq', modelName: 'flux-pro', costCnyPerImage: 3.0 },
    { id: 'custom-lite', modelName: 'sdxl-lite', costCnyPerImage: 0.05 },
  ]),
}));

const req: AutonomyEnvelopeRequest = {
  requestId: 'auto-1',
  goal: '批量生成活动海报变体',
  proposed: { maxVariants: 3, maxCny: 10 },
};

describe('CanvasAutonomyReviewBar 单价快照与自定义模型地板', () => {
  beforeEach(() => {
    useAppStore.setState({ language: 'zh' });
    useDesignCanvasStore.getState().loadDoc('/tmp/design-test/run-1', {
      ...emptyCanvasDoc(),
      nodes: [
        { id: 'ref-1', src: 'assets/ref-1.png', x: 0, y: 0, width: 200, height: 200, prompt: 'ref', createdAt: 1, createdBy: 'user', role: 'reference' },
        { id: 'out-1', src: 'assets/out-1.png', x: 240, y: 0, width: 200, height: 200, prompt: 'out1', createdAt: 2, createdBy: 'agent', role: 'output' },
        { id: 'out-2', src: 'assets/out-2.png', x: 480, y: 0, width: 200, height: 200, prompt: 'out2', createdAt: 3, createdBy: 'agent', role: 'output' },
      ],
    });
  });

  afterEach(() => {
    cleanup();
    useDesignCanvasStore.getState().resetCanvas();
  });

  it('高价自定义模型在选中 1-3 张参考图时仍守住自定义模型单价地板', async () => {
    useDesignStore.setState({ imageModel: 'custom-hq' });
    useDesignCanvasStore.getState().setSelected(['ref-1']);
    const onGrant = vi.fn();

    render(<CanvasAutonomyReviewBar request={req} onGrant={onGrant} onDecline={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/¥9\.00/)).toBeTruthy();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: zh.design.autonomyGrant }));
    });
    expect(onGrant).toHaveBeenCalledWith({ maxVariants: 3, maxCny: 10 }, 3.0);
  });

  it('内置模型在选中 1 张与 3 张参考图时按万相编辑与 qwen 多图单价估算', async () => {
    useDesignStore.setState({ imageModel: 'wanx-t2i' });
    useDesignCanvasStore.getState().setSelected(['ref-1']);
    const onGrant = vi.fn();

    render(<CanvasAutonomyReviewBar request={req} onGrant={onGrant} onDecline={vi.fn()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: zh.design.autonomyGrant }));
    });
    expect(onGrant).toHaveBeenLastCalledWith(
      { maxVariants: 3, maxCny: 10 },
      estimateImageCostCny(DESIGN_IMAGE_MODELS.edit),
    );

    act(() => {
      useDesignCanvasStore.getState().setSelected(['ref-1', 'out-1', 'out-2']);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: zh.design.autonomyGrant }));
    });
    expect(onGrant).toHaveBeenLastCalledWith(
      { maxVariants: 3, maxCny: 10 },
      estimateImageCostCny(IMAGE_MULTI_REF.MODEL),
    );
  });

  it('低价自定义模型在画布有参考图时保持自定义单价，不误按万相/qwen 上浮', async () => {
    useDesignStore.setState({ imageModel: 'custom-lite' });
    useDesignCanvasStore.getState().setSelected(['ref-1', 'out-1', 'out-2']);
    const onGrant = vi.fn();

    render(<CanvasAutonomyReviewBar request={req} onGrant={onGrant} onDecline={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/¥0\.15/)).toBeTruthy();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: zh.design.autonomyGrant }));
    });
    expect(onGrant).toHaveBeenCalledWith({ maxVariants: 3, maxCny: 10 }, 0.05);
  });
});
