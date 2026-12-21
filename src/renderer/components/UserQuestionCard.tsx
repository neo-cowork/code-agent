// ============================================================================
// UserQuestionCard —— AskUserQuestion 打断式选项卡（G2 拍板形态，2026-07-27）
//
// 模型调 AskUserQuestion 时，本组件负责逐题作答；ChatView 把它挂进 DecisionSlot，
// ChatInput 始终在槽位下方常显，普通消息不会混入 USER_QUESTION_RESPONSE。
//
// 与权限卡的视觉区分必须成立：权限卡 = 安全语义琥珀/红（「我要动你的东西，
// 批不批」，带风险等级/记忆范围）；问题卡 = 中性询问语义蓝（「我需要你选一个
// 方向」），无风险语义、无授权记忆。
//
// 回答/跳过后：IPC USER_QUESTION_RESPONSE 回 host（round-trip 与旧 Modal
// 完全一致），卡片从 pending 队列清除、composer 恢复；问题与所选答案随
// AskUserQuestion 工具步骤落在消息流里（ToolCallDisplay 的 Q&A 记录块，可回看）。
// ============================================================================

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Check, HelpCircle } from 'lucide-react';
import type { UserQuestionRequest, UserQuestionResponse } from '@shared/contract';
import { normalizeUserQuestionOption } from '@shared/contract/askUserQuestion';
import { UNNAMED_DYNAMIC_AGENT } from '@shared/constants/agent';
import { IPC_CHANNELS } from '@shared/ipc';
import { useSessionStore } from '../stores/sessionStore';
import { Button } from './primitives/Button';
import { createLogger } from '../utils/logger';
import ipcService from '../services/ipcService';
import { useI18n } from '../hooks/useI18n';
import { toast } from '../hooks/useToast';
import { useAgentTreeSnapshot } from '../hooks/useAgentTreeSnapshot';
import { agentNodeLabel } from '../utils/agentRoleLabel';
import { stopSessionAgent } from '../utils/stopSessionAgent';
import { DecisionCollapsedBar, isEditableTarget, ownsEscapeKey } from './DecisionCard';

const logger = createLogger('UserQuestionCard');

/** 数字键只到 9。第 10 个及以后的选项行不编号，「其他」只在下一个数字仍 ≤ 9 时占用。 */
const MAX_OPTION_DIGIT = 9;

function optionDigit(index: number): number | null {
  const digit = index + 1;
  return digit <= MAX_OPTION_DIGIT ? digit : null;
}

function otherDigit(optionCount: number): number | null {
  const digit = optionCount + 1;
  return digit <= MAX_OPTION_DIGIT ? digit : null;
}

function maxVisibleDigit(optionCount: number): number {
  return otherDigit(optionCount) ?? Math.min(optionCount, MAX_OPTION_DIGIT);
}

// ↑↓ 只属于提问卡自己的焦点。窗口捕获阶段若无条件 preventDefault，
// 聊天记录（Virtuoso scroller）的原生滚动和冒泡监听都会被吃掉，焦点还会被拽进选项行。
function verticalArrowBelongsToQuestionCard(card: HTMLElement | null, event: KeyboardEvent): boolean {
  if (!card) return false;
  const target = event.target;
  if (target instanceof Node && card.contains(target)) return true;
  const active = document.activeElement;
  return active instanceof Node && card.contains(active);
}

interface Props {
  request: UserQuestionRequest;
  /** DecisionSlot 控制全族共用的 Esc 迷你条；独立渲染时仍使用组件内状态。 */
  collapsed?: boolean;
  onCollapse?: () => void;
  onSkipped?: () => void;
}

// 单选/多选项的选中指示圆点（不是按钮，故不走 primitives/Button）。
// 预设选项行与"其他"自由文本行共用，避免同一处手搓色散在两地。
const SelectionIndicator: React.FC<{ selected: boolean; multiSelect: boolean }> = ({
  selected,
  multiSelect,
}) => (
  <div
    className={`mt-0.5 w-4 h-4 rounded ${
      multiSelect ? 'rounded' : 'rounded-full'
    } border-2 flex items-center justify-center ${
      selected ? 'border-badge-info bg-blue-500' : 'border-zinc-600'
    }`}
  >
    {selected && <Check className="w-3 h-3 text-white" />}
  </div>
);

