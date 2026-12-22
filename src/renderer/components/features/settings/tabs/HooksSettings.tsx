// ============================================================================
// HooksSettings - 当前已注册的 Hook + 未启用的 Event + 配置文件入口
// ============================================================================

import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { Plug, FolderOpen, FileText, ChevronDown, ChevronRight, RefreshCw } from 'lucide-react';
import type { HookListItem, HookSummary } from '@shared/ipc/schemas/hook';
import { IPC_DOMAINS } from '@shared/ipc';
import { createLogger } from '../../../../utils/logger';
import { formatPathForDisplay } from '../../../../utils/formatPathForDisplay';
import { getHookEventLabel } from '../../../../i18n/hookEventLabels';
import { hookSettingsZh } from '../../../../i18n/hookSettingsZh';
import { useI18n } from '../../../../hooks/useI18n';

const logger = createLogger('HooksSettings');

class HookInvokeError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

async function invokeHook<T>(action: string, payload?: unknown): Promise<T> {
  const response = await window.domainAPI?.invoke<T>(IPC_DOMAINS.HOOK, action, payload);
  if (!response?.success) {
    throw new HookInvokeError(response?.error?.message || `Hook action failed: ${action}`, response?.error?.code);
  }
  return response.data as T;
}

// 管理员守卫的拒绝：IPC 信封是 FORBIDDEN，非 2xx 的 HTTP 传输层是 HTTP_403。
function isPermissionDenied(e: unknown): boolean {
  const code = e instanceof HookInvokeError ? e.code : undefined;
  return code === 'FORBIDDEN' || code === 'HTTP_403';
}

const HOOK_TYPE_BADGE: Record<HookListItem['type'], { color: string }> = {
  command: { color: 'bg-emerald-500/15 text-badge-success border-badge-success/30' },
  prompt: { color: 'bg-violet-500/15 text-badge-accent border-badge-accent/30' },
  agent: { color: 'bg-blue-500/15 text-badge-info border-badge-info/30' },
  http: { color: 'bg-amber-500/15 text-badge-warning border-badge-warning/30' },
};

