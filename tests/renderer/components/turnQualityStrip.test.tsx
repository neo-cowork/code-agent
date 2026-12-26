// @vitest-environment jsdom
// ---------------------------------------------------------------------------
// TurnQualityStrip 降级为安静徽标：
//  默认（开发者模式关）→ 只显示模型名的小徽标，无评分/记忆 chip/展开交互；
//  开发者模式开 → 恢复评分 chip + 可展开五维评分详情。
// ---------------------------------------------------------------------------
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import type { TurnQualitySummary } from '../../../src/shared/contract/turnQuality';
import { TurnQualityStrip } from '../../../src/renderer/components/features/chat/TurnQualityStrip';
import { SessionModelsContext } from '../../../src/renderer/components/features/chat/sessionModelsContext';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: vi.fn().mockResolvedValue(undefined) },
}));

const summary: TurnQualitySummary = {
  memory: {
    mode: 'auto',
    blocks: [
      {
        blockType: 'seed-memory',
        trigger: 'session_start',
        source: 'memory-packer',
        injected: true,
        chars: 120,
        count: 1,
        items: [
          {
            entryId: 'mem-entry-1',
            title: 'Memory Rule',
            kind: 'project',
            scope: 'project',
            status: 'active',
            preview: 'Keep retrieval visible.',
          },
        ],
      },
    ],
  },
  strategy: {
    provider: 'zhipu',
    model: 'glm-5',
    reason: '路由原因 user-selected',
  },
  capabilities: { agentName: 'coder', toolsUsed: ['bash'] },
  score: {
    score: 88,
    max: 100,
    grade: 'good',
    breakdown: [
      { dimension: 'strategy', score: 18, max: 20, status: 'good', reasons: ['路由原因 user-selected'] },
    ],
  },
} as TurnQualitySummary;

// 无记忆注入的轮次：安静徽标测试用它，避免记忆 chip（有按钮）干扰「无交互」断言。
const quiet = { ...summary, memory: { mode: 'auto', blocks: [] } } as TurnQualitySummary;

const initialLanguage = useAppStore.getState().language;

beforeEach(() => useAppStore.setState({ language: 'zh' }));
afterEach(() => useAppStore.setState({ language: initialLanguage }));

