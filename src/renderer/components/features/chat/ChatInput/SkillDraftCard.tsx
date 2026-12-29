// ============================================================================
// SkillDraftCard - Skill 草稿确认卡片（GAP-005 半自动蒸馏）
// 经验沉淀管线在 session 结束时蒸馏出 skill 草稿后，在输入框上方弹确认。
// 草稿严禁自动入库：只有用户点"采纳"才会移入 skills 目录。
// ============================================================================

import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useComposerNoticeStore } from '../../../../stores/composerNoticeStore';
import { FlaskConical, Check, X } from 'lucide-react';
import { toolUserLabel } from '@shared/utils/toolUserLabel';
import { SKILL_CHANNELS } from '@shared/ipc';
import { SKILL_DRAFT_NAME_CONFLICT } from '@shared/skillDraftConflict';
import { DemoDraftEditor } from '../../../workbench/DemoDraftEditor';
import { desktopCopy } from '../../../../i18n/desktopDemo';
import { demoCopy } from '../../../../i18n/demoDraft';
import { Button } from '../../../primitives/Button';
import { useSessionStore } from '../../../../stores/sessionStore';
import ipcService from '../../../../services/ipcService';
import { toast } from '../../../../hooks/useToast';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolatePlural } from '../../../../i18n/interpolate';
import type { Translations } from '../../../../i18n/zh';
import type { SkillDraftOrigin } from '../../../../../shared/contract/agent';
import { splitSkillDraftDescription } from '../../../../../shared/skillDraftTitle';

const MarkdownCore = lazy(() => import('../MessageBubble/MarkdownCore'));

interface SkillDraftSummary {
  id: string;
  name: string;
  /** 入队时由描述首分句生成的可读标题；旧草稿缺省或等于 name（队列回退值）时按描述兜底 */
  displayName?: string;
  description: string;
  toolSequence: string[];
  occurrences: number;
  /** 来源：缺省按经验蒸馏处理（兼容旧事件） */
  origin?: SkillDraftOrigin;
  nameConflict?: boolean;
  backupRevision?: string;
}

function isDesktopDraft(draft: SkillDraftSummary) {
  return draft.origin === 'demonstration' && draft.name?.startsWith('desktop-steps-');
}

/** 来源徽标文案 + 配色（区分 telemetry 经验蒸馏 vs LLM 自沉淀） */
function originBadge(t: Translations, origin?: SkillDraftOrigin): { label: string; className: string } {
  if (origin === 'user-described') {
    return { label: t.skillDraft.originUser, className: 'bg-sky-500/20 text-badge-info' };
  }
  return origin === 'llm-review'
    ? { label: t.skillDraft.originLlm, className: 'bg-violet-500/20 text-badge-accent' }
    : { label: t.skillDraft.originTelemetry, className: 'bg-sky-500/20 text-badge-info' };
}

/**
 * 自包含的草稿通知容器：自己订阅 agent:event 里的 skill_draft_pending 事件，
 * 有待确认草稿时渲染确认卡片。ChatInput 只需要挂载 <SkillDraftNotifications />。
 */
export const SkillDraftNotifications: React.FC = () => {
  const sessionId = useSessionStore((state) => state.currentSessionId);
  return sessionId ? <SessionSkillDraftNotifications key={sessionId} sessionId={sessionId} /> : null;
};

