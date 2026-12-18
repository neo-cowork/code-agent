// ============================================================================
// DevServerLauncher - V2-A
// ----------------------------------------------------------------------------
// 模态：选项目目录 → 探测框架 → 启动 dev server → 等 ready → openLivePreview
//
// 状态机：
//   idle       初始 / 用户选错回到这里
//   detecting  IPC detectFramework 飞行中
//   detected   有 detection 结果（可能 supported=false）
//   starting   IPC startDevServer 已发，等 waitDevServerReady
//   ready      已拿到 URL（一闪而过 → 关闭模态 + openLivePreview）
//   failed     启动失败 / 探测失败
// ============================================================================

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { FolderOpen, Loader2, Play, AlertCircle, CheckCircle2 } from 'lucide-react';
import { useI18n, type Translations } from '../../hooks/useI18n';
import { useAppStore } from '../../stores/appStore';
import { Button, Modal } from '../primitives';
import { invokeDomain } from '../../services/ipcService';
import { pickNativeDirectory } from '../../services/tauriPluginFacade';
import { Z_LAYERS } from '../../styles/zLayers';
import { IPC_DOMAINS } from '@shared/ipc';
import { isTauriMode, isWebMode } from '../../utils/platform';
import type {
  DevServerLogEntry,
  DevServerSession,
  FrameworkDetectionResult,
} from '@shared/livePreview/devServer';

type LauncherStatus = 'idle' | 'detecting' | 'detected' | 'starting' | 'ready' | 'failed';

type LauncherCopy = Translations['previewWorkspace']['launcher'];

interface LauncherState {
  status: LauncherStatus;
  projectPath: string;
  detection: FrameworkDetectionResult | null;
  session: DevServerSession | null;
  logs: DevServerLogEntry[];
  error: keyof LauncherCopy['errors'] | null;
}

const INITIAL: LauncherState = {
  status: 'idle',
  projectPath: '',
  detection: null,
  session: null,
  logs: [],
  error: null,
};

async function pickDirectory(initial: string, { pickerTitle, pathPrompt }: LauncherCopy): Promise<string | null> {
  if (isTauriMode()) {
    return pickNativeDirectory({ title: pickerTitle });
  }
  if (isWebMode()) {
    return window.prompt(pathPrompt, initial)?.trim() || null;
  }
  return null;
}

