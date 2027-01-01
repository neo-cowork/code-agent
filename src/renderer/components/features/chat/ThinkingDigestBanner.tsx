import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Brain, ChevronDown, ChevronRight } from 'lucide-react';
import type { TraceNode, TraceTurn } from '@shared/contract/trace';
import { humanizeInternalText } from '@shared/humanizeInternalText';
import { useI18n } from '../../../hooks/useI18n';
import { interpolate, interpolatePlural } from '../../../i18n/interpolate';
import { isMostlyEnglish } from '../../../utils/isMostlyEnglish';
import { subtractParkedSpans, type ParkedSpan } from '../../../utils/envParkedTurn';
import { type DeniedRequests, localizeQuestionReasoning } from '../../../utils/questionReasoning';
import { getToolPreflightKind } from '../../../utils/toolPreflightPresentation';
import { traceTerminalToolCall } from '../../../utils/toolCallTerminalState';
import { sanitizeThinkingForDisplay } from '../../../utils/toolGrouping';
import { useTurnThinkingSteps } from '../../../utils/thinkingStepsPresentation';

const EMPTY_TRACE_NODES: readonly TraceNode[] = [];
const OPEN_BACKTICK_FENCE_RE = /^[ \t]*(`{3,})[ \t]*([^`\r\n]*)$/;
const OPEN_TILDE_FENCE_RE = /^[ \t]*(~{3,})[ \t]*([^\r\n]*)$/;
const STEPS_FALLBACK_INTERNAL_LINE_RE = new RegExp(
  [
    '\\b(?:lane_key|short_name|submission_key|attempt_completion)\\b',
    '\\bevidence\\.commands\\b',
    '(?<![A-Za-z0-9_])!(?:open|read|write|run)\\b',
    '\\btest\\s+-[a-zA-Z](?=$|\\s|[`\'"),.;:!?\\]])',
  ].join('|'),
  'i',
);

function stripJsonCodeFences(text: string): string {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const openMatch = OPEN_BACKTICK_FENCE_RE.exec(lines[index]) ?? OPEN_TILDE_FENCE_RE.exec(lines[index]);
    if (!openMatch) {
      kept.push(lines[index]);
      index += 1;
      continue;
    }
    const fenceChar = openMatch[1][0];
    const fenceLen = openMatch[1].length;
    const info = openMatch[2].trim().toLowerCase();
    const infoToken = info.split(/\s+/)[0] ?? '';
    const closeRe = new RegExp(`^[ \\t]*\\${fenceChar}{${fenceLen},}[ \\t]*$`);
    let end = index + 1;
    while (end < lines.length && !closeRe.test(lines[end])) {
      end += 1;
    }
    const bodyLines = lines.slice(index + 1, end);
    const firstNonEmpty = bodyLines.find((line) => line.trim().length > 0)?.trim() ?? '';
    const isJsonFence = infoToken === 'json' || infoToken === 'jsonc'
      || (info === '' && (firstNonEmpty.startsWith('{') || firstNonEmpty.startsWith('[')));
    if (!isJsonFence) {
      kept.push(...lines.slice(index, Math.min(end + 1, lines.length)));
    }
    index = end < lines.length ? end + 1 : lines.length;
  }
  return kept.join('\n');
}

function formatThinkingSegmentText(
  segment: Pick<TurnThinkingSegment, 'text' | 'rawText'>,
  language: 'zh' | 'en',
  stripInternalLines: boolean,
): string {
  if (!stripInternalLines) {
    // 思考是高速流式日志：连续空行压成单换行，否则 pre-line 保留的段落断让阅读割裂（爸 08-17 点名）
    return humanizeInternalText(segment.text, language).text.replace(/\n{2,}/g, '\n').trim();
  }
  // 必须在 sanitizeThinkingForDisplay（合并相邻重复行，含相邻 ``` 围栏）之前剥离 JSON 围栏，
  // 否则前一块的闭合 ``` 与后一块无标记 JSON 数组的起始 ``` 合并后会导致 JSON 数组逃逸为普通文本。
  const withoutJsonFences = stripJsonCodeFences(segment.rawText ?? segment.text);
  const sanitized = sanitizeThinkingForDisplay(
    withoutJsonFences,
    (line) => humanizeInternalText(line, language).text,
  );
  if (!sanitized) return '';
  const humanized = humanizeInternalText(sanitized, language).text;
  const filtered = humanized
    .split('\n')
    .filter((line) => !STEPS_FALLBACK_INTERNAL_LINE_RE.test(line))
    .join('\n');
  return filtered.replace(/\n{2,}/g, '\n').trim();
}

