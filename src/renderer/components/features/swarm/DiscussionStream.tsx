// ============================================================================
// DiscussionStream - 多 agent 协作「讨论流」（P1-3 协作过程可见性）
// ============================================================================
// 把 agent 间消息 + SharedContext 发现/决策/人话状态渲染成时间线对话流，
// 让 cowork 非程序员用户看懂「agent 们在怎么讨论」，而非只看任务进度条。
//
// 数据源：swarmStore.eventLog（buildTimelineEntry 已把各类 swarm 事件归一成
// 人话 title/summary/tone；context:update 携带 contextKind / highlight）。
// 折叠态默认展示最近 previewCount 条（运行时一直可见），展开看全量时间线。
// ============================================================================

import React, { useState } from 'react';
import {
  MessagesSquare,
  Lightbulb,
  GitBranch,
  GitMerge,
  HelpCircle,
  ArrowRightLeft,
  Send,
  UserCog,
  Activity,
  CheckCircle,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type { SwarmStructuredMessageType } from '@shared/contract/swarm';
import { useSwarmStore, type SwarmTimelineEvent } from '../../../stores/swarmStore';
import { useI18n } from '../../../hooks/useI18n';
import { defaultLanguage, type Language } from '../../../i18n';
import { interpolatePlural } from '../../../i18n/interpolate';
import { swarmTimelineCopy } from '../../../i18n/swarmTimeline';
import { formatTimelineEntry } from '../../../utils/swarmTimeline';

// 相对时间：刚刚 / X 秒前 / X 分钟前 / X 小时前 / X 天前（数据新鲜度，依赖 #213 版本戳）
export const formatRelativeTime = (
  ts: number,
  now: number = Date.now(),
  language: Language = defaultLanguage,
): string => {
  const rel = swarmTimelineCopy[language].relativeTime;
  const diff = Math.max(0, now - ts);
  const sec = Math.floor(diff / 1000);
  if (sec < 10) return rel.justNow;
  if (sec < 60) return interpolatePlural(rel.secondsAgo, sec);
  const min = Math.floor(sec / 60);
  if (min < 60) return interpolatePlural(rel.minutesAgo, min);
  const hr = Math.floor(min / 60);
  if (hr < 24) return interpolatePlural(rel.hoursAgo, hr);
  return interpolatePlural(rel.daysAgo, Math.floor(hr / 24));
};

function isStructuredMessageType(type: string | undefined): type is SwarmStructuredMessageType {
  return type === 'question' || type === 'merge_ready' || type === 'handoff';
}

const structuredBadgeStyle: Record<SwarmStructuredMessageType, string> = {
  question: 'bg-amber-500/20 text-badge-warning',
  merge_ready: 'bg-emerald-500/20 text-badge-success',
  handoff: 'bg-sky-500/20 text-badge-info',
};

// 条目图标：优先按 SharedContext 变更类型或结构化消息类型，回落到事件类型
const DiscussionIcon: React.FC<{ entry: SwarmTimelineEvent }> = ({ entry }) => {
  const cls = 'w-3 h-3 shrink-0';
  switch (entry.contextKind) {
    case 'finding':
      return <Lightbulb className={`${cls} text-badge-warning`} />;
    case 'decision':
      return <GitBranch className={`${cls} text-badge-accent`} />;
    case 'result':
      return <CheckCircle className={`${cls} text-badge-success`} />;
    case 'status':
      return <Activity className={`${cls} text-badge-info`} />;
    default:
      break;
  }
  if (entry.messageType === 'question') return <HelpCircle className={`${cls} text-badge-warning`} />;
  if (entry.messageType === 'merge_ready') return <GitMerge className={`${cls} text-badge-success`} />;
  if (entry.messageType === 'handoff') return <ArrowRightLeft className={`${cls} text-badge-info`} />;
  if (entry.type === 'swarm:user:message') return <UserCog className={`${cls} text-badge-info`} />;
  if (entry.type === 'swarm:agent:message') return <Send className={`${cls} text-badge-info`} />;
  return <MessagesSquare className={`${cls} text-zinc-400`} />;
};

const discussionToneText: Record<SwarmTimelineEvent['tone'], string> = {
  neutral: 'text-zinc-300',
  success: 'text-badge-success',
  warning: 'text-badge-warning',
  error: 'text-badge-danger',
};

const DiscussionEntry: React.FC<{ entry: SwarmTimelineEvent }> = ({ entry }) => {
  const { t, language = defaultLanguage } = useI18n();
  const { title, summary } = formatTimelineEntry(entry, language);
  const structuredType = isStructuredMessageType(entry.messageType) ? entry.messageType : null;
  const structuredBadge = structuredType
    ? t.expert.memberBar.discussion.messageBadges[structuredType]
    : null;
  return (
    <div
      data-testid="discussion-entry"
      data-context-kind={entry.contextKind ?? ''}
      data-message-type={entry.messageType ?? ''}
      data-highlight={entry.highlight ? 'true' : 'false'}
      className={`mx-2 my-1 rounded-md border px-2 py-1 ${
        entry.highlight
          ? 'border-badge-accent/40 bg-violet-500/10 ring-1 ring-violet-500/20'
          : 'border-zinc-700/50 bg-zinc-800/40'
      }`}
    >
      <div className="flex items-center gap-1.5">
        <DiscussionIcon entry={entry} />
        <span className={`text-[11px] font-medium truncate flex-1 ${discussionToneText[entry.tone]}`}>
          {title}
        </span>
        {structuredType && structuredBadge && (
          <span
            data-testid="discussion-message-badge"
            data-message-type={structuredType}
            className={`text-[9px] px-1 py-0.5 rounded font-semibold whitespace-nowrap ${structuredBadgeStyle[structuredType]}`}
          >
            {structuredBadge}
          </span>
        )}
        {entry.highlight && !structuredBadge && (
          <span className="text-[9px] px-1 py-0.5 rounded bg-violet-500/20 text-badge-accent font-semibold whitespace-nowrap">
            {t.expert.memberBar.discussion.decisionBadge}
          </span>
        )}
        <span className="text-[10px] text-zinc-600 whitespace-nowrap">
          {formatRelativeTime(entry.timestamp, undefined, language)}
        </span>
      </div>
      {summary && (
        <div className="mt-0.5 pl-[18px] text-[10px] text-zinc-400 line-clamp-2 whitespace-pre-wrap break-words">
          {summary}
        </div>
      )}
    </div>
  );
};

interface DiscussionStreamProps {
  /** 折叠态预览的条数（默认 3，让讨论流运行时一直可见） */
  previewCount?: number;
}

export function DiscussionStream({ previewCount = 3 }: DiscussionStreamProps) {
  const { language = defaultLanguage } = useI18n();
  const copy = swarmTimelineCopy[language] ?? swarmTimelineCopy[defaultLanguage];
  const eventLog = useSwarmStore((s) => s.eventLog ?? []);
  const [expanded, setExpanded] = useState(false);

  if (eventLog.length === 0) return null;

  // eventLog 已按时间正序累积；折叠态取最近 previewCount 条
  const visible = expanded ? eventLog : eventLog.slice(-previewCount);

  return (
    <div className="border-t border-zinc-700/40" data-testid="discussion-stream">
      <button
        type="button"
        data-testid="discussion-stream-toggle"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center gap-1.5 px-3 py-1.5 hover:bg-zinc-800/40 transition-colors"
        title={expanded ? copy.collapseDiscussion : copy.expandDiscussion}
      >
        <MessagesSquare size={12} className="text-badge-info" />
        <span className="text-[11px] text-zinc-400">{copy.discussionTitle}</span>
        <span className="text-[10px] text-zinc-600">({eventLog.length})</span>
        <span className="ml-auto text-zinc-500">
          {expanded ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
        </span>
      </button>
      <div className={expanded ? 'max-h-56 overflow-y-auto pb-1' : 'pb-1'}>
        {visible.map((entry) => (
          <DiscussionEntry key={entry.id} entry={entry} />
        ))}
      </div>
    </div>
  );
}

export default DiscussionStream;
