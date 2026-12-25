// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import type {
  AgentEngineFailureCategory,
  BillingMode,
  ModelCapabilityNeed,
  ModelCostPolicy,
  ModelDecisionEventData,
  ModelDecisionReason,
  ModelExternalEngineSnapshot,
  ModelProviderHealthStatus,
  ModelSpeedPolicy,
  ModelTaskClass,
  ModelToolPolicy,
  TaskPlan,
} from '@shared/contract';
import type { TurnQualitySummary } from '@shared/contract/turnQuality';
import { RouteTraceChip } from '../../../src/renderer/components/features/chat/RouteTraceChip';
import { TurnQualityStrip } from '../../../src/renderer/components/features/chat/TurnQualityStrip';
import { StreamingIndicator } from '../../../src/renderer/components/features/chat/StreamingIndicator';
import { InlineStrip } from '../../../src/renderer/components/features/chat/InlineStrip';
import { PinnedTodoBar } from '../../../src/renderer/components/features/chat/PinnedTodoBar';
import { ExpandableContent } from '../../../src/renderer/components/features/chat/ExpandableContent';
import { ResearchProgress, type ResearchPhase } from '../../../src/renderer/components/features/chat/ResearchProgress';
import { SemanticResearchIndicator } from '../../../src/renderer/components/features/chat/SemanticResearchIndicator';
import { SessionDiffSummary } from '../../../src/renderer/components/features/chat/SessionDiffSummary';
import { buildNeoWorkCardDraftRequest, submitNeoTagContinuation } from '../../../src/renderer/components/features/chat/neoTagSubmit';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useContextCompactionStore } from '../../../src/renderer/stores/contextCompactionStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useMessageActionStore } from '../../../src/renderer/stores/messageActionStore';
import { toast } from '../../../src/renderer/hooks/useToast';
import ipcService from '../../../src/renderer/services/ipcService';

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

function assertNoCjkInTree(container: HTMLElement): void {
  const text = container.textContent ?? '';
  expect(text, `Unexpected CJK in textContent: ${text}`).not.toMatch(CJK_RE);
  const elements = container.querySelectorAll('*');
  for (const el of elements) {
    const title = el.getAttribute('title');
    if (title) {
      expect(title, `Unexpected CJK in title: ${title}`).not.toMatch(CJK_RE);
    }
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel) {
      expect(ariaLabel, `Unexpected CJK in aria-label: ${ariaLabel}`).not.toMatch(CJK_RE);
    }
  }
}

const initialLanguage = useAppStore.getState().language;
const initialDeveloperMode = useAppStore.getState().developerMode;

beforeEach(() => {
  useAppStore.setState({ language: 'en', developerMode: true });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: initialLanguage, developerMode: initialDeveloperMode });
  useContextCompactionStore.setState({ status: 'idle', result: null, error: null });
  vi.restoreAllMocks();
});

