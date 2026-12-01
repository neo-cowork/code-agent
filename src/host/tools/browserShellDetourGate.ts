import path from 'node:path';
import type { SurfaceActionResultV1 } from '../../shared/contract/surfaceExecution';
import { app } from '../platform';
import { isPathWithinRoot } from '../runtime/workspaceScope';
import { parseShellCommand, type ParsedShellCommand } from '../security/commandParse';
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

export interface BrowserShellDetourScope {
  readonly taskId: string;
  readonly origins: Set<string>;
}

function httpOrigin(value: string): string | undefined {
  const url = URL.parse(value);
  return url?.protocol === 'http:' || url?.protocol === 'https:' ? url.origin : undefined;
}

export function createBrowserShellDetourScope(taskId: string, openingPrompt: string): BrowserShellDetourScope {
  const origins = new Set<string>();
  const urls = /https?:\/\/(?:\[[\da-f:.]+\]|[^\s<>"'`()[\]，。！？；（）【】「」“”])[^\s<>"'`()[\]，。！？；（）【】「」“”]*/gi;
  // A form can be submitted directly to an API. Seed its origin only with browser intent.
  const prompt = openingPrompt.replace(urls, ' ');
  if (BROWSER_TASK_INTENT.test(prompt) || OPEN_FORM_INTENT.test(prompt)) {
    for (const match of openingPrompt.matchAll(urls)) {
      const origin = httpOrigin(match[0].replace(/[.,;!?)]+$/, ''));
      if (origin) origins.add(origin);
    }
  }
  return { taskId, origins };
}

export function recordBrowserShellNavigation(
  scope: BrowserShellDetourScope | undefined,
  toolName: string,
  args: Record<string, unknown>,
  result: ToolExecutionResult,
): void {
  if (!scope || !result.success || result.fromCache || (toolName !== 'Browser' && toolName !== 'browser_action')) return;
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

export function checkBrowserShellDetour(
  scope: BrowserShellDetourScope | undefined,
  toolName: string,
  command: unknown,
  cwd: string,
): ToolExecutionResult | undefined {
  if (!scope || !isBashToolName(toolName) || typeof command !== 'string') return undefined;

  const parsed = parseShellCommand(command);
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
