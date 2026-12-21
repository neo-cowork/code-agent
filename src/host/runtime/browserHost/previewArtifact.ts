import { spawn, type ChildProcess } from 'child_process';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import {
  buildSystemChromeCdpArgs,
  findAvailablePort,
  resolveCdpEndpointUrl,
} from '../../services/infra/browserProvider';
import { ARTIFACT_PREVIEW_HEALTH } from '../../../shared/constants/previewHealth';
import { formatPreviewHealthMessage } from '../../../shared/i18n/previewHealth';
import { waitForCdpEndpoint, stopChromeProcess } from '../../agent/runtime/browser/chromeProcess';
import {
  artifactFileUrl,
  collectArtifactPreviewHealthDiagnosticsFromPage,
  normalizeArtifactPreviewHealthDiagnostics,
} from '../../agent/runtime/browser/artifactPreviewHealthProbe';
import { evaluateArtifactPreviewHealthDiagnostics } from '../../agent/runtime/browser/artifactPreviewHealthEvaluator';
import type { ArtifactPreviewHealthSummary } from '../../agent/runtime/browser/artifactPreviewHealth';
import { loadPlaywrightChromium } from '../../agent/runtime/browser/playwrightRuntime';
import type { PlaywrightLoadOptions } from '../playwrightRuntime';
import type { PreviewPayload } from './protocol';
import { skippedArtifactPreviewHealth } from './previewSummary';

export async function previewArtifact(
  { filePath, timeoutMs, viewports, mainElementSelectors, locale, resolution }: PreviewPayload,
  options: PlaywrightLoadOptions = {},
  signal?: AbortSignal,
): Promise<ArtifactPreviewHealthSummary> {
  const initialViewport = viewports[0] ?? ARTIFACT_PREVIEW_HEALTH.VIEWPORTS[0];
  const checks: string[] = [];
  let browser: import('playwright').Browser | null = null;
  let chromeProcess: ChildProcess | null = null;
  let profileDir: string | null = null;
  const cancel = () => {
    void browser?.close().catch(() => undefined);
    void stopChromeProcess(chromeProcess).catch(() => undefined);
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const playwright = await loadPlaywrightChromium(options);
    signal?.throwIfAborted();
    if (!playwright.ok || !playwright.chromium) {
      const reason = playwright.error && !/[\\/\r\n]/.test(playwright.error)
        ? playwright.error : 'Playwright package unavailable.';
      return skippedArtifactPreviewHealth(reason, locale);
    }

    const { chromium } = playwright;
    const startedAt = Date.now();
    const remaining = () => Math.max(1200, timeoutMs - (Date.now() - startedAt));
    let page: import('playwright').Page | null = null;

    const cleanupSystemChromeAttempt = async () => {
      await browser?.close().catch(() => undefined);
      browser = null;
      await stopChromeProcess(chromeProcess).catch(() => undefined);
      chromeProcess = null;
      if (profileDir) {
        await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
        profileDir = null;
      }
    };

    const launchSystemChromePage = async () => {
      const port = await findAvailablePort();
      const healthProfileDir = await mkdtemp(path.join(tmpdir(), 'code-agent-artifact-preview-health-'));
      profileDir = healthProfileDir;
      const executable = resolution.systemExecutable;
      if (resolution.missingExecutable || !executable) {
        throw new Error(resolution.recommendedAction || 'System Chrome executable is missing.');
      }
      const chromeArgs = [
        ...buildSystemChromeCdpArgs({
          cdpPort: port,
          profileDir: healthProfileDir,
          headless: true,
          viewport: { width: initialViewport.width, height: initialViewport.height },
          mockKeychain: true,
        }),
        // Chrome exits on pipe EOF even if the host is killed before finally runs.
        ...(process.platform === 'win32' ? [] : ['--remote-debugging-pipe']),
        artifactFileUrl(filePath),
      ];

      signal?.throwIfAborted();
      const spawnedChrome = spawn(executable, chromeArgs, {
        stdio: process.platform === 'win32' ? 'ignore' : ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      });
      chromeProcess = spawnedChrome;
      await waitForCdpEndpoint(
        port,
        spawnedChrome,
        Math.min(remaining(), ARTIFACT_PREVIEW_HEALTH.CDP_CONNECT_TIMEOUT_MS),
      );
      browser = await chromium.connectOverCDP(await resolveCdpEndpointUrl(port));
      const context = browser.contexts()[0] || await browser.newContext({
        viewport: { width: initialViewport.width, height: initialViewport.height },
      });
      page = context.pages()[0] || await context.newPage();
    };

    if (resolution.provider === 'system-chrome-cdp') {
      await launchSystemChromePage();
    } else {
      try {
        browser = await chromium.launch({ headless: true });
        signal?.throwIfAborted();
        const context = await browser.newContext({
          viewport: { width: initialViewport.width, height: initialViewport.height },
        });
        page = await context.newPage();
      } catch (error) {
        await browser?.close().catch(() => undefined);
        browser = null;
        signal?.throwIfAborted();
        if (resolution.provider === 'playwright-bundled') {
          try {
            await launchSystemChromePage();
            checks.push('artifact preview health fell back to system Chrome CDP because Playwright bundled Chromium is unavailable');
          } catch {
            await cleanupSystemChromeAttempt();
          }
        }
        if (!page) throw error;
      }
    }

    if (!page) {
      throw new Error('Browser page was not created for artifact preview health.');
    }

    const diagnostics = normalizeArtifactPreviewHealthDiagnostics(
      await collectArtifactPreviewHealthDiagnosticsFromPage({
        page,
        url: artifactFileUrl(filePath),
        timeoutMs,
        viewports,
        mainElementSelectors,
      }),
      { artifactPath: filePath },
    );
    const findings = evaluateArtifactPreviewHealthDiagnostics(diagnostics);
    if (findings.length === 0) {
      checks.unshift(
        formatPreviewHealthMessage('routeSelfStartedPassed', {
          provider: resolution.provider === 'playwright-bundled'
            ? 'Playwright bundled Chromium'
            : 'system Chrome CDP',
        }, locale),
      );
    }
    checks.push(formatPreviewHealthMessage('inspectedViewports', { count: diagnostics.viewports.length }, locale));

    return {
      attempted: true,
      passed: findings.length === 0,
      findings,
      failures: findings.map((item) => item.message),
      checks,
      diagnostics,
      route: ARTIFACT_PREVIEW_HEALTH.ROUTES.SELF_STARTED_CHROME,
    };
  } finally {
    signal?.removeEventListener('abort', cancel);
    await browser?.close().catch(() => undefined);
    await stopChromeProcess(chromeProcess).catch(() => undefined);
    if (profileDir) {
      await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
