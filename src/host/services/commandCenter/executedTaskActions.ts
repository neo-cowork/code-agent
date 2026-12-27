import path from 'path';
import { formatCuaSensitiveStepReport } from '../../../shared/constants/cuaSensitiveStep';
import { CUA_READONLY_TOOLS } from '../../mcp/cuaSessionLock';
import { getModifiedFilePath, isFileMutationTool } from '../../agent/runtime/toolArtifactRepairPolicy';
import { canonicalizeWorkspacePath } from '../../runtime/workspaceScope';
import { isUnavailableModelService } from './sessionTaskStopConclusion';
import { TASK_SERVICE_UNAVAILABLE, appendSavedFiles, modelTimeoutCopy, type SentActions } from '../../../shared/i18n/backgroundTaskStop';

export interface ExecutedTaskAction {
  action: string;
  key?: string;
  /** Written file: the raw path while recording, a display path (relative to the task folder or the bare name) once formatted. */
  file?: string;
  /** A desktop batch: a safe label per requested step, by index. Steps that only look or move have none. */
  steps?: Array<ExecutedTaskAction | undefined>;
}

const EXECUTED_TASK_ACTIONS_LIMIT = 12;

const CUA_PREFIX_RE = /^mcp_+cua-driver_+(.+)$/;

const COMPUTER_READONLY_ACTIONS = new Set([
  'get_state',
  'observe',
  'get_ax_elements',
  'get_windows',
  'diagnose_app',
  'screenshot',
  'cursor_position',
  'locate_element',
  'locate_text',
  'locate_role',
  'get_elements',
  'zoom',
  'move',
]);

const BROWSER_MUTATING_ACTIONS = new Set([
  'click',
  'click_text',
  'type',
  'press_key',
  'drag',
]);

/** Clicks, key presses and typing can submit something. Scrolling or opening an app cannot. */
const SENT_ACTIONS = new Set([
  'click',
  'double_click',
  'doubleClick',
  'right_click',
  'rightClick',
  'triple_click',
  'click_text',
  'smart_click',
  'drag',
  'mouse_down',
  'mouse_up',
  'type',
  'type_text',
  'smart_type',
  'set_value',
  'press_key',
  'key',
  'hotkey',
  'hold_key',
]);

const SAFE_NAMED_KEYS: Record<string, string> = {
  return: 'Return',
  enter: 'Enter',
  tab: 'Tab',
  escape: 'Escape',
  esc: 'Esc',
  space: 'Space',
  backspace: 'Backspace',
  delete: 'Delete',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  page_up: 'PageUp',
  pagedown: 'PageDown',
  page_down: 'PageDown',
  f1: 'F1',
  f2: 'F2',
  f3: 'F3',
  f4: 'F4',
  f5: 'F5',
  f6: 'F6',
  f7: 'F7',
  f8: 'F8',
  f9: 'F9',
  f10: 'F10',
  f11: 'F11',
  f12: 'F12',
};

const MODIFIER_NAMES: Record<string, string> = {
  cmd: 'Cmd',
  command: 'Cmd',
  meta: 'Cmd',
  super: 'Super',
  ctrl: 'Ctrl',
  control: 'Ctrl',
  alt: 'Alt',
  option: 'Option',
  shift: 'Shift',
};

/** Shift, Alt and Option still type a character, so only a command modifier makes a printable key safe to name. */
const COMMAND_MODIFIERS = new Set(['Cmd', 'Super', 'Ctrl']);

function normalizeModifier(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  return MODIFIER_NAMES[raw.trim().toLowerCase()];
}

// Never record raw typed text, values, element tokens, coordinates, or bare printable chars.
function safeKeyLabel(rawKey: unknown, rawModifiers?: unknown): string | undefined {
  if (typeof rawKey !== 'string') return undefined;
  const trimmed = rawKey.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  const modifiers = Array.isArray(rawModifiers)
    ? rawModifiers.map(normalizeModifier)
    : [];
  if (modifiers.some((m) => !m)) return undefined;
  const named = SAFE_NAMED_KEYS[lower];
  if (named) {
    return modifiers.length ? `${modifiers.join('+')}+${named}` : named;
  }
  if (modifiers.some((m) => m && COMMAND_MODIFIERS.has(m)) && /^[a-z0-9]$/i.test(trimmed)) {
    return `${modifiers.join('+')}+${trimmed.toUpperCase()}`;
  }
  return undefined;
}

