import { GAME_VALIDATION_TIMEOUTS } from '../../../../shared/constants/game';
import { runBrowserJob } from '../../../runtime/browserHost/client';
import { smokeHostFailure } from '../../../runtime/browserHost/smokeHostFailure';
import { resolveBrowserProvider } from '../../../services/infra/browserProvider';
import type { BrowserVisualSmokeSummary, BrowserVisualSmokeOptions, BrowserInteractionStep, BrowserInteractionStepResult } from './types';
import { runComputerUseVisualFallback } from './computerUseVisualFallback';

export { isPrimaryGameCanvasUndersizedForViewport, hasGameCanvasAspectRatioMismatch } from './canvasLayout';

export const DEFAULT_BROWSER_VISUAL_SMOKE_TIMEOUT_MS = GAME_VALIDATION_TIMEOUTS.BROWSER_VISUAL_SMOKE_MS;

function normalizeVisualSmokeOptions(
  optionsOrTimeout: number | BrowserVisualSmokeOptions | undefined,
): { timeoutMs: number; interactions: BrowserInteractionStep[]; allowComputerUseFallback: boolean } {
  if (typeof optionsOrTimeout === 'number') {
    return { timeoutMs: optionsOrTimeout, interactions: [], allowComputerUseFallback: true };
  }
  if (!optionsOrTimeout) {
    return { timeoutMs: DEFAULT_BROWSER_VISUAL_SMOKE_TIMEOUT_MS, interactions: [], allowComputerUseFallback: true };
  }
  return {
    timeoutMs: optionsOrTimeout.timeoutMs ?? DEFAULT_BROWSER_VISUAL_SMOKE_TIMEOUT_MS,
    interactions: optionsOrTimeout.interactions ?? [],
    allowComputerUseFallback: optionsOrTimeout.allowComputerUseFallback !== false,
  };
}

function skippedVisualSmoke(reason: string): BrowserVisualSmokeSummary {
  return {
    attempted: false,
    skipped: true,
    passed: true,
    failures: [],
    checks: [`browser visual smoke skipped: ${reason}`],
  };
}

export function cloneBrowserVisualSmoke(summary: BrowserVisualSmokeSummary): BrowserVisualSmokeSummary {
  return {
    attempted: summary.attempted,
    skipped: summary.skipped,
    passed: summary.passed,
    failures: [...summary.failures],
    checks: [...summary.checks],
    diagnostics: summary.diagnostics
      ? {
          ...summary.diagnostics,
          consoleErrors: summary.diagnostics.consoleErrors ? [...summary.diagnostics.consoleErrors] : undefined,
          pageErrors: summary.diagnostics.pageErrors ? [...summary.diagnostics.pageErrors] : undefined,
          computerUseFallback: summary.diagnostics.computerUseFallback
            ? { ...summary.diagnostics.computerUseFallback }
            : undefined,
          viewports: summary.diagnostics.viewports
            ? summary.diagnostics.viewports.map((viewport) => ({ ...viewport }))
            : undefined,
          interactions: summary.diagnostics.interactions
            ? summary.diagnostics.interactions.map((step) => ({
                ...step,
                action: { ...step.action } as BrowserInteractionStepResult['action'],
                failures: [...step.failures],
                checks: [...step.checks],
              }))
            : undefined,
        }
      : undefined,
  };
}

export async function runBrowserVisualSmoke(
  filePath: string,
  timeoutMs: number,
): Promise<BrowserVisualSmokeSummary>;
export async function runBrowserVisualSmoke(
  filePath: string,
  options: BrowserVisualSmokeOptions,
): Promise<BrowserVisualSmokeSummary>;
export async function runBrowserVisualSmoke(
  filePath: string,
  optionsOrTimeout: number | BrowserVisualSmokeOptions = DEFAULT_BROWSER_VISUAL_SMOKE_TIMEOUT_MS,
): Promise<BrowserVisualSmokeSummary> {
  const { timeoutMs, interactions, allowComputerUseFallback } = normalizeVisualSmokeOptions(optionsOrTimeout);
  const resolution = resolveBrowserProvider();
  const unavailable = (reason: string) => allowComputerUseFallback
    ? runComputerUseVisualFallback(filePath, reason, interactions)
    : skippedVisualSmoke(`${reason} Computer Use fallback disabled for this validation.`);
  if (resolution.provider === 'system-chrome-cdp' && (resolution.missingExecutable || !resolution.systemExecutable)) {
    return unavailable(resolution.recommendedAction || 'System Chrome executable is missing.');
  }
  try {
    return await runBrowserJob('visualSmoke', { filePath, timeoutMs, interactions });
  } catch (error) {
    if (error instanceof Error && ['browser-unavailable', 'browser-load-failed'].includes(error.message)) {
      return unavailable(typeof error.cause === 'string' && error.cause ? error.cause : 'Playwright package unavailable.');
    }
    return smokeHostFailure('browser visual', error);
  }
}
