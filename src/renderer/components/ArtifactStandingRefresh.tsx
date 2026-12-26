// ============================================================================
// ArtifactStandingRefresh - 文件产物头部的常设刷新入口（N-ARTIFACT-STANDING-REFRESH）
// ============================================================================
// 一份文件产物挂一条常设指令 + 节奏：chip 显示节奏，失败时转为警示态（短状态常显
// 「已保留上一版」，时间与原因进 title）；点击打开设置弹窗（指令 textarea + 三个
// 节奏按钮 + 保存）。
// 保存按 getPublishInfo 的 standingRefresh.jobId 决定 createJob 还是 updateJob，
// 一个文件只挂一条常设指令。到点重写、留版本、失败回滚由 host 侧负责。
// ============================================================================

import type { ArtifactAction, DeliverablePublishInfo } from '@shared/contract/deliverable';
import { CRON_PREVIEW_RECEIPT_POLL_MS } from '@shared/constants/cronSchedule';
import { isIncompleteCronResult } from '@shared/cronRunDigest';
import { classifyCronFailure } from '@shared/utils/cronFailureClassification';
import { cronFailureSentence } from './features/cron/cronFailureNotice';
import { getLatestExecutionStatus } from './features/cron/types';
import { formatDateTime } from '../utils/formatDateTime';
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { AlertTriangle, CalendarClock } from 'lucide-react';
import { IPC_DOMAINS } from '@shared/ipc';
import type { CreateCronJobDefinition } from '@shared/contract/cron';
import {
  buildStandingRefreshJobInput,
  describeStandingRefreshSchedule,
  STANDING_REFRESH_FAILURE,
  standingRefreshNeedsCheck,
  type StandingRefreshCadence,
  type StandingRefreshJobView,
} from '@shared/artifactStandingRefresh';
import { useI18n } from '../hooks/useI18n';
import type { Language, Translations } from '../i18n';
import { cronClient } from '../services/cronClient';
import { createLogger } from '../utils/logger';
import { Button } from './primitives/Button';
import { Modal, ModalFooter } from './primitives/Modal';

const logger = createLogger('ArtifactStandingRefresh');

const CADENCE_ORDER: StandingRefreshCadence[] = ['hourly', 'daily', 'weekly'];

function parseCadence(value: string | undefined): StandingRefreshCadence {
  return value === 'hourly' || value === 'weekly' ? value : 'daily';
}

/** 非预设节奏且用户未另选时：摘掉 scheduleType/schedule，updateJob 浅合并保留现调度。 */
function withoutSchedule(input: CreateCronJobDefinition): Omit<CreateCronJobDefinition, 'scheduleType' | 'schedule'> {
  const { scheduleType: _scheduleType, schedule: _schedule, ...rest } = input;
  return rest;
}

/** 落库的失败原因是英文原文，这里换成界面语言；认不出的不显示原文，指到运行记录。 */
function refreshFailureReason(stored: string, t: Translations, language: Language): string {
  const pv = t.previewWorkspace.preview;
  const known = STANDING_REFRESH_FAILURE;
  const restoreFailed = stored.endsWith(known.restoreFailedSuffix);
  const raw = restoreFailed ? stored.slice(0, -known.restoreFailedSuffix.length) : stored;
  let reason = pv.standingRefreshReasonOther;
  if (raw === known.noResultFileChanged) reason = pv.standingRefreshReasonFileChanged;
  else if (raw === known.noResult) reason = pv.standingRefreshReasonNoResult;
  else if (raw === known.fileMissing) reason = pv.standingRefreshReasonMissing;
  else if (raw === known.fileEmpty) reason = pv.standingRefreshReasonEmpty;
  else if (raw === known.officeBroken || raw.startsWith(known.jsonBrokenPrefix)) reason = pv.standingRefreshReasonBroken;
  else if (raw.startsWith(known.runFailedPrefix)) {
    const classified = classifyCronFailure(raw.slice(known.runFailedPrefix.length));
    if (classified.kind !== 'other') reason = cronFailureSentence(classified.kind, classified, t.cronCenter, language);
  }
  return restoreFailed ? pv.standingRefreshRestoreFailed.replace('{reason}', () => reason.replace(/[。.]$/, '')) : reason;
}

function workingDirectoryOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');
  if (index < 0) return '.';
  return index === 0 ? '/' : normalized.slice(0, index);
}

async function invokeWorkspace<T>(action: string, payload?: unknown): Promise<T> {
  const response = await window.domainAPI?.invoke<T>(IPC_DOMAINS.WORKSPACE, action, payload);
  if (!response?.success) {
    throw new Error(response?.error?.message || `Workspace action failed: ${action}`);
  }
  return response.data as T;
}

export interface ArtifactStandingRefreshHandle {
  open: () => void;
}

interface Props {
  filePath: string;
  groupingSourceSessionId?: string;
  reloadNonce?: number;
  onUpdated?: () => void;
}

export const ArtifactStandingRefresh = forwardRef<ArtifactStandingRefreshHandle, Props>(({ filePath, groupingSourceSessionId, reloadNonce: externalReload, onUpdated }, ref) => {
  const { t, language } = useI18n();
  const pv = t.previewWorkspace.preview;
  const [standingRefresh, setStandingRefresh] = useState<StandingRefreshJobView | undefined>(undefined);
  const [actions, setActions] = useState<ArtifactAction[]>([]);
  const includeActions = !!onUpdated;
  const [dialogOpen, setDialogOpen] = useState(false);
  const [instruction, setInstruction] = useState('');
  // undefined = 真实调度非预设且用户未另选（三个节奏按钮都不按，保存保留现调度）
  const [cadence, setCadence] = useState<StandingRefreshCadence | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // 常设刷新视图自带一份 getPublishInfo（与 PreviewPanel 的版本信息各取各的）：
  // 组件自治后 PreviewPanel 只需挂一行，保存成功后靠 reloadNonce 重取。
  useEffect(() => {
    let cancelled = false;
    setStandingRefresh(undefined);
    setActions([]);
    void invokeWorkspace<DeliverablePublishInfo>('getPublishInfo', { filePath, ...(includeActions && { includeActions }) })
      .then((info) => {
        if (cancelled) return;
        setStandingRefresh(info?.standingRefresh);
        setActions(info?.artifactActions ?? []);
      })
      .catch(() => { if (!cancelled) setStandingRefresh(undefined); });
    return () => { cancelled = true; };
  }, [filePath, reloadNonce, externalReload, includeActions]);

  const openDialog = useCallback(() => {
    setInstruction(standingRefresh?.instruction ?? '');
    // 预设调度按预设按按钮；非预设（Cron 中心改过）不按任何按钮；旧载荷回退 metadata cadence
    const view = describeStandingRefreshSchedule(standingRefresh?.schedule, language);
    setCadence(view?.kind === 'preset' ? view.cadence : view ? undefined : parseCadence(standingRefresh?.cadence));
    setSaveError(null);
    setDialogOpen(true);
  }, [standingRefresh, language]);

  useImperativeHandle(ref, () => ({ open: openDialog }), [openDialog]);

  const handleSave = async () => {
    const trimmed = instruction.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const jobId = standingRefresh?.jobId;
      const creationSourceId = jobId ? undefined : groupingSourceSessionId;
      if (/\.html?$/i.test(filePath)) {
        await cronClient.saveArtifactRefresh({
          filePath, jobId, instruction: trimmed, cadence, language,
          ...(creationSourceId ? { groupingSourceSessionId: creationSourceId } : {}),
        });
      } else {
        const input = buildStandingRefreshJobInput(
          { path: filePath, instruction: trimmed, cadence: cadence ?? parseCadence(standingRefresh?.cadence) },
          workingDirectoryOf(filePath),
          undefined,
          creationSourceId,
        );
        if (jobId) {
          // 未另选节奏（非预设调度）：不带 scheduleType/schedule，host 浅合并保留现调度
          const updated = await cronClient.updateJob(jobId, cadence === undefined ? withoutSchedule(input) : input);
          if (!updated) throw new Error('Standing refresh job was not found');
        } else {
          await cronClient.createJob(input);
        }
      }
      setDialogOpen(false);
      setReloadNonce((nonce) => nonce + 1);
    } catch (err) {
      logger.error('Failed to save standing refresh', err);
      setSaveError(pv.standingRefreshSaveFailed);
    } finally {
      setSaving(false);
    }
  };

  const cadenceLabel = (option: StandingRefreshCadence) => (
    option === 'hourly' ? pv.standingRefreshCadenceHourly
      : option === 'weekly' ? pv.standingRefreshCadenceWeekly
        : pv.standingRefreshCadenceDaily
  );
  // chip 节奏词：预设沿用 Hourly/Daily/Weekly；非预设用任务真实调度的人话标签
  //（每 5 分钟 / Every 5 minutes）；旧载荷（无 schedule）回退 metadata cadence。
  const scheduleView = describeStandingRefreshSchedule(standingRefresh?.schedule, language);
  const cadenceText = scheduleView?.kind === 'preset'
    ? cadenceLabel(scheduleView.cadence)
    : scheduleView?.kind === 'custom'
      ? scheduleView.label
      : cadenceLabel(parseCadence(standingRefresh?.cadence));
  const chipLabel = standingRefresh
    ? pv.standingRefreshChip.replace('{cadence}', cadenceText)
    : pv.standingRefreshSetup;
  const failure = standingRefresh?.lastRefreshFailed;
  // 失败态 chip 只放短状态（不含时间——长标签撞上 max-w 会被截掉「已保留上一版」）；
  // 时间与原因都进 title；zh/en 使用同一 24 小时时间格式。
  const needsCheck = standingRefreshNeedsCheck(failure?.reason);
  const failureChipLabel = needsCheck ? pv.standingRefreshUnfinishedChip : pv.standingRefreshFailedChip;
  const failureTime = failure ? formatDateTime(failure.at, language) : undefined;

  return (
    <>
      <button /* ds-allow:button: 文件头部紧凑 chip，Button primitive 的固定 padding 会撑高头部行 */
        type="button"
        onClick={openDialog}
        data-testid="artifact-standing-refresh-chip"
        aria-label={failure ? failureChipLabel : chipLabel}
        title={failure
          ? (needsCheck ? pv.standingRefreshUnfinishedDetail : pv.standingRefreshFailedDetail)
            .replace('{time}', failureTime ?? '')
            .replace('{reason}', () => refreshFailureReason(failure.reason, t, language))
          : chipLabel}
        className={`inline-flex ${failure ? '' : 'max-w-96'} items-center gap-1 rounded border px-1.5 py-0.5 text-xs transition-colors ${
          failure
            ? 'border-badge-warning/40 bg-badge-warning/10 text-badge-warning'
            : 'border-white/[0.08] text-zinc-400 hover:text-zinc-200'
        }`}
      >
        {failure
          ? <AlertTriangle className="h-3 w-3 shrink-0" />
          : <CalendarClock className="h-3 w-3 shrink-0" />}
        <span className={failure ? undefined : 'truncate'}>{failure ? failureChipLabel : chipLabel}</span>
      </button>

      {onUpdated && (
        <ArtifactButtons
          filePath={filePath}
          actions={actions}
          onSettled={(refresh) => {
            setReloadNonce((nonce) => nonce + 1);
            if (refresh) onUpdated();
          }}
        />
      )}

      <Modal
        isOpen={dialogOpen}
        onClose={() => setDialogOpen(false)}
        title={pv.standingRefreshDialogTitle}
        size="md"
        footer={(
          <ModalFooter
            onCancel={() => setDialogOpen(false)}
            onConfirm={() => { void handleSave(); }}
            confirmText={pv.standingRefreshSave}
            confirmDisabled={saving || !instruction.trim()}
          />
        )}
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="standing-refresh-instruction" className="mb-1 block text-xs text-zinc-400">
              {pv.standingRefreshInstructionLabel}
            </label>
            <textarea
              id="standing-refresh-instruction"
              data-modal-autofocus={true}
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              rows={4}
              placeholder={pv.standingRefreshInstructionPlaceholder}
              className="w-full rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-sm text-zinc-200 placeholder:text-zinc-600 focus:border-badge-info focus:outline-none"
            />
          </div>
          <div>
            <span className="mb-1 block text-xs text-zinc-400">{pv.standingRefreshCadenceLabel}</span>
            <div className="flex gap-2" role="group" aria-label={pv.standingRefreshCadenceLabel}>
              {CADENCE_ORDER.map((option) => (
                <Button
                  key={option}
                  size="sm"
                  variant={option === cadence ? 'primary' : 'secondary'}
                  aria-pressed={option === cadence}
                  onClick={() => setCadence(option)}
                >
                  {cadenceLabel(option)}
                </Button>
              ))}
            </div>
            {/* 真实调度非预设：不按任何按钮，展示现节奏；不另选就保存则保持它 */}
            {scheduleView?.kind === 'custom' && (
              <p className="mt-1.5 text-xs text-zinc-500" data-testid="standing-refresh-current-schedule">
                {pv.standingRefreshCurrentSchedule.replace('{schedule}', scheduleView.label)}
              </p>
            )}
          </div>
          <p className="text-xs text-zinc-500">{pv.standingRefreshTargetHint}</p>
          {saveError && (
            <p className="text-xs text-badge-danger" data-testid="standing-refresh-save-error">{saveError}</p>
          )}
        </div>
      </Modal>
    </>
  );
});

