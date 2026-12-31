// ============================================================================
// Native Reminders Connector - macOS Reminders via AppleScript
// ============================================================================

import { AUTOMATION_BUNDLE_IDS } from '../../../shared/constants/envAssist';
import { getHostConnectorCopy } from '../../../shared/i18n/hostConnectorCopy';
import { getHostUiLocale } from '../../config/hostUiLocale';
import type { Connector, ConnectorExecutionResult, ConnectorStatus } from '../base';
import { appleScriptFailureLogDetail, AwaitingAutomationPermission, isAppleScriptFailure, probeFailureDetailCode } from './appleScriptFailure';
import { createLogger } from '../../services/infra/logger';
import { isDataAccessRefused, readPassiveAutomationStatus, resetPassiveAutomationBridge } from './passiveAutomation';
import {
  buildAppleScriptDateVar,
  escapeAppleScriptString,
  parseAppleScriptDate,
  runAppleScript as runAppleScriptForTarget,
  sharedAppleScriptHandlers,
} from './osascript';

const logger = createLogger('NativeReminders', { lane: 'mcp' });

interface ReminderItem {
  id: string;
  list: string;
  title: string;
  completed: boolean;
  notes?: string;
  remindAtMs?: number | null;
}

type NativeReadiness = 'unchecked' | 'ready' | 'failed' | 'unavailable';

function initialRemindersReadiness(): NativeReadiness {
  return process.platform === 'darwin' ? 'unchecked' : 'unavailable';
}

let remindersReadiness: NativeReadiness = initialRemindersReadiness();
let remindersProbeDetailCode: ConnectorStatus['detailCode'];
let remindersProbeErrorCode: ConnectorStatus['errorCode'];
let remindersProbeCheckedAt: number | undefined;
// 最近一次探测拿到的提醒列表是否为空（授权通过但无列表）——getStatus 的
// ready 分支作为 noAccessibleItems 结构化信号下发，渲染层不做文案匹配
let remindersProbeListEmpty = false;
// A real check passed, but the latest passive reading could not confirm the grant: -600 means Reminders is not
// running, so a revoke or reset while it was closed looks exactly like a grant that still stands. The ready record
// is kept but withheld until the system confirms the grant again or a Check answers for real.
let remindersGrantUnconfirmed = false;

function clearRemindersReadinessState(): void {
  remindersReadiness = initialRemindersReadiness();
  remindersProbeDetailCode = undefined;
  remindersProbeErrorCode = undefined;
  remindersProbeCheckedAt = undefined;
  remindersProbeListEmpty = false;
  remindersGrantUnconfirmed = false;
}

export function resetRemindersConnectorReadiness(): void {
  clearRemindersReadinessState();
  resetPassiveAutomationBridge();
}

async function syncRemindersPassiveAuthorization(): Promise<void> {
  const status = await readPassiveAutomationStatus(AUTOMATION_BUNDLE_IDS.reminders);
  if (status === 'denied') {
    if (remindersReadiness !== 'failed' || remindersProbeDetailCode !== 'automation_not_authorized') {
      remindersProbeCheckedAt = Date.now();
    }
    remindersReadiness = 'failed';
    remindersProbeDetailCode = 'automation_not_authorized';
    remindersProbeErrorCode = 'not_authorized';
    remindersProbeListEmpty = false;
    remindersGrantUnconfirmed = false;
    return;
  }
  if (status === 'undecided') {
    if (remindersReadiness === 'ready' || remindersProbeDetailCode === 'automation_not_authorized') {
      clearRemindersReadinessState();
    }
    return;
  }
  if (status === 'not_running') {
    // No evidence either way: only a cached grant is withheld. Explicit denial and genuine failures keep their own.
    remindersGrantUnconfirmed = remindersReadiness === 'ready';
    return;
  }
  if (status === 'granted') {
    remindersGrantUnconfirmed = false;
    if (remindersProbeDetailCode === 'awaiting_permission') {
      // Automation was allowed but the data refused: neither waiting nor ready. The next use or Check finds out.
      if (isDataAccessRefused(AUTOMATION_BUNDLE_IDS.reminders)) clearRemindersReadinessState();
      else markRemindersReadReady();
    } else if (remindersProbeDetailCode === 'automation_not_authorized') {
      clearRemindersReadinessState();
    }
  }
}

function markRemindersReadReady(noAccessibleLists = false): void {
  remindersReadiness = 'ready';
  remindersGrantUnconfirmed = false;
  remindersProbeCheckedAt = Date.now();
  remindersProbeDetailCode = undefined;
  remindersProbeErrorCode = undefined;
  remindersProbeListEmpty = noAccessibleLists;
}

