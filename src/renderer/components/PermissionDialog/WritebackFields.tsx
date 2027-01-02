import { mailboxWaitReplyCopy } from '@shared/i18n/mailboxWaitReply';
// ============================================================================
// WritebackFields —— 写回类工具审批卡的字段区
//
// 查看态：把要发出去的东西全部摊开（收件人 / 抄送 / 密送 / 主题 / 正文 / 附件），
//         正文默认展开、超过 12 行折叠。不可逆动作的审批卡把正文藏起来 = 盲批。
// 编辑态：表内字段变成输入框，改完的值由 PermissionCard 随 'allow' 一起送回 host；
//         必填为空时由 PermissionCard 禁用主按钮（fail-closed 在两端各守一道）。
// 字段表来自 @shared/contract 的 EDITABLE_TOOL_FIELDS，renderer 不自持一份。
// ============================================================================

import { formatDateTime } from '../../utils/formatDateTime';
import React, { useState } from 'react';
import { EDITABLE_TOOL_FIELDS, type EditableField, type PermissionRequest } from '@shared/contract';
import { Input } from '../primitives/Input';
import { DateTimeInput24 } from '../primitives/DateTimeInput24';
import { Textarea } from '../primitives/Textarea';
import { useI18n } from '../../hooks/useI18n';
import { interpolate } from '../../i18n/interpolate';

/** 编辑态草稿：列表保留用户输入串，datetime 保留 datetime-local 的本机时间串。 */
export type WritebackDraft = Record<string, string>;

enum WritebackValidationReason {
  Required = 'required',
  InvalidDatetime = 'invalid_datetime',
  EndBeforeStart = 'end_before_start',
}

interface WritebackValidationIssue {
  fieldKey: string;
  reason: WritebackValidationReason;
}

const BODY_COLLAPSE_LINES = 12;
const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/u;

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