const DigitLabel: React.FC<{ digit: number | null }> = ({ digit }) => {
  if (digit === null) return null;
  return (
    <span
      className="mt-0.5 w-4 shrink-0 text-center font-mono text-xs tabular-nums text-zinc-500"
      data-testid={`user-question-digit-${digit}`}
    >
      {digit}
    </span>
  );
};

export const UserQuestionCard: React.FC<Props> = ({ request, collapsed: controlledCollapsed, onCollapse, onSkipped }) => {
  const { t } = useI18n();
  const { agentId, requesterTaskId, sessionId, helperStopped } = request;
  const helperId = agentId ?? requesterTaskId;
  const { snapshot } = useAgentTreeSnapshot(sessionId ?? null, Boolean(agentId && sessionId && !helperStopped));
  const requester = agentId
    ? snapshot?.nodes.find((node) => node.id === agentId || node.backgroundAgentId === agentId)
    : undefined;
  const displayName = requester?.displayName?.trim();
  const requesterName = request.requesterName ?? (displayName && displayName !== UNNAMED_DYNAMIC_AGENT && displayName !== agentId
    ? displayName
    : requester ? agentNodeLabel(requester, t.agentRoleLabels) : t.agentRoleLabels.roles.background);
  const cardRef = useRef<HTMLDivElement>(null);
  const primaryButtonRef = useRef<HTMLButtonElement>(null);
  const autoAdvanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  // Store selected answers: header -> selected option label(s)
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  // "其他" 自由文本行：是否激活 + 当前输入值（按 header 维度）
  const [otherActive, setOtherActive] = useState<Record<string, boolean>>({});
  const [otherText, setOtherText] = useState<Record<string, string>>({});
  const [declineReason, setDeclineReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const collapsed = controlledCollapsed ?? internalCollapsed;
  const isCollapseControlled = controlledCollapsed !== undefined;
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const otherRowRef = useRef<HTMLDivElement>(null);

  const clearAutoAdvance = useCallback(() => {
    if (autoAdvanceTimerRef.current !== null) {
      clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
  }, []);

  // Initialize answers
  useEffect(() => {
    const initial: Record<string, string | string[]> = {};
    request.questions.forEach((q) => {
      initial[q.header] = q.multiSelect ? [] : '';
    });
    setAnswers(initial);
    setOtherActive({});
    setOtherText({});
    setDeclineReason('');
    setSubmitting(false);
    setInternalCollapsed(false);
    setStepIndex(0);
    clearAutoAdvance();
    return clearAutoAdvance;
  }, [clearAutoAdvance, request]);

  // 卡片出现时接管焦点（同 PermissionCard 先例），键盘立即可用
  useEffect(() => {
    cardRef.current?.focus();
  }, [request.id]);

  const handleSelect = useCallback((
    questionIndex: number,
    header: string,
    label: string,
    multiSelect?: boolean,
  ) => {
    clearAutoAdvance();
    setOtherActive((prev) => ({ ...prev, [header]: false }));
    setAnswers((prev) => {
      if (multiSelect) {
        const current = prev[header] as string[];
        if (current.includes(label)) {
          return { ...prev, [header]: current.filter((l) => l !== label) };
        }
        return { ...prev, [header]: [...current, label] };
      }
      return { ...prev, [header]: label };
    });
    if (!multiSelect && questionIndex < request.questions.length - 1) {
      autoAdvanceTimerRef.current = setTimeout(() => {
        autoAdvanceTimerRef.current = null;
        setStepIndex((current) => (current === questionIndex ? current + 1 : current));
      }, 250);
    }
  }, [clearAutoAdvance, request.questions.length]);

  // "其他" 行被选中/取消选中：单选=覆盖当前答案；多选=把自由文本加入/移出数组
  const handleToggleOther = useCallback((header: string, multiSelect?: boolean) => {
    clearAutoAdvance();
    const willActivate = !otherActive[header];
    setOtherActive((prev) => ({ ...prev, [header]: willActivate }));
    const text = otherText[header] ?? '';
    if (multiSelect) {
      setAnswers((prev) => {
        const current = (prev[header] as string[]).filter((l) => l !== text);
        return { ...prev, [header]: willActivate && text.trim() ? [...current, text] : current };
      });
    } else {
      setAnswers((prev) => ({ ...prev, [header]: willActivate ? text : '' }));
    }
  }, [clearAutoAdvance, otherActive, otherText]);

  // "其他" 输入框内容变化：仅当该行已激活才同步进 answers
  const handleOtherTextChange = (header: string, value: string, multiSelect?: boolean) => {
    const previousText = otherText[header] ?? '';
    setOtherText((prev) => ({ ...prev, [header]: value }));
    if (!otherActive[header]) return;
    if (multiSelect) {
      setAnswers((prev) => {
        const current = (prev[header] as string[]).filter((l) => l !== previousText);
        return { ...prev, [header]: value.trim() ? [...current, value] : current };
      });
    } else {
      setAnswers((prev) => ({ ...prev, [header]: value }));
    }
  };

  const isSelected = (header: string, label: string): boolean => {
    const answer = answers[header];
    if (Array.isArray(answer)) {
      return answer.includes(label);
    }
    return answer === label;
  };

  const isQuestionAnswered = (questionIndex: number): boolean => {
    const question = request.questions[questionIndex];
    if (!question) return false;
    if (otherActive[question.header] && !(otherText[question.header] ?? '').trim()) return false;
    const answer = answers[question.header];
    if (Array.isArray(answer)) return answer.length > 0;
    return typeof answer === 'string' && answer.trim().length > 0;
  };

  const canSubmit = (): boolean => request.questions.every((_, index) => isQuestionAnswered(index));

  const handleNext = useCallback(() => {
    if (!isQuestionAnswered(stepIndex) || stepIndex >= request.questions.length - 1) return;
    clearAutoAdvance();
    setStepIndex((current) => Math.min(current + 1, request.questions.length - 1));
  }, [answers, clearAutoAdvance, otherActive, otherText, request.questions, stepIndex]);

  const handleBack = useCallback(() => {
    clearAutoAdvance();
    setStepIndex((current) => Math.max(0, current - 1));
  }, [clearAutoAdvance]);

  // 回答/跳过成功后才把卡片从 pending 队列清掉（composer 随之恢复）；
  // 失败保留卡片让用户重试，不静默丢问题。
  const respond = useCallback(
    async (response: UserQuestionResponse): Promise<void> => {
      if (submitting) return;
      setSubmitting(true);
      try {
        await ipcService.invoke(IPC_CHANNELS.USER_QUESTION_RESPONSE, response);
        if (response.declined === true) onSkipped?.();
        useSessionStore.getState().clearPendingUserQuestion(request);
      } catch (error) {
        logger.error('Failed to send user question response', error);
        if (helperStopped) toast.warning(t.userQuestion.responseFailed);
        setSubmitting(false);
      }
    },
    [helperStopped, onSkipped, request, submitting, t.userQuestion.responseFailed],
  );

  const handleCancelTask = async () => {
    if (!helperId || !sessionId || submitting) return;
    setSubmitting(true);
    const result = await stopSessionAgent({ kind: requesterTaskId ? 'task' : 'agent', key: helperId }, sessionId);
    if (result === 'stopped') {
      useSessionStore.getState().clearPendingUserQuestion(request);
    } else {
      setSubmitting(false);
    }
  };

  const handleSubmit = () => {
    if (!canSubmit()) return;
    void respond({ requestId: request.id, answers });
  };

  const handleSkip = useCallback(() => {
    const trimmedReason = declineReason.trim();
    void respond({
      requestId: request.id,
      declined: true,
      ...(trimmedReason ? { reason: trimmedReason } : {}),
    });
  }, [respond, request.id, declineReason]);

  const currentQuestion = request.questions[stepIndex];
  const currentOptions = currentQuestion?.options.map(normalizeUserQuestionOption) ?? [];
  const visibleDigitMax = maxVisibleDigit(currentOptions.length);
  const recommendedOptionIndex = currentOptions.findIndex((option) => option.recommended === true);
  const hasMultipleSteps = request.questions.length > 1;
  const isLastStep = stepIndex === request.questions.length - 1;
  const currentStepAnswered = isQuestionAnswered(stepIndex);

  useEffect(() => {
    if (collapsed || !currentStepAnswered) return;
    if (isEditableTarget(document.activeElement)) return;
    primaryButtonRef.current?.focus();
  }, [collapsed, currentStepAnswered, isLastStep, stepIndex]);

  // 推荐项只拿初始焦点和焦点描边，不写入 answers；用户仍需显式点击或按 Enter。
  useEffect(() => {
    if (collapsed || currentStepAnswered || recommendedOptionIndex < 0) return;
    optionRefs.current[recommendedOptionIndex]?.focus();
  }, [collapsed, currentStepAnswered, recommendedOptionIndex, request.id, stepIndex]);

  // Esc 收起；多题向导的 ←/→ 只负责上一题/下一题；Enter 只执行当前聚焦的主按钮。
  // 数字键 1-9 走与点击相同的选择路径（多选切换；「其他」只在下一个数字 ≤ 9 时占用）。
  // ↑/↓ 只在焦点已在卡片内时于选项行与「其他」之间移动，到头停止；卡片外不拦截。
  // 可编辑目标与输入法组合期间不拦截。
  useEffect(() => {
    if (collapsed) return;
    const question = request.questions[stepIndex];
    if (!question) return;
    const options = question.options.map(normalizeUserQuestionOption);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (ownsEscapeKey(e.target)) return;
        e.preventDefault();
        e.stopPropagation();
        if (onCollapse) onCollapse();
        else setInternalCollapsed(true);
        return;
      }
      if (isEditableTarget(e.target)) return;
      if (hasMultipleSteps && e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopPropagation();
        if (stepIndex > 0 && !submitting) handleBack();
        return;
      }
      if (hasMultipleSteps && e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        if (currentStepAnswered && !isLastStep && !submitting) handleNext();
        return;
      }
      if (
        e.key === 'Enter'
        && !e.isComposing
        && primaryButtonRef.current === document.activeElement
      ) {
        const primaryButton = primaryButtonRef.current;
        if (!primaryButton || primaryButton.disabled) return;
        e.preventDefault();
        e.stopPropagation();
        primaryButton.click();
        return;
      }
      if (e.isComposing) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (!verticalArrowBelongsToQuestionCard(cardRef.current, e)) return;
        const rows: HTMLElement[] = [];
        for (let index = 0; index < options.length; index += 1) {
          const row = optionRefs.current[index];
          if (row) rows.push(row);
        }
        if (otherRowRef.current) rows.push(otherRowRef.current);
        if (rows.length === 0) return;
        const active = document.activeElement;
        const currentIndex = active instanceof HTMLElement
          ? rows.findIndex((row) => row === active || row.contains(active))
          : -1;
        const movingDown = e.key === 'ArrowDown';
        let nextIndex = -1;
        if (currentIndex === -1) {
          // 焦点在卡片或主按钮上时，↓ 进入第一行、↑ 进入最后一行，不在列表内循环。
          nextIndex = movingDown ? 0 : rows.length - 1;
        } else if (movingDown && currentIndex < rows.length - 1) {
          nextIndex = currentIndex + 1;
        } else if (!movingDown && currentIndex > 0) {
          nextIndex = currentIndex - 1;
        }
        e.preventDefault();
        e.stopPropagation();
        if (nextIndex >= 0) rows[nextIndex]?.focus();
        return;
      }
      const digit = Number.parseInt(e.key, 10);
      if (!Number.isInteger(digit) || digit < 1 || digit > MAX_OPTION_DIGIT || String(digit) !== e.key) return;
      const option = options[digit - 1];
      if (option) {
        e.preventDefault();
        e.stopPropagation();
        handleSelect(stepIndex, question.header, option.label, question.multiSelect);
        return;
      }
      if (otherDigit(options.length) === digit) {
        e.preventDefault();
        e.stopPropagation();
        handleToggleOther(question.header, question.multiSelect);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [
    collapsed,
    currentStepAnswered,
    handleBack,
    handleNext,
    handleSelect,
    handleToggleOther,
    hasMultipleSteps,
    isLastStep,
    onCollapse,
    request.questions,
    stepIndex,
    submitting,
  ]);

  if (!currentQuestion) return null;

  if (collapsed) {
    if (isCollapseControlled) return null;
    return (
      <DecisionCollapsedBar
        label={t.decisionCard.pendingLabel}
        expandLabel={t.decisionCard.expand}
        count={1}
        onExpand={() => setInternalCollapsed(false)}
        testId="user-question-collapsed"
      />
    );
  }

  return (
    <div className="w-full animate-slideUp" data-testid="user-question-card">
      <div
        ref={cardRef}
        tabIndex={-1}
        className="w-full max-w-3xl mx-auto bg-zinc-900 rounded-lg shadow-md dark:shadow-2xl border-2 border-badge-info/60 outline-hidden"
      >
        {/* 头部：中性询问语义（蓝），与权限卡的琥珀/红安全语义拉开 */}
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-zinc-800 bg-blue-500/10 rounded-t-lg">
          <HelpCircle className="w-4 h-4 text-badge-info shrink-0" />
          <span className="text-sm font-medium text-badge-info">
            {helperId ? t.userQuestion.requestedBy(requesterName) : t.userQuestion.title}
          </span>
          {hasMultipleSteps && (
            <span className="ml-auto text-xs tabular-nums text-badge-info">
              {t.userQuestion.stepOf(stepIndex + 1, request.questions.length)}
            </span>
          )}
        </div>

        {helperStopped && (
          <p className="px-4 pt-3 text-sm text-zinc-400">{t.userQuestion.helperStopped}</p>
        )}

        {hasMultipleSteps && (
          <div
            role="progressbar"
            aria-label={t.userQuestion.stepOf(stepIndex + 1, request.questions.length)}
            aria-valuemin={1}
            aria-valuemax={request.questions.length}
            aria-valuenow={stepIndex + 1}
            className="flex gap-1 px-4 pt-2"
            data-testid="user-question-progress"
          >
            {request.questions.map((_, index) => (
              <span
                key={index}
                data-state={index < stepIndex ? 'complete' : index === stepIndex ? 'current' : 'upcoming'}
                className={`h-1 flex-1 rounded-full ${
                  index <= stepIndex ? 'bg-mark-info' : 'bg-zinc-700'
                } ${index < stepIndex ? 'opacity-65' : ''}`}
              />
            ))}
          </div>
        )}

        {/* Current question */}
        <div className="max-h-[50vh] overflow-y-auto px-4 py-3">
            <div key={stepIndex} className="space-y-2">
              <div>
                <span className="inline-block px-2 py-0.5 text-xs font-medium rounded bg-zinc-700 text-zinc-400 mb-1.5">
                  {currentQuestion.header}
                </span>
                <p className="text-sm text-zinc-200">{currentQuestion.question}</p>
                {currentQuestion.multiSelect && (
                  <p className="text-xs text-zinc-500 mt-1">{t.userQuestion.multiSelectHint}</p>
                )}
              </div>

              <div className="space-y-2">
                {currentOptions.map((option, oIndex) => (
                  <button /* ds-allow:button: 选项行整面可点（选中指示+标题+描述复合内容），沿用旧 UserQuestionModal 选项行形态 */
                    key={oIndex}
                    ref={(element) => { optionRefs.current[oIndex] = element; }}
                    onClick={() => handleSelect(stepIndex, currentQuestion.header, option.label, currentQuestion.multiSelect)}
                    className={`w-full p-2.5 rounded-lg border text-left transition-all focus:outline-hidden focus:border-badge-info focus:bg-blue-500/5 ${
                      isSelected(currentQuestion.header, option.label)
                        ? 'border-badge-info bg-blue-500/10 ring-1 ring-blue-500/50'
                        : 'border-zinc-700 hover:border-zinc-600 hover:bg-zinc-800'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <DigitLabel digit={optionDigit(oIndex)} />
                      <SelectionIndicator
                        selected={isSelected(currentQuestion.header, option.label)}
                        multiSelect={!!currentQuestion.multiSelect}
                      />
                      <div className="flex-1">
                        <div className="flex items-center gap-2 font-medium text-zinc-200 text-sm">
                          <span>{option.label}</span>
                          {option.recommended && (
                            <span className="rounded-full border border-badge-info/30 bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-medium text-badge-info">
                              {t.userQuestion.recommended}
                            </span>
                          )}
                        </div>
                        {option.description && (
                          <p className="text-xs text-zinc-400 mt-0.5">
                            {option.description}
                          </p>
                        )}
                      </div>
                    </div>
                  </button>
                ))}

                {/* "其他" 自由文本行：选中即可直接输入，不用先选再改 */}
                <div
                  ref={otherRowRef}
                  role="button"
                  tabIndex={0}
                  data-testid="user-question-other-row"
                  onClick={() => handleToggleOther(currentQuestion.header, currentQuestion.multiSelect)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleToggleOther(currentQuestion.header, currentQuestion.multiSelect);
                    }
                  }}
                  className={`w-full p-2.5 rounded-lg border text-left transition-all cursor-pointer focus:outline-hidden focus:border-badge-info focus:bg-blue-500/5 ${
                    otherActive[currentQuestion.header]
                      ? 'border-badge-info bg-blue-500/10 ring-1 ring-blue-500/50'
                      : 'border-zinc-700 hover:border-zinc-600 hover:bg-zinc-800'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <DigitLabel digit={otherDigit(currentOptions.length)} />
                    <SelectionIndicator
                      selected={!!otherActive[currentQuestion.header]}
                      multiSelect={!!currentQuestion.multiSelect}
                    />
                    <div className="flex-1">
                      <div className="font-medium text-zinc-200 text-sm">{t.userQuestion.other}</div>
                      {otherActive[currentQuestion.header] && (
                        <input
                          type="text"
                          autoFocus
                          value={otherText[currentQuestion.header] ?? ''}
                          onChange={(e) => handleOtherTextChange(currentQuestion.header, e.target.value, currentQuestion.multiSelect)}
                          onClick={(e) => e.stopPropagation()}
                          placeholder={t.userQuestion.otherPlaceholder}
                          className="mt-2 w-full px-2 py-1.5 text-sm bg-zinc-800 border border-zinc-600 rounded text-zinc-200 placeholder-zinc-500 focus:outline-hidden focus:border-badge-info"
                        />
                      )}
                    </div>
                  </div>
                </div>
              </div>
              <p className="text-xs text-zinc-500" data-testid="user-question-key-hint">
                {t.userQuestion.keyboardHint(visibleDigitMax)}
              </p>
            </div>
        </div>

        {/* 底部：跳过原因（可选）+ 动作行 */}
        <div className="px-4 pb-3">
          {!helperStopped && (
            <input
              type="text"
              value={declineReason}
              onChange={(e) => setDeclineReason(e.target.value)}
              placeholder={t.userQuestion.declineReasonPlaceholder}
              aria-label={t.userQuestion.declineReasonLabel}
              className="w-full px-2 py-1.5 text-sm bg-zinc-800 border border-zinc-700 rounded text-zinc-200 placeholder-zinc-500 focus:outline-hidden focus:border-badge-info"
            />
          )}
          <div className={`mt-2.5 flex items-center gap-2 ${helperId ? 'flex-wrap' : ''}`}>
            <Button
              size="sm"
              variant="ghost"
              onClick={handleSkip}
              disabled={submitting}
              className="mr-auto"
            >
              {helperStopped ? t.userQuestion.noThanks : t.userQuestion.skip}
            </Button>
            {helperId && !helperStopped && (
              <>
                <Button size="sm" variant="ghost" onClick={() => { void handleCancelTask(); }} disabled={submitting}>
                  {t.userQuestion.cancelTask}
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => { void respond({ requestId: request.id, delegated: true }); }}
                  disabled={submitting}
                >
                  {t.userQuestion.delegateChoice}
                </Button>
              </>
            )}
            {hasMultipleSteps && stepIndex > 0 && (
              <Button size="sm" variant="secondary" onClick={handleBack} disabled={submitting}>
                {t.userQuestion.back}
              </Button>
            )}
            {isLastStep ? (
              <Button ref={primaryButtonRef} size="sm" onClick={handleSubmit} disabled={!canSubmit() || submitting}>
                {t.userQuestion.submit}
              </Button>
            ) : (
              <Button ref={primaryButtonRef} size="sm" onClick={handleNext} disabled={!currentStepAnswered || submitting}>
                {t.userQuestion.next}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
