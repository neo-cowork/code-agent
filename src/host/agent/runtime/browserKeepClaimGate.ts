// ============================================================================
// Browser Keep-Result-Page Claim Gate
// ============================================================================
// A text reply must not tell the user the browser window/page is kept open
// unless the kept-browser registry actually holds a live entry for the session.
// Same retry-once-then-warn shape as desktopActionClaimGate.
import { getHostUiLocale } from '../../config/hostUiLocale';
import { CUA_DRIVER_SERVER_NAME } from '../../mcp/types';
import { extractComputerTargetApp } from '../../permissions/computerAppTarget';
import { parseCuaToolName } from '../../permissions/cuaAppTarget';
import { RELAY_BROWSER_PROVIDER } from '../../services/surfaceExecution/surfaceBrowserRuntimeTypes';
import { normalizeBrowserComputerCatalogToolName } from '../../../shared/utils/browserComputerActionCatalog';
import { createLogger } from '../../services/infra/logger';
import { BROWSER_KEEP_CLAIM_GATE_WARNING } from '../../../shared/i18n/browserKeepClaimGateWarning';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';

const logger = createLogger('BrowserKeepClaimGate');

// A bare 页面/窗口/page/tab is not browser context (PPT 页面、表格 tab…): the gate needs a real
// managed Browser call in this run, or a keep intent backed by earlier managed Browser use.
const KEEP_INTENT_RE =
  /留给我|别关|不要关|窗口留着|我自己看|结果页.{0,6}留|(?:保留|留着).{0,4}(?:结果页|窗口|浏览器)|keep (?:the |this )?(?:page|window|tab)|leave (?:it|the page|the window) open|(?:don'?t|do not) close/i;

const KEEP_CLAIM_PARTS = [
  // 页面 alone is too generic (页面布局/页面设置…): only with a tight keep/open verb, never 保留/会保留.
  '页面(?:还|仍然?|已|会|将|一直)?(?:开着|留着|没(?:有)?关|未(?:被)?关|不会(?:被)?关|没被关|保持(?:打开|开着|不关))',
  '(?:窗口|结果页|浏览器|标签页)[^。！？\\n]{0,12}(?:留着|开着|没(?:有)?关|未(?:被)?关|不会(?:被)?关|没被关|保留(?:着|在)|保持(?:打开|开着|不关|原样)|(?:已|会|仍|将|为你|给你)保留)',
  '(?:窗口|浏览器)[^。！？\\n]{0,12}(?:仍(?:然)?(?:在|开)|还(?:在|开|是开))',
  '(?:保留|留着|留下|保持)(?:了|着)?(?:(?:这个|该|当前|此)(?:窗口|页面|结果页|浏览器)|(?:窗口|结果页|浏览器))',
  // 「已停在这个页面」/「停在这个结果页，你可以直接看」= 停给用户；「仍停留在原页面」(没跳转) 不是声明。
  '已停在(?:这个|该|当前|此)(?:结果)?页',
  '停在(?:这个|该|当前|此)?(?:结果)?页面?[^。！？\\n]{0,12}(?:给你|直接看|可以看|供你)',
  '(?:window|page|tab|browser)[^.!?\\n]{0,30}(?:\\b(?:is|was|stays?|remains?|kept|left)\\b[^.!?\\n]{0,10}(?:open|kept)|not (?:been )?closed|still open)',
  '\\bleft\\s+(?:the |this |that |your )?(?:page|window|tab|browser|it)\\b[^.!?\\n]{0,10}\\bopen\\b',
];
const KEEP_CLAIM_SRC = KEEP_CLAIM_PARTS.join('|');
const KEEP_CLAIM_RE = new RegExp(KEEP_CLAIM_SRC, 'i');

// Only explicit denials of *keeping* cancel a claim. Negations that are part of the claim itself
// (未关闭 / 没关掉 / 不会关掉 / not closed) are deliberately absent from this list.
const DENIAL_RE =
  /没留着|没有留着|没保留|没有保留|未保留|没能|未能|无法|不能|关了|关掉了|已关|已经关|已被关|被关闭了|不再|没有[^，。]{0,8}(?:开着|还开|仍开|保留|留着)|并没有|could not keep|couldn't keep|unable to keep|not kept|(?<!not )(?:was|is|been|now|already) closed|no longer/i;

function keptClaimSentences(content: string): string[] {
  return content.split(/[。！？!?;；\n]|\.(?=\s|$)/).filter(
    (sentence) => KEEP_CLAIM_RE.test(sentence) && !DENIAL_RE.test(sentence),
  );
}

const BROWSER_KEEP_CLAIM_REPAIR_PROMPT = [
  '<browser-keep-claim-guard>',
  'Your previous reply said the browser window or page was kept or is still open. Neo has not kept this window and cannot confirm whether it is open.',
  'If the user asked to keep the result page and the page is still open, call browser_action keep_result_page now.',
  'Otherwise say plainly that you did not keep the window and cannot confirm whether it is open. Offer to reopen the page.',
  '</browser-keep-claim-guard>',
].join('\n');

export interface BrowserKeepClaimGateInput {
  sessionId: string;
  recentUserMessages?: string[];
  assistantContent: string;
  messages: ReadonlyArray<RecordedMessage>;
  /** How many times this gate already asked the model to repair in this run. */
  retriesDone: number;
}

export type BrowserKeepClaimGateResult =
  | { action: 'none'; content: string; reason?: undefined; repairPrompt?: undefined }
  | { action: 'retry'; content: string; reason: string; repairPrompt: string }
  | { action: 'warn'; content: string; reason: string; repairPrompt?: undefined };

// The registry pulls in the browser stack (pool/service singletons); load it lazily, only once a claim matched.
export async function applyBrowserKeepClaimGate(input: BrowserKeepClaimGateInput): Promise<BrowserKeepClaimGateResult> {
  const content = input.assistantContent || '';
  const claims = keptClaimSentences(content);
  if (claims.length === 0) return { action: 'none', content };

  const skip = (reason: string): BrowserKeepClaimGateResult => {
    logger.info(`[BrowserKeepClaimGate] skipped: ${reason}`, { sessionId: input.sessionId });
    return { action: 'none', content };
  };
  const { current, earlierManaged, relayedDesktop } = collectRecordedCalls(input.messages);
  const managed = current.filter(isManagedBrowser);
  const desktop = current.filter(isDesktop);
  if (managed.length === 0) {
    // A desktop-only run stays out of this gate even when the conversation previously used Browser.
    if (desktop.length > 0) return skip('desktop_control_only');
    if (current.some(({ tool, engine }) => tool === 'browser_action' && engine === 'relay')) return skip('no_managed_browser_in_current_run');
    if (!(input.recentUserMessages ?? []).some((text) => KEEP_INTENT_RE.test(text))) return { action: 'none', content };
    if (relayedDesktop.length > 0 && claimsNameOnlyDesktop(claims, relayedDesktop, earlierManaged)) {
      return skip('named_relayed_desktop_window');
    }
    if (earlierManaged.length === 0 && !(await hasManagedBrowserSession(input.sessionId))) {
      return skip('no_managed_browser_evidence');
    }
  } else if (desktop.length > 0 && claimsNameOnlyDesktop(claims, desktop, managed)) {
    return skip('named_desktop_window');
  }

  const { getKeptBrowserRegistry } = await import('../../services/surfaceExecution/keptBrowserRegistry');
  if (getKeptBrowserRegistry().snapshot(input.sessionId).state === 'kept') return { action: 'none', content };

  const trigger = managed.length > 0 ? 'browser_tool_used' : 'user_text_keep_intent';
  if (input.retriesDone < 1) {
    return {
      action: 'retry',
      content,
      reason: `browser_keep_claim_without_kept_entry:retry:${trigger}`,
      repairPrompt: BROWSER_KEEP_CLAIM_REPAIR_PROMPT,
    };
  }
  return {
    action: 'warn',
    content: `${BROWSER_KEEP_CLAIM_GATE_WARNING[getHostUiLocale()]}\n\n${content}`,
    reason: `browser_keep_claim_without_kept_entry:warn:${trigger}`,
  };
}

type RecordedResult = { toolCallId: string; success?: boolean; metadata?: unknown; output?: unknown };
type RecordedMessage = {
  role: string;
  visibility?: string;
  content?: unknown;
  metadata?: { relayedInput?: { source?: string }; automation?: { automationId?: string } } | null;
  toolCalls?: ReadonlyArray<{ id: string; name: string; arguments?: unknown; guiTakeoverDisclosure?: { app?: string } }>;
  toolResults?: ReadonlyArray<RecordedResult>;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function collectRecordedCalls(messages: ReadonlyArray<RecordedMessage>) {
  const active = messages.filter((message) => message.visibility !== 'rewound');
  const boundary = active.findLastIndex((message) => message.role === 'user');
  const results = new Map(active.flatMap((message) => (message.toolResults ?? []).map((result) => [result.toolCallId, result] as const)));
  const calls = (turn: ReadonlyArray<RecordedMessage>) => turn.flatMap((message) => (message.toolCalls ?? []).map((call) => {
    const args = record(call.arguments);
    const result = results.get(call.id);
    return {
      call, args, result,
      tool: normalizeBrowserComputerCatalogToolName(call.name),
      engine: record(result?.metadata)?.engine ?? args?.engine,
      rawCua: Boolean(parseCuaToolName(call.name)) || (call.name === 'mcp' && args?.action === 'invoke' && args.server === CUA_DRIVER_SERVER_NAME),
    };
  }));
  const prior = active.slice(0, Math.max(boundary, 0));
  const latest = active[boundary];
  const isWake = latest && (latest.metadata?.relayedInput?.source === 'background-wake' || isBackgroundWakeMessage(latest));
  // A wake is its own run; only borrow identity from the preceding run, not an older unrelated desktop visit.
  const relayedDesktop = isWake ? calls(prior.slice(prior.findLastIndex((message) => message.role === 'user') + 1)).filter(isDesktop) : [];
  return { current: calls(active.slice(boundary + 1)), earlierManaged: calls(prior).filter(isManagedBrowser), relayedDesktop };
}

type RecordedCall = {
  tool: ReturnType<typeof normalizeBrowserComputerCatalogToolName>;
  engine: unknown;
  rawCua: boolean;
  call: NonNullable<RecordedMessage['toolCalls']>[number];
  args: Record<string, unknown> | undefined;
  result: RecordedResult | undefined;
};

function isManagedBrowser({ tool, engine }: RecordedCall): boolean {
  return tool === 'browser_action' && engine === 'managed';
}

function isDesktop({ tool, rawCua }: RecordedCall): boolean {
  return tool === 'computer_use' || rawCua;
}

async function hasManagedBrowserSession(conversationId: string): Promise<boolean> {
  const { getSurfaceExecutionRuntime } = await import('../../services/surfaceExecution/SurfaceExecutionRuntime');
  return getSurfaceExecutionRuntime().snapshotConversation(conversationId).sessions.some(({ session }) => (
    session.surface === 'browser' && session.provider !== RELAY_BROWSER_PROVIDER
  ));
}

function observedRoot(result: RecordedResult | undefined) {
  if (result?.success === false || typeof result?.output !== 'string' || !result.output.startsWith('{')) return;
  try {
    const observation = record(JSON.parse(result.output));
    return record(record(observation?.state ?? record(observation?.result)?.successorState)?.root);
  } catch {
    // Some recorded results have been truncated; they do not identify the window.
    return undefined;
  }
}

function desktopNames({ call, args, result, rawCua }: RecordedCall): unknown[] {
  if (result?.success === false) return [];
  const metadata = record(result?.metadata);
  const snapshot = record(metadata?.computerSurfaceSnapshot);
  const root = record(record(metadata?.computerUseStateV1)?.root) ?? observedRoot(result);
  const native = record(metadata?.mcpStructuredContent);
  const window = record(native?.window) ?? native;
  const nativeArgs = call.name === 'mcp' ? record(args?.arguments) : args;
  return [
    extractComputerTargetApp(call.name, args)?.name,
    call.guiTakeoverDisclosure?.app,
    metadata?.targetApp, snapshot?.appName, snapshot?.windowTitle, root?.appName, root?.title,
    ...(rawCua ? [window?.app_name, window?.title, window?.window_title,
      (parseCuaToolName(call.name) ?? args?.tool) === 'launch_app' ? nativeArgs?.name : undefined] : []),
  ];
}

function managedPageNames({ args, result }: RecordedCall): unknown[] {
  const session = record(record(result?.metadata)?.surfaceExecutionSessionV1);
  const target = record(session?.activeTarget);
  const output = typeof result?.output === 'string' ? result.output : '';
  return [args?.url, target?.title, /^Title: (.+)$/m.exec(output)?.[1], /^Navigated to: (.+)$/m.exec(output)?.[1]];
}

function targetPattern(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return;
  const name = value.trim();
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Latin app names need word edges (Notes must not match ReleaseNotes); CJK names need no spaces.
  return `${/^\w/.test(name) ? '(?<!\\w)' : ''}${escaped}${/\w$/.test(name) ? '(?!\\w)' : ''}`;
}

const WINDOW_REFERENCE = /\b(?:browser\s+(?:window|page|tab)|window(?!\s+list\b)|page|tab|browser)\b|窗口(?!列表)|结果页|页面|标签页|浏览器/giu;
// Parse only modifiers of the single window noun. A new subject or verb between
// the recorded name and the noun (e.g. "Notes I left the") breaks attribution.
function isWindowModifier(text: string): boolean {
  const modifier = text.trim()
    .replace(/^["”’'」』](?!s\b)\s*/u, '')
    .replace(/^(?:app(?:lication)?\b|应用(?:程序)?|應用(?:程式)?|软件|軟體)\s*/iu, '')
    .replace(/^(?:['’]s\b|(?:[里裡上]面?|中|内|內)?的)\s*/iu, '')
    .replace(/^[这這那]一?[个個扇]?\s*/u, '')
    .replace(/^(?:main\b|current\b|主|当前的?|目前的?|當前的?)\s*/iu, '');
  return /^(?:Chromium|(?:Google )?Chrome|Safari|Firefox|(?:Microsoft )?Edge)?$/iu.test(modifier);
}

const POSTPOSED_SUBJECT_GAP = /^(?:\s*[（(]\s*["'“‘「『]?|\s+(?:in|of|belonging to)\s+(?:the\s+)?["'“‘「『]?|\s*(?:(?:titled|named|called)\s+|(?:名为|标题为)\s*)?['"“‘「『]\s*)$/iu;

function namesDesktopSubject(clause: string, subject: string): boolean {
  const refs = [...clause.matchAll(WINDOW_REFERENCE)];
  if (refs.length !== 1) return false;
  const [{ 0: ref, index }] = refs;
  const before = clause.slice(0, index);
  const after = clause.slice(index + ref.length);
  const left = before.lastIndexOf(subject);
  const right = after.indexOf(subject);
  return (left >= 0 && isWindowModifier(before.slice(left + subject.length)))
    || (right >= 0 && POSTPOSED_SUBJECT_GAP.test(after.slice(0, right)));
}

function claimsNameOnlyDesktop(claims: string[], desktop: RecordedCall[], managed: RecordedCall[]): boolean {
  const desktopTargets = desktop.flatMap(desktopNames).map(targetPattern).filter((name) => name !== undefined);
  const managedTargets = managed.flatMap(managedPageNames).map(targetPattern).filter((name) => name !== undefined);
  // Protect whole recorded names before clause splitting, including punctuation
  // inside titles. Only the matching copy is normalized, never the reply.
  const targets = [...new Set(desktopTargets)].sort((a, b) => b.length - a.length);
  if (!targets.length) return false;
  const target = new RegExp(targets.join('|'), 'giu');
  return claims.every((raw) => {
    const sentence = raw.replace(/(\*{1,3}|`{1,3}|_{1,3})(.+?)\1/gu, '$2');
    if (/(?:\bNeo['’]s|\bNeo-owned)\s+(?:browser|page|tab|window)|Neo\s*(?:的|托管的?)\s*(?:浏览器|页面|窗口|标签页)/i.test(sentence)
      || managedTargets.some((name) => new RegExp(name, 'iu').test(raw + '\n' + sentence))) return false;
    // A mention in another clause does not identify the subject of an open-window claim.
    const subject = '\u0000';
    if (sentence.includes(subject)) return false;
    const clauses = sentence.replace(target, subject).split(/[,，—]|\b(?:and|but|while|whereas|then)\b|并且|但是|而且/iu);
    const claimClauses = clauses.filter((clause) => KEEP_CLAIM_RE.test(clause) && !DENIAL_RE.test(clause));
    return claimClauses.length > 0 && claimClauses.every((clause) => namesDesktopSubject(clause, subject));
  });
}
