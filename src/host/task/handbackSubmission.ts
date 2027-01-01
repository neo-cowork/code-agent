import type { Message, ToolCall, ToolResult } from '../../shared/contract';
import {
  CUA_TEXT_INPUT_TOOLS,
  CUA_HANDBACK_SUBMISSION_COPY,
} from '../../shared/constants/cuaSensitiveStep';
import type { SessionTaskResultStatusWordLocale } from '../../shared/constants/sessionCommandCenter';
import { desktopVerification } from '../../shared/i18n/desktopVerification';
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

const INPUT_FIELD_ROLE = /^ax(?:text(?:field|area)|securetextfield|combobox|searchfield)$/i;
const STATIC_TEXT_ROLE = /^axstatictext$/i;
const WINDOW_ROLE = /^axwindow$/i;
const TREE_ROW = /^\s*-\s+(?:\[\d+\]\s+)?(AX[A-Za-z0-9_]+)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+=\s*"((?:[^"\\]|\\.)*)")?(?:\s+\(([^\n]*)\))?(?:\s+\[.*\])?\s*$/;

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
  helperFields: Map<string, Set<string>>;
  fieldLabelsLower: Set<string>;
  windowTitlesByTarget: Array<{ window: DesktopWindowTarget; titles: string[] }>;
}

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