function markRemindersReadFailed(error: unknown): void {
  remindersReadiness = 'failed';
  remindersProbeCheckedAt = Date.now();
  remindersProbeDetailCode = probeFailureDetailCode(error, 'Reminders');
  remindersProbeErrorCode = remindersProbeDetailCode === 'automation_not_authorized' ? 'not_authorized' : undefined;
  logger.warn('Reminders access failed', { detail: appleScriptFailureLogDetail(error) });
}

async function runAppleScript(lines: string[]): Promise<string> {
  try {
    return await runAppleScriptForTarget(lines, { permissionTarget: AUTOMATION_BUNDLE_IDS.reminders });
  } catch (error) {
    if (error instanceof AwaitingAutomationPermission) markRemindersReadFailed(error);
    throw error;
  }
}

async function readWithPermissionStatus<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (isAppleScriptFailure(error) && probeFailureDetailCode(error, 'Reminders') === 'automation_not_authorized') {
      markRemindersReadFailed(error);
    }
    throw error;
  }
}

function parseLine(line: string): string[] {
  return line.split('|').map((part) => part.trim());
}

function buildRemindersStatus(capabilities: string[]): ConnectorStatus {
  if (process.platform !== 'darwin') {
    return {
      connected: false,
      readiness: 'unavailable',
      detailCode: 'platform_unsupported',
      actions: [],
      capabilities,
    };
  }

  if (remindersReadiness === 'ready' && !remindersGrantUnconfirmed) {
    return {
      connected: true,
      readiness: 'ready',
      checkedAt: remindersProbeCheckedAt,
      detailCode: 'ready',
      noAccessibleItems: remindersProbeListEmpty,
      actions: ['disconnect', 'remove'],
      capabilities,
    };
  }

  if (remindersReadiness === 'failed') {
    return {
      connected: false,
      readiness: 'failed',
      errorCode: remindersProbeErrorCode,
      checkedAt: remindersProbeCheckedAt,
      detailCode: remindersProbeDetailCode ?? 'probe_failed',
      actions: ['repair_permissions', 'disconnect', 'remove'],
      capabilities,
    };
  }

  return {
    connected: false,
    readiness: 'unchecked',
    detailCode: 'unchecked',
    actions: ['repair_permissions', 'disconnect', 'remove'],
    capabilities,
  };
}

