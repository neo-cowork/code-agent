// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RouteTraceChip } from '../../../src/renderer/components/features/chat/RouteTraceChip';

const initialLanguage = useAppStore.getState().language;

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: initialLanguage });
  vi.useRealTimers();
});

describe.each(['zh', 'en'] as const)('RouteTraceChip %s', (language) => {
  const labels = language === 'zh'
    ? ['能力切换', '视觉能力', '可用性降级', '模型切换']
    : ['Capability switch', 'Vision needed', 'Model unavailable', 'Model switched'];
  it.each([
    ['reasoning', 'capability-fallback', 'capability', 'reasoning', labels[0]],
    ['other', 'capability-fallback', undefined, undefined, labels[0]],
    ['legacy with kind', 'fallback-availability', 'capability', 'reasoning', labels[0]],
    ['kind only', 'fallback-availability', 'capability', undefined, labels[0]],
    ['capability only', 'fallback-availability', undefined, 'reasoning', labels[0]],
    ['vision', 'capability-vision', undefined, undefined, labels[1]],
    ['legacy vision', 'fallback-availability', 'capability', 'vision', labels[1]],
    ['availability', 'fallback-availability', 'availability', undefined, labels[2]],
    ['legacy without kind', 'fallback-availability', undefined, undefined, labels[3]],
  ] as const)('%s (%s, %s, %s) → %s checks text-badge-warning and icon', (
    _name, reason, fallbackKind, fallbackCapability, label,
  ) => {
    useAppStore.setState({ language });
    const { getByTestId } = render(<RouteTraceChip defaultExpanded decision={{
      requestedProvider: 'openai', requestedModel: 'source',
      resolvedProvider: 'openai', resolvedModel: 'target',
      role: null, billingMode: 'plan', fallbackFrom: 'openai/source',
      reason, fallbackKind, fallbackCapability,
    }} />);
    const chip = getByTestId('route-trace-chip');
    const details = getByTestId('route-trace-details');
    const firstLine = details.firstElementChild?.textContent ?? '';
    const warning = label === labels[2];
    expect(chip.textContent).toContain(label);
    expect(chip.textContent?.includes(labels[2])).toBe(warning);
    expect(chip.classList.contains('text-badge-warning')).toBe(warning);
    expect(chip.classList.contains('text-zinc-400')).toBe(!warning);
    expect(chip.querySelector('.lucide-git-branch') !== null).toBe(!warning);
    expect(chip.querySelector('.lucide-triangle-alert, .lucide-alert-triangle') !== null).toBe(warning);
    if (label === labels[3]) {
      expect(`${chip.textContent ?? ''}\n${chip.title}\n${firstLine}`).not.toMatch(/不可用|可用性降级|unavailable/i);
    }
  });

  it('keeps a legacy fallback row with no parseable source neutral without unavailable wording', () => {
    useAppStore.setState({ language });
    const { getByTestId } = render(<RouteTraceChip defaultExpanded decision={{
      requestedProvider: 'openai', requestedModel: 'gpt-4o',
      resolvedProvider: 'deepseek', resolvedModel: 'deepseek-v4-flash',
      role: null, billingMode: 'payg', fallbackFrom: null,
      reason: 'fallback-availability',
    }} />);
    const chip = getByTestId('route-trace-chip');
    const firstLine = getByTestId('route-trace-details').firstElementChild?.textContent ?? '';
    expect(chip.textContent).toContain(labels[3]);
    expect(chip.classList.contains('text-zinc-400')).toBe(true);
    expect(chip.classList.contains('text-badge-warning')).toBe(false);
    expect(chip.querySelector('.lucide-git-branch')).not.toBeNull();
    expect(chip.querySelector('.lucide-triangle-alert, .lucide-alert-triangle')).toBeNull();
    expect(chip.title).toBe('OpenAI/gpt-4o -> DeepSeek/deepseek-v4-flash');
    expect(firstLine).toBe(chip.title);
    expect(`${chip.textContent ?? ''}\n${chip.title}\n${firstLine}`).not.toMatch(/不可用|可用性降级|unavailable/i);
  });

  it('names built-in, user-named, custom, and unknown providers in summary while keeping raw ids in Diagnostics', () => {
    const xiaomiName = language === 'zh' ? '小米 MiMo' : 'Xiaomi MiMo';
    const cases = [
      {
        names: {},
        from: { provider: 'openai', model: 'gpt-4o' },
        to: { provider: 'xiaomi', model: 'mimo-v2.5-pro' },
        expectedFrom: 'OpenAI/gpt-4o',
        expectedTo: `${xiaomiName}/mimo-v2.5-pro`,
      },
      {
        names: { openai: 'Corp OpenAI' },
        from: { provider: 'openai', model: 'anthropic/claude-opus-4-8' },
        to: { provider: 'deepseek', model: 'deepseek-v4-flash' },
        expectedFrom: 'Corp OpenAI/anthropic/claude-opus-4-8',
        expectedTo: 'DeepSeek/deepseek-v4-flash',
      },
      {
        names: { 'custom-named': 'Team Relay' },
        from: { provider: 'custom-named', model: 'relay-1' },
        to: { provider: 'custom-provider', model: 'relay-2' },
        expectedFrom: 'Team Relay/relay-1',
        expectedTo: `${language === 'zh' ? '自定义模型服务' : 'Custom provider'}/relay-2`,
      },
      {
        names: {},
        from: { provider: 'mystery-vendor', model: 'vendor/model-x' },
        to: { provider: 'openai', model: 'gpt-4o' },
        expectedFrom: 'mystery-vendor/vendor/model-x',
        expectedTo: 'OpenAI/gpt-4o',
      },
    ];
    for (const item of cases) {
      cleanup();
      useAppStore.setState({ language, providerDisplayNames: item.names });
      const { getByTestId } = render(<RouteTraceChip defaultExpanded defaultDiagnosticsExpanded decision={{
        requestedProvider: item.from.provider,
        requestedModel: item.from.model,
        resolvedProvider: item.to.provider,
        resolvedModel: item.to.model,
        role: null,
        billingMode: 'payg',
        reason: 'fallback-availability',
        fallbackKind: 'availability',
        fallbackFrom: `${item.from.provider}/${item.from.model}`,
      }} />);
      const chip = getByTestId('route-trace-chip');
      const firstLine = getByTestId('route-trace-details').firstElementChild?.textContent ?? '';
      const expected = language === 'zh'
        ? `原模型 ${item.expectedFrom} 不可用，切到 ${item.expectedTo} 完成当前任务。`
        : `The original model ${item.expectedFrom} was unavailable, so ${item.expectedTo} took over this task.`;
      expect(chip.title).toBe(expected);
      expect(firstLine).toBe(expected);
      if (item.from.provider === 'openai' && item.from.model === 'gpt-4o') {
        expect(getByTestId('route-trace-diagnostics').textContent).toContain('openai/gpt-4o');
      }
    }
    useAppStore.setState({ providerDisplayNames: {} });
  });
});

