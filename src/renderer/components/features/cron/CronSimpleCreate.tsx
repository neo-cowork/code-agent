// ============================================================================
// CronSimpleCreate —— 「添加自动化」默认创建流（三件套 A3）。
// 目标（自然语言）+ 人话频率 + 原生时间控件，前端确定性编译成 cron/every/at，
// 不走 LLM；聊天侧 /schedule 的 LLM 解析入口保持不变。
// ============================================================================

import { CRON_PREAPPROVAL_CHANGED } from '@shared/cronPreapproval';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CronJobDefinition } from '@shared/contract';
import type { RolePanelEntry } from '@shared/contract/roleAssets';
import { isRoleBoundCronJob } from '@shared/cronRoleBinding';
import type { Project } from '@shared/contract/project';
import { suggestCronStaggerMinute } from '@shared/cronStagger';
import { CRON_URGENCY_CRITERIA } from '@shared/constants';
import { Button } from '../../primitives/Button';
import { FormField } from '../../composites/FormField';
import { Input } from '../../primitives/Input';
import { DateTimeInput24, TimeInput24 } from '../../primitives';
import { Select } from '../../primitives/Select';
import { Textarea } from '../../primitives/Textarea';
import { useCronStore } from '../../../stores/cronStore';
import { interpolate } from '../../../i18n/interpolate';
import { useI18n } from '../../../hooks/useI18n';
import { listProjects } from '../../../services/projectClient';
import { getProjectDisplayName } from '../../../utils/projectDisplayName';
import { useLocalizeRole } from '../../../hooks/useLocalizeRole';
import { listRoles } from '../../../services/rolesClient';
import { buildCronJobInput, createDefaultCronJobDraft, type CronJobDraft } from './types';
import { CronRunsOnSelector } from './CronRunsOnSelector';
import { CronWorkingFolderRow } from './CronWorkingFolderRow';
import { CronResultChannelField } from './CronResultChannel';
import { CronRunBudgetField } from './CronRunBudgetField';
import { showCronLoginWallWarning } from './cronLoginWallNotice';
import { CLOUD_ROLE_BOUND_ERROR } from './CronCloudRoleRestriction';
import { CRON_CLOUD_NOT_CONFIGURED } from '@shared/constants/cronErrors';
import { CronCloudCreateNotice } from './CronCloudCreateNotice';
import {
  readSimpleCronEditorDraft,
  stashCronEditorDraft,
  stashSimpleCronEditorDraft,
  type SimpleCronEditorDraft,
} from './cronEditorDraftStash';
import { openCloudCronSettings } from '../../../utils/cronCloudSettingsNavigation';
import { SavedRoutineRestate } from './SavedRoutineRestate';
import { PendingRoutineRestate } from './PendingRoutineRestate';
import { parseSchedulePeriodWords } from './schedulePeriodWords';
import { usePendingRoutineGate, type PendingRoutineSave } from './usePendingRoutineGate';

export type SimpleFrequency = 'daily' | 'weekdays' | 'weekly' | 'hourly' | 'once';

export interface SimpleScheduleInput {
  freq: SimpleFrequency;
  /** HH:MM（daily/weekdays/weekly） */
  time: string;
  /** cron day-of-week 0-6，0=周日（weekly） */
  weekday: string;
  /** 间隔小时数（hourly） */
  intervalHours: string;
  /** datetime-local 值（once） */
  onceAt: string;
}

/** 人话频率 → CronJobDraft 调度字段。纯函数，确定性编译。 */
export function compileSimpleSchedule(input: SimpleScheduleInput): Partial<CronJobDraft> {
  const [hourStr = '9', minuteStr = '0'] = input.time.split(':');
  const hour = Number(hourStr);
  const minute = Number(minuteStr);
  switch (input.freq) {
    case 'daily':
      return { scheduleType: 'cron', cronExpression: `${minute} ${hour} * * *` };
    case 'weekdays':
      return { scheduleType: 'cron', cronExpression: `${minute} ${hour} * * 1-5` };
    case 'weekly':
      return { scheduleType: 'cron', cronExpression: `${minute} ${hour} * * ${input.weekday}` };
    case 'hourly':
      return { scheduleType: 'every', everyInterval: input.intervalHours, everyUnit: 'hours' };
    case 'once':
      return { scheduleType: 'at', atDatetime: input.onceAt };
  }
}

