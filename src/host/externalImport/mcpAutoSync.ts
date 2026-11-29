// ============================================================================
// MCP auto sync - startup detection only, never automatic persistence
// ============================================================================
//
// Startup round detects newly added MCP servers across Claude Code, Claude
// Desktop, Cursor, and Codex without writing anything. Each pending server is
// only written after explicit user confirmation (confirmMcpSyncItem), which
// writes and enables it in one step (unless secrets are still needed, in which
// case it is written disabled). Dismissed or undone servers stay in the sha256
// handled ledger and are never listed again. Same-name conflicts keep Neo's
// server and record a one-time keptNeo count.

import type {
  McpSyncConfirmResult,
  McpSyncMode,
  McpSyncState,
  PendingMcpSyncItem,
} from '../../shared/contract/externalImport';
import type { MCPServerConfig } from '../mcp/types';
import { createLogger } from '../services/infra/logger';
import { hashMcpConfig, recordMcpImportHistory } from './importHistory';
import {
  buildExternalMcpPlan,
  persistExternalMcpServer,
  type ExternalMcpImportDeps,
} from './mcpServersImport';
import {
  hashMcpDedupKey,
  readMcpSyncStored,
  writeMcpSyncStored,
  type McpSyncStored,
} from './mcpSyncPreference';

const logger = createLogger('McpAutoSync');

interface McpAutoSyncOptions extends ExternalMcpImportDeps {
  now?: () => number;
}

interface PendingMcpPlanItem extends PendingMcpSyncItem {
  config: MCPServerConfig;
}

interface McpDetectionResult {
  available: boolean;
  pending: PendingMcpPlanItem[];
  conflictHashes: string[];
  byHash: Map<string, {
    disposition: 'import' | 'skip';
    reason?: string;
    item?: PendingMcpPlanItem;
  }>;
}

let inFlight: Promise<void> | null = null;

function stripPendingConfig(item: PendingMcpPlanItem): PendingMcpSyncItem {
  const { config: _config, ...publicItem } = item;
  return publicItem;
}

async function detectMcpChanges(
  stored: McpSyncStored,
  options: McpAutoSyncOptions = {},
): Promise<McpDetectionResult> {
  const plan = await buildExternalMcpPlan(undefined, options);
  const available = stored.firstImported
    || plan.items.some((item) => item.reason === 'already-exists');
  const handledSet = new Set(stored.handled);
  const pending: PendingMcpPlanItem[] = [];
  const conflictHashes: string[] = [];
  const byHash = new Map<string, {
    disposition: 'import' | 'skip';
    reason?: string;
    item?: PendingMcpPlanItem;
  }>();

  for (const item of plan.items) {
    if (!item.dedupKey) continue;
    const itemId = hashMcpDedupKey(item.dedupKey);
    if (item.disposition === 'import' && item.config) {
      const pendingItem: PendingMcpPlanItem = {
        itemId,
        sourceId: item.sourceId,
        name: item.name,
        kind: item.kind,
        commandSummary: item.commandSummary,
        neededEnvKeys: item.neededEnvKeys,
        config: item.config,
      };
      byHash.set(itemId, { disposition: 'import', item: pendingItem });
      if (!handledSet.has(itemId)) {
        pending.push(pendingItem);
      }
      continue;
    }

    if (!byHash.has(itemId)) {
      byHash.set(itemId, { disposition: 'skip', reason: item.reason });
    }
    if (item.reason === 'name-conflict' && !handledSet.has(itemId)) {
      conflictHashes.push(itemId);
    }
  }

  return {
    available,
    pending,
    conflictHashes: Array.from(new Set(conflictHashes)),
    byHash,
  };
}

async function syncRound(options: McpAutoSyncOptions): Promise<void> {
  const before = readMcpSyncStored();
  if (before.mode !== 'on') return;
  const detected = await detectMcpChanges(before, options);
  const current = readMcpSyncStored();
  const handled = Array.from(new Set([...current.handled, ...detected.conflictHashes]));
  writeMcpSyncStored({
    mode: current.mode,
    firstImported: current.firstImported,
    handled,
    lastRun: {
      at: (options.now ?? Date.now)(),
      pending: detected.pending.length,
      keptNeo: detected.conflictHashes.length,
    },
  });
  logger.info('mcpAutoSync startup round completed', {
    pending: detected.pending.length,
    keptNeo: detected.conflictHashes.length,
  });
}