async function listReminderLists(): Promise<string[]> {
  const output = await runAppleScript([
    ...sharedAppleScriptHandlers(),
    'tell application "Reminders"',
    'set outputLines to {}',
    'repeat with reminderList in every list',
    'set end of outputLines to my sanitizeText(name of reminderList)',
    'end repeat',
    'return my joinLines(outputLines)',
    'end tell',
  ]);

  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function resolveReminderListName(requestedName: string, availableLists: string[]): string {
  const exactMatch = availableLists.find((name) => name === requestedName);
  if (exactMatch) return exactMatch;

  const caseInsensitiveMatches = availableLists.filter(
    (name) => name.toLowerCase() === requestedName.toLowerCase(),
  );
  if (caseInsensitiveMatches.length === 1) return caseInsensitiveMatches[0];

  const availableText = availableLists.length > 0 ? availableLists.join(', ') : '(none)';
  throw Object.assign(
    new Error(
      `No reminder list named "${requestedName}". Available lists: ${availableText}. Omit list to use the default list.`,
    ),
    { code: 'not_found' as const },
  );
}

async function probeRemindersAccess(): Promise<string[]> {
  if (process.platform !== 'darwin') {
    remindersReadiness = 'unavailable';
    remindersProbeCheckedAt = Date.now();
    remindersProbeDetailCode = 'platform_unsupported';
    throw new Error('Reminders connector is only available on macOS.');
  }

  try {
    const lists = await listReminderLists();
    markRemindersReadReady(lists.length === 0);
    return lists;
  } catch (error) {
    markRemindersReadFailed(error);
    throw error;
  }
}

async function listReminders(payload: Record<string, unknown>): Promise<ReminderItem[]> {
  const listName = typeof payload.list === 'string' ? payload.list.trim() : '';
  const includeCompleted = payload.include_completed === true;
  const limit = typeof payload.limit === 'number' ? payload.limit : 20;

  const lines = [
    ...sharedAppleScriptHandlers(),
    'tell application "Reminders"',
    'set outputLines to {}',
    `set reminderLimit to ${Math.max(1, Math.min(limit, 200))}`,
    'set emittedCount to 0',
  ];

  if (listName) {
    lines.push(`set targetLists to {list "${escapeAppleScriptString(listName)}"}`);
  } else {
    lines.push('set targetLists to every list');
  }

  const reminderQuery = includeCompleted
    ? '(every reminder of reminderList)'
    : '(every reminder of reminderList whose completed is false)';
  lines.push(
    'repeat with reminderList in targetLists',
    'set reminderListName to my sanitizeText(name of reminderList)',
    // Fetch values in bulk; the item loop below only formats local AppleScript lists.
    `set {reminderIds, reminderNames, reminderCompleted} to {id, name, completed} of ${reminderQuery}`,
    'set reminderBodies to {}',
    'try',
    `set reminderBodies to body of ${reminderQuery}`,
    'end try',
    'set reminderDates to {}',
    'try',
    `set reminderDates to remind me date of ${reminderQuery}`,
    'end try',
    'repeat with reminderIndex from 1 to count of reminderIds',
    'set rawNotes to ""',
    'if reminderIndex <= (count of reminderBodies) then set rawNotes to item reminderIndex of reminderBodies',
    'set reminderNotes to my sanitizeText(rawNotes)',
    'set rawRemindDate to missing value',
    'if reminderIndex <= (count of reminderDates) then set rawRemindDate to item reminderIndex of reminderDates',
    'set remindDateText to my isoDateText(rawRemindDate)',
    'set reminderLine to (item reminderIndex of reminderIds as text) & "|" & reminderListName & "|" & (my sanitizeText(item reminderIndex of reminderNames)) & "|" & (item reminderIndex of reminderCompleted as text) & "|" & reminderNotes & "|" & remindDateText',
    'set end of outputLines to reminderLine',
    'set emittedCount to emittedCount + 1',
    'if emittedCount >= reminderLimit then exit repeat',
    'end repeat',
    'if emittedCount >= reminderLimit then exit repeat',
    'end repeat',
    'return my joinLines(outputLines)',
    'end tell'
  );

  const scriptStartedAt = Date.now();
  const output = await runAppleScript(lines);
  const scriptMs = Date.now() - scriptStartedAt;
  const parseStartedAt = Date.now();
  const reminders = output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [id, list, title, completedRaw, notes, remindAtRaw] = parseLine(line);
      return {
        id,
        list,
        title,
        completed: completedRaw === 'true',
        notes: notes || undefined,
        remindAtMs: parseAppleScriptDate(remindAtRaw),
      } satisfies ReminderItem;
    });
  const parseMs = Date.now() - parseStartedAt;
  logger.info('Reminders list_reminders completed', {
    hasListFilter: Boolean(listName),
    includeCompleted,
    limit,
    scriptMs,
    parseMs,
    count: reminders.length,
  });
  return reminders;
}

async function getReminder(payload: Record<string, unknown>): Promise<ReminderItem> {
  const listName = typeof payload.list === 'string' ? payload.list.trim() : '';
  const reminderId = typeof payload.reminder_id === 'string' ? payload.reminder_id.trim() : '';

  if (!listName) {
    throw new Error('list is required for get_reminder');
  }
  if (!reminderId) {
    throw new Error('reminder_id is required for get_reminder');
  }

  const output = await runAppleScript([
    ...sharedAppleScriptHandlers(),
    'tell application "Reminders"',
    `tell list "${escapeAppleScriptString(listName)}"`,
    `set targetReminder to first reminder whose id is "${escapeAppleScriptString(reminderId)}"`,
    'set rawNotes to ""',
    'try',
    'set rawNotes to body of targetReminder',
    'end try',
    'set rawRemindDate to missing value',
    'try',
    'set rawRemindDate to remind me date of targetReminder',
    'end try',
    `return (id of targetReminder as text) & "|" & (my sanitizeText("${escapeAppleScriptString(listName)}")) & "|" & (my sanitizeText(name of targetReminder)) & "|" & (completed of targetReminder as text) & "|" & (my sanitizeText(rawNotes)) & "|" & (my isoDateText(rawRemindDate))`,
    'end tell',
    'end tell',
  ]);

  const [id, list, title, completedRaw, notes, remindAtRaw] = parseLine(output);
  return {
    id,
    list,
    title,
    completed: completedRaw === 'true',
    notes: notes || undefined,
    remindAtMs: parseAppleScriptDate(remindAtRaw),
  };
}