function ArtifactButtons({ filePath, actions, onSettled }: {
  filePath: string;
  actions: ArtifactAction[];
  onSettled: (refresh: boolean) => void;
}) {
  const { t, language } = useI18n();
  const pv = t.previewWorkspace.preview;
  const [selected, setSelected] = useState<ArtifactAction>();
  const [running, setRunning] = useState<ArtifactAction>();
  const [receipt, setReceipt] = useState<{ name: string; status: string }>();
  const busy = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const label = (action: ArtifactAction) => action.kind === 'refresh' ? pv.artifactUpdate : pv.artifactRun;

  const confirm = async () => {
    if (!selected || busy.current) return;
    busy.current = true;
    setRunning(selected);
    setSelected(undefined);
    const { jobId, name, revision, kind, updatedAt } = selected;
    try {
      const info = await invokeWorkspace<DeliverablePublishInfo>('getPublishInfo', { filePath, includeActions: true });
      const current = info.artifactActions?.some(action => action.kind === kind && action.jobId === jobId
        && action.revision === revision && action.updatedAt === updatedAt && action.name === name);
      if (!mounted.current) return;
      let result = current ? await cronClient.triggerJob(jobId, { filePath, kind, revision, updatedAt }) : null;
      // A cloud trigger can acknowledge a run before its terminal event.
      // Keep the button locked and follow that exact execution, never the latest one.
      while (result?.jobId === jobId && (result.status === 'running' || result.status === 'pending')) {
        const executionId = result.id;
        await new Promise(resolve => setTimeout(resolve, CRON_PREVIEW_RECEIPT_POLL_MS));
        if (!mounted.current) return;
        const runs = await cronClient.getExecutions(jobId);
        result = runs.find(run => run.id === executionId) ?? null;
      }
      if (result?.jobId !== jobId) {
        setReceipt({ name, status: pv.artifactChanged });
      } else if (kind === 'task' || result.status !== 'completed' || isIncompleteCronResult(result.result)) {
        const { label: outcome } = getLatestExecutionStatus(result, t.cronCenter, t.cronWakeCadence);
        setReceipt({ name, status: `${outcome} · ${formatDateTime(result.completedAt ?? result.scheduledAt, language)}` });
      }
    } catch {
      setReceipt({ name, status: pv.artifactFailed });
    } finally {
      busy.current = false;
      if (mounted.current) {
        setRunning(undefined);
        onSettled(kind === 'refresh');
      }
    }
  };

  return (
    <>
      {actions.map(action => (
        <Button key={action.kind} size="sm" variant="secondary" disabled={!!running}
          loading={running?.kind === action.kind} onClick={() => setSelected(action)}>
          {label(action)}
        </Button>
      ))}
      <Modal isOpen={!!selected} title={selected ? label(selected) : ''} onClose={() => setSelected(undefined)}
        footer={<ModalFooter onCancel={() => setSelected(undefined)} onConfirm={() => void confirm()} confirmText={pv.artifactConfirm} />}>
        <p className="break-words">{selected?.name}</p>
      </Modal>
      <Modal isOpen={!!receipt} title={receipt?.status ?? ''} onClose={() => setReceipt(undefined)}
        footer={<Button onClick={() => setReceipt(undefined)}>{t.common.close}</Button>}>
        <p role="status" className="break-words">{receipt?.name}</p>
      </Modal>
    </>
  );
}
