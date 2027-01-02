// ============================================================================
// Browser Keep-Result-Page Claim Gate
// ============================================================================
// A text reply must not tell the user the browser window/page is kept open
// unless the kept-browser registry actually holds a live entry for the session.
// Same retry-once-then-warn shape as desktopActionClaimGate.
import { getHostUiLocale } from '../../config/hostUiLocale';
import { RELAY_BROWSER_PROVIDER } from '../../services/surfaceExecution/surfaceBrowserRuntimeTypes';
import { createLogger } from '../../services/infra/logger';
import { BROWSER_KEEP_CLAIM_GATE_WARNING } from '../../../shared/i18n/browserKeepClaimGateWarning';
import { extractTaskOutcome } from '../../task/taskOutcomeMarkerStrip';
import { collectRecordedCalls, desktopNames, indexManagedPages, isDesktop, isManagedBrowser, storedCalls } from './browserKeepClaimRecords';
import type { ManagedPageIndex, ManagedPageRef, RecordedMessage } from './browserKeepClaimRecords';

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

// Every claim pattern needs one of these words, so a reply without them never loads the stored records.
const MENTIONS_WINDOW_RE = /window|page|tab|browser|\bleft\s+it\b|窗口|页|浏览器/i;

/** The windows and pages a reply can name, from recorded calls and surfaces. */
interface RecordedNames { desktop: string[]; pages: ManagedPageIndex }

// Stand-ins for a recorded name while the reply is parsed. A page of Neo's browser: PAGE; SHARED when the name
// also fits a desktop window.
const PAGE = '\uE003';
const SHARED = '\uE004';
const PAGE_MARK = /[\uE003\uE004]/u;

interface KeepClaim {
  raw: string;
  /** `raw` with every recorded page name replaced by its stand-in. */
  marked: string;
  pages: ManagedPageRef[];
}

const isFileName = (name: string) => /[^.]\.\p{N}*\p{L}[\p{L}\p{N}]*$/u.test(name);
const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ADDRESS_TAIL = String.raw`(?:[?#][\w%=&+.:/~#?-]*[\w%=&/])?`;
// The folder or address in front of a file name. It starts only where its word starts, so every word is scanned once.
const ADDRESS_CHARACTER = String.raw`[^\s"'“”‘’「」『』\x60*<>()（）\[\]，。；：、\p{Script=Han}]`;
const ADDRESS_HEAD = String.raw`(?:(?<!${ADDRESS_CHARACTER})${ADDRESS_CHARACTER}*/)?`;
// "old-report.html" and "report.html.bak" are other files; a Chinese character may touch the name.
const fileNamePattern = (name: string) => String.raw`${ADDRESS_HEAD}(?<![\p{Script=Latin}\p{N}]|[\p{Script=Latin}\p{N}][._-])${escaped(name)}(?![\p{Script=Latin}\p{N}]|[._-][\p{Script=Latin}\p{N}])${ADDRESS_TAIL}`;

/**
 * Replaces recorded page names before the text is split or classified: the dots, question marks and length of a
 * file name or address are not sentence structure.
 */
function markManagedPages(reply: string, { desktop, pages }: RecordedNames): { text: string; spans: Array<{ raw: string; pages: ManagedPageRef[] }> } {
  const spans: Array<{ raw: string; pages: ManagedPageRef[] }> = [];
  const files = [...pages.basenames].filter(([name]) => isFileName(name));
  if (/[\uE000-\uE004]/u.test(reply) || (pages.exact.size === 0 && files.length === 0)) return { text: reply, spans };
  const names: Array<{ length: number; pattern: string; mark?: string; pages: ManagedPageRef[] }> = [];
  for (const [name, refs] of files) {
    const inTitle = new RegExp(fileNamePattern(name), 'iu');
    const sharing = desktop.filter((title) => inTitle.test(title));
    names.push({ length: name.length, pattern: fileNamePattern(name), mark: sharing.length > 0 ? SHARED : PAGE, pages: refs });
    // "report.html - Editor" in full is the desktop window.
    for (const title of sharing) if (title.length > name.length) names.push({ length: title.length, pattern: targetPattern(title) ?? '', pages: [] });
  }
  for (const [name, refs] of pages.exact) {
    // The full stop after a title that ends in one still ends the sentence.
    const pattern = targetPattern(name.replace(/[.。!！?？;；…]+$/u, ''));
    if (pattern) names.push({ length: name.length, pattern: /^https?:/iu.test(name) ? pattern + ADDRESS_TAIL : pattern, mark: PAGE, pages: refs });
  }
  names.sort((a, b) => b.length - a.length);
  const text = reply.replace(new RegExp(names.map(({ pattern }) => `(${pattern})`).join('|'), 'giu'), (raw: string, ...groups: unknown[]) => {
    const name = names[groups.findIndex((group) => group !== undefined)];
    if (!name?.mark) return raw;
    spans.push({ raw, pages: name.pages });
    return name.mark;
  });
  return { text, spans };
}