describe('RouteTraceChip English completeness', () => {
  const allReasons: ModelDecisionReason[] = [
    'user-selected', 'default-model', 'role-tier', 'simple-task-free', 'billing-gate-skip',
    'strategy-fast', 'strategy-main', 'strategy-deep', 'strategy-vision',
    'capability-vision', 'capability-fallback', 'fallback-availability',
  ];
  const allTasks: ModelTaskClass[] = [
    'simple', 'coding', 'vision', 'search', 'artifact', 'long-context', 'multi-tool', 'unknown',
  ];
  const allCostPolicies: ModelCostPolicy[] = [
    'save-cost', 'plan-no-savings', 'unknown-conservative', 'user-locked', 'neutral',
  ];
  const allBillingModes: BillingMode[] = ['free', 'plan', 'payg', 'unknown'];
  const allSpeedPolicies: ModelSpeedPolicy[] = [
    'fast-path', 'normal', 'provider-degraded', 'fallback-recovery',
  ];
  const allToolPolicies: ModelToolPolicy[] = ['runtime-checked', 'disabled-by-model', 'unknown'];
  const allCapabilities: ModelCapabilityNeed[] = [
    'vision', 'code', 'search', 'artifact', 'long-context', 'tool-use',
  ];
  const allHealthStatuses: ModelProviderHealthStatus[] = [
    'healthy', 'degraded', 'unavailable', 'recovering', 'unknown',
  ];
  const allEngineKinds: ModelExternalEngineSnapshot['kind'][] = [
    'codex_cli', 'claude_code', 'mimo_code', 'kimi_code', 'codebuddy_code',
    'grok_cli', 'dsh_cli', 'kimi_code_acp',
  ];
  const allInstallStates: ModelExternalEngineSnapshot['installState'][] = ['builtin', 'installed', 'missing'];
  const allRuntimeStates: ModelExternalEngineSnapshot['runtimeState'][] = [
    'ready', 'not_configured', 'blocked', 'error', 'unknown',
  ];
  type Rel = NonNullable<ModelExternalEngineSnapshot['reliability']>;
  const allCliStatuses: Rel['cliStatus'][] = ['available', 'missing', 'error', 'not_checked'];
  const allAuthStates: Rel['authState'][] = ['authenticated', 'needs_login', 'not_checked', 'unknown'];
  const allQuotaStates: Rel['quotaState'][] = ['available', 'limited', 'exhausted', 'not_checked', 'unknown'];
  const allStreamModes: Rel['streamingMode'][] = ['stream_json', 'json', 'text', 'none', 'unknown'];
  const allToolSupports: Rel['toolSupport'][] = ['none', 'read_only_cli_tools', 'workspace_tools', 'mcp_bridge', 'unknown'];
  const allTranscriptModes: Rel['transcriptMode'][] = [
    'clean_stream_json', 'raw_terminal', 'final_text', 'session_import', 'unknown',
  ];
  const allFailureCategories: AgentEngineFailureCategory[] = [
    'auth', 'quota', 'timeout', 'network', 'permission', 'missing_cli', 'model_config', 'runtime', 'unknown',
  ];

  it('renders every enum member without CJK in text, title, or aria-label', () => {
    const maxLen = Math.max(
      allReasons.length, allTasks.length, allCostPolicies.length, allBillingModes.length,
      allSpeedPolicies.length, allToolPolicies.length, allHealthStatuses.length,
      allEngineKinds.length, allInstallStates.length, allRuntimeStates.length,
      allCliStatuses.length, allAuthStates.length, allQuotaStates.length,
      allStreamModes.length, allToolSupports.length, allTranscriptModes.length,
    );

    for (let i = 0; i < maxLen; i++) {
      const decision: ModelDecisionEventData = {
        requestedProvider: 'openai',
        requestedModel: 'gpt-4o',
        resolvedProvider: 'anthropic',
        resolvedModel: 'claude-sonnet-4',
        reason: allReasons[i % allReasons.length],
        role: i % 2 === 0 ? 'coder' : null,
        billingMode: allBillingModes[i % allBillingModes.length],
        fallbackFrom: null,
        taskClass: allTasks[i % allTasks.length],
        complexityScore: 0.42,
        costPolicy: allCostPolicies[i % allCostPolicies.length],
        speedPolicy: allSpeedPolicies[i % allSpeedPolicies.length],
        toolPolicy: allToolPolicies[i % allToolPolicies.length],
        capabilityNeeds: allCapabilities,
        providerIdentity: {
          provider: 'openai',
          sourceLabel: i % 2 === 0 ? 'OpenAI' : undefined,
          displayName: 'OpenAI',
          protocol: 'openai',
          transportLabel: i % 2 === 0 ? 'OpenAI-compatible' : undefined,
          endpoint: 'https://api.openai.com/v1',
        },
        providerHealthSnapshot: {
          provider: 'openai',
          status: allHealthStatuses[i % allHealthStatuses.length],
          sampledAt: Date.now() - 10_000,
          latencyP50: 120,
          latencyP95: 340,
          errorRate: 0.02,
        },
        toolStrategy: {
          visibleToolCount: i === 0 ? 1 : 2,
          toolNamesPreview: ['Read'],
          mcpToolCount: i % 3,
          mcpServerIds: i % 3 > 0 ? ['github'] : [],
          programmaticToolCalling: 'available',
          programmaticToolCount: 2,
        },
        externalEngine: {
          kind: allEngineKinds[i % allEngineKinds.length],
          label: 'External Engine',
          installState: allInstallStates[i % allInstallStates.length],
          runtimeState: allRuntimeStates[i % allRuntimeStates.length],
          executable: i % 2 === 0,
          capabilities: [],
          version: '1.0.0',
          reliability: {
            cliStatus: allCliStatuses[i % allCliStatuses.length],
            authState: allAuthStates[i % allAuthStates.length],
            quotaState: allQuotaStates[i % allQuotaStates.length],
            streamingMode: allStreamModes[i % allStreamModes.length],
            toolSupport: allToolSupports[i % allToolSupports.length],
            transcriptMode: allTranscriptModes[i % allTranscriptModes.length],
            partialMessages: true,
            mcpBridge: true,
          },
        },
      };

      const { container } = render(
        <RouteTraceChip decision={decision} defaultExpanded={true} defaultDiagnosticsExpanded={true} />,
      );
      assertNoCjkInTree(container);
      if (i === 0) {
        expect(container.textContent).toContain('1 visible tool');
        expect(container.textContent).toContain('No external tools used');
      }
      if (i === 1) {
        expect(container.textContent).toContain('2 visible tools');
        expect(container.textContent).toContain('1 external tool');
      }
      if (i === 2) {
        expect(container.textContent).toContain('2 external tools');
      }
      cleanup();
    }
  });

  it('renders English suggestions for all 9 external engine failure categories', () => {
    for (const category of allFailureCategories) {
      const decision: ModelDecisionEventData = {
        requestedProvider: 'openai',
        requestedModel: 'gpt-4o',
        resolvedProvider: 'openai',
        resolvedModel: 'gpt-4o',
        reason: 'user-selected',
        role: null,
        billingMode: 'plan',
        fallbackFrom: null,
        externalEngine: {
          kind: 'codex_cli',
          label: 'Codex CLI',
          installState: 'installed',
          runtimeState: 'error',
          executable: false,
          capabilities: [],
          failure: {
            category,
            reason: `${category}_err`,
            message: 'host error',
            suggestion: '宿主写死的中文建议',
            retryable: category === 'timeout',
            occurredAt: Date.now() - 10_000,
            statusCode: 500,
            exitCode: 1,
          },
        },
      };
      const { container, getByTestId } = render(
        <RouteTraceChip decision={decision} defaultExpanded={true} defaultDiagnosticsExpanded={true} />,
      );
      assertNoCjkInTree(container);
      expect(getByTestId('route-trace-suggestion').textContent?.trim().length).toBeGreaterThan(10);
      cleanup();
    }
  });

  it('pluralizes sample and failure ages across all ranges (just now, 1/2 min, 1/2 hour, 1/2 day)', () => {
    const now = Date.now();
    const cases: Array<[number, string, string]> = [
      [10_000, 'Sampled just now', 'Failed just now'],
      [60_000, 'Sampled 1 minute ago', 'Failed 1 minute ago'],
      [2 * 60_000, 'Sampled 2 minutes ago', 'Failed 2 minutes ago'],
      [60 * 60_000, 'Sampled 1 hour ago', 'Failed 1 hour ago'],
      [2 * 60 * 60_000, 'Sampled 2 hours ago', 'Failed 2 hours ago'],
      [24 * 60 * 60_000, 'Sampled 1 day ago', 'Failed 1 day ago'],
      [2 * 24 * 60 * 60_000, 'Sampled 2 days ago', 'Failed 2 days ago'],
    ];

    for (const [offsetMs, expectedSample, expectedFailure] of cases) {
      const decision: ModelDecisionEventData = {
        requestedProvider: 'openai',
        requestedModel: 'gpt-4o',
        resolvedProvider: 'openai',
        resolvedModel: 'gpt-4o',
        reason: 'strategy-fast',
        role: null,
        billingMode: 'payg',
        fallbackFrom: null,
        providerHealthSnapshot: {
          provider: 'openai',
          status: 'healthy',
          sampledAt: now - offsetMs,
        },
        externalEngine: {
          kind: 'claude_code',
          label: 'Claude Code',
          installState: 'installed',
          runtimeState: 'error',
          executable: true,
          capabilities: [],
          failure: {
            category: 'timeout',
            reason: 'timeout',
            message: 'timed out',
            suggestion: '超时中文提示',
            retryable: true,
            occurredAt: now - offsetMs,
          },
        },
      };
      const { container } = render(
        <RouteTraceChip decision={decision} defaultExpanded={true} defaultDiagnosticsExpanded={true} />,
      );
      assertNoCjkInTree(container);
      expect(container.textContent).toContain(expectedSample);
      expect(container.textContent).toContain(expectedFailure);
      cleanup();
    }
  });
});

