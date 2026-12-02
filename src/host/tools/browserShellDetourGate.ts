import path from 'node:path';
import type { SurfaceActionResultV1 } from '../../shared/contract/surfaceExecution';
import { app } from '../platform';
import { isPathWithinRoot } from '../runtime/workspaceScope';
import { parseShellCommand, type ParsedShellCommand, type ShellExecution } from '../security/commandParse';
import { extractHttpEgressTargets } from '../security/egressPrecheck';
import {
  MANAGED_BROWSER_ARTIFACT_DIR,
  MANAGED_BROWSER_ARTIFACT_ROOT_DIR,
} from '../services/infra/browser/managedBrowserHelpers';
import { createLogger } from '../services/infra/logger';
import { isBashToolName } from './toolNames';
import type { ToolExecutionResult } from './types';

const logger = createLogger('BrowserShellDetourGate');
const BROWSER_TASK_INTENT = /浏览器|网页|报名页|结果页|\b(?:browser|webpage|website)\b|\b(?:open|keep|leave)\b[^.!?\n]*\b(?:page|tab)\b/i;
const OPEN_FORM_INTENT = /打开[^，。！？；,;.!?\n]*表单|\bopen\b[^,;.!?\n]*\bform\b/i;
const USER_OPEN_INTENT = /打开[^，。！？；,;.!?\n]*页面|自己填|我来填|我自己来填|\bfill\s+it\s+(?:in\s+)?myself\b/i;
const SYSTEM_BROWSER_INTENT = /系统浏览器|默认浏览器|\b(?:Chrome|Safari|Edge|Firefox|(?:system|default|my)\s+browser)\b/i;
const SHELL_FETCH_INTENT_EN = /\b(?:use|run|using|via|with)\s+(?:(?:one|two|three|\d+)\s+)?(?:(?:separate|individual)\s+)?(?:(?:a|the)\s+)?(?:command-line tool\s+)?[`"'“‘]*\b(?:curl|wget)\b/i;
const SHELL_FETCH_INTENT_ZH = /(?:用|通过|运行)\s*(?:[\d一二两三四五六七八九十]+\s*[条个种]\s*)?(?:(?:单独|独立)的\s*)?(?:命令行工具\s*)?[`"'“‘]*\b(?:curl|wget)\b/i;
const SHELL_FETCH_NEGATION = /(?:\b(?:don['’]t|do\s+not|never|not|without|avoid|instead\s+of|rather\s+than)\b|不要|不用|别|勿|禁止|避免|而非)[^,.!?;，。！？；\n]*\b(?:curl|wget)\b/i;
const DIRECT_SHELL_FETCH = /^\s*(?:please\s+|请\s*)?`?\b(?:curl|wget)\s+(?:--?[\w-]+[= ][^;。！？；，\n]*)?["']?https?:\/\//i;
const HTTP_URL_IN_PROMPT = /https?:\/\/(?:\[[\da-f:.]+\]|[^\s<>"'`()[\]，。！？；（）【】「」“”])[^\s<>"'`()[\]，。！？；（）【】「」“”]*/gi;
const OPEN_VALUE_OPTIONS = new Set(['--arch', '--env', '--stdin', '--stdout', '--stderr']);

export interface BrowserShellDetourScope {
  readonly taskId: string;
  readonly origins: Set<string>;
  readonly auxiliary: boolean;
  readonly preferManagedOpen: boolean;
  /** Sites the user's own words ask to fetch with curl/wget; a drafted plan never adds to it. */
  readonly userShellFetchOrigins: ReadonlySet<string>;
}

function httpOrigin(value: string): string | undefined {
  const url = URL.parse(value);
  return url?.protocol === 'http:' || url?.protocol === 'https:' ? url.origin : undefined;
}

/** The page a URL points at: origin and path, without query, hash or trailing slash. */
function httpPage(value: string): string | undefined {
  const url = URL.parse(value);
  return url?.protocol === 'http:' || url?.protocol === 'https:'
    ? `${url.origin}${url.pathname.replace(/\/+$/, '')}`
    : undefined;
}

function asksForShellFetch(words: string): boolean {
  const text = words.replace(HTTP_URL_IN_PROMPT, ' ');
  return !OPEN_FORM_INTENT.test(text) && !USER_OPEN_INTENT.test(text) && !SHELL_FETCH_NEGATION.test(text)
    && (SHELL_FETCH_INTENT_EN.test(text) || SHELL_FETCH_INTENT_ZH.test(text) || DIRECT_SHELL_FETCH.test(words));
}

function collectPromptOrigins(prompt: string): Set<string> {
  const origins = new Set<string>();
  for (const match of prompt.matchAll(HTTP_URL_IN_PROMPT)) {
    const origin = httpOrigin(match[0].replace(/[.,;!?)]+$/, ''));
    if (origin) origins.add(origin);
  }
  return origins;
}

export function createBrowserShellDetourScope(
  taskId: string,
  openingPrompt: string,
  mode: 'auxiliary' | 'foreground' = 'auxiliary',
  userPrompt?: string,
): BrowserShellDetourScope {
  // A form can be submitted directly to an API. Seed its origin only with browser intent.
  const prompt = openingPrompt.replace(HTTP_URL_IN_PROMPT, ' ');
  const userText = userPrompt === undefined || userPrompt === openingPrompt
    ? prompt
    : userPrompt.replace(HTTP_URL_IN_PROMPT, ' ');
  const browserIntent = BROWSER_TASK_INTENT.test(prompt) || OPEN_FORM_INTENT.test(prompt);
  const shellFetchRequested = userPrompt !== undefined && asksForShellFetch(userPrompt);
  // The user's own words: a background task's original request, or a foreground run's own prompt.
  const ownWords = userPrompt ?? (mode === 'foreground' ? openingPrompt : undefined);
  const auxiliary = mode === 'auxiliary';
  const origins = auxiliary && browserIntent ? collectPromptOrigins(openingPrompt) : new Set<string>();
  if (origins.size > 0 && shellFetchRequested) {
    // A drafted plan cannot extend the user's shell fetch request to other origins.
    for (const origin of collectPromptOrigins(userPrompt)) origins.delete(origin);
  }
  const openIntent = browserIntent || USER_OPEN_INTENT.test(prompt)
    || (userText !== prompt && [BROWSER_TASK_INTENT, OPEN_FORM_INTENT, USER_OPEN_INTENT].some((intent) => intent.test(userText)));
  return {
    taskId,
    origins,
    auxiliary,
    preferManagedOpen: openIntent && !SYSTEM_BROWSER_INTENT.test(userText),
    userShellFetchOrigins: ownWords !== undefined && asksForShellFetch(ownWords)
      ? collectPromptOrigins(ownWords)
      : new Set<string>(),
  };
}

export function recordBrowserShellNavigation(
  scope: BrowserShellDetourScope | undefined,
  toolName: string,
  args: Record<string, unknown>,
  result: ToolExecutionResult,
): void {
  if (!scope?.auxiliary || !result.success || result.fromCache || (toolName !== 'Browser' && toolName !== 'browser_action')) return;
  if (args.action !== 'navigate' || typeof args.url !== 'string') return;
  const origin = httpOrigin(args.url);
  if (origin) scope.origins.add(origin);
  const action = result.metadata?.surfaceExecutionActionResultV1 as SurfaceActionResultV1 | undefined;
  const target = action?.successorState?.target;
  const landed = target?.kind === 'browser' && target.origin ? httpOrigin(target.origin) : undefined;
  if (landed) scope.origins.add(landed);
}

function managedArtifactDir(parsed: ParsedShellCommand, cwd: string): string | undefined {
  const userData = app.getPath('userData') || process.cwd();
  const roots = [MANAGED_BROWSER_ARTIFACT_DIR, MANAGED_BROWSER_ARTIFACT_ROOT_DIR];
  const operands = [
    ...parsed.executions.flatMap(({ args }) => args),
    ...parsed.writeTargets.map(({ path: target }) => target),
    ...parsed.segments.flatMap(({ reads }) => reads.map(({ path: target }) => target)),
  ];
  for (const operand of operands) {
    const value = operand.replace(/^--[\w-]+=/, '').replace(/^@/, '');
    if (!value || value.startsWith('-') || value.includes('://')) continue;
    const candidate = value.startsWith('~/')
      ? path.resolve(app.getPath('home'), value.slice(2))
      : path.resolve(cwd, value);
    const dir = roots.find((root) => isPathWithinRoot(candidate, path.join(userData, root)));
    if (dir) return dir;
  }
  return undefined;
}

function opensHttpUrl({ program, args }: ShellExecution): boolean {
  const name = path.basename(program);
  if (name === 'xdg-open') return args.some((arg) => httpOrigin(arg) !== undefined);
  if (name !== 'open') return false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--args') return false;
    if (arg === '--') return args.slice(index + 1).some((operand) => httpOrigin(operand) !== undefined);
    if (httpOrigin(arg)) return true;

    // macOS open accepts URLs through -u/--url and through positional operands.
    const shortOption = /^-[etfFWnRjgh]*([absiou])(.*)$/.exec(arg);
    if (shortOption) {
      const value = shortOption[2] || args[++index];
      if (shortOption[1] === 'u' && value && httpOrigin(value)) return true;
    } else if (arg === '--url') {
      const value = args[++index];
      if (value && httpOrigin(value)) return true;
    } else if (arg.startsWith('--url=') && httpOrigin(arg.slice('--url='.length))) {
      return true;
    } else if (OPEN_VALUE_OPTIONS.has(arg)) {
      index++;
    }
  }
  return false;
}

/**
 * wait_for_user kept a browser window open on this page for the user, who signed in there. No run of the chat
 * (a subagent without browser task scope too) may fetch that page with a shell command: curl does not see the
 * sign-in and would ask the user to approve a command for a page Neo already has open. Other pages of the site,
 * and a curl/wget the user's own words ask for, go to approval as before. The kept page is looked up only for
 * commands that fetch over http.
 */
export async function checkKeptWindowShellFetch(
  toolName: string,
  command: unknown,
  keptPageUrl: () => Promise<string | undefined>,
  userShellFetchOrigins?: ReadonlySet<string>,
): Promise<ToolExecutionResult | undefined> {
  if (!isBashToolName(toolName) || typeof command !== 'string') return undefined;
  const targets = extractHttpEgressTargets(parseShellCommand(command)).map(httpPage);
  if (!targets.some(Boolean)) return undefined;
  const url = await keptPageUrl();
  const page = url ? httpPage(url) : undefined;
  if (!url || !page || !targets.includes(page)) return undefined;
  const origin = httpOrigin(url);
  if (origin && userShellFetchOrigins?.has(origin)) return undefined;
  logger.warn('Browser shell detour refused (kept window)', { origin });
  return {
    success: false,
    error: `Neo's browser window is still open on ${url}, kept for the user, who signed in there. Read that page `
      + 'with browser actions (get_content or get_dom_snapshot); a shell command does not see their sign-in. '
      + 'If you have no browser actions, stop and say in one plain sentence that the page has to be read in Neo\'s browser.',
    metadata: { code: 'BROWSER_SHELL_PAGE_DETOUR' },
  };
}

export function checkBrowserShellDetour(
  scope: BrowserShellDetourScope | undefined,
  toolName: string,
  command: unknown,
  cwd: string,
): ToolExecutionResult | undefined {
  if (!scope || (!scope.auxiliary && !scope.preferManagedOpen) || !isBashToolName(toolName) || typeof command !== 'string') return undefined;

  const parsed = parseShellCommand(command);
  if (scope.preferManagedOpen && parsed.executions.some(opensHttpUrl)) {
    logger.warn('Browser shell detour refused (rule c)', { taskId: scope.taskId });
    return {
      success: false,
      error: 'Open pages for the user in Neo\'s browser: browser_action navigate with engine="managed". The user fills the page there. Only the original user request can explicitly ask for a system browser.',
      metadata: { code: 'BROWSER_SHELL_OPEN_DETOUR' },
    };
  }
  if (!scope.auxiliary) return undefined;

  const origin = extractHttpEgressTargets(parsed).map(httpOrigin).find((target) => target && scope.origins.has(target));
  if (origin) {
    logger.warn('Browser shell detour refused (rule a)', { taskId: scope.taskId, origin });
    return {
      success: false,
      error: 'Use browser_action get_content or screenshot to read the page. Never re-send a form with a shell command. If the user asked to keep the page, call keep_result_page.',
      metadata: { code: 'BROWSER_SHELL_PAGE_DETOUR' },
    };
  }

  const dir = managedArtifactDir(parsed, cwd);
  if (dir) {
    logger.warn('Browser shell detour refused (rule b)', { taskId: scope.taskId, dir });
    return {
      success: false,
      error: 'The browser screenshots are already saved and shown to the user. Use browser_action to work with the page. If the user asked to keep the page, call keep_result_page.',
      metadata: { code: 'BROWSER_SHELL_ARTIFACT_DETOUR' },
    };
  }
  if (parsed.parsingFailed || parsed.uncertain.length > 0) {
    logger.warn('Browser shell detour check could not resolve all operands', { taskId: scope.taskId });
  }
  return undefined;
}
