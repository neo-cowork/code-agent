import type { PlaywrightLoadOptions } from '../playwrightRuntime';
import type { BrowserInteractionStep, BrowserVisualSmokeSummary } from '../../agent/runtime/browser/types';
import type { RuntimeSmokeSummary } from '../../agent/runtime/gameArtifactRuntimeSmoke';
import type { ArtifactPreviewHealthSummary } from '../../agent/runtime/browser/artifactPreviewHealth';
import type { ArtifactPreviewHealthProbeRunOptions } from '../../agent/runtime/browser/artifactPreviewHealthProbe';
import type { BrowserProviderResolution } from '../../services/infra/browserProvider';

export type PreviewPayload = Pick<ArtifactPreviewHealthProbeRunOptions, 'timeoutMs' | 'viewports' | 'mainElementSelectors'> & {
  filePath: string;
  locale: string | null;
  resolution: BrowserProviderResolution;
};

export interface SmokeContext {
  options: PlaywrightLoadOptions;
  signal: AbortSignal;
  /** Throws the parent's error when the configured provider is not supported. */
  resolveProvider: () => BrowserProviderResolution;
}

export type SmokePayload = { filePath: string; timeoutMs: number };

export interface BrowserOperations {
  runtimeSmoke: { payload: SmokePayload; result: RuntimeSmokeSummary };
  lightPlayabilitySmoke: { payload: SmokePayload; result: RuntimeSmokeSummary };
  visualSmoke: { payload: SmokePayload & { interactions: BrowserInteractionStep[] }; result: BrowserVisualSmokeSummary };
  htmlToPdf: { payload: { html: string }; result: Buffer };
  artifactPreviewHealth: { payload: PreviewPayload; result: ArtifactPreviewHealthSummary };
}

type Operation = keyof BrowserOperations;
type Job = { [K in Operation]: { operation: K; payload: BrowserOperations[K]['payload'] } }[Operation];
export type BrowserResult = BrowserOperations[Operation]['result'];

export const BROWSER_HOST_BUNDLE = 'browserHost.cjs';
export const VERSION = 1;
export const ASSET = 'playwright-browser-runtime';

export type BrowserRequest = Job & {
  type: 'request';
  version: number;
  requestId: string;
  deadline: number;
  smokeResolution?: BrowserProviderResolution | { error: string };
  resolver: {
    cwd: string;
    dirname: string;
    resourcesPath?: string;
    userDataPath: string;
    allowBareModule: boolean;
  };
};

export type ParentMessage = BrowserRequest
  | { type: 'cancel'; requestId: string }
  | { type: 'prepared'; requestId: string; available: boolean };

export type ChildMessage =
  | { type: 'ready'; version: number }
  | { type: 'prepare'; requestId: string; assetId: typeof ASSET }
  | { type: 'result'; requestId: string; value: BrowserResult }
  | { type: 'error'; requestId: string; detail?: string; visualLoadReason?: string; code: 'host-cancelled' | 'host-timeout' | 'browser-unavailable' | 'browser-load-failed' | 'host-job-failed' };

// Keep the first diagnostic line for local logs only. Never return paths or stacks via the API.
export function diagnostic(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split(/\r?\n/, 1)[0].replace(/(?:[A-Za-z]:)?[/\\][^\s]+/g, '[path]').slice(0, 240);
}