/** compileSimpleSchedule 的逆：只认 `M H * * D`（D = * / 1-5 / 单个 0-6），其余返回 null。 */
export function decompileSimpleSchedule(
  expression: string,
): { freq: 'daily' | 'weekdays' | 'weekly'; time: string; weekday: string } | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [m, h, dom, mon, dow] = fields;
  if (!/^\d{1,2}$/.test(m) || !/^\d{1,2}$/.test(h) || dom !== '*' || mon !== '*') return null;
  const minute = Number(m);
  const hour = Number(h);
  if (minute > 59 || hour > 23) return null;
  const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  if (dow === '*') return { freq: 'daily', time, weekday: '1' };
  if (dow === '1-5') return { freq: 'weekdays', time, weekday: '1' };
  if (/^[0-6]$/.test(dow)) return { freq: 'weekly', time, weekday: dow };
  return null;
}

/** 目标 + 名称 + 调度 → 完整 draft（agent action，agentType 与 LLM 生成路径同款 "default"） */
export function buildSimpleDraft(
  goal: string,
  name: string,
  schedule: Partial<CronJobDraft>,
  roleId?: string,
  libraryProjectId?: string,
  runsOn: CronJobDraft['runsOn'] = 'local',
  resultChannel = '',
  urgencyCriteria = '',
  maxRunBudget = '',
  metadata?: Record<string, unknown>,
): CronJobDraft {
  return {
    ...createDefaultCronJobDraft(),
    runsOn,
    name: name.trim() || goal.trim().slice(0, 48),
    actionType: 'agent',
    agentType: 'default',
    agentPrompt: goal.trim(),
    agentRoleId: roleId || '',
    agentLibraryProjectId: libraryProjectId || '',
    resultChannel,
    agentUrgencyCriteria: urgencyCriteria,
    maxRunBudget,
    ...(metadata ? { metadata } : {}),
    ...schedule,
  };
}

interface CronSimpleCreateProps {
  onDone: () => void;
  onDraftChange?: (draft: CronJobDraft) => void;
}

