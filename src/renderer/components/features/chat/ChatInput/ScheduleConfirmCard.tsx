import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Clock3, Pencil, X } from 'lucide-react';
import { Button } from '../../../primitives/Button';
import { Input } from '../../../primitives/Input';
import { Select } from '../../../primitives/Select';
import { TimeInput24 } from '../../../primitives/TimeInput24';
import { DateTimeInput24 } from '../../../primitives/DateTimeInput24';
import { useI18n } from '../../../../hooks/useI18n';
import { CRON_URGENCY_CRITERIA } from '@shared/constants';
import { validateEventScheduleConstraints } from '@shared/cronEventValidation';
import {
  compileSimpleSchedule,
  type SimpleFrequency,
} from '../../cron/CronSimpleCreate';
import { CronChangeTracking } from '../../cron/CronChangeTracking';
import { CronEventScheduleFields } from '../../cron/CronEventScheduleFields';
import { CronMailEventFields } from '../../cron/CronMailEventFields';
import { CronEventLimitFields } from '../../cron/CronEventLimitFields';
import { CRON_EVENT_TRIGGER } from '@shared/constants';
import type { CreateCronJobInput } from '../../../../services/cronClient';
import type { PendingScheduleDraft } from './useScheduleDraft';
import { CRON_CLOUD_NOT_CONFIGURED } from '@shared/constants/cronErrors';
import { useScheduleSettingsDraftStore } from '../../../../stores/scheduleSettingsDraftStore';
import { useSessionStore } from '../../../../stores/sessionStore';
import { openCloudCronSettings } from '../../../../utils/cronCloudSettingsNavigation';
import { getDisplaySessionTitle } from '../../../../utils/sessionPresentation';
import { getSessionTitlePlaceholder } from '../../../../utils/sessionTitlePlaceholder';
import { CronCloudCreateNotice } from '../../cron/CronCloudCreateNotice';
import { useScheduleEstimateHistory } from '../../cron/useScheduleEstimateHistory';
import { getArtifactRefreshMetadata } from '@shared/artifactStandingRefresh';
import { buildScheduleConfirmRows, getScheduleArtifactCadence } from './scheduleConfirm';
import { SchedulePlannedActions } from './SchedulePlannedActions';
import { ScheduleConfirmConnectorPrecheck } from './ScheduleConfirmConnectorPrecheck';

import { CronPreapprovalReview, useCronPreapprovalReview } from '../../cron/CronPreapprovalReview';

interface ScheduleConfirmCardProps {
  draft: PendingScheduleDraft;
  confirming: boolean;
  onConfirm: (preapprovalConfirmation?: string) => void | Promise<unknown>;
  onDismiss: () => void;
  /** 卡内编辑（时间/通知判据）写回待确认草案；缺省时卡片只读（与旧行为一致）。 */
  onDraftChange?: (next: PendingScheduleDraft) => void;
}

/** 时间编辑器的频率档：五档人话频率 + keep（复杂表达式保持原样，直到用户选频率）。 */
type EditableFrequency = SimpleFrequency | 'keep';

interface WhenEditState {
  freq: EditableFrequency;
  time: string;
  weekday: string;
  intervalHours: string;
  onceAt: string;
}

/** epoch/ISO → datetime-local 输入值（yyyy-MM-ddTHH:mm，本地时区）。解析不了给空串。 */
// 键序无关的序列化：编辑器编出来的 schedule 与模型草案键序可能不同，不能因此判成「改了时间」。
function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown): unknown =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v);
}