function safeHotkeyLabel(rawKeys: unknown): string | undefined {
  if (!Array.isArray(rawKeys) || rawKeys.length === 0 || rawKeys.length > 4) return undefined;
  let hasModifier = false;
  let hasPrintable = false;
  const parts: string[] = [];
  for (const item of rawKeys) {
    if (typeof item !== 'string') return undefined;
    const trimmed = item.trim();
    const lower = trimmed.toLowerCase();
    const mod = MODIFIER_NAMES[lower];
    if (mod) {
      hasModifier = true;
      parts.push(mod);
      continue;
    }
    const named = SAFE_NAMED_KEYS[lower];
    if (named) {
      parts.push(named);
      continue;
    }
    if (/^[a-z0-9]$/i.test(trimmed)) {
      hasPrintable = true;
      parts.push(trimmed.toUpperCase());
      continue;
    }
    return undefined;
  }
  if (hasPrintable && !parts.some((part) => COMMAND_MODIFIERS.has(part))) return undefined;
  return hasModifier ? parts.join('+') : undefined;
}

/** Observe mode and steps handed back to the user report success although the tool never ran. */
function neverRan(metadata: Record<string, unknown> | undefined): boolean {
  return metadata?.executionStarted === false || Boolean(metadata?.skipped)
    || Boolean(metadata?.denialSource) || Boolean(metadata?.cancellationReason);
}

/** A failed look after a delivered click or key press does not undo it. */
export function wasActionExecuted(result: { success: boolean; metadata?: Record<string, unknown> }): boolean {
  return (result.success || result.metadata?.actionDelivered === true) && !neverRan(result.metadata);
}

/** A batch stops at its first failed step, so its indexed results say which steps before that were delivered. */
function deliveredBatchSteps(
  steps: NonNullable<ExecutedTaskAction['steps']>,
  executed: boolean,
  metadata: Record<string, unknown> | undefined,
): ExecutedTaskAction[] {
  if (!executed && neverRan(metadata)) return [];
  const results = metadata?.results;
  if (!Array.isArray(results)) return executed ? flattenBatches([{ action: 'computer_batch', steps }]) : [];
  return (results as Array<{ index?: unknown; action?: unknown; success?: unknown } | null>).flatMap((result) => {
    if (result?.success !== true) return [];
    const ran = describeMutatingDesktopAction('computer_use', { action: result.action });
    const asked = steps[Number(result.index)];
    const step = asked?.action === ran?.action ? asked : ran;
    return step ? [step] : [];
  });
}

/** Lists the steps of a batch in place of the batch. */
function flattenBatches(actions: readonly ExecutedTaskAction[]): ExecutedTaskAction[] {
  return actions.flatMap((item) => item.steps
    ? flattenBatches(item.steps.filter((step): step is ExecutedTaskAction => step !== undefined))
    : [item]);
}

