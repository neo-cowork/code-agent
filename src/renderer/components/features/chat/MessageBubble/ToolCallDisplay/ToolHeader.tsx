import { humanizeInternalText, type InternalTextLanguage } from '@shared/humanizeInternalText';
import { toolPreflightCopy } from '../../../../../utils/toolPreflightPresentation';
// ============================================================================
// ToolHeader - Humanized step sentence (shortDescription, or humanizeToolStep
// fallback) + optional clickable file path for right-pane preview
// Status is expressed by parent StatusIndicator
// ============================================================================

import React from 'react';
import type { StreamInterruptionReason, ToolCall } from '@shared/contract';
import { getToolStatusLabel } from './statusLabels';
import type { ToolStatus } from './styles';
import { isSemanticToolUIEnabled } from '../../../../../utils/featureFlags';
import {
  deriveToolTargetContext,
  getToolFilePath,
  memoryActionForTool,
  humanizeToolStep,
  parseDelegateSessionReceipt,
  isInternalStreamTool,
  toolNameForDetail,
} from '../../../../../utils/humanizeToolStep';
import { readHelperOutcomes } from '../../../../../utils/helperOutcomeCopy';
import { resolveToolCallTerminalState } from '../../../../../utils/toolCallTerminalState';
import type { Task } from '@shared/contract/backgroundTask';
import { TargetContextIcon } from './TargetContextIcon';
import { useI18n } from '../../../../../hooks/useI18n';
import { useAppStore } from '../../../../../stores/appStore';
import { formatDisplayPath, literalStepTargets } from '../../../../../utils/displayPath';
import { formatPathForDisplay } from '../../../../../utils/formatPathForDisplay';
import { isToolInterruptionPlaceholder } from '../../../../../utils/toolExecutionPresentation';
import { computerStepLabelArgs } from '../../../../../utils/computerStepApp';
import { buildToolStatusLineCopy } from '../../../../../utils/toolStatusLinePresentation';
import { resolveStreamInterruptionOutcomeKey } from '../../../../../i18n/outcomeWords';

interface Props {
  toolCall: ToolCall;
  status: ToolStatus;
  awaitingApproval?: boolean;
  interruptionReason?: StreamInterruptionReason;
  /** 展开态：内部工具名进次级小字 */
  showDetailName?: boolean;
  /** 回执行把成败统一放到右侧元信息，主动作前不重复状态词。 */
  hideStatusLabel?: boolean;
  /** 这一步停在等环境授权上：人话授权目标（「日历」），状态说在等什么而不是「已中断」。 */
  envWaitingTarget?: string;
  envWaitingLogin?: boolean;
  /** 停在等运行时准备（runtime_missing）。 */
  envWaitingRuntime?: boolean;
  /** 交给后台任务的调用：那条任务行（父组件按会话任务台账解析），用于完成后说出真实动作。 */
  handoffTask?: Task;
}

/**
 * 悬停和预览 aria 用的路径。上传临时目录先走人话改写，必须保持「临时文件（文件名）」。
 * 改写没动原文时才折家目录或工作区。只采用折成 `~` / `./` 的结果：其余绝对路径
 * （例如 /work/attach/notes.md）要原样留在 title 和 aria-label 里，
 * toolHeader.uploadTempPathTitle 把这一点钉死了。
 */
function visibleToolLocation(
  raw: string,
  workspaceRoot: string | null | undefined,
  language: InternalTextLanguage,
): string {
  const humanized = humanizeInternalText(raw, language, {
    preserveToolLiterals: literalStepTargets({ file_path: raw }),
  }).text;
  if (humanized !== raw) return humanized;
  const folded = formatPathForDisplay(raw, { workspaceRoot });
  if (folded.startsWith('~') || folded.startsWith('./') || folded.startsWith('.\\')) return folded;
  return raw;
}

/**
 * 构造 ToolHeader 的 hover tooltip：当模型 shortDescription 用 "..." 缩写了路径，
 * tooltip 兜底贴出文件位置，让用户 hover 能看全。账户路径折成 ~ 或工作区相对路径。
 */