async function createReminder(payload: Record<string, unknown>): Promise<ReminderItem> {
  const requestedListName = typeof payload.list === 'string' ? payload.list.trim() : '';
  const title = typeof payload.title === 'string' ? payload.title.trim() : '';
  const notes = typeof payload.notes === 'string' ? payload.notes.trim() : '';
  const remindAtMs = typeof payload.remind_at_ms === 'number' ? payload.remind_at_ms : undefined;
  const hasRemindAt = typeof remindAtMs === 'number' && Number.isFinite(remindAtMs);

  if (!title) {
    throw new Error('title is required for create_reminder');
  }
  const listName = requestedListName
    ? resolveReminderListName(requestedListName, await listReminderLists())
    : '';

  const lines = [
    ...sharedAppleScriptHandlers(),
  ];

  if (hasRemindAt) {
    lines.push(...buildAppleScriptDateVar('remindDate', remindAtMs));
  }

  const properties: string[] = [`name:"${escapeAppleScriptString(title)}"`];
  if (notes) {
    properties.push(`body:"${escapeAppleScriptString(notes)}"`);
  }
  if (hasRemindAt) {
    properties.push('remind me date:remindDate');
  }

  lines.push(
    'tell application "Reminders"',
    ...(listName
      ? [`tell list "${escapeAppleScriptString(listName)}"`]
      : ['set targetList to default list', 'tell targetList']),
    `set newReminder to make new reminder with properties {${properties.join(', ')}}`,
  );

  if (notes) {
    lines.push(
      'try',
      'set storedBody to body of newReminder',
      `if storedBody is missing value or (storedBody as text) is "" then set body of newReminder to "${escapeAppleScriptString(notes)}"`,
      'end try',
    );
  }
  if (hasRemindAt) {
    lines.push(
      'set rawRemindDate to remind me date of newReminder',
      'if rawRemindDate is missing value then',
      'set remind me date of newReminder to remindDate',
      'set rawRemindDate to remind me date of newReminder',
      'end if',
    );
  } else {
    lines.push('set rawRemindDate to remind me date of newReminder');
  }

  lines.push(
    `return (id of newReminder as text) & "|" & ${listName ? `(my sanitizeText("${escapeAppleScriptString(listName)}"))` : '(my sanitizeText(name of targetList))'} & "|" & (my sanitizeText(name of newReminder)) & "|" & (completed of newReminder as text) & "|" & (my isoDateText(rawRemindDate))`,
    'end tell',
    'end tell'
  );

  const output = await runAppleScript(lines);
  const [id, list, parsedTitle, completedRaw, remindAtRaw] = parseLine(output);
  return {
    id,
    list,
    title: parsedTitle,
    completed: completedRaw === 'true',
    remindAtMs: remindAtRaw === undefined ? undefined : parseAppleScriptDate(remindAtRaw),
  };
}

async function updateReminder(payload: Record<string, unknown>): Promise<ReminderItem> {
  const listName = typeof payload.list === 'string' ? payload.list.trim() : '';
  const reminderId = typeof payload.reminder_id === 'string' ? payload.reminder_id.trim() : '';
  const hasTitle = typeof payload.title === 'string';
  const title = hasTitle ? (payload.title as string).trim() : '';
  const hasNotes = Object.prototype.hasOwnProperty.call(payload, 'notes') && typeof payload.notes === 'string';
  const notes = hasNotes ? (payload.notes as string) : '';
  const hasCompleted = typeof payload.completed === 'boolean';
  const completed = hasCompleted ? payload.completed : false;
  const hasRemindAt = typeof payload.remind_at_ms === 'number' && Number.isFinite(payload.remind_at_ms);
  const remindAtMs = hasRemindAt ? payload.remind_at_ms as number : undefined;
  const clearRemindAt = payload.clear_remind_at === true;

  if (!listName) {
    throw new Error('list is required for update_reminder');
  }
  if (!reminderId) {
    throw new Error('reminder_id is required for update_reminder');
  }
  if (!hasTitle && !hasNotes && !hasCompleted && !hasRemindAt && !clearRemindAt) {
    throw new Error('at least one field must be provided for update_reminder');
  }

  const lines = [
    ...sharedAppleScriptHandlers(),
  ];

  if (typeof remindAtMs === 'number') {
    lines.push(...buildAppleScriptDateVar('remindDate', remindAtMs));
  }

  lines.push(
    'tell application "Reminders"',
    `tell list "${escapeAppleScriptString(listName)}"`,
    `set targetReminder to first reminder whose id is "${escapeAppleScriptString(reminderId)}"`,
  );

  if (hasTitle && title) {
    lines.push(`set name of targetReminder to "${escapeAppleScriptString(title)}"`);
  }
  if (hasNotes) {
    lines.push(`set body of targetReminder to "${escapeAppleScriptString(notes)}"`);
  }
  if (typeof remindAtMs === 'number') {
    lines.push('set remind me date of targetReminder to remindDate');
  }
  if (clearRemindAt) {
    lines.push('set remind me date of targetReminder to missing value');
  }
  if (hasCompleted) {
    lines.push(`set completed of targetReminder to ${completed ? 'true' : 'false'}`);
  }

  lines.push(
    `return (id of targetReminder as text) & "|" & (my sanitizeText("${escapeAppleScriptString(listName)}")) & "|" & (my sanitizeText(name of targetReminder)) & "|" & (completed of targetReminder as text)`,
    'end tell',
    'end tell',
  );

  const output = await runAppleScript(lines);
  const [id, list, parsedTitle, completedRaw] = parseLine(output);
  return {
    id,
    list,
    title: parsedTitle,
    completed: completedRaw === 'true',
  };
}

