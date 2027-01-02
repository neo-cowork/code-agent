// ============================================================================
// cua-driver 操作叙事化（§10 人话文案 + targetContext）
//
// 问题：cua 工具调用到对话页只有图标 + 原始参数（element_index 数字），没人话。
//   `click({element_index:5})` 里的 5 对用户无意义——它的含义在上一步
//   get_window_state 返回的 AX 树里（element 5 = AXButton "7"）。
//
// 方案：AX 树缓存活在 cua-driver MCP server 进程里，Neo 读不到那块内存，所以
//   Neo 自建一份缓存——观察流经的 get_window_state / list_apps / list_windows /
//   launch_app 结果，建 (pid,window_id)→element_index→{role,label} 与 pid→{app,bundle}
//   映射；下一次 click/type_text 调用解析时反查，生成「点击『7』」这种叙事行，
//   并填 targetContext{kind:'app', iconHint:bundleId} 驱动真实 app 图标。
//
// 落点：结果侧 recordCuaResult() 挂在 toolResolver MCP 分支；
//   消费侧 narrateCuaToolCall() 挂在 shared.ts buildToolCallFromAccumulator。
// 详见 内部文档 §10。
// ============================================================================

import type { ToolCallTargetContext } from '../../shared/contract';

/** cua-driver MCP server 标识（去前缀后用于判定）。 */
const CUA_SERVER_SLUG = 'cua-driver';

// 缓存上限：computer-use 任务通常只盯 1~3 个窗口，给足冗余即可，超出按插入序淘汰。
const MAX_WINDOWS = 24;
const MAX_APPS = 64;

interface AxElement {
  role: string;
  label?: string;
  subrole?: string;
  focused?: boolean;
  isPassword?: boolean;
}

/** (pid:window_id) → element_index → 元素语义。索引跨快照即失效，故每次快照整体替换。 */
const windowElements = new Map<string, Map<number, AxElement>>();
/** pid → app 身份（名字 + bundleId），驱动文案与 app 图标。 */
const appByPid = new Map<number, { name?: string; bundleId?: string }>();
/**
 * (pid:window_id) → 该窗口最新一次**完整**快照是否含结构性密码框（ADR-088 一期
 * 窗口级信号：AXSecureTextField role、0.92.2+ subrole=AXSecureTextField 或 Windows UIA
 * is_password）。true 一旦成立，只有「无 query 过滤、未截断」的快照才能翻回 false；
 * query 过滤 / 截断的快照缺字段不构成反证（可能只是被滤掉/切掉）。
 */
const windowSecureField = new Map<string, SecureFieldSignal>();
/**
 * AX 树里确定性的密码结构信号（先例 jevCuaStepCandidates CU_SECURE_ROLE 注释原文）。
 * 0.14.2 只有 role=AXSecureTextField；0.92.2+ 补齐了 AppKit NSSecureTextField /
 * SecurityAgent 的 subrole=AXSecureTextField 与 Windows UIA 的 is_password=true / [password]。
 * 窗口级规则同时扫 structuredContent.elements 与原始快照文本任意行（含无 [N] 的未索引行）。
 */
const SECURE_FIELD_ROLE = /^axsecuretextfield$/i;
const SECURE_FIELD_SUBROLE = /^axsecuretextfield$/i;

/**
 * 判断单个元素是否携带确定性密码框结构信号（role / subrole / Windows UIA is_password）。
 */
export function isCuaSecureElement(
  el: { role?: string; subrole?: string; isPassword?: boolean } | null | undefined,
): boolean {
  if (!el) return false;
  return (
    (typeof el.role === 'string' && SECURE_FIELD_ROLE.test(el.role))
    || (typeof el.subrole === 'string' && SECURE_FIELD_SUBROLE.test(el.subrole))
    || el.isPassword === true
  );
}

/**
 * 兼容 0.14.2 与 0.92.2 (`tree_escaping: 1`) 的行尾解析：
 * role 之后依次可能出现：引号 title、`= "value"`、括号 label（0.14.2 形如 `(密码)`，
 * 0.92.2 形如 `(description "密码")`）、以及可选属性块 `[id=... subrole=... focused=... password ...]`。
 * label 取 title，没有再取括号 description/label；value 绝不取（可能是用户键入的秘密）。
 */