export function describeMutatingDesktopAction(
  toolName: string,
  args?: Record<string, unknown>,
): ExecutedTaskAction | undefined {
  // A written file is not a click, key press or typing, so it never sets sentActions.
  if (isFileMutationTool(toolName)) {
    const file = getModifiedFilePath({ arguments: args ?? {} });
    return file ? { action: 'write_file', file } : { action: 'write_file' };
  }
  const cuaMatch = CUA_PREFIX_RE.exec(toolName);
  if (cuaMatch) {
    const bare = cuaMatch[1];
    if (CUA_READONLY_TOOLS.has(bare)) return undefined;
    if (bare === 'press_key') {
      const key = safeKeyLabel(args?.key, args?.modifiers);
      return key ? { action: 'press_key', key } : { action: 'press_key' };
    }
    if (bare === 'hotkey') {
      const key = safeHotkeyLabel(args?.keys);
      return key ? { action: 'hotkey', key } : { action: 'hotkey' };
    }
    return { action: bare };
  }

  if (toolName === 'computer_use' || toolName === 'Computer') {
    const mutation = args?.mutation && typeof args.mutation === 'object'
      ? args.mutation as Record<string, unknown>
      : undefined;
    const kind = typeof mutation?.kind === 'string'
      ? mutation.kind
      : typeof args?.action === 'string'
        ? args.action
        : undefined;
    if (!kind || COMPUTER_READONLY_ACTIONS.has(kind)) return undefined;
    if (kind === 'press_key' || kind === 'key') {
      const key = safeKeyLabel(mutation?.key ?? args?.key, mutation?.modifiers ?? args?.modifiers);
      return key ? { action: 'press_key', key } : { action: 'press_key' };
    }
    if (kind === 'hotkey') {
      const key = safeHotkeyLabel(mutation?.keys ?? args?.keys);
      return key ? { action: 'hotkey', key } : { action: 'hotkey' };
    }
    if (kind === 'computer_batch') {
      const steps = Array.isArray(args?.actions) ? args.actions as Array<Record<string, unknown> | undefined> : [];
      return { action: kind, steps: steps.map((step) => describeMutatingDesktopAction(toolName, step ?? undefined)) };
    }
    return { action: kind };
  }

  if (toolName === 'Browser' || toolName === 'browser_action') {
    const action = typeof args?.action === 'string' ? args.action : undefined;
    if (!action || !BROWSER_MUTATING_ACTIONS.has(action)) return undefined;
    if (action === 'press_key') {
      const key = safeKeyLabel(args?.key, args?.modifiers);
      return key ? { action: 'press_key', key } : { action: 'press_key' };
    }
    return { action };
  }

  return undefined;
}

/** The task folder is stored canonical (e.g. /private/tmp on macOS), a tool may report the path it was given. */
function canonicalFile(file: string): string | undefined {
  try {
    return canonicalizeWorkspacePath(file);
  } catch {
    return undefined;
  }
}

/** Relative to the task folder when inside it, otherwise only the file name: never an absolute home path. */
function displayWrittenFile(file: string | undefined, root: string | undefined): string | undefined {
  const raw = file?.trim();
  if (!raw) return undefined;
  if (path.isAbsolute(raw)) {
    for (const candidate of [raw, canonicalFile(raw)]) {
      const relative = root && candidate ? path.relative(root, candidate) : '';
      if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return relative.split(path.sep).join('/');
    }
    return path.basename(raw);
  }
  const segments = raw.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').split('/');
  return segments.includes('..') || segments[0].startsWith('~') ? path.basename(raw) : segments.join('/');
}

function formatOne(item: ExecutedTaskAction, locale: 'zh' | 'en'): string {
  if (item.action === 'write_file') {
    if (locale === 'zh') return item.file ? `已保存文件 ${item.file}` : '已保存文件';
    return item.file ? `saved file ${item.file}` : 'saved a file';
  }
  if (locale === 'zh') {
    switch (item.action) {
      case 'smart_click':
      case 'click': return '点击';
      case 'double_click':
      case 'doubleClick': return '双击';
      case 'right_click':
      case 'rightClick': return '右键点击';
      case 'triple_click': return '三击';
      case 'click_text': return '点击文本';
      case 'drag': return '拖拽';
      case 'scroll': return '滚动';
      case 'type':
      case 'smart_type':
      case 'type_text':
      case 'set_value': return '输入文本';
      case 'press_key':
      case 'key': return item.key ? `按下 ${item.key} 键` : '按键';
      case 'hotkey': return item.key ? `按下快捷键 ${item.key}` : '按下快捷键';
      case 'hold_key': return '长按按键';
      case 'mouse_down':
      case 'mouse_up': return '鼠标操作';
      case 'open_application': return '打开应用';
      case 'write_clipboard': return '写入剪贴板';
      default: return `桌面操作（${item.action}）`;
    }
  }
  switch (item.action) {
    case 'smart_click':
    case 'click': return 'click';
    case 'double_click':
    case 'doubleClick': return 'double-click';
    case 'right_click':
    case 'rightClick': return 'right-click';
    case 'triple_click': return 'triple-click';
    case 'click_text': return 'clicked text';
    case 'drag': return 'drag';
    case 'scroll': return 'scroll';
    case 'type':
    case 'smart_type':
    case 'type_text':
    case 'set_value': return 'typed text';
    case 'press_key':
    case 'key': return item.key ? `pressed ${item.key}` : 'key press';
    case 'hotkey': return item.key ? `hotkey ${item.key}` : 'hotkey';
    case 'hold_key': return 'held key';
    case 'mouse_down':
    case 'mouse_up': return 'mouse action';
    case 'open_application': return 'opened application';
    case 'write_clipboard': return 'wrote clipboard';
    default: return `desktop action (${item.action})`;
  }
}