function toLocalDateTimeValue(datetime: string | number): string {
  const date = typeof datetime === 'number' ? new Date(datetime) : new Date(datetime);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function isClockPair(hour: unknown, minute: unknown): boolean {
  return /^\d{1,2}$/.test(String(hour)) && /^\d{1,2}$/.test(String(minute))
    && Number(hour) <= 23 && Number(minute) <= 59;
}

/** 当前 schedule → 编辑器初值：认识的人话形态（每天/工作日/每周/每小时/一次）回填，复杂表达式 keep。 */
function initialWhenEditState(schedule: CreateCronJobInput['schedule']): WhenEditState {
  const base: WhenEditState = { freq: 'keep', time: '09:00', weekday: '1', intervalHours: '1', onceAt: '' };
  if (schedule.type === 'every' && schedule.unit === 'hours' && schedule.interval >= 1) {
    return { ...base, freq: 'hourly', intervalHours: String(schedule.interval) };
  }
  if (schedule.type === 'at') {
    return { ...base, freq: 'once', onceAt: toLocalDateTimeValue(schedule.datetime) };
  }
  if (schedule.type === 'cron') {
    const [minute, hour, dayOfMonth, month, dayOfWeek] = schedule.expression.trim().split(/\s+/);
    if (dayOfMonth === '*' && month === '*' && isClockPair(hour, minute)) {
      const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      if (dayOfWeek === '*') return { ...base, freq: 'daily', time };
      if (dayOfWeek === '1-5') return { ...base, freq: 'weekdays', time };
      if (/^[0-6]$/.test(dayOfWeek)) return { ...base, freq: 'weekly', time, weekday: dayOfWeek };
    }
  }
  return base;
}

/** 编辑器值 → 契约 schedule（compileSimpleSchedule 的确定性编译）；keep/输入不完整 → null（不落）。 */
function compileWhenEditState(edit: WhenEditState): CreateCronJobInput['schedule'] | null {
  if (edit.freq === 'keep') return null;
  if (edit.freq !== 'hourly' && edit.freq !== 'once' && !/^\d{1,2}:\d{2}$/.test(edit.time)) return null;
  const compiled = compileSimpleSchedule({
    freq: edit.freq,
    time: edit.time,
    weekday: edit.weekday,
    intervalHours: edit.intervalHours,
    onceAt: edit.onceAt,
  });
  if (compiled.scheduleType === 'cron' && compiled.cronExpression) {
    return { type: 'cron', expression: compiled.cronExpression };
  }
  if (compiled.scheduleType === 'every' && compiled.everyUnit
    && compiled.everyInterval && Number.isFinite(Number(compiled.everyInterval)) && Number(compiled.everyInterval) >= 1) {
    return { type: 'every', interval: Number(compiled.everyInterval), unit: compiled.everyUnit };
  }
  if (compiled.scheduleType === 'at' && compiled.atDatetime) {
    return { type: 'at', datetime: compiled.atDatetime };
  }
  return null;
}

export const ScheduleConfirmCard: React.FC<ScheduleConfirmCardProps> = ({
  draft,
  confirming,
  onConfirm,
  onDismiss,
  onDraftChange,
}) => {
  const { t, language } = useI18n();
  const labels = t.scheduleConfirm;
  const { action } = draft.input;
  const preapproval = useCronPreapprovalReview(draft.input.action, undefined, draft.draftId);
  const cc = t.cronCenter;
  const estimateHistory = useScheduleEstimateHistory(draft.input);
  const rawSourceSessionTitle = useSessionStore((state) => (
    draft.sourceSessionId
      ? state.sessions.find((session) => session.id === draft.sourceSessionId)?.title
      : undefined
  ));
  const sourceChatTitle = useMemo(() => {
    if (!draft.sourceSessionId) return undefined;
    const trimmed = rawSourceSessionTitle?.trim() ?? '';
    if (!trimmed || getSessionTitlePlaceholder(trimmed, language) !== null) return undefined;
    const display = getDisplaySessionTitle(trimmed, language).trim();
    if (!display || display === t.sidebar.newSessionTitle || display === t.sidebar.unnamedSessionTitle) {
      return undefined;
    }
    return display;
  }, [draft.sourceSessionId, rawSourceSessionTitle, language, t.sidebar.newSessionTitle, t.sidebar.unnamedSessionTitle]);
  const rows = useMemo(
    () => buildScheduleConfirmRows(draft, labels, language, {
      group: cc.eventConfirmGroup,
      groupFallback: cc.eventConfirmGroupFallback,
      groupAnyChat: cc.eventConfirmGroupAnyChat,
      budget: cc.eventBudgetLabel,
      mail: cc.eventConfirmMail,
      mailFallback: cc.eventConfirmMailFallback,
      mailTrigger: cc.eventMailTriggerPrefix,
    }, estimateHistory, sourceChatTitle),
    [draft, labels, language, cc, estimateHistory, sourceChatTitle],
  );

  // event 草案（N-CRON-EVENT-CREATE-CHAT）：没有「什么时候」行/时间编辑器，
  // 换成 CronEventScheduleFields（账号/群选择 + 预算输入）或 mail 草案的
  // CronMailEventFields（账号/邮箱选择 + 预算输入，N-TRIGGER-MAIL-CREATE-ENTRY-K1）；
  // 确认按钮挂共享校验器（判据对两种源同一份）。
  const eventSchedule = draft.input.schedule.type === 'event' && draft.input.schedule.source === 'channel'
    ? draft.input.schedule
    : null;
  const mailSchedule = draft.input.schedule.type === 'event' && draft.input.schedule.source === 'connector'
    ? draft.input.schedule
    : null;
  const eventViolation = useMemo(() => {
    if (!eventSchedule && !mailSchedule) return null;
    return validateEventScheduleConstraints({
      schedule: draft.input.schedule,
      runsOn: draft.input.runsOn,
      action: draft.input.action,
      maxRunBudget: draft.input.maxRunBudget,
    });
  }, [eventSchedule, mailSchedule, draft.input.schedule, draft.input.runsOn, draft.input.action, draft.input.maxRunBudget]);

  // event 编辑态放本地（含 ref：同一次账号切换会连续触发 onAccountChange + onChatChange
  // 两次写回，第二次的 draft 闭包是旧的，只有 ref 合并才不丢账号补丁），每次变更整体写回草案。
  // accountName/chatName 是选择回调带上来的目录显示名，只喂「监听哪个群」行摘要。
  const [eventEdit, setEventEdit] = useState(() => ({
    accountId: eventSchedule?.accountId ?? '',
    accountName: '',
    chatId: eventSchedule?.chatId ?? '',
    chatName: '',
  }));
  const eventEditRef = useRef(eventEdit);
  // 用户是否显式选了「任意会话」：点名了群却没选群时，确认按钮默认拦着，显式选过才放行。
  const [anyChatChosen, setAnyChatChosen] = useState(false);
  // mail 草案编辑态同款：accountId + mailbox（空 = 缺省 INBOX，写回不落键）。
  const groupNamedUnresolved = Boolean(
    eventSchedule && draft.eventGroupName?.trim() && !eventEdit.chatId && !anyChatChosen,
  );
  const [mailEdit, setMailEdit] = useState(() => ({
    accountId: mailSchedule?.accountId ?? '',
    mailbox: mailSchedule?.mailbox ?? '',
  }));
  const mailEditRef = useRef(mailEdit);
  const [budgetEdit, setBudgetEdit] = useState(() => String(draft.input.maxRunBudget ?? ''));
  const initialLimits = () => {
    const schedule = draft.input.schedule;
    return schedule.type === 'event'
      ? { prefilter: schedule.prefilter ?? '', maxRuns: schedule.maxRunsPerHour !== undefined ? String(schedule.maxRunsPerHour) : '' }
      : { prefilter: '', maxRuns: '' };
  };
  const [limitsEdit, setLimitsEdit] = useState(initialLimits);

  // 草案身份变化（同会话旧卡未确认时再次 /schedule 整体替换草案，挂载点没有 key、
  // 卡片不重挂）时重置挂载期初始化的 event 编辑态（rework r1 Important 1）：否则上一份
  // 草案选好的账号/群/预算会残留显示到新卡的字段区，writeEventEdit 还会把残留的
  // accountId 合并进新草案——那不是用户为本草案选的账号。
  const draftId = draft.draftId;
  useEffect(() => {
    eventEditRef.current = {
      accountId: eventSchedule?.accountId ?? '',
      accountName: '',
      chatId: eventSchedule?.chatId ?? '',
      chatName: '',
    };
    setEventEdit(eventEditRef.current);
    setAnyChatChosen(false);
    mailEditRef.current = {
      accountId: mailSchedule?.accountId ?? '',
      mailbox: mailSchedule?.mailbox ?? '',
    };
    setMailEdit(mailEditRef.current);
    setBudgetEdit(String(draft.input.maxRunBudget ?? ''));
    setLimitsEdit(initialLimits());
    // 故意只依赖草案身份：卡内每次编辑都会产生新 draft 引用，重置必须只随「换了一份草案」发生。
  }, [draftId]);

  const writeEventEdit = (patch: { accountId?: string; accountName?: string; chatId?: string; chatName?: string }) => {
    if (!eventSchedule || !onDraftChange) return;
    const next = { ...eventEditRef.current, ...patch };
    eventEditRef.current = next;
    setEventEdit(next);
    // chatId 空串 = 任意会话：写回时不落键，别把 '' 送进 createJob（空串会绑死一个
    // 不存在的会话，任务静默永不触发）。accountName/chatName 不进 schedule，
    // 作为草案级展示快照供行摘要拼当前绑定（rework r1 Important 3）。
    const { chatId: _previousChatId, ...scheduleWithoutChat } = { ...eventSchedule, accountId: next.accountId };
    const schedule = next.chatId ? { ...scheduleWithoutChat, chatId: next.chatId } : scheduleWithoutChat;
    onDraftChange({
      ...draft,
      eventBindingNames: {
        accountName: next.accountName || undefined,
        chatName: next.chatId && next.chatName ? next.chatName : undefined,
      },
      input: { ...draft.input, schedule } as CreateCronJobInput,
    });
  };

  const handleEventBudgetChange = (value: string) => {
    if ((!eventSchedule && !mailSchedule) || !onDraftChange) return;
    setBudgetEdit(value);
    const parsed = Number(value);
    onDraftChange({
      ...draft,
      input: {
        ...draft.input,
        maxRunBudget: value.trim() !== '' && Number.isFinite(parsed) ? parsed : null,
      },
    });
  };

  // 一句话筛选 + 每小时上限：channel/mail 草案共用同一写回；空白不落键（host 缺省 20 生效）。
  const writeLimitsEdit = (patch: Partial<{ prefilter: string; maxRuns: string }>) => {
    const schedule = draft.input.schedule;
    if (schedule.type !== 'event' || !onDraftChange) return;
    const next = { ...limitsEdit, ...patch };
    setLimitsEdit(next);
    const { prefilter: _p, maxRunsPerHour: _m, ...rest } = schedule;
    const prefilter = next.prefilter.trim();
    const cap = Number(next.maxRuns);
    onDraftChange({
      ...draft,
      input: {
        ...draft.input,
        schedule: {
          ...rest,
          ...(prefilter ? { prefilter } : {}),
          ...(next.maxRuns.trim() && Number.isFinite(cap)
            ? { maxRunsPerHour: Math.min(CRON_EVENT_TRIGGER.MAX_MAX_RUNS_PER_HOUR, Math.max(CRON_EVENT_TRIGGER.MIN_MAX_RUNS_PER_HOUR, Math.floor(cap))) }
            : {}),
        },
      } as CreateCronJobInput,
    });
  };
  const limitFields = (
    <CronEventLimitFields
      prefilter={limitsEdit.prefilter}
      maxRunsPerHour={limitsEdit.maxRuns}
      onPrefilterChange={(prefilter) => writeLimitsEdit({ prefilter })}
      onMaxRunsPerHourChange={(maxRuns) => writeLimitsEdit({ maxRuns })}
    />
  );

  // mail 草案的卡内编辑（账号/邮箱下拉）：与通道版同款走 ref 合并 + 整体写回；
  // mailbox 空串 = 缺省 INBOX，写回时不落键（空串会被 host 当字面量邮箱名）。
  const writeMailEdit = (patch: { accountId?: string; mailbox?: string }) => {
    if (!mailSchedule || !onDraftChange) return;
    const next = { ...mailEditRef.current, ...patch };
    mailEditRef.current = next;
    setMailEdit(next);
    const { mailbox: _previousMailbox, ...scheduleWithoutMailbox } = { ...mailSchedule, accountId: next.accountId };
    const schedule = next.mailbox ? { ...scheduleWithoutMailbox, mailbox: next.mailbox } : scheduleWithoutMailbox;
    onDraftChange({
      ...draft,
      input: { ...draft.input, schedule } as CreateCronJobInput,
    });
  };

  const artifactRefresh = getArtifactRefreshMetadata(draft.input.metadata);
  const [editingWhen, setEditingWhen] = useState(false);
  const [whenEdit, setWhenEdit] = useState<WhenEditState>(() => initialWhenEditState(draft.input.schedule));
  const [editingNotify, setEditingNotify] = useState(false);
  const [notifyEdit, setNotifyEdit] = useState(() => draft.restatement?.notifyWhen ?? '');

  const compiledWhen = useMemo(() => compileWhenEditState(whenEdit), [whenEdit]);
  const freqOptions = useMemo(() => [
    { value: 'keep', label: labels.whenKeep },
    { value: 'daily', label: labels.freqDaily },
    { value: 'weekdays', label: labels.freqWeekdays },
    { value: 'weekly', label: labels.freqWeekly },
    { value: 'hourly', label: labels.freqHourly },
    ...(artifactRefresh ? [] : [{ value: 'once', label: labels.freqOnce }]),
  ], [artifactRefresh, labels]);
  const weekdayOptions = useMemo(
    () => labels.weekdays.map((name, index) => ({ value: String(index), label: name })),
    [labels],
  );

  const startWhenEdit = () => {
    setWhenEdit(initialWhenEditState(draft.input.schedule));
    setEditingWhen(true);
  };

  const applyWhenEdit = () => {
    if (!compiledWhen || !onDraftChange) return;
    const cadence = artifactRefresh && getScheduleArtifactCadence(compiledWhen);
    if (artifactRefresh && !cadence) return;
    const metadata = artifactRefresh && cadence
      ? { ...draft.input.metadata, artifactRefresh: { ...artifactRefresh, cadence } }
      : draft.input.metadata;
    // 时间真的变了：模型写的 what 句可能还带着旧间隔，清掉让 What 行走兜底链；notifyWhen 是通知门规则，保留。
    const scheduleChanged = stableJson(compiledWhen) !== stableJson(draft.input.schedule);
    onDraftChange({
      ...draft,
      input: { ...draft.input, schedule: compiledWhen, scheduleType: compiledWhen.type, ...(metadata && { metadata }) },
      ...(scheduleChanged && draft.restatement
        ? { restatement: { what: '', notifyWhen: draft.restatement.notifyWhen } }
        : {}),
    });
    setEditingWhen(false);
  };

  const startNotifyEdit = () => {
    setNotifyEdit(draft.restatement?.notifyWhen ?? '');
    setEditingNotify(true);
  };

  const applyNotifyEdit = () => {
    if (!onDraftChange) return;
    // what 行的当前展示值（含兜底文案）作为 restatement.what——草案本来没有 restatement
    // 时也保得住 what 行不跳变；notifyWhen 空串 = 每次都通知（confirm 侧不写字段）。
    const what = rows.find((row) => row.key === 'what')?.value ?? '';
    onDraftChange({ ...draft, restatement: { what, notifyWhen: notifyEdit } });
    setEditingNotify(false);
  };

  const renderRowValue = (key: (typeof rows)[number]['key']) => {
    const row = rows.find((candidate) => candidate.key === key);
    const value = row?.value ?? '';
    return (
      <>
        <span className="flex-1 min-w-0 break-words text-[11px] leading-relaxed text-zinc-200">
          {value}
          {row?.hint && <span className="block text-badge-warning">{row.hint}</span>}
        </span>
        {(key === 'when' || key === 'notifyWhen') && onDraftChange && !confirming && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            data-schedule-edit={key}
            onClick={key === 'when' ? startWhenEdit : startNotifyEdit}
            aria-label={`${labels.edit} ${row?.label ?? ''}`}
            leftIcon={<Pencil className="h-3 w-3" />}
          />
        )}
      </>
    );
  };

  return (
    <div
      data-schedule-confirm
      className="mb-2 flex max-h-[max(8.75rem,calc(100dvh-280px))] flex-col overflow-y-auto px-3 py-3 bg-indigo-500/10 border border-badge-accent/20 rounded-lg animate-fadeIn"
    >
      <div className="flex shrink-0 items-start gap-2">
        <Clock3 className="w-4 h-4 text-badge-accent shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <div className="text-xs font-medium text-badge-accent">{labels.title}</div>
          <div className="mt-0.5 text-[11px] text-badge-accent/60 leading-relaxed">{labels.description}</div>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onDismiss}
          disabled={confirming}
          title={labels.cancel}
          aria-label={labels.cancel}
          leftIcon={<X className="h-3.5 w-3.5" />}
        />
      </div>

      {/* 滚动区上限保持 40dvh（不靠放大高度糊弄）：底部开关与主操作按钮固定在滚动区外的 sticky footer，
          内容区在 960×640 叠加日历预检横幅时独立滚动，footer 恒定可见且不被裁切。 */}
      <div data-schedule-confirm-body className="mt-2.5 flex-1 min-h-[5.5rem] max-h-[40dvh] space-y-1.5 overflow-y-auto">
        {rows.map((row) => (
          <div
            key={row.key}
            className={`grid grid-cols-[auto_1fr] gap-3 rounded-md px-2.5 py-1.5 ${row.hint ? 'bg-amber-500/10' : 'bg-indigo-500/5'}`}
            data-schedule-row={row.key}
          >
            <span className="text-[10px] text-badge-accent/55">{row.label}</span>
            <div className="flex min-w-0 items-center gap-1.5">
              {renderRowValue(row.key)}
            </div>
          </div>
        ))}

        <SchedulePlannedActions action={action} instruction={artifactRefresh?.instruction} />
        {draft.input.schedule.type !== 'event' && (
          <ScheduleConfirmConnectorPrecheck draft={draft} />
        )}

        {/* 绑定了文件的任务只能在文件所在的这台电脑上跑，没有可选项，不放下拉框。 */}
        {onDraftChange && draft.input.schedule.type !== 'event' && !artifactRefresh && <label className="flex items-center gap-3 text-xs">
          <span className="shrink-0">{cc.executionLocationTitle}</span>
          <Select
            value={draft.input.runsOn ?? 'local'}
            options={[{ value: 'local', label: cc.locationLocal }, { value: 'cloud', label: cc.locationCloud }]}
            onChange={(event) => onDraftChange({ ...draft, creationErrorCode: undefined, input: { ...draft.input, runsOn: event.target.value === 'cloud' ? 'cloud' : 'local' } })}
          />
        </label>}
        {draft.input.schedule.type !== 'event' && draft.input.runsOn === 'cloud' && (
          <p data-testid="schedule-confirm-cloud-guard-hint" className="text-[11px] text-badge-accent/60 leading-relaxed">
            {cc.cloudPointAutonomous}
          </p>
        )}
        {draft.creationErrorCode === CRON_CLOUD_NOT_CONFIGURED && <CronCloudCreateNotice
          onSettings={() => {
            useScheduleSettingsDraftStore.getState().stashDraft({ ...draft, creationErrorCode: undefined });
            openCloudCronSettings('chat');
          }}
          onSwitchLocal={onDraftChange ? () => onDraftChange({ ...draft, creationErrorCode: undefined, input: { ...draft.input, runsOn: 'local' } }) : undefined}
        />}
        {eventSchedule && (
          <div data-schedule-event-fields className="rounded-md bg-indigo-500/5 px-2.5 py-2">
            <CronEventScheduleFields
              key={draftId}
              autoPreselect
              onAnyChatChosen={() => setAnyChatChosen(true)}
              accountId={eventEdit.accountId}
              chatId={eventEdit.chatId}
              onAccountChange={(accountId, accountName) => { setAnyChatChosen(false); writeEventEdit({ accountId, accountName: accountName ?? '', chatId: '', chatName: '' }); }}
              onChatChange={(chatId, chatName) => writeEventEdit({ chatId, chatName: chatName ?? '' })}
              maxRunBudget={budgetEdit}
              onBudgetChange={handleEventBudgetChange}
              validationMessage={eventViolation ? cc.eventValidation[eventViolation.reason] : null}
              preferredChatName={draft.eventGroupName}
            />
            <div className="mt-3">{limitFields}</div>
          </div>
        )}

        {mailSchedule && (
          <div data-schedule-event-fields className="rounded-md bg-indigo-500/5 px-2.5 py-2">
            <CronMailEventFields
              accountId={mailEdit.accountId}
              mailbox={mailEdit.mailbox}
              onAccountChange={(accountId) => writeMailEdit({ accountId, mailbox: '' })}
              onMailboxChange={(mailbox) => writeMailEdit({ mailbox })}
              maxRunBudget={budgetEdit}
              onBudgetChange={handleEventBudgetChange}
              violation={eventViolation}
            />
            <div className="mt-3">{limitFields}</div>
          </div>
        )}

        {editingWhen && (
          <div
            data-schedule-when-editor
            className="flex flex-wrap items-center gap-1.5 rounded-md bg-indigo-500/5 px-2.5 py-1.5"
          >
            <Select
              selectSize="sm"
              fullWidth={false}
              className="!w-auto"
              aria-label={labels.when}
              value={whenEdit.freq}
              options={freqOptions}
              onChange={(event) => setWhenEdit({ ...whenEdit, freq: event.target.value as EditableFrequency })}
            />
            {(whenEdit.freq === 'daily' || whenEdit.freq === 'weekdays' || whenEdit.freq === 'weekly') && (
              <TimeInput24
                testId="schedule-confirm-time"
                value={whenEdit.time}
                onChange={(time) => setWhenEdit({ ...whenEdit, time })}
                hourLabel={labels.hourLabel}
                minuteLabel={labels.minuteLabel}
                size="sm"
              />
            )}
            {whenEdit.freq === 'weekly' && (
              <Select
                selectSize="sm"
                fullWidth={false}
                className="!w-auto"
                aria-label={labels.weekdayLabel}
                value={whenEdit.weekday}
                options={weekdayOptions}
                onChange={(event) => setWhenEdit({ ...whenEdit, weekday: event.target.value })}
              />
            )}
            {whenEdit.freq === 'hourly' && (
              <Input
                type="number"
                inputSize="sm"
                fullWidth={false}
                className="!w-20"
                aria-label={labels.intervalHoursLabel}
                min={1}
                value={whenEdit.intervalHours}
                onChange={(event) => setWhenEdit({ ...whenEdit, intervalHours: event.target.value })}
              />
            )}
            {whenEdit.freq === 'once' && (
              <DateTimeInput24
                testId="schedule-confirm-once-at"
                size="sm"
                dateLabel={labels.dateLabel}
                hourLabel={labels.hourLabel}
                minuteLabel={labels.minuteLabel}
                value={whenEdit.onceAt}
                onChange={(onceAt) => setWhenEdit({ ...whenEdit, onceAt })}
              />
            )}
            <Button type="button" size="sm" data-schedule-when-apply disabled={!compiledWhen} onClick={applyWhenEdit}>
              {labels.saveEdit}
            </Button>
            <Button type="button" variant="ghost" size="sm" data-schedule-when-cancel onClick={() => setEditingWhen(false)}>
              {labels.cancelEdit}
            </Button>
          </div>
        )}

        {editingNotify && (
          <div
            data-schedule-notify-editor
            className="flex flex-col gap-1.5 rounded-md bg-indigo-500/5 px-2.5 py-1.5"
          >
            <Input
              inputSize="sm"
              data-schedule-notify-input
              aria-label={labels.notifyWhen}
              placeholder={labels.notifyEditPlaceholder}
              maxLength={CRON_URGENCY_CRITERIA.MAX_CHARS}
              value={notifyEdit}
              onChange={(event) => setNotifyEdit(event.target.value)}
            />
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" data-schedule-notify-cancel onClick={() => setEditingNotify(false)}>
                {labels.cancelEdit}
              </Button>
              <Button type="button" size="sm" data-schedule-notify-apply onClick={applyNotifyEdit}>
                {labels.saveEdit}
              </Button>
            </div>
          </div>
        )}
        <div className="pt-1 empty:hidden">
          <CronPreapprovalReview review={preapproval} disabled={confirming} />
        </div>
      </div>
      <div
        data-schedule-confirm-footer
        className="mt-2.5 shrink-0 space-y-2.5 border-t border-badge-accent/15 pt-2.5"
      >
        {onDraftChange && action.type === 'agent' && (
          <CronChangeTracking
            context={action.context}
            disabled={confirming}
            onChange={(context) => onDraftChange({
              ...draft,
              input: { ...draft.input, action: { ...action, context } },
            })}
          />
        )}
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-schedule-confirm-cancel
            onClick={onDismiss}
            disabled={confirming}
          >
            {labels.cancel}
          </Button>
          <Button
            type="button"
            data-schedule-confirm-submit
            size="sm"
            onClick={() => {
              if (preapproval.blocked) return;
              void Promise.resolve(onConfirm(preapproval.confirmation)).then((saved) => {
                if (saved === false) preapproval.refresh();
              });
            }}
            loading={confirming}
            disabled={Boolean(eventViolation) || groupNamedUnresolved || preapproval.blocked}
            leftIcon={<Check className="h-3 w-3" />}
          >
            {labels.confirm}
          </Button>
        </div>
      </div>
    </div>
  );
};