function datetimeToLocalInput(raw: unknown): string {
  const date = typeof raw === 'number' || typeof raw === 'string' ? new Date(raw) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  const base = `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return date.getMilliseconds() === 0 ? base : `${base}.${pad(date.getMilliseconds(), 3)}`;
}

function localDatetimeMillis(value: string): number | null {
  const match = LOCAL_DATETIME.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '0', millisecond = '0'] = match;
  const date = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
    Number(millisecond.padEnd(3, '0')),
  );
  if (
    date.getFullYear() !== Number(year)
    || date.getMonth() !== Number(month) - 1
    || date.getDate() !== Number(day)
    || date.getHours() !== Number(hour)
    || date.getMinutes() !== Number(minute)
    || date.getSeconds() !== Number(second)
    || date.getMilliseconds() !== Number(millisecond.padEnd(3, '0'))
  ) return null;
  return date.getTime();
}

function localDatetimeToIso(value: string, millis: number): string {
  const date = new Date(millis);
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absoluteOffset = Math.abs(offsetMinutes);
  const withSeconds = value.length === 16 ? `${value}:00` : value;
  return `${withSeconds}${sign}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`;
}

function formattedDatetime(raw: unknown, language: string, relativeDayTemplate: string): string {
  const date = typeof raw === 'number' || typeof raw === 'string' ? new Date(raw) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  const locale = language === 'en' ? 'en' : 'zh';
  const absolute = formatDateTime(date, locale);
  // Compare local calendar dates, even when a day contains 23 or 25 hours.
  const day = new Date();
  for (let offset = 0; offset <= 2; offset++) {
    if (day.toDateString() === date.toDateString()) {
      const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(offset, 'day');
      return interpolate(relativeDayTemplate, { absolute, relative });
    }
    day.setDate(day.getDate() + 1);
  }
  return absolute;
}

type CalendarOriginal = NonNullable<PermissionRequest['details']['calendarApprovalOriginal']>;

/** What the event held before this update, as the host read it. Only the update card compares against it. */
export function calendarOriginalOf(tool: string, args: Record<string, unknown> | undefined): CalendarOriginal | undefined {
  if (tool !== 'calendar_update_event') return undefined;
  return args?.calendarApprovalOriginal as CalendarOriginal | undefined;
}

/** What the user would read for one value, without the relative-day suffix. The connector trims text. */
function readableValue(field: EditableField, raw: unknown, language: string): string {
  if (field.kind !== 'datetime') return typeof raw === 'string' ? raw.trim() : '';
  const date = typeof raw === 'number' || typeof raw === 'string' ? new Date(raw) : null;
  return date && !Number.isNaN(date.getTime()) ? formatDateTime(date, language === 'en' ? 'en' : 'zh') : '';
}

/** 更新是局部补丁：缺失字段和查出来的快照字段不进草稿，确认时也不回传。 */
function isPartialUpdate(tool: string): boolean {
  return tool === 'calendar_update_event' || tool === 'reminders_update';
}

export function draftFromArgs(tool: string, args: Record<string, unknown>, includeSnapshot = false): WritebackDraft {
  const draft: WritebackDraft = {};
  const snapshotFields = !includeSnapshot && Array.isArray(args.calendarApprovalSnapshotFields)
    ? args.calendarApprovalSnapshotFields : [];
  for (const field of EDITABLE_TOOL_FIELDS[tool] ?? []) {
    if (field.readonly) continue;
    const raw = args[field.key];
    // 更新是局部补丁：缺失字段保持缺失，用户输入（包括主动清空）才加入草稿。
    if (isPartialUpdate(tool) && (!Object.hasOwn(args, field.key) || snapshotFields.includes(field.key))) continue;
    if (field.kind === 'string_list') {
      draft[field.key] = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string').join(', ') : '';
    } else if (field.kind === 'datetime') {
      draft[field.key] = datetimeToLocalInput(raw);
    } else {
      draft[field.key] = typeof raw === 'string' ? raw : '';
    }
  }
  return draft;
}

/**
 * 草稿 → 送回 host 的 updatedArgs（列表按逗号/分号/换行切开并去空）。
 * 传入 original 时，原参数里本来没有、且草稿仍为空的字符串字段不回传（可选字段如日程备注不凭空多出 `""`）；
 * 原参数里有值而被用户清空的字段照常回传空串。
 */
export function draftToArgs(tool: string, draft: WritebackDraft, original?: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of EDITABLE_TOOL_FIELDS[tool] ?? []) {
    if (field.readonly) continue;
    if (isPartialUpdate(tool) && !Object.hasOwn(draft, field.key)) continue;
    const value = draft[field.key] ?? '';
    if (field.kind === 'string_list') {
      out[field.key] = value.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
    } else if (field.kind === 'datetime') {
      if (!value) continue;
      const millis = localDatetimeMillis(value);
      if (millis === null) {
        out[field.key] = value;
        continue;
      }
      out[field.key] = field.key.endsWith('_ms') ? millis : localDatetimeToIso(value, millis);
    } else {
      if (value === '' && original && original[field.key] === undefined) continue;
      out[field.key] = value;
    }
  }
  return out;
}

/** 草稿校验结果：每个无效字段都保留具体原因，供禁用提交与字段提示共用。 */
export function validateWritebackDraft(tool: string, draft: WritebackDraft): WritebackValidationIssue[] {
  const fields = (EDITABLE_TOOL_FIELDS[tool] ?? []).filter((field) => !field.readonly);
  const invalid: WritebackValidationIssue[] = [];
  for (const field of fields) {
    const value = draft[field.key] ?? '';
    if (field.required && value.trim() === '') {
      invalid.push({ fieldKey: field.key, reason: WritebackValidationReason.Required });
    } else if (field.kind === 'datetime' && value !== '' && localDatetimeMillis(value) === null) {
      invalid.push({ fieldKey: field.key, reason: WritebackValidationReason.InvalidDatetime });
    }
  }
  const start = fields.find((field) => field.key === 'start' || field.key === 'start_ms');
  const end = fields.find((field) => field.key === 'end' || field.key === 'end_ms');
  if (start && end) {
    const startMillis = localDatetimeMillis(draft[start.key] ?? '');
    const endMillis = localDatetimeMillis(draft[end.key] ?? '');
    if (startMillis !== null && endMillis !== null && endMillis < startMillis) {
      invalid.push({ fieldKey: end.key, reason: WritebackValidationReason.EndBeforeStart });
    }
  }
  return invalid;
}

function useFieldLabels(): Record<string, string> {
  const { t } = useI18n();
  const w = t.decisionCard.permission.writeback;
  return {
    to: w.fieldTo,
    cc: w.fieldCc,
    bcc: w.fieldBcc,
    subject: w.fieldSubject,
    content: w.fieldContent,
    calendar: w.fieldCalendar,
    list: w.fieldList,
    title: w.fieldTitle,
    notes: w.fieldNotes,
    location: w.fieldLocation,
    start: w.fieldStart,
    end: w.fieldEnd,
    start_ms: w.fieldStart,
    end_ms: w.fieldEnd,
    remind_at_ms: w.fieldRemindAt,
  };
}

// ----------------------------------------------------------------------------
// 查看态
// ----------------------------------------------------------------------------

function MailboxWaitApprovalNote({ tool, args }: { tool: string; args: Record<string, unknown> }) {
  const { language } = useI18n();
  if (tool !== 'mail_send' || args.waitForReply !== true) return null;
  return <p className="text-xs text-muted-foreground">{mailboxWaitReplyCopy[language === 'en' ? 'en' : 'zh'].approval}</p>;
}

export function WritebackFieldsView({ tool, args }: { tool: string; args: Record<string, unknown> }) {
  const { t, language } = useI18n();
  const w = t.decisionCard.permission.writeback;
  const labels = useFieldLabels();
  const fields = EDITABLE_TOOL_FIELDS[tool] ?? [];
  const snapshotFields = isPartialUpdate(tool) && Array.isArray(args.calendarApprovalSnapshotFields)
    ? args.calendarApprovalSnapshotFields : [];
  const attachments = Array.isArray(args.attachments)
    ? args.attachments.filter((v): v is string => typeof v === 'string')
    : [];

  const original = calendarOriginalOf(tool, args);
  // Start only: the event keeps its length, so the end moves with the start. Shown here, never drafted or sent.
  const movedEnd = original?.start_ms !== undefined && original.end_ms !== undefined && typeof args.start_ms === 'number'
    && !snapshotFields.includes('start_ms') && !Object.hasOwn(args, 'end_ms')
    ? args.start_ms + (original.end_ms - original.start_ms) : undefined;

  // 紧凑「标签｜值」行：决策选项在 DecisionCard 的 50vh 滚动区里，字段区每高一行，
  // 「发送 / 修改后发送 / 取消」就更可能被顶出首屏。
  const row = (key: string, label: string, value: React.ReactNode) => (
    <div key={key} className="flex items-start gap-2 text-sm">
      <span className="w-14 shrink-0 text-xs text-zinc-500 pt-0.5">{label}</span>
      <div className="min-w-0 flex-1 text-zinc-300 break-all">{value}</div>
    </div>
  );

  return (
    <div className="space-y-1.5 rounded bg-zinc-800/60 p-2.5" data-testid="writeback-fields-view">
      {tool === 'calendar_update_event' && !original && <OriginalUnavailableNote />}
      {fields.map((field) => {
        if (field.internal) return null;
        if (!field.readonly && field.key !== 'title' && snapshotFields.includes(field.key)) return null;
        const movesWithStart = field.key === 'end_ms' && movedEnd !== undefined;
        const proposed = movesWithStart || (Object.hasOwn(args, field.key) && !snapshotFields.includes(field.key));
        let raw = movesWithStart ? movedEnd : args[field.key];
        // The connector ignores a blank new title, so the event keeps the one it has.
        if (tool === 'calendar_update_event' && field.key === 'title' && typeof raw === 'string' && !raw.trim()) {
          raw = original?.title;
        }
        let text = field.kind === 'string_list'
          ? (Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string').join(', ') : '')
          : field.kind === 'datetime'
            ? formattedDatetime(raw, language, t.env.datetimeWithRelativeDay)
            : (typeof raw === 'string' ? raw : '');
        const before = original?.[field.key as keyof CalendarOriginal];
        let previous: string | undefined;
        if (proposed && before !== undefined) {
          const old = readableValue(field, before, language);
          if (old !== readableValue(field, raw, language)) previous = old || w.valueEmpty;
        }
        // Clearing a location is a change the user must see, also when the old one could not be read.
        if (tool === 'calendar_update_event' && field.key === 'location' && proposed && !text.trim()
          && (previous !== undefined || !original)) {
          text = w.valueCleared;
        }
        // 空值整行不渲染：「日历：无」这类占位对用户没有信息量
        if (!text) return null;
        if (field.multiline) {
          const body = <CollapsibleBody text={text} expandLabel={w.expandBody} collapseLabel={w.collapseBody} />;
          // notes 和其他字段一样带行首标签：裸文本行看不出是谁的内容（FB-1704）。
          if (field.key === 'notes') return row(field.key, labels[field.key] ?? field.key, body);
          return (
            <div key={field.key} className="pt-1 border-t border-zinc-700/60">
              {body}
            </div>
          );
        }
        const value = <span data-testid={`writeback-view-${field.key}`}>{text}</span>;
        return row(
          field.key,
          labels[field.key] ?? field.key,
          previous === undefined ? value : (
            <>
              <span className="inline-block text-zinc-500" data-testid={`writeback-view-${field.key}-old`}>{previous}</span>
              <span className="text-zinc-500"> → </span>
              <span className="inline-block">{value}</span>
            </>
          ),
        );
      })}
      {attachments.length > 0 && row('attachments', w.fieldAttachments.replace(/（.*）|\(.*\)/, ''), (
        <span className="font-mono text-xs text-zinc-400">{attachments.join(', ')}</span>
      ))}
    </div>
  );
}

function OriginalUnavailableNote() {
  const { t } = useI18n();
  return (
    <p className="text-xs leading-5 text-zinc-400" data-testid="calendar-original-unavailable">
      {t.decisionCard.permission.writeback.originalUnavailable}
    </p>
  );
}

function CollapsibleBody({ text, expandLabel, collapseLabel }: { text: string; expandLabel: string; collapseLabel: string }) {
  const [expanded, setExpanded] = useState(false);
  const lines = text.split('\n');
  const needsCollapse = lines.length > BODY_COLLAPSE_LINES;
  const shown = needsCollapse && !expanded ? lines.slice(0, BODY_COLLAPSE_LINES).join('\n') : text;
  return (
    <div>
      <pre
        className="text-sm text-zinc-300 whitespace-pre-wrap break-words font-sans"
        data-testid="writeback-view-content"
      >
        {shown}
      </pre>
      {needsCollapse && (
        <button /* ds-allow:button: 折叠开关，与 RequestDetails 的 DecisionTraceView 同形 */
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-1 text-2xs text-badge-info hover:underline"
        >
          {expanded ? collapseLabel : expandLabel}
        </button>
      )}
    </div>
  );
}

// ----------------------------------------------------------------------------
// 编辑态
// ----------------------------------------------------------------------------

export function WritebackEditForm({
  tool,
  draft,
  original,
  onChange,
}: {
  tool: string;
  draft: WritebackDraft;
  /** 原参数（用来标「改过」+ 展示不可编辑的附件） */
  original: Record<string, unknown>;
  onChange: (next: WritebackDraft) => void;
}) {
  const { t, language } = useI18n();
  const w = t.decisionCard.permission.writeback;
  const labels = useFieldLabels();
  const fields = (EDITABLE_TOOL_FIELDS[tool] ?? []).filter((field) => !field.readonly);
  const trusted = calendarOriginalOf(tool, original);
  const pristine = draftFromArgs(tool, original, true);
  const invalid = new Map(validateWritebackDraft(tool, draft).map((issue) => [issue.fieldKey, issue.reason]));
  const attachments = Array.isArray(original.attachments)
    ? original.attachments.filter((v): v is string => typeof v === 'string')
    : [];

  const changeField = (key: string, value: string) => {
    const next = { ...draft, [key]: value };
    // The update API requires a start when the user explicitly edits the end.
    if (tool === 'calendar_update_event' && key === 'end_ms' && value !== ''
      && !Object.hasOwn(next, 'start_ms') && pristine.start_ms) {
      next.start_ms = pristine.start_ms;
    }
    onChange(next);
  };

  const renderField = (field: EditableField) => {
    const value = draft[field.key] ?? pristine[field.key] ?? '';
    const changed = value !== (pristine[field.key] ?? '');
    const before = trusted?.[field.key as keyof CalendarOriginal];
    let was: string | undefined;
    // An emptied time is not sent, so it changes nothing.
    if (before !== undefined && (field.kind !== 'datetime' || value !== '')) {
      const old = readableValue(field, before, language);
      if (old !== readableValue(field, value, language)) was = old || w.valueEmpty;
    }
    const invalidReason = invalid.get(field.key);
    const errorMessage = invalidReason === WritebackValidationReason.Required
      ? w.required
      : invalidReason === WritebackValidationReason.InvalidDatetime
        ? w.invalidDatetime
        : invalidReason === WritebackValidationReason.EndBeforeStart
          ? w.endBeforeStart
          : undefined;
    const label = (
      <div className="text-xs text-zinc-500 mb-1 flex items-center gap-1">
        <span>{labels[field.key] ?? field.key}</span>
        {field.required && <span className="text-badge-danger">*</span>}
      </div>
    );
    const common = {
      value,
      fullWidth: true,
      error: invalidReason !== undefined,
      errorMessage,
      'data-testid': `writeback-edit-${field.key}`,
      'aria-label': labels[field.key] ?? field.key,
    };
    return (
      <div key={field.key} className={changed ? 'border-l-2 border-badge-success pl-2' : 'pl-2.5'}>
        {label}
        {field.multiline ? (
          <Textarea
            {...common}
            minRows={4}
            maxRows={14}
            autoResize
            onChange={(e) => changeField(field.key, e.target.value)}
          />
        ) : field.kind === 'datetime' ? (
          <>
            <DateTimeInput24
              value={value}
              testId={`writeback-edit-${field.key}`}
              dateLabel={labels[field.key] ?? field.key}
              hourLabel={t.cronCenter.simpleHourLabel}
              minuteLabel={t.cronCenter.simpleMinuteLabel}
              size="sm"
              onChange={(next) => changeField(field.key, next)}
            />
            {errorMessage && <p className="mt-1 text-xs text-badge-danger">{errorMessage}</p>}
          </>
        ) : (
          <Input
            {...common}
            type="text"
            inputSize="sm"
            placeholder={field.kind === 'string_list' ? w.listPlaceholder : undefined}
            onChange={(e) => changeField(field.key, e.target.value)}
          />
        )}
        {was !== undefined && (
          <p className="mt-1 break-all text-xs text-zinc-500" data-testid={`writeback-edit-${field.key}-original`}>
            {interpolate(w.originalValue, { value: was })}
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-2.5" data-testid="writeback-edit-form">
      <p className="text-xs text-zinc-400">
        {tool === 'mail_send'
          ? w.editingHint
          : tool === 'calendar_create_event' || tool === 'reminders_create' || tool === 'tmeetMeetingCreate'
          ? w.editingCreateHint
          : w.editingUpdateHint}
      </p>
      {tool === 'calendar_update_event' && !trusted && <OriginalUnavailableNote />}
      <MailboxWaitApprovalNote tool={tool} args={original} />
      {fields.map(renderField)}
      {attachments.length > 0 && (
        <div className="pl-2.5">
          <div className="text-xs text-zinc-500 mb-1">{w.fieldAttachments}</div>
          <div className="p-2 rounded bg-zinc-800 text-xs font-mono text-zinc-500 break-all">
            {attachments.join('\n')}
          </div>
        </div>
      )}
    </div>
  );
}