export const DevServerLauncher: React.FC = () => {
  const { t } = useI18n();
  const copy = t.previewWorkspace.launcher;
  const folderId = useId();
  const open = useAppStore((s) => s.devServerLauncherOpen);
  const closeModal = useAppStore((s) => s.closeDevServerLauncher);
  const openLivePreview = useAppStore((s) => s.openLivePreview);

  const [state, setState] = useState<LauncherState>(INITIAL);
  const logTailRef = useRef<HTMLDivElement>(null);

  // 模态打开时重置；关掉时不重置（避免 close 动画期间布局抖动）
  useEffect(() => {
    if (open) setState(INITIAL);
  }, [open]);

  // logs 自动滚到底
  useEffect(() => {
    logTailRef.current?.scrollTo({ top: logTailRef.current.scrollHeight });
  }, [state.logs]);

  const handlePickDir = useCallback(async () => {
    let picked: string | null;
    try {
      picked = await pickDirectory(state.projectPath, copy);
    } catch {
      setState((s) => ({ ...s, status: 'failed', error: 'pick' }));
      return;
    }

    if (!picked) return;
    setState((s) => ({ ...s, status: 'detecting', projectPath: picked, detection: null, error: null }));
    try {
      const detection = await invokeDomain<FrameworkDetectionResult>(
        IPC_DOMAINS.LIVE_PREVIEW,
        'detectFramework',
        { path: picked },
      );
      setState((s) => ({ ...s, status: 'detected', detection }));
    } catch {
      setState((s) => ({
        ...s,
        status: 'failed',
        error: 'detect',
      }));
    }
  }, [state.projectPath, copy]);

  const handleStart = useCallback(async () => {
    if (!state.detection?.supported) return;
    setState((s) => ({ ...s, status: 'starting', error: null, logs: [] }));

    let session: DevServerSession;
    try {
      session = await invokeDomain<DevServerSession>(
        IPC_DOMAINS.LIVE_PREVIEW,
        'startDevServer',
        { path: state.projectPath },
      );
    } catch {
      setState((s) => ({
        ...s,
        status: 'failed',
        error: 'start',
      }));
      return;
    }

    setState((s) => ({ ...s, session }));

    // 边等 ready 边轮询 logs（每 500ms），让用户看到 vite 启动过程
    const logsTimer = setInterval(async () => {
      try {
        const logs = await invokeDomain<DevServerLogEntry[]>(
          IPC_DOMAINS.LIVE_PREVIEW,
          'getDevServerLogs',
          { sessionId: session.sessionId },
        );
        setState((s) => (s.session?.sessionId === session.sessionId ? { ...s, logs } : s));
      } catch {
        /* 不影响 ready 等待 */
      }
    }, 500);

    try {
      const { url } = await invokeDomain<{ url: string }>(
        IPC_DOMAINS.LIVE_PREVIEW,
        'waitDevServerReady',
        { sessionId: session.sessionId },
      );
      clearInterval(logsTimer);
      setState((s) => ({ ...s, status: 'ready' }));
      // 关掉模态 + 开 live preview tab
      openLivePreview(url, session.sessionId);
      setTimeout(closeModal, 200); // 让 ready 状态闪一下，UX 反馈
    } catch {
      clearInterval(logsTimer);
      // 拿一次最终 logs 给用户看
      try {
        const logs = await invokeDomain<DevServerLogEntry[]>(
          IPC_DOMAINS.LIVE_PREVIEW,
          'getDevServerLogs',
          { sessionId: session.sessionId },
        );
        setState((s) => ({
          ...s,
          status: 'failed',
          logs,
          error: 'ready',
        }));
      } catch {
        setState((s) => ({
          ...s,
          status: 'failed',
          error: 'ready',
        }));
      }
    }
  }, [state.detection, state.projectPath, openLivePreview, closeModal]);

  const handleCancel = useCallback(async () => {
    if (state.session && (state.status === 'starting' || state.status === 'failed')) {
      try {
        await invokeDomain(IPC_DOMAINS.LIVE_PREVIEW, 'stopDevServer', {
          sessionId: state.session.sessionId,
        });
      } catch {
        /* swallow */
      }
    }
    closeModal();
  }, [state.session, state.status, closeModal]);

  const detection = state.detection;
  const supported = detection?.supported ?? false;

  return (
    <Modal
      isOpen={open}
      onClose={handleCancel}
      title={copy.title}
      size="xl"
      zIndex={Z_LAYERS.devServerModal}
      headerIcon={<Play className="h-4 w-4 text-badge-success" />}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={handleCancel}>
            {t.common.cancel}
          </Button>
          <button
            type="button"
            onClick={handleStart}
            disabled={!supported || state.status === 'starting' || state.status === 'ready'}
            className="flex items-center gap-1.5 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-40"
            data-testid="dev-server-launcher-start"
          >
            {state.status === 'starting' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            {state.status === 'ready' ? copy.ready : copy.start}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {/* 1. 选目录 */}
          <div>
            <label htmlFor={folderId} className="mb-1 block text-[10px] uppercase tracking-wider text-zinc-500">
              {copy.projectFolder}
            </label>
            <div className="flex gap-2">
              <input
                id={folderId}
                type="text"
                readOnly
                value={state.projectPath}
                placeholder={copy.folderPlaceholder}
                className="flex-1 min-w-0 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-200 placeholder:text-zinc-600"
              />
              <button
                type="button"
                onClick={handlePickDir}
                disabled={state.status === 'detecting' || state.status === 'starting'}
                className="flex items-center gap-1.5 rounded-md border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-200 hover:bg-white/[0.06] disabled:opacity-50"
                data-testid="dev-server-launcher-pick"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {copy.chooseFolder}
              </button>
            </div>
          </div>

          {/* 2. 探测结果 */}
          {state.status === 'detecting' && (
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {copy.detecting}
            </div>
          )}
          {detection && state.status !== 'detecting' && (
            <div
              className={`rounded-md border px-3 py-2 text-xs ${
                supported
                  ? 'border-badge-success/40 bg-emerald-950/20 text-badge-success'
                  : 'border-badge-warning/40 bg-amber-950/20 text-badge-warning'
              }`}
              data-testid="dev-server-launcher-detection"
            >
              <div className="flex items-center gap-2">
                {supported ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <AlertCircle className="h-3.5 w-3.5" />
                )}
                <span className="font-medium">{detection.framework === 'unknown' ? copy.unknownFramework : detection.framework}</span>
                <span className="text-zinc-400">·</span>
                <span className="text-zinc-400">{detection.packageManager}</span>
                {detection.devScript && (
                  <>
                    <span className="text-zinc-400">·</span>
                    <code className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                      {detection.devScript}
                    </code>
                  </>
                )}
              </div>
              {!detection.supported && (
                <div className="mt-1.5 text-[11px] leading-relaxed text-zinc-300">{copy.unsupported[detection.reasonCode]}</div>
              )}
            </div>
          )}

          {/* 3. 启动状态 + 日志 */}
          {(state.status === 'starting' || state.status === 'failed' || state.logs.length > 0) && (
            <div>
              <div className="mb-1 flex items-center justify-between text-[10px] uppercase tracking-wider text-zinc-500">
                <span>{state.status === 'starting' ? copy.starting : copy.logs}</span>
                {state.session && (
                  <code className="text-[10px] text-zinc-600">
                    {state.session.sessionId.slice(0, 8)}
                  </code>
                )}
              </div>
              <div
                ref={logTailRef}
                className="max-h-40 overflow-y-auto rounded-md border border-zinc-800 bg-zinc-950 p-2 font-mono text-[10px] leading-relaxed text-zinc-400"
                data-testid="dev-server-launcher-logs"
              >
                {state.logs.length === 0 ? (
                  <span className="text-zinc-600">{state.status === 'starting' ? copy.waitingForLogs : copy.noLogs}</span>
                ) : (
                  state.logs.slice(-50).map((log, i) => (
                    <div
                      key={`${log.ts}-${i}`}
                      className={log.stream === 'stderr' ? 'text-badge-danger' : ''}
                    >
                      {log.line}
                    </div>
                  ))
                )}
              </div>
              {state.error && (
                <div className="mt-1.5 text-[11px] text-badge-danger" data-testid="dev-server-launcher-error">
                  {copy.errors[state.error]}
                </div>
              )}
            </div>
          )}
      </div>
    </Modal>
  );
};

export default DevServerLauncher;