export const CronSimpleCreate: React.FC<CronSimpleCreateProps> = ({ onDone, onDraftChange }) => {
  const { t } = useI18n();
  const cc = t.cronCenter;
  const createJob = useCronStore((state) => state.createJob);
  const [initialDraft] = useState(readSimpleCronEditorDraft);
  const [goal, setGoal] = useState(initialDraft?.goal ?? '');
  const [name, setName] = useState(initialDraft?.name ?? '');
  // 频率/星期/时间三个控件：用户没动过就跟着目标里的时段词走（每晚 → 22:00），动过就再也不覆盖。
  const [freqPick, setFreqPick] = useState<SimpleFrequency | null>(initialDraft?.freqPick ?? null);
  const [timePick, setTimePick] = useState<string | null>(initialDraft?.timePick ?? null);
  const [weekdayPick, setWeekdayPick] = useState<string | null>(initialDraft?.weekdayPick ?? null);
  const [intervalHours, setIntervalHours] = useState(initialDraft?.intervalHours ?? '1');
  const [onceAt, setOnceAt] = useState(initialDraft?.onceAt ?? '');
  const [roleId, setRoleId] = useState(initialDraft?.roleId ?? '');
  const [libraryProjectId, setLibraryProjectId] = useState(initialDraft?.libraryProjectId ?? '');
  const [runsOn, setRunsOn] = useState<CronJobDraft['runsOn']>(initialDraft?.runsOn ?? 'local');
  const [resultChannel, setResultChannel] = useState(initialDraft?.resultChannel ?? '');
  const [urgencyCriteria, setUrgencyCriteria] = useState(initialDraft?.urgencyCriteria ?? '');
  const [maxRunBudget, setMaxRunBudget] = useState(initialDraft?.maxRunBudget ?? '');
  const [folderMetadata, setFolderMetadata] = useState(initialDraft?.folderMetadata);
  const latestDraft = useRef<SimpleCronEditorDraft | null>(null);
  const skipStash = useRef(false);
  useLayoutEffect(() => {
    const hasInput = goal || name || freqPick !== null || timePick !== null || weekdayPick !== null
      || intervalHours !== '1' || onceAt || roleId || libraryProjectId || runsOn !== 'local'
      || resultChannel || urgencyCriteria || maxRunBudget || folderMetadata;
    latestDraft.current = hasInput ? {
      goal, name, freqPick, timePick, weekdayPick, intervalHours, onceAt, roleId,
      libraryProjectId, runsOn, resultChannel, urgencyCriteria, maxRunBudget, folderMetadata,
    } : null;
  }, [goal, name, freqPick, timePick, weekdayPick, intervalHours, onceAt, roleId,
    libraryProjectId, runsOn, resultChannel, urgencyCriteria, maxRunBudget, folderMetadata]);
  useLayoutEffect(() => {
    // Consume after commit so a StrictMode render cannot take the draft twice.
    stashSimpleCronEditorDraft(null);
    return () => {
      const draft = latestDraft.current;
      stashSimpleCronEditorDraft(draft && !skipStash.current && useCronStore.getState().isEditorOpen ? draft : null);
    };
  }, []);

  const [roles, setRoles] = useState<RolePanelEntry[]>([]);
  const localizeRole = useLocalizeRole();
  const [projects, setProjects] = useState<Project[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [preapprovalRevision, setPreapprovalRevision] = useState(0);
  const [cloudUnconfigured, setCloudUnconfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const periodWords = useMemo(() => parseSchedulePeriodWords(goal), [goal]);
  const freq: SimpleFrequency = freqPick ?? periodWords?.freq ?? 'daily';
  const time = timePick ?? periodWords?.time ?? '09:00';
  const weekday = weekdayPick ?? periodWords?.weekday ?? '1';
  const autoTimeHint = timePick === null && periodWords?.time && periodWords.time !== '09:00'
    ? interpolate(cc.simpleTimeAutoHint, { time: periodWords.time, word: periodWords.matchedWord })
    : null;
  // 保存成功且角色绑定的任务：不直接关闭，切换到只读复述视图（Done 才关闭）。
  const [savedJob, setSavedJob] = useState<CronJobDefinition | null>(null);
  // 无角色任务（缺省档，新手最常见的路）保存前先出复述卡，确认后才真正 createJob
  // （N-CRON-MORNING-TRIAGE-REST1）；选了角色照旧直存 → 保存后复述视图。
  const persistPending = async (pending: PendingRoutineSave): Promise<boolean> => {
    setSubmitting(true);
    setError(null);
    try {
      const created = pending.preapprovalConfirmation === undefined
        ? await createJob(pending.input)
        : await createJob(pending.input, pending.preapprovalConfirmation);
      skipStash.current = true;
      showCronLoginWallWarning(created, { warning: cc.loginWallWarning, openSite: cc.loginWallOpenSite });
      if (isRoleBoundCronJob(created)) {
        setSavedJob(created);
        return true;
      }
      onDone();
      return true;
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === CRON_PREAPPROVAL_CHANGED) {
        setPreapprovalRevision((value) => value + 1);
        setError(t.cronPreapproval.preapprovalChanged);
        return false;
      }
      if (err instanceof Error && 'code' in err && err.code === CRON_CLOUD_NOT_CONFIGURED) {
        setCloudUnconfigured(true);
        backToEdit();
        return false;
      }
      const message = err instanceof Error ? err.message : '';
      setError(message.includes(CLOUD_ROLE_BOUND_ERROR)
        ? cc.cloudRoleBoundHint
        : message.includes('Cloud jobs must have an interval')
        ? cc.cloudIntervalHint
        : message.includes('Local jobs must have an interval')
          ? cc.localIntervalHint
          : message || cc.simpleCreateFailed);
      return false;
    } finally {
      setSubmitting(false);
    }
  };
  const { pending: pendingSave, gateOrPersist, confirm: confirmPending, back: backToEdit } =
    usePendingRoutineGate(persistPending);

  useEffect(() => {
    listRoles().then(setRoles).catch(() => setRoles([]));
    listProjects().then(setProjects).catch(() => setProjects([]));
  }, []);

  useEffect(() => {
    onDraftChange?.({
      ...buildSimpleDraft(
        goal, name, compileSimpleSchedule({ freq, time, weekday, intervalHours, onceAt }),
        roleId, libraryProjectId, runsOn, resultChannel, urgencyCriteria, maxRunBudget, folderMetadata,
      ),
      // Switching forms preserves unfinished input, without creation-time defaults or validation.
      name,
      agentPrompt: goal,
    });
  }, [onDraftChange, goal, name, freq, time, weekday, intervalHours, onceAt,
    roleId, libraryProjectId, runsOn, resultChannel, urgencyCriteria, maxRunBudget, folderMetadata]);

  const handleSubmit = async () => {
    if (!goal.trim()) {
      setError(cc.simpleGoalRequired);
      return;
    }
    setCloudUnconfigured(false);
    setSubmitting(true);
    setError(null);
    try {
      const draft = buildSimpleDraft(
        goal,
        name,
        compileSimpleSchedule({ freq, time, weekday, intervalHours, onceAt }),
        roleId,
        libraryProjectId,
        runsOn,
        resultChannel,
        runsOn === 'local' ? urgencyCriteria : '',
        runsOn === 'local' ? maxRunBudget : '',
        runsOn === 'local' ? folderMetadata : undefined,
      );
      await gateOrPersist(buildCronJobInput(draft), 'create');
    } catch (err) {
      if (err instanceof Error && 'code' in err && err.code === CRON_CLOUD_NOT_CONFIGURED) {
        setCloudUnconfigured(true);
        return;
      }
      const message = err instanceof Error ? err.message : '';
      setError(message.includes(CLOUD_ROLE_BOUND_ERROR)
        ? cc.cloudRoleBoundHint
        : message.includes('Cloud jobs must have an interval')
        ? cc.cloudIntervalHint
        : message.includes('Local jobs must have an interval')
          ? cc.localIntervalHint
          : message || cc.simpleCreateFailed);
    } finally {
      setSubmitting(false);
    }
  };

  const needTime = freq === 'daily' || freq === 'weekdays' || freq === 'weekly';

  if (savedJob) {
    return <SavedRoutineRestate job={savedJob} onDone={onDone} />;
  }

  if (pendingSave) {
    return (
      <PendingRoutineRestate
        input={pendingSave.input}
        mode={pendingSave.mode}
        confirming={submitting}
        error={error}
        onConfirm={(confirmation) => void confirmPending(confirmation)}
        preapprovalRevision={preapprovalRevision}
        onBack={backToEdit}
      />
    );
  }

  return (
    <div className="space-y-4" data-testid="cron-simple-create">
      {cloudUnconfigured && <CronCloudCreateNotice
        onSwitchLocal={() => { setRunsOn('local'); setCloudUnconfigured(false); }}
        onSettings={() => {
          skipStash.current = true;
          stashCronEditorDraft(buildSimpleDraft(goal, name, compileSimpleSchedule({ freq, time, weekday, intervalHours, onceAt }), roleId, libraryProjectId, runsOn, resultChannel, urgencyCriteria, maxRunBudget, folderMetadata));
          openCloudCronSettings();
        }}
      />}
      {error && (
        <div className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-badge-danger">
          {error}
        </div>
      )}

      <FormField label={cc.simpleGoalLabel} required>
        <Textarea
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
          placeholder={cc.simpleGoalPlaceholder}
          minRows={3}
        />
      </FormField>

      {runsOn === 'local' && (
        <FormField label={cc.urgencyCriteriaLabel} hint={cc.urgencyCriteriaHint}>
          <Input
            value={urgencyCriteria}
            onChange={(e) => setUrgencyCriteria(e.target.value)}
            maxLength={CRON_URGENCY_CRITERIA.MAX_CHARS}
            placeholder={cc.urgencyCriteriaPlaceholder}
            data-testid="cron-simple-urgency-criteria"
          />
        </FormField>
      )}

      <FormField label={cc.simpleNameLabel}>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={cc.simpleNamePlaceholder}
        />
      </FormField>

      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label={cc.simpleRoleLabel}>
          <Select
            value={roleId}
            onChange={(e) => setRoleId(e.target.value)}
            options={[
              { value: '', label: cc.simpleRoleNone },
              ...roles.map((role) => ({ value: role.roleId, label: localizeRole(role.roleId, { name: role.displayName ?? '' }).name || role.roleId })),
            ]}
          />
        </FormField>
        <FormField label={cc.simpleArchiveLabel}>
          <Select
            value={libraryProjectId}
            onChange={(e) => setLibraryProjectId(e.target.value)}
            options={[
              { value: '', label: cc.simpleArchiveNone },
              ...projects.map((project) => ({ value: project.id, label: getProjectDisplayName(project, t) })),
            ]}
          />
        </FormField>
      </div>

      <CronResultChannelField value={resultChannel} onChange={setResultChannel} />

      <CronRunsOnSelector value={runsOn} onChange={setRunsOn} />
      <CronWorkingFolderRow runsOn={runsOn} metadata={folderMetadata} onMetadataChange={setFolderMetadata} />

      <div className="grid gap-3 sm:grid-cols-2">
        <FormField label={cc.simpleFreqLabel}>
          <Select
            value={freq}
            onChange={(e) => setFreqPick(e.target.value as SimpleFrequency)}
            options={[
              { value: 'daily', label: cc.freqDaily },
              { value: 'weekdays', label: cc.freqWeekdays },
              { value: 'weekly', label: cc.freqWeekly },
              { value: 'hourly', label: cc.freqHourly },
              { value: 'once', label: cc.freqOnce },
            ]}
          />
        </FormField>

        {needTime && (
          <FormField label={cc.simpleTimeLabel}>
            <TimeInput24
              testId="cron-simple-time"
              value={time}
              onChange={setTimePick}
              hourLabel={cc.simpleHourLabel}
              minuteLabel={cc.simpleMinuteLabel}
            />
          </FormField>
        )}
        {needTime && autoTimeHint && (
          <p className="text-xs text-zinc-400 sm:col-span-2" data-testid="cron-simple-time-hint">{autoTimeHint}</p>
        )}
        {needTime && time.endsWith(':00') && (
          <p className="text-xs text-badge-warning sm:col-span-2" data-testid="cron-stagger-hint">
            {interpolate(cc.simpleStaggerHint, { minute: suggestCronStaggerMinute(`${freq} ${time}`) })}
          </p>
        )}
        {freq === 'hourly' && (
          <FormField label={cc.simpleIntervalLabel}>
            <Input
              type="number"
              min={1}
              value={intervalHours}
              onChange={(e) => setIntervalHours(e.target.value)}
            />
          </FormField>
        )}
        {freq === 'once' && (
          <FormField label={cc.simpleOnceAtLabel}>
            <DateTimeInput24
              testId="cron-simple-once"
              value={onceAt}
              onChange={setOnceAt}
              dateLabel={cc.simpleDateLabel}
              hourLabel={cc.simpleHourLabel}
              minuteLabel={cc.simpleMinuteLabel}
            />
          </FormField>
        )}
      </div>

      {freq === 'weekly' && (
        <FormField label={cc.simpleWeekdayLabel}>
          <Select
            value={weekday}
            onChange={(e) => setWeekdayPick(e.target.value)}
            options={cc.weekdays.map((label, index) => ({ value: String(index), label }))}
          />
        </FormField>
      )}

      {runsOn === 'local' && (
        <CronRunBudgetField value={maxRunBudget} onChange={setMaxRunBudget} />
      )}

      <div className="sticky -bottom-4 z-10 -mx-6 flex items-center justify-end gap-2 border-t border-zinc-700 bg-zinc-900 px-6 py-4">
        <Button onClick={handleSubmit} loading={submitting}>
          {cc.simpleCreateCta}
        </Button>
      </div>
    </div>
  );
};