describe('TurnQualityStrip', () => {
  beforeEach(() => {
    useAppStore.setState({ developerMode: false });
    useAgentRegistryStore.setState({ entries: [], isLoaded: true });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders only a quiet model-name badge for regular users', () => {
    const { container } = render(<TurnQualityStrip summary={quiet} />);
    const text = container.textContent || '';
    expect(text).toContain('glm-5');
    expect(text).not.toContain('88');
    expect(text).not.toContain('记忆');
    // 非交互：不渲染任何按钮/展开控件
    expect(container.querySelector('button')).toBeNull();
    expect(container.querySelector('[aria-expanded]')).toBeNull();
  });

  it('手动指定 agent 后，非开发者模式也透出安静 agent 徽标（本轮由 X 执行）', () => {
    const { container } = render(<TurnQualityStrip summary={quiet} />);
    const text = container.textContent || '';
    expect(text).toContain('coder');
    // 仍然安静：无按钮、无展开
    expect(container.querySelector('button')).toBeNull();
  });

  it('自动路由默认 agent（default/缺失）不显示 agent 徽标', () => {
    const auto: TurnQualitySummary = {
      ...quiet,
      capabilities: { agentName: 'default', toolsUsed: [] },
    } as TurnQualitySummary;
    const { container } = render(<TurnQualityStrip summary={auto} />);
    expect(container.textContent || '').not.toContain('default');

    const missing: TurnQualitySummary = {
      ...quiet,
      capabilities: { toolsUsed: [] },
    } as TurnQualitySummary;
    const { container: c2 } = render(<TurnQualityStrip summary={missing} />);
    expect((c2.textContent || '')).toContain('glm-5');
  });

  it('显式选择降级（requestedAgentId ≠ agentId）→ 安静警示徽标透出「未生效」', () => {
    const degraded: TurnQualitySummary = {
      ...quiet,
      capabilities: { agentId: 'default', agentName: 'default', requestedAgentId: 'ghost-agent', toolsUsed: [] },
    } as TurnQualitySummary;
    const { container } = render(<TurnQualityStrip summary={degraded} />);
    const text = container.textContent || '';
    expect(text).toContain('ghost-agent');
    expect(text).toContain('未生效');
    // 仍然安静：无按钮、无展开
    expect(container.querySelector('button')).toBeNull();
  });

  it('显式选择命中（requestedAgentId === agentId）→ 不出现「未生效」警示', () => {
    const hit: TurnQualitySummary = {
      ...quiet,
      capabilities: { agentId: 'coder', agentName: 'coder', requestedAgentId: 'coder', toolsUsed: [] },
    } as TurnQualitySummary;
    const { container } = render(<TurnQualityStrip summary={hit} />);
    const text = container.textContent || '';
    expect(text).toContain('coder');
    expect(text).not.toContain('未生效');
  });

  it('unescapes html entities in memory preview text when expanded in developer mode', () => {
    useAppStore.setState({ developerMode: true });
    const escaped: TurnQualitySummary = {
      ...summary,
      memory: {
        ...summary.memory,
        blocks: [
          {
            ...summary.memory.blocks[0],
            blockType: 'failure_journal',
            items: [
              {
                ...(summary.memory.blocks[0].items?.[0] as object),
                entryId: 'fj-1',
                preview: '&gt; 工具调用失败 &amp; 已重试',
              },
            ],
          },
        ],
      },
    } as TurnQualitySummary;
    const { container } = render(<TurnQualityStrip summary={escaped} />);
    fireEvent.click(container.querySelector('[aria-expanded]')!);
    const text = container.textContent || '';
    expect(text).toContain('> 工具调用失败 & 已重试');
    expect(text).not.toContain('&gt;');
  });

  it('renders the score chip with expandable details in developer mode', () => {
    useAppStore.setState({ developerMode: true });
    const { container } = render(<TurnQualityStrip summary={summary} />);
    expect(container.textContent).toContain('88/100');
    const toggle = container.querySelector('[aria-expanded]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle!);
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('18/20');
  });

  it('单模型会话：模型徽标是每轮重复的噪音，隐藏', () => {
    const { container } = render(
      <SessionModelsContext.Provider value={new Set(['glm-5'])}>
        <TurnQualityStrip summary={summary} />
      </SessionModelsContext.Provider>,
    );
    // 模型名不显示，但 agent 徽标（另一信息源）不受影响
    expect(container.textContent || '').not.toContain('glm-5');
    expect(container.textContent || '').toContain('coder');
  });

  it('多模型会话：模型徽标恢复显示（模型归属变成有效信息）', () => {
    const { container } = render(
      <SessionModelsContext.Provider value={new Set(['glm-5', 'deepseek-v4-flash'])}>
        <TurnQualityStrip summary={summary} />
      </SessionModelsContext.Provider>,
    );
    expect(container.textContent || '').toContain('glm-5');
  });

  it('(a) 开发者模式：只注入常驻 user-directives 的轮次显示「记忆 0」', () => {
    useAppStore.setState({ developerMode: true });
    const directivesOnly: TurnQualitySummary = {
      ...summary,
      memory: {
        mode: 'auto',
        blocks: [
          {
            blockType: 'user-directives',
            trigger: 'session_start',
            source: 'directive-memory-packer',
            injected: true,
            chars: 200,
            count: 1,
            items: [
              { entryId: 'dir-1', title: 'Always give the conclusion first', kind: 'directive', scope: 'global', status: 'active' },
            ],
          },
        ],
      },
    } as TurnQualitySummary;
    const { container } = render(<TurnQualityStrip summary={directivesOnly} />);
    fireEvent.click(container.querySelector('[aria-expanded]')!);
    const text = container.textContent || '';
    expect(text).toContain('记忆 0');
    expect(text).not.toMatch(/记忆 [1-9]/);
  });

  it('(b) 开发者模式：user-directives + 2 条 user-memory 显示「记忆 2」', () => {
    useAppStore.setState({ developerMode: true });
    const mixed: TurnQualitySummary = {
      ...summary,
      memory: {
        mode: 'auto',
        blocks: [
          {
            blockType: 'user-directives',
            trigger: 'session_start',
            source: 'directive-memory-packer',
            injected: true,
            chars: 200,
            count: 1,
            items: [
              { entryId: 'dir-1', title: 'Always give the conclusion first', kind: 'directive', scope: 'global', status: 'active' },
            ],
          },
          {
            blockType: 'user-memory',
            trigger: 'session_start',
            source: 'memory-packer',
            injected: true,
            chars: 300,
            count: 2,
            items: [
              { entryId: 'mem-1', title: '周报结构', kind: 'user', scope: 'global', status: 'active' },
              { entryId: 'mem-2', title: '受众是团队', kind: 'user', scope: 'global', status: 'active' },
            ],
          },
        ],
      },
    } as TurnQualitySummary;
    const { container } = render(<TurnQualityStrip summary={mixed} />);
    fireEvent.click(container.querySelector('[aria-expanded]')!);
    const text = container.textContent || '';
    expect(text).toContain('记忆 2');
    expect(text).not.toContain('记忆 3');
  });

  it('本轮发生重路由/fallback（model ≠ requestedModel）时即使单模型会话也显示', () => {
    const rerouted: TurnQualitySummary = {
      ...summary,
      strategy: { provider: 'zhipu', model: 'glm-5', requestedModel: 'glm-5-turbo', reason: 'fallback-availability' },
    } as TurnQualitySummary;
    const { container } = render(
      <SessionModelsContext.Provider value={new Set(['glm-5'])}>
        <TurnQualityStrip summary={rerouted} />
      </SessionModelsContext.Provider>,
    );
    expect(container.textContent || '').toContain('glm-5');
  });
});

const expertSummary: TurnQualitySummary = {
  ...summary,
  capabilities: {
    agentId: 'weekly-helper', agentName: 'weekly-helper',
    requestedAgentId: 'weekly-helper', toolsUsed: [],
  },
};

function registerExpert(displayName?: string) {
  useAgentRegistryStore.getState().setEntries([{
    id: 'weekly-helper', name: 'weekly-helper', displayName,
    description: '', source: 'user', modelTier: 'balanced', readonly: false, tools: [],
  }]);
}

describe('TurnQualityStrip expert display name', () => {
  beforeEach(() => {
    useAppStore.setState({ developerMode: false });
    useAgentRegistryStore.setState({ entries: [], isLoaded: true });
  });
  afterEach(cleanup);

  it('shows the registry display name on replies without changing the persisted agent id', () => {
    registerExpert('小满');
    const { container } = render(<TurnQualityStrip summary={expertSummary} />);
    expect(container.textContent).toContain('小满');
    expect(container.textContent).not.toContain('weekly-helper');
    expect(expertSummary.capabilities?.agentId).toBe('weekly-helper');
  });

  it('keeps the registry name when no display name exists', () => {
    registerExpert();
    const { container } = render(<TurnQualityStrip summary={expertSummary} />);
    expect(container.textContent).toContain('weekly-helper');
  });

  it('uses the registry name before a stale event name', () => {
    registerExpert();
    const { container } = render(<TurnQualityStrip summary={{
      ...expertSummary, capabilities: { ...expertSummary.capabilities!, agentName: 'old-name' },
    }} />);
    expect(container.textContent).toContain('weekly-helper');
    expect(container.textContent).not.toContain('old-name');
  });

  it('updates an already rendered reply when the registry refresh arrives', () => {
    const { container } = render(<TurnQualityStrip summary={expertSummary} />);
    expect(container.textContent).toContain('weekly-helper');
    act(() => registerExpert('小满'));
    expect(container.textContent).toContain('小满');
    expect(container.textContent).not.toContain('weekly-helper');
  });

  it('resolves the requested expert label and keeps the not-applied warning', () => {
    registerExpert('小满');
    const { container } = render(<TurnQualityStrip summary={{
      ...expertSummary,
      capabilities: { agentId: 'default', agentName: 'default', requestedAgentId: 'weekly-helper', toolsUsed: [] },
    }} />);
    expect(container.textContent).toContain('小满');
    expect(container.textContent).toContain('未生效');
    expect(container.textContent).not.toContain('weekly-helper');
  });

  it('uses the same display name for the developer attribution and scorecard', () => {
    registerExpert('小满');
    useAppStore.setState({ developerMode: true });
    const { container } = render(<TurnQualityStrip summary={{
      ...expertSummary,
      agentScorecard: {
        agentId: 'weekly-helper', agentName: 'weekly-helper', model: summary.strategy.model,
        memoryUsed: 0, toolsUsed: 0, warnings: 0, score: summary.score,
      },
    } as TurnQualitySummary} />);
    fireEvent.click(container.querySelector('[aria-expanded]')!);
    expect(container.textContent?.match(/小满/g)?.length).toBe(2);
    expect(container.textContent).not.toContain('weekly-helper');
  });
  describe('memory source chip (non-developer)', () => {
    const withItems = (extra: Partial<TurnQualitySummary['memory']> = {}): TurnQualitySummary => ({
      ...summary,
      memory: { ...summary.memory, ...extra },
    }) as TurnQualitySummary;
    const itemBlock = (id: string, title: string, preview: string) => ({
      blockType: 'seed-memory' as const, trigger: 'session_start', source: 'memory-packer',
      injected: true, chars: 10, count: 1,
      items: [{ entryId: id, title, kind: 'project' as const, scope: 'project' as const, status: 'active' as const, score: 0.93, preview }],
    });

    it('shows a count chip (zh) and expands to titles + previews without scores or entry ids', () => {
      useAppStore.setState({ language: 'zh' } as never);
      const s = withItems({ blocks: [itemBlock('mem-secret-1', '上次会议决策', '决定周五上线'), itemBlock('mem-secret-2', '评审人', '由小王负责')] });
      const { container } = render(<TurnQualityStrip summary={s} />);
      const chip = container.querySelector('button') as HTMLButtonElement;
      expect(chip.textContent).toContain('参考了 2 条记忆');
      expect(container.textContent).not.toContain('上次会议决策');
      fireEvent.click(chip);
      const text = container.textContent || '';
      expect(text).toContain('上次会议决策');
      expect(text).toContain('决定周五上线');
      expect(text).toContain('设置 → 记忆');
      expect(text).not.toContain('mem-secret');
      expect(text).not.toContain('0.93');
      expect(text).not.toMatch(/Seed|Index|Hint/);
    });

    it('shows the English label and hint', () => {
      useAppStore.setState({ language: 'en' } as never);
      const { container } = render(<TurnQualityStrip summary={withItems()} />);
      const chip = container.querySelector('button') as HTMLButtonElement;
      expect(chip.textContent).toContain('Used 1 memory');
      expect(chip.textContent).not.toContain('memories');
      fireEvent.click(chip);
      expect(container.textContent).toContain('Settings → Memory');
      useAppStore.setState({ language: 'zh' } as never);
    });

    const entry = (entryId: string, title: string, kind: 'user' | 'directive') => ({
      entryId,
      title,
      kind,
      scope: 'global' as const,
      status: 'active' as const,
      preview: title,
    });
    const packedBlock = (
      blockType: 'user-memory' | 'user-directives',
      source: string,
      items: ReturnType<typeof entry>[],
    ) => ({
      blockType,
      trigger: 'session_start',
      source,
      injected: true,
      chars: 80,
      count: items.length,
      items,
    });

    it('(a) only user-directives with items shows no chip', () => {
      useAppStore.setState({ language: 'zh' } as never);
      const s = withItems({
        blocks: [packedBlock('user-directives', 'directive-memory-packer', [
          entry('dir-1', '周报用中文', 'directive'),
          entry('dir-2', '不写套话', 'directive'),
        ])],
      });
      const { container } = render(<TurnQualityStrip summary={s} />);
      expect(container.querySelector('button')).toBeNull();
      expect(container.textContent).not.toContain('参考了');
    });

    it('(b) only user-memory with items shows a chip whose count equals those items', () => {
      useAppStore.setState({ language: 'zh' } as never);
      const s = withItems({
        blocks: [packedBlock('user-memory', 'memory-packer', [
          entry('mem-1', '周报分三段', 'user'),
        ])],
      });
      const { container } = render(<TurnQualityStrip summary={s} />);
      expect(container.querySelector('button')?.textContent).toContain('参考了 1 条记忆');
    });

    it('(c) directives plus user-memory counts only user-memory items, even when entry ids overlap', () => {
      useAppStore.setState({ language: 'zh' } as never);
      const s = withItems({
        blocks: [
          packedBlock('user-directives', 'directive-memory-packer', [
            entry('overlap-1', '指令专属标题', 'directive'),
            entry('dir-only', '不要出现的指令', 'directive'),
          ]),
          packedBlock('user-memory', 'memory-packer', [
            entry('overlap-1', '周报结构', 'user'),
            entry('mem-only', '受众是团队', 'user'),
          ]),
        ],
      });
      const { container } = render(<TurnQualityStrip summary={s} />);
      const chip = container.querySelector('button') as HTMLButtonElement;
      expect(chip.textContent).toContain('参考了 2 条记忆');
      expect(chip.textContent).not.toContain('参考了 3');
      fireEvent.click(chip);
      const text = container.textContent || '';
      expect(text).toContain('周报结构');
      expect(text).toContain('受众是团队');
      expect(text).not.toContain('指令专属标题');
      expect(text).not.toContain('不要出现的指令');
    });

    it('(d) user-memory database-seed without items shows no chip', () => {
      useAppStore.setState({ language: 'zh' } as never);
      const s = withItems({
        blocks: [{
          blockType: 'user-memory',
          trigger: 'session_start',
          source: 'database-seed',
          injected: true,
          chars: 50,
          count: 3,
        }],
      });
      const { container } = render(<TurnQualityStrip summary={s} />);
      expect(container.querySelector('button')).toBeNull();
      expect(container.textContent).not.toContain('参考了');
    });

    it('shows no chip when only the always-on memory_index (and other non-content blocks) was injected', () => {
      const blocks = (['memory_index', 'memory_hint', 'recent_conversations', 'failure_journal'] as const).map((blockType) => ({
        blockType, trigger: 'memory_index_available', source: 'light-memory-index', injected: true, chars: 200, count: 5,
      }));
      const { container } = render(<TurnQualityStrip summary={withItems({ blocks })} />);
      expect(container.querySelector('button')).toBeNull();
      expect(container.textContent).not.toContain('参考了');
    });

    it('shows no chip when memory is off, not injected, or count is 0', () => {
      const off = withItems({ mode: 'off' });
      const notInjected = withItems({ blocks: [{ ...summary.memory.blocks[0], injected: false }] });
      const zero = withItems({ blocks: [{ ...summary.memory.blocks[0], count: 0 }] });
      for (const s of [off, notInjected, zero]) {
        const { container, unmount } = render(<TurnQualityStrip summary={s} />);
        expect(container.querySelector('button')).toBeNull();
        expect(container.textContent).not.toContain('参考了');
        unmount();
      }
    });
  });
});
