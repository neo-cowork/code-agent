// ============================================================================
// validate_html_in_app
// ----------------------------------------------------------------------------
// LLM 工具壳：调用 inAppValidationService 驱动 renderer panel 跑一段交互脚本。
// ============================================================================

import { mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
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

function validationRunKey(ctx: ToolContext): string | undefined {
  const session = ctx.sessionId || '';
  const run = ctx.runId || '';
  return session || run ? `${session}::${run}` : undefined;
}

export function resetValidateHtmlLoopGuardForTests(): void {
  lastValidationByRun.clear();
}

function isStringArrayField(v: unknown): v is BrowserInteractionStep[] {
  return Array.isArray(v);
}

function validateSteps(input: unknown): { ok: true; steps: BrowserInteractionStep[] } | { ok: false; error: string } {
  if (!isStringArrayField(input)) return { ok: false, error: 'steps must be an array' };
  if (input.length === 0) return { ok: false, error: 'steps must not be empty' };
  for (let i = 0; i < input.length; i += 1) {
    const step = input[i] as { action?: { type?: string } };
    if (!step || typeof step !== 'object') return { ok: false, error: `steps[${i}] must be an object` };
    if (!step.action || typeof step.action !== 'object') return { ok: false, error: `steps[${i}].action is required` };
    if (!step.action.type || !VALID_ACTION_TYPES.has(step.action.type)) {
      return { ok: false, error: `steps[${i}].action.type must be one of: ${[...VALID_ACTION_TYPES].join(', ')}` };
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
  const htmlPath = typeof args.htmlPath === 'string' ? args.htmlPath : undefined;
  const timeoutMs = typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined;

  if (!inlineHtml && !htmlPath) {
    return { ok: false, error: 'either "html" or "htmlPath" is required', code: 'INVALID_ARGS' };
  }
  if (inlineHtml && htmlPath) {
    return { ok: false, error: 'pass only one of "html" or "htmlPath", not both', code: 'INVALID_ARGS' };
  }

  const stepsValidation = validateSteps(args.steps);
  if (!stepsValidation.ok) {
    return { ok: false, error: stepsValidation.error, code: 'INVALID_ARGS' };
  }

  // Stop no-progress identical repeat calls before requesting approval again.
  const runKey = validationRunKey(ctx);
  let validationFingerprint: string | undefined;
  if (runKey && htmlPath) {
    try {
      const info = await stat(htmlPath);
      validationFingerprint = JSON.stringify({
        htmlPath: path.resolve(htmlPath),
        mtimeMs: Math.trunc(info.mtimeMs),
        size: info.size,
        steps: stepsValidation.steps,
      });
      const prev = lastValidationByRun.get(runKey);
      if (prev?.fingerprint === validationFingerprint) {
        return {
          ok: false,
          error:
            `Duplicate validation skipped: "${path.basename(htmlPath)}" has not been modified since the exact same validation just ran. ` +
            `Previous result: ${prev.summary}. Fix the HTML file before re-validating, or proceed to deliver if validation already passed.`,
          code: 'DUPLICATE_VALIDATION',
        };
      }
    } catch {
      // Missing/unreadable path is handled after permission check as before.
    }
  }

  const permit = await canUseTool(schema.name, args);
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
    try {
      html = await readFile(htmlPath as string, 'utf8');
    } catch (error) {
      return {
        ok: false,
        error: `failed to read htmlPath "${htmlPath}": ${error instanceof Error ? error.message : String(error)}`,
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
      lastValidationByRun.set(runKey, { fingerprint: validationFingerprint, summary: output.split('\n')[0] ?? '' });
    }
    return {
      ok: true,
      output,
      ...(passedAll ? {} : { warnings: results.filter((r) => !r.passed).flatMap((r) => r.failures) }),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // 环境不具备和「验证跑了但没过」是两回事：给个专门的码，模型看到后可以直接说明
    // 并继续答，不必反复重试一个这台机器上永远起不来的面板。
    if (message === IN_APP_VALIDATION_UNAVAILABLE) {
      const headlessResult = await runHeadlessValidation(html, htmlPath, stepsValidation.steps, timeoutMs, onProgress);
      if (runKey && validationFingerprint && headlessResult.ok) {
        lastValidationByRun.set(runKey, {
          fingerprint: validationFingerprint,
          summary: headlessResult.output.split('\n')[0] ?? '',
        });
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
    return {
      ok: true,
      output: formatResults(results, 'headless browser') + errorLine,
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