describe('RouteTraceChip', () => {
  it('shows model strategy summary on the collapsed chip', () => {
    const html = renderToStaticMarkup(
      React.createElement(RouteTraceChip, {
        defaultExpanded: true,
        defaultDiagnosticsExpanded: true,
        decision: {
          requestedProvider: 'moonshot',
          requestedModel: 'kimi-k2.5',
          resolvedProvider: 'zhipu',
          resolvedModel: 'glm-4.5-flash',
          reason: 'simple-task-free',
          role: null,
	          billingMode: 'payg',
	          fallbackFrom: null,
	          strategySummary: '识别为简单任务，按量计费下切到快模型降低成本和延迟。',
	          taskClass: 'simple',
          complexityScore: 0.12,
          costPolicy: 'save-cost',
          speedPolicy: 'fast-path',
          capabilityNeeds: ['code'],
          toolPolicy: 'runtime-checked',
          toolStrategy: {
            visibleToolCount: 4,
            toolNamesPreview: ['Read', 'Edit', 'mcp__github__search_code'],
            mcpToolCount: 1,
            mcpServerIds: ['github'],
            programmaticToolCalling: 'available',
            programmaticToolCount: 4,
            tokenSavings: {
              status: 'estimated',
              savedTokens: 128,
              detail: '估算值：工具规格若写入普通消息上下文，约占 128 tokens；真实账单以 provider usage 为准。',
              measurement: {
                savingsSource: 'tool-spec-local-estimate',
                usageSource: 'model-response-usage',
                providerReportedSavings: false,
              },
              basis: {
                source: 'tool-spec-local-estimate',
                toolCount: 4,
                previewToolCount: 3,
                fields: ['name', 'description', 'inputSchema'],
              },
              providerUsage: {
                source: 'model-response-usage',
                inputTokens: 1200,
                outputTokens: 80,
                totalTokens: 1280,
              },
            },
          },
        },
      }),
    );

    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('简单任务');
    expect(html).toContain('kimi-k2.5 -&gt; glm-4.5-flash');
    expect(html).toContain('识别为简单任务，按量计费下切到快模型降低成本和延迟。');
	    expect(html).toContain('按量付费');
    expect(html).toContain('0.12 · 规则估计');
    expect(html).toContain('不代表模型质量评分');
	    expect(html).toContain('MCP');
    expect(html).toContain('github');
    expect(html).toContain('工具说明约占 128 个词元');
    expect(html).toContain('本地工具规格估算');
    expect(html).toContain('名称/说明/参数');
    expect(html).toContain('预览 3 个');
    expect(html).toContain('服务商用量');
    expect(html).toContain('输入 1200 / 输出 80 个词元');
    expect(html).toContain('合计 1280');
    expect(html).toContain('工具说明=本地估算');
    expect(html).toContain('用量=服务商用量');
    expect(html).toContain('无服务商回传的节省量');
    expect(html).toContain('工具说明的估算大小不等同服务商账单节省');
    expect(html).toContain('不等同服务商账单节省');
    expect(html).toContain('真实账单以服务商用量为准');
    expect(html).not.toContain('少占');
    expect(html).not.toContain('inputSchema');
    expect(html).not.toContain('provider usage');
    expect(html).not.toContain('saved tokens');
	  });

	  it('shows 服务商回传的节省量 without the local-estimate boundary', () => {
	    const html = renderToStaticMarkup(
	      React.createElement(RouteTraceChip, {
	        defaultExpanded: true,
        defaultDiagnosticsExpanded: true,
	        decision: {
	          requestedProvider: 'moonshot',
	          requestedModel: 'kimi-k2.5',
	          resolvedProvider: 'moonshot',
	          resolvedModel: 'kimi-k2.5',
	          reason: 'user-selected',
	          role: null,
	          billingMode: 'payg',
	          fallbackFrom: null,
	          strategySummary: '使用用户选定的主任务模型，未做自动切换。',
	          taskClass: 'multi-tool',
	          costPolicy: 'neutral',
	          speedPolicy: 'normal',
	          toolPolicy: 'runtime-checked',
	          toolStrategy: {
	            visibleToolCount: 2,
	            toolNamesPreview: ['Read', 'Edit'],
	            mcpToolCount: 0,
	            programmaticToolCalling: 'available',
	            programmaticToolCount: 2,
	            tokenSavings: {
	              status: 'provider-reported',
	              savedTokens: 42,
	              detail: 'provider 已回传 programmatic tool saved tokens：42 tokens；本轮 provider usage 已回传：输入 500 / 输出 50 tokens。',
	              measurement: {
	                savingsSource: 'provider-reported',
	                usageSource: 'model-response-usage',
	                providerReportedSavings: true,
	              },
	              providerReport: {
	                source: 'provider-reported',
	                savedTokens: 42,
	              },
	              providerUsage: {
	                source: 'model-response-usage',
	                inputTokens: 500,
	                outputTokens: 50,
	                totalTokens: 550,
	              },
	            },
	          },
	        },
	      }),
	    );

	    expect(html).toContain('服务商回传节省 42 个词元');
	    expect(html).toContain('旧记录未确认是否提供');
        expect(html).not.toContain('programmatic tool');
	    expect(html).toContain('节省=服务商回传');
	    expect(html).toContain('服务商已回传节省量');
	    expect(html).toContain('输入 500 / 输出 50 个词元');
	    expect(html).not.toContain('不等同服务商账单节省');
	  });

	  it('shows provider identity for custom relay decisions in expanded details', () => {
	    const html = renderToStaticMarkup(
	      React.createElement(RouteTraceChip, {
	        defaultExpanded: true,
        defaultDiagnosticsExpanded: true,
	        decision: {
	          requestedProvider: 'custom-commonstack',
	          requestedModel: 'anthropic/claude-opus-4-8',
	          resolvedProvider: 'custom-commonstack',
	          resolvedModel: 'anthropic/claude-opus-4-8',
	          reason: 'user-selected',
	          role: null,
	          billingMode: 'unknown',
	          fallbackFrom: null,
	          strategySummary: '使用用户选定的主任务模型，未做自动切换。',
	          providerIdentity: {
	            provider: 'custom-commonstack',
	            displayName: 'CommonStack',
	            sourceLabel: 'CommonStack',
	            protocol: 'openai',
	            transportLabel: 'OpenAI-compatible',
	            endpoint: 'https://commonstack.example/v1',
	          },
	          taskClass: 'coding',
	          costPolicy: 'user-locked',
	          speedPolicy: 'normal',
	        },
	      }),
	    );

	    expect(html).toContain('CommonStack/anthropic/claude-opus-4-8');
	    expect(html).toContain('来源 CommonStack');
	    expect(html).toContain('协议 OpenAI-compatible');
	    expect(html).toContain('地址 https://commonstack.example/v1');
	  });

	  it('shows conservative billing gate decisions for plan and unknown billing', () => {
    const planHtml = renderToStaticMarkup(
      React.createElement(RouteTraceChip, {
        defaultExpanded: true,
        defaultDiagnosticsExpanded: true,
        decision: {
          requestedProvider: 'claude',
          requestedModel: 'sonnet-4',
          resolvedProvider: 'claude',
          resolvedModel: 'sonnet-4',
          reason: 'billing-gate-skip',
          role: null,
          billingMode: 'plan',
          fallbackFrom: null,
          strategySummary: '识别为简单任务，但当前计费方式切换快模型没有实际节省，沿用主任务模型。',
          taskClass: 'simple',
          complexityScore: 0.08,
          costPolicy: 'plan-no-savings',
          speedPolicy: 'normal',
        },
      }),
    );
    const unknownHtml = renderToStaticMarkup(
      React.createElement(RouteTraceChip, {
        defaultExpanded: true,
        defaultDiagnosticsExpanded: true,
        decision: {
          requestedProvider: 'custom',
          requestedModel: 'local-heavy',
          resolvedProvider: 'custom',
          resolvedModel: 'local-heavy',
          reason: 'billing-gate-skip',
          role: null,
          billingMode: 'unknown',
          fallbackFrom: null,
          strategySummary: '识别为简单任务，但 provider 计费方式未知，保守沿用主任务模型。',
          taskClass: 'simple',
          complexityScore: 0.14,
          costPolicy: 'unknown-conservative',
          speedPolicy: 'normal',
        },
      }),
    );

    expect(planHtml).toContain('计费跳过');
    expect(planHtml).toContain('套餐/订阅');
    expect(planHtml).toContain('套餐内不切换');
    expect(planHtml).toContain('识别为简单任务，但当前计费方式切换快模型没有实际节省，沿用主任务模型。');
    expect(unknownHtml).toContain('计费跳过');
    expect(unknownHtml).toContain('未知计费');
    expect(unknownHtml).toContain('计费未知保守');
    expect(unknownHtml).toContain('识别为简单任务，但服务计费方式未知，保守沿用主任务模型。');
    expect(unknownHtml).not.toContain('provider 计费方式未知');
  });

  it('shows external engine reliability in the expanded strategy details', () => {
    vi.useFakeTimers();
    vi.setSystemTime(180_000);
    const html = renderToStaticMarkup(
      React.createElement(RouteTraceChip, {
        defaultExpanded: true,
        defaultDiagnosticsExpanded: true,
        decision: {
          requestedProvider: 'claude_code',
          requestedModel: 'sonnet',
          resolvedProvider: 'claude_code',
          resolvedModel: 'sonnet',
          reason: 'user-selected',
          role: null,
          billingMode: 'unknown',
          fallbackFrom: null,
          strategySummary: 'Claude Code 使用 sonnet 执行本轮任务；CLI、登录态、quota、stream 和工具链路会影响输出可靠性。',
          taskClass: 'coding',
          costPolicy: 'user-locked',
          speedPolicy: 'normal',
          toolPolicy: 'runtime-checked',
          externalEngine: {
            kind: 'claude_code',
            label: 'Claude Code',
            model: 'sonnet',
            installState: 'installed',
            runtimeState: 'ready',
            executable: true,
            capabilities: ['execute', 'stream_events'],
            version: '2.1.177',
            reliability: {
              cliStatus: 'available',
              authState: 'not_checked',
              quotaState: 'not_checked',
              streamingMode: 'stream_json',
              toolSupport: 'read_only_cli_tools',
              transcriptMode: 'clean_stream_json',
              partialMessages: true,
              mcpBridge: false,
            },
            failure: {
              category: 'auth',
              reason: 'auth_failed',
              message: 'Failed to authenticate',
              suggestion: 'Claude Code 认证失败。请完成 Claude CLI 登录或检查订阅/API 凭据后重试。',
              retryable: false,
              occurredAt: 60_000,
              statusCode: 401,
              exitCode: 1,
              reliability: { authState: 'needs_login' },
            },
          },
        },
      }),
    );

    expect(html).toContain('Claude Code');
    expect(html).toContain('登录未检测');
    expect(html).toContain('quota 未检测');
    expect(html).toContain('stream-json');
    expect(html).toContain('只读 CLI 工具');
    expect(html).toContain('干净 stream-json transcript');
    expect(html).toContain('auth · auth_failed · 2 分钟前失败 · HTTP 401 · exit 1 · 需处理');
    expect(html).toContain('Claude Code 认证失败');
    expect(html).toContain('2.1.177');
  });

  it('shows provider speed risk when health snapshot is degraded', () => {
    vi.useFakeTimers();
    vi.setSystemTime(120_201);
    const html = renderToStaticMarkup(
      React.createElement(RouteTraceChip, {
        defaultExpanded: true,
        defaultDiagnosticsExpanded: true,
        decision: {
          requestedProvider: 'moonshot',
          requestedModel: 'kimi-k2.5',
          resolvedProvider: 'moonshot',
          resolvedModel: 'kimi-k2.5',
          reason: 'user-selected',
          role: null,
          billingMode: 'payg',
          fallbackFrom: null,
          strategySummary: '使用用户选定的主任务模型，未做自动切换。',
          taskClass: 'coding',
          costPolicy: 'user-locked',
          speedPolicy: 'provider-degraded',
          providerHealthSnapshot: {
            provider: 'moonshot',
            status: 'degraded',
            sampledAt: 201,
            latencyP50: 1900,
            latencyP95: 5200,
            errorRate: 0.42,
            consecutiveErrors: 3,
          },
        },
      }),
    );

    expect(html).toContain('服务商状态异常');
    expect(html).toContain('moonshot · 最近窗口 不稳定');
    expect(html).toContain('采样 2 分钟前');
    expect(html).toContain('p50 1900ms');
    expect(html).toContain('err 42%');
    expect(html).toContain('非实时 SLA');
  });

  it('explains when the selected execution model cannot use tools', () => {
    const html = renderToStaticMarkup(
      React.createElement(RouteTraceChip, {
        defaultExpanded: true,
        defaultDiagnosticsExpanded: true,
        decision: {
          requestedProvider: 'mock',
          requestedModel: 'text-only',
          resolvedProvider: 'zhipu',
          resolvedModel: 'glm-4.5v',
          reason: 'capability-vision',
          role: null,
          billingMode: 'payg',
          fallbackFrom: null,
          strategySummary: '原模型 mock/text-only 缺少 vision 能力，切到 zhipu/glm-4.5v 完成当前任务。',
          taskClass: 'vision',
          costPolicy: 'neutral',
          speedPolicy: 'normal',
          toolPolicy: 'disabled-by-model',
          toolStrategy: {
            visibleToolCount: 0,
            mcpToolCount: 0,
            programmaticToolCalling: 'unavailable',
            programmaticToolCount: 0,
            tokenSavings: {
              status: 'not-measured',
              detail: '本轮没有可见程序化工具，token saved 不计量。',
              measurement: {
                savingsSource: 'not-measured',
                usageSource: 'unavailable',
                providerReportedSavings: false,
              },
            },
          },
          capabilityNeeds: ['vision'],
        },
      }),
    );

    expect(html).toContain('视觉能力');
    expect(html).toContain('模型不支持');
    expect(html).toContain('当前执行模型不支持工具调用');
    expect(html).toContain('本轮按纯文本执行');
    expect(html).toContain('外部工具和程序化工具不会启用');
    expect(html).toContain('不可用 · 0 个程序化工具');
    expect(html).toContain('节省量未计量');
    expect(html).toContain('节省=未计量');
  });

  it('shows human server names in the MCP row, never raw slugs (FB-2291)', () => {
    const html = renderToStaticMarkup(
      React.createElement(RouteTraceChip, {
        defaultExpanded: true,
        defaultDiagnosticsExpanded: true,
        decision: {
          requestedProvider: 'zhipu',
          requestedModel: 'glm-4.5-flash',
          resolvedProvider: 'zhipu',
          resolvedModel: 'glm-4.5-flash',
          reason: 'strategy-main',
          role: null,
          billingMode: 'payg',
          fallbackFrom: null,
          strategySummary: '识别为主任务策略，使用主任务模型。',
          taskClass: 'multi-tool',
          costPolicy: 'neutral',
          speedPolicy: 'normal',
          toolPolicy: 'runtime-checked',
          toolStrategy: {
            visibleToolCount: 3,
            toolNamesPreview: ['Read'],
            mcpToolCount: 2,
            mcpServerIds: ['cua-driver', 'exa'],
            programmaticToolCalling: 'available',
            programmaticToolCount: 3,
          },
        },
      }),
    );

    // server id 不上屏：cua-driver → 「电脑操作」（与右栏 MCP 行同词），已知 server → 友好名
    expect(html).toContain('2 个外部工具 · 电脑操作, Exa');
    expect(html).not.toContain('cua-driver');
  });
});