function collectPrivacyCorpus(messages: readonly Message[], callsById: Map<string, ToolCall>): PrivacyCorpus {
  const rawValues = new Set<string>();
  const helperFields = new Map<string, Set<string>>();
  const executedInputs = new Set<string>();
  const inputTargets = new Map<string, DesktopWindowTarget>();
  const typed = new Map<string, DesktopWindowTarget[]>();
  const wasTypedHere = (value: unknown, target: DesktopWindowTarget | undefined) =>
    typeof value === 'string' && typed.get(value)?.some(window => sameDesktopWindow(window, target));
  const fieldLabelsLower = new Set<string>();
  const windowTitlesByTarget: Array<{ window: DesktopWindowTarget; titles: string[] }> = [];

  const addValue = (raw: unknown, label?: string) => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    rawValues.add(trimmed);
    const collapsed = collapseWhitespace(trimmed);
    if (collapsed) rawValues.add(collapsed);
    if (label !== undefined) {
      const labels = helperFields.get(collapsed) ?? new Set<string>();
      labels.add(collapseWhitespace(label));
      helperFields.set(collapsed, labels);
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
          const windows = typed.get(value) ?? [];
          windows.push(target);
          typed.set(value, windows);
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
      const addField = (value: unknown, role: string, label: string) => {
        // An unlabeled ordinary control can echo Neo's own successful edit.
        // Secure controls and sensitive labels always take precedence.
        const ordinaryEcho = !label.trim() && wasTypedHere(value, target);
        addValue(value, /^AXSecureTextField$/i.test(role) ? '' : ordinaryEcho ? undefined : label);
      };
      const { treeMarkdown, elements } = extractTreeAndElements(result);
      if (treeMarkdown) {
        for (const row of treeMarkdown.split('\n')) {
          const match = TREE_ROW.exec(row);
          if (!match) continue;
          const [, role, titleRaw, valueRaw, parenLabelRaw] = match;
          if (!INPUT_FIELD_ROLE.test(role)) continue;
          addLabel(unescapeQuoted(titleRaw));
          const label = [unescapeQuoted(titleRaw), parenLabelRaw].filter(Boolean).join(' ');
          addField(unescapeQuoted(valueRaw), role, label);
          addLabel(parenLabelRaw);
        }
      }
      if (elements) {
        for (const item of elements) {
          const element = record(item);
          if (typeof element.role !== 'string' || !INPUT_FIELD_ROLE.test(element.role)) continue;
          const label = [element.label, element.title].filter(value => typeof value === 'string').join(' ');
          addField(element.value, element.role, label);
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
    helperFields,
    fieldLabelsLower,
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
      const [, role, titleRaw, valueRaw, parenLabelRaw] = match;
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
): { outcome: CuaHandbackSubmissionOutcome; rawQuotes: string[]; formattedQuotes: string[] } | undefined {
  if (attempt.sameWindowSubmissions === 0) {
    if (attempt.otherWindowReturns > 0) {
      return { outcome: { kind: 'wrongWindow' }, rawQuotes: [], formattedQuotes: [] };
    }
    return undefined;
  }
  const afterRead = attempt.afterRead;
  if (!afterRead?.usable) {
    return { outcome: { kind: 'unverified' }, rawQuotes: [], formattedQuotes: [] };
  }
  const beforeLines = new Set(cleanStaticLines(attempt.beforeRead, attempt.window, privacy));
  const afterLines = cleanStaticLines(afterRead, attempt.window, privacy);
  const newLines = afterLines.filter((line) => !beforeLines.has(line));

  if (newLines.length > 0) {
    const selected = newLines.slice(0, MAX_QUOTES);
    const formattedQuotes = selected.map(sanitizeQuote).filter(Boolean);
    if (formattedQuotes.length > 0) {
      return {
        outcome: { kind: 'newText', quotes: formattedQuotes },
        rawQuotes: selected,
        formattedQuotes,
      };
    }
  }

  // Filtering is for display only. A hidden addition, deletion or reorder
  // invalidates the assertion that the window text did not change.
  const before = attempt.beforeRead;
  if (before?.usable && !before.truncated && !afterRead.truncated
    && afterLines.length > 0 && afterLines.length <= MAX_QUOTES
    && before.staticTexts.length === afterRead.staticTexts.length
    && before.staticTexts.every((line, i) => collapseWhitespace(line) === collapseWhitespace(afterRead.staticTexts[i]))) {
    const formattedQuotes = afterLines.map(sanitizeQuote).filter(Boolean);
    if (formattedQuotes.length > 0) {
      return {
        outcome: { kind: 'unchanged', quotes: formattedQuotes },
        rawQuotes: afterLines,
        formattedQuotes,
      };
    }
  }

  return { outcome: { kind: 'unverified' }, rawQuotes: [], formattedQuotes: [] };
}

// Entry claims in the helper's own words are held to the tool receipts. With
// no executed text-entry receipt in the run, nothing was typed by Neo, so any
// clause with an entry verb is removed, whatever its tense, prefix, complement,
// object or modifier. With such a receipt, "entered the invoice number" names
// what the receipt covers and stays, while a clause that names nothing ("filled
// it in twice") is removed. This only shapes the receipt text, never the status.
const ENTRY_VERB_EN = String.raw`(?:(?:auto|pre|re)[-\s]?)?(?:fill(?:ed|ing|s)?|typ(?:e|es|ed|ing)|enter(?:ed|ing|s)?|input(?:s|ted|ting)?|key(?:ed|ing|s)?|punch(?:ed|ing|es)?|populat(?:e|es|ed|ing)|past(?:e|es|ed|ing)|insert(?:ed|ing|s)?|suppl(?:y|ies|ied|ying)|put(?:s|ting)?(?=(?:\s+\w+){0,2}\s+in\b)|wr(?:ite|ites|ote|itten|iting)(?=(?:\s+\w+){0,2}\s+in\b))`;
const ENTRY_VERB_ZH = '代填|代输|代录|填充|填写|填入|填|输入|输进|键入|录入|打字|打入|打进|敲入|敲进|敲好|敲完|粘贴|贴入|贴进|写入|写进';
const ENTRY_VERB = new RegExp(String.raw`\b${ENTRY_VERB_EN}\b|${ENTRY_VERB_ZH}`, 'iu');
const ENTRY_VERB_WORD = new RegExp(`^${ENTRY_VERB_EN}$`, 'iu');
const ENTRY_VERB_ZH_ALL = new RegExp(ENTRY_VERB_ZH, 'gu');
const HELPER_ACTOR = /\b(?:neo|i|we|assistant|agent|helper)\b|我们|我|助手/giu;
const CLAUSE_BREAK = /(\s*[,，;；]\s*|\s+(?:and|but|then|so|while)\s+|并且|然后|而且|同时|接着|但是|不过|并)/iu;
// Words that refer, qualify or negate but name nothing, plus generic referents
// ("it", "the field", "the value"). Anything else counts as a named object.
const FILLER_WORDS = new Set((
  'a an the it its this that these those them they one ones there here so too also just now then already again still yet once twice'
  + ' for to of in into on onto at by with from as up out back off over was were is are be been being am has have had having did do does'
  + ' doing done got get gets getting will would can could shall should may might must you your yours yourself user users me my mine'
  + ' myself i we us our ours ourselves neo assistant agent helper he she him her all both each every everything anything something'
  + ' thing things stuff rest part parts bit behalf instead moment moments ago earlier before after afterwards later finally first next'
  + ' right away straight auto automatic manual hand own time times today and or but while when where which who what per if because'
  + ' since until though not no never none neither nor without cannot ca wo two three four five six seven eight nine ten several'
  + ' multiple many few couple double triple ok okay yes fine well good great correct proper same success'
  + ' successful complete completed completion finished finish ready requested asked needed required instructed expected planned'
  + ' field fields value values box boxes input inputs text textbox entry entries step steps item items form forms blank blanks data'
  + ' info information detail details credential credentials secret secrets answer answers content contents character characters'
  + ' string digits letters keys keystrokes password passwords passphrase passcode pin otp code codes login sensitive secure'
  + ' protected private hidden masked'
).split(' '));
const LY_NOUNS = new Set(['reply', 'family', 'july', 'italy', 'assembly', 'anomaly']);
const FILLER_ZH = (
  '这一项 这一步 这个步骤 输入框 文本框 进去 进来 已经 刚刚 刚才 现在 马上 立刻 随后 然后 接着 之后 最后 直接 自动 手动 顺手 顺便 顺利 成功'
  + ' 完成 完毕 帮忙 代为 代替 这里 那里 这儿 那儿 一下 一次 全部 所有 整个 其余 剩下 部分 亲手 亲自 自己 本人 负责 可以 需要 必须 应该 按照'
  + ' 要求 指示 所需 正确 相应 对应 相关 同样 没有 并未 尚未 我们 咱们 你们 用户 助手 智能体 该项 该字段 这项 那项 步骤 一步 字段 栏位 空格 表单'
  + ' 表格 内容 数值 信息 资料 数据 东西 字符 文字 答案 凭据 凭证 密码 口令 验证码 动态码 敏感 隐私'
  + ' 了 过 的 地 得 着 完 上 下 进 入 写 充 满 妥 好 啦 呢 吧 啊 哦 呀 嘛 是 由 被 把 将 给 为 替 帮 代 让 请 对 向 在 里 中 内 这 那 它 其 该'
  + ' 此 个 一 两 二 三 四 五 六 七 八 九 十 几 多 回 趟 次 遍 些 全 来 去 会 要 能 按 照 没 不 未 别 无 非 已 刚 先 再 又 也 都 就 才 还 仍 项 步 栏 框 空 值 表 我 咱 你 您'
).split(' ');

function namesSomething(slot: string): boolean {
  let rest = slot.toLowerCase().replace(/[a-z][a-z'’-]*/gu, (raw) => {
    const word = raw.replace(/(?:n['’]t|['’][a-z]+)$/u, '').replace(/^-+|-+$/gu, '');
    const filler = !word || FILLER_WORDS.has(word) || ENTRY_VERB_WORD.test(word)
      || (word.length > 4 && word.endsWith('ly') && !LY_NOUNS.has(word));
    return filler ? ' ' : 'x';
  });
  rest = rest.replace(ENTRY_VERB_ZH_ALL, ' ');
  for (const filler of FILLER_ZH) rest = rest.replaceAll(filler, ' ');
  // A bare number counts occurrences or echoes a value. It does not name an object.
  return /\p{L}/u.test(rest);
}

function isGenericEntryClause(clause: string): boolean {
  const verb = ENTRY_VERB.exec(clause);
  if (!verb) return false;
  const before = clause.slice(0, verb.index);
  if (namesSomething(clause.slice(verb.index + verb[0].length))) return false;
  const actor = [...before.matchAll(HELPER_ACTOR)].pop();
  if (!actor) return !namesSomething(before);
  // After the subject only a fronted object (把/将) can name something. Adverbs
  // and auxiliaries there are open-ended and must not let the claim through.
  const fronted = /(?:把|将)(.*)$/u.exec(before.slice(actor.index + actor[0].length));
  return !namesSomething(before.slice(0, actor.index)) && !(fronted && namesSomething(fronted[1]));
}

// A control label such as "Enter code" or 「粘贴」 names a button. It carries no
// subject, tense or completion mark, so it is not a report of finished entry.
function isControlLabel(line: string): boolean {
  if (/[。！？.!?]$/u.test(line) || CLAUSE_BREAK.test(line) || line.search(HELPER_ACTOR) >= 0) return false;
  return /^(?:(?:auto|pre|re)-?)?(?:fill|type|enter|input|key|punch|populate|paste|insert|supply|put|write)\b(?!.*\b(?:done|complete[d]?|finished|succe\w+|ok(?:ay)?)\b)/iu.test(line)
    || new RegExp(`^(?:自动|重新)?(?:${ENTRY_VERB_ZH})(?!.*(?:[了过好完毕妥已]|成功))`, 'u').test(line);
}

function withoutEntryClaims(line: string, hasEntryReceipt: boolean): string {
  // Match the visible words even when the helper emphasized them in Markdown.
  const plain = line.replace(/[*_`~]/gu, '');
  if (!ENTRY_VERB.test(plain) || isControlLabel(plain)) return line;
  const parts = plain.split(CLAUSE_BREAK);
  const kept: number[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const unproven = hasEntryReceipt ? isGenericEntryClause(parts[i]) : ENTRY_VERB.test(parts[i]);
    if (!unproven) kept.push(i);
  }
  if (kept.length * 2 > parts.length) return line;
  // A leftover such as a bare "Neo" says nothing on its own.
  if (!kept.some(i => namesSomething(parts[i]))) return '';
  const rebuilt = kept.map((i, n) => (n > 0 ? parts[i - 1] : '') + parts[i]).join('').trim()
    .replace(/^(?:(?:and|but|then|so|while)\s+|并且|然后|而且|同时|接着)/iu, '');
  const end = /[。！？.!?]$/u.exec(plain)?.[0] ?? '';
  return /[。！？.!?]$/u.test(rebuilt) ? rebuilt : rebuilt + end;
}

interface HandbackSubmissionAnalysis {
  hasSubmission: boolean;
  formatLine: (handbackId: string, baseReceipt: string) => string;
  withoutFieldEchoes: (text: string | undefined, isSensitive: (label: string) => boolean) => string | undefined;
  cleanDetail: (detail: string) => string;
}

export function resolveHandbackSubmissions(
  messages: readonly Message[],
  locale: SessionTaskResultStatusWordLocale,
): HandbackSubmissionAnalysis {
  if (!messages.some(message => message.toolResults?.some(result => result.metadata?.code === 'SENSITIVE_STEP_HANDBACK'))) {
    return { hasSubmission: false, formatLine: (_, base) => base, withoutFieldEchoes: text => text, cleanDetail: detail => detail };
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
  const reads: Array<{ window: DesktopWindowTarget; read: ParsedWindowRead }> = [];
  let current: HandbackAttempt | undefined;
  let hasEntryReceipt = false;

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
        continue;
      }

      if (!call) continue;
      const bareTool = parseCuaToolName(call.name);
      if (!bareTool) continue;
      if (CUA_TEXT_INPUT_TOOLS.has(bareTool) && isExecutedToolResult(result)) hasEntryReceipt = true;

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
  const privacy = collectPrivacyCorpus(messages, callsById);
  const suffixByHandbackId = new Map<string, string>();
  const quoteLines = new Set<string>();
  let hasSubmission = false;

  for (const attempt of attempts) {
    const resolved = resolveAttemptOutcome(attempt, privacy);
    if (!resolved) continue;
    hasSubmission = true;
    suffixByHandbackId.set(
      attempt.handbackId,
      formatCuaHandbackSubmissionSuffix(locale, attempt.sameWindowSubmissions, resolved.outcome),
    );
    for (const quote of resolved.rawQuotes) quoteLines.add(quote);
    for (const quote of resolved.formattedQuotes) quoteLines.add(quote);
  }

  const explanationSentences = new Set(
    desktopVerification[locale].explanation
      .split(/\n+|(?<=[。！？])|(?<=[.!?])\s+/u)
      .map((sentence) => sentence.trim())
      .filter(Boolean),
  );
  const gap = locale === 'zh' ? '' : ' ';

  return {
    hasSubmission,
    formatLine: (handbackId, baseReceipt) => {
      const suffix = suffixByHandbackId.get(handbackId);
      return suffix ? `${baseReceipt}${gap}${suffix}` : baseReceipt;
    },
    // Remove echoes before the sentence splitter can separate parts of a
    // secret. Never use this display filter to infer task completion.
    withoutFieldEchoes: (text, isSensitive) => text?.split('\n').filter(raw => {
      const line = collapseWhitespace(raw);
      for (const [value, labels] of privacy.helperFields) {
        if (!line.includes(value)) continue;
        // Static window quotes exclude every field. Independent work can name
        // ordinary labeled values, unless another field marks that value private.
        const privateField = [...labels].some(label => !label || isSensitive(label)
          || /密码|口令|验证码|动态码|\b(?:password|passphrase|passcode|code|pin|otp|2fa)\b/iu.test(label));
        if (privateField && (line === value || value.length > 1)) return false;
      }
      return true;
    }).join('\n'),
    cleanDetail: (detail) => {
      if (!detail) return detail;
      return detail
        .split('\n')
        .map((line) => withoutEntryClaims(line.trim(), hasEntryReceipt))
        .filter((line) => {
          if (!line) return false;
          if (!hasSubmission) return true;
          // A bare completion claim contradicts an unverified submission and adds no independent detail.
          if (/^done[.!]?$/iu.test(line) || explanationSentences.has(line)) return false;
          const collapsed = collapseWhitespace(line);
          if (quoteLines.has(line) || quoteLines.has(collapsed)) return false;
          return true;
        })
        .join('\n');
    },
  };
}