export interface TurnThinkingSegment {
  id: string;
  text: string;
  rawText?: string;
  startedAt: number;
  estimatedEndedAt?: number;
}

/** 收集一轮内全部有效 reasoning 段，继续维持单个合并横幅。 */
export function getTurnThinkingSegments(
  turn: TraceTurn, questionUnavailable?: string, decisionTimeout?: string, denied?: DeniedRequests,
  language?: 'zh' | 'en',
): TurnThinkingSegment[] {
  const displayLine = language ? (line: string) => humanizeInternalText(line, language).text : undefined;
  const segments: TurnThinkingSegment[] = [];
  let missedQuestion = false;
  for (let index = 0; index < turn.nodes.length; index += 1) {
    const node = turn.nodes[index];
    if (node.toolCall && getToolPreflightKind(traceTerminalToolCall(node.toolCall)) === 'question') {
      missedQuestion = true;
    }
    if (node.type !== 'assistant_text') continue;
    const rawReasoning = node.thinking || node.reasoning;
    const text = sanitizeThinkingForDisplay(rawReasoning, displayLine)?.trim();
    if (!text) continue;

    const followingNode = turn.nodes.slice(index + 1).find((candidate) => (
      candidate.type !== 'assistant_text'
      || Boolean(candidate.content?.trim())
    ));
    segments.push({
      id: node.id,
      text: missedQuestion && questionUnavailable
        ? localizeQuestionReasoning(text, questionUnavailable, decisionTimeout, denied)
        : text,
      rawText: rawReasoning,
      startedAt: node.timestamp,
      estimatedEndedAt: followingNode?.timestamp
        ?? (turn.status === 'completed' ? turn.endTime : undefined),
    });
  }
  return segments;
}

export function getHasNonThinkingContentAfterThinking(
  turn: TraceTurn,
  segments: TurnThinkingSegment[],
): boolean {
  const lastSegment = segments[segments.length - 1];
  if (!lastSegment) return false;
  const segmentIndex = turn.nodes.findIndex((node) => node.id === lastSegment.id);
  if (segmentIndex < 0) return false;
  const segmentNode = turn.nodes[segmentIndex];
  if (segmentNode.type === 'assistant_text' && segmentNode.content?.trim()) return true;
  return turn.nodes.slice(segmentIndex + 1).some((node) => (
    node.type !== 'assistant_text'
    || Boolean(node.content?.trim())
  ));
}

function isThinkingScrollerPinnedToBottom(
  scroller: Pick<HTMLElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>,
  threshold = 2,
): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= threshold;
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** 无思考文本时的合成收起行：不可展开、无 chevron，永不含思考正文；计时从 sinceMs 起。 */
export const PendingThinkingLine: React.FC<{
  sinceMs: number;
  parkedSpans?: readonly ParkedSpan[];
}> = ({ sinceMs, parkedSpans }) => {
  const { t } = useI18n();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(interval);
  }, []);
  const elapsedMs = parkedSpans?.length
    ? subtractParkedSpans(sinceMs, now, parkedSpans)
    : Math.max(0, now - sinceMs);
  const seconds = Math.max(1, Math.ceil(elapsedMs / 1000));
  const duration = t.chat.thinkingDurationSeconds.replace('{seconds}', String(seconds));
  return (
    <div className="py-0.5 text-xs leading-5 text-zinc-500" data-testid="thinking-digest" data-synthetic="true">
      <div className="flex min-w-0 items-center gap-2 py-0.5 text-zinc-500">
        <Brain className="h-3.5 w-3.5 shrink-0" />
        <span className="min-w-0 truncate font-medium streaming-thinking-shimmer">
          {t.chat.thinkingActiveWithDuration.replace('{duration}', duration)}
        </span>
      </div>
    </div>
  );
};

interface ThinkingDigestBannerProps {
  segments: TurnThinkingSegment[];
  activeSegmentId: string | null;
  hasNonThinkingContentAfterThinking: boolean;
  turnEndTime?: number;
  /** 回合在等模型但没有任何思考文本（重开运行中会话、后台会话无 reasoning 帧）：渲染不可展开的合成收起行，计时从该时刻起。 */
  pendingSinceMs?: number;
  /** 本轮环境停车区间（仅扣除与思考区间重叠的等待时长）。 */
  parkedSpans?: readonly ParkedSpan[];
  /** 来自 WORK_DETAIL_POLICY：simple/standard 显示真实步骤列表，advanced/expert 显示原始思考文本。 */
  contentMode?: 'steps' | 'raw';
  turnNodes?: readonly TraceNode[];
  hasTurnToolCalls?: boolean;
  sessionId?: string;
  isStreamingTurn?: boolean;
}

