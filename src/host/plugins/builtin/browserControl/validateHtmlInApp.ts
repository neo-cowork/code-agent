// ============================================================================
// validate_html_in_app
// ----------------------------------------------------------------------------
// LLM 工具壳：调用 inAppValidationService 驱动 renderer panel 跑一段交互脚本。
// ============================================================================

import { constants as fsConstants, lstatSync, realpathSync } from 'node:fs';
import { mkdtemp, open, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import type {
  BrowserInteractionStep,
  BrowserInteractionStepResult,
} from '../../../../shared/contract/browserInteraction';
import { resolveHtmlValidationPath } from '../../../permissions/folderGrant';
import { IN_APP_VALIDATION_UNAVAILABLE, runInAppValidation } from '../../../services/inAppValidationService';
import { runBrowserVisualSmoke } from '../../../agent/runtime/browser/visualSmoke';
import { validateHtmlInAppSchema as schema } from './validateHtmlInApp.schema';

const VALID_ACTION_TYPES = new Set([
  'click',
  'click-selector',
  'hover',
  'type',
  'press',
  'wait',
]);

// Track the most recent validation fingerprint per run to stop redundant identical re-runs
// when the HTML file on disk has not changed since the previous validation attempt.
const lastValidationByRun = new Map<string, { fingerprint: string; summary: string }>();
// Cap repeated passing validations against the exact same unchanged file within one run
// (e.g., models splitting checks into 15 separate single-step calls and burning the turn budget).
const MAX_PASSING_VALIDATIONS_PER_UNCHANGED_FILE = 3;
const unchangedFilePassCountByRun = new Map<string, { fileKey: string; count: number; lastSummary: string }>();
// Track repeated identical invalid-arg calls per run so malformed payloads cannot spin in a loop.
const invalidArgsCountByRun = new Map<string, Map<string, number>>();
const MAX_TRACKED_INVALID_FINGERPRINTS_PER_RUN = 32;

function recordUnchangedFilePass(runKey: string | undefined, fileKey: string | undefined, summary: string): void {
  if (!runKey || !fileKey) return;
  const prev = unchangedFilePassCountByRun.get(runKey);
  if (prev?.fileKey === fileKey) {
    unchangedFilePassCountByRun.set(runKey, { fileKey, count: prev.count + 1, lastSummary: summary });
    return;
  }
  if (unchangedFilePassCountByRun.size >= 128) {
    const oldest = unchangedFilePassCountByRun.keys().next().value;
    if (oldest !== undefined) unchangedFilePassCountByRun.delete(oldest);
  }
  unchangedFilePassCountByRun.set(runKey, { fileKey, count: 1, lastSummary: summary });
}

function validationRunKey(ctx: ToolContext): string | undefined {
  const session = ctx.sessionId || '';
  const run = ctx.runId || '';
  return session || run ? `${session}::${run}` : undefined;
}

function stableJsonForFingerprint(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJsonForFingerprint(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableJsonForFingerprint(v)}`);
  return `{${entries.join(',')}}`;
}

function rejectInvalidArgs(
  runKey: string | undefined,
  args: Record<string, unknown>,
  error: string,
): ToolResult<string> {
  if (runKey) {
    let bucket = invalidArgsCountByRun.get(runKey);
    if (!bucket) {
      bucket = new Map<string, number>();
      invalidArgsCountByRun.set(runKey, bucket);
    }
    const fingerprint = stableJsonForFingerprint({
      hasInlineHtml: typeof args.html === 'string' && args.html.length > 0,
      inlineHtmlLength: typeof args.html === 'string' ? args.html.length : 0,
      htmlPath: args.htmlPath,
      steps: args.steps,
      timeoutMs: args.timeoutMs,
    });
    const nextCount = (bucket.get(fingerprint) ?? 0) + 1;
    if (!bucket.has(fingerprint) && bucket.size >= MAX_TRACKED_INVALID_FINGERPRINTS_PER_RUN) {
      const oldestKey = bucket.keys().next().value;
      if (oldestKey !== undefined) bucket.delete(oldestKey);
    }
    bucket.set(fingerprint, nextCount);
    if (nextCount >= 2) {
      return {
        ok: false,
        error:
          `Duplicate invalid validate_html_in_app arguments skipped (attempt ${nextCount}): ${error}. ` +
          `Provide a complete action object before retrying, e.g. {"action":{"type":"click-selector","selector":"#start"}} or {"action":{"type":"wait","ms":200}}.`,
        code: 'DUPLICATE_INVALID_ARGS',
      };
    }
  }
  return { ok: false, error, code: 'INVALID_ARGS' };
}

function isStringArrayField(v: unknown): v is BrowserInteractionStep[] {
  return Array.isArray(v);
}

function validateSteps(input: unknown): { ok: true; steps: BrowserInteractionStep[] } | { ok: false; error: string } {
  if (!isStringArrayField(input)) return { ok: false, error: 'steps must be an array' };
  if (input.length === 0) return { ok: false, error: 'steps must not be empty' };
  for (let i = 0; i < input.length; i += 1) {
    const step = input[i] as { action?: Record<string, unknown> };
    if (!step || typeof step !== 'object') return { ok: false, error: `steps[${i}] must be an object` };
    if (!step.action || typeof step.action !== 'object' || Array.isArray(step.action)) {
      return { ok: false, error: `steps[${i}].action is required` };
    }
    const actionType = typeof step.action.type === 'string' ? step.action.type : '';
    if (!actionType || !VALID_ACTION_TYPES.has(actionType)) {
      return { ok: false, error: `steps[${i}].action.type must be one of: ${[...VALID_ACTION_TYPES].join(', ')}` };
    }
    if (actionType === 'click' || actionType === 'hover') {
      if (
        typeof step.action.x !== 'number' || !Number.isFinite(step.action.x)
        || typeof step.action.y !== 'number' || !Number.isFinite(step.action.y)
      ) {
        return { ok: false, error: `steps[${i}].action (${actionType}) requires finite numeric x and y` };
      }
    } else if (actionType === 'click-selector') {
      if (typeof step.action.selector !== 'string' || !step.action.selector.trim()) {
        return { ok: false, error: `steps[${i}].action (click-selector) requires a non-empty selector string` };
      }
    } else if (actionType === 'type') {
      if (typeof step.action.text !== 'string') {
        return { ok: false, error: `steps[${i}].action (type) requires a text string` };
      }
    } else if (actionType === 'press') {
      if (typeof step.action.key !== 'string' || !step.action.key.trim()) {
        return { ok: false, error: `steps[${i}].action (press) requires a non-empty key string` };
      }
    } else if (actionType === 'wait') {
      if (typeof step.action.ms !== 'number' || !Number.isFinite(step.action.ms) || step.action.ms < 0) {
        return { ok: false, error: `steps[${i}].action (wait) requires a non-negative finite ms number` };
      }
    }
  }
  return { ok: true, steps: input };
}

function formatResults(results: BrowserInteractionStepResult[], route = 'in-app'): string {
  const passedCount = results.filter((r) => r.passed).length;
  const totalCount = results.length;
  const heading =
    passedCount === totalCount
      ? `${route} validation passed: ${passedCount}/${totalCount} steps`
      : `${route} validation failed: ${passedCount}/${totalCount} steps passed`;

  const lines = results.map((r) => {
    const marker = r.passed ? '✓' : '✗';
    const labelOrAction = r.label || r.action.type;
    const checks = r.checks.join('; ');
    const failures = r.failures.join('; ');
    const tail = r.passed ? checks : failures || checks;
    return `- [${marker}] ${labelOrAction} (${r.durationMs}ms): ${tail || '(no details)'}`;
  });

  return `${heading}\n${lines.join('\n')}`;
}

export async function executeValidateHtmlInApp(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  const inlineHtml = typeof args.html === 'string' ? args.html : undefined;
  const rawHtmlPath = typeof args.htmlPath === 'string' ? args.htmlPath.trim() : undefined;
  const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined;
  const runKey = validationRunKey(ctx);

  if (!inlineHtml && !rawHtmlPath) {
    return rejectInvalidArgs(runKey, args, 'either "html" or "htmlPath" is required');
  }
  if (inlineHtml && rawHtmlPath) {
    return rejectInvalidArgs(runKey, args, 'pass only one of "html" or "htmlPath", not both');
  }

  const stepsValidation = validateSteps(args.steps);
  if (!stepsValidation.ok) {
    return rejectInvalidArgs(runKey, args, stepsValidation.error);
  }

  const workspaceRoot = ctx.workspaceScope?.primaryRoot ?? ctx.workspace ?? ctx.workingDir;
  const baseCwd = ctx.workingDir ?? ctx.workspace ?? process.cwd();
  let authorizedCanonicalPath: string | undefined;
  let canonicalArgs: Record<string, unknown> = args;

  if (rawHtmlPath) {
    const initialResolution = resolveHtmlValidationPath(rawHtmlPath, baseCwd, workspaceRoot);
    if (
      (workspaceRoot && !initialResolution.inWorkspace && initialResolution.reason !== 'not_found')
      || initialResolution.reason === 'sensitive_path'
    ) {
      return {
        ok: false,
        error: `permission denied: htmlPath "${rawHtmlPath}" is outside the current workspace or blocked by symlink/credential policy`,
        code: 'PERMISSION_DENIED',
      };
    }
    if (initialResolution.canonicalPath) {
      authorizedCanonicalPath = initialResolution.canonicalPath;
      canonicalArgs = { ...args, htmlPath: authorizedCanonicalPath };
    } else if (initialResolution.candidatePath) {
      canonicalArgs = { ...args, htmlPath: initialResolution.candidatePath };
    }
  }

  // Stop no-progress identical repeat calls or excessive passing re-checks on an unchanged file
  // before requesting approval again.
  let validationFingerprint: string | undefined;
  let unchangedFileKey: string | undefined;
  if (runKey && authorizedCanonicalPath) {
    try {
      const info = await stat(authorizedCanonicalPath);
      const mtimeMs = Math.trunc(info.mtimeMs);
      unchangedFileKey = `${authorizedCanonicalPath}::${mtimeMs}::${info.size}`;
      validationFingerprint = JSON.stringify({
        htmlPath: authorizedCanonicalPath,
        mtimeMs,
        size: info.size,
        steps: stepsValidation.steps,
      });
      const prev = lastValidationByRun.get(runKey);
      if (prev?.fingerprint === validationFingerprint) {
        return {
          ok: false,
          error:
            `Duplicate validation skipped: "${path.basename(authorizedCanonicalPath)}" has not been modified since the exact same validation just ran. ` +
            `Previous result: ${prev.summary}. Fix the HTML file before re-validating, or proceed to deliver if validation already passed.`,
          code: 'DUPLICATE_VALIDATION',
        };
      }
      const prevPass = unchangedFilePassCountByRun.get(runKey);
      if (
        prevPass?.fileKey === unchangedFileKey
        && prevPass.count >= MAX_PASSING_VALIDATIONS_PER_UNCHANGED_FILE
      ) {
        return {
          ok: false,
          error:
            `Validation budget reached for unchanged file "${path.basename(authorizedCanonicalPath)}": it already passed ${prevPass.count} validation runs (${prevPass.lastSummary}) with no edits on disk. ` +
            `Stop repeating single-step checks and deliver the verified file now, or edit the file before re-validating.`,
          code: 'VALIDATION_BUDGET_REACHED',
        };
      }
    } catch {
      // Missing/unreadable path is handled after permission check as before.
    }
  }

  const permit = await canUseTool(schema.name, canonicalArgs);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: schema.name });

  let html: string;
  if (inlineHtml) {
    html = inlineHtml;
  } else {
    if (!authorizedCanonicalPath) {
      return {
        ok: false,
        error: `failed to read htmlPath "${rawHtmlPath}": file not found`,
        code: 'DOMAIN_ERROR',
      };
    }
    const recheckedRaw = resolveHtmlValidationPath(rawHtmlPath, baseCwd, workspaceRoot);
    const recheckedCanonical = resolveHtmlValidationPath(authorizedCanonicalPath, baseCwd, workspaceRoot);
    if (
      recheckedRaw.canonicalPath !== authorizedCanonicalPath
      || recheckedCanonical.canonicalPath !== authorizedCanonicalPath
      || (workspaceRoot && (!recheckedRaw.inWorkspace || !recheckedCanonical.inWorkspace))
      || recheckedRaw.reason === 'sensitive_path'
      || recheckedCanonical.reason === 'sensitive_path'
    ) {
      return {
        ok: false,
        error: `permission denied: htmlPath "${rawHtmlPath}" changed or escaped workspace after authorization`,
        code: 'PERMISSION_DENIED',
      };
    }
    try {
      const targetLstat = lstatSync(authorizedCanonicalPath);
      if (targetLstat.isSymbolicLink() || !targetLstat.isFile()) {
        return {
          ok: false,
          error: `permission denied: htmlPath "${rawHtmlPath}" is not a regular non-symlink file`,
          code: 'PERMISSION_DENIED',
        };
      }
      const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
      const handle = await open(authorizedCanonicalPath, openFlags);
      try {
        html = await handle.readFile('utf8');
      } finally {
        await handle.close();
      }
    } catch (error) {
      const errCode = (error as NodeJS.ErrnoException | undefined)?.code;
      if (errCode === 'ELOOP' || errCode === 'EMLINK') {
        return {
          ok: false,
          error: `permission denied: symlink detected when opening "${rawHtmlPath}"`,
          code: 'PERMISSION_DENIED',
        };
      }
      return {
        ok: false,
        error: `failed to read htmlPath "${authorizedCanonicalPath}": ${error instanceof Error ? error.message : String(error)}`,
        code: 'DOMAIN_ERROR',
      };
    }
  }

  try {
    onProgress?.({ stage: 'running', detail: `driving panel · ${stepsValidation.steps.length} step(s)` });
    const results = await runInAppValidation(html, stepsValidation.steps, timeoutMs);
    onProgress?.({ stage: 'completing', percent: 100 });
    const passedAll = results.every((r) => r.passed);
    const output = formatResults(results);
    if (runKey && validationFingerprint) {
      const summary = output.split('\n')[0] ?? '';
      lastValidationByRun.set(runKey, { fingerprint: validationFingerprint, summary });
      if (passedAll) recordUnchangedFilePass(runKey, unchangedFileKey, summary);
    }
    const passedSteps = results.filter((r) => r.passed).length;
    return {
      ok: true,
      output,
      meta: {
        passedAll,
        passedSteps,
        totalSteps: results.length,
      },
      ...(passedAll ? {} : { warnings: results.filter((r) => !r.passed).flatMap((r) => r.failures) }),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 环境不具备和「验证跑了但没过」是两回事：给个专门的码，模型看到后可以直接说明
    // 并继续答，不必反复重试一个这台机器上永远起不来的面板。
    if (message === IN_APP_VALIDATION_UNAVAILABLE) {
      if (authorizedCanonicalPath) {
        try {
          const verifiedNow = realpathSync(authorizedCanonicalPath);
          const lstatNow = lstatSync(authorizedCanonicalPath);
          if (verifiedNow !== authorizedCanonicalPath || lstatNow.isSymbolicLink() || !lstatNow.isFile()) {
            return {
              ok: false,
              error: `permission denied: htmlPath "${rawHtmlPath}" changed or became a symlink before headless validation`,
              code: 'PERMISSION_DENIED',
            };
          }
        } catch {
          return {
            ok: false,
            error: `permission denied: htmlPath "${rawHtmlPath}" is no longer verifiable before headless validation`,
            code: 'PERMISSION_DENIED',
          };
        }
      }
      const headlessResult = await runHeadlessValidation(html, authorizedCanonicalPath, stepsValidation.steps, timeoutMs, onProgress);
      if (runKey && validationFingerprint && headlessResult.ok) {
        const summary = headlessResult.output.split('\n')[0] ?? '';
        lastValidationByRun.set(runKey, {
          fingerprint: validationFingerprint,
          summary,
        });
        if (headlessResult.meta?.passedAll === true) {
          recordUnchangedFilePass(runKey, unchangedFileKey, summary);
        }
      }
      return headlessResult;
    }
    return { ok: false, error: `in-app validation failed: ${message}`, code: 'DOMAIN_ERROR' };
  }
}

/**
 * 没有界面（命令行、无人值守、评测）时，用主进程的无头浏览器跑同一套步骤
 * （visualSmoke 的执行器，每个视口重新打开页面后按步执行）。连浏览器都起不来
 * 才回 PANEL_UNAVAILABLE——否则 Write 交付网页后要求的自查在无头场景永远走不通。
 */
async function runHeadlessValidation(
  html: string,
  htmlPath: string | undefined,
  steps: BrowserInteractionStep[],
  timeoutMs: number | undefined,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  let tempDir: string | null = null;
  try {
    let filePath = htmlPath;
    if (!filePath) {
      tempDir = await mkdtemp(path.join(tmpdir(), 'neo-validate-html-'));
      filePath = path.join(tempDir, 'index.html');
      await writeFile(filePath, html, 'utf8');
    }
    onProgress?.({ stage: 'running', detail: `headless browser · ${steps.length} step(s)` });
    const summary = await runBrowserVisualSmoke(filePath, {
      interactions: steps,
      ...(timeoutMs ? { timeoutMs } : {}),
      allowComputerUseFallback: false,
    });
    const results = summary.diagnostics?.interactions ?? [];
    if (!summary.attempted || results.length === 0) {
      return { ok: false, error: IN_APP_VALIDATION_UNAVAILABLE, code: 'PANEL_UNAVAILABLE' };
    }
    onProgress?.({ stage: 'completing', percent: 100 });
    const pageErrors = [...(summary.diagnostics?.pageErrors ?? []), ...(summary.diagnostics?.consoleErrors ?? [])];
    const passedAll = results.every((r) => r.passed) && pageErrors.length === 0;
    const errorLine = pageErrors.length > 0 ? `\npage errors: ${pageErrors.slice(0, 3).join(' | ')}` : '';
    const passedSteps = results.filter((r) => r.passed).length;
    return {
      ok: true,
      output: formatResults(results, 'headless browser') + errorLine,
      meta: {
        passedAll,
        passedSteps,
        totalSteps: results.length,
      },
      ...(passedAll ? {} : { warnings: [...results.filter((r) => !r.passed).flatMap((r) => r.failures), ...pageErrors] }),
    };
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

class ValidateHtmlInAppHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  async execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeValidateHtmlInApp(args, ctx, canUseTool, onProgress);
  }
}

export const validateHtmlInAppModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new ValidateHtmlInAppHandler();
  },
};
