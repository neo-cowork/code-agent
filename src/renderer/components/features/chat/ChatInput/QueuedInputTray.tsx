import { CloudBudgetNotice } from '../CloudBudgetNotice';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, GitBranch } from 'lucide-react';
import type { QueuedInput, RetractQueuedInputResult } from '@shared/contract/queuedInput';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import { stripAppshotBlocks } from '@shared/contract/appshot';
import { useSessionStore } from '../../../../stores/sessionStore';
import { useCloudQueueStore } from '../../../../stores/cloudQueueStore';
import { useCloudQueueEtaTime } from '../../../../hooks/useCloudQueueEtaTime';
import { toast } from '../../../../hooks/useToast';
import { useI18n } from '../../../../hooks/useI18n';
import ipcService from '../../../../services/ipcService';
import { subscribeToViewEnqueue } from '../../../../services/queuedInputClient';
import { getAttachmentDisplayName } from './attachmentDisplayName';

interface QueuedInputTrayProps {
  sessionId: string | null;
  revision: number;
  editingId: string | null;
  onEditingStatus?: (status: QueuedInput['status']) => void;
  onEditingGone?: (reason: 'withdrawn' | 'gone') => void;
  onEdit: (input: QueuedInput) => void;
}

function activeItems(items: QueuedInput[]): QueuedInput[] {
  return items.filter((item) => item.status === 'queued' || item.status === 'failed');
}

