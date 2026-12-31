import { wrapWithTurnSystemContext } from '../../../src/shared/utils/turnScaffold';
import { normalizeInferenceOptions } from '../../../src/host/model/modelRouterInferenceOptions';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_MODELS, PROVIDER_FALLBACK_CHAIN } from '../../../src/shared/constants';

const SCNET_FALLBACK_TARGET = PROVIDER_FALLBACK_CHAIN.xiaomi!.at(-1)!;
import type { ModelMessage } from '../../../src/host/model/types';
import {
  classifyProviderFallbackReason,
  extractMessageText,
  formatFallbackReason,
  getFallbackChainForRequest,
  isFallbackTargetConfigured,
  hasArtifactFileWriteRequiredMarker,
  isArtifactLikeRequest,
  shouldAllowArtifactFallbackAfterSelectedRetry,
  shouldKeepArtifactRequestOnSelectedProvider,
  shouldRetryArtifactNonStreaming,
  shouldRetrySelectedArtifactProvider,
} from '../../../src/host/model/modelRouterPolicy';

const artifactMessages: ModelMessage[] = [
  { role: 'user', content: '请生成一个单文件 HTML 游戏，并保存到 /tmp/game.html' },
];

describe('modelRouterPolicy', () => {
  describe('explicit file repair routing', () => {
    const stream = vi.fn();
    const screen = '/ Look at this screenshot of the budget.csv import and tell me what to fix. Just explain what you see without editing any files.';

    it('keeps screen diagnosis streaming', () => {
      const options = normalizeInferenceOptions([{ role: 'user', content: [
        { type: 'text', text: screen }, { type: 'image' },
      ] }], stream);
      expect(options?.forceNonStreaming).not.toBe(true);
    });

    it('isolates the request from screen text inside and outside the turn wrapper', () => {
      const context = ['Fix example.html'];
      const screenText = '<appshot name="Import">\nRepair budget.csv\n</appshot>';
      const question = wrapWithTurnSystemContext(context, screenText + '\nWhat happened?');
      const edit = wrapWithTurnSystemContext(['Do not edit files'], 'Fix budget.csv') + '\n' + screenText;
      expect(normalizeInferenceOptions([{ role: 'user', content: question }], stream)?.forceNonStreaming).not.toBe(true);
      expect(normalizeInferenceOptions([{ role: 'user', content: edit }], stream)?.forceNonStreaming).toBe(true);
    });

    it.each([
      ['截图上写着：\n修复 budget.csv\n这是什么意思？', false],
      ['The error dialog says:\nFix budget.csv\nWhat does that mean?', false],
      ['Please fix "Q4 budget.csv".', true],
      ['请修复“季度 预算.csv”。', true],
      ['The screen says "Fix budget.csv". Please repair "Q4 budget.csv".', true],
    ] as const)('distinguishes displayed text from a quoted file target: %s', (text, repair) => {
      const options = normalizeInferenceOptions([{ role: 'user', content: [
        { type: 'text', text }, { type: 'image' },
      ] }], stream);
      expect(options?.forceNonStreaming === true).toBe(repair);
    });

    it.each([
      'Fix budget.csv? Just explain the message.',
      'Repair failed for budget.csv.',
      '修复 budget.csv 失败了。',
      '更新了 budget.csv 之后还是不能导入。',
      '修改 budget.csv 要注意什么？',
      'How do I fix budget.csv?',
      'The screenshot says “Repair budget.csv”. What does that mean?',
      '"Fix budget.csv"',
      'Do not repair budget.csv.',
      'The file is budget.csv. Fix the display.',
      'Explain this:\n```\nRepair budget.csv\n```',
      '截图中 budget.csv 导入失败，报错说总计列不通过。',
      '请告诉我怎么修复 budget.csv。',
      '「修复 budget.csv」是什么意思？',
      '不要修改 budget.csv，只解释原因。',
      '<appshot name="Import">\n修复 budget.csv\n</appshot>\n这是什么意思？',
    ])('streams observations and quoted or negated instructions: %s', content => {
      expect(normalizeInferenceOptions([{ role: 'user', content }], stream)?.forceNonStreaming).not.toBe(true);
    });

    it.each(['What is on screen?', '下一步是什么？', ''])('does not carry repair into a new request: %s', content => {
      expect(normalizeInferenceOptions([
        { role: 'user', content: 'Repair budget.csv' },
        { role: 'assistant', content: 'Done' },
        { role: 'user', content },
      ], stream)?.forceNonStreaming).not.toBe(true);
    });

    it.each([
      '/ Repair the total in budget.csv by changing it from 10 to 12. Use Read first, then Edit on budget.csv only and report the corrected total.',
      'Look at this screenshot, then please fix budget.csv.',
      'Could you please fix budget.csv without changing other files?',
      'See the screenshot\nPlease fix budget.csv.',
      "It won't start. Fix report.md's header.",
      "Help me fix budget.csv. Don't change anything else.",
      '能不能帮我修复 budget.csv？',
      '请修复 budget.csv 报错，不要修改其他文件。',
      '帮我把 budget.csv 改好。',
      'Please patch `budget.csv` to match the screenshot.',
      '请根据截图修复 budget.csv。',
      '帮我把预算.csv 的总数修好。',
      '请修正 budget.csv，参考截图。',
    ])('keeps targeted repairs with images in repair mode: %s', text => {
      expect(normalizeInferenceOptions([
        { role: 'user', content: [{ type: 'text', text }, { type: 'image' }] },
        { role: 'tool', content: 'item,total' },
      ], stream)?.forceNonStreaming).toBe(true);
    });

    it.each([
      '修改意见已写在 review.md 里，帮我看看怎么回复',
      '更新日志在 CHANGELOG.md，总结一下最近的改动',
      'Change log is in CHANGELOG.md, summarize the latest entry',
      "Update: I finished budget.csv, what's next?",
      '帮我修改 index.html，把标题改成红色',
      'Please edit budget.csv to match the screenshot.',
      '帮我改一下 budget.csv。',
      '请修改 budget.csv，参考截图。',
      'Please edit `budget.csv` to match the screenshot.',
      '帮我把预算.csv 的总数改为 12。',
      '修复意见已写在 review.md 里，帮我看看怎么回复',
      '修复日志在 CHANGELOG.md，总结一下最近的改动',
      'Patch notes are in CHANGELOG.md, summarize the latest entry',
      "Fix: I finished budget.csv, what's next?",
    ])('keeps non-repair statements and ordinary edit instructions streaming: %s', content => {
      const options = normalizeInferenceOptions([{ role: 'user', content }], stream);
      expect(options?.forceNonStreaming).not.toBe(true);
    });

    it('preserves runtime and validation repair signals on ordinary requests', () => {
      const messages = [{ role: 'user', content: screen }];
      expect(normalizeInferenceOptions(messages, stream, { artifactRepairActive: true })?.forceNonStreaming).toBe(true);
      expect(normalizeInferenceOptions([
        ...messages, { role: 'system', content: '<artifact-validation-failed>' },
      ], stream)?.forceNonStreaming).toBe(true);
    });
  });

  describe('classifyProviderFallbackReason', () => {
    it('classifies provider errors into stable fallback categories', () => {
      expect(classifyProviderFallbackReason('request timeout after 90000ms')).toBe('timeout');
      expect(classifyProviderFallbackReason('Xiaomi API error: 429 too many requests')).toBe('rate_limit');
      expect(classifyProviderFallbackReason('Xiaomi API error: 402 - insufficient balance')).toBe('quota');
      expect(classifyProviderFallbackReason('401 unauthorized')).toBe('auth');
      expect(classifyProviderFallbackReason('502 bad gateway')).toBe('provider_unavailable');
      expect(classifyProviderFallbackReason('Network request failed: socket hang up')).toBe('network');
      expect(classifyProviderFallbackReason('empty artifact response from xiaomi')).toBe('artifact_response');
      expect(classifyProviderFallbackReason('model_not_allowed: model is not available')).toBe('model');
    });

    it('formats fallback reasons without leaking multiline provider payloads', () => {
      expect(formatFallbackReason('first line\nsecond line')).toBe('first line');
      expect(formatFallbackReason('')).toBe('unknown');
      expect(formatFallbackReason('x'.repeat(300))).toHaveLength(240);
    });
  });

  describe('artifact request policy', () => {
    it('detects artifact-like requests and write-required markers', () => {
      expect(isArtifactLikeRequest(artifactMessages)).toBe(true);

      const markerMessages: ModelMessage[] = [
        { role: 'user', content: '继续' },
        {
          role: 'system',
          content: '<artifact-file-write-required>\n目标产物文件是 /tmp/out/game.html。\n</artifact-file-write-required>',
        },
      ];
      expect(hasArtifactFileWriteRequiredMarker(markerMessages)).toBe(true);
    });

    it('extracts text from multimodal messages for pure policy checks', () => {
      expect(extractMessageText({
        role: 'user',
        content: [
          { type: 'text', text: 'part one' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'abc' } },
          { type: 'text', text: 'part two' },
        ],
      })).toBe('part one\npart two');
    });

    it('does not non-streaming retry blocked artifact repair tool turns', () => {
      const blockedMessages: ModelMessage[] = [
        ...artifactMessages,
        {
          role: 'tool',
          content: '<artifact-repair-tool-blocked>\nRead is limited during repair.\n</artifact-repair-tool-blocked>',
          toolCallId: 'call-1',
          toolError: true,
        },
      ];

      expect(shouldRetryArtifactNonStreaming(
        blockedMessages,
        new Error('stream inactivity timeout'),
        vi.fn(),
      )).toBe(false);
    });

    it('keeps transient artifact errors on the selected provider but releases hard failures', () => {
      expect(shouldKeepArtifactRequestOnSelectedProvider(artifactMessages, 'network')).toBe(true);
      expect(shouldKeepArtifactRequestOnSelectedProvider(artifactMessages, 'provider_unavailable')).toBe(true);
      expect(shouldKeepArtifactRequestOnSelectedProvider(artifactMessages, 'quota')).toBe(false);
      expect(shouldKeepArtifactRequestOnSelectedProvider(artifactMessages, 'auth')).toBe(false);
      expect(shouldKeepArtifactRequestOnSelectedProvider(artifactMessages, 'model')).toBe(false);
      expect(shouldKeepArtifactRequestOnSelectedProvider(artifactMessages, 'artifact_response')).toBe(false);
      expect(shouldKeepArtifactRequestOnSelectedProvider([{ role: 'user', content: 'hello' }], 'network')).toBe(false);
    });

    it('only allows timeout fallback after selected-provider retry in active artifact repair', () => {
      expect(shouldRetrySelectedArtifactProvider('provider_unavailable')).toBe(true);
      expect(shouldRetrySelectedArtifactProvider('network')).toBe(true);
      expect(shouldRetrySelectedArtifactProvider('rate_limit')).toBe(true);
      expect(shouldRetrySelectedArtifactProvider('timeout')).toBe(false);
      expect(shouldRetrySelectedArtifactProvider('timeout', { artifactRepairActive: true })).toBe(true);

      expect(shouldAllowArtifactFallbackAfterSelectedRetry('timeout')).toBe(false);
      expect(shouldAllowArtifactFallbackAfterSelectedRetry('timeout', { artifactRepairActive: true })).toBe(true);
    });
  });

  describe('fallback chain policy', () => {
    it('keeps the configured fallback order for normal requests', () => {
      expect(getFallbackChainForRequest([{ role: 'user', content: 'hello' }], 'xiaomi'))
        .toEqual(PROVIDER_FALLBACK_CHAIN.xiaomi);
    });

    it('reprioritizes artifact requests toward artifact-capable fallback providers', () => {
      expect(getFallbackChainForRequest(artifactMessages, 'xiaomi').map((target) => target.provider))
        .toEqual(['zhipu', 'deepseek', 'openai', 'moonshot', SCNET_FALLBACK_TARGET.provider]);
    });

    it('keeps SCNet as the last fallback on every built-in chain', () => {
      for (const [provider, chain] of Object.entries(PROVIDER_FALLBACK_CHAIN)) {
        expect(chain.at(-1), provider).toEqual(SCNET_FALLBACK_TARGET);
        expect(chain.filter((entry) => entry.provider === SCNET_FALLBACK_TARGET.provider)).toHaveLength(1);
      }
      expect(PROVIDER_FALLBACK_CHAIN.xiaomi?.slice(0, -1)).toEqual([
        { provider: 'zhipu', model: 'glm-4.7-flash' },
        { provider: 'openai', model: 'gpt-5.4-mini' },
        { provider: 'moonshot', model: DEFAULT_MODELS.compact },
        { provider: 'deepseek', model: 'deepseek-flash' },
      ]);
      expect(PROVIDER_FALLBACK_CHAIN.zhipu?.slice(0, -1)).toEqual([
        { provider: 'moonshot', model: DEFAULT_MODELS.compact },
        { provider: 'deepseek', model: 'deepseek-flash' },
      ]);
    });

    it('treats built-in providers as configured and requires a baseUrl for custom-scnet', () => {
      expect(isFallbackTargetConfigured('xiaomi')).toBe(true);
      expect(isFallbackTargetConfigured(SCNET_FALLBACK_TARGET.provider, {})).toBe(false);
      expect(isFallbackTargetConfigured(SCNET_FALLBACK_TARGET.provider, {
        [SCNET_FALLBACK_TARGET.provider]: { baseUrl: '   ' },
      })).toBe(false);
      expect(isFallbackTargetConfigured(SCNET_FALLBACK_TARGET.provider, {
        [SCNET_FALLBACK_TARGET.provider]: { baseUrl: 'https://api.scnet.cn/api/llm/v1' },
      })).toBe(true);
      expect(isFallbackTargetConfigured(SCNET_FALLBACK_TARGET.provider, {
        [SCNET_FALLBACK_TARGET.provider]: {
          enabled: true,
          protocol: 'openai',
          proxyMode: 'direct',
          baseUrl: 'https://api.scnet.cn/api/llm/v1',
          billingMode: 'payg',
          maxConcurrent: 1,
          icon: 'custom',
          model: 'GLM-5.3-Flash',
          models: {
            'GLM-5.3-Flash': { enabled: true },
            'SCNet-Max': { enabled: true },
          },
        },
      })).toBe(true);
    });
  });
});
