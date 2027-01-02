// ============================================================================
// Recorded window ownership for the browser keep-claim gate
// ============================================================================
// Read from recorded tool calls before any reply text is classified: which windows desktop control worked on,
// and every name of a page in Neo's own browser, traced back to its tab and run. The foreground run and the relay
// of a background run use the same records.
import { CUA_DRIVER_SERVER_NAME } from '../../mcp/types';
import { extractComputerTargetApp } from '../../permissions/computerAppTarget';
import { parseCuaToolName } from '../../permissions/cuaAppTarget';
import { normalizeBrowserComputerCatalogToolName } from '../../../shared/utils/browserComputerActionCatalog';
import { createLogger } from '../../services/infra/logger';
import { isBackgroundWakeMessage } from './backgroundWakeMessage';

const logger = createLogger('BrowserKeepClaimRecords');

type RecordedResult = { toolCallId: string; success?: boolean; metadata?: unknown; output?: unknown };
export type RecordedMessage = {
  role: string;
  visibility?: string;
  content?: unknown;
  metadata?: { relayedInput?: { source?: string; taskId?: string }; automation?: { automationId?: string } } | null;
  toolCalls?: ReadonlyArray<{ id: string; name: string; arguments?: unknown; guiTakeoverDisclosure?: { app?: string } }>;
  toolResults?: ReadonlyArray<RecordedResult>;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

function recordedCalls(messages: ReadonlyArray<RecordedMessage>) {
  const results = new Map(messages.flatMap((message) => (message.toolResults ?? []).map((result) => [result.toolCallId, result] as const)));
  return messages.flatMap((message) => (message.toolCalls ?? []).map((call) => {
    const args = record(call.arguments);
    const result = results.get(call.id);
    const metadata = record(result?.metadata);
    const surface = record(metadata?.surfaceExecutionSessionV1);
    return {
      call, args, result,
      tool: normalizeBrowserComputerCatalogToolName(call.name),
      engine: metadata?.engine ?? args?.engine,
      activeTarget: record(surface?.activeTarget),
      runId: text(surface?.runId),
      // Both MCP meta tools carry the server in their arguments; only MCPUnified has an action.
      rawCua: Boolean(parseCuaToolName(call.name))
        || ((call.name === 'mcp' || (call.name === 'MCPUnified' && args?.action === 'invoke')) && args?.server === CUA_DRIVER_SERVER_NAME),
    };
  }));
}

type RecordedCall = ReturnType<typeof recordedCalls>[number];

export function collectRecordedCalls(messages: ReadonlyArray<RecordedMessage>) {
  const active = messages.filter((message) => message.visibility !== 'rewound');
  const boundary = active.findLastIndex((message) => message.role === 'user');
  const prior = active.slice(0, Math.max(boundary, 0));
  const latest = active[boundary];
  const isWake = latest && (latest.metadata?.relayedInput?.source === 'background-wake' || isBackgroundWakeMessage(latest));
  // A wake is its own run; only borrow identity from the preceding run, not an older unrelated desktop visit.
  const relayedDesktop = isWake ? recordedCalls(prior.slice(prior.findLastIndex((message) => message.role === 'user') + 1)).filter(isDesktop) : [];
  return {
    current: recordedCalls(active.slice(boundary + 1)), earlierManaged: recordedCalls(prior).filter(isManagedBrowser),
    relayedDesktop, relayedRunId: isWake ? latest.metadata?.relayedInput?.taskId : undefined,
  };
}

/** A background run's calls are stored with the conversation but stay out of the foreground history. */
export async function storedCalls(sessionId: string): Promise<RecordedCall[]> {
  try {
    const { getDatabase } = await import('../../services/core/databaseService');
    if (!getDatabase().isReady) {
      logger.info('Stored calls are unavailable: database not ready', { sessionId });
      return [];
    }
    const { getSessionManager } = await import('../../services/infra/sessionManager');
    return recordedCalls(await getSessionManager().getMessages(sessionId));
  } catch (error) {
    // Surface sessions still give the title of the last page and window.
    logger.warn('Stored calls are unavailable', { sessionId, error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

export function isManagedBrowser({ tool, engine }: RecordedCall): boolean {
  return tool === 'browser_action' && engine === 'managed';
}

export function isDesktop({ tool, rawCua }: RecordedCall): boolean {
  return tool === 'computer_use' || rawCua;
}

function observedRoot(result: RecordedResult | undefined) {
  if (result?.success === false || typeof result?.output !== 'string' || !result.output.startsWith('{')) return;
  try {
    const observation = record(JSON.parse(result.output));
    return record(record(observation?.state ?? record(observation?.result)?.successorState)?.root);
  } catch {
    // Some recorded results have been truncated; they do not identify the window.
    return undefined;
  }
}

export function desktopNames({ call, args, result, rawCua }: RecordedCall): unknown[] {
  if (result?.success === false) return [];
  const metadata = record(result?.metadata);
  const snapshot = record(metadata?.computerSurfaceSnapshot);
  const root = record(record(metadata?.computerUseStateV1)?.root) ?? observedRoot(result);
  const native = record(metadata?.mcpStructuredContent);
  const window = record(native?.window) ?? native;
  const nativeArgs = parseCuaToolName(call.name) ? args : record(args?.arguments);
  return [
    extractComputerTargetApp(call.name, args)?.name,
    call.guiTakeoverDisclosure?.app,
    metadata?.targetApp, snapshot?.appName, snapshot?.windowTitle, root?.appName, root?.title,
    ...(rawCua ? [window?.app_name, window?.title, window?.window_title,
      (parseCuaToolName(call.name) ?? args?.tool) === 'launch_app' ? nativeArgs?.name : undefined] : []),
  ];
}

/** The tab that showed a page, and the run that opened it. */
export interface ManagedPageRef { target: string; runId?: string }

export interface ManagedPageIndex {
  /** URLs and titles as recorded. */
  exact: Map<string, ManagedPageRef[]>;
  /** Lower-case last path segment without query or fragment ("report.html"). Several pages can share one. */
  basenames: Map<string, ManagedPageRef[]>;
}

function basenamesOf(url: string): string[] {
  let segment: string | undefined;
  try {
    const { protocol, pathname } = new URL(url);
    if (!/^(?:https?|file):$/.test(protocol)) return [];
    segment = pathname.split('/').findLast(Boolean);
  } catch {
    // The requested address may lack a scheme; the address the page landed on has one.
    return [];
  }
  if (!segment) return [];
  try {
    return [...new Set([segment, decodeURIComponent(segment)])].map((name) => name.normalize('NFC').toLowerCase());
  } catch {
    // A stray "%" is part of the name.
    return [segment.toLowerCase()];
  }
}

/** Addresses and titles a browser result states about its own pages, in the formats of browserAction.ts. */
function statedPages(output: string): Array<{ target?: string; url?: string; title?: string }> {
  if (output.startsWith('Open tabs:\n')) {
    return [...output.matchAll(/^- (\S+): (.*) \((\S+)\)$/gm)].map(([, target, title, url]) => ({ target, title, url }));
  }
  const kept = /^Result page kept for the user: (.*) \((\S+)\)\. /.exec(output);
  if (kept) return [{ title: kept[1], url: kept[2] }];
  return [{ url: /^(?:Navigated to|URL|url): (\S+)$/m.exec(output)?.[1], title: /^[Tt]itle: (.+)$/m.exec(output)?.[1] }];
}

export function indexManagedPages(
  calls: ReadonlyArray<RecordedCall>,
  surfaces: ReadonlyArray<{ sessionId?: string; runId?: string; activeTarget?: { title?: string; tabRef?: string } }> = [],
): ManagedPageIndex {
  const index: ManagedPageIndex = { exact: new Map(), basenames: new Map() };
  const add = (names: Map<string, ManagedPageRef[]>, name: string | undefined, page: ManagedPageRef) => {
    if (!name?.trim()) return;
    const pages = names.get(name.trim()) ?? [];
    if (!pages.some(({ target, runId }) => target === page.target && runId === page.runId)) names.set(name.trim(), [...pages, page]);
  };
  for (const { call, args, result, activeTarget, runId } of calls) {
    const own = text(activeTarget?.tabRef) ?? call.id;
    const pages = [{ url: text(args?.url), title: text(activeTarget?.title) }, ...statedPages(text(result?.output) ?? '')];
    for (const { url, title, target = own } of pages as Array<{ target?: string; url?: string; title?: string }>) {
      add(index.exact, title, { target, runId });
      add(index.exact, url, { target, runId });
      for (const name of url ? basenamesOf(url) : []) add(index.basenames, name, { target, runId });
    }
  }
  for (const { sessionId, runId, activeTarget } of surfaces) add(index.exact, activeTarget?.title, { target: activeTarget?.tabRef ?? sessionId ?? '', runId });
  return index;
}