describe.each(['zh', 'en'] as const)('programmatic evidence %s', language => {
  it('separates offered, selected and completed from usage, estimates and old records', () => {
    useAppStore.setState({ language });
    const zh = language === 'zh';
    const show = (programmaticEvidence?: { workflowExperiment: boolean; selected?: boolean; succeeded?: boolean }) => {
      const { getByTestId, unmount } = render(<RouteTraceChip defaultExpanded defaultDiagnosticsExpanded decision={{
        requestedProvider: 'test', requestedModel: 'source', resolvedProvider: 'test', resolvedModel: 'target',
        role: null, billingMode: 'unknown', fallbackFrom: null, reason: 'strategy-main',
        toolStrategy: {
          visibleToolCount: 5, mcpToolCount: 0, programmaticToolCalling: 'available', programmaticToolCount: 2,
          programmaticEvidence,
          tokenSavings: {
            status: 'estimated', savedTokens: 45,
            providerUsage: { source: 'model-response-usage', inputTokens: 80, outputTokens: 17 },
          },
        },
      }} />);
      const panel = getByTestId('route-tool-diagnostics');
      const text = panel.textContent;
      expect(panel.firstElementChild?.textContent).not.toMatch(/45|80|17|节省|saved/i);
      unmount();
      return text;
    };
    expect(show()).toContain(zh ? '旧记录未确认' : 'Availability unknown');
    const offered = show({ workflowExperiment: false });
    expect(offered).toContain(zh ? '可调用 2 个工具' : '2 callable tools');
    expect(offered).toContain(zh ? '输入 80 / 输出 17' : '80 input / 17 output');
    expect(offered).toContain(zh ? '工具说明约占 45' : 'definitions take about 45');
    expect(offered).not.toMatch(/已选择|成功|节省|Selected|Succeeded|saved/i);
    expect(show({ workflowExperiment: false, selected: true })).toContain(zh ? '已选择' : 'Selected');
    expect(show({ workflowExperiment: false, selected: true, succeeded: false })).toContain(zh ? '未成功' : 'Failed');
    expect(show({ workflowExperiment: false, selected: true, succeeded: true })).toContain(zh ? '已成功' : 'Succeeded');
  });
});