function formatExecutedTaskActions(
  actions: readonly ExecutedTaskAction[],
  locale: 'zh' | 'en',
): string[] {
  const shown = actions.slice(0, EXECUTED_TASK_ACTIONS_LIMIT).map((item) => formatOne(item, locale));
  const extra = actions.length - EXECUTED_TASK_ACTIONS_LIMIT;
  if (extra > 0) {
    shown.push(locale === 'zh' ? `另有 ${extra} 步` : `${extra} more steps`);
  }
  return shown;
}

/** Distinct labels of the clicks, key presses and typing among these actions, or undefined when there were none. */
export function selectSentActions(
  actions: readonly ExecutedTaskAction[] | undefined,
  locale: 'zh' | 'en',
): SentActions | undefined {
  const distinct = new Map(flattenBatches(actions ?? [])
    .filter((item) => SENT_ACTIONS.has(item.action))
    .map((item) => [formatOne(item, locale), item]));
  return distinct.size ? { labels: formatExecutedTaskActions([...distinct.values()], locale), locale } : undefined;
}

/** What the main chat has to say about sent actions: the check comes before any offer to continue. */
export function sentActionsReportRule(locale: 'zh' | 'en'): string {
  return locale === 'zh'
    ? '汇报时必须先说明这些操作已经发出、结果还没有确认，并请用户先查看目标窗口或页面。提醒查看之后，才可以提出继续，不要直接建议回复「继续」或重做这些操作。'
    : 'In the report, first say that these actions were already sent and their results are unconfirmed, and ask the user to check the target window or page first. Only after that may you offer to continue. Do not directly suggest replying "continue" or redoing these actions.';
}

function formatExecutedTaskActionsNote(
  actions: readonly ExecutedTaskAction[],
  locale: 'zh' | 'en',
): string {
  const labels = formatExecutedTaskActions(actions, locale);
  const fileRule = !actions.some(item => item.action === 'write_file') ? '' : locale === 'zh'
    ? '保存文件只证明写入。说明后台任务停下前未完成最终交付核验。若你又读过文件，只说具体看到了什么，不能笼统说文件已验证或任务已完成。'
    : 'A save proves a write only. Say the background task stopped before final delivery checks. If you read files afterwards, state only what you observed. Do not label them verified or the task complete.';
  const rule = (selectSentActions(actions, locale) ? sentActionsReportRule(locale) : '') + fileRule;
  if (locale === 'zh') {
    return `停下前已执行的操作：${labels.join('、')}。请勿将这些已执行的操作说成未执行，也不要建议用户盲目重复；但这些记录本身不证明业务提交已发送或已成功，未完成或未核实的步骤仍需如实说明。${rule}`;
  }
  return `Actions already executed before stopping: ${labels.join(', ')}. Do not describe these executed actions as not executed, and do not suggest blindly repeating them; these records do not by themselves prove a submission was sent or succeeded, so report any unfinished or unverified steps accurately.${rule && ` ${rule}`}`;
}

export class ExecutedTaskActionsTracker {
  private readonly completedByUser = new Map<string, string>();
  private readonly pending = new Map<string, ExecutedTaskAction>();
  private readonly executed = new Map<string, ExecutedTaskAction[]>();

  recordStart(taskId: string, callId: string, toolName: string, args?: Record<string, unknown>): void {
    const action = describeMutatingDesktopAction(toolName, args);
    if (action) this.pending.set(`${taskId}:${callId}`, action);
  }

