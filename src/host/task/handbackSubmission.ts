import type { Message, ToolCall, ToolResult } from '../../shared/contract';
import {
  CUA_TEXT_INPUT_TOOLS,
  CUA_HANDBACK_SUBMISSION_COPY,
} from '../../shared/constants/cuaSensitiveStep';
import type { SessionTaskResultStatusWordLocale } from '../../shared/constants/sessionCommandCenter';
import { CUA_READONLY_TOOLS } from '../mcp/cuaSessionLock';
import { parseCuaToolName } from '../permissions/cuaAppTarget';
import {
  desktopWindowTarget,
  sameDesktopWindow,
  type DesktopWindowTarget,
} from './desktopVerification';

const WINDOW_READ_TOOLS = new Set(['get_window_state', 'get_accessibility_tree']);
const OUTPUT_TRUNCATED_MARKER = '[Output truncated:';
const MAX_QUOTES = 3;
const MAX_QUOTE_CHARS = 80;

const PRIVATE_FIELD_LABEL = /密码|口令|验证码|动态码|\b(?:password|passphrase|passcode|code|pin|otp|2fa)\b/iu;
const INPUT_FIELD_ROLE = /^ax(?:text(?:field|area)|securetextfield|combobox|searchfield)$/i;
const STATIC_TEXT_ROLE = /^axstatictext$/i;
const WINDOW_ROLE = /^axwindow$/i;
const TREE_ROW = /^\s*-\s+(?:\[(\d+)\]\s+)?(AX[A-Za-z0-9_]+)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+=\s*"((?:[^"\\]|\\.)*)")?(?:\s+\(([^\n]*)\))?(?:\s+\[.*\])?\s*$/;

interface ParsedWindowRead {
  usable: boolean;
  truncated: boolean;
  windowTitles: string[];
  staticTexts: string[];
}

interface HandbackAttempt {
  handbackId: string;
  window: DesktopWindowTarget | undefined;
  beforeRead: ParsedWindowRead | undefined;
  sameWindowSubmissions: number;
  otherWindowReturns: number;
  afterRead: ParsedWindowRead | undefined;
}

interface PrivacyCorpus {
  fieldValues: string[];
  /** Every label under which a field value was seen. An empty label marks a secure or unnamed field. */
  labelsByFieldValue: Map<string, Set<string>>;
  fieldLabelsLower: Set<string>;
  /** Labelled ordinary fields that a window read shows holding what Neo typed there, in the order proven. */
  enteredFields: string[];
  windowTitlesByTarget: Array<{ window: DesktopWindowTarget; titles: string[] }>;
}

