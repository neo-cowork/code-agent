import React, { useLayoutEffect, useRef } from 'react';
import type { TeamPost } from '@shared/contract/teamRecord';
import { useI18n } from '../../../hooks/useI18n';
import type { useTeamRecord } from '../../../hooks/useTeamRecord';
import { initialReading, useTeamReadingStore } from '../../../stores/teamReadingStore';
import { useMemberViewStore } from '../../../stores/memberViewStore';
import { formatDateTime } from '../../../utils/formatDateTime';
import type { teamProgress } from '../../../utils/teamProgress';
import { IPC_DOMAINS } from '@shared/ipc';
import type { LibraryItem } from '@shared/contract/library';
import { divisionCopy } from '@shared/i18n/taskDivision';
import ipcService from '../../../services/ipcService';
import { useAppStore } from '../../../stores/appStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { toast } from '../../../hooks/useToast';
import { Button } from '../../primitives/Button';
import { Select } from '../../primitives/Select';
import { Input } from '../../primitives/Input';

type Progress = ReturnType<typeof teamProgress>;
type RecordView = NonNullable<ReturnType<typeof useTeamRecord>>;

export function TeamHistory({ record, progress }: { record: RecordView; progress: Progress }) {
  const { t, language } = useI18n();
  const c = t.expert.teamRecord;
  const { posts, key } = record;
  const { all, names, titles, activity, ratio } = progress;
  const position = useTeamReadingStore(s => s.positions[key]) ?? initialReading;
  const save = useTeamReadingStore(s => s.save);
  const list = useRef<HTMLOListElement>(null);
  const target = position.target;
  const { member, sender, recipient, task, search, following, seen, top, back } = position;
  const brief = record.progress.brief;
  const briefTitle = brief && titles.get(brief.taskId);
  const openBrief = async () => {
    const sessionId = useSessionStore.getState().currentSessionId;
    if (!brief || !sessionId) return;
    try {
      const item = await ipcService.invokeDomain<LibraryItem>(IPC_DOMAINS.LIBRARY, 'get', { itemId: brief.itemId });
      if (sessionId !== useSessionStore.getState().currentSessionId) return;
      if (item.kind !== 'artifact' || item.id !== brief.itemId) throw new Error();
      useAppStore.getState().openPreview(item.pathOrUri);
    } catch { toast.error(t.library.previewUnavailable); }
  };
  const latest = posts.at(-1)?.seq ?? 0;
  const filtered = Boolean(member || sender || recipient || task || search);
  const update = (patch: Partial<typeof position>) => save(key, { ...position, ...patch });
  const jump = (seq: number) => {
    useTeamReadingStore.getState().jump(key, seq, list.current?.scrollTop);
  };
  const describe = (post: TeamPost) => [
    titles.get(post.taskId), c.kinds[post.kind],
    post.memberId ? names.get(post.memberId) ?? c.member : c.host,
    post.audience.length ? '→ ' + post.audience.map(id => names.get(id) ?? c.member).join(', ') : '',
  ].filter(Boolean).join(' · ');
  const mine = all.filter(item => !member || item.owner === member);
  const visible = posts.filter(p => (!member || p.memberId === member || p.audience.includes(member)
    || mine.some(item => item.id === p.taskId))
    && (!sender || (p.memberId ?? 'host') === sender)
    && (!recipient || p.audience.includes(recipient))
    && (!task || p.taskId === task)
    && describe(p).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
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
  const select = (field: 'member' | 'task' | 'sender' | 'recipient', options: Map<string, string>) => (
    <Select aria-label={c[field]} selectSize="sm" value={position[field]} className="min-w-0"
      options={[{ value: '', label: c[field] }, ...Array.from(options, ([value, label]) => ({ value, label }))]}
      onChange={e => update({ [field]: e.target.value, top: 0 })} />
  );
  const streams = Array.from(new Set(mine.map(item => item.stream)));
  return (
    <section aria-label={c.title} className="mb-3 space-y-2 text-xs text-zinc-300 [overflow-wrap:anywhere]">
      <div role="status" className="font-medium leading-5 text-zinc-100">
        {member && <div>{names.get(member)} · {ratio(mine)}</div>}
        {c.global} {progress.summary}
      </div>
      {briefTitle && <Button size="sm" variant="secondary" onClick={() => void openBrief()}>
        {briefTitle} · {divisionCopy[language].open}
      </Button>}
      {(record.failed || record.incomplete) && <div role="alert" className="text-badge-warning">
        {record.failed ? c.failed : c.missing}
        <Button size="sm" variant="ghost" onClick={record.retry}>{c.retry}</Button>
      </div>}
      {progress.members.filter(row => row.hold).map(row => (
        <Button key={row.key} size="sm" variant="secondary" onClick={() => {
          useMemberViewStore.getState().revealApproval(row.key);
        }}>{c.approval} · {names.get(row.key)}</Button>
      ))}
      {all.flatMap(({ returns, title }) => returns.map(post => (
        <Button key={post.postId} size="sm" variant="secondary" className="text-badge-warning" onClick={() => jump(post.seq)}>
          {c.kinds.return} · {title} · {post.seq}
        </Button>
      )))}
      {select('member', names)}
      <details className="rounded-lg bg-zinc-900/60 p-2">
        <summary className="cursor-pointer">{c.progress} · {ratio(mine)}</summary>
        {streams.map((stream, index) => <div key={stream ?? ''} className="mt-2 space-y-1">
          {streams.length > 1 && stream && <h4>{c.stream} {index + 1}</h4>}
          {mine.filter(item => item.stream === stream).map(item => (
            <div key={item.id}>
              {item.title} · {item.owner && names.get(item.owner)} · {item.submission && !item.done && !item.returns.length
                ? c.review : item.latest ? c.kinds[item.latest.kind] : item.owner && activity.get(item.owner)}
            </div>
          ))}
        </div>)}
      </details>
      <h3 className="font-medium">{c.title}</h3>
      <div className="grid grid-cols-2 gap-1">
        {select('sender', new Map([['host', c.host], ...names]))}
        {select('recipient', names)}
        {select('task', titles)}
        <Input inputSize="sm" type="search" aria-label={c.search} placeholder={c.search} value={search}
          onChange={e => update({ search: e.target.value, top: 0 })} />
      </div>
      <div className="flex flex-wrap items-center">
        <Button size="sm" variant="ghost" aria-pressed={following}
          onClick={() => update({ following: !following, top: list.current?.scrollTop ?? top })}>
          {following ? c.follow : c.paused}
        </Button>
        {filtered && <Button size="sm" variant="ghost" onClick={() => save(key, { ...initialReading, seen, following, top })}>{c.clear}</Button>}
        {back && <Button size="sm" variant="secondary" onClick={() => {
          // A return is navigation, not consent to consume posts received while away.
          save(key, { ...back, following: back.following && latest <= back.seen });
          list.current?.focus();
        }}>{c.back}</Button>}
      </div>
      {!visible.length && !record.incomplete && <p>{posts.length ? c.noMatch : c.empty}</p>}
      <ol ref={list} tabIndex={0} aria-label={c.title} className="relative max-h-56 overflow-y-auto rounded-lg bg-zinc-950/40"
        onScroll={event => {
          const node = event.currentTarget;
          if (node.scrollHeight - node.clientHeight - node.scrollTop > 2 || !following) {
            update({ following: false, top: node.scrollTop });
          }
        }}>
        {visible.map(post => (
          <li key={post.seq} data-seq={post.seq} tabIndex={-1} className="border-b border-zinc-800 p-2 leading-5 focus:ring-1 focus:ring-inset">
            {!following && post === unread && <strong className="block text-badge-accent">{c.unread}</strong>}
            <div className="text-zinc-400">{post.seq} · <time dateTime={new Date(post.recordedAt).toISOString()}>
              {formatDateTime(post.recordedAt, language)}
            </time></div>
            {describe(post)}
            {post.originalPostIds.map(id => {
              const original = byId.get(id);
              return original ? <Button key={id} variant="ghost" size="sm" onClick={() => jump(original.seq)}>
                {c.original} {original.seq}
              </Button> : <span key={id}>{c.missing}</span>;
            })}
          </li>
        ))}
      </ol>
    </section>
  );
}