const ROW_TAIL = String.raw`(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+=\s*"(?:[^"\\]|\\.)*")?(?:\s+\((?:description\s+"((?:[^"\\]|\\.)*)"|([^)]*))\))?(?:\s+\[([^\n]*)\])?`;
const INDEXED_ROW = new RegExp(String.raw`\[(\d+)\]\s+([A-Za-z][A-Za-z0-9_-]*)` + ROW_TAIL);
const ANY_ROW = new RegExp(String.raw`^\s*-\s*(?:\[\d+\]\s+)?([A-Za-z][A-Za-z0-9_-]*)` + ROW_TAIL);
/** MCP 输出被 truncateMcpOutput 截断时追加的尾标（mcpToolRegistry TRUNCATION_NOTICE）。 */
const OUTPUT_TRUNCATED_MARKER = '[Output truncated:';

type SecureFieldSignal = { secure: true; label?: string } | { secure: false };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** 还原 0.92.2 `tree_escaping: 1` 的 JSON 风格转义（\" / \\ / \n / \r / \t / \uXXXX）。 */
function unescapeQuoted(text: string): string {
  if (!text.includes('\\')) return text;
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch !== '\\' || i + 1 >= text.length) {
      out += ch;
      continue;
    }
    const next = text[i + 1];
    i += 1;
    switch (next) {
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case 'u': {
        const hex = text.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        } else {
          out += '\\u';
        }
        break;
      }
      default:
        out += next;
        break;
    }
  }
  return out;
}

/**
 * 解析 markdown 行尾方括号属性（如 `[id="_NS:105" subrole="AXSecureTextField" focused=true password actions=["confirm"]]`）。
 * 解析裸标志位（`focused` / `password`）前先剥离带引号的值与 `key=[...]` 列表，
 * 避免 `id="password_btn"` 或 `help="focused"` 等应用文本误触发标志位。
 */
function parseBracketAttributes(
  rawAttrs: string | undefined,
): { subrole?: string; focused?: boolean; isPassword?: boolean } {
  if (!rawAttrs) return {};
  const attrs: { subrole?: string; focused?: boolean; isPassword?: boolean } = {};

  const subroleMatch = /(?:^|\s)subrole=(?:"((?:[^"\\]|\\.)*)"|([^\s\]]+))/i.exec(rawAttrs);
  if (subroleMatch) {
    const rawSubrole = subroleMatch[1] !== undefined ? unescapeQuoted(subroleMatch[1]) : subroleMatch[2];
    const subrole = rawSubrole?.trim();
    if (subrole) attrs.subrole = subrole;
  }

  // Strip quoted values and bracketed lists (actions=[...], custom_actions=[...])
  // before inspecting boolean attributes / bare flags so app-controlled strings cannot spoof flags.
  const stripped = rawAttrs
    .replace(/\b(?:actions|custom_actions)=\[[^\]]*\]/gi, ' ')
    .replace(/\b[A-Za-z_][A-Za-z0-9_]*="(?:[^"\\]|\\.)*"/g, ' ')
    .replace(/"(?:[^"\\]|\\.)*"/g, ' ');

  const focusedExplicit = /(?:^|\s)focused=(true|false)(?=\s|\]|$)/i.exec(stripped);
  if (focusedExplicit) {
    attrs.focused = focusedExplicit[1].toLowerCase() === 'true';
  } else if (/(?:^|\s)focused(?=\s|\]|$)/i.test(stripped)) {
    attrs.focused = true;
  }

  const passwordExplicit = /(?:^|\s)(?:is_password|password)=(true|false)(?=\s|\]|$)/i.exec(stripped);
  if (passwordExplicit) {
    if (passwordExplicit[1].toLowerCase() === 'true') attrs.isPassword = true;
  } else if (/(?:^|\s)password(?=\s|\]|$)/i.test(stripped)) {
    attrs.isPassword = true;
  }

  return attrs;
}

function extractRowLabel(
  quotedTitle: string | undefined,
  quotedDesc: string | undefined,
  legacyParen: string | undefined,
): string | undefined {
  const raw = quotedTitle !== undefined
    ? unescapeQuoted(quotedTitle)
    : quotedDesc !== undefined
      ? unescapeQuoted(quotedDesc)
      : legacyParen;
  const trimmed = raw?.trim();
  return trimmed || undefined;
}