describe('TurnQualityStrip English completeness', () => {
  const hostChineseBreakdown = [
    { dimension: 'strategy' as const, score: 20, max: 20, status: 'good' as const, reasons: ['命中 fast 策略', '路由原因 strategy-fast'] },
    { dimension: 'memory' as const, score: 12, max: 20, status: 'watch' as const, reasons: ['本轮关闭记忆'] },
    { dimension: 'tooling' as const, score: 18, max: 20, status: 'good' as const, reasons: ['使用 1 个工具'] },
    { dimension: 'capability' as const, score: 14, max: 20, status: 'watch' as const, reasons: ['未发生能力 fallback'] },
    { dimension: 'delivery' as const, score: 20, max: 20, status: 'good' as const, reasons: ['无运行警告'] },
  ];

  function renderExpandedStrip(summary: TurnQualitySummary): HTMLElement {
    const { container } = render(<TurnQualityStrip summary={summary} />);
    const toggle = container.querySelector('[aria-expanded]');
    expect(toggle).not.toBeNull();
    fireEvent.click(toggle!);
    return container;
  }

  it('rebuilds memory-off reasons for both policies (isolated and session_memory_off) without CJK', () => {
    const isolatedSummary: TurnQualitySummary = {
      memory: { mode: 'off', policy: 'isolated', blocks: [], offReason: 'project_memory_isolated' },
      strategy: { provider: 'openai', model: 'gpt-4o', profile: 'fast', reason: '宿主中文策略原因', decisionReason: 'strategy-fast' },
      capabilities: { toolsUsed: [] },
      score: { score: 78, max: 100, grade: 'good', breakdown: hostChineseBreakdown },
    };
    const isolatedEl = renderExpandedStrip(isolatedSummary);
    assertNoCjkInTree(isolatedEl);
    expect(isolatedEl.textContent).toContain('Memory off');
    expect(isolatedEl.textContent).toContain('No memory injected this turn: Project memory is isolated');
    cleanup();

    const sessionOffSummary: TurnQualitySummary = {
      memory: { mode: 'off', policy: 'default', blocks: [], offReason: 'session_memory_off' },
      strategy: { provider: 'openai', model: 'gpt-4o', profile: 'deep', reason: '宿主中文策略原因', decisionReason: 'strategy-deep' },
      capabilities: { toolsUsed: [] },
      score: { score: 78, max: 100, grade: 'good', breakdown: hostChineseBreakdown },
    };
    const sessionOffEl = renderExpandedStrip(sessionOffSummary);
    assertNoCjkInTree(sessionOffEl);
    expect(sessionOffEl.textContent).toContain('No memory injected this turn: Memory is turned off for this conversation');
  });

  it.each([
    ['capability', 'capability-fallback', 'The original model anthropic/claude lacks a capability this task needs, so openai/gpt-4o took over this task.'],
    ['timeout', 'strategy-main', 'This task switched from anthropic/claude to openai/gpt-4o.'],
    [undefined, 'fallback-availability', 'Target strategy model was unavailable and fell back to the current model.'],
  ] as const)('explains a %s model switch from structured routing data', (category, decisionReason, expected) => {
    const el = renderExpandedStrip({
      memory: { mode: 'auto', blocks: [] },
      strategy: {
        provider: 'openai',
        model: 'gpt-4o',
        reason: '宿主选择理由',
        decisionReason,
        ...(category && { fallback: {
          from: { provider: 'anthropic', model: 'claude' },
          to: { provider: 'openai', model: 'gpt-4o' },
          category,
          reason: '宿主切换理由',
        } }),
      },
      score: { score: 70, max: 100, grade: 'watch', breakdown: hostChineseBreakdown },
    });
    assertNoCjkInTree(el);
    expect(el.textContent).toContain(expected);
  });

  it('handles memory hint, blocks (1/2), items (1/2), suppressed (1/2), tools (1/2), fallback, and warnings (1/2)', () => {
    // 1) memory_hint + 1 block + 1 suppressed + 1 tool + fallback + 1 warning
    const singleSummary: TurnQualitySummary = {
      memory: {
        mode: 'auto',
        blocks: [{ blockType: 'memory_hint', trigger: 'turn', source: 'hint', injected: true, chars: 10, count: 0 }],
        suppressedEntryIds: ['e1'],
      },
      strategy: {
        provider: 'openai',
        model: 'gpt-4o',
        profile: 'main',
        reason: '策略目标模型不可用；回退',
        decisionReason: 'fallback-availability',
        fallback: {
          from: { provider: 'anthropic', model: 'claude' },
          to: { provider: 'openai', model: 'gpt-4o' },
          reason: 'timeout',
          category: 'timeout',
        },
      },
      capabilities: { toolsUsed: ['Read'] },
      warnings: ['Prompt blocks dropped: history'],
      score: { score: 70, max: 100, grade: 'watch', breakdown: hostChineseBreakdown },
    };
    const el1 = renderExpandedStrip(singleSummary);
    assertNoCjkInTree(el1);
    expect(el1.textContent).toContain('Memory hint');
    expect(el1.textContent).toContain('Injected 1 memory block');
    expect(el1.textContent).toContain('Ignored 1 memory item in this conversation');
    expect(el1.textContent).toContain('Used 1 tool');
    expect(el1.textContent).toContain('Model fallback occurred: timeout');
    expect(el1.textContent).toContain('1 runtime warning');
    cleanup();

    // 2) 2 blocks with 0 items -> "Injected 2 memory blocks"
    const twoBlocksSummary: TurnQualitySummary = {
      memory: {
        mode: 'auto',
        blocks: [
          { blockType: 'memory_index', trigger: 't1', source: 's1', injected: true, chars: 10, count: 0 },
          { blockType: 'recent_conversations', trigger: 't2', source: 's2', injected: true, chars: 10, count: 0 },
        ],
      },
      strategy: { provider: 'openai', model: 'gpt-4o', profile: 'vision', reason: '视觉中文' },
      capabilities: { toolsUsed: ['Read', 'Write'] },
      warnings: ['Warning 1', 'Warning 2'],
      score: { score: 85, max: 100, grade: 'good', breakdown: hostChineseBreakdown },
    };
    const el2 = renderExpandedStrip(twoBlocksSummary);
    assertNoCjkInTree(el2);
    expect(el2.textContent).toContain('Injected 2 memory blocks');
    expect(el2.textContent).toContain('Used 2 tools');
    expect(el2.textContent).toContain('2 runtime warnings');
    cleanup();

    // 3) 1 item vs 2 items + 2 suppressed
    const oneItemSummary: TurnQualitySummary = {
      memory: {
        mode: 'auto',
        blocks: [{
          blockType: 'seed-memory',
          trigger: 'session_start',
          source: 'packer',
          injected: true,
          chars: 50,
          count: 1,
          items: [{ entryId: 'm1', title: 'Rule 1', kind: 'project', scope: 'project', status: 'active' }],
        }],
      },
      strategy: { provider: 'openai', model: 'gpt-4o', adaptive: true, reason: '中文原因' },
      capabilities: { toolsUsed: [] },
      score: { score: 90, max: 100, grade: 'excellent', breakdown: hostChineseBreakdown },
    };
    const el3 = renderExpandedStrip(oneItemSummary);
    assertNoCjkInTree(el3);
    expect(el3.textContent).toContain('Injected 1 visible memory item');
    cleanup();

    const twoItemsSummary: TurnQualitySummary = {
      memory: {
        mode: 'auto',
        blocks: [{
          blockType: 'seed-memory',
          trigger: 'session_start',
          source: 'packer',
          injected: true,
          chars: 100,
          count: 2,
          items: [
            { entryId: 'm1', title: 'Rule 1', kind: 'project', scope: 'project', status: 'active' },
            { entryId: 'm2', title: 'Rule 2', kind: 'project', scope: 'project', status: 'active' },
          ],
        }],
        suppressedEntryIds: ['s1', 's2'],
      },
      strategy: { provider: 'openai', model: 'gpt-4o', reason: '中文原因' },
      capabilities: { toolsUsed: [] },
      score: { score: 90, max: 100, grade: 'excellent', breakdown: hostChineseBreakdown },
    };
    const el4 = renderExpandedStrip(twoItemsSummary);
    assertNoCjkInTree(el4);
    expect(el4.textContent).toContain('Injected 2 visible memory items');
    expect(el4.textContent).toContain('Ignored 2 memory items in this conversation');
  });
});