export function QueuedInputTray({
  sessionId,
  revision,
  editingId,
  onEditingStatus,
  onEditingGone,
  onEdit,
}: QueuedInputTrayProps) {
  const { t } = useI18n();
  const offlineRestored = useSessionStore(state => state.offlineRestoredSessionId === sessionId);
  const workspace = useSessionStore(state => state.sessions?.find(session => session.id === sessionId)?.workingDirectory);
  const queueEntry = useCloudQueueStore(state => sessionId ? state.entries.get(sessionId) : undefined);
  const queueEta = useCloudQueueEtaTime(queueEntry?.estimatedStartAt);
  const copy = t.waitingInputTray;
  const [items, setItems] = useState<QueuedInput[]>([]);
  const [collapsed, setCollapsed] = useState(false);

  // A list request can finish after a withdrawal, a new edit or a session switch.
  const edit = useRef({ sessionId, editingId, onEditingGone, onEditingStatus });
  const withdrawing = useRef<string | null>(null);
  const listRevision = useRef(0);
  useLayoutEffect(() => {
    const sameSession = sessionId === edit.current.sessionId;
    edit.current = { sessionId, editingId: sameSession ? editingId : null, onEditingGone, onEditingStatus };
  }, [sessionId, editingId, onEditingGone, onEditingStatus]);
  useLayoutEffect(() => () => { listRevision.current++; }, [sessionId]);

  const refresh = useCallback(async () => {
    if (sessionId !== edit.current.sessionId) return;
    if (!sessionId || offlineRestored) {
      setItems([]);
      return;
    }
    const request = ++listRevision.current;
    const listed = await ipcService.invokeDomain<QueuedInput[]>(
      IPC_DOMAINS.QUEUED_INPUT,
      'list',
      { sessionId },
    );
    if (request !== listRevision.current) return;
    setItems(activeItems(listed));
    const current = edit.current;
    if (!current.editingId) return;
    // Sending leaves the visible count, but the host can still return the same row.
    const row = listed.find(item => item.id === current.editingId);
    if (row) current.onEditingStatus?.(row.status);
    if (current.editingId === withdrawing.current) return;
    if (!row || row.status === 'consumed' || row.status === 'retracted') {
      current.editingId = null;
      current.onEditingGone?.(row?.status === 'retracted' ? 'withdrawn' : 'gone');
    }
  }, [sessionId, offlineRestored]);

  useEffect(() => {
    void refresh();
  }, [refresh, revision]);

  useEffect(() => {
    const unsubscribe = ipcService.on(IPC_CHANNELS.QUEUED_INPUT_SETTLED, (settled) => {
      const current = edit.current;
      if (settled.sessionId !== sessionId || current.sessionId !== sessionId) return;
      if (settled.id === current.editingId && (settled.status === 'sending' || settled.status === 'queued')) {
        current.onEditingStatus?.(settled.status);
      }
      void refresh();
    });
    const unsubscribeViewEnqueue = subscribeToViewEnqueue((enqueuedSessionId) => {
      if (enqueuedSessionId === sessionId) void refresh();
    });
    return () => {
      unsubscribe?.();
      unsubscribeViewEnqueue();
    };
  }, [refresh, sessionId]);

  const runAction = useCallback(async (action: 'retract' | 'sendNow', id: string) => {
    if (action === 'retract' && id === edit.current.editingId) {
      // Leave the edit attached until the host confirms. A concurrent list can
      // omit this row before we know whether withdrawal or dispatch won.
      if (withdrawing.current === id) return;
      withdrawing.current = id;
      try {
        const { retracted } = await ipcService.invokeDomain<RetractQueuedInputResult>(
          IPC_DOMAINS.QUEUED_INPUT, 'retract', { id },
        );
        if (edit.current.editingId !== id) return;
        if (!retracted) return; // The refresh below distinguishes sending from consumed.
        edit.current.editingId = null;
        edit.current.onEditingGone?.('withdrawn');
        setItems(current => current.filter(item => item.id !== id));
      } catch {
        if (edit.current.editingId === id) toast.error(copy.editFailed);
      } finally {
        if (withdrawing.current === id) withdrawing.current = null;
        await refresh();
      }
      return;
    }
    listRevision.current++;
    setItems((current) => current.filter((item) => item.id !== id));
    try {
      await ipcService.invokeDomain(IPC_DOMAINS.QUEUED_INPUT, action, { id });
    } finally {
      await refresh();
    }
  }, [copy.editFailed, refresh]);

  const marker = queueEntry?.budgetBlock ? <CloudBudgetNotice block={queueEntry.budgetBlock} /> : queueEntry && (
    <div role="status" className="px-3 py-2 text-xs text-text-secondary" data-testid="cloud-queue-position">
      {(queueEta ? copy.cloudQueueWithEta.replace('{time}', queueEta) : copy.cloudQueue)
        .replace('{n}', String(queueEntry.position))}
    </div>
  );
  if (items.length === 0) return marker ?? null;

  return (
    <section
      className="mb-2 overflow-hidden rounded-xl border border-border-default bg-surface-subtle"
      data-testid="queued-input-tray"
      // 挂在收起也不卸载的根上：批注弹窗靠它判断输入框是否正在编辑排队消息。
      data-editing={editingId ? 'true' : undefined}
    >
      {marker}
      <button /* ds-allow:button: 队列条标题整行都是收起热区，Button primitive 的居中按钮形态不适配 */
        type="button"
        className="flex w-full items-center justify-between px-3 py-2 text-left text-xs text-text-secondary hover:text-text-primary"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed((value) => !value)}
      >
        <span>{copy.title.replace('{count}', String(items.length))}</span>
        {collapsed
          ? <ChevronDown className="h-3.5 w-3.5" aria-label={copy.expand} />
          : <ChevronUp className="h-3.5 w-3.5" aria-label={copy.collapse} />}
      </button>
      {!collapsed && (
        <div className="border-t border-zinc-800/80">
          {items.map((item) => {
            const source = item.envelope.context?.mcpAppSource;
            const content = stripAppshotBlocks(item.envelope.content);
            const rawPreview = item.origin === 'delegation' && workspace && workspace.length > 1
              ? content.replaceAll(workspace + '/', './').replaceAll(workspace + '\\', '.\\')
              : content;
            const attachments = item.envelope.attachments ?? [];
            const preview = rawPreview.trim().length > 0
              ? rawPreview
              : attachments.length > 0
                ? (() => {
                  const firstName = getAttachmentDisplayName(attachments[0].name);
                  return attachments.length > 1
                    ? copy.attachmentPreviewMore
                        .replace('{name}', () => firstName)
                        .replace('{count}', String(attachments.length - 1))
                    : firstName;
                })()
                : rawPreview;
            const denial = item.pausedReason === 'CLOUD_BUDGET_REACHED' ? copy.cloudLimit
              : item.pausedReason === 'CLOUD_USAGE_UNAVAILABLE' ? copy.cloudMeter : undefined;
            const paused = item.pausedReason !== null || item.status === 'failed';
            return (
              <div
                key={item.id}
                className="group flex min-h-9 items-center gap-2 border-b border-zinc-800/60 px-2.5 last:border-b-0"
                data-testid={`queued-input-row-${item.id}`}
              >
                {paused && (
                  <span
                    className="shrink-0 text-[11px] text-mark-warning"
                    title={copy.failed}
                    aria-label={copy.failed}
                  >
                    ⚠
                  </span>
                )}
                {editingId === item.id && (
                  <span className="shrink-0 text-[10px] text-text-tertiary">
                    {copy.editing}
                  </span>
                )}
                <span className="min-w-0 flex-1 truncate text-xs text-text-primary">
                  {source && (
                    <span className="block truncate text-[11px] text-text-secondary">
                      {t.mcpAppView.messageSource.replace('{name}', () => source)}
                    </span>
                  )}
                  {denial && <span className="mr-2 text-badge-warning">{denial}</span>}
                  {preview}
                </span>
                <div
                  className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                  data-testid={`queued-input-actions-${item.id}`}
                >
                  {paused ? (
                    <>
                      <button /* ds-allow:button: 行内文字动作需保持 11px 紧凑密度，Button primitive 最小尺寸会挤掉正文 */ type="button" className="rounded px-1.5 py-1 text-[11px] text-mark-warning hover:opacity-80" onClick={() => { void runAction('sendNow', item.id); }}>
                        {copy.retry}
                      </button>
                      <button /* ds-allow:button: paused 行内删除与重试同密度排列 */ type="button" className="rounded px-1.5 py-1 text-[11px] text-text-secondary hover:text-text-primary" onClick={() => { void runAction('retract', item.id); }}>
                        {copy.delete}
                      </button>
                    </>
                  ) : (
                    <>
                      <button /* ds-allow:button: 改道是队列条紧凑图标动作，Button primitive 最小尺寸会挤掉正文 */
                        type="button"
                        className="rounded p-1 text-accent-accessible hover:text-accent-accessible/80"
                        title={copy.redirectNow}
                        aria-label={copy.redirectNow}
                        data-testid={`queued-input-redirect-${item.id}`}
                        onClick={() => { void runAction('sendNow', item.id); }}
                      >
                        <GitBranch className="h-3.5 w-3.5" aria-hidden />
                      </button>
                      {/* 委托来源行不可编辑（INV-5）：改内容就另发一条普通用户消息。 */}
                      {item.origin !== 'delegation' && (
                        <button /* ds-allow:button: 普通行内编辑与其他文字动作同密度排列 */ type="button" className="rounded px-1.5 py-1 text-[11px] text-text-secondary hover:text-text-primary" onClick={() => onEdit(item)}>
                          {copy.edit}
                        </button>
                      )}
                      <button /* ds-allow:button: 普通行内撤回与其他文字动作同密度排列 */ type="button" className="rounded px-1.5 py-1 text-[11px] text-text-secondary hover:text-text-primary" onClick={() => { void runAction('retract', item.id); }}>
                        {copy.retract}
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