export const ThinkingDigestBanner: React.FC<ThinkingDigestBannerProps> = ({
  segments,
  activeSegmentId,
  hasNonThinkingContentAfterThinking,
  turnEndTime,
  pendingSinceMs,
  parkedSpans,
  contentMode = 'raw',
  turnNodes = EMPTY_TRACE_NODES,
  hasTurnToolCalls = false,
  sessionId,
  isStreamingTurn = false,
}) => {
  const { t, language } = useI18n();
  const uiLanguage: 'zh' | 'en' = language === 'en' ? 'en' : 'zh';
  const [expanded, setExpanded] = useState(false);
  const [userInteracted, setUserInteracted] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [observedEndedAt, setObservedEndedAt] = useState<Record<string, number>>({});
  const previousActiveSegmentIdRef = useRef(activeSegmentId);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const shouldFollowBottomRef = useRef(true);

  const steps = useTurnThinkingSteps({
    enabled: contentMode === 'steps',
    turnNodes,
    sessionId,
    isStreamingTurn,
    t,
    language: uiLanguage,
  });

  useEffect(() => {
    const previousActiveSegmentId = previousActiveSegmentIdRef.current;
    const timestamp = Date.now();

    if (previousActiveSegmentId && !activeSegmentId && hasNonThinkingContentAfterThinking) {
      setObservedEndedAt((current) => (
        current[previousActiveSegmentId]
          ? current
          : { ...current, [previousActiveSegmentId]: timestamp }
      ));
      setNow(timestamp);
    }

    previousActiveSegmentIdRef.current = activeSegmentId;
  }, [activeSegmentId, hasNonThinkingContentAfterThinking]);

  useEffect(() => {
    if (!activeSegmentId) return;
    setNow(Date.now());
    const interval = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(interval);
  }, [activeSegmentId]);

  const showingStepsList = contentMode === 'steps' && steps.length > 0;
  const reasoningTextRevision = segments.map((segment) => segment.text).join('\u0000');
  useLayoutEffect(() => {
    if (showingStepsList) return;
    const scroller = scrollerRef.current;
    if (!expanded || !scroller || !shouldFollowBottomRef.current) return;
    scroller.scrollTop = scroller.scrollHeight;
  }, [showingStepsList, expanded, reasoningTextRevision]);

  if (segments.length === 0) {
    return pendingSinceMs === undefined
      ? null
      : <PendingThinkingLine sinceMs={pendingSinceMs} parkedSpans={parkedSpans} />;
  }

  const durationMs = segments.reduce((total, segment) => {
    const endedAt = segment.id === activeSegmentId
      ? now
      : observedEndedAt[segment.id] ?? segment.estimatedEndedAt ?? turnEndTime ?? segment.startedAt;
    return total + (parkedSpans?.length
      ? subtractParkedSpans(segment.startedAt, endedAt, parkedSpans)
      : Math.max(0, endedAt - segment.startedAt));
  }, 0);
  const seconds = Math.max(1, Math.ceil(durationMs / 1000));
  const duration = t.chat.thinkingDurationSeconds.replace('{seconds}', String(seconds));

  if (showingStepsList) {
    const activeStep = [...steps].reverse().find(
      (step) => step.state === 'running' || step.state === 'waiting-approval',
    );
    const stepLineLabel = activeStep
      ? activeStep.label
      : activeSegmentId
        ? t.chat.thinkingActiveWithDuration.replace('{duration}', duration)
        : t.thinkingSteps.stepsSummary.replace('{count}', String(steps.length));
    const shimmerLine = Boolean(activeStep?.state === 'running' || (!activeStep && activeSegmentId));

    return (
      <div
        className="py-0.5 text-xs leading-5 text-zinc-500"
        data-testid="thinking-digest"
        data-thinking-mode="steps"
        data-user-interacted={userInteracted ? 'true' : 'false'}
      >
        <button
          type="button"
          className="flex min-w-0 items-center gap-2 rounded-md py-0.5 text-left text-zinc-500 transition-colors hover:text-zinc-300"
          onClick={() => {
            setUserInteracted(true);
            setExpanded((value) => !value);
          }}
          aria-expanded={expanded}
          title={expanded ? t.thinkingSteps.collapseSteps : t.thinkingSteps.expandSteps}
        >
          <Brain className="h-3.5 w-3.5 shrink-0" />
          <span className={`min-w-0 truncate font-medium ${shimmerLine ? 'streaming-thinking-shimmer' : ''}`}>
            {stepLineLabel}
          </span>
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
          )}
        </button>
        {expanded && (
          <ol
            className="ml-6 mt-1 space-y-1 text-xs leading-5 text-zinc-500"
            data-testid="thinking-steps-list"
          >
            {steps.map((step) => (
              <li
                key={step.id}
                className="min-w-0 break-words"
                data-testid="thinking-step-row"
                data-step-state={step.state}
              >
                {step.label}
              </li>
            ))}
          </ol>
        )}
      </div>
    );
  }

  const hasAnyToolCalls = hasTurnToolCalls || turnNodes.some((node) => node.type === 'tool_call' && Boolean(node.toolCall));
  const isFilteredToolStepsEmpty = contentMode === 'steps' && hasAnyToolCalls;
  const isStepsFallback = contentMode === 'steps' && !hasAnyToolCalls;
  const displaySegments = isFilteredToolStepsEmpty
    ? []
    : segments
      .map((segment) => ({
        id: segment.id,
        text: formatThinkingSegmentText(segment, uiLanguage, isStepsFallback),
      }))
      .filter((segment) => segment.text.length > 0);

  if (isFilteredToolStepsEmpty || (isStepsFallback && displaySegments.length === 0)) {
    const staticLabel = activeSegmentId
      ? t.chat.thinkingActiveWithDuration.replace('{duration}', duration)
      : t.thinkingSteps.thoughtWithoutSteps.replace('{seconds}', String(seconds));
    return (
      <div
        className="py-0.5 text-xs leading-5 text-zinc-500"
        data-testid="thinking-digest"
        data-thinking-mode="steps"
      >
        <div className="flex min-w-0 items-center gap-2 py-0.5 text-zinc-500">
          <Brain className="h-3.5 w-3.5 shrink-0" />
          <span className={`min-w-0 truncate font-medium ${activeSegmentId ? 'streaming-thinking-shimmer' : ''}`}>
            {staticLabel}
          </span>
        </div>
      </div>
    );
  }

  const showEnglishNote = !isStepsFallback && !activeSegmentId && language === 'zh' && isMostlyEnglish(
    displaySegments.map((segment) => segment.text).join('\n'),
  );
  const digestLabel = activeSegmentId
    ? t.chat.thinkingActiveWithDuration.replace('{duration}', duration)
    : isStepsFallback
      ? t.thinkingSteps.thoughtWithoutSteps.replace('{seconds}', String(seconds))
      : showEnglishNote
        ? interpolate(t.chat.thinkingDigestEnglishNote, { duration })
        : interpolatePlural(t.chat.thinkingDigestWithDuration, displaySegments.length, { duration });

  return (
    <div
      className="py-0.5 text-xs leading-5 text-zinc-500"
      data-testid="thinking-digest"
      data-thinking-mode={isStepsFallback ? 'steps' : undefined}
      data-user-interacted={userInteracted ? 'true' : 'false'}
    >
      <button
        type="button"
        className="flex min-w-0 items-center gap-2 rounded-md py-0.5 text-left text-zinc-500 transition-colors hover:text-zinc-300"
        onClick={() => {
          setUserInteracted(true);
          setExpanded((value) => !value);
        }}
        aria-expanded={expanded}
        title={expanded ? t.chat.collapseThinking : t.chat.expandThinking}
      >
        <Brain className="h-3.5 w-3.5 shrink-0" />
        <span
          className={`min-w-0 truncate font-medium ${activeSegmentId ? 'streaming-thinking-shimmer' : ''}`}
        >
          {digestLabel}
        </span>
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-600" />
        )}
      </button>
      <div
        className={`thinking-digest-content ${expanded ? 'is-expanded' : ''}`}
        aria-hidden={!expanded}
      >
        <div
          ref={scrollerRef}
          className="thinking-digest-scroller ml-6 mt-1 space-y-1 overflow-y-auto text-xs leading-5 text-zinc-500"
          onScroll={(event) => {
            shouldFollowBottomRef.current = isThinkingScrollerPinnedToBottom(event.currentTarget);
          }}
          style={{ scrollBehavior: prefersReducedMotion() ? 'auto' : 'smooth' }}
        >
          {displaySegments.map((segment, index) => (
            <p key={segment.id} className="whitespace-pre-line font-mono">
              {displaySegments.length > 1 ? `${index + 1}. ` : ''}
              {segment.text}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
};