/** The keep claim of a phrase in which a stand-in already carries its page noun. "left report.html open" reads as "left page open". */
const keepClaimIn = (phrase: string) => KEEP_CLAIM_RE.exec(phrase) ?? KEEP_CLAIM_RE.exec(phrase.replace(/([\uE003\uE004])(page)/gu, '$2$1'));

// A file can be "kept" without any window: "report.html was kept as the main file". Said of a page name, only "open" is a claim.
const SAYS_OPEN = /(?:open|开着?|关)$/iu;

/** A claim the raw text hides behind the dots of a page name. */
function claimsAroundPageName(marked: string): boolean {
  if (!PAGE_MARK.test(marked)) return false;
  if (SAYS_OPEN.test(KEEP_CLAIM_RE.exec(marked)?.[0] ?? '')) return true;
  // Without any window or page word the sentence is about files, as before.
  const sentence = countOnce(marked).search(WINDOW_REFERENCE) >= 0 ? withPageNouns(marked) : marked;
  return splitConjuncts(sentence).some(({ text }) => PAGE_MARK.test(text) && keepClaimIn(text) !== null);
}

function keepClaims(reply: string, names: RecordedNames): KeepClaim[] {
  const { text, spans } = markManagedPages(reply, names);
  let next = 0;
  return text.split(/[。！？!?;；\n]|\.(?=\s|$)/).flatMap((marked) => {
    const pages: ManagedPageRef[] = [];
    const raw = spans.length === 0 ? marked : marked.replace(/[\uE003\uE004]/gu, () => {
      const span = spans[next++];
      pages.push(...span.pages);
      return span.raw;
    });
    return (KEEP_CLAIM_RE.test(raw) || claimsAroundPageName(marked)) && !DENIAL_RE.test(raw) ? [{ raw, marked, pages }] : [];
  });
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
  const { text, outcome } = extractTaskOutcome(content);
  // A background reply opens with a machine-readable outcome. Its "done" reason is not shown next to a report.
  const reply = text && outcome?.status === 'done' ? text : content;
  const unchanged: BrowserKeepClaimGateResult = { action: 'none', content };
  const skip = (reason: string): BrowserKeepClaimGateResult => {
    logger.info(`[BrowserKeepClaimGate] skipped: ${reason}`, { sessionId: input.sessionId });
    return unchanged;
  };
  const { current, earlierManaged, relayedDesktop, relayedRunId } = collectRecordedCalls(input.messages);
  const managed = current.filter(isManagedBrowser);
  const desktop = current.filter(isDesktop);
  let names: RecordedNames;
  let managedEvidence = true;
  if (managed.length > 0) {
    names = { desktop: recordedNames(desktop.flatMap(desktopNames)), pages: indexManagedPages(managed) };
  } else {
    // A desktop-only run stays out of this gate even when the conversation previously used Browser.
    const otherOwner = desktop.length > 0 ? 'desktop_control_only'
      : current.some(({ tool, engine }) => tool === 'browser_action' && engine === 'relay') ? 'no_managed_browser_in_current_run' : undefined;
    if (otherOwner) return keepClaims(reply, { desktop: [], pages: indexManagedPages([]) }).length > 0 ? skip(otherOwner) : unchanged;
    if (!MENTIONS_WINDOW_RE.test(reply) || !(input.recentUserMessages ?? []).some((text) => KEEP_INTENT_RE.test(text))) return unchanged;
    // A background run's own calls stay out of the foreground history; the stored ones and its surface sessions still name the windows.
    const [surfaces, stored] = await Promise.all([conversationSurfaces(input.sessionId), storedCalls(input.sessionId)]);
    const ofRelayedRun = ({ runId }: { runId?: string }) => relayedRunId !== undefined && runId === relayedRunId;
    const managedSurfaces = surfaces.filter(({ surface, provider }) => surface === 'browser' && provider !== RELAY_BROWSER_PROVIDER);
    const managedCalls = [...earlierManaged, ...stored.filter(isManagedBrowser)];
    names = {
      desktop: recordedNames([
        ...[...relayedDesktop, ...stored.filter((call) => isDesktop(call) && ofRelayedRun(call))].flatMap(desktopNames),
        ...surfaces.filter(ofRelayedRun).flatMap(({ activeTarget }) => (activeTarget && 'appName' in activeTarget ? [activeTarget.appName, activeTarget.title] : [])),
      ]),
      pages: indexManagedPages(managedCalls, managedSurfaces),
    };
    managedEvidence = managedCalls.length > 0 || managedSurfaces.length > 0;
  }
  const claims = keepClaims(reply, names);
  if (claims.length === 0) return unchanged;
  if (claimsNameOnlyDesktop(claims, names)) return skip(managed.length > 0 ? 'named_desktop_window' : 'named_relayed_desktop_window');
  if (!managedEvidence) return skip('no_managed_browser_evidence');

  const { getKeptBrowserRegistry } = await import('../../services/surfaceExecution/keptBrowserRegistry');
  if (getKeptBrowserRegistry().snapshot(input.sessionId).state === 'kept') return unchanged;

  const pages = claims.flatMap((claim) => claim.pages);
  if (pages.length > 0) logger.info('[BrowserKeepClaimGate] claim names pages of Neo\'s browser', { sessionId: input.sessionId, pages });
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

async function conversationSurfaces(conversationId: string) {
  const { getSurfaceExecutionRuntime } = await import('../../services/surfaceExecution/SurfaceExecutionRuntime');
  return getSurfaceExecutionRuntime().snapshotConversation(conversationId).sessions.map(({ session }) => session);
}

const recordedNames = (names: unknown[]) => [...new Set(names.flatMap((name) => (typeof name === 'string' && name.trim() ? [name.trim()] : [])))];

function targetPattern(value: string): string | undefined {
  if (!value.trim()) return;
  const name = value.trim();
  // Latin app names need word edges (Notes must not match ReleaseNotes); CJK names need no spaces.
  return `${/^\w/.test(name) ? '(?<!\\w)' : ''}${escaped(name)}${/\w$/.test(name) ? '(?!\\w)' : ''}`;
}

const BROWSER_APP = 'Chromium|(?:Google )?Chrome|Safari|Firefox|(?:Microsoft )?Edge';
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
  return new RegExp(`^(?:${BROWSER_APP})?$`, 'iu').test(modifier);
}

