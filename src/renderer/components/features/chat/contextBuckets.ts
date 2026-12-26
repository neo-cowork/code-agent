// ============================================================================
// contextBuckets - Shared 9-bucket context breakdown builder
// Consumed by ContextHealthDetailPopover and SidePanelFourQuestions so both
// surfaces display identical categories, order, and palette.
// ============================================================================

import type { ContextHealthState } from '@shared/contract/contextHealth';
import type { Translations } from '../../../i18n';
import { interpolatePlural } from '../../../i18n/interpolate';

export interface ContextBucketSpec {
  key: string;
  name: string;
  tokens: number;
  color: string;
}

/**
 * 九桶清单（组装序）。桶色是定稿的分类调色板：固定深色面上的分类色板属 viz 语义，
 * 按 design-system §5 行内登记豁免。
 */
export function buildContextBuckets(
  health: ContextHealthState,
  ch: Translations['taskStatusPanels']['contextHealth'],
): ContextBucketSpec[] {
  const bs = health.breakdown.bySource;
  const sumRecord = (rec?: Record<string, number>) =>
    Object.values(rec ?? {}).reduce((a, b) => a + b, 0);
  const compressionCount = health.compression?.compressionCount ?? 0;
  // ds-allow:start — viz：分类调色板（固定深色面上的桶色，见函数头注释）
  return [
    { key: 'systemPrompt', name: ch.bkSystemPrompt, tokens: health.breakdown.systemPrompt, color: '#a8a8b0' },
    { key: 'toolDefs', name: ch.bkToolDefs, tokens: health.breakdown.toolDefinitions ?? 0, color: '#60a5fa' },
    { key: 'rules', name: ch.bkRules, tokens: bs?.rules ?? 0, color: '#2dd4bf' },
    { key: 'skills', name: ch.bkSkills, tokens: sumRecord(bs?.skills), color: '#818cf8' },
    { key: 'mcp', name: ch.bkMcp, tokens: sumRecord(bs?.mcp), color: '#f59e0b' },
    { key: 'subagents', name: ch.bkSubagents, tokens: sumRecord(bs?.subagents), color: '#22d3ee' },
    { key: 'fileReads', name: ch.bkFileReads, tokens: bs?.fileReads ?? 0, color: '#10b981' },
    {
      key: 'summary',
      name: interpolatePlural(ch.bkSummary, compressionCount),
      tokens: bs?.summary ?? 0,
      color: '#fb7185',
    },
    { key: 'conversation', name: ch.bkConversation, tokens: bs?.conversation ?? 0, color: '#52525b' },
  ].filter((bucket) => bucket.tokens > 0);
  // ds-allow:end
}
