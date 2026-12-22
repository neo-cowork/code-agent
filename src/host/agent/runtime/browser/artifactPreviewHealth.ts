import { readFile } from 'fs/promises';
import { resolveBrowserProvider } from '../../../services/infra/browserProvider';
import { runBrowserJob } from '../../../runtime/browserHost/client';
import type { PreviewPayload } from '../../../runtime/browserHost/protocol';
import { skippedArtifactPreviewHealth } from '../../../runtime/browserHost/previewSummary';
import { BROWSER_HOST_TIMEOUTS } from '../../../../shared/constants/timeouts';
import { diagnostic } from '../../../runtime/browserHost/protocol';
import { acquireLaunchSlot, type LaunchSlot } from '../../../services/infra/playwrightLaunchSemaphore';
import { ARTIFACT_PREVIEW_HEALTH } from '../../../../shared/constants/previewHealth';
import { formatPreviewHealthMessage } from '../../../../shared/i18n/previewHealth';
import { createLogger } from '../../../services/infra/logger';
import { readPreviewHealthLocale } from './previewHealthLocale';
import type {
  ArtifactPreviewHealthDiagnostics,
  ArtifactPreviewHealthOptions,
} from './artifactPreviewHealthProbe';
import {
  createArtifactPreviewHealthFinding,
  evaluateArtifactPreviewHealthDiagnostics,
  type ArtifactPreviewHealthFinding,
} from './artifactPreviewHealthEvaluator';
import {
  isInAppArtifactPreviewHealthUnavailable,
  runInAppArtifactPreviewHealth,
} from './inAppArtifactPreviewHealth';

const logger = createLogger('ArtifactPreviewHealth', { lane: 'browser' });

export type {
  ArtifactPreviewHealthDiagnostics,
  ArtifactPreviewHealthOptions,
  ArtifactPreviewHealthViewportDiagnostics,
} from './artifactPreviewHealthProbe';
export {
  createArtifactPreviewHealthFinding,
  evaluateArtifactPreviewHealthDiagnostics,
};
export type {
  ArtifactPreviewHealthFinding,
  ArtifactPreviewHealthFindingCode,
} from './artifactPreviewHealthEvaluator';

export interface ArtifactPreviewHealthSummary {
  attempted: boolean;
  skipped?: boolean;
  /** 检查器自身失败（浏览器起不来/页面打不开等），finding 里的 page_error 是合成占位而非页面缺陷。 */
  checkerFailed?: boolean;
  passed: boolean;
  findings: ArtifactPreviewHealthFinding[];
  failures: string[];
  checks: string[];
  diagnostics?: ArtifactPreviewHealthDiagnostics;
  route?: string;
  fallbackReason?: string;
}

function getPreviewHealthLocale(options?: ArtifactPreviewHealthOptions): string | null {
  return options?.locale ?? readPreviewHealthLocale();
}

export async function runSelfStartedArtifactPreviewHealth(
  filePath: string,
  options: ArtifactPreviewHealthOptions = {},
  run: (payload: PreviewPayload) => Promise<ArtifactPreviewHealthSummary> = payload =>
    runBrowserJob('artifactPreviewHealth', payload, {
      deadline: Date.now() + BROWSER_HOST_TIMEOUTS.job + payload.timeoutMs,
    }),
): Promise<ArtifactPreviewHealthSummary> {
  const timeoutMs = options.timeoutMs ?? ARTIFACT_PREVIEW_HEALTH.TIMEOUT_MS;
  const viewports = options.viewports?.length ? options.viewports : ARTIFACT_PREVIEW_HEALTH.VIEWPORTS;
  const mainElementSelectors = options.mainElementSelectors ?? ARTIFACT_PREVIEW_HEALTH.MAIN_ELEMENT_SELECTORS;
  const locale = getPreviewHealthLocale(options);
  const resolution = resolveBrowserProvider();
  if (resolution.provider === 'system-chrome-cdp' && (resolution.missingExecutable || !resolution.systemExecutable)) {
    return skippedArtifactPreviewHealth('System Chrome executable is missing.', locale);
  }

  let launchSlot: LaunchSlot | undefined;
  try {
    launchSlot = await acquireLaunchSlot();
    return await run({ filePath, timeoutMs, viewports, mainElementSelectors, locale, resolution });
  } catch (error) {
    logger.warn('Self-started preview failed', { reason: diagnostic(error) });
    const message = formatPreviewHealthMessage('unableToRun', { reason: 'Browser unavailable.' }, locale);
    return {
      attempted: true,
      checkerFailed: true,
      passed: false,
      findings: [createArtifactPreviewHealthFinding('page_error', message)],
      failures: [message],
      checks: [],
      route: ARTIFACT_PREVIEW_HEALTH.ROUTES.SELF_STARTED_CHROME,
    };
  } finally {
    launchSlot?.release();
  }
}