function buildToolHeaderTitle(
  toolCall: ToolCall,
  displayName: string,
  interruptionLabel: string,
  workspaceRoot: string | null | undefined,
  language: InternalTextLanguage,
): string {
  const args = (toolCall.arguments ?? {}) as Record<string, unknown>;
  const filePath = args.file_path ?? args.path;
  if (isToolInterruptionPlaceholder(toolCall.result?.error)) {
    const target = typeof filePath === 'string' && filePath
      ? formatDisplayPath(filePath)
      : displayName;
    return `${interruptionLabel} · ${target}`;
  }
  if (typeof filePath === 'string' && filePath && !displayName.includes(filePath)) {
    const folded = visibleToolLocation(filePath, workspaceRoot, language);
    return `${displayName}\n${folded}`;
  }
  return displayName;
}

function getPluginOriginDisplayName(toolCall: ToolCall): string | undefined {
  const origin = toolCall.result?.metadata?.pluginOrigin;
  if (!origin || typeof origin !== 'object' || Array.isArray(origin)) return undefined;
  const { pluginId, pluginName } = origin as { pluginId?: unknown; pluginName?: unknown };
  if (typeof pluginId !== 'string' || pluginId.trim().length === 0) return undefined;
  if (pluginName === undefined) return pluginId.trim();
  if (typeof pluginName !== 'string') return undefined;
  return pluginName.trim() || pluginId.trim();
}