/** Runs one startup detection round. Never throws and never writes MCP servers. */
export function startMcpAutoSync(options: McpAutoSyncOptions = {}): Promise<void> {
  if (!inFlight) {
    inFlight = syncRound(options)
      .catch((error) => {
        logger.warn('mcpAutoSync startup round failed', {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => { inFlight = null; });
  }
  return inFlight;
}

/** Returns current MCP sync state with fresh pending items; never mutates the ledger. */
export async function getMcpSyncState(
  options: McpAutoSyncOptions = {},
): Promise<McpSyncState> {
  const stored = readMcpSyncStored();
  const detected = await detectMcpChanges(stored, options);
  return {
    mode: detected.available ? stored.mode : 'off',
    available: detected.available,
    pending: detected.available && stored.mode === 'on'
      ? detected.pending.map(stripPendingConfig)
      : [],
    ...(stored.lastRun ? { lastRun: stored.lastRun } : {}),
  };
}

/** Enabling fails closed until at least one MCP server has been imported into Neo. */
export async function setMcpSyncMode(
  mode: McpSyncMode,
  options: McpAutoSyncOptions = {},
): Promise<McpSyncState> {
  const currentState = await getMcpSyncState(options);
  if (!currentState.available) return currentState;
  const previous = readMcpSyncStored();
  writeMcpSyncStored({ ...previous, mode });
  if (mode === 'on' && previous.mode !== 'on') {
    await startMcpAutoSync(options);
  }
  return getMcpSyncState(options);
}

/**
 * The only write path for MCP sync: re-plans, writes via the existing persist
 * path with enabled=true when no secret keys are needed (else enabled=false),
 * adds to the running MCP client, records import history, and adds the sha256
 * hash to the handled ledger.
 */
export async function confirmMcpSyncItem(
  itemId: string,
  options: McpAutoSyncOptions = {},
): Promise<McpSyncConfirmResult> {
  const stored = readMcpSyncStored();
  if (stored.mode !== 'on') {
    throw new Error('MCP sync is not on.');
  }
  const detected = await detectMcpChanges(stored, options);
  const candidate = detected.byHash.get(itemId);

  if (!candidate) {
    return {
      added: false,
      enabled: false,
      neededEnvKeys: [],
      reason: 'not-pending',
      state: await getMcpSyncState(options),
    };
  }

  if (candidate.disposition === 'skip') {
    const reason = candidate.reason === 'name-conflict'
      ? 'name-conflict'
      : candidate.reason === 'already-exists'
        ? 'already-exists'
        : 'not-pending';
    if (reason === 'name-conflict' || reason === 'already-exists') {
      const current = readMcpSyncStored();
      writeMcpSyncStored({
        ...current,
        handled: Array.from(new Set([...current.handled, itemId])),
      });
    }
    return {
      added: false,
      enabled: false,
      neededEnvKeys: [],
      reason,
      state: await getMcpSyncState(options),
    };
  }

  const pending = detected.pending.find((item) => item.itemId === itemId);
  if (!pending) {
    return {
      added: false,
      enabled: false,
      neededEnvKeys: [],
      reason: 'not-pending',
      state: await getMcpSyncState(options),
    };
  }

  const shouldEnable = pending.neededEnvKeys.length === 0;
  const serverConfig: MCPServerConfig = {
    ...pending.config,
    enabled: shouldEnable,
    scope: 'user',
  };
  const persist = options.persistServer ?? persistExternalMcpServer;
  const configHash = hashMcpConfig(serverConfig);

  try {
    await persist(serverConfig);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('already exists')) {
      return {
        added: false,
        enabled: false,
        neededEnvKeys: pending.neededEnvKeys,
        reason: 'name-conflict',
        state: await getMcpSyncState(options),
      };
    }
    throw error;
  }

  await recordMcpImportHistory(
    {
      sourceId: pending.sourceId,
      name: pending.name,
      dedupKeyHash: pending.itemId,
      configHash,
    },
    { trigger: 'confirm', now: options.now },
  );

  const current = readMcpSyncStored();
  writeMcpSyncStored({
    ...current,
    handled: Array.from(new Set([...current.handled, pending.itemId])),
  });

  logger.info('mcpAutoSync confirm item', {
    sourceId: pending.sourceId,
    name: pending.name,
    enabled: shouldEnable,
    neededKeysCount: pending.neededEnvKeys.length,
  });

  return {
    added: true,
    enabled: shouldEnable,
    neededEnvKeys: pending.neededEnvKeys,
    state: await getMcpSyncState(options),
  };
}

/** Records a pending MCP server as dismissed in the sha256 handled ledger only. */
export async function dismissMcpSyncItem(
  itemId: string,
  options: McpAutoSyncOptions = {},
): Promise<McpSyncState> {
  const stored = readMcpSyncStored();
  if (stored.mode !== 'on') {
    throw new Error('MCP sync is not on.');
  }
  const detected = await detectMcpChanges(stored, options);
  const pending = detected.pending.find((item) => item.itemId === itemId);

  const current = readMcpSyncStored();
  writeMcpSyncStored({
    ...current,
    handled: Array.from(new Set([...current.handled, itemId])),
  });

  logger.info('mcpAutoSync dismiss item', {
    sourceId: pending?.sourceId ?? 'unknown',
    name: pending?.name ?? 'unknown',
  });

  return getMcpSyncState(options);
}
