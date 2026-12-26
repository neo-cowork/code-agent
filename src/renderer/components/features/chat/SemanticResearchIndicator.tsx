// ============================================================================
// SemanticResearchIndicator - 语义研究检测指示器
// 当检测到需要深度研究时显示
// ============================================================================

import React from 'react';
import { Zap, X } from 'lucide-react';
import { useI18n } from '../../../hooks/useI18n';
import { interpolate } from '../../../i18n/interpolate';

// ============================================================================
// 类型定义
// ============================================================================

export interface SemanticResearchIndicatorProps {
  /** 检测到的意图 */
  intent: string;
  /** 置信度 (0-1) */
  confidence: number;
  /** 建议的深度 */
  suggestedDepth: 'quick' | 'standard' | 'deep';
  /** 推理理由 */
  reasoning?: string;
  /** 是否显示 */
  visible: boolean;
  /** 关闭回调 */
  onDismiss?: () => void;
}

// ============================================================================
// 常量配置
// ============================================================================

const DEPTH_COLORS: Record<string, string> = {
  quick: 'text-badge-success bg-green-500/20',
  standard: 'text-badge-warning bg-amber-500/20',
  deep: 'text-badge-accent bg-primary-500/20',
};

// ============================================================================
// 组件
// ============================================================================

export const SemanticResearchIndicator: React.FC<SemanticResearchIndicatorProps> = ({
  intent,
  confidence,
  suggestedDepth,
  reasoning,
  visible,
  onDismiss,
}) => {
  const { t } = useI18n();
  if (!visible) return null;

  const copy = t.chatTrace.semanticResearch;
  const intentLabel = copy.intents[intent] || intent;
  const depthLabel = copy.depths[suggestedDepth] || suggestedDepth;
  const depthColor = DEPTH_COLORS[suggestedDepth] || 'text-zinc-400 bg-zinc-600/20';

  return (
    <div className="px-3 py-2 bg-amber-500/10 border border-badge-warning/20 rounded-lg animate-in slide-in-from-top-2 duration-200">
      <div className="flex items-start gap-2">
        <div className="p-1 bg-amber-500/20 rounded">
          <Zap className="w-3.5 h-3.5 text-badge-warning" />
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-medium text-badge-warning">
              {copy.autoEnabled}
            </span>
            <span className={`px-1.5 py-0.5 text-2xs rounded ${depthColor}`}>
              {depthLabel}
            </span>
          </div>

          <div className="flex items-center gap-2 mt-1 text-2xs text-zinc-500">
            <span>{interpolate(copy.intentLabel, { intent: intentLabel })}</span>
            <span>•</span>
            <span>{interpolate(copy.confidenceLabel, { percent: Math.round(confidence * 100) })}</span>
          </div>

          {reasoning && (
            <div className="mt-1 text-2xs text-zinc-500 truncate">
              {reasoning}
            </div>
          )}
        </div>

        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="p-0.5 text-zinc-500 hover:text-zinc-400 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};
