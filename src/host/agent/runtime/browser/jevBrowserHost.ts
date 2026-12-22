// ============================================================================
// Jev browser host adapter — session commands + test fake seam
// ============================================================================

import type { JevCommitEvidence, JevResults } from '../../../services/infra/browser/jevSessionCommands';
import { MissingBrowserTargetRefError } from '../../../services/infra/browser/targetRefRegistry';
import type { BrowserArtifactSummary, BrowserTargetRef } from '../../../services/infra/browser/types';
import type { JevCapturedSnapshot } from '../../../services/infra/browser/jevBrowserSnapshotPrep';
import { BrowserTargetRefError } from '../../../services/infra/browser/types';
import type { BrowserService } from '../../../services/infra/browserService';

interface JevDialogState {
  pending: boolean;
  type?: string;
}

type JevCommitListener = (evidence: JevCommitEvidence) => void;

export interface JevBrowserHost {
  isLaunched(): boolean;
  launch(): Promise<void>;
  navigate(url: string): Promise<void>;
  currentUrl(): string;
  /** Waits for the page to start loading and fire load; returns document.readyState from before the wait. */
  waitForLoad(): Promise<string>;
  capture(): Promise<JevCapturedSnapshot>;
  clickTargetRef(targetRef: BrowserTargetRef, onCommit?: JevCommitListener): Promise<void | 'navigated'>;
  typeTargetRef(targetRef: BrowserTargetRef, text: string): Promise<void>;
  scroll(direction: 'up' | 'down'): Promise<void>;
  pressEnter(onCommit?: JevCommitListener): Promise<void>;
  wait(ms?: number): Promise<void>;
  getDialogState(): JevDialogState;
  getFormValues(): Promise<Record<string, string>>;
  getVisibleText(): Promise<string>;
  listDownloads(): Promise<Array<Pick<BrowserArtifactSummary, 'name' | 'sha256'>>>;
}

const SYSTEM_SETTINGS_URL = /^(chrome|edge|chrome-extension):\/\/|about:preferences/i;

export function isBlockedSystemUrl(url: string): boolean {
  return SYSTEM_SETTINGS_URL.test(url);
}

export function isStaleTargetRefError(error: unknown): error is BrowserTargetRefError {
  return error instanceof BrowserTargetRefError || (error as { code?: string } | null)?.code === 'STALE_TARGET_REF';
}

async function withHostTrace<T>(
  service: BrowserService,
  action: string,
  params: Record<string, unknown>,
  run: () => Promise<T>,
): Promise<T> {
  const trace = service.beginTrace({
    toolName: 'browser_action',
    action,
    params: { ...params, action },
  });
  try {
    const value = await run();
    service.logger.log('INFO', `Jev inner ${action}`);
    service.finishTrace(trace, { success: true, error: null });
    return value;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    service.logger.log('ERROR', `Jev inner ${action} failed: ${message}`);
    service.finishTrace(trace, { success: false, error: message });
    throw error;
  }
}

type TargetResult = JevResults['jevClick'] | JevResults['jevType'];

function checkTarget(result: TargetResult): asserts result is Exclude<TargetResult, { stale: string }> {
  if ('stale' in result) {
    const RefError = result.stale === 'missing' ? MissingBrowserTargetRefError : BrowserTargetRefError;
    throw new RefError(result.message, result.refId, result.snapshotId);
  }
}

export function createManagedJevBrowserHost(service: BrowserService): JevBrowserHost {
  return {
    isLaunched: () => service.isRunning() && Boolean(service.getActiveTab()),
    launch: async () => {
      await service.launch({ leaseOwner: 'jev_browser_step' });
      if (!service.getActiveTab()) await service.newTab();
    },
    navigate: async (url: string) => {
      await withHostTrace(service, 'navigate', { url }, async () => {
        if (!service.getActiveTab()) await service.newTab(url);
        else await service.navigate(url);
      });
    },
    currentUrl: () => service.getActiveTab()?.url || '',
    waitForLoad: () => service.dispatchSessionCommand({ op: 'jevWaitForLoad' }),
    capture: () => service.dispatchSessionCommand({ op: 'jevCapture' }),
    clickTargetRef: (targetRef, onCommit) =>
      withHostTrace(service, 'click', { targetRef }, async () => {
        const result = await service.dispatchSessionCommand({ op: 'jevClick', targetRef });
        checkTarget(result);
        if (result.evidence) onCommit?.(result.evidence);
        return result.navigated ? 'navigated' as const : undefined;
      }),
    typeTargetRef: (targetRef, text) =>
      withHostTrace(service, 'type', { targetRef, text }, async () => {
        checkTarget(await service.dispatchSessionCommand({ op: 'jevType', targetRef, text }));
      }),
    scroll: async (direction) => {
      await withHostTrace(service, 'scroll', { direction }, async () => {
        await service.scroll(direction, 300);
      });
    },
    pressEnter: async (onCommit) => {
      await withHostTrace(service, 'press_key', { key: 'Enter' }, async () => {
        const result = await service.dispatchSessionCommand({ op: 'jevPressEnter' });
        if (result.evidence) onCommit?.(result.evidence);
      });
    },
    wait: async (ms = 1000) => {
      await withHostTrace(service, 'wait', { ms }, async () => {
        await service.waitForTimeout(ms);
      });
    },
    getDialogState: () => service.getDialogState(),
    getFormValues: () => service.dispatchSessionCommand({ op: 'jevFormValues' }),
    getVisibleText: async () => {
      try {
        const content = await service.getPageContent();
        return `${content.title}\n${content.text}`.slice(0, 8_000);
      } catch {
        return '';
      }
    },
    // ponytail: 生产态 listDownloads 恒空，download_artifact_present 永远判不过；升级路径=接 BrowserArtifactSummary / wait_for_download 产物表。12 题未用到，是已知天花板
    listDownloads: async () => [],
  };
}