export function ToolHeader({
  toolCall,
  status,
  awaitingApproval = false,
  interruptionReason,
  showDetailName = false,
  hideStatusLabel = false,
  envWaitingTarget,
  envWaitingLogin,
  envWaitingRuntime,
  handoffTask,
}: Props) {
  const { t, language } = useI18n();
  const openPreview = useAppStore((s) => s.openPreview);
  const workspaceRoot = useAppStore((s) => s.workingDirectory);
  // 模型若提供了 shortDescription（产品视角语义标签），优先作为主标题展示；
  // 没有时 fallback 到 humanizeToolStep 合成的人话句子（读取了 xxx.md / 运行了命令 xxx），
  // 而不是裸露 "Read"/"Bash" 这类工具名——两条路径都已经是完整句子，不再需要
  // 单独的 params 副标题（避免语义重复）。
  const assembled = status === 'interrupted'
    ? buildToolStatusLineCopy({ status, interruptionReason, toolCall, envWaitingTarget, envWaitingLogin, envWaitingRuntime }, t)
    : null;
  const preflight = toolPreflightCopy(toolCall, t);
  const rawArgs = toolCall.arguments as Record<string, unknown> | undefined;
  const labelArgs = computerStepLabelArgs(toolCall, rawArgs, status === 'pending' && !awaitingApproval);
  const terminal = resolveToolCallTerminalState({ toolCall });
  const displayName = preflight?.action ?? (assembled
    ? assembled.action
    : humanizeToolStep(
        toolCall.name,
        labelArgs,
        t,
        toolCall.shortDescription,
        awaitingApproval
          ? 'pending-approval'
          : status === 'pending'
            ? 'running'
            : status === 'error'
              ? 'failed'
              : 'completed',
        toolCall.stepLabel,
        {
          notRun: terminal.notRun,
          skipped: terminal.skipped,
          handedOff: terminal.handedOff,
          handoffTask,
          helperOutcomes: readHelperOutcomes(toolCall.result?.metadata),
          delegationReceipt: toolCall.name === 'delegate_session' ? parseDelegateSessionReceipt(toolCall.result) : undefined,
          resultMetadata: toolCall.result?.metadata,
        },
      ));
  const statusLabel = assembled
    ? assembled.terminal
    : getToolStatusLabel(toolCall, status, t, awaitingApproval, interruptionReason);
  const memory = memoryActionForTool(toolCall.name, rawArgs);
  const filePath = memory ? null : getToolFilePath(toolCall.name, rawArgs);
  const showSecondaryName =
    showDetailName
    && (isInternalStreamTool(toolCall.name) || displayName === t.toolStepHumanize.fallbackNeutral);

  // targetContext 不再由模型填（2026-08-07 从 _meta schema 与提示词里拿掉）。
  // 优先用 ToolCall 上已有的——那是宿主侧 cuaNarration 推的 app kind（真 app logo，
  // 这里推不出来），以及历史落库的行；没有才按工具名推。
  const targetContext = (memory ? undefined : toolCall.targetContext)
    ?? deriveToolTargetContext(toolCall.name, toolCall.arguments as Record<string, unknown> | undefined);
  // feature flag 关闭时不展示 target icon（与 shortDescription gating 同步）
  const showTargetIcon = isSemanticToolUIEnabled() && !!targetContext?.kind;

  const handleOpenPreview = (event: React.MouseEvent | React.KeyboardEvent) => {
    if (!filePath) return;
    event.preventDefault();
    event.stopPropagation();
    openPreview(filePath);
  };

  const interruptionOutcome = t.outcomeWords[
    resolveStreamInterruptionOutcomeKey(interruptionReason)
  ].timeline;
  const literalTargets = literalStepTargets(toolCall.arguments as Record<string, unknown> | undefined);
  const title = memory ? displayName : humanizeInternalText(
    buildToolHeaderTitle(toolCall, displayName, assembled?.terminalKey === 'env-waiting' ? assembled.terminal : interruptionOutcome.label, workspaceRoot, language),
    language,
    { preserveToolLiterals: literalTargets },
  ).text;
  // aria-label 与 tooltip 同口径：临时路径保持人话，其余走 formatPathForDisplay。
  const previewTarget = filePath ? visibleToolLocation(filePath, workspaceRoot, language) : '';
  const pluginOriginDisplayName = getPluginOriginDisplayName(toolCall);

  return (
    // 状态词 text-xs(12px) 与主文案 text-sm(14px) 同行混排：items-center 对齐的是
    // 盒子中心而非文字基线，基线会错开 0.5px（Retina 上 1 个物理像素），故用
    // items-baseline；图标不是文字，基线对齐会下沉，补 self-center。
    <div className="flex items-baseline gap-2 flex-1 min-w-0">
      {/* 状态词只在带结果数据时出现（getToolStatusLabel 成功且无数据时返回 null）：
          否则与主文案的动词重复。成败由左侧 StatusIndicator 表达。 */}
      {statusLabel && !hideStatusLabel && !preflight && (
        <span className="text-zinc-500 text-xs flex-shrink-0">
          {statusLabel}{status === 'interrupted' ? ' ·' : ''}
        </span>
      )}

      {/* Target context icon — 让用户一眼认出"在操作哪个 app/服务" */}
      {showTargetIcon && (
        <TargetContextIcon targetContext={targetContext} className="flex-shrink-0 self-center" />
      )}

      {/* 有文件路径时主行可点进右栏预览（读取了/编辑了/写入了 …）；
          点名字看文件，父行其余区域仍负责展开/折叠明细。 */}
      {filePath && !preflight ? (
        <button
          type="button"
          data-testid="tool-header-open-preview"
          className={`${status === 'interrupted' ? 'text-zinc-500 font-normal hover:text-zinc-300' : 'text-zinc-200 font-semibold hover:text-zinc-100'} truncate min-w-0 text-left hover:underline underline-offset-2`}
          title={title}
          aria-label={t.toolStepHumanize.openPreviewAria.replace('{path}', previewTarget)}
          onClick={handleOpenPreview}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              handleOpenPreview(event);
            }
          }}
        >
          {displayName}
        </button>
      ) : (
        <span
          className={`${status === 'interrupted' ? 'text-zinc-500 font-normal' : 'text-zinc-200 font-semibold'} truncate min-w-0`}
          title={title}
        >
          {displayName}
        </span>
      )}

      {showSecondaryName && (
        <span className="flex-shrink-0 text-xs leading-5 text-zinc-600 font-normal">
          {humanizeInternalText(toolNameForDetail(toolCall.name), language).text}
        </span>
      )}

      {pluginOriginDisplayName && (
        <span className="flex-shrink-0 text-xs text-zinc-500 font-normal" data-testid="tool-plugin-origin">
          {t.toolStepHumanize.pluginOrigin.replace('{plugin}', pluginOriginDisplayName)}
        </span>
      )}

      {/* 单个工具的裸秒数已去掉：一屏里原来有轮级「用时 30s」和每工具「2.6s」两套
          没说明关系的时间。「这段花了多久」由组头那一处回答（带 hover 说明），
          单步毫秒对非程序员没有可操作性。 */}
    </div>
  );
}
