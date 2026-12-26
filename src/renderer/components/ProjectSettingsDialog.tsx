import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, FolderPlus, Loader2, Settings2, Trash2, X } from 'lucide-react';
import { IPC_DOMAINS } from '@shared/ipc';
import type {
  ProjectDetail,
  ProjectMemoryPolicy,
  ProjectSourceGitState,
  ProjectSourceInput,
} from '@shared/contract/project';
import ipcService from '../services/ipcService';
import { pickNativeDirectory } from '../services/tauriPluginFacade';
import {
  deleteProject,
  getProjectDetail,
  getProjectSourceGitStates,
  updateProject,
} from '../services/projectClient';
import { notifyProjectSourcesSaved } from '../services/projectSourceEvents';
import { useI18n } from '../hooks/useI18n';
import { Button } from './primitives/Button';
import { isTauriMode, isWebMode } from '../utils/platform';
import { foldHomePrefixForDisplay, formatPathForDisplay } from '../utils/formatPathForDisplay';
import { Z_LAYERS } from '../styles/zLayers';
import { createLogger } from '../utils/logger';
import { requestConfirm } from '../services/confirmPrompt';

const logger = createLogger('ProjectSettingsDialog');

export interface ProjectSettingsDialogProps {
  projectId: string;
  open: boolean;
  onClose: () => void;
  onSaved?: (detail: ProjectDetail | null) => void;
}

type SourceDraft = ProjectSourceInput & { canonicalPath: string };

function toDraft(detail: ProjectDetail): SourceDraft[] {
  return detail.sources.map((source) => ({
    id: source.id,
    path: source.path,
    canonicalPath: source.canonicalPath,
    role: source.role,
    access: source.access,
    trustState: source.trustState,
  }));
}

