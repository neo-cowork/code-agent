// ============================================================================
// SuggestionBar - 智能提示建议栏 + 恢复面板
// ============================================================================

import React, { useState } from 'react';
import type { SessionStatus } from '@shared/contract';
import { USER_DENIED_SUGGESTION_IDS, USER_DENIED_SUGGESTION_SOURCE } from '@shared/constants/followUpSuggestions';
import { useI18n } from '../../../../hooks/useI18n';
import { formatRelativeTime } from '../../../../utils/i18nTime';

interface Suggestion {
  id: string;
  text: string;
  source: string;
  category?: 'plan_step' | 'desktop_task' | 'workspace_signal';
  timestampMs?: number;
  priority?: 'high' | 'medium' | 'low';
}

interface SuggestionBarProps {
  suggestions: Suggestion[];
  onSelect: (text: string) => void;
  lastTurnStatus: SessionStatus | undefined;
}

const CATEGORY_ORDER = ['plan_step', 'desktop_task', 'workspace_signal'] as const;

type UserDeniedChip = keyof typeof USER_DENIED_SUGGESTION_IDS;
const USER_DENIED_CHIPS = Object.keys(USER_DENIED_SUGGESTION_IDS) as UserDeniedChip[];

/** 拒绝审批后的固定建议：host 只发 id，这里认出是哪一条；不认识的 id 返回 undefined。 */
function userDeniedChip(suggestion: Suggestion): UserDeniedChip | undefined {
  if (suggestion.source !== USER_DENIED_SUGGESTION_SOURCE) return undefined;
  return USER_DENIED_CHIPS.find((chip) => USER_DENIED_SUGGESTION_IDS[chip] === suggestion.id);
}

/**
 * 能上屏的建议：拒绝审批后的固定建议只认已知 id（文案按 id 取），其余来源去掉空文本。
 * ChatInput 收到 suggestions_update 时先过一遍，输入框上方那一格的「有没有内容」才和这里一致。
 */
export function keepRenderableSuggestions<T extends Suggestion>(suggestions: readonly T[]): T[] {
  return suggestions.filter((s) => (
    s.source === USER_DENIED_SUGGESTION_SOURCE ? userDeniedChip(s) !== undefined : s.text.trim().length > 0
  ));
}

function hasRecoveryCategories(suggestions: Suggestion[]): boolean {
  return suggestions.some((s) => s.category);
}

const RecoveryPanel: React.FC<Omit<SuggestionBarProps, 'lastTurnStatus'>> = ({ suggestions, onSelect }) => {
  const { t } = useI18n();
  const categoryLabels: Record<string, string> = {
    plan_step: t.suggestionBar.categoryPlanStep,
    desktop_task: t.suggestionBar.categoryDesktopTask,
    workspace_signal: t.suggestionBar.categoryWorkspaceSignal,
  };
  const [expanded, setExpanded] = useState(true);

  const grouped = new Map<string, Suggestion[]>();
  const uncategorized: Suggestion[] = [];

  for (const s of suggestions) {
    if (s.category) {
      const list = grouped.get(s.category) || [];
      list.push(s);
      grouped.set(s.category, list);
    } else {
      uncategorized.push(s);
    }
  }

  return (
    <div className="mx-3 my-2 rounded-lg border border-zinc-700/50 bg-zinc-800/40 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded(!expanded)}
        className="flex items-center justify-between w-full px-3 py-2 text-xs text-zinc-400 hover:text-zinc-300 transition-colors"
      >
        <span className="font-medium">{t.suggestionBar.continueLastWork}</span>
        <span className="text-[10px]">{expanded ? t.suggestionBar.collapse : t.suggestionBar.expand}</span>
      </button>

      {expanded && (
        <div className="px-3 pb-2 space-y-2">
          {CATEGORY_ORDER.map((cat) => {
            const items = grouped.get(cat);
            if (!items?.length) return null;
            return (
              <div key={cat}>
                <div className="text-[10px] text-zinc-500 mb-1 uppercase tracking-wider">
                  {categoryLabels[cat] || cat}
                </div>
                <div className="space-y-1">
                  {items.map((s) => {
                    const time = s.timestampMs ? formatRelativeTime(t, s.timestampMs) : null;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => onSelect(s.text)}
                        className="flex items-center gap-2 w-full text-left px-2 py-1.5 text-xs rounded-md bg-zinc-700/30 text-zinc-300 hover:bg-zinc-700/60 hover:text-zinc-200 transition-colors group"
                      >
                        <span className={`shrink-0 w-1.5 h-1.5 rounded-full ${s.priority === 'high' ? 'bg-mark-info' : 'bg-zinc-500'}`} />
                        <span className="truncate flex-1">{s.text}</span>
                        {time && (
                          <span className="shrink-0 text-[10px] text-zinc-500 group-hover:text-zinc-400">
                            {time}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}

          {uncategorized.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {uncategorized.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onSelect(s.text)}
                  className="px-3 py-1.5 text-xs bg-surface-subtle text-text-secondary rounded-full hover:bg-surface-hover hover:text-text-primary transition-colors truncate max-w-[200px] border border-border-default"
                >
                  {s.text}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const SuggestionBar: React.FC<SuggestionBarProps> = ({ suggestions, onSelect, lastTurnStatus }) => {
  const { t } = useI18n();
  // 渲染时按当前界面语言取文案：切换语言后芯片跟着换，点芯片填进输入框的也是这句
  const chips = keepRenderableSuggestions(suggestions).map((s) => {
    const chip = userDeniedChip(s);
    return chip ? { ...s, text: t.suggestionBar.userDenied[chip] } : s;
  });
  if (lastTurnStatus !== 'completed' || chips.length === 0) return null;

  if (hasRecoveryCategories(chips)) {
    return <RecoveryPanel suggestions={chips} onSelect={onSelect} />;
  }

  return (
    <div className="flex flex-wrap gap-2 px-3 py-2">
      {chips.map(s => (
        <button
          key={s.id}
          type="button"
          onClick={() => onSelect(s.text)}
          className="px-3 py-1.5 text-xs bg-surface-subtle text-text-secondary rounded-full hover:bg-surface-hover transition-colors truncate max-w-[260px] border border-border-default"
        >
          {s.text}
        </button>
      ))}
    </div>
  );
};