function evict<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function windowKey(pid: unknown, windowId: unknown): string | null {
  if (typeof pid !== 'number') return null;
  // window_id 可缺省（部分工具只给 pid）；用 'app' 兜底键便于按 app 维度反查 app 身份。
  return `${pid}:${typeof windowId === 'number' ? windowId : 'app'}`;
}

// Retire only the old launch identity. A reused PID may already name another app.
export function forgetCuaAppIdentity(pid: unknown, bundle: string): void {
  if (typeof pid === 'number' && appByPid.get(pid)?.bundleId === bundle) appByPid.delete(pid);
}

function rememberApp(pid: unknown, name?: unknown, bundleId?: unknown): void {
  if (typeof pid !== 'number') return;
  const prev = appByPid.get(pid) ?? {};
  const next = {
    name: typeof name === 'string' && name ? name : prev.name,
    bundleId: typeof bundleId === 'string' && bundleId ? bundleId : prev.bundleId,
  };
  appByPid.delete(pid);
  appByPid.set(pid, next);
  evict(appByPid, MAX_APPS);
}

// ----------------------------------------------------------------------------
// 结果解析（record 侧）
// ----------------------------------------------------------------------------

/**
 * 从 get_window_state 的 tree_markdown 解析 element_index → {role,label,subrole,focused,isPassword}。
 * 行形如：
 *   - [5] AXButton (7) [id=Seven actions=[press]]                           ← 0.14.2 括号 label
 *   - [30] AXMenuItem "About This Mac" [id=...]                             ← 引号 label
 *   - [2] AXTextField = "…" (密码) [actions=[...]]                          ← 有值时 value 在前，label 仍取括号
 *   - [2] AXTextField = "…" (description "密码") [id="pwd" actions=[...]]  ← 0.92.2 tree_escaping: 1
 *   - [1] AXTextField [id="_NS:105" subrole="AXSecureTextField" focused]    ← 0.92.2 subrole + focused
 *   - [2] Edit "Password" [password actions=["set_value"]]                  ← 0.92.2 Windows UIA
 * 非 actionable 节点（无 [N]）跳过。
 */
function parseTreeMarkdown(markdown: string): Map<number, AxElement> {
  const map = new Map<number, AxElement>();
  for (const rawLine of markdown.split('\n')) {
    const m = rawLine.match(INDEXED_ROW);
    if (!m) continue;
    const index = Number(m[1]);
    if (!Number.isInteger(index)) continue;
    const role = m[2];
    const label = extractRowLabel(m[3], m[4], m[5]);
    const attrs = parseBracketAttributes(m[6]);
    map.set(index, {
      role,
      ...(label ? { label } : {}),
      ...(attrs.subrole ? { subrole: attrs.subrole } : {}),
      ...(attrs.focused !== undefined ? { focused: attrs.focused } : {}),
      ...(attrs.isPassword ? { isPassword: true } : {}),
    });
  }
  return map;
}

/**
 * 将 structuredContent.elements 合并进元素表：0.92.2 起 `subrole`、`focused`、`is_password`
 * 在 structured rows 里稳定暴露（即便 tree_markdown 未逐项打印）。
 */
function mergeStructuredElements(
  elements: Map<number, AxElement>,
  rawElements: unknown,
): void {
  if (!Array.isArray(rawElements)) return;
  for (const raw of rawElements) {
    if (!isRecord(raw)) continue;
    const index = typeof raw.element_index === 'number' && Number.isInteger(raw.element_index)
      ? raw.element_index
      : undefined;
    const role = nonEmptyString(raw.role);
    if (index === undefined || !role) continue;
    const existing = elements.get(index);
    const label = existing?.label
      ?? nonEmptyString(raw.label)
      ?? nonEmptyString(raw.title)
      ?? nonEmptyString(raw.description);
    const subrole = nonEmptyString(raw.subrole) ?? existing?.subrole;
    const focused = typeof raw.focused === 'boolean' ? raw.focused : existing?.focused;
    const isPassword = typeof raw.is_password === 'boolean'
      ? (raw.is_password || undefined)
      : existing?.isPassword;
    elements.set(index, {
      role,
      ...(label ? { label } : {}),
      ...(subrole ? { subrole } : {}),
      ...(focused !== undefined ? { focused } : {}),
      ...(isPassword ? { isPassword: true } : {}),
    });
  }
}

