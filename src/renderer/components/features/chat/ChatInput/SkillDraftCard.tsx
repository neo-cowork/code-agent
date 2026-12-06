// ============================================================================
// SkillDraftCard - Skill 草稿确认卡片（GAP-005 半自动蒸馏）
// 经验沉淀管线在 session 结束时蒸馏出 skill 草稿后，在输入框上方弹确认。
// 草稿严禁自动入库：只有用户点"采纳"才会移入 skills 目录。
// ============================================================================

import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useComposerNoticeStore } from '../../../../stores/composerNoticeStore';
import { FlaskConical, Check, X } from 'lucide-react';
import { SKILL_CHANNELS } from '@shared/ipc';
import { Button } from '../../../primitives/Button';
import { useSessionStore } from '../../../../stores/sessionStore';
import ipcService from '../../../../services/ipcService';
import { toast } from '../../../../hooks/useToast';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolatePlural } from '../../../../i18n/interpolate';
import type { Translations } from '../../../../i18n/zh';
import type { SkillDraftOrigin } from '../../../../../shared/contract/agent';

const MarkdownCore = lazy(() => import('../MessageBubble/MarkdownCore'));

interface SkillDraftSummary {
  id: string;
  name: string;
  description: string;
  toolSequence: string[];
  occurrences: number;
  /** 来源：缺省按经验蒸馏处理（兼容旧事件） */
  origin?: SkillDraftOrigin;
}

/** 标题展示上限（含末尾省略号），超出时英文按词边界截断，CJK 按字截断 */
const MAX_TITLE_CHARS = 40;
const CLAUSE_BREAK_RE = /(?:[。；;！!？?—，,：:]|\.(?=\s|$))/;
const LEADING_CLAUSE_PUNCT_RE = /^[。；;！!？?—，,：:.\s]+/;
const LATIN_WORD_CHAR_RE = /[A-Za-z0-9\u00C0-\u024F'-]/;
const TRAILING_LATIN_WORD_RE = /[A-Za-z0-9\u00C0-\u024F'-]+$/;

function deriveDraftDisplay(
  description: string | undefined,
  fallbackTitle: string,
): { title: string; rest: string; fullDescription: string } {
  const fullDescription = (description ?? '').trim();
  const normalized = fullDescription.replace(LEADING_CLAUSE_PUNCT_RE, '');
  if (!normalized) {
    return { title: fallbackTitle, rest: '', fullDescription: '' };
  }

  const breakMatch = CLAUSE_BREAK_RE.exec(normalized);
  const firstClause = breakMatch ? normalized.slice(0, breakMatch.index).trim() : normalized;

  if (firstClause.length <= MAX_TITLE_CHARS) {
    const rest = breakMatch
      ? normalized.slice(breakMatch.index + breakMatch[0].length).trim()
      : '';
    return { title: firstClause, rest, fullDescription };
  }

  const limit = MAX_TITLE_CHARS - 1;
  const head = firstClause.slice(0, limit);
  let cutLength = limit;
  if (
    LATIN_WORD_CHAR_RE.test(firstClause[limit - 1] ?? '') &&
    LATIN_WORD_CHAR_RE.test(firstClause[limit] ?? '')
  ) {
    const wordStart = head.search(TRAILING_LATIN_WORD_RE);
    if (wordStart > 0 && head.slice(0, wordStart).trim()) {
      cutLength = wordStart;
    }
  }
  const cut = firstClause.slice(0, cutLength).trimEnd();
  const rest = normalized.slice(cut.length).replace(LEADING_CLAUSE_PUNCT_RE, '').trim();
  return { title: `${cut}…`, rest, fullDescription };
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
    const merge = (incoming: SkillDraftSummary[]) => {
      setDrafts((prev) => {
        const known = new Set(prev.map((draft) => draft.id));
        return [...prev, ...incoming.filter((draft) => !known.has(draft.id) && !hiddenDraftIds.current.has(draft.id))];
      });
    };
    const unsubscribe = ipcService.on('agent:event', (event) => {
      if (event.type !== 'skill_draft_pending' || event.data.sessionId !== sessionId) return;
      merge(event.data.drafts);
    });
    void Promise.resolve(ipcService.invoke(SKILL_CHANNELS.DRAFT_LIST)).then((listed) => {
      if (active && listed) merge(listed.filter((draft) => draft.sessionId === sessionId));
    }).catch(() => {
      // Live draft notifications remain available if the queue cannot be listed.
    });
    return () => {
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
  const { t } = useI18n();
  const s = t.skillDraft;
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

  const handleConfirm = async (draftId: string) => {
    setBusyId(draftId);
    try {
      const result = await ipcService.invoke(SKILL_CHANNELS.DRAFT_CONFIRM, draftId);
      if (result?.success) {
        onResolved(draftId);
        toast.success(s.savedToast);
      } else {
        toast.error(s.acceptFailedToast);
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

  return (
    <div data-testid="skill-draft-card" className="px-3 py-2 mb-2 bg-sky-500/10 border border-badge-info/20 rounded-lg animate-fadeIn">
      <div className="flex items-center gap-2 mb-1">
        <FlaskConical className="w-4 h-4 text-badge-info flex-shrink-0" />
        <span className="text-xs text-badge-info flex-1">
          {interpolatePlural(s.banner, drafts.length)}
        </span>
        <Button variant="ghost" size="sm" type="button" onClick={onDismiss} title={s.laterTitle} aria-label={s.laterTitle}>
          <X className="w-3.5 h-3.5" />
        </Button>
      </div>

      {drafts.map((draft) => {
        const badge = originBadge(t, draft.origin);
        const display = deriveDraftDisplay(draft.description, s.untitledDraft);
        const distilledFromUsage = !draft.origin || draft.origin === 'telemetry-distilled';
        const subtitle = distilledFromUsage
          ? `${draft.toolSequence.join(' → ')}${s.subtitleSuffix.replace('{n}', String(draft.occurrences))}`
          : display.rest;
        const expanded = expandedId === draft.id;
        const body = bodies[draft.id];
        const usage = body?.match(/^\[IF (.+)\]\r?\n/);
        return (
          <div key={draft.id} className="py-1">
            <div className="flex items-center flex-wrap gap-2">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className={`px-1.5 py-px text-[10px] rounded flex-shrink-0 ${badge.className}`}>
                    {badge.label}
                  </span>
                  <span
                    data-testid="skill-draft-title"
                    className="text-xs text-badge-info truncate"
                    title={display.fullDescription || display.title}
                  >
                    {display.title}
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
              <Button type="button" size="sm" variant="secondary" aria-expanded={expanded} onClick={() => void togglePreview(draft.id)}>
                {expanded ? s.hidePreview : s.preview}
              </Button>
              <Button
                type="button"
                size="sm"
                leftIcon={<Check className="size-3.5" />}
                loading={busyId === draft.id}
                disabled={busyId !== null}
                onClick={() => void handleConfirm(draft.id)}
              >
                {s.accept}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busyId !== null} onClick={() => void handleReject(draft.id)}>
                {s.reject}
              </Button>
            </div>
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
