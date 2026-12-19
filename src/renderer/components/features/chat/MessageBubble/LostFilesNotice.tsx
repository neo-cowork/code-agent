// 命令弄丢了原有文件时的提示：删了哪些、改了哪些，一点恢复。没动到原有文件就什么都不显示。

import React, { useCallback, useEffect, useState } from 'react';
import { Check, Loader2, Undo2 } from 'lucide-react';
import type { LostFileRecord, RestoreLostFilesResult } from '@shared/contract/fileRestore';
import { IPC_DOMAINS } from '@shared/ipc';
import ipcService from '../../../../services/ipcService';
import { toast } from '../../../../hooks/useToast';
import { useI18n } from '../../../../hooks/useI18n';
import { interpolatePlural } from '../../../../i18n/interpolate';
import { formatDisplayPath } from '../../../../utils/displayPath';

const SHOWN_FILES = 5;

interface LostFilesNoticeProps {
  sessionId: string;
  /** 这一轮的时间范围：本轮开始到下一轮开始。后台任务收尾晚，所以不用本轮的结束时间。 */
  startTime: number;
  nextTurnStartTime?: number;
  /** 还在跑时不查，跑完查一次。 */
  running: boolean;
  /** 这一轮的节点数：后台任务晚收尾时会多出节点，跟着再查一次。 */
  revision?: number;
}

export const LostFilesNotice: React.FC<LostFilesNoticeProps> = ({ sessionId, startTime, nextTurnStartTime, running, revision }) => {
  const { t } = useI18n();
  const [records, setRecords] = useState<LostFileRecord[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (running) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await ipcService.invokeDomain<LostFileRecord[]>(IPC_DOMAINS.SESSION, 'listLostFiles', { sessionId });
        if (cancelled || !Array.isArray(list)) return;
        setRecords(list.filter(({ createdAt }) => createdAt >= startTime && createdAt < (nextTurnStartTime ?? Infinity)));
      } catch {
        // 查不到只影响这条提示
      }
    })();
    return () => { cancelled = true; };
  }, [nextTurnStartTime, revision, running, sessionId, startTime]);

  const restore = useCallback(async () => {
    setBusy(true);
    let failed = 0;
    try {
      const next = new Map(records.map((record) => [record.id, record]));
      const unrestored = records.filter((record) => record.files.some((file) => !file.restored));
      // 同一个文件可能先后留过两版：恢复从晚到早，最后落在最早的原件上；换回时顺序相反
      for (const record of unrestored.length > 0 ? [...unrestored].reverse() : records) {
        const result = await ipcService.invokeDomain<RestoreLostFilesResult>(
          IPC_DOMAINS.SESSION, 'restoreLostFiles', { sessionId, recordId: record.id },
        );
        failed += result.record ? result.failed.length : record.files.length;
        if (result.record) next.set(record.id, result.record);
      }
      setRecords([...next.values()]);
      if (failed > 0) toast.error(interpolatePlural(t.turnDiff.lostRestoreFailed, failed));
    } catch (error) {
      toast.error(t.turnDiff.undoToastFailed.replace('{message}', error instanceof Error ? error.message : String(error)));
    } finally {
      setBusy(false);
    }
  }, [records, sessionId, t]);

  const allFiles = records.flatMap((record) => record.files.map((file) => ({ ...file, key: `${record.root}/${file.path}` })));
  if (allFiles.length === 0) return null;
  const files = [...new Map(allFiles.map((file) => [file.key, file])).values()];
  const deleted = files.filter((file) => file.kind === 'deleted').length;
  const overwritten = files.length - deleted;
  const allRestored = allFiles.every((file) => file.restored);
  const canSwapBack = allFiles.some((file) => file.swappable);

  return (
    <div data-testid="lost-files-notice" className="mt-2 rounded-lg border border-zinc-700 bg-zinc-900/40 px-3 py-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 text-xs text-zinc-200">
          {[
            deleted > 0 && interpolatePlural(t.turnDiff.lostDeleted, deleted),
            overwritten > 0 && interpolatePlural(t.turnDiff.lostOverwritten, overwritten),
          ].filter(Boolean).join(t.turnDiff.lostSeparator)}
        </div>
        {allRestored && (
          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap px-2 py-0.5 text-xs text-badge-success">
            <Check className="h-3 w-3" />
            {t.turnDiff.lostRestored}
          </span>
        )}
        {(!allRestored || canSwapBack) && (
          <button
            type="button"
            onClick={() => void restore()}
            disabled={busy || running}
            className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-2 py-0.5 text-xs text-zinc-400 transition-colors hover:bg-zinc-700 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Undo2 className="h-3 w-3" />}
            <span>{allRestored ? t.turnDiff.lostSwapBack : t.turnDiff.lostRestore}</span>
          </button>
        )}
      </div>
      <ul className="mt-1 space-y-0.5">
        {files.slice(0, SHOWN_FILES).map((file) => (
          <li key={file.key} title={formatDisplayPath(file.path)} className="truncate font-mono text-[11px] text-zinc-400">
            {formatDisplayPath(file.path, 56)}
            {deleted > 0 && overwritten > 0 && (
              <span className="ml-2 font-sans text-zinc-500">{file.kind === 'deleted' ? t.turnDiff.lostKindDeleted : t.turnDiff.lostKindChanged}</span>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-1 text-[11px] text-zinc-500">
        {files.length > SHOWN_FILES && interpolatePlural(t.turnDiff.lostMore, files.length - SHOWN_FILES)}
        {t.turnDiff.lostHint}
      </div>
    </div>
  );
};