export const ProjectSettingsDialog: React.FC<ProjectSettingsDialogProps> = ({
  projectId,
  open,
  onClose,
  onSaved,
}) => {
  const { t } = useI18n();
  const copy = t.sidebarProject.settings;
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [memoryPolicy, setMemoryPolicy] = useState<ProjectMemoryPolicy>('default');
  const [sources, setSources] = useState<SourceDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gitStates, setGitStates] = useState<ProjectSourceGitState[]>([]);
  const [confirmedDirtySourceIds, setConfirmedDirtySourceIds] = useState<string[]>([]);
  const [sourcePath, setSourcePath] = useState('');

  const addPathInput = useRef<HTMLInputElement>(null);
  const [replacement, setReplacement] = useState<{ id: string; path: string } | null>(null);

  useEffect(() => {
    setReplacement(null);
    // 关闭时与每次打开取数前都清空草稿：组件常驻挂载，取消后的未保存目录不能留到下一次打开，
    // 加载失败时也不能退回显示上一次的草稿。
    setDetail(null);
    setName('');
    setDescription('');
    setMemoryPolicy('default');
    setSources([]);
    setGitStates([]);
    setConfirmedDirtySourceIds([]);
    setSourcePath('');
    setError(null);
    if (!open) {
      setBusy(false);
      return;
    }
    let cancelled = false;
    setBusy(true);
    void Promise.all([
      getProjectDetail(projectId),
      getProjectSourceGitStates(projectId).catch(() => []),
    ]).then(([next, states]) => {
      if (cancelled) return;
      setDetail(next);
      setName(next.project.name);
      setDescription(next.project.description ?? '');
      setMemoryPolicy(next.project.memoryPolicy ?? 'default');
      setSources(toDraft(next));
      setGitStates(states);
      setConfirmedDirtySourceIds([]);
    }).catch((reason) => {
      if (cancelled) return;
      logger.warn('Project settings load failed', { error: String(reason) });
      setError(copy.loadFailed);
    }).finally(() => {
      if (!cancelled) setBusy(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  const primary = useMemo(() => sources.find((source) => source.role === 'primary'), [sources]);
  // Workspace pickers switch the active session even if this draft is cancelled.
  const usesManualSourcePath = isWebMode() || !isTauriMode();
  if (!open) return null;

  const chooseFolder = async (target?: ProjectSourceInput): Promise<void> => {
    try {
      const selected = usesManualSourcePath
        ? (target ? replacement?.path : sourcePath)?.trim()
        : await pickNativeDirectory({ title: target ? copy.reselect : copy.addFolder });
      if (!selected) {
        if (!target && usesManualSourcePath) addPathInput.current?.focus();
        return;
      }
      // The editable home shorthand belongs to this row, not the server process.
      let path = selected;
      if (usesManualSourcePath && target) {
        const displayed = foldHomePrefixForDisplay(target.path);
        if (displayed !== target.path && /^~[\\/]/.test(selected)) {
          path = target.path.slice(0, target.path.length - displayed.length + 1) + selected.slice(1);
        }
      }
      const decision = await ipcService.invokeDomain<{ canonicalRealpath: string }>(IPC_DOMAINS.FOLDER_TRUST, 'set', {
        workingDirectory: path,
        state: 'trusted',
        decidedBy: 'project-settings',
      });
      setError(null);
      const canonicalPath = decision.canonicalRealpath;
      setSources((current) => {
        const duplicate = current.find((source) => source.canonicalPath === canonicalPath);
        if (duplicate?.trustState === 'trusted') return current;
        const replaced = duplicate ?? current.find((source) => target && source.id === target.id);
        if (replaced) {
          return current.map((source) => source === replaced ? {
            ...(duplicate?.id && duplicate.id !== target?.id ? { id: duplicate.id } : {}),
            path: canonicalPath, canonicalPath, role: source.role, access: source.access, trustState: 'trusted',
          } : source);
        }
        if (target) return current;
        const hasPrimary = current.some((source) => source.role === 'primary');
        return [...current, {
          path: canonicalPath, canonicalPath, role: hasPrimary ? 'additional' : 'primary',
          access: hasPrimary ? 'read_only' : 'read_write', trustState: 'trusted',
        }];
      });
      if (target) setReplacement(null);
      else setSourcePath('');
    } catch {
      setError(target ? copy.saveErrors.PROJECT_UPDATE_FOLDER_TRUST : copy.saveErrors.fallback);
    }
  };

  const save = async (): Promise<void> => {
    if (!detail || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await updateProject({
        projectId,
        revision: detail.project.sourceRevision ?? 0,
        name: name.trim(),
        description: description.trim() || null,
        memoryPolicy,
        sources: sources.map(({ id, path, role, access, trustState }) => ({ ...(id ? { id } : {}), path, role, access, trustState })),
        confirmedDirtySourceIds,
      });
      setDetail(updated);
      setSources(toDraft(updated));
      notifyProjectSourcesSaved(updated);
      onSaved?.(updated);
      onClose();
    } catch (reason) {
      const code = (reason as { code?: unknown } | null)?.code;
      const known = typeof code === 'string' && Object.hasOwn(copy.saveErrors, code);
      setError(known ? copy.saveErrors[code as keyof typeof copy.saveErrors] : copy.saveErrors.fallback);
      logger.warn('Project save failed', { error: String(reason) });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (index: number): Promise<void> => {
    const source = sources[index];
    const sourceId = source.id;
    const dirty = sourceId
      ? gitStates.find((state) => state.sourceId === sourceId)?.dirtyFiles?.length
      : 0;
    if (dirty && !await requestConfirm({
      title: t.confirmPrompts.removeSource,
      message: copy.removeDirtyConfirm.replace('{path}', source.path),
      confirmText: t.confirmPrompts.remove,
      variant: 'danger',
    })) return;
    if (dirty && sourceId) {
      setConfirmedDirtySourceIds((current) => [...new Set([...current, sourceId])]);
    }
    setSources((current) => current.filter((entry) => entry !== source));
    setError(null);
    if (replacement?.id === sourceId) setReplacement(null);
  };

  const setPrimary = (index: number): void => {
    setSources((current) => current.map((source, sourceIndex) => ({
      ...source,
      role: sourceIndex === index ? 'primary' : 'additional',
      access: sourceIndex === index ? 'read_write' : source.access,
    })));
  };

  const setAccess = async (index: number, access: 'read_only' | 'read_write'): Promise<void> => {
    const target = sources[index];
    if (access === 'read_write') {
      if (!await requestConfirm({
        title: t.confirmPrompts.allowWriting,
        message: copy.promoteConfirm.replace('{path}', target.path),
        confirmText: t.confirmPrompts.allowWriting,
        variant: 'warning',
      })) return;
    }
    setSources((current) => current.map((source) => (
      source === target ? { ...source, access } : source
    )));
  };

  const handleDelete = async (): Promise<void> => {
    if (!await requestConfirm({
      title: t.confirmPrompts.deleteProject,
      message: copy.deleteConfirm,
      confirmText: t.common.delete,
      variant: 'danger',
    })) return;
    setBusy(true);
    setError(null);
    try {
      const result = await deleteProject(projectId);
      if (!result?.deleted) {
        setError(copy.deleteErrors.NOT_FOUND);
        return;
      }
      onSaved?.(null);
      onClose();
    } catch (reason) {
      const code = (reason as { code?: unknown } | null)?.code;
      const known = typeof code === 'string' && Object.hasOwn(copy.deleteErrors, code);
      setError(known ? copy.deleteErrors[code as keyof typeof copy.deleteErrors] : copy.deleteErrors.fallback);
      logger.warn('Project delete failed', { error: String(reason) });
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 flex items-center justify-center bg-black/60 p-4"
      style={{ zIndex: Z_LAYERS.projectSettingsModal }}
      role="dialog"
      aria-modal="true"
      aria-label={copy.title}
    >
      <div className="flex max-h-[86vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-zinc-700 bg-zinc-950 shadow-md dark:shadow-2xl">
        <header className="flex items-center gap-2 border-b border-zinc-800 px-4 py-3">
          <Settings2 className="h-4 w-4 text-badge-accent" />
          <h2 className="flex-1 text-sm font-semibold text-zinc-100">{copy.title}</h2>
          <button type="button" onClick={onClose} aria-label={copy.close}><X className="h-4 w-4 text-zinc-400" /></button>
        </header>
        <div className="grid grid-cols-1 gap-4 overflow-y-auto p-4 text-xs">
          <label className="grid gap-1 text-zinc-400">
            {copy.name}
            <input value={name} onChange={(event) => setName(event.target.value)} className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-100" />
          </label>
          <label className="grid gap-1 text-zinc-400">
            {copy.description}
            <textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={2} className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-100" />
          </label>
          <label className="grid gap-1 text-zinc-400">
            <span>{copy.memoryPolicyLabel}</span>
            <select
              aria-label={copy.memoryPolicyLabel}
              value={memoryPolicy}
              onChange={(event) => setMemoryPolicy(event.target.value as ProjectMemoryPolicy)}
              className="rounded-md border border-zinc-700 bg-zinc-900 px-3 py-2 text-zinc-100"
            >
              <option value="default">{copy.memoryPolicyDefault}</option>
              <option value="space_only">{copy.memoryPolicySpaceOnly}</option>
              <option value="isolated">{copy.memoryPolicyIsolated}</option>
            </select>
            <span className="text-[11px] text-zinc-500">
              {memoryPolicy === 'isolated'
                ? copy.memoryPolicyIsolatedDesc
                : memoryPolicy === 'space_only'
                  ? copy.memoryPolicySpaceOnlyDesc
                  : copy.memoryPolicyDefaultDesc}
            </span>
          </label>
          <section className="grid grid-cols-1 gap-2">
            <div className="grid grid-cols-1 gap-2">
              <div>
                <h3 className="font-medium text-zinc-200">{copy.sourceFolders}</h3>
                <p className="text-[11px] text-zinc-500">{copy.sourcePolicy}</p>
              </div>
              {usesManualSourcePath ? (
                <div className="flex min-w-0 items-center gap-1">
                  <input
                    ref={addPathInput}
                    aria-label={copy.sourcePathAria}
                    placeholder={copy.sourcePathPlaceholder}
                    value={sourcePath}
                    onChange={(event) => setSourcePath(event.target.value)}
                    className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-100"
                  />
                  <button
                    type="button"
                    onClick={() => { void chooseFolder(); }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-700 px-2 py-1 text-zinc-300 hover:bg-zinc-800 disabled:opacity-50"
                  >
                    <FolderPlus className="h-3.5 w-3.5" /> {copy.addFolder}
                  </button>
                </div>
              ) : (
                <button type="button" onClick={() => { void chooseFolder(); }} className="inline-flex justify-self-start items-center gap-1 rounded-md border border-zinc-700 px-2 py-1 text-zinc-300 hover:bg-zinc-800">
                  <FolderPlus className="h-3.5 w-3.5" /> {copy.addFolder}
                </button>
              )}
            </div>
            {sources.map((source, index) => (
              <div key={source.id ?? `${source.path}-${index}`} data-testid="project-source-row" className="grid min-w-0 grid-cols-1 gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 p-3">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="min-w-0 truncate text-zinc-200" title={formatPathForDisplay(source.path)}>{formatPathForDisplay(source.path)}</span>
                      {source.role === 'primary' && <span className="shrink-0 rounded bg-violet-500/15 px-1.5 py-0.5 text-[10px] text-badge-accent">{copy.primaryBadge}</span>}
                    </div>
                    <span className={source.trustState === 'trusted' ? 'text-[10px] text-zinc-500' : 'text-[10px] text-badge-danger'}>
                      {source.trustState === 'trusted' ? copy.trusted : copy.blocked}
                    </span>
                  </div>
                  {source.trustState !== 'trusted' && (
                    <Button size="sm" variant="secondary" onClick={() => {
                      if (usesManualSourcePath && source.id) {
                        setReplacement({ id: source.id, path: foldHomePrefixForDisplay(source.path) });
                      } else {
                        void chooseFolder(source);
                      }
                    }}>{copy.reselect}</Button>
                  )}
                  {(source.role !== 'primary' || source.trustState !== 'trusted') && (
                    <Button size="sm" variant="ghost" onClick={() => remove(index)} className="shrink-0 hover:text-badge-danger">{copy.remove}</Button>
                  )}
                </div>
                {replacement && replacement.id === source.id && (
                  <div className="flex min-w-0 items-center gap-2">
                    <input
                      aria-label={copy.reselect}
                      value={replacement.path}
                      onChange={(event) => setReplacement({ ...replacement, path: event.target.value })}
                      className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-1 text-zinc-100"
                    />
                    <Button size="sm" disabled={!replacement.path.trim()} onClick={() => chooseFolder(source)}>
                      {copy.reselectConfirm}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setReplacement(null)}>{copy.cancel}</Button>
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <select
                    aria-label={copy.sourceAccessAria.replace('{path}', formatPathForDisplay(source.path))}
                    value={source.access}
                    disabled={source.role === 'primary'}
                    onChange={(event) => setAccess(index, event.target.value as 'read_only' | 'read_write')}
                    className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-zinc-300 disabled:opacity-60"
                  >
                    <option value="read_only">{copy.readOnly}</option>
                    <option value="read_write">{copy.readWrite}</option>
                  </select>
                  {source.role !== 'primary' && (
                    <button type="button" onClick={() => setPrimary(index)} className="rounded border border-zinc-700 px-2 py-1 text-zinc-300 hover:bg-zinc-800">{copy.setPrimary}</button>
                  )}
                </div>
              </div>
            ))}
            {detail && !primary && <p className="text-badge-danger">{copy.primaryRequired}</p>}
          </section>
          <div className="flex items-start gap-2 rounded-md border border-badge-warning/20 bg-amber-500/5 p-2 text-badge-warning">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {copy.immutableRun}
          </div>
          {error && <p role="alert" className="rounded-md bg-rose-500/10 p-2 text-badge-danger">{error}</p>}
        </div>
        <footer className="flex items-center gap-2 border-t border-zinc-800 px-4 py-3">
          <button type="button" onClick={() => { void handleDelete(); }} className="inline-flex items-center gap-1 text-badge-danger hover:text-badge-danger">
            <Trash2 className="h-3.5 w-3.5" /> {copy.deleteProject}
          </button>
          <span className="flex-1" />
          <button type="button" onClick={onClose} className="rounded-md border border-zinc-700 px-3 py-1.5 text-zinc-300">{copy.cancel}</button>
          <button type="button" disabled={busy || !primary || !name.trim()} onClick={() => { void save(); }} className="inline-flex items-center gap-1 rounded-md bg-violet-600 px-3 py-1.5 font-medium text-white disabled:opacity-50">
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} {copy.save}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
};
