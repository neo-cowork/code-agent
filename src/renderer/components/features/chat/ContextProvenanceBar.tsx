import React, { useEffect, useMemo, useState } from 'react';
import { BookX, Brain, ChevronDown, ChevronRight, EyeOff, FileText, Lock, ShieldOff } from 'lucide-react';
import { UNSORTED_PROJECT_ID, type ProjectMemoryPolicy } from '@shared/contract/project';
import type { TurnQualityMemoryBlockType, TurnQualityMemoryItem, TurnQualitySummary } from '@shared/contract/turnQuality';
import type { Message } from '@shared/contract';
import { useSessionStore } from '../../../stores/sessionStore';
import { getProjectDetail } from '../../../services/projectClient';
import { subscribeProjectSourcesSaved } from '../../../services/projectSourceEvents';
import { useI18n } from '../../../hooks/useI18n';
import { interpolatePlural } from '../../../i18n/interpolate';
import { isJournalItem } from '../../../utils/memoryJournal';
import { formatPathForDisplay } from '../../../utils/formatPathForDisplay';
import { unescapeHtmlEntities } from '../../../utils/htmlEntities';
import { Button } from '../../primitives';

const PROVENANCE_MEMORY_BLOCK_TYPES = new Set<TurnQualityMemoryBlockType>([
  'seed-memory',
  'user-memory',
  'user-directives',
]);

const AGENT_INSTRUCTION_FILE_HEADER_RE = /^#\s+((?:.+[/\\])?(?:\.?agents|\.?claude)\.md)\s*$/i;

interface ContextProvenanceBarProps {
  sessionId: string | null;
}

type ActivePolicyBadgeKind = 'isolated' | 'space_only' | 'session_off';

function collectProvenanceFromMessages(messages: readonly Message[] | undefined): {
  ruleFiles: string[];
  memoryItems: TurnQualityMemoryItem[];
  latestTurnPolicy?: ProjectMemoryPolicy;
  latestSuppressedIds: string[];
} {
  const ruleFiles: string[] = [];
  const seenRuleFiles = new Set<string>();
  const memoryItems: TurnQualityMemoryItem[] = [];
  const seenMemoryIds = new Set<string>();
  let latestTurnPolicy: ProjectMemoryPolicy | undefined;
  let latestSuppressedIds: string[] = [];
  if (!Array.isArray(messages) || messages.length === 0) {
    return { ruleFiles, memoryItems, latestTurnPolicy, latestSuppressedIds };
  }
  const blockRe = /<agents-instructions>([\s\S]*?)<\/agents-instructions>/g;

  for (const message of messages) {
    if (message.role === 'system' && typeof message.content === 'string') {
      blockRe.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = blockRe.exec(message.content)) !== null) {
        for (const line of match[1].split('\n')) {
          const headerMatch = AGENT_INSTRUCTION_FILE_HEADER_RE.exec(line.trim());
          const filePath = headerMatch?.[1]?.trim();
          if (filePath && !seenRuleFiles.has(filePath)) {
            seenRuleFiles.add(filePath);
            ruleFiles.push(filePath);
          }
        }
      }
    }

    const summary = message.metadata?.turnQuality as TurnQualitySummary | undefined;
    if (!summary) continue;

    if (summary.memory?.policy) {
      latestTurnPolicy = summary.memory.policy;
    }
    if (summary.memory?.suppressedEntryIds?.length) {
      latestSuppressedIds = summary.memory.suppressedEntryIds;
    }
    for (const filePath of summary.instructionFiles ?? []) {
      if (filePath && !seenRuleFiles.has(filePath)) {
        seenRuleFiles.add(filePath);
        ruleFiles.push(filePath);
      }
    }
    if (summary.memory?.mode !== 'off') {
      for (const block of summary.memory?.blocks ?? []) {
        if (!block.injected || !PROVENANCE_MEMORY_BLOCK_TYPES.has(block.blockType)) continue;
        for (const item of block.items ?? []) {
          if (isJournalItem(item) || seenMemoryIds.has(item.entryId)) continue;
          seenMemoryIds.add(item.entryId);
          memoryItems.push(item);
        }
      }
    }
  }

  return { ruleFiles, memoryItems, latestTurnPolicy, latestSuppressedIds };
}