describe('Remaining chat trace components and stores in English', () => {
  it('renders StreamingIndicator, InlineStrip, PinnedTodoBar, ExpandableContent, ResearchProgress, SemanticResearchIndicator, SessionDiffSummary without CJK', () => {
    const s1 = render(<StreamingIndicator startTime={Date.now()} />);
    assertNoCjkInTree(s1.container);
    expect(s1.container.querySelector('[aria-label="Generating"]')).not.toBeNull();
    cleanup();

    useContextCompactionStore.setState({ status: 'active', result: null, error: null });
    const c1 = render(<InlineStrip />);
    assertNoCjkInTree(c1.container);
    expect(c1.container.textContent).toContain('Compacting context');
    cleanup();

    useContextCompactionStore.setState({
      status: 'success',
      result: { totalSavedTokens: 1500, compressionCount: 1 } as never,
      error: null,
    });
    const c2 = render(<InlineStrip />);
    assertNoCjkInTree(c2.container);
    expect(c2.container.textContent).toContain('Freed 2k');
    cleanup();

    const plan: TaskPlan = {
      id: 'p1',
      title: 'Test plan',
      objective: 'Verify English labels',
      phases: [{
        id: 'ph1',
        title: 'Phase 1',
        status: 'in_progress',
        steps: [
          { id: 'st1', content: 'Read tasks.md', status: 'in_progress' },
          { id: 'st2', content: 'Write summary.md', status: 'pending' },
        ],
      }],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      metadata: {
        totalSteps: 2,
        completedSteps: 0,
        blockedSteps: 0,
      },
    };
    const todo = render(<PinnedTodoBar plan={plan} sessionId="s1" />);
    assertNoCjkInTree(todo.container);
    expect(todo.container.textContent).toContain('2 tasks left');
    fireEvent.click(todo.container.querySelector('button')!);
    assertNoCjkInTree(todo.container);
    const phase = plan.phases[0]!;
    const oneLeft: TaskPlan = {
      ...plan,
      phases: [{ ...phase, steps: phase.steps.map((step, index) => index === 0 ? { ...step, status: 'completed' } : step) }],
    };
    todo.rerender(<PinnedTodoBar plan={oneLeft} sessionId="s1" />);
    expect(todo.container.textContent).toContain('1 task left');
    cleanup();

    const exp = render(<ExpandableContent content={'line1\nline2\nline3'} maxLines={1} />);
    assertNoCjkInTree(exp.container);
    expect(exp.container.textContent).toContain('Show more (3 lines total)');
    fireEvent.click(exp.container.querySelector('button')!);
    assertNoCjkInTree(exp.container);
    expect(exp.container.textContent).toContain('Show less');
    cleanup();

    const phases: ResearchPhase[] = ['planning', 'researching', 'reporting', 'complete', 'error'];
    for (const phase of phases) {
      const rp = render(
        <ResearchProgress
          phase={phase}
          message="Checking docs"
          percent={50}
          triggeredBy="semantic"
          currentIteration={1}
          maxIterations={3}
          coverage={0.6}
          activeSources={['web_search', 'documentation', 'local_codebase']}
          canDeepen={true}
          onDeepen={() => {}}
          onStop={() => {}}
        />,
      );
      assertNoCjkInTree(rp.container);
      cleanup();
    }

    const sri = render(
      <SemanticResearchIndicator
        intent="technical_deep_dive"
        confidence={0.88}
        suggestedDepth="deep"
        reasoning="Multi-source query"
        visible={true}
      />,
    );
    assertNoCjkInTree(sri.container);
    cleanup();

    const diff = render(
      <SessionDiffSummary
        messages={[{
          id: 'm1',
          role: 'assistant',
          content: '',
          timestamp: Date.now(),
          toolCalls: [{
            id: 'tc1',
            name: 'Write',
            arguments: { file_path: 'summary.md', content: 'hello\n' },
            result: { toolCallId: 'tc1', success: true, output: 'Created file: summary.md' },
          }],
        }]}
      />,
    );
    assertNoCjkInTree(diff.container);
  });

  it('throws English neoTagSubmit validation errors and shows English fork toasts from workspaceMode', async () => {
    expect(() => buildNeoWorkCardDraftRequest({
      envelope: { content: '@neo', clientMessageId: 'c1' } as never,
      sourceConversationId: 's1',
      requesterUserId: 'u1',
    })).toThrow('Describe what you want Neo to do.');

    await expect(submitNeoTagContinuation({
      envelope: { content: '   ', clientMessageId: 'c2' } as never,
      conversationId: 's1',
      continuationTarget: { workCardId: 'w1', title: 'T', conversationId: 's1' },
      requesterUserId: 'u1',
      runContinuation: vi.fn(),
    })).rejects.toThrow('Describe what you want Neo to do next.');

    const toastSuccess = vi.spyOn(toast, 'success').mockImplementation(() => 't1');
    vi.spyOn(ipcService, 'invokeDomain').mockResolvedValue({
      childSession: { id: 'child-1' },
      workspaceLabel: '历史对话 + 当前文件',
    } as never);
    const { currentSessionId, isSessionRunning, loadSessions, switchSession } = useSessionStore.getState();
    useSessionStore.setState({
      currentSessionId: 'src-1',
      isSessionRunning: () => false,
      loadSessions: vi.fn().mockResolvedValue(undefined),
      switchSession: vi.fn().mockResolvedValue(undefined),
    });

    try {
      await useMessageActionStore.getState().createForkFromReply('msg-1', 'isolated_at_anchor');
      expect(toastSuccess).toHaveBeenCalledWith('Branch created: Conversation history + snapshot at this reply');
      expect(toastSuccess.mock.calls[0]?.[0]).not.toMatch(CJK_RE);
    } finally {
      useSessionStore.setState({ currentSessionId, isSessionRunning, loadSessions, switchSession });
    }
  });
});