export async function runArtifactPreviewHealth(
  filePath: string,
  options: ArtifactPreviewHealthOptions = {},
): Promise<ArtifactPreviewHealthSummary> {
  const locale = getPreviewHealthLocale(options);
  let summary: ArtifactPreviewHealthSummary;
  try {
    summary = await runInAppArtifactPreviewHealth(filePath, {
      ...options,
      locale,
    });
  } catch (error) {
    const reason = isInAppArtifactPreviewHealthUnavailable(error)
      ? error.message
      : formatPreviewHealthMessage('inAppUnavailable', {
          reason: error instanceof Error ? error.message : String(error),
        }, locale);
    logger.warn('Artifact preview health falling back to self-started Chrome', {
      route: ARTIFACT_PREVIEW_HEALTH.ROUTES.SELF_STARTED_CHROME,
      reason: isInAppArtifactPreviewHealthUnavailable(error) ? error.reasonCode : 'in_app_runner_error',
    });
    const fallback = await runSelfStartedArtifactPreviewHealth(filePath, options);
    summary = {
      ...fallback,
      checks: [
        formatPreviewHealthMessage('routeFallback', { reason }, locale),
        ...(isInAppArtifactPreviewHealthUnavailable(error) ? error.checks : []),
        ...fallback.checks,
      ],
      route: ARTIFACT_PREVIEW_HEALTH.ROUTES.SELF_STARTED_CHROME,
      fallbackReason: reason,
    };
  }
  return appendHtmlTruncationFinding(filePath, summary);
}

/** 只报截断：有 <html>/<body> 开标签但缺配对闭标签；两种标签都没有的片段不报。 */
const HTML_CONTAINER_TAG_PATTERNS = {
  html: { open: /<html(?:\s[^>]*)?>/i, close: /<\/html\s*>/i },
  body: { open: /<body(?:\s[^>]*)?>/i, close: /<\/body\s*>/i },
} as const;

async function detectUnclosedHtmlContainerTag(filePath: string): Promise<'html' | 'body' | null> {
  let content: string;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (error) {
    // 静态截断检查读不了文件 = 检查器问题而非产物缺陷：warn 带可区分原因后放行。
    logger.warn('Artifact preview health could not read the deliverable for the truncation check; check skipped (fail-open)', {
      filePath,
      reason: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  if (HTML_CONTAINER_TAG_PATTERNS.html.open.test(content) && !HTML_CONTAINER_TAG_PATTERNS.html.close.test(content)) {
    return 'html';
  }
  if (HTML_CONTAINER_TAG_PATTERNS.body.open.test(content) && !HTML_CONTAINER_TAG_PATTERNS.body.close.test(content)) {
    return 'body';
  }
  return null;
}

async function appendHtmlTruncationFinding(
  filePath: string,
  summary: ArtifactPreviewHealthSummary,
): Promise<ArtifactPreviewHealthSummary> {
  // 只有浏览器检查真跑过才叠加静态判定：skipped（无浏览器）/checkerFailed
  // （检查器自崩）时页面证据缺失，静态结论不独立出场。
  if (summary.skipped || summary.checkerFailed) return summary;
  const unclosedTag = await detectUnclosedHtmlContainerTag(filePath);
  if (!unclosedTag) return summary;
  const message = `Preview HTML document is truncated: <${unclosedTag}> is opened but never closed.`;
  const finding = createArtifactPreviewHealthFinding('html_incomplete', message, undefined, { unclosedTag });
  return {
    ...summary,
    passed: false,
    findings: [...summary.findings, finding],
    failures: [...summary.failures, message],
  };
}