export const ContextProvenanceBar: React.FC<ContextProvenanceBarProps> = ({ sessionId }) => {
  const { t } = useI18n();
  const copy = t.contextProvenance;
  const sessions = useSessionStore((state) => state.sessions);
  const messages = useSessionStore((state) => state.messages);
  const suppressMemoryEntryForSession = useSessionStore((state) => state.suppressMemoryEntryForSession);
  const currentSession = useMemo(
    () => (sessionId ? sessions.find((session) => session.id === sessionId) : undefined),
    [sessionId, sessions],
  );
  const projectId = currentSession?.projectId && currentSession.projectId !== UNSORTED_PROJECT_ID
    ? currentSession.projectId
    : null;

  const [expanded, setExpanded] = useState(false);
  const [projectPolicy, setProjectPolicy] = useState<ProjectMemoryPolicy | undefined>(undefined);
  const [suppressingId, setSuppressingId] = useState<string | null>(null);
  const [suppressErrors, setSuppressErrors] = useState<Record<string, true>>({});

  useEffect(() => {
    setExpanded(false);
    setSuppressErrors({});
  }, [sessionId]);

  useEffect(() => {
    if (!projectId) {
      setProjectPolicy(undefined);
      return;
    }
    let cancelled = false;
    setProjectPolicy(undefined);
    void getProjectDetail(projectId)
      .then((detail) => {
        if (!cancelled) setProjectPolicy(detail?.project?.memoryPolicy ?? 'default');
      })
      .catch(() => {
        if (!cancelled) setProjectPolicy(undefined);
      });
    const unsubscribe = subscribeProjectSourcesSaved((detail) => {
      if (!cancelled && detail.project.id === projectId) {
        setProjectPolicy(detail.project.memoryPolicy ?? 'default');
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [projectId]);

  const { ruleFiles, memoryItems, latestTurnPolicy, latestSuppressedIds } = useMemo(
    () => collectProvenanceFromMessages(messages),
    [messages],
  );

  const effectiveProjectPolicy = projectPolicy ?? latestTurnPolicy ?? 'default';
  const activePolicy: ActivePolicyBadgeKind | null = effectiveProjectPolicy === 'isolated'
    ? 'isolated'
    : currentSession?.memoryMode === 'off'
      ? 'session_off'
      : effectiveProjectPolicy === 'space_only'
        ? 'space_only'
        : null;

  if (!sessionId) return null;
  if (!activePolicy && ruleFiles.length === 0 && memoryItems.length === 0) return null;

  const suppressedIds = new Set(currentSession?.suppressedMemoryEntryIds?.length
    ? currentSession.suppressedMemoryEntryIds
    : latestSuppressedIds);

  const handleSuppress = (entryId: string) => {
    if (!sessionId || typeof suppressMemoryEntryForSession !== 'function') return;
    setSuppressErrors((current) => {
      if (!(entryId in current)) return current;
      const next = { ...current };
      delete next[entryId];
      return next;
    });
    setSuppressingId(entryId);
    void suppressMemoryEntryForSession(sessionId, entryId)
      .catch(() => {
        setSuppressErrors((current) => ({ ...current, [entryId]: true }));
      })
      .finally(() => {
        setSuppressingId((current) => (current === entryId ? null : current));
      });
  };

  const policyLabel = activePolicy === 'isolated'
    ? copy.policyIsolated
    : activePolicy === 'space_only'
      ? copy.policySpaceOnly
      : activePolicy === 'session_off'
        ? copy.policySessionOff
        : null;

  const policyDesc = activePolicy === 'isolated'
    ? copy.policyIsolatedDesc
    : activePolicy === 'space_only'
      ? copy.policySpaceOnlyDesc
      : activePolicy === 'session_off'
        ? copy.policySessionOffDesc
        : null;

  const scopeLabel = (scope: TurnQualityMemoryItem['scope']): string => {
    if (scope === 'project') return copy.scopeProject;
    if (scope === 'session') return copy.scopeSession;
    return copy.scopeGlobal;
  };

  return (
    <div className="chat-col-pad mt-2" data-testid="context-provenance-bar">
      <div className="mx-auto w-full max-w-3xl rounded-lg border border-zinc-800/80 bg-zinc-900/60 text-xs text-zinc-400">
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          aria-label={copy.barAria}
          title={expanded ? copy.collapseTitle : copy.expandTitle}
          className="flex w-full flex-wrap items-center gap-1.5 px-3 py-1.5 text-left transition-colors hover:text-zinc-200"
        >
          {expanded
            ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden />
            : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden />}
          {activePolicy && policyLabel && (
            <span
              data-testid="context-provenance-policy"
              className={activePolicy === 'isolated' || activePolicy === 'session_off'
                ? 'inline-flex whitespace-nowrap items-center gap-1 rounded border border-zinc-700/80 bg-zinc-800/80 px-1.5 py-0.5 text-[11px] text-zinc-300'
                : 'inline-flex whitespace-nowrap items-center gap-1 rounded border border-badge-info/25 bg-sky-500/10 px-1.5 py-0.5 text-[11px] text-badge-info'}
            >
              {activePolicy === 'isolated'
                ? <ShieldOff className="h-3 w-3 shrink-0" aria-hidden />
                : activePolicy === 'space_only'
                  ? <Lock className="h-3 w-3 shrink-0" aria-hidden />
                  : <BookX className="h-3 w-3 shrink-0" aria-hidden />}
              {policyLabel}
            </span>
          )}
          {ruleFiles.length > 0 && (
            <span
              data-testid="context-provenance-rules-count"
              className="inline-flex whitespace-nowrap items-center gap-1 rounded border border-zinc-700/70 bg-zinc-800/60 px-1.5 py-0.5 text-[11px] text-zinc-300"
            >
              <FileText className="h-3 w-3 shrink-0 text-zinc-400" aria-hidden />
              {interpolatePlural(copy.rulesCount, ruleFiles.length)}
            </span>
          )}
          {memoryItems.length > 0 && (
            <span
              data-testid="context-provenance-memory-count"
              className="inline-flex whitespace-nowrap items-center gap-1 rounded border border-zinc-700/70 bg-zinc-800/60 px-1.5 py-0.5 text-[11px] text-zinc-300"
            >
              <Brain className="h-3 w-3 shrink-0 text-zinc-400" aria-hidden />
              {interpolatePlural(copy.memoriesCount, memoryItems.length)}
            </span>
          )}
        </button>

        {expanded && (
          <div
            data-testid="context-provenance-details"
            className="space-y-2.5 border-t border-zinc-800/80 px-3 py-2 text-[11px]"
          >
            {policyDesc && (
              <p className="text-zinc-400">{policyDesc}</p>
            )}

            {ruleFiles.length > 0 && (
              <div>
                <div className="mb-1 text-[10px] font-medium text-zinc-500">{copy.rulesHeading}</div>
                <ul className="flex flex-wrap gap-1.5" data-testid="context-provenance-rules-list">
                  {ruleFiles.map((filePath) => (
                    <li
                      key={filePath}
                      className="whitespace-nowrap rounded border border-zinc-800 bg-zinc-950/70 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300"
                    >
                      {formatPathForDisplay(filePath)}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {memoryItems.length > 0 && (
              <div>
                <div className="mb-1 text-[10px] font-medium text-zinc-500">{copy.memoriesHeading}</div>
                <ul className="space-y-1.5" data-testid="context-provenance-memory-list">
                  {memoryItems.map((item) => {
                    const isSuppressed = suppressedIds.has(item.entryId);
                    return (
                      <li
                        key={item.entryId}
                        className={`flex items-start justify-between gap-2 rounded-md border border-zinc-800/70 bg-zinc-950/50 px-2 py-1.5 ${isSuppressed ? 'opacity-60' : ''}`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className={`truncate ${isSuppressed ? 'text-zinc-500' : 'text-zinc-200'}`}>
                              {unescapeHtmlEntities(item.title)}
                            </span>
                            <span className="shrink-0 rounded bg-zinc-800 px-1 py-0.25 text-[10px] text-zinc-400">
                              {scopeLabel(item.scope)}
                            </span>
                          </div>
                          {item.preview && (
                            <div className="mt-0.5 truncate text-[10px] text-zinc-500">
                              {unescapeHtmlEntities(item.preview)}
                            </div>
                          )}
                          {suppressErrors[item.entryId] && (
                            <div className="mt-0.5 text-[10px] text-zinc-400">
                              {t.memorySource.ignoreFailed}
                            </div>
                          )}
                        </div>
                        {isSuppressed ? (
                          <span
                            data-testid={`provenance-suppressed-${item.entryId}`}
                            className="shrink-0 text-[10px] text-zinc-500"
                          >
                            {t.memorySource.ignoredInSession}
                          </span>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="shrink-0 !px-1.5 !py-0.5 text-[10px] text-zinc-400 hover:text-zinc-200"
                            leftIcon={<EyeOff className="h-3 w-3" />}
                            disabled={suppressingId === item.entryId}
                            title={t.memorySource.ignoreInSessionTitle}
                            onClick={() => handleSuppress(item.entryId)}
                          >
                            {t.memorySource.ignoreInSession}
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