function SessionSkillDraftNotifications({ sessionId }: { sessionId: string }) {
  const [drafts, setDrafts] = useState<SkillDraftSummary[]>([]);
  const hiddenDraftIds = useRef(new Set<string>());

  useEffect(() => {
    let active = true;
    const merge = (incoming: SkillDraftSummary[], fromQueue = false) => {
      setDrafts((prev) => {
        const merged = new Map(prev.map((draft) => [draft.id, draft]));
        for (const draft of incoming) {
          if (hiddenDraftIds.current.has(draft.id)) continue;
          if (fromQueue || !merged.has(draft.id)) merged.set(draft.id, draft);
        }
        return [...merged.values()];
      });
    };
    const refresh = () => void Promise.resolve(ipcService.invoke(SKILL_CHANNELS.DRAFT_LIST)).then((listed) => {
      if (active && listed) merge(listed.filter((draft) => draft.sessionId === sessionId), true);
    }).catch(() => {
      // Live draft notifications remain available if the queue cannot be listed.
    });
    const unsubscribe = ipcService.on('agent:event', (event) => {
      if (event.type !== 'skill_draft_pending' || event.data.sessionId !== sessionId) return;
      merge(event.data.drafts);
      refresh();
    });
    refresh();
    const enabled = (event: Event) => setDrafts(prev => prev.filter(d => d.id !== (event as CustomEvent).detail));
    window.addEventListener('demo-enabled', enabled);
    window.addEventListener('demo-draft-saved', refresh);
    return () => {
      window.removeEventListener('demo-enabled', enabled);
      window.removeEventListener('demo-draft-saved', refresh);
      active = false;
      unsubscribe?.();
    };
  }, [sessionId]);

  // 确认卡是阻塞性决策，占住输入框上方那一格（成员条会据此收成极窄摘要）
  useEffect(() => {
    const setNotice = useComposerNoticeStore.getState().setNotice;
    setNotice('skill-draft', drafts.length > 0);
    return () => setNotice('skill-draft', false);
  }, [drafts.length]);

  if (drafts.length === 0) return null;

  return (
    <SkillDraftCard
      drafts={drafts}
      onResolved={(draftId) => {
        hiddenDraftIds.current.add(draftId);
        setDrafts((prev) => prev.filter((draft) => draft.id !== draftId));
      }}
      onDismiss={() => {
        drafts.forEach((draft) => hiddenDraftIds.current.add(draft.id));
        setDrafts([]);
      }}
    />
  );
}

interface SkillDraftCardProps {
  drafts: SkillDraftSummary[];
  onResolved: (draftId: string) => void;
  onDismiss: () => void;
}