/**
 * 扫元素表与原始快照文本里是否有结构性密码框（role=AXSecureTextField / subrole=AXSecureTextField /
 * Windows UIA is_password / [password]），索引行与未索引行都算。命中时优先取带 label 的那个
 * 供交回卡展示，无 label 时（如 SecurityAgent 钥匙串框）仍返回 `{ secure: true }`。
 */
function scanSecureField(
  markdown: string,
  elements: Map<number, AxElement>,
): { secure: true; label?: string } | null {
  let fallback: { secure: true } | null = null;
  for (const el of elements.values()) {
    if (!isCuaSecureElement(el)) continue;
    if (el.label) return { secure: true, label: el.label };
    fallback = { secure: true };
  }
  for (const rawLine of markdown.split('\n')) {
    const m = rawLine.match(ANY_ROW);
    if (!m) continue;
    const role = m[1];
    const attrs = parseBracketAttributes(m[5]);
    if (!isCuaSecureElement({ role, subrole: attrs.subrole, isPassword: attrs.isPassword })) continue;
    const label = extractRowLabel(m[2], m[3], m[4]);
    if (label) return { secure: true, label };
    fallback = { secure: true };
  }
  return fallback;
}

/** 把工具输出尽量解析成对象（CLI/部分 MCP 返回 JSON），失败返回 null。 */
function tryParseObject(output: string): Record<string, unknown> | null {
  const trimmed = output.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * 观察一次 cua 工具结果，更新本地缓存。仅在工具成功时调用。
 * @param toolName 去掉 mcp__cua-driver__ 前缀后的裸工具名（如 'get_window_state'）
 */
export function recordCuaResult(
  toolName: string,
  args: Record<string, unknown>,
  output: string,
  structured?: unknown,
): void {
  if (!output && !structured && toolName !== 'launch_app') return;
  try {
    switch (toolName) {
      case 'get_window_state':
      case 'get_accessibility_tree': {
        const key = windowKey(args.pid, args.window_id);
        if (!key) return;
        const structuredObj = isRecord(structured) ? structured : tryParseObject(output);
        // 优先取 structured / JSON 里的 tree_markdown（已转义还原）；否则把整段输出当 markdown 扫。
        const markdown =
          structuredObj && typeof structuredObj.tree_markdown === 'string'
            ? structuredObj.tree_markdown
            : output;
        const elements = parseTreeMarkdown(markdown);
        if (structuredObj) {
          mergeStructuredElements(elements, structuredObj.elements);
        }
        // 窗口级敏感信号先记（未索引的 secure 行不在元素缓存里，元素缓存空不代表无 secure 行）
        const secure = scanSecureField(markdown, elements);
        const isTruncated = markdown.includes(OUTPUT_TRUNCATED_MARKER) || structuredObj?.truncated === true;
        if (secure) {
          windowSecureField.set(key, secure);
        } else if (typeof args.query !== 'string' || !args.query.trim()) {
          // 只有完整快照（无 query 过滤）且未截断的「无 secure 行」才能翻掉既有 true
          if (!isTruncated) windowSecureField.set(key, { secure: false });
        }
        evict(windowSecureField, MAX_WINDOWS);
        if (elements.size === 0) return;
        windowElements.delete(key); // 快照整体替换：旧索引作废
        windowElements.set(key, elements);
        evict(windowElements, MAX_WINDOWS);
        return;
      }
      case 'list_apps': {
        const structuredApps = isRecord(structured) && Array.isArray(structured.apps)
          ? structured.apps
          : undefined;
        const obj = structuredApps ? null : tryParseObject(output);
        const apps = structuredApps ?? (obj && Array.isArray(obj.apps) ? obj.apps : Array.isArray(obj) ? obj : null);
        if (!apps) return;
        for (const app of apps as Array<Record<string, unknown>>) {
          rememberApp(app.pid, app.name, app.bundle_id);
        }
        return;
      }
      case 'list_windows': {
        const structuredWindows = structured && typeof structured === 'object' && 'windows' in structured
          ? structured.windows
          : undefined;
        const wins = Array.isArray(structuredWindows) ? structuredWindows : tryParseObject(output)?.windows;
        if (!Array.isArray(wins)) return;
        for (const w of wins as Array<Record<string, unknown>>) {
          rememberApp(w.pid, w.app_name);
        }
        return;
      }
      case 'launch_app': {
        const obj = structured && typeof structured === 'object' && 'pid' in structured
          ? structured : tryParseObject(output);
        rememberApp(obj?.pid, args.name ?? args.app, args.bundle_id);
        return;
      }
      default:
        return;
    }
  } catch {
    // 叙事化是纯增强，任何解析异常都不得影响工具主流程
  }
}

// ----------------------------------------------------------------------------
// 文案生成（consume 侧）
// ----------------------------------------------------------------------------

/**
 * 窗口级敏感输入信号（ADR-088 一期，消费方 cuaSensitiveStep）：目标窗口的最新快照是否
 * 含结构性密码框（AXSecureTextField role / subrole=AXSecureTextField / UIA is_password）。
 * pid+window_id 都在时只看该窗口（目标窗口为界）；只带 pid 时检查该 pid 的所有缓存窗口
 * （type_text 允许省 window_id）；只带 window_id 时按窗口号反扫。
 * 返回 null = 目标窗口**从未有过快照**（无信号，不得升格交回，见规格 §9 故障态表）；
 * 返回 { secure: false } = 有快照、无 secure 字段（正常窗口，照旧按应用授权链走）。
 */
export function readCuaWindowSecureField(
  args: { pid?: unknown; window_id?: unknown },
): { secure: boolean; label?: string } | null {
  const pid = typeof args.pid === 'number' ? args.pid : undefined;
  const windowId = typeof args.window_id === 'number' ? args.window_id : undefined;
  if (pid === undefined && windowId === undefined) return null;
  // 目标窗口明确（pid+window_id 都在）：只看这个窗口——同 app 别的窗口有密码框
  // 不影响本窗口的正常输入（窗口级规则以「目标窗口」为界，规格 §2）。
  if (pid !== undefined && windowId !== undefined) {
    const hit = windowSecureField.get(`${pid}:${windowId}`);
    if (!hit) return null;
    return hit.secure ? { secure: true, ...(hit.label ? { label: hit.label } : {}) } : { secure: false };
  }
  // 只带 pid（type_text 允许省 window_id）：检查该 pid 的所有缓存窗口，任一 secure 即命中；
  // 只带 window_id：按窗口号反扫。任一 secure 优先返回（带 label），否则记「有缓存但不敏感」。
  let seen: SecureFieldSignal | undefined;
  for (const [key, value] of windowSecureField) {
    const sep = key.lastIndexOf(':');
    const keyPid = key.slice(0, sep);
    const keyWin = key.slice(sep + 1);
    if ((pid !== undefined && keyPid === String(pid)) || (windowId !== undefined && keyWin === String(windowId))) {
      if (value.secure) {
        return { secure: true, ...(value.label ? { label: value.label } : {}) };
      }
      seen = seen ?? value;
    }
  }
  return seen ? { secure: false } : null;
}

/** 可被点击的角色（索引行 = 带 AX/UIA action；剔除输入框/静态文本等不会被「点下去就办事」的角色）。 */
const CLICKABLE_ROLE = /^(?:ax(?:button|link|menuitem|menubutton|popupbutton|checkbox|radiobutton|cell|row|toolbarbutton)|button|hyperlink|menuitem|checkbox|radiobutton|listitem|splitbutton|tabitem)$/i;

/** 文本输入框角色（兼容 macOS AX 与 Windows UIA Edit/Document/ComboBox）。 */
const TEXT_INPUT_ROLE = /^(?:ax(?:textfield|securetextfield|textarea|combobox)|edit|document|combobox)$/i;

/** 目标窗口的元素缓存：pid+window_id 都在时只看该窗口；只带 pid 时并集该 pid 的所有缓存窗口。 */
function cachedWindowElements(args: { pid?: unknown; window_id?: unknown }): Array<Map<number, AxElement>> {
  if (typeof args.pid !== 'number') return [];
  if (typeof args.window_id === 'number') {
    const hit = windowElements.get(`${args.pid}:${args.window_id}`);
    return hit ? [hit] : [];
  }
  const windows: Array<Map<number, AxElement>> = [];
  for (const [key, value] of windowElements) {
    if (key.startsWith(`${args.pid}:`)) windows.push(value);
  }
  return windows;
}

/**
 * 点击类敏感判定的只读查找（ADR-088 二期）：目标元素的 role/label/subrole/focused（需 element_index），
 * 以及目标窗口最新快照里带 label 的可点击行（像素点击的窗口级兜底用）。
 * pid+window_id 都在时只看该窗口；只带 pid 时并集该 pid 的所有缓存窗口。
 * 返回 null = 没有任何缓存快照（无信号，调用方留痕后放行）。
 */
export function readCuaClickTargets(
  args: { pid?: unknown; window_id?: unknown; element_index?: unknown },
): {
  target?: { role: string; label?: string; subrole?: string; focused?: boolean; isPassword?: boolean };
  clickables: Array<{ role: string; label: string }>;
} | null {
  const windows = cachedWindowElements(args);
  if (windows.length === 0) return null;
  const idx = args.element_index;
  const target = typeof idx === 'number' && windows.length === 1 ? windows[0].get(idx) : undefined;
  const clickables: Array<{ role: string; label: string }> = [];
  for (const elements of windows) {
    for (const el of elements.values()) {
      if (el.label && CLICKABLE_ROLE.test(el.role)) clickables.push({ role: el.role, label: el.label });
    }
  }
  return { ...(target ? { target } : {}), clickables };
}

/**
 * 隐式目标输入的窗口级只读查找（ADR-088 二期输入类）：目标窗口最新快照里带 label 的文本输入框。
 * 兼容 0.14.2（不报焦点/subrole）与 0.92.2（附带 subrole / focused / isPassword）。
 * 返回 null = 没有任何缓存快照（无信号）。
 */
export function readCuaInputFields(
  args: { pid?: unknown; window_id?: unknown },
): Array<{ role: string; label: string; subrole?: string; focused?: boolean; isPassword?: boolean }> | null {
  const windows = cachedWindowElements(args);
  if (windows.length === 0) return null;
  const inputs: Array<{ role: string; label: string; subrole?: string; focused?: boolean; isPassword?: boolean }> = [];
  for (const elements of windows) {
    for (const el of elements.values()) {
      if (el.label && TEXT_INPUT_ROLE.test(el.role)) {
        inputs.push({
          role: el.role,
          label: el.label,
          ...(el.subrole ? { subrole: el.subrole } : {}),
          ...(el.focused !== undefined ? { focused: el.focused } : {}),
          ...(el.isPassword ? { isPassword: true } : {}),
        });
      }
    }
  }
  return inputs;
}

/**
 * 读取目标窗口最新快照里处于键盘焦点的元素（cua-driver 0.92.2+ `focused: true`）。
 * 若同一 pid 下缓存了多个窗口，优先返回聚焦且具结构性密码信号的元素。
 * 返回 null = 当前快照未报告焦点（如 0.14.2 或无焦点元素）。
 */
export function readCuaFocusedElement(
  args: { pid?: unknown; window_id?: unknown },
): { role: string; label?: string; subrole?: string; focused: true; isPassword?: boolean } | null {
  const windows = cachedWindowElements(args);
  if (windows.length === 0) return null;
  let firstFocused: { role: string; label?: string; subrole?: string; focused: true; isPassword?: boolean } | null = null;
  for (const elements of windows) {
    for (const el of elements.values()) {
      if (el.focused !== true) continue;
      const focusedItem = {
        role: el.role,
        ...(el.label ? { label: el.label } : {}),
        ...(el.subrole ? { subrole: el.subrole } : {}),
        focused: true as const,
        ...(el.isPassword ? { isPassword: true } : {}),
      };
      if (isCuaSecureElement(el)) return focusedItem;
      firstFocused = firstFocused ?? focusedItem;
    }
  }
  return firstFocused;
}

function lookupElement(args: Record<string, unknown>): AxElement | undefined {
  const idx = args.element_index;
  if (typeof idx !== 'number') return undefined;
  const key = windowKey(args.pid, args.window_id);
  if (!key) return undefined;
  return windowElements.get(key)?.get(idx);
}

function appTargetContext(args: Record<string, unknown>): ToolCallTargetContext | undefined {
  const pid = args.pid;
  const fromPid = typeof pid === 'number' ? appByPid.get(pid) : undefined;
  const bundleId =
    (typeof args.bundle_id === 'string' && args.bundle_id) || fromPid?.bundleId || undefined;
  const label =
    (typeof args.name === 'string' && args.name) ||
    (typeof args.app === 'string' && args.app) ||
    fromPid?.name ||
    undefined;
  if (!bundleId && !label) return undefined;
  return {
    kind: 'app',
    ...(label ? { label } : {}),
    ...(bundleId ? { iconHint: bundleId } : {}),
  };
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

/** 把 element 渲染成「『label』」或退化为「元素 N」。 */
function elementPhrase(args: Record<string, unknown>): string {
  const el = lookupElement(args);
  if (el?.label) return `「${truncate(el.label, 24)}」`;
  const idx = args.element_index;
  return typeof idx === 'number' ? `元素 ${idx}` : '目标';
}

/**
 * 把一次 cua 工具调用解析成 { shortDescription, targetContext }。
 * 仅当 toolName 含 cua-driver 时由 shared.ts 调用；非 cua 工具不会进来。
 */
export function narrateCuaToolCall(
  rawToolName: string,
  args: Record<string, unknown>,
): { shortDescription?: string; targetContext?: ToolCallTargetContext } {
  // 去掉 mcp__cua-driver__ 前缀（兼容 mcp_ 单下划线变体）
  const tool = rawToolName.replace(/^mcp_+/, '').replace(new RegExp(`^${CUA_SERVER_SLUG}_+`), '');
  const target = appTargetContext(args);
  const withTarget = (shortDescription: string) => ({
    shortDescription,
    ...(target ? { targetContext: target } : {}),
  });

  switch (tool) {
    case 'click':
      return withTarget(`点击 ${elementPhrase(args)}`);
    case 'double_click':
      return withTarget(`双击 ${elementPhrase(args)}`);
    case 'right_click':
      return withTarget(`右键点击 ${elementPhrase(args)}`);
    case 'type_text':
    case 'set_value': {
      const raw = args.text ?? args.value;
      const text = typeof raw === 'string' ? truncate(raw, 30) : '';
      return withTarget(text ? `在 ${elementPhrase(args)} 输入「${text}」` : `填写 ${elementPhrase(args)}`);
    }
    case 'press_key': {
      const key = typeof args.key === 'string' ? args.key : '';
      return withTarget(key ? `按 ${key}` : '按键');
    }
    case 'hotkey': {
      const keys = Array.isArray(args.keys)
        ? (args.keys as unknown[]).filter((k): k is string => typeof k === 'string')
        : [];
      return withTarget(keys.length ? `按 ${keys.join('+')}` : '按快捷键');
    }
    case 'scroll':
      return withTarget('滚动');
    case 'move_cursor':
      return withTarget('移动光标');
    case 'drag':
      return withTarget('拖拽');
    case 'launch_app': {
      const name = target?.label ?? (typeof args.bundle_id === 'string' ? args.bundle_id : '');
      return withTarget(name ? `打开 ${name}` : '打开应用');
    }
    case 'kill_app': {
      const name = (typeof args.pid === 'number' && appByPid.get(args.pid)?.name) || '';
      return withTarget(name ? `退出 ${name}` : '退出应用');
    }
    case 'bring_to_front':
      return withTarget('切换到应用');
    case 'screenshot':
      return withTarget('截图');
    case 'zoom':
      return withTarget('放大查看');
    case 'get_window_state':
    case 'get_accessibility_tree':
    case 'list_apps':
    case 'list_windows':
    case 'get_screen_size':
    case 'get_cursor_position':
    case 'check_permissions':
      return { shortDescription: '读取界面…' };
    case 'start_recording':
      return { shortDescription: '开始录制操作轨迹' };
    case 'stop_recording':
      return { shortDescription: '停止录制' };
    case 'replay_trajectory':
      return { shortDescription: '回放操作轨迹' };
    default:
      return {};
  }
}

/** 测试用：清空缓存。 */
export function resetCuaNarrationCacheForTest(): void {
  windowElements.clear();
  appByPid.clear();
  windowSecureField.clear();
}
