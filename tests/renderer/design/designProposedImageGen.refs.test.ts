import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateProposedImage } from '../../../src/renderer/components/design/designProposedImageGen';
import { useDesignCanvasStore } from '../../../src/renderer/components/design/designCanvasStore';
import { emptyCanvasDoc, type CanvasImageNode } from '../../../src/renderer/components/design/designCanvasTypes';
import { useDesignStore } from '../../../src/renderer/components/design/designStore';
import { DESIGN_IMAGE_MODELS } from '../../../src/shared/constants/pricing';
import { GENERATION_TOOL_DEFAULT_MODELS } from '../../../src/shared/media/generationToolDefaults';
import { IMAGE_MULTI_REF } from '../../../src/shared/constants/visualModels';

vi.mock('../../../src/renderer/components/design/designFiles', () => ({
  resolveDesignDir: vi.fn(async () => '/tmp/design-test'),
  readWorkspaceImageAsDataUrl: vi.fn(),
}));

vi.mock('../../../src/renderer/components/design/useDesignCanvasGeneration', () => ({
  loadImageDims: vi.fn(async () => ({ width: 512, height: 512 })),
  nextVariantNodeId: vi.fn(() => 'gen-node-1'),
}));

import { readWorkspaceImageAsDataUrl } from '../../../src/renderer/components/design/designFiles';

function imgNode(id: string, src: string, role?: 'reference' | 'output'): CanvasImageNode {
  return {
    id,
    src,
    x: 0,
    y: 0,
    width: 300,
    height: 300,
    prompt: id,
    createdAt: 1,
    createdBy: role === 'reference' ? 'user' : 'agent',
    ...(role ? { role } : {}),
  };
}

describe('generateProposedImage 画布参考图附带与多图顺序路由', () => {
  const invokeMock = vi.fn();

  beforeEach(() => {
    invokeMock.mockReset();
    vi.mocked(readWorkspaceImageAsDataUrl).mockReset();
    (globalThis as unknown as { window?: { domainAPI?: { invoke: typeof invokeMock } } }).window = {
      domainAPI: { invoke: invokeMock },
    };
    useDesignStore.setState({ imageModel: GENERATION_TOOL_DEFAULT_MODELS.image, aspectRatio: '1:1', outputType: 'mockup' });
    useDesignCanvasStore.getState().loadDoc('/tmp/design-test/run-1', {
      ...emptyCanvasDoc(),
      nodes: [
        imgNode('ref-1', 'assets/ref-1.png', 'reference'),
        imgNode('out-1', 'assets/out-1.png', 'output'),
        imgNode('out-2', 'assets/out-2.png', 'output'),
      ],
    });
  });

  afterEach(() => {
    useDesignCanvasStore.getState().resetCanvas();
  });

  it('选中 1 张参考图时附带 referenceImageDataUrl 并切万相编辑模型', async () => {
    useDesignCanvasStore.getState().setSelected(['ref-1']);
    vi.mocked(readWorkspaceImageAsDataUrl).mockImplementation(async (p) => `data:image/png;base64,${p}`);
    invokeMock.mockResolvedValue({ success: true, data: { path: '/tmp/design-test/run-1/assets/gen.png', actualModel: DESIGN_IMAGE_MODELS.edit, costCny: 0.14 } });

    const res = await generateProposedImage({ kind: 'generateImage', prompt: '延续主视觉海报' });
    expect(res.ok).toBe(true);
    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [, action, payload] = invokeMock.mock.calls[0];
    expect(action).toBe('generateDesignImage');
    expect(payload.model).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(payload.referenceImageDataUrl).toBe('data:image/png;base64,/tmp/design-test/run-1/assets/ref-1.png');
    expect(payload.referenceImageDataUrls).toBeUndefined();
    expect(payload.selectionContext?.selectedIds).toEqual(['ref-1']);
  });

  it('Shift 加选 3 张图时按选择顺序附带 referenceImageDataUrls 并切 qwen 多图编辑', async () => {
    useDesignCanvasStore.getState().setSelected(['out-2', 'ref-1', 'out-1']);
    vi.mocked(readWorkspaceImageAsDataUrl).mockImplementation(async (p) => `data:image/png;base64,${p}`);
    invokeMock.mockResolvedValue({ success: true, data: { path: '/tmp/design-test/run-1/assets/gen.png', actualModel: IMAGE_MULTI_REF.MODEL, costCny: 0.5 } });

    const res = await generateProposedImage({ kind: 'generateImage', prompt: '融合图1配色、图2版式与图3元素' });
    expect(res.ok).toBe(true);
    const [, action, payload] = invokeMock.mock.calls[0];
    expect(action).toBe('generateDesignImage');
    expect(payload.model).toBe(IMAGE_MULTI_REF.MODEL);
    expect(payload.referenceImageDataUrl).toBe('data:image/png;base64,/tmp/design-test/run-1/assets/out-2.png');
    expect(payload.referenceImageDataUrls).toEqual([
      'data:image/png;base64,/tmp/design-test/run-1/assets/out-2.png',
      'data:image/png;base64,/tmp/design-test/run-1/assets/ref-1.png',
      'data:image/png;base64,/tmp/design-test/run-1/assets/out-1.png',
    ]);
  });

  it('未选中任何图但画布有参考图时自动附带第一张未淘汰参考图', async () => {
    useDesignCanvasStore.getState().setSelected([]);
    vi.mocked(readWorkspaceImageAsDataUrl).mockImplementation(async (p) => `data:image/png;base64,${p}`);
    invokeMock.mockResolvedValue({ success: true, data: { path: '/tmp/design-test/run-1/assets/gen.png', actualModel: DESIGN_IMAGE_MODELS.edit, costCny: 0.14 } });

    const res = await generateProposedImage({ kind: 'generateImage', prompt: '参考海报风格出图' });
    expect(res.ok).toBe(true);
    const [, , payload] = invokeMock.mock.calls[0];
    expect(payload.model).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(payload.referenceImageDataUrl).toBe('data:image/png;base64,/tmp/design-test/run-1/assets/ref-1.png');
  });

  it('参考图读取失败时 fail-closed 不触发付费出图 IPC', async () => {
    useDesignCanvasStore.getState().setSelected(['ref-1']);
    vi.mocked(readWorkspaceImageAsDataUrl).mockResolvedValue(null);

    const res = await generateProposedImage({ kind: 'generateImage', prompt: '延续主视觉海报' });
    expect(res.ok).toBe(false);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