/** The element a hand-back was raised for. No generated line may describe it. */
interface HandedBackElement { window: DesktopWindowTarget | undefined; index: number }

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function unescapeQuoted(value: string | undefined): string {
  if (!value) return '';
  return value.replace(/\\(["\\])/g, '$1');
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function firstNonEmptyString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

function tryParseJsonRecord(raw: string): Record<string, unknown> {
  if (!raw.trimStart().startsWith('{')) return {};
  try {
    return record(JSON.parse(raw));
  } catch {
    return {};
  }
}

function hasAxTreeRows(text: string): boolean {
  return /^\s*-\s+(?:\[\d+\]\s+)?AX[A-Za-z0-9_]+\b/m.test(text);
}

function extractTreeAndElements(result: ToolResult): {
  rawOutput: string;
  structured: Record<string, unknown>;
  outputJson: Record<string, unknown>;
  treeMarkdown: string | undefined;
  elements: unknown[] | undefined;
} {
  const rawOutput = typeof result.output === 'string' ? result.output : '';
  const structured = record(result.metadata?.mcpStructuredContent);
  const outputJson = tryParseJsonRecord(rawOutput);
  const treeMarkdown = typeof structured.tree_markdown === 'string'
    ? structured.tree_markdown
    : typeof outputJson.tree_markdown === 'string'
      ? outputJson.tree_markdown
      : hasAxTreeRows(rawOutput)
        ? rawOutput
        : undefined;
  const elements = Array.isArray(structured.elements)
    ? structured.elements
    : Array.isArray(outputJson.elements)
      ? outputJson.elements
      : undefined;
  return { rawOutput, structured, outputJson, treeMarkdown, elements };
}

function isReturnKeyToken(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return normalized === 'return' || normalized === 'enter';
}

function hasNoModifiers(modifiers: unknown): boolean {
  if (modifiers === undefined || modifiers === null) return true;
  return Array.isArray(modifiers) && modifiers.length === 0;
}

function isPlainReturnSubmissionCall(bareTool: string, args: Record<string, unknown> | undefined): boolean {
  if (!args) return false;
  if (!hasNoModifiers(args.modifiers)) return false;
  if (bareTool === 'press_key') {
    return isReturnKeyToken(args.key);
  }
  if (bareTool === 'hotkey') {
    const rawKeys = args.keys;
    if (typeof rawKeys === 'string') return isReturnKeyToken(rawKeys);
    if (Array.isArray(rawKeys)) return rawKeys.length === 1 && isReturnKeyToken(rawKeys[0]);
    return false;
  }
  return false;
}

function isExecutedToolResult(result: ToolResult): boolean {
  return result.success === true
    && result.metadata?.executionStarted !== false
    && result.metadata?.code !== 'SENSITIVE_STEP_HANDBACK'
    && result.metadata?.skipped !== true
    && !result.metadata?.cancellationReason
    && result.metadata?.cancelled !== true
    && result.metadata?.code !== 'CANCELLED'
    && result.metadata?.declined !== true
    && !['declined', 'skipped', 'cancelled', 'canceled', 'denied'].includes(String(result.metadata?.outcome))
    && !result.metadata?.denialSource;
}

function collectPrivacyCorpus(
  messages: readonly Message[],
  callsById: Map<string, ToolCall>,
  handedBack: readonly HandedBackElement[],
): PrivacyCorpus {
  const rawValues = new Set<string>();
  const labelsByFieldValue = new Map<string, Set<string>>();
  const executedInputs = new Set<string>();
  const inputTargets = new Map<string, DesktopWindowTarget>();
  const typed = new Map<string, Array<{ window: DesktopWindowTarget; index: unknown }>>();
  const wasTypedHere = (value: unknown, target: DesktopWindowTarget | undefined) =>
    typeof value === 'string' && typed.get(value)?.some(entry => sameDesktopWindow(entry.window, target));
  // A value that a field already held before Neo typed it anywhere is not Neo's entry in that field.
  const heldBeforeTyping = new Set<string>();
  const fieldLabelsLower = new Set<string>();
  const enteredFields: string[] = [];
  const enteredSeen = new Set<string>();
  const windowTitlesByTarget: Array<{ window: DesktopWindowTarget; titles: string[] }> = [];

  const addValue = (raw: unknown, label?: string) => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    rawValues.add(trimmed);
    const collapsed = collapseWhitespace(trimmed);
    if (collapsed) rawValues.add(collapsed);
    if (label !== undefined) {
      const labels = labelsByFieldValue.get(collapsed) ?? new Set<string>();
      labels.add(collapseWhitespace(label));
      labelsByFieldValue.set(collapsed, labels);
    }
  };
  const addLabel = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const collapsed = collapseWhitespace(raw);
    if (collapsed) fieldLabelsLower.add(collapsed.toLowerCase());
  };

  for (const message of messages) {
    if (message.visibility === 'rewound') continue;
    for (const result of message.toolResults ?? []) {
      const call = callsById.get(result.toolCallId);
      const bareTool = call ? parseCuaToolName(call.name) : null;
      if (call && bareTool && CUA_TEXT_INPUT_TOOLS.has(bareTool)) {
        const target = desktopWindowTarget(call, result);
        if (target) inputTargets.set(call.id, target);
        if (!isExecutedToolResult(result)) continue;
        executedInputs.add(call.id);
        for (const value of [call.arguments?.text, call.arguments?.value]) {
          if (!target || typeof value !== 'string') continue;
          const entries = typed.get(value) ?? [];
          entries.push({ window: target, index: call.arguments?.element_index });
          typed.set(value, entries);
        }
        continue;
      }
      if (bareTool === 'list_windows') {
        const { structured, outputJson } = extractTreeAndElements(result);
        const windows = Array.isArray(structured.windows)
          ? structured.windows
          : Array.isArray(outputJson.windows)
            ? outputJson.windows
            : [];
        for (const item of windows) {
          const entry = record(item);
          const id = typeof entry.window_id === 'number' ? entry.window_id : undefined;
          const pid = typeof entry.pid === 'number' ? entry.pid : undefined;
          const title = typeof entry.title === 'string' ? collapseWhitespace(entry.title) : '';
          if (id && id > 0 && Number.isSafeInteger(id) && title) {
            windowTitlesByTarget.push({ window: { id, ...(pid && pid > 0 ? { pid } : {}) }, titles: [title] });
          }
        }
        continue;
      }
      if (!call || !bareTool || !CUA_READONLY_TOOLS.has(bareTool)) continue;
      const target = desktopWindowTarget(call, result);
      const addField = (value: unknown, role: string, index: unknown, rawNames: unknown[]) => {
        const names = rawNames.flatMap(name => (typeof name === 'string' && collapseWhitespace(name) ? [collapseWhitespace(name)] : []));
        const secure = /^AXSecureTextField$/i.test(role);
        const typedHere = typeof value === 'string' && value.trim() !== '' && wasTypedHere(value, target) === true;
        const held = `${target?.id}\n${names[0]?.toLowerCase()}\n${String(value)}`;
        if (!typedHere) heldBeforeTyping.add(held);
        // The only text entry the receipts prove: Neo's own successful input in this
        // window, read back in a named ordinary field that was never handed back.
        // An entry aimed at a numbered element counts for that element alone.
        if (typedHere && !secure && names.length > 0 && names[0].length > 1
          && !heldBeforeTyping.has(held)
          && typed.get(value as string)?.some(entry => sameDesktopWindow(entry.window, target)
            && (typeof entry.index !== 'number' || entry.index === index))
          && !names.some(name => PRIVATE_FIELD_LABEL.test(name))
          && !handedBack.some(step => step.index === index && sameDesktopWindow(step.window, target))
          && !enteredSeen.has(names[0].toLowerCase())) {
          enteredSeen.add(names[0].toLowerCase());
          enteredFields.push(names[0]);
        }
        // An unlabeled ordinary control can echo Neo's own successful edit.
        // Secure controls and sensitive labels always take precedence.
        addValue(value, secure ? '' : names.length === 0 && typedHere ? undefined : names.join(' '));
      };
      const { treeMarkdown, elements } = extractTreeAndElements(result);
      if (treeMarkdown) {
        for (const row of treeMarkdown.split('\n')) {
          const match = TREE_ROW.exec(row);
          if (!match) continue;
          const [, indexRaw, role, titleRaw, valueRaw, parenLabelRaw] = match;
          if (!INPUT_FIELD_ROLE.test(role)) continue;
          addLabel(unescapeQuoted(titleRaw));
          addField(unescapeQuoted(valueRaw), role, indexRaw === undefined ? undefined : Number(indexRaw), [unescapeQuoted(titleRaw), parenLabelRaw]);
          addLabel(parenLabelRaw);
        }
      }
      if (elements) {
        for (const item of elements) {
          const element = record(item);
          if (typeof element.role !== 'string' || !INPUT_FIELD_ROLE.test(element.role)) continue;
          addField(element.value, element.role, element.element_index, [element.label, element.title]);
          addLabel(element.label);
          addLabel(element.title);
        }
      }
    }
  }

  for (const call of callsById.values()) {
    const tool = parseCuaToolName(call.name);
    if (!tool || !CUA_TEXT_INPUT_TOOLS.has(tool)) continue;
    // A failed attempt must not invalidate an identical successful retry.
    const target = inputTargets.get(call.id);
    for (const value of [call.arguments?.text, call.arguments?.value]) {
      addValue(value, executedInputs.has(call.id) || wasTypedHere(value, target) ? undefined : '');
    }
  }

  return {
    fieldValues: [...rawValues],
    labelsByFieldValue,
    fieldLabelsLower,
    enteredFields,
    windowTitlesByTarget,
  };
}

function parseWindowRead(call: ToolCall, result: ToolResult): ParsedWindowRead {
  const { rawOutput, structured, outputJson, treeMarkdown, elements } = extractTreeAndElements(result);
  if (!treeMarkdown && !elements) {
    return { usable: false, truncated: false, windowTitles: [], staticTexts: [] };
  }

  const partialTree = /AX tree truncated at \d+ nodes?/iu;
  const truncated = structured.truncated === true
    || partialTree.test(rawOutput) || partialTree.test(treeMarkdown ?? '')
    || call.arguments?.max_elements !== undefined || call.arguments?.max_depth !== undefined
    || outputJson.truncated === true
    || result.metadata?.truncated === true
    || rawOutput.includes(OUTPUT_TRUNCATED_MARKER)
    || (typeof treeMarkdown === 'string' && treeMarkdown.includes(OUTPUT_TRUNCATED_MARKER))
    || (typeof call.arguments?.query === 'string' && call.arguments.query.trim().length > 0);

  const windowTitles: string[] = [];
  const addWindowTitle = (raw: unknown) => {
    if (typeof raw !== 'string') return;
    const collapsed = collapseWhitespace(raw);
    if (collapsed && !windowTitles.includes(collapsed)) windowTitles.push(collapsed);
  };
  addWindowTitle(structured.window_title);
  addWindowTitle(structured.title);
  addWindowTitle(record(structured.window).title);
  addWindowTitle(outputJson.window_title);
  addWindowTitle(outputJson.title);
  addWindowTitle(record(outputJson.window).title);

  const staticTexts: string[] = [];
  const seenStatic = new Set<string>();
  const addStaticText = (raw: string) => {
    const collapsed = collapseWhitespace(raw);
    if (!collapsed || seenStatic.has(collapsed)) return;
    seenStatic.add(collapsed);
    staticTexts.push(raw);
  };

  if (treeMarkdown) {
    for (const row of treeMarkdown.split('\n')) {
      const match = TREE_ROW.exec(row);
      if (!match) continue;
      const [, , role, titleRaw, valueRaw, parenLabelRaw] = match;
      if (WINDOW_ROLE.test(role)) {
        addWindowTitle(unescapeQuoted(titleRaw));
        addWindowTitle(unescapeQuoted(valueRaw));
        addWindowTitle(parenLabelRaw);
        continue;
      }
      if (!STATIC_TEXT_ROLE.test(role)) continue;
      const text = firstNonEmptyString(unescapeQuoted(valueRaw), unescapeQuoted(titleRaw), parenLabelRaw);
      if (text) addStaticText(text);
    }
  }

  if (elements) {
    for (const item of elements) {
      const element = record(item);
      if (typeof element.role !== 'string') continue;
      if (WINDOW_ROLE.test(element.role)) {
        addWindowTitle(element.title);
        addWindowTitle(element.label);
        addWindowTitle(element.value);
        continue;
      }
      if (!STATIC_TEXT_ROLE.test(element.role)) continue;
      const text = firstNonEmptyString(element.value, element.title, element.label);
      if (text) addStaticText(text);
    }
  }

  return { usable: true, truncated, windowTitles, staticTexts };
}

function containsFieldValue(raw: string, collapsed: string, fieldValues: readonly string[]): boolean {
  return fieldValues.some((value) => raw.includes(value) || collapsed.includes(value));
}

type CuaHandbackSubmissionOutcome =
  | { kind: 'newText'; quotes: readonly string[] }
  | { kind: 'unchanged'; quotes: readonly string[] }
  | { kind: 'unverified' }
  | { kind: 'wrongWindow' };

function formatCuaHandbackSubmissionSuffix(
  locale: SessionTaskResultStatusWordLocale,
  submissionCount: number,
  outcome: CuaHandbackSubmissionOutcome,
): string {
  const copy = CUA_HANDBACK_SUBMISSION_COPY[locale];
  if (outcome.kind === 'wrongWindow') return copy.wrongWindow;
  const result = outcome.kind === 'unverified'
    ? copy.unverified
    : copy[outcome.kind](locale === 'zh'
      ? outcome.quotes.map((quote) => `「${quote}」`).join('、')
      : outcome.quotes.map((quote) => `“${quote}”`).join(', '));
  return [copy.submitted(submissionCount), result].join(locale === 'zh' ? '' : ' ');
}

function sanitizeQuote(collapsed: string): string {
  const neutralized = collapsed.replace(/([\\`*_~[\]<>])/g, '\\$1');
  const chars = Array.from(neutralized);
  if (chars.length <= MAX_QUOTE_CHARS) return neutralized;
  let clipped = chars.slice(0, MAX_QUOTE_CHARS - 1).join('');
  if (clipped.endsWith('\\') && !clipped.endsWith('\\\\')) clipped = clipped.slice(0, -1);
  return `${clipped}…`;
}

function cleanStaticLines(
  read: ParsedWindowRead | undefined,
  window: DesktopWindowTarget | undefined,
  privacy: PrivacyCorpus,
): string[] {
  if (!read?.usable) return [];
  const titles = new Set(read.windowTitles);
  if (window) {
    for (const entry of privacy.windowTitlesByTarget) {
      if (sameDesktopWindow(window, entry.window)) {
        for (const title of entry.titles) titles.add(title);
      }
    }
  }
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const raw of read.staticTexts) {
    const collapsed = collapseWhitespace(raw);
    if (!collapsed || seen.has(collapsed)) continue;
    if (titles.has(collapsed)) continue;
    if (privacy.fieldLabelsLower.has(collapsed.toLowerCase())) continue;
    if (containsFieldValue(raw, collapsed, privacy.fieldValues)) continue;
    seen.add(collapsed);
    lines.push(collapsed);
  }
  return lines;
}

function resolveAttemptOutcome(
  attempt: HandbackAttempt,
  privacy: PrivacyCorpus,
): CuaHandbackSubmissionOutcome | undefined {
  if (attempt.sameWindowSubmissions === 0) {
    return attempt.otherWindowReturns > 0 ? { kind: 'wrongWindow' } : undefined;
  }
  const afterRead = attempt.afterRead;
  if (!afterRead?.usable) return { kind: 'unverified' };
  const beforeLines = new Set(cleanStaticLines(attempt.beforeRead, attempt.window, privacy));
  const afterLines = cleanStaticLines(afterRead, attempt.window, privacy);
  const newQuotes = afterLines.filter((line) => !beforeLines.has(line)).slice(0, MAX_QUOTES).map(sanitizeQuote).filter(Boolean);
  if (newQuotes.length > 0) return { kind: 'newText', quotes: newQuotes };

  // Filtering is for display only. A hidden addition, deletion or reorder
  // invalidates the assertion that the window text did not change.
  const before = attempt.beforeRead;
  if (before?.usable && !before.truncated && !afterRead.truncated
    && afterLines.length > 0 && afterLines.length <= MAX_QUOTES
    && before.staticTexts.length === afterRead.staticTexts.length
    && before.staticTexts.every((line, i) => collapseWhitespace(line) === collapseWhitespace(afterRead.staticTexts[i]))) {
    const quotes = afterLines.map(sanitizeQuote).filter(Boolean);
    if (quotes.length > 0) return { kind: 'unchanged', quotes };
  }

  return { kind: 'unverified' };
}

interface HandbackSubmissionAnalysis {
  hasSubmission: boolean;
  formatLine: (handbackId: string, baseReceipt: string) => string;
  /** Whether a name the host is about to show repeats the value of a secure, unnamed or sensitive field. */
  repeatsPrivateField: (name: string, isSensitive: (label: string) => boolean) => boolean;
  /** Labels of the ordinary fields the receipts show Neo typed into, never the handed-back one. */
  enteredFields: readonly string[];
  /** The host's own line for one of those fields. It never carries the value. */
  formatEntryLine: (label: string) => string;
}

// A hand-back receipt is written from tool receipts only. Nothing the helper
// says in its own words is copied, so no wording can attribute the user's
// entry to Neo. Each line here comes from a call, its result and a window read.
export function resolveHandbackSubmissions(
  messages: readonly Message[],
  locale: SessionTaskResultStatusWordLocale,
): HandbackSubmissionAnalysis {
  const formatEntryLine = (label: string) => CUA_HANDBACK_SUBMISSION_COPY[locale].entered(
    locale === 'zh' ? `「${sanitizeQuote(label)}」` : `“${sanitizeQuote(label)}”`,
  );
  if (!messages.some(message => message.toolResults?.some(result => result.metadata?.code === 'SENSITIVE_STEP_HANDBACK'))) {
    return { hasSubmission: false, formatLine: (_, base) => base, repeatsPrivateField: () => false, enteredFields: [], formatEntryLine };
  }
  const callsById = new Map<string, ToolCall>();
  for (const message of messages) {
    if (message.visibility === 'rewound') continue;
    for (const call of message.toolCalls ?? []) {
      callsById.set(call.id, call);
    }
  }

  const processed = new Set<string>();
  const attempts: HandbackAttempt[] = [];
  const handedBack: HandedBackElement[] = [];
  const reads: Array<{ window: DesktopWindowTarget; read: ParsedWindowRead }> = [];
  let current: HandbackAttempt | undefined;

  const latestReadFor = (window: DesktopWindowTarget | undefined): ParsedWindowRead | undefined => {
    if (!window) return undefined;
    for (let i = reads.length - 1; i >= 0; i -= 1) {
      if (sameDesktopWindow(reads[i].window, window)) return reads[i].read;
    }
    return undefined;
  };

  for (const message of messages) {
    if (message.visibility === 'rewound') continue;
    for (const result of message.toolResults ?? []) {
      if (processed.has(result.toolCallId)) continue;
      processed.add(result.toolCallId);
      const { code, outcome, executionStarted } = result.metadata ?? {};
      if (code === 'SENSITIVE_STEP_HANDBACK') current = undefined;
      const call = callsById.get(result.toolCallId);

      if (
        result.success
        && code === 'SENSITIVE_STEP_HANDBACK'
        && executionStarted === false
        && (outcome === 'done_by_user' || outcome === 'skipped')
      ) {
        const targetWindow = call
          ? desktopWindowTarget(call, result)
          : desktopWindowTarget({ id: result.toolCallId, name: '', arguments: {} }, result);
        current = {
          handbackId: result.toolCallId,
          window: targetWindow,
          beforeRead: undefined,
          sameWindowSubmissions: 0,
          otherWindowReturns: 0,
          afterRead: undefined,
        };
        attempts.push(current);
        const index = call?.arguments?.element_index;
        if (typeof index === 'number') handedBack.push({ window: targetWindow, index });
        continue;
      }

      if (!call) continue;
      const bareTool = parseCuaToolName(call.name);
      if (!bareTool) continue;

      if (WINDOW_READ_TOOLS.has(bareTool)) {
        if (isExecutedToolResult(result) && !result.metadata?.modelGuidanceReplacesOutput) {
          const readWindow = desktopWindowTarget(call, result);
          const parsed = parseWindowRead(call, result);
          if (readWindow) {
            reads.push({ window: readWindow, read: parsed });
            if (
              current
              && current.sameWindowSubmissions > 0
              && sameDesktopWindow(current.window, readWindow)
            ) {
              current.afterRead = parsed;
            }
          }
        }
        continue;
      }

      if ((bareTool === 'press_key' || bareTool === 'hotkey') && isPlainReturnSubmissionCall(bareTool, call.arguments)) {
        if (!isExecutedToolResult(result)) continue;
        if (!current) continue;
        const returnWindow = desktopWindowTarget(call, result);
        if (returnWindow && sameDesktopWindow(current.window, returnWindow)) {
          // A missing PID on the hand-back must not bridge two known processes.
          if (returnWindow.pid !== undefined) current.window = returnWindow;
          current.beforeRead = latestReadFor(current.window);
          current.sameWindowSubmissions += 1;
          current.afterRead = undefined;
        } else {
          if (current.window && returnWindow) {
            current.otherWindowReturns += 1;
          }
          if (current.sameWindowSubmissions > 0) current = undefined;
        }
        continue;
      }

      if (!CUA_READONLY_TOOLS.has(bareTool) && isExecutedToolResult(result)) {
        // A subsequent interaction (for example typing a search query) can
        // submit something else, even in the same window. Keep the completed
        // observation, but never attach the new interaction to this receipt.
        current = undefined;
      }
    }
  }

  // Collect across the entire run before selecting any quotes. A later field
  // observation can rule out text that an earlier attempt appeared to show.
  const privacy = collectPrivacyCorpus(messages, callsById, handedBack);
  const suffixByHandbackId = new Map<string, string>();
  let hasSubmission = false;

  for (const attempt of attempts) {
    const outcome = resolveAttemptOutcome(attempt, privacy);
    if (!outcome) continue;
    hasSubmission = true;
    suffixByHandbackId.set(
      attempt.handbackId,
      formatCuaHandbackSubmissionSuffix(locale, attempt.sameWindowSubmissions, outcome),
    );
  }

  const gap = locale === 'zh' ? '' : ' ';

  return {
    hasSubmission,
    formatLine: (handbackId, baseReceipt) => {
      const suffix = suffixByHandbackId.get(handbackId);
      return suffix ? `${baseReceipt}${gap}${suffix}` : baseReceipt;
    },
    repeatsPrivateField: (name, isSensitive) => {
      const line = collapseWhitespace(name);
      for (const [value, labels] of privacy.labelsByFieldValue) {
        if (!line.includes(value)) continue;
        const privateField = [...labels].some(label => !label || isSensitive(label) || PRIVATE_FIELD_LABEL.test(label));
        if (privateField && (line === value || value.length > 1)) return true;
      }
      return false;
    },
    enteredFields: privacy.enteredFields,
    formatEntryLine,
  };
}
