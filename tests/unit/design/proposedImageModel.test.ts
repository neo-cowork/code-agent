// ADR-026 二刀红线②：agent 不得引入新模型/端点——resolveProposedImageModel 解析口径。
import { describe, it, expect } from 'vitest';
import { resolveProposedImageModel } from '../../../src/renderer/components/design/designProposedImageGen';
import { DESIGN_IMAGE_MODELS } from '../../../src/shared/constants/pricing';
import { IMAGE_MULTI_REF } from '../../../src/shared/constants/visualModels';

describe('resolveProposedImageModel（红线②）', () => {
  it('agent 指定的内置 t2i 模型：采纳', () => {
    expect(resolveProposedImageModel('wanx-t2i', 'cogview-4')).toBe('wanx-t2i');
    expect(resolveProposedImageModel('gpt-image-2', 'wanx-t2i')).toBe('gpt-image-2');
  });

  it('未知/自定义模型 id：回退表单默认（不让 agent 引入新端点）', () => {
    expect(resolveProposedImageModel('some-custom-endpoint', 'wanx-t2i')).toBe('wanx-t2i');
    expect(resolveProposedImageModel('gpt-9-ultra', 'cogview-4')).toBe('cogview-4');
  });

  it('未指定 model：用表单默认', () => {
    expect(resolveProposedImageModel(undefined, 'wanx-t2i')).toBe('wanx-t2i');
    expect(resolveProposedImageModel('', 'flux-2')).toBe('flux-2');
  });

  it('带画布参考图：内置模型 1 张走万相编辑、2-3 张走 qwen 多图编辑', () => {
    expect(resolveProposedImageModel('cogview-4', 'wanx-t2i', 1)).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(resolveProposedImageModel(undefined, 'cogview-4', 1)).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(resolveProposedImageModel(undefined, '', 1)).toBe(DESIGN_IMAGE_MODELS.edit);
    expect(resolveProposedImageModel('cogview-4', 'wanx-t2i', 2)).toBe(IMAGE_MULTI_REF.MODEL);
    expect(resolveProposedImageModel(undefined, 'wanx-t2i', 3)).toBe(IMAGE_MULTI_REF.MODEL);
    expect(resolveProposedImageModel('wanx-t2i', 'custom-hq', 1)).toBe(DESIGN_IMAGE_MODELS.edit);
  });

  it('带画布参考图：自定义与桥接模型保留原 id 交给 host，不偷换成万相/qwen', () => {
    expect(resolveProposedImageModel(undefined, 'custom-hq', 1)).toBe('custom-hq');
    expect(resolveProposedImageModel(undefined, 'custom-hq', 2)).toBe('custom-hq');
    expect(resolveProposedImageModel('unknown-custom-op', 'custom-hq', 3)).toBe('custom-hq');
    expect(resolveProposedImageModel(undefined, 'openai:gpt-image-1', 1)).toBe('openai:gpt-image-1');
    expect(resolveProposedImageModel(undefined, 'openai:gpt-image-1', 3)).toBe('openai:gpt-image-1');
  });
});