// Stand in for a recorded desktop name while a sentence is parsed: SUBJECT as recorded, FOLDED in other case,
// WORD for a one-word app name in other case ("preview", "notes"), which is also an everyday word.
const SUBJECT = '\uE000';
const FOLDED = '\uE001';
const WORD = '\uE002';
const POSTPOSED_SUBJECT_GAP = /^(?:\s*[（(]\s*["'“‘「『]?|\s+(?:in|of|belonging to)\s+(?:the\s+)?["'“‘「『]?|\s*(?:(?:titled|named|called)\s+|(?:名为|标题为)\s*)?['"“‘「『]\s*)$/iu;

// The name is attached to the window noun: enough even when other clauses mention other windows.
function namesDesktopSubject(text: string): boolean {
  const refs = [...text.matchAll(WINDOW_REFERENCE)];
  if (refs.length !== 1) return false;
  const [{ 0: ref, index }] = refs;
  // A desktop app has windows, not pages: "the preview page" is a page, "the preview window" is Preview's.
  const clause = text.replaceAll(FOLDED, SUBJECT).replaceAll(WORD, /^(?:window|窗口)/iu.test(ref) ? SUBJECT : WORD);
  const before = clause.slice(0, index);
  const after = clause.slice(index + ref.length);
  const left = before.lastIndexOf(SUBJECT);
  const right = after.indexOf(SUBJECT);
  return (left >= 0 && isWindowModifier(before.slice(left + SUBJECT.length)))
    || (right >= 0 && POSTPOSED_SUBJECT_GAP.test(after.slice(0, right)));
}

// "Chromium window" / 浏览器窗口 is one reference, and so is a plural or a bare 该页.
const COMPOUND_QUALIFIER = new RegExp(String.raw`(?:\b(?:${BROWSER_APP})|浏览器)\s*的?\s*(?=浏览器|窗口|结果页|页面|标签页|(?:browser|window|page|tab)\b)`, 'giu');
const countOnce = (text: string) => text
  .replace(/\b(window|page|tab|browser)s\b/gu, '$1')
  .replace(/(?<=[个该前此在])页(?!面)/gu, '页面')
  .replace(COMPOUND_QUALIFIER, '');
// "Label: comment" in one comma-delimited segment. A colon inside a time or URL is not a label.
const LABELLED = /(?<=^|[,，—])([^,，—:：(（]*)[:：](?![\d/])([^,，—]*)/gu;
const NEO_WINDOW = /\bmanaged\b|托管|\bNeo\b(?!\s+(?:is|was|are|were|remains?|stays?)\b)[^,，]{0,12}(?:\bopen|\blaunched\b|打开|启动)|\b(?:opened|launched|started)\s+by\s+Neo\b/iu;

// Structures that relate a name to something other than the claimed window.
const TEMPORAL = /\b(?:after|before|while|whilst|when(?:ever)?|once|until|till|since|during|upon|having|as soon as)\b/iu;
// 后/时/前 close a temporal phrase, but not inside words such as 后台, 实时, 时间 or 当前.
const UP_TO_TEMPORAL_ZH = /^.*(?:(?<!最)后(?![台面方续端来])|(?<![临实及随暂此当平小定有])时(?![间钟刻区段])|(?<![当目])前(?![台面端方])(?!\s*[^的\s][^的]*的)|期间|过程中)/su;
const FINISHED_ZH = new RegExp(String.raw`完了?\s*["「『“‘]?${SUBJECT}[^的]*$|${SUBJECT}[^的]*(?:完(?![整全美善])|了)[^的]*$`, 'u');
const COORDINATOR = 'and|or|but|so|yet|then|plus|whereas|though|although|because';
const CLAUSE_BREAK = String.raw`—|\s[-–]\s|(?<!合)并(?![排列行])|而|但|不过|可是|然后|接着|随后|所以|因此`;
const ANY_JOIN = new RegExp(String.raw`${CLAUSE_BREAK}|&|\b(?:${COORDINATOR})\b`, 'iu');
// After a finished English claim, a joined verb ("and displays X") still describes the window; a new subject does not.
const NEW_SUBJECT_JOIN = new RegExp(String.raw`${CLAUSE_BREAK}|\b(?:${COORDINATOR})\s+(?:(?:the|an?|this|that|these|those|my|your|our|their|I|we|you|he|she|they)\b|["'“‘]?${SUBJECT})`, 'iu');
const JOINED_NOUN_ZH = /(?:和|与|跟|及|还有|、)\s*(?:[这那该此]\S{0,2})?\s*$/u;
const JOINED_NAME = new RegExp(String.raw`^\s*(?:and|or|&|和|与|跟|及|以及|还有|、)\s*(?:the\s+)?["'“‘「『]?${SUBJECT}`, 'iu');
const GENERIC_KEEP_OBJECT = new RegExp(String.raw`\b(?:left|leave|leaving|kept|keep|keeping)\b[^${SUBJECT}]*$`, 'iu');
const GENERIC_KEEP_OBJECT_ZH = new RegExp(String.raw`(?:把|将(?!会|要))[^${SUBJECT}]*$|(?:保留|留着|留下|保持)[了着]?[^${SUBJECT}的]*$`, 'u');
const OPEN_BEFORE_NAME = new RegExp(String.raw`^[^${SUBJECT}]*\bopen\b`, 'iu');
// "next to X", "other than X": X is the landmark, not the window.
const LANDMARK = new RegExp(String.raw`\b(?:next to|beside|near|behind|alongside|in front of|on top of|other than|apart from|aside from|besides|except(?: for)?|unlike|instead of|rather than)\s+(?:the\s+)?["'“‘「『]?${SUBJECT}|(?:除了?|不是)\s*["「『“]?${SUBJECT}|${SUBJECT}["」』”]?\s*(?:应用(?:程序)?|app)?\s*(?:旁|附近|后面|背后|前面|以外|之外)`, 'giu');

/**
 * Ownership does not depend on which words link the name to the window noun. When a sentence has one
 * window reference, a recorded name in the same comma-delimited segment identifies it, unless the name
 * only belongs to a temporal adjunct, to another conjunct, or to a claim about keeping a generic window.
 */
function describesDesktopWindow(sentence: string): boolean {
  if (NEO_WINDOW.test(sentence)) return false;
  const body = countOnce(sentence);
  const refs = [...body.matchAll(WINDOW_REFERENCE)];
  if (refs.length !== 1) return false;
  const [{ 0: ref, index }] = refs;

  const lead = body.slice(0, index).split(/[,，]/).at(-1) ?? '';
  const [first = '', next = ''] = body.slice(index + ref.length).split(/[,，]/);
  const claimedBy = (end: string) => KEEP_CLAIM_RE.test(lead + ref + end);
  // "The window, which …, is still open": the clause sits between the subject and its predicate.
  const trail = !claimedBy(first) && /^\s*(?:which|that|where|whose)\b/iu.test(next) ? first + next : first;
  if (GENERIC_KEEP_OBJECT_ZH.test(lead)) return false;
  if (GENERIC_KEEP_OBJECT.test(lead) && OPEN_BEFORE_NAME.test(trail)) return false;

  let before = lead.split(ANY_JOIN).at(-1) ?? '';
  before = TEMPORAL.test(before) || JOINED_NOUN_ZH.test(before) || FINISHED_ZH.test(before)
    ? '' : before.replace(UP_TO_TEMPORAL_ZH, '');
  let after = JOINED_NAME.test(trail) ? '' : trail.split(TEMPORAL)[0];
  const join = after.search(NEW_SUBJECT_JOIN);
  if (join >= 0 && claimedBy(after.slice(0, join))) after = after.slice(0, join);
  after = after.replace(UP_TO_TEMPORAL_ZH, '');
  return `${before}\n${after}`.replace(LANDMARK, '').includes(SUBJECT);
}

// Word segmentation keeps 涉及, 首都 or 5,000 whole, where a character pattern would cut them.
const SEGMENTER = new Intl.Segmenter('zh', { granularity: 'word' });
const wordsOf = (text: string) => [...SEGMENTER.segment(text)].map(({ segment, index }) => ({ word: segment.toLowerCase(), index, end: index + segment.length }));
const PHRASE_JOIN = new Set(['and', 'or', '&', '、', '和', '与', '與', '跟', '及', '以及', '还有', '還有']);
const CLAUSE_JOIN = new Set(['—', 'but', 'while', 'whereas', 'then', '但', '但是', '而', '而且', '并且', '並且', '不过', '然后']);
const SINGULAR_VERB = /^(?:is|was|has|stays|remains)$/u;
const PLURAL_VERB = /^(?:are|were|have|both|都.?|均|皆|全都|全部)$/u;
// "remain" and "stay" agree with several subjects, except after an auxiliary ("will remain").
const BASE_VERB = /^(?:remain|stay)$/u;
const AUXILIARY = /^(?:to|will|would|shall|should|can|could|may|might|must|do|does|did|not|\p{L}+['’](?:ll|t|d))$/u;
// Adds no content: a phrase made only of these and a window noun has no predicate of its own.
const FUNCTION_WORD = /^(?:the|an?|this|that|these|those|my|your|our|their|its?|they|he|she|we|i|you|either|also|so|as|too|well|这|那|该|此|这个|那个|个|扇|的|两个|我|你|您|它|它们|我们|也|是|也是|一样|同样)$/u;
// "…, and so is the browser window" / 浏览器窗口也是: a pro-form repeats the predicate.
const REPEATS_PREDICATE = /^\s*(?:so|as)\s+(?:is|are|was|were)\b|\b(?:too|as well|also)\s*$|也(?:是|一样|同样)\s*$/iu;
const SUBJECT_NOUN = new RegExp(String.raw`\p{Co}|\b(?:window|page|tab|browser)s\b|${WINDOW_REFERENCE.source}`, 'iu');
const RELATIVE_CLAUSE = /^\s*(?:which|that|where|whose|who)\b/iu;

const hasContent = (text: string) => wordsOf(text).some(({ word }) => (
  /[\p{L}\p{N}\p{Co}]/u.test(word) && ![FUNCTION_WORD, SINGULAR_VERB, PLURAL_VERB].some((closed) => closed.test(word))
));

/** What a phrase about a window says besides the window noun, or undefined when it is no such phrase. */
function besidesWindow(phrase: string): string | undefined {
  const text = countOnce(phrase);
  const noun = [...text.matchAll(WINDOW_REFERENCE)].at(-1);
  if (!noun) return undefined;
  const after = text.slice(noun.index + noun[0].length);
  // A Chinese noun phrase ends in its noun; what follows is a predicate of its own (浏览器页面我看完了).
  if (/\p{Script=Han}/u.test(noun[0]) && hasContent(after)) return undefined;
  return text.slice(0, noun.index) + after;
}

/** Shares a neighbouring predicate in any grammar: only a window noun or page name, or a pro-form of the predicate. */
function lacksPredicate(phrase: string): boolean {
  const rest = besidesWindow(phrase)?.replace(/[\uE003\uE004]/gu, '');
  return rest !== undefined && (!hasContent(rest) || REPEATS_PREDICATE.test(phrase));
}

const DETERMINER = 'the|an?|this|that|these|those|my|your|our|their|its';
const DEFINITE_PHRASE = /^\s*(?:(?:both|either|and)\s+)?(?:the|my|your|our|their|its)\b/iu;
const FINITE_VERB = String.raw`(?:(?:still|now|also|only|just|already)\s+)?(?:(?!(?:as|across|plus|this|its|his|besides|towards|whereas)\b)\p{Ll}+s|had|have|are|were|did|can|could|will|would)`;
const WINDOW_VERB = new RegExp(String.raw`^\s+${FINITE_VERB}\s+\S`, 'u');
const PAST_VERB = new RegExp(String.raw`(?:${WINDOW_REFERENCE.source})\s+\p{Ll}+ed\s`, 'iu');
const NOUN_VERB = /\b(?:is|was|has|had|are|were|have|did|does|can|could|will|would)\b|\S\s+\p{Ll}+s\s+(?:the\b|an?\b|no\b|\d|["“])/u;
const OPENS_LIST = /^\s*both\b/iu;
const RELATIVE = /\b(?:that|which|who|whose|where)\b/iu;
const SPEAKER = /(?:^|[^\p{L}])(?:I|we|you|he|she|they|it)(?!\p{L})/iu;
// 我查过页面, 已读取报告: an actor or aspect marker without 的. In 我打开的页面 it only modifies the noun.
const ACTION_ZH = /(?:[我你您他她]们?|过(?![程期去渡往])|了(?!解)|完(?![整全善])|已)[^的]*$/u;

// Up to its comma, a phrase opened by one of these is an adverbial and cannot be a subject. "Besides X" and
// "in addition to X" do add X.
const ADVERBIAL = new RegExp(String.raw`^\s*(?:(?:right|just|even|shortly)\s+)?(?:${TEMPORAL.source}|\b(?:if|because|although|though|unless|despite|unlike|from|for|on|at|to|in(?!\s+addition)|as(?!\s+well)|now\s+that|(?!\p{L}*thing\b)\p{L}+ing)\b)`, 'iu');
// "I confirmed A and B are open", 我确认…: what follows is the claim itself, not something acted on.
const REPORTS = /\b(?:confirm|verif|ensur|made sure|see\b|saw\b|find\b|found\b|know\b|think\b|believe\b|expect|sure\b)|确认|核实|看到|发现|确保|知道|认为/iu;

const REPORTED = new RegExp(String.raw`^.*(?:${REPORTS.source})\p{L}*`, 'iu');

/** The reported subject: "I confirmed the report" → "the report". */
function withoutReport(phrase: string): string {
  const at = phrase.search(new RegExp(String.raw`\b(?:${DETERMINER.replace('that|', '')})\b`, 'iu'));
  return at > 0 && REPORTS.test(phrase.slice(0, at)) ? phrase.slice(at) : phrase;
}

/** A conjunct with a predicate of its own is finished: its nouns are not subjects of the next predicate. */
function isClause(phrase: string): boolean {
  const text = countOnce(withoutReport(phrase));
  const noun = [...text.matchAll(WINDOW_REFERENCE)][0];
  const beforeNoun = text.slice(0, noun?.index);
  const afterNoun = noun ? text.slice(noun.index + noun[0].length) : '';
  if ((ACTION_ZH.test(beforeNoun) && !REPORTS.test(beforeNoun)) || (noun && /\p{Script=Han}/u.test(noun[0]) && hasContent(afterNoun) && !/的/u.test(afterNoun))) return true;
  // "I checked the page" acts on it; in "the page I opened" the determiner comes first. After a temporal
  // phrase it is the other way round: "After the check I read the page", but "After I checked, the page …".
  const [opening, ...rest] = beforeNoun.split(new RegExp(String.raw`\b(?:${DETERMINER})\b|\p{Co}`, 'iu'));
  const acts = (TEMPORAL.test(opening) ? rest : [opening]).some((words) => SPEAKER.test(words) && !REPORTS.test(words));
  return acts || (noun ? WINDOW_VERB.test(afterNoun) : NOUN_VERB.test(text) && !RELATIVE.test(text));
}

type Join = 'phrase' | 'comma' | 'comma+phrase' | 'clause';

function joinedBy(separators: string[]): Join {
  if (separators.some((word) => CLAUSE_JOIN.has(word))) return 'clause';
  const coordinator = separators.find((word) => PHRASE_JOIN.has(word));
  if (!coordinator) return 'comma';
  // ", and" can open a clause; 和, 以及 or 还有 only ever join noun phrases, with or without a comma.
  return separators.length === 1 || /\p{Script=Han}/u.test(coordinator) ? 'phrase' : 'comma+phrase';
}

/** Phrases and clauses between separators; `join` is how each attaches to the one before it. */
function splitConjuncts(sentence: string) {
  const parts: Array<{ start: number; end: number; text: string; join: Join }> = [];
  let separators: string[] = ['—'];
  for (const { word, index, end } of wordsOf(sentence)) {
    const open = separators.length === 0 ? parts.at(-1) : undefined;
    if (/^[,，]$/u.test(word) || PHRASE_JOIN.has(word) || CLAUSE_JOIN.has(word)) separators.push(word);
    else if (open) Object.assign(open, { end, text: sentence.slice(open.start, end) });
    else if (word.trim()) {
      parts.push({ start: index, end, text: sentence.slice(index, end), join: joinedBy(separators) });
      separators = [];
    }
  }
  // "The Notes window, which I only read": a relative clause belongs to the phrase before it.
  return parts.reduce<typeof parts>((merged, part) => {
    const previous = merged.at(-1);
    if (previous && part.join === 'comma' && RELATIVE_CLAUSE.test(part.text)) Object.assign(previous, { end: part.end, text: sentence.slice(previous.start, part.end) });
    else merged.push(part);
    return merged;
  }, []);
}

/**
 * Settles what is claimed before asking who owns it: the clause stating each open/kept predicate, and every
 * other subject that shares the predicate. Going left from the predicate, noun phrases share it until a
 * finished clause ends the list ("I checked the browser page and both …"). Agreement decides first where the
 * grammar marks it: "are" after a singular noun needs another subject, "is" takes only the nearest one.
 */
function resolveKeepClaims(sentence: string): { clauses: string[]; sharedSubjects: string[] } {
  const parts = splitConjuncts(sentence);
  const clauses: string[] = [];
  const sharedSubjects: string[] = [];
  let first = 0;
  parts.forEach((stated, last) => {
    const from = parts[first].start;
    const claim = keepClaimIn(sentence.slice(from, stated.end));
    if (!claim) return;
    const noun = SUBJECT_NOUN.exec(stated.text);
    const words = wordsOf(stated.text).filter(({ word }) => word.trim());
    const isPlural = (at: number) => PLURAL_VERB.test(words[at].word) || (BASE_VERB.test(words[at].word) && !AUXILIARY.test(words[at - 1]?.word ?? ''));
    const verbAt = words.findLastIndex(({ word, index }, at) => (
      index >= (noun?.index ?? 0) && index < from + claim.index + claim[0].length - stated.start && (SINGULAR_VERB.test(word) || isPlural(at))
    ));
    const verb = words[verbAt];
    const plural = verb !== undefined && isPlural(verbAt);
    // "…, and they are still open": without a subject here, the predicate is about the phrase before it.
    const unnamedSubject = noun ? '' : stated.text.slice(0, verb?.index ?? 0);
    const hasSubject = noun !== null || hasContent(unnamedSubject);
    if (plural && hasContent(unnamedSubject)) sharedSubjects.push(unnamedSubject);
    clauses.push(hasSubject ? stated.text : sentence.slice(from, stated.end));

    const nearest = hasSubject || last === first ? last : last - 1;
    const singularNoun = [...parts[nearest].text.matchAll(/\b(?:window|page|tab|browser)(s?)\b/giu)].at(-1)?.[1] === '';
    const chinese = /\p{Script=Han}/u.test(stated.text);
    const before = sharedSubjects.length;
    for (let i = nearest - 1; i >= first; i--) {
      const { join } = parts[i + 1];
      const adjacent = i === nearest - 1;
      // "both" opens the list. A list has one closing coordinator ("A, B, and C"); a second ", and" opens a clause.
      if (OPENS_LIST.test(parts[i + 1].text) || join === 'clause' || (join === 'comma+phrase' && !adjacent)) break;
      const { text } = parts[i];
      // "I checked the report and the page, …", "When the page loaded, …": how the segment opens decides for all of it.
      const opener = parts.slice(first, i + 1).findLast((part) => part.join !== 'phrase')?.text ?? parts[first].text;
      if (join !== 'phrase' && ADVERBIAL.test(opener)) break;
      const required = plural && adjacent && (singularNoun || (join === 'phrase' && (chinese || !hasSubject))) && hasContent(text);
      if (hasSubject && !required && (isClause(text) || isClause(opener))) break;
      // English closes a list with one "and": before a second one, "the page loaded …" is a clause of its own.
      if (!chinese && !adjacent && join === 'phrase' && PAST_VERB.test(text)) break;
      const unbroken = sharedSubjects.length - before === nearest - 1 - i;
      // A noun phrase that names no window ("the report", 网页) counts inside an unbroken list only.
      const listed = unbroken && hasContent(text) && (chinese ? join === 'phrase' : DEFINITE_PHRASE.test(withoutReport(text)) && (join === 'phrase' || (join === 'comma' && !adjacent)));
      const possible = plural || (join === 'phrase' && !verb);
      if (required || lacksPredicate(text) || (possible && (listed || besidesWindow(text) !== undefined))) sharedSubjects.push(text);
    }
    first = last + 1;
  });
  sharedSubjects.push(...parts.slice(first).map(({ text }) => text).filter(lacksPredicate));
  return { clauses, sharedSubjects };
}

/**
 * "WINDOW STATE: the Notes window is …" only announces a topic, because the comment names a window itself.
 * In "The browser window: still open" or 窗口状态：X 仍然开着 the label holds the claimed window and stays.
 */
function withoutTopics(sentence: string): string {
  return sentence.replace(LABELLED, (segment: string, label: string, comment: string) => (
    KEEP_CLAIM_RE.test(label) || /^\s*(?:it|they)\b|^\s*它/iu.test(comment) || countOnce(comment).search(WINDOW_REFERENCE) < 0 ? segment : comment
  ));
}

function belongsToDesktop(subject: string): boolean {
  if (namesDesktopSubject(subject) || describesDesktopWindow(subject)) return true;
  // "Notes and Calendar windows", "the Notes window and its sidebar": no window noun of its own.
  return countOnce(subject).search(WINDOW_REFERENCE) < 0
    && (subject.replace(LANDMARK, '').includes(SUBJECT) || /^\s*(?:its|their|其|它的)/iu.test(subject));
}

/**
 * A page name alone is the subject of a claim ("report.html, the Notes window and … are still open"), so it gets a
 * page noun when it heads its phrase or the phrase says it is open. In "I read report.html" or "Based on
 * report.html" it stays a mere mention.
 */
function withPageNouns(sentence: string, basenames?: ManagedPageIndex['basenames']): string {
  const chinese = /\p{Script=Han}/u.test(sentence);
  let result = '';
  let at = 0;
  for (const { start, end, text } of splitConjuncts(sentence)) {
    // An address without a file name ("/dashboard") ends in an everyday word: it is a page name only on its own.
    const named = basenames?.has(text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toLowerCase()) ? PAGE : text;
    const page = chinese
      ? named.replace(/["'“‘「『]?([\uE003\uE004])["'”’」』]?\s*(?:也(?=[还仍没未开保]))?/gu, '$1页面')
      : named.replace(/["'“‘]?([\uE003\uE004])["'”’]?/gu, '$1page');
    const mark = named.search(PAGE_MARK);
    const lead = (named.slice(0, Math.max(mark, 0)).split(/[:：]/).at(-1) ?? '').replace(REPORTED, '');
    const claim = keepClaimIn(page)?.[0];
    const isSubject = mark >= 0 && countOnce(named).search(WINDOW_REFERENCE) < 0 && (claim ? SAYS_OPEN.test(claim) : !hasContent(lead));
    result += sentence.slice(at, start) + (isSubject ? page : text);
    at = end;
  }
  return result + sentence.slice(at);
}

/** The phrase claims a page of Neo's browser: its name is attached to the window noun, or stands between the noun and the predicate. */
function claimsPage(phrase: string, marks: RegExp): boolean {
  const text = countOnce(phrase);
  if (namesDesktopSubject(text.replace(/[\uE000-\uE002]/gu, '').replace(marks, SUBJECT))) return true;
  return (keepClaimIn(text)?.[0] ?? text.slice(Math.max(text.search(WINDOW_REFERENCE), 0))).search(marks) >= 0;
}

function claimsNameOnlyDesktop(claims: KeepClaim[], { desktop, pages }: RecordedNames): boolean {
  const names = new Set(desktop);
  // Protect whole recorded names before clause splitting, including punctuation
  // inside titles. Only the matching copy is normalized, never the reply.
  const targets = desktop.map(targetPattern).filter((name) => name !== undefined).sort((a, b) => b.length - a.length);
  if (!targets.length) return false;
  const managedTargets = [...pages.exact.keys()].map(targetPattern).filter((name) => name !== undefined);
  // When desktop control worked on a browser, its name also fits the browser Neo opened itself.
  const nameFitsNeoBrowser = desktop.some((name) => new RegExp(`^(?:${BROWSER_APP})\\b`, 'iu').test(name));
  const pageMarks = nameFitsNeoBrowser ? /[\uE003\uE004]/gu : /\uE003/gu;
  const neoOwned = new RegExp(String.raw`(?:\bNeo['’]s|\bNeo-owned)\s+(?:browser|page|tab|window|${BROWSER_APP})|Neo\s*(?:的|托管的?)\s*(?:浏览器|页面|窗口|标签页|${BROWSER_APP})`, 'i');
  return claims.every(({ raw, marked }) => {
    const plain = (text: string) => text.replace(/(\*{1,3}|`{1,3}|_{1,3})(.+?)\1/gu, '$2');
    if (neoOwned.test(plain(raw)) || managedTargets.some((name) => new RegExp(name, 'iu').test(raw + '\n' + plain(raw)))) return false;
    if (/[\uE000-\uE004]/u.test(raw)) return false;
    // Many app names are everyday words (Notes, Preview), so a loose mention must match the recorded case.
    const text = withoutTopics(plain(marked).replace(new RegExp(targets.join('|'), 'giu'), (name) => {
      // A page address can end in the same word; then the name does not tell the two apart.
      if (pages.basenames.has(name.toLowerCase())) return SHARED;
      if (names.has(name)) return SUBJECT;
      return nameFitsNeoBrowser || /\s/u.test(name) ? FOLDED : WORD;
    }));
    const { clauses, sharedSubjects } = resolveKeepClaims(withPageNouns(text, pages.basenames));
    // One decision ahead of both attributions below: every claimed window has to be a desktop window.
    if (!sharedSubjects.every(belongsToDesktop)) return false;
    if ([...clauses, ...sharedSubjects].some((claimed) => claimsPage(claimed, pageMarks))) return false;
    if (nameFitsNeoBrowser && [...clauses, ...sharedSubjects].some((claimed) => NEO_WINDOW.test(claimed))) return false;
    // A mention in another clause does not identify the subject of an open-window claim.
    return (clauses.length > 0 && clauses.every(namesDesktopSubject)) || describesDesktopWindow(text);
  });
}
