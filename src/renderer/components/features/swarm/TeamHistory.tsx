import React, { useLayoutEffect, useRef, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import type { TeamPost } from '@shared/contract/teamRecord';
import { useI18n } from '../../../hooks/useI18n';
import type { useTeamRecord } from '../../../hooks/useTeamRecord';
import { interpolate } from '../../../i18n/interpolate';
import {
  initialReading,
  type TeamLogCategory,
  useTeamReadingStore,
} from '../../../stores/teamReadingStore';
import { formatDateTime } from '../../../utils/formatDateTime';
import type { teamProgress } from '../../../utils/teamProgress';
import { Badge } from '../../primitives/Badge';
import { Button } from '../../primitives/Button';
import { Select } from '../../primitives/Select';
import { Input } from '../../primitives/Input';

type Progress = ReturnType<typeof teamProgress>;
type RecordView = NonNullable<ReturnType<typeof useTeamRecord>>;

function postCategory(kind: TeamPost['kind']): Exclude<TeamLogCategory, 'all'> {
  return kind === 'submit' || kind === 'accept' || kind === 'return' ? 'deliver' : 'dispatch';
}

function kindBadgeTone(kind: TeamPost['kind']): string {
  switch (kind) {
    case 'submit':
    case 'accept':
      return 'border-badge-success bg-badge-success text-badge-success';
    case 'return':
      return 'border-badge-warning bg-badge-warning text-badge-warning';
    case 'block':
      return 'border-badge-danger bg-badge-danger text-badge-danger';
    case 'assign':
      return 'border-badge-info bg-badge-info text-badge-info';
    case 'revise':
    case 'cancel':
      return 'border-zinc-700 bg-zinc-800/70 text-zinc-400';
  }
}

export function TeamHistory({ record, progress }: { record: RecordView; progress: Progress }) {
  const { t, language } = useI18n();
  const c = t.expert.teamRecord;
  const { posts, key } = record;
  const { all, names, displayNames, titles, ratio } = progress;
  const position = useTeamReadingStore(s => s.positions[key]) ?? initialReading;
  const save = useTeamReadingStore(s => s.save);
  const list = useRef<HTMLOListElement>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const target = position.target;
  const { member, sender, recipient, task, search, following, seen, top, back } = position;
  const category: TeamLogCategory = position.category ?? 'all';
  const latest = posts.at(-1)?.seq ?? 0;
  const advancedCount = [member, sender, recipient, task].filter(Boolean).length;
  const filtered = Boolean(member || sender || recipient || task || search || category !== 'all');
  const update = (patch: Partial<typeof position>) => save(key, { ...position, category, ...patch });
  const jump = (seq: number) => {
    useTeamReadingStore.getState().jump(key, seq, list.current?.scrollTop);
  };

  const memberLabel = (id: string) => displayNames.get(id) ?? names.get(id) ?? c.member;

  const humanizePost = (post: TeamPost): string => {
    const senderLabel = post.memberId ? memberLabel(post.memberId) : c.host;
    const targetsLabel = post.audience.map(memberLabel).join(', ');
    const taskLabel = titles.get(post.taskId) ?? c.task;
    switch (post.kind) {
      case 'revise':
        return interpolate(c.events.revise, { sender: senderLabel, targets: targetsLabel || c.member });
      case 'assign':
        if (post.assignment) return interpolate(c.events.reassign, {
          sender: senderLabel, targets: targetsLabel || c.member, assignment: post.assignment,
        });
        return targetsLabel
          ? interpolate(c.events.assign, { sender: senderLabel, targets: targetsLabel, task: taskLabel })
          : interpolate(c.events.assignHost, { sender: senderLabel, task: taskLabel });
      case 'submit':
        return targetsLabel
          ? interpolate(c.events.submitTo, { sender: senderLabel, targets: targetsLabel, task: taskLabel })
          : interpolate(c.events.submit, { sender: senderLabel, task: taskLabel });
      case 'return':
        return interpolate(c.events.return, {
          sender: senderLabel,
          targets: targetsLabel || c.member,
          task: taskLabel,
        });
      case 'accept':
        return interpolate(c.events.accept, { sender: senderLabel, task: taskLabel });
      case 'block':
        return targetsLabel
          ? interpolate(c.events.block, { targets: targetsLabel, task: taskLabel })
          : interpolate(c.events.blockHost, { task: taskLabel });
      case 'cancel':
        return targetsLabel
          ? interpolate(c.events.cancel, { targets: targetsLabel, task: taskLabel })
          : interpolate(c.events.cancelHost, { task: taskLabel });
    }
  };

  const searchableText = (post: TeamPost): string => [
    humanizePost(post),
    c.kinds[post.kind],
    titles.get(post.taskId),
    post.memberId ? names.get(post.memberId) : c.host,
    ...post.audience.map(id => names.get(id) ?? ''),
  ].filter(Boolean).join(' ').toLocaleLowerCase();

  const mine = all.filter(item => !member || item.owner === member);
  const query = search.trim().toLocaleLowerCase();

  // Compute category counts under current non-category filters so chips always reflect real totals.
  const baseMatched = posts.filter(p => (!member || p.memberId === member || p.audience.includes(member)
    || mine.some(item => item.id === p.taskId))
    && (!sender || (p.memberId ?? 'host') === sender)
    && (!recipient || p.audience.includes(recipient))
    && (!task || p.taskId === task)
    && (!query || searchableText(p).includes(query)));

  const deliverCount = baseMatched.filter(p => postCategory(p.kind) === 'deliver').length;
  const dispatchCount = baseMatched.length - deliverCount;

  const visible = category === 'all'
    ? baseMatched
    : baseMatched.filter(p => postCategory(p.kind) === category);

  const unread = visible.find(p => p.seq > seen);
  const byId = new Map(posts.map(p => [p.postId, p]));

  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    if (target !== undefined) {
      const item = node.querySelector<HTMLElement>(`[data-seq="${target}"]`);
      if (item) {
        item.focus();
        node.scrollTop = item.offsetTop;
        update({ top: node.scrollTop, target: undefined });
      }
    } else if (following) {
      node.scrollTop = node.scrollHeight;
      const nextSeen = filtered ? seen : Math.max(seen, latest);
      if (top !== node.scrollTop || nextSeen !== seen) update({ seen: nextSeen, top: node.scrollTop });
    } else {
      node.scrollTop = top;
    }
  }, [position, posts]);

  const memberOptions = new Map<string, string>();
  for (const [id, fallback] of names) {
    memberOptions.set(id, displayNames.get(id) ?? fallback);
  }
  for (const [id, label] of displayNames) {
    if (!memberOptions.has(id)) memberOptions.set(id, label);
  }

  const select = (field: 'member' | 'task' | 'sender' | 'recipient', options: Map<string, string>) => (
    <Select
      aria-label={c[field]}
      selectSize="sm"
      value={position[field]}
      className="min-w-0"
      options={[{ value: '', label: c[field] }, ...Array.from(options, ([value, label]) => ({ value, label }))]}
      onChange={e => update({ [field]: e.target.value, top: 0 })}
    />
  );

  const chips: Array<{ id: TeamLogCategory; label: string; count: number }> = [
    { id: 'all', label: c.filterAll, count: baseMatched.length },
    { id: 'deliver', label: c.filterDeliver, count: deliverCount },
    { id: 'dispatch', label: c.filterDispatch, count: dispatchCount },
  ];

  const showAdvanced = advancedOpen || advancedCount > 0;

  return (
    <section aria-label={c.title} className="space-y-2 text-xs text-zinc-300 [overflow-wrap:anywhere]">
      {/* Single-line search input */}
      <Input
        inputSize="sm"
        type="search"
        aria-label={c.search}
        placeholder={c.searchPlaceholder}
        value={search}
        onChange={e => update({ search: e.target.value, top: 0 })}
      />

      {/* Compact category filter chips + collapsible advanced filters trigger */}
      <div className="flex flex-wrap items-center gap-1">
        {chips.map(chip => {
          const active = category === chip.id;
          return (
            <button /* ds-allow:button: 日志分类筛选芯片是紧凑胶囊按钮，Button primitive 无此形态 */
              key={chip.id}
              type="button"
              data-testid={`team-history-chip-${chip.id}`}
              aria-pressed={active}
              onClick={() => update({ category: chip.id, top: 0 })}
              className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                active
                  ? 'border-zinc-500 bg-zinc-200 text-zinc-900'
                  : 'border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
              }`}
            >
              {chip.label} ({chip.count})
            </button>
          );
        })}
        <button /* ds-allow:button: 高级筛选折叠按钮与分类芯片同档 */
          type="button"
          data-testid="team-history-advanced-toggle"
          aria-expanded={showAdvanced}
          onClick={() => setAdvancedOpen(open => !open)}
          className={`ml-auto inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
            showAdvanced
              ? 'border-zinc-600 bg-zinc-800 text-zinc-100'
              : 'border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
          }`}
        >
          <SlidersHorizontal className="h-3 w-3" aria-hidden />
          {c.advancedFilters}
          {advancedCount > 0 && <span>({advancedCount})</span>}
        </button>
      </div>

      {/* Collapsible power filters (member / sender / recipient / task) */}
      {showAdvanced && (
        <div data-testid="team-history-advanced-filters" className="grid grid-cols-2 gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/50 p-2">
          {select('member', memberOptions)}
          {select('task', titles)}
          {select('sender', new Map([['host', c.host], ...memberOptions]))}
          {select('recipient', memberOptions)}
        </div>
      )}

      {/* Scoped member progress summary when filtered by member */}
      {member && (
        <div data-testid="team-history-member-scope" className="truncate rounded-md bg-zinc-900/70 px-2 py-1 text-[11px] font-medium text-zinc-200">
          {memberLabel(member)} · {ratio(mine)}
        </div>
      )}

      {/* Following / Clear / Back controls */}
      <div className="flex flex-wrap items-center gap-1">
        <Button
          size="sm"
          variant="ghost"
          aria-pressed={following}
          onClick={() => update({ following: !following, top: list.current?.scrollTop ?? top })}
        >
          {following ? c.follow : c.paused}
        </Button>
        {filtered && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => save(key, { ...initialReading, seen, following, top })}
          >
            {c.clear}
          </Button>
        )}
        {back && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              // A return is navigation, not consent to consume posts received while away.
              save(key, { ...back, following: back.following && latest <= back.seen });
              list.current?.focus();
            }}
          >
            {c.back}
          </Button>
        )}
      </div>

      {!visible.length && !record.incomplete && (
        <p className="py-3 text-center text-[11px] text-zinc-500">
          {posts.length ? c.noMatch : c.empty}
        </p>
      )}

      <ol
        ref={list}
        tabIndex={0}
        aria-label={c.title}
        className="relative max-h-80 space-y-1.5 overflow-y-auto rounded-lg bg-zinc-950/40 p-1.5"
        onScroll={event => {
          const node = event.currentTarget;
          if (node.scrollHeight - node.clientHeight - node.scrollTop > 2 || !following) {
            update({ following: false, top: node.scrollTop });
          }
        }}
      >
        {visible.map(post => (
          <li
            key={post.seq}
            data-seq={post.seq}
            tabIndex={-1}
            className="rounded-md border border-zinc-800/80 bg-zinc-900/60 p-2 leading-5 focus:outline-none focus:ring-1 focus:ring-inset focus:ring-zinc-500"
          >
            {!following && post === unread && (
              <strong className="mb-1 block text-[11px] text-badge-accent">{c.unread}</strong>
            )}
            <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
              <span className="min-w-0 truncate">
                #{post.seq} ·{' '}
                <time dateTime={new Date(post.recordedAt).toISOString()}>
                  {formatDateTime(post.recordedAt, language)}
                </time>
              </span>
              <Badge className={`text-[10px] leading-none ${kindBadgeTone(post.kind)}`}>
                {c.kinds[post.kind]}
              </Badge>
            </div>
            <div className="text-xs leading-snug text-zinc-200">{humanizePost(post)}</div>
            {post.originalPostIds.length > 0 && (
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {post.originalPostIds.map(id => {
                  const original = byId.get(id);
                  return original ? (
                    <Button key={id} variant="ghost" size="sm" onClick={() => jump(original.seq)}>
                      {c.original} {original.seq}
                    </Button>
                  ) : (
                    <span key={id} className="text-[11px] text-badge-warning">{c.missing}</span>
                  );
                })}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