async function deleteReminder(payload: Record<string, unknown>): Promise<{
  id: string;
  list: string;
  title: string;
  deleted: boolean;
}> {
  const listName = typeof payload.list === 'string' ? payload.list.trim() : '';
  const reminderId = typeof payload.reminder_id === 'string' ? payload.reminder_id.trim() : '';

  if (!listName) {
    throw new Error('list is required for delete_reminder');
  }
  if (!reminderId) {
    throw new Error('reminder_id is required for delete_reminder');
  }

  const output = await runAppleScript([
    ...sharedAppleScriptHandlers(),
    'tell application "Reminders"',
    `tell list "${escapeAppleScriptString(listName)}"`,
    `set targetReminder to first reminder whose id is "${escapeAppleScriptString(reminderId)}"`,
    'set reminderTitle to my sanitizeText(name of targetReminder)',
    'delete targetReminder',
    'return reminderTitle',
    'end tell',
    'end tell',
  ]);

  return {
    id: reminderId,
    list: listName,
    title: output,
    deleted: true,
  };
}

export const remindersConnector: Connector = {
  id: 'reminders',
  label: 'Reminders',
  capabilities: ['get_status', 'list_lists', 'list_reminders', 'create_reminder', 'update_reminder', 'delete_reminder'],
  getCachedStatus(): ConnectorStatus {
    return buildRemindersStatus(this.capabilities);
  },
  async getStatus(): Promise<ConnectorStatus> {
    if (process.platform === 'darwin') await syncRemindersPassiveAuthorization();
    return buildRemindersStatus(this.capabilities);
  },
  async execute(action: string, payload: Record<string, unknown>): Promise<ConnectorExecutionResult> {
    const summary = getHostConnectorCopy(getHostUiLocale()).reminders.summary;
    switch (action) {
      case 'get_status':
        return { data: await this.getStatus() };
      case 'probe_access': {
        const lists = await probeRemindersAccess();
        return {
          data: await this.getStatus(),
          summary: summary.access(lists.length, false),
        };
      }
      case 'repair_permissions': {
        resetRemindersConnectorReadiness();
        const lists = await probeRemindersAccess();
        return {
          data: await this.getStatus(),
          summary: summary.access(lists.length, true),
        };
      }
      case 'disconnect':
      case 'remove':
        resetRemindersConnectorReadiness();
        return {
          data: await this.getStatus(),
          summary: summary[action],
        };
      case 'list_lists': {
        const lists = await readWithPermissionStatus(listReminderLists);
        markRemindersReadReady(lists.length === 0);
        return {
          data: lists,
          summary: summary.collections(lists.length),
        };
      }
      case 'list_reminders': {
        const reminders = await readWithPermissionStatus(() => listReminders(payload));
        markRemindersReadReady();
        return {
          data: reminders,
          summary: summary.items(reminders.length),
        };
      }
      case 'get_reminder': {
        const reminder = await getReminder(payload);
        markRemindersReadReady();
        return {
          data: reminder,
          summary: summary.detail(reminder.title),
        };
      }
      case 'create_reminder': {
        const reminder = await createReminder(payload);
        const { separator, reminders: copy } = getHostConnectorCopy(getHostUiLocale());
        return {
          data: reminder,
          summary: `${copy.created}${separator}${reminder.title}`,
        };
      }
      case 'update_reminder': {
        const reminder = await updateReminder(payload);
        const { separator, reminders: copy } = getHostConnectorCopy(getHostUiLocale());
        return {
          data: reminder,
          summary: `${copy.updated}${separator}${reminder.title}`,
        };
      }
      case 'delete_reminder': {
        const reminder = await deleteReminder(payload);
        const { separator, reminders: copy } = getHostConnectorCopy(getHostUiLocale());
        return {
          data: reminder,
          summary: `${copy.deleted}${separator}${reminder.title}`,
        };
      }
      default:
        throw new Error(`Unsupported reminders action: ${action}`);
    }
  },
};
