// ============================================================================
// MCP sync preference - startup detection state + sha256 handled ledger
// ============================================================================
//
// Storage: <userConfigDir>/external-mcp-sync.json
// Missing/corrupt files fail closed to off. The handled ledger stores ONLY
// sha256 hex hashes of configDedupKey (never raw keys, because stdio args may
// hold tokens). Also records firstImported marker written by a completed
// manual MCP import so the sync toggle unlocks.

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { McpSyncLastRun, McpSyncMode } from '../../shared/contract/externalImport';
import { getUserConfigDir } from '../config';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('McpSyncPreference');
const PREFERENCE_FILE = 'external-mcp-sync.json';

export interface McpSyncStored {
  mode: McpSyncMode;
  firstImported: boolean;
  handled: string[];
  lastRun?: McpSyncLastRun;
}

export function hashMcpDedupKey(dedupKey: string): string {
  return createHash('sha256').update(dedupKey).digest('hex');
}

function emptyState(): McpSyncStored {
  return { mode: 'off', firstImported: false, handled: [] };
}

function preferenceFilePath(): string {
  return path.join(getUserConfigDir(), PREFERENCE_FILE);
}

function isMode(value: unknown): value is McpSyncMode {
  return value === 'off' || value === 'on' || value === 'paused';
}

function toHashes(value: unknown): string[] {
  return Array.isArray(value)
    ? Array.from(new Set(value.filter((item): item is string => typeof item === 'string' && item.length > 0)))
    : [];
}

export function readMcpSyncStored(): McpSyncStored {
  const filePath = preferenceFilePath();
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      logger.warn('Failed to read MCP sync preference, treating as off', {
        filePath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return emptyState();
  }

  try {
    const parsed = JSON.parse(raw) as {
      mode?: unknown;
      firstImported?: unknown;
      lastRun?: { at?: unknown; pending?: unknown; keptNeo?: unknown };
      handled?: unknown;
    };
    if (!parsed || !isMode(parsed.mode)) {
      logger.warn('MCP sync preference has no valid mode, treating as off', { filePath });
      return emptyState();
    }
    const state: McpSyncStored = {
      mode: parsed.mode,
      firstImported: parsed.firstImported === true,
      handled: toHashes(parsed.handled),
    };
    const lastRun = parsed.lastRun;
    if (lastRun
      && typeof lastRun.at === 'number'
      && typeof lastRun.pending === 'number'
      && typeof lastRun.keptNeo === 'number') {
      state.lastRun = {
        at: lastRun.at,
        pending: lastRun.pending,
        keptNeo: lastRun.keptNeo,
      };
    }
    return state;
  } catch (error) {
    logger.warn('MCP sync preference is corrupt, treating as off', {
      filePath,
      error: error instanceof Error ? error.message : String(error),
    });
    return emptyState();
  }
}

/** Persistence is best effort; callers always read back the effective state. */
export function writeMcpSyncStored(state: McpSyncStored): void {
  const filePath = preferenceFilePath();
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify({ version: 1, ...state }, null, 2)}\n`, 'utf-8');
  } catch (error) {
    logger.warn('Failed to persist MCP sync preference', {
      filePath,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Records that a manual MCP import completed and seeds the handled ledger with
 * sha256 hashes of every server seen in that plan so they are not re-listed as new.
 */
export function recordMcpManualImportBaseline(dedupKeys: readonly string[]): void {
  const current = readMcpSyncStored();
  const nextHashes = dedupKeys
    .filter((key) => key.length > 0)
    .map((key) => hashMcpDedupKey(key));
  writeMcpSyncStored({
    ...current,
    firstImported: true,
    handled: Array.from(new Set([...current.handled, ...nextHashes])),
  });
}