  recordEnd(taskId: string, callId: string, executed: boolean, metadata?: Record<string, unknown>): void {
    const key = `${taskId}:${callId}`;
    const pending = this.pending.get(key);
    this.pending.delete(key);
    if (!pending) return;
    if (pending.steps) {
      const delivered = deliveredBatchSteps(pending.steps, executed, metadata);
      if (delivered.length) this.executed.set(taskId, [...(this.executed.get(taskId) ?? []), ...delivered]);
      return;
    }
    if (!executed) {
      if (metadata?.code === 'SENSITIVE_STEP_HANDBACK' && metadata.executionStarted === false
        && metadata.outcome === 'done_by_user' && typeof metadata.sensitiveStepKind === 'string') {
        this.completedByUser.set(taskId, metadata.sensitiveStepKind);
      }
      return;
    }
    const outputPath = metadata?.outputPath;
    // The tool's own resolved path wins over the path the model asked for.
    const action = pending.action === 'write_file' && typeof outputPath === 'string' && outputPath.trim()
      ? { ...pending, file: outputPath }
      : pending;
    const list = this.executed.get(taskId) ?? [];
    if (action.action === 'write_file' && list.some((item) => item.action === 'write_file' && item.file === action.file)) return;
    list.push(action);
    this.executed.set(taskId, list);
  }

  hasActions(taskId: string): boolean {
    return this.executed.has(taskId);
  }

  sentActions(taskId: string, locale: 'zh' | 'en'): SentActions | undefined {
    return selectSentActions(this.executed.get(taskId), locale);
  }

  take(taskId: string): ExecutedTaskAction[] | undefined {
    const list = this.executed.get(taskId);
    this.executed.delete(taskId);
    const prefix = `${taskId}:`;
    for (const key of this.pending.keys()) {
      if (key.startsWith(prefix)) this.pending.delete(key);
    }
    return list;
  }

  applyOnSettle(
    task: {
      id: string; executedActions?: string[]; sentActions?: true; sensitiveStepReport?: string;
      workspaceScope?: { primaryRoot?: string }; leftoverPaths?: string[]; stopped?: { content: string; kind?: string };
    },
    status: 'completed' | 'failed' | 'cancelled',
    detail: string | undefined,
    modelNote: string | undefined,
    locale: 'zh' | 'en',
  ): string | undefined {
    const root = task.workspaceScope?.primaryRoot;
    const manualStep = this.completedByUser.get(task.id);
    this.completedByUser.delete(task.id);
    // An unfinished delete or a leftover pending draft keeps its own report.
    const actions = this.take(task.id)
      ?.filter((item) => item.action !== 'write_file' || !task.leftoverPaths)
      .map((item) => item.action === 'write_file' ? { ...item, file: displayWrittenFile(item.file, root) } : item);
    if ((status !== 'failed' && status !== 'cancelled') || !actions?.length) return modelNote;
    task.executedActions = formatExecutedTaskActions(actions, locale);
    if (selectSentActions(actions, locale)) task.sentActions = true;
    // The stop notice must not read as if nothing was done.
    const files = actions.flatMap((item) => item.action === 'write_file' && item.file ? [item.file] : []);
    // The generic stop reason exists in Chinese only.
    if (task.stopped && !task.sentActions && (files.length || locale === 'en')) {
      const timeout = modelTimeoutCopy(detail);
      if (timeout) {
        task.stopped.content = timeout[locale];
      } else if (task.stopped.kind === 'error' && detail && isUnavailableModelService(detail)) {
        task.stopped.content = TASK_SERVICE_UNAVAILABLE[locale];
      }
    }
    if (files.length && task.stopped) {
      const shown = files.slice(0, EXECUTED_TASK_ACTIONS_LIMIT);
      task.stopped.content = appendSavedFiles(task.stopped.content, shown, files.length - shown.length, locale);
    }
    const manual = manualStep && !task.sensitiveStepReport
      ? formatCuaSensitiveStepReport(locale, manualStep, 'done_by_user') : undefined;
    if (manual && task.stopped) task.stopped.content = manual + ' ' + task.stopped.content;
    return [modelNote ?? detail, manual, formatExecutedTaskActionsNote(actions, locale)].filter(Boolean).join('\n');
  }
}