export const SkillDraftCard: React.FC<SkillDraftCardProps> = ({
  drafts,
  onResolved,
  onDismiss,
}) => {
  const { t, language } = useI18n();
  const copy = demoCopy(language);
  const sessionId = useSessionStore(state => state.currentSessionId);
  const [editing, setEditing] = useState<string>();
  const s = t.skillDraft;
  const [conflictedIds, setConflictedIds] = useState<string[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [bodies, setBodies] = useState<Partial<Record<string, string | null>>>({});

  const togglePreview = async (draftId: string) => {
    if (expandedId === draftId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(draftId);
    if (Object.hasOwn(bodies, draftId) && bodies[draftId] !== null) return;
    setBodies((prev) => ({ ...prev, [draftId]: undefined }));
    try {
      const body = await ipcService.invoke(SKILL_CHANNELS.DRAFT_READ, draftId);
      setBodies((prev) => ({ ...prev, [draftId]: body ?? null }));
    } catch {
      setBodies((prev) => ({ ...prev, [draftId]: null }));
    }
  };

  const handleConfirm = async (draftId: string, backupRevision?: string) => {
    const demonstration = drafts.some(draft => draft.id === draftId && draft.origin === 'demonstration');
    setBusyId(draftId);
    try {
      const result = backupRevision
        ? await ipcService.invoke(SKILL_CHANNELS.DRAFT_CONFIRM, draftId, undefined, { backupAndReplace: backupRevision })
        : await ipcService.invoke(SKILL_CHANNELS.DRAFT_CONFIRM, draftId);
      if (result?.success) {
        onResolved(draftId);
        toast.success(result.backupPath ? s.backedUpToast : demonstration ? copy.enabled : s.savedToast);
      } else if (result?.error === SKILL_DRAFT_NAME_CONFLICT) {
        setConflictedIds((prev) => prev.includes(draftId) ? prev : [...prev, draftId]);
      } else {
        const desktop = drafts.some(draft => draft.id === draftId && isDesktopDraft(draft));
        toast.error(result?.error === 'DEMO_RECORDING_GAPS'
          ? desktopCopy(language).recordingGaps
          : result?.error === 'DEMO_TRIAL_REQUIRED'
            ? desktop ? desktopCopy(language).tryFirst : copy.trial
            : s.acceptFailedToast);
      }
    } catch {
      toast.error(s.acceptFailedToast);
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (draftId: string) => {
    setBusyId(draftId);
    try {
      const result = await ipcService.invoke(SKILL_CHANNELS.DRAFT_REJECT, draftId);
      if (result?.success) {
        onResolved(draftId);
        toast.info(s.discardedToast);
      } else {
        toast.error(s.processFailedToast);
      }
    } catch {
      toast.error(s.processFailedToast);
    } finally {
      setBusyId(null);
    }
  };

  if (drafts.length === 0) return null;
  const review = drafts.some(isDesktopDraft)
    ? desktopCopy(language).review : copy.review;

  return (
    <div data-testid="skill-draft-card" className="px-3 py-2 mb-2 bg-sky-500/10 border border-badge-info/20 rounded-lg animate-fadeIn">
      <div className="flex items-center gap-2 mb-1">
        <FlaskConical className="w-4 h-4 text-badge-info flex-shrink-0" />
        <span className="text-xs text-badge-info flex-1">
          {drafts.every(draft => draft.origin === 'demonstration') ? review : interpolatePlural(s.banner, drafts.length)}
        </span>
        <Button variant="ghost" size="sm" type="button" onClick={onDismiss} title={s.laterTitle} aria-label={s.laterTitle}>
          <X className="w-3.5 h-3.5" />
        </Button>
      </div>

      {editing && sessionId && <DemoDraftEditor conversationId={sessionId} draftId={editing}
        desktop={drafts.some(d => d.id === editing && isDesktopDraft(d))} onClose={() => setEditing(undefined)} />}
      {drafts.map((draft) => {
        const demonstration = draft.origin === 'demonstration';
        const badge = originBadge(t, draft.origin);
        const display = splitSkillDraftDescription(draft.description);
        // 旧草稿的 displayName 由队列回退成 slug，等于 name 时不算可读标题
        const humanName = draft.displayName?.trim() !== draft.name ? draft.displayName?.trim() : '';
        const title = humanName || display.title || s.untitledDraft;
        const distilledFromUsage = !draft.origin || draft.origin === 'telemetry-distilled';
        const subtitle = distilledFromUsage
          ? `${draft.toolSequence.map((tool) => toolUserLabel(tool, language)).join(' → ')}${s.subtitleSuffix.replace('{n}', String(draft.occurrences))}`
          : display.rest;
        const expanded = expandedId === draft.id;
        const backupRevision = draft.nameConflict && !conflictedIds.includes(draft.id) ? draft.backupRevision : undefined;
        const body = bodies[draft.id];
        const usage = body?.match(/^\[IF (.+)\]\r?\n/);
        return (
          <div key={draft.id} className="py-1">
            <div className="flex items-center flex-wrap gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className={`px-1.5 py-px text-[10px] rounded flex-shrink-0 ${badge.className}`}>
                    {demonstration ? copy.badge : badge.label}
                  </span>
                  <span
                    data-testid="skill-draft-title"
                    className="text-xs text-badge-info truncate"
                    title={display.fullDescription || title}
                  >
                    {title}
                  </span>
                </div>
                {subtitle && (
                  <div
                    data-testid="skill-draft-subtitle"
                    className="text-[11px] text-badge-info/60 truncate"
                    title={subtitle}
                  >
                    {subtitle}
                  </div>
                )}
              </div>
              {demonstration ? <Button type="button" size="sm" variant="secondary" onClick={() => setEditing(draft.id)}>
                {copy.edit}
              </Button> : <Button type="button" size="sm" variant="secondary" aria-expanded={expanded} onClick={() => void togglePreview(draft.id)}>
                {expanded ? s.hidePreview : s.preview}
              </Button>}
              <Button
                type="button"
                size="sm"
                leftIcon={<Check className="size-3.5" />}
                loading={busyId === draft.id}
                disabled={busyId !== null}
                onClick={() => void handleConfirm(draft.id, backupRevision)}
              >
                {backupRevision ? s.backupAndReplace : s.accept}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busyId !== null} onClick={() => void handleReject(draft.id)}>
                {s.reject}
              </Button>
            </div>
            {(draft.nameConflict || conflictedIds.includes(draft.id)) && (
              <p role="alert" className="mt-1 rounded bg-badge-warning p-2 text-xs text-badge-warning break-words">
                {backupRevision ? s.backupConflict : s.nameConflict}
              </p>
            )}
            {expanded && (
              <div data-testid="skill-draft-preview" className="mt-2 max-h-48 overflow-auto rounded bg-black/10 p-2 text-xs text-badge-info break-words">
                {body === undefined && <p role="status">{s.previewLoading}</p>}
                {body === null && <p role="status">{s.previewUnavailable}</p>}
                {typeof body === 'string' && (
                  <>
                    {usage && <p className="mb-2"><strong>{s.whenToUse}</strong> {usage[1]}</p>}
                    <div className="[&_ol]:list-decimal [&_ul]:list-disc [&_ol]:pl-5 [&_ul]:pl-5">
                      <Suspense fallback={<p role="status">{s.previewLoading}</p>}>
                        <MarkdownCore
                          content={usage ? body.slice(usage[0].length) : body}
                          components={{ img: ({ alt }) => <>{alt}</>, a: ({ children }) => <>{children}</> }}
                        />
                      </Suspense>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