export const HooksSettings: React.FC = () => {
  const { t, language } = useI18n();
  const zh = language === 'zh' ? hookSettingsZh : undefined;
  const eventLabel = (event: string) => zh ? getHookEventLabel(t.turnHooks, event) : event;
  const eventDescription = (event: string, description: string) => {
    if (!zh) return description;
    return Object.hasOwn(zh.descriptions, event)
      ? zh.descriptions[event as keyof typeof zh.descriptions]
      : '';
  };
  const hooksText = t.settings.hooks;
  const [summary, setSummary] = useState<HookSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<'forbidden' | 'loadFailed' | 'actionFailed' | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [showUnused, setShowUnused] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setNotice(null);
    try {
      const data = await invokeHook<HookSummary>('list');
      setSummary(data);
      setLoadFailed(false);
    } catch (e) {
      setSummary(null);
      setLoadFailed(true);
      setNotice(isPermissionDenied(e) ? 'forbidden' : 'loadFailed');
      logger.error('Failed to load hooks', { err: e });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 启用的按 event 分组
  const enabledByEvent = useMemo(() => {
    if (!summary) return [];
    const map = new Map<string, HookListItem[]>();
    for (const item of summary.enabled) {
      const arr = map.get(item.event) ?? [];
      arr.push(item);
      map.set(item.event, arr);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [summary]);

  const handleOpenConfig = useCallback(async (filePath: string) => {
    try {
      await invokeHook<{ opened: string }>('openConfigFile', { filePath });
    } catch (e) {
      logger.error('Failed to open config', { err: e });
    }
  }, []);

  // 停用只改 hooks.json 里的一个字段，配置留着；下次会话生效（与 hook 加载时机一致）。
  const handleToggle = useCallback(async (item: HookListItem, enabled: boolean) => {
    if (!summary) return;
    const filePath = item.sources.includes('project') && summary.configPaths.project
      ? summary.configPaths.project
      : summary.configPaths.global;
    try {
      await invokeHook('setEnabled', { filePath, key: item.key, enabled });
      await load();
    } catch (e) {
      if (isPermissionDenied(e)) {
        setSummary(null);
        setLoadFailed(true);
        setNotice('forbidden');
      } else {
        setNotice('actionFailed');
      }
      logger.error('Failed to toggle hook', { err: e });
    }
  }, [summary, load]);

  const handleReveal = useCallback(async (filePath: string) => {
    try {
      await invokeHook<{ revealed: string }>('revealConfigFolder', { filePath });
    } catch (e) {
      logger.error('Failed to reveal config', { err: e });
    }
  }, []);

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-zinc-200 flex items-center gap-2">
            <Plug className="w-4 h-4 text-badge-warning" />
            {hooksText.title}
          </h3>
          <p className="text-xs text-zinc-500 mt-1">
            {hooksText.descriptionPrefix}
            {zh ? zh.file : <code className="text-zinc-400">~/.code-agent/hooks/hooks.json</code>}
            {hooksText.descriptionSuffix}
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs text-zinc-300 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 transition-colors flex-shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {hooksText.refresh}
        </button>
      </div>

      {/* 配置文件入口 */}
      {!loadFailed && summary && (
        <div className="rounded-lg border border-zinc-800 divide-y divide-zinc-800">
          <ConfigPathRow
            label={hooksText.globalConfig}
            path={summary.configPaths.global}
            onOpen={() => handleOpenConfig(summary.configPaths.global)}
            onReveal={() => handleReveal(summary.configPaths.global)}
            actionsText={hooksText.configActions}
            locationLabel={zh?.location}
          />
          {summary.configPaths.project && (
            <ConfigPathRow
              label={hooksText.projectConfig}
              path={summary.configPaths.project}
              onOpen={() => handleOpenConfig(summary.configPaths.project!)}
              onReveal={() => handleReveal(summary.configPaths.project!)}
              actionsText={hooksText.configActions}
              locationLabel={zh?.location}
            />
          )}
        </div>
      )}

      {notice && (
        <div
          role={notice === 'forbidden' ? 'status' : 'alert'}
          className={`rounded-lg border px-3 py-2 text-xs ${notice === 'forbidden' ? 'border-zinc-700 bg-zinc-900/40 text-zinc-300' : 'border-red-500/30 bg-red-500/10 text-badge-danger'}`}
        >
          {hooksText[notice]}
        </div>
      )}

      {/* 已启用 Hook */}
      {!loadFailed && (
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-medium text-zinc-300">
            {hooksText.enabledTitle} <span className="text-zinc-500 font-normal">({summary?.enabled.length ?? 0})</span>
          </h4>
        </div>
        {!loading && summary?.enabled.length === 0 ? (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 px-4 py-6 text-center text-xs text-zinc-500">
            {hooksText.emptyEnabled}
          </div>
        ) : (
          <div className="space-y-3">
            {enabledByEvent.map(([event, items]) => (
              <div key={event} className="rounded-lg border border-zinc-800 overflow-hidden">
                <div className="px-3 py-2 bg-zinc-900/60 border-b border-zinc-800 flex items-center justify-between">
                  <span className="text-sm font-mono text-zinc-200">{eventLabel(event)}</span>
                  <span className="text-[11px] text-zinc-500">{eventDescription(event, items[0].description)}</span>
                </div>
                <div className="divide-y divide-zinc-800">
                  {items.map((item, idx) => (
                    <HookRow
                      key={`${item.key}-${idx}`}
                      zh={zh}
                      item={item}
                      typeLabels={hooksText.typeLabels}
                      toggleText={hooksText.toggle}
                      onToggle={handleToggle}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      )}

      {/* 未启用 Event */}
      {!loadFailed && summary && summary.unused.length > 0 && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setShowUnused((v) => !v)}
            className="flex items-center gap-1.5 text-sm font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
          >
            {showUnused ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            {hooksText.unusedTitle} <span className="text-zinc-500 font-normal">({summary.unused.length})</span>
          </button>
          {showUnused && (
            <div className="rounded-lg border border-zinc-800 divide-y divide-zinc-800">
              {summary.unused.map((u) => (
                <div key={u.event} className="px-3 py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-mono text-zinc-300">{eventLabel(u.event)}</div>
                    <div className="text-[11px] text-zinc-500 mt-0.5 truncate" title={eventDescription(u.event, u.description)}>{eventDescription(u.event, u.description)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const ConfigPathRow: React.FC<{
  label: string;
  path: string;
  locationLabel?: string;
  onOpen: () => void;
  onReveal: () => void;
  actionsText: {
    openTitle: string;
    open: string;
    revealTitle: string;
    locate: string;
  };
}> = ({ label, path, locationLabel, onOpen, onReveal, actionsText }) => {
  const displayPath = formatPathForDisplay(path);
  const file = (
    <code className="flex-1 min-w-0 truncate text-xs text-zinc-300 font-mono" title={displayPath}>
      {displayPath}
    </code>
  );
  return (
    <div className="flex items-center gap-3 px-3 py-2.5">
      <span className="text-xs text-zinc-500 w-16 flex-shrink-0">{label}</span>
      {locationLabel ? (
        <details className="min-w-0 flex-1 break-all text-xs text-zinc-400">
          <summary className="cursor-pointer">{locationLabel}</summary>
          {file}
        </details>
      ) : file}
      <div className="flex items-center gap-1 flex-shrink-0">
        <button
          type="button"
          onClick={onOpen}
          className="flex items-center gap-1 px-2 py-1 rounded text-xs text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors"
          title={actionsText.openTitle}
        >
          <FileText className="w-3.5 h-3.5" />
          {actionsText.open}
        </button>
        <button
          type="button"
          onClick={onReveal}
          className="flex items-center gap-1 px-2 py-1 rounded text-xs text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800 transition-colors"
          title={actionsText.revealTitle}
        >
          <FolderOpen className="w-3.5 h-3.5" />
          {actionsText.locate}
        </button>
      </div>
    </div>
  );
};

const HookRow: React.FC<{
  item: HookListItem;
  zh?: typeof hookSettingsZh;
  typeLabels: Record<HookListItem['type'], string>;
  toggleText: { enable: string; disable: string; disabledBadge: string };
  onToggle: (item: HookListItem, enabled: boolean) => void;
}> = ({ item, zh, typeLabels, toggleText, onToggle }) => {
  const badge = HOOK_TYPE_BADGE[item.type];
  return (
    <div className={`px-3 py-2.5 ${item.disabled ? 'opacity-50' : ''}`}>
      <div className="flex items-center gap-2 mb-1">
        <span className={`text-[10px] px-1.5 py-0.5 rounded border ${badge.color}`}>
          {typeLabels[item.type]}
        </span>
        {zh && <span className="min-w-0 break-words text-xs text-zinc-200">{item.name || zh.summary[item.type]}</span>}
        {!zh && item.matcher && (
          <code className="text-[11px] text-zinc-400 font-mono px-1.5 py-0.5 bg-zinc-800/60 rounded">
            {item.matcher}
          </code>
        )}
        <span className="text-[10px] text-zinc-500">
          {zh ? zh[item.hookType] : item.hookType}
          {item.parallel && (zh ? ` · ${zh.parallel}` : ' · parallel')}
        </span>
        {item.disabled && (
          <span className="text-[10px] px-1.5 py-0.5 rounded border border-zinc-600 text-zinc-400">
            {toggleText.disabledBadge}
          </span>
        )}
        <span className="text-[10px] text-zinc-500 ml-auto">
          {zh ? item.sources.map(source => zh[source]).join('、') : item.sources.join(' + ')}
        </span>
        <button
          type="button"
          onClick={() => onToggle(item, item.disabled)}
          className="text-[10px] px-1.5 py-0.5 rounded border border-zinc-700 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 transition-colors"
        >
          {item.disabled ? toggleText.enable : toggleText.disable}
        </button>
      </div>
      {zh ? (
        <details className="text-xs text-zinc-400">
          <summary className="cursor-pointer">{zh.details}</summary>
          <div className="mt-1 space-y-1 break-all font-mono">
            <div>{item.event}</div>
            {item.matcher && <div>{item.matcher}</div>}
            <div>{item.hint}</div>
          </div>
        </details>
      ) : (
        <div className="text-xs text-zinc-300 font-mono break-all">{item.hint}</div>
      )}
    </div>
  );
};
