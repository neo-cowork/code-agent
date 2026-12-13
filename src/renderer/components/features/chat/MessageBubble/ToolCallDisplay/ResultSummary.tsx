import { HumanizedText } from '../../../../HumanizedText';
// ============================================================================
// ResultSummary - Result summary line with ⎿ indent connector
// Aligned with StatusIndicator width (w-4)
// ============================================================================

import React from 'react';
import type { ToolCall } from '@shared/contract';
import { summarizeTool } from './summarizers';
import { useI18n } from '../../../../../hooks/useI18n';
import { resolveCollapsedFailureSummary } from '../../../../../utils/toolExecutionPresentation';
import type { Translations } from '../../../../../i18n';
import { getToolStatusLabel } from './statusLabels';

interface Props {
  toolCall: ToolCall;
  inline?: boolean;
}

export function ResultSummary({ toolCall, inline = false }: Props) {
  const { t, language } = useI18n();
  const isError = toolCall.result && !toolCall.result.success;
  const summary = isError
    ? resolveCollapsedFailureSummary(toolCall, t)
    : collapsedSuccessSummary(summarizeTool(toolCall, t, language), toolCall, t);

  if (!summary) return null;

  const content = (
    <span className={isError ? 'text-[var(--cc-error)]' : 'text-zinc-500'}>
      <HumanizedText text={summary} />
    </span>
  );

  return inline ? content : <div className="ml-6 text-xs">{content}</div>;
}

/** 只有 Grep/Glob 的状态行会替摘要说「无匹配」和匹配数，别的工具删掉摘要就等于什么都没说。 */
const SUMMARY_OWNED_BY_STATUS_LINE = new Set(['Grep', 'Glob']);

function collapsedSuccessSummary(summary: string | null, toolCall: ToolCall, t: Translations): string | null {
  if (!summary) return null;
  if (!SUMMARY_OWNED_BY_STATUS_LINE.has(toolCall.name)) return summary;
  // 只有状态行**真的**显示了同一句才隐藏摘要：拿状态行实际显示的文字来比，不拿摘要正文去比
  // 英文 stdout——摘要现在也是界面语言，「无匹配」两边都写得出来。状态行没给这句（没有计数、
  // 或报的是别的数）时摘要照常保留，否则折叠行就一个字都没有了（ai-review #1693 Nit）。
  //
  // 🔴 只对 Grep/Glob 成立：mcp__github__search_code 之类同样会返回 'No matches found'，
  // 但它们的状态行不产出「无匹配」，删掉摘要后折叠行只剩动作名，用户看不出找没找到
  // （ai-review #1693 第三轮）。
  const statusLabel = getToolStatusLabel(toolCall, 'success', t);
  return statusLabel !== null && statusLabel === summary ? null : summary;
}
