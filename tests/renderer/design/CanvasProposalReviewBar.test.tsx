// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, render as renderDom, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CanvasProposalReviewBar } from '../../../src/renderer/components/design/CanvasProposalReviewBar';
import { useDesignCanvasStore } from '../../../src/renderer/components/design/designCanvasStore';
import { emptyCanvasDoc } from '../../../src/renderer/components/design/designCanvasTypes';
import { useDesignStore } from '../../../src/renderer/components/design/designStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import type { CanvasOpProposal } from '../../../src/shared/contract/canvasProposal';
import { DESIGN_IMAGE_MODELS } from '../../../src/shared/constants/pricing';
import { IMAGE_MULTI_REF } from '../../../src/shared/constants/visualModels';
import { estimateImageCostCny, formatCny } from '../../../src/shared/media/imageCost';
import { en } from '../../../src/renderer/i18n/en';

const proposal: CanvasOpProposal = {
  requestId: 'cp-explain',
  rationale: '整理用户流',
  ops: [
    {
      kind: 'moveNode',
      nodeId: 'home',
      x: 120,
      y: 80,
      intent: '移动首页，让主流程从左到右阅读',
      source: 'design_acceptance_contract',
      affectedNodes: ['home'],
    },
    {
      kind: 'addShape',
      shape: { kind: 'sticky', x: 10, y: 20, width: 160, height: 80, text: '待补状态' },
      intent: '补一个状态说明，帮助后续 code handoff',
      source: 'qa_finding',
      affectedNodes: [],
    },
  ],
};

function render(approvalReason: 'user-touched' | 'standard' = 'standard'): string {
  return renderToStaticMarkup(
    <CanvasProposalReviewBar
      proposal={proposal}
      onApply={() => undefined}
      onReject={() => undefined}
      approvalReason={approvalReason}
    />,
  );
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
  useDesignCanvasStore.getState().resetCanvas();
});

describe('CanvasProposalReviewBar', () => {
  it('用户编辑过的内容使用分级审批文案', () => {
    expect(render('user-touched')).toContain('需要你确认：将修改你编辑过的内容');
  });
  it('renders per-op what, why, impact and source explanations', () => {
    const html = render();

    expect(html).toContain('data-testid="proposal-op-explain-0"');
    expect(html).toContain('移动 · home');
    expect(html).toContain('为什么：移动首页，让主流程从左到右阅读');
    expect(html).toContain('影响范围：home');
    expect(html).toContain('来源：验收契约');
    expect(html).toContain('为什么：补一个状态说明，帮助后续 code handoff');
    expect(html).toContain('影响范围：新增画布元素');
    expect(html).toContain('来源：QA 发现');
  });

  it('keeps English i18n keys aligned for proposal explanations', () => {
    expect(en.design.proposalWhy).toContain('{intent}');
    expect(en.design.proposalImpactNodes).toContain('{nodes}');
    expect(en.design.proposalSource).toContain('{source}');
    expect(en.design.proposalSourceAcceptanceContract).toBe('acceptance contract');
    expect(en.design.proposalSourceQaFinding).toBe('QA finding');
  });

  it('prices generateImage proposals by selected canvas references for built-in models, and keeps custom/bridged models untouched', () => {
    useDesignStore.setState({ imageModel: 'gpt-image-2' });
    const genProposal: CanvasOpProposal = {
      requestId: 'cp-gen-ref-price',
      ops: [{ kind: 'generateImage', prompt: '生成延续主视觉的海报' }],
    };

    const { container } = renderDom(
      <CanvasProposalReviewBar
        proposal={genProposal}
        onApply={() => undefined}
        onReject={() => undefined}
      />,
    );
    expect(container.textContent).toContain(formatCny(estimateImageCostCny('gpt-image-2')));

    act(() => {
      useDesignCanvasStore.getState().loadDoc('/tmp/design-test/run-1', {
        ...emptyCanvasDoc(),
        nodes: [
          { id: 'ref-1', src: 'assets/ref-1.png', x: 0, y: 0, width: 200, height: 200, prompt: 'ref', createdAt: 1, createdBy: 'user', role: 'reference' },
          { id: 'out-1', src: 'assets/out-1.png', x: 240, y: 0, width: 200, height: 200, prompt: 'out1', createdAt: 2, createdBy: 'agent', role: 'output' },
          { id: 'out-2', src: 'assets/out-2.png', x: 480, y: 0, width: 200, height: 200, prompt: 'out2', createdAt: 3, createdBy: 'agent', role: 'output' },
        ],
      });
      useDesignCanvasStore.getState().setSelected(['ref-1']);
    });
    expect(container.textContent).toContain(formatCny(estimateImageCostCny(DESIGN_IMAGE_MODELS.edit)));

    act(() => {
      useDesignCanvasStore.getState().setSelected(['ref-1', 'out-1', 'out-2']);
    });
    expect(container.textContent).toContain(formatCny(estimateImageCostCny(IMAGE_MULTI_REF.MODEL)));

    act(() => {
      useDesignStore.setState({ imageModel: 'custom-hq' });
    });
    expect(container.textContent).not.toContain(formatCny(estimateImageCostCny(IMAGE_MULTI_REF.MODEL)));

    act(() => {
      useDesignStore.setState({ imageModel: 'openai:gpt-image-1' });
    });
    expect(container.textContent).not.toContain(formatCny(estimateImageCostCny(IMAGE_MULTI_REF.MODEL)));
  });
});
