// ============================================================================
// NativeDesktopService - 原生桌面活动查询服务
// ============================================================================

import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import type BetterSqlite3 from 'better-sqlite3';
import { app } from '../../platform';
import { getUserConfigDir } from '../../config/configPaths';
import { loadBetterSqlite3 } from '../core/database/nativeLoader';
import { createLogger } from '../infra/logger';
import { traceLoopSyncOp } from '../infra/loopBreadcrumbs';
import { sanitizeLocalActivityEvent } from '../activity/localActivityPrivacyFirewall';
import type {
  AudioSegment,
  DesktopActivityEvent,
  DesktopActivityStats,
  DesktopCollectorStatus,
  DesktopSearchQuery,
  DesktopSearchResult,
  DesktopTimelineQuery,
} from '@shared/contract';

const logger = createLogger('NativeDesktopService');

const DEFAULT_STATUS: DesktopCollectorStatus = {
  running: false,
  phase: 'p1_background_collector',
  intervalSecs: 30,
  captureScreenshots: true,
  redactSensitiveContexts: true,
  retentionDays: 7,
  dedupeWindowSecs: 60,
  maxRecentEvents: 20,
  totalEventsWritten: 0,
};

/**
 * native-desktop 数据可能落在的候选 root。web 层的 /api/screenshot 白名单
 * （helpers/upload.ts）与本服务共用这份清单做锚定前缀匹配，别在那边另抄一份。
 */
export function resolveNativeDesktopCandidateRoots(): string[] {
  const roots = new Set<string>();
  const envRoot = process.env.CODE_AGENT_DATA_DIR;
  const userData = app?.getPath?.('userData');
  const home = os.homedir();

  if (envRoot) roots.add(envRoot);
  if (userData) roots.add(userData);
  if (home) {
    roots.add(getUserConfigDir());
    roots.add(path.join(home, 'Library', 'Application Support', 'code-agent'));
  }

  return Array.from(roots);
}

export class NativeDesktopService {
  private sqliteFactory?: typeof BetterSqlite3 | null;

  private querySqlite<T>(sqlitePath: string, sql: string, quiet = false): T[] {
    return traceLoopSyncOp('native-desktop', 'query-sqlite', () => {
      if (this.sqliteFactory === undefined) {
        this.sqliteFactory = loadBetterSqlite3('', logger);
      }
      if (this.sqliteFactory) {
        // Match the CLI's immediate response to a busy database.
        const db = new this.sqliteFactory(sqlitePath, { readonly: true, fileMustExist: true, timeout: 0 });
        try {
          return db.prepare<[], T>(sql).all();
        } finally {
          db.close();
        }
      }

      // The standalone CLI can run without the native module.
      const output = execFileSync('sqlite3', ['-readonly', '-json', sqlitePath, sql], {
        encoding: 'utf-8',
        stdio: quiet ? ['ignore', 'pipe', 'pipe'] : undefined,
      }).trim();
      return output ? JSON.parse(output) as T[] : [];
    });
  }

  private resolveDesktopRoot(): string {
    for (const root of resolveNativeDesktopCandidateRoots()) {
      const candidate = path.join(root, 'native-desktop');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    const fallbackBase = process.env.CODE_AGENT_DATA_DIR
      || app?.getPath?.('userData')
      || getUserConfigDir();
    return path.join(fallbackBase, 'native-desktop');
  }

  private getEventsDir(): string {
    return path.join(this.resolveDesktopRoot(), 'events');
  }

  private getStatusFile(): string {
    return path.join(this.resolveDesktopRoot(), 'collector-status.json');
  }

  private getSqliteDbPath(): string {
    return path.join(this.resolveDesktopRoot(), 'desktop-activity.sqlite3');
  }

  private listEventFiles(): string[] {
    const eventsDir = this.getEventsDir();
    if (!fs.existsSync(eventsDir)) return [];

    return fs.readdirSync(eventsDir)
      .filter((file) => file.endsWith('.jsonl'))
      .sort()
      .reverse()
      .map((file) => path.join(eventsDir, file));
  }

  private parseEventLine(line: string): DesktopActivityEvent | null {
    try {
      return sanitizeLocalActivityEvent(JSON.parse(line) as DesktopActivityEvent, {
        hideScreenshotPath: false,
      });
    } catch (error) {
      logger.warn('Failed to parse desktop activity line', { error: String(error) });
      return null;
    }
  }

  private loadEventsFromSqlite(limit?: number): DesktopActivityEvent[] {
    const sqlitePath = this.getSqliteDbPath();
    if (!fs.existsSync(sqlitePath)) return [];

    const max = limit && limit > 0 ? limit : 200;

    try {
      // Audio and meetings can create this database before the Rust collector starts.
      const tables = this.querySqlite(sqlitePath,
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'desktop_activity_events';", true);
      if (!tables.length) return [];

      const rows = this.querySqlite<{ raw_json?: string }>(sqlitePath,
        `SELECT raw_json FROM desktop_activity_events ORDER BY captured_at_ms DESC LIMIT ${Math.max(1, Math.floor(max))};`, true);
      return rows
        .map((row) => (row.raw_json ? this.parseEventLine(row.raw_json) : null))
        .filter((event): event is DesktopActivityEvent => event !== null);
    } catch (error) {
      logger.warn('Failed to load desktop activity from sqlite', { error: String(error) });
      return [];
    }
  }

  private loadEvents(limit?: number): DesktopActivityEvent[] {
    const max = limit && limit > 0 ? limit : Number.POSITIVE_INFINITY;
    const sqliteEvents = this.loadEventsFromSqlite(limit);
    if (sqliteEvents.length > 0) {
      return sqliteEvents.slice(0, Number.isFinite(max) ? max : sqliteEvents.length);
    }

    const events: DesktopActivityEvent[] = [];

    for (const file of this.listEventFiles()) {
      if (events.length >= max) break;
      const content = fs.readFileSync(file, 'utf-8');
      const lines = content.split('\n').filter(Boolean).reverse();
      for (const line of lines) {
        if (events.length >= max) break;
        const event = this.parseEventLine(line);
        if (event) {
          events.push(event);
        }
      }
    }

    return events;
  }

  private filterTimeline(events: DesktopActivityEvent[], query: DesktopTimelineQuery = {}): DesktopActivityEvent[] {
    const from = query.from ?? 0;
    const to = query.to ?? Number.MAX_SAFE_INTEGER;
    const appName = query.appName?.trim().toLowerCase();

    return events
      .filter((event) => event.capturedAtMs >= from && event.capturedAtMs <= to)
      .filter((event) => !appName || event.appName.toLowerCase() === appName)
      .filter((event) => (query.hasUrl ? !!event.browserUrl : true))
      .slice(0, query.limit || 100);
  }

  private scoreSearch(event: DesktopActivityEvent, query: string): number {
    const haystack = [
      event.appName,
      event.bundleId,
      event.windowTitle,
      event.browserUrl,
      event.browserTitle,
      event.documentPath,
      event.analyzeText,
      event.sessionState,
      event.powerSource,
      event.fingerprint,
    ]
      .filter(Boolean)
      .join('\n')
      .toLowerCase();

    if (!haystack.includes(query)) return 0;
    if (event.browserUrl?.toLowerCase().includes(query)) return 1.0;
    if (event.windowTitle?.toLowerCase().includes(query)) return 0.9;
    if (event.appName.toLowerCase().includes(query)) return 0.8;
    return 0.6;
  }

  getStatus(): DesktopCollectorStatus {
    const statusFile = this.getStatusFile();
    const eventDir = this.getEventsDir();
    const baseStatus: DesktopCollectorStatus = {
      ...DEFAULT_STATUS,
      eventDir,
      screenshotDir: path.join(this.resolveDesktopRoot(), 'screenshots'),
      eventsFile: undefined,
      sqliteDbPath: path.join(this.resolveDesktopRoot(), 'desktop-activity.sqlite3'),
    };

    if (!fs.existsSync(statusFile)) {
      return baseStatus;
    }

    try {
      const parsed = JSON.parse(fs.readFileSync(statusFile, 'utf-8')) as DesktopCollectorStatus;
      return {
        ...baseStatus,
        ...parsed,
      };
    } catch (error) {
      logger.warn('Failed to read desktop collector status', { error: String(error) });
      return {
        ...baseStatus,
        lastError: `Failed to parse collector status: ${String(error)}`,
      };
    }
  }

  listRecent(limit = 10): DesktopActivityEvent[] {
    return this.loadEvents(limit);
  }

  getCurrentContext(): DesktopActivityEvent | null {
    return this.loadEvents(1)[0] || null;
  }

  getTimeline(query: DesktopTimelineQuery = {}): DesktopActivityEvent[] {
    return this.filterTimeline(this.loadEvents(query.limit || 200), query);
  }

  search(query: DesktopSearchQuery): DesktopSearchResult[] {
    const normalized = query.query.trim().toLowerCase();
    if (!normalized) return [];

    const filtered = this.filterTimeline(this.loadEvents(query.limit || 200), query);

    return filtered
      .map((event) => ({
        event,
        score: this.scoreSearch(event, normalized),
      }))
      .filter((result) => result.score > 0)
      .sort((a, b) => b.score - a.score || b.event.capturedAtMs - a.event.capturedAtMs)
      .slice(0, query.limit || 20);
  }

  listAudioSegments(from: number, to: number): AudioSegment[] {
    const sqlitePath = this.getSqliteDbPath();
    if (!fs.existsSync(sqlitePath)) return [];

    try {
      return this.querySqlite<AudioSegment>(sqlitePath,
        `SELECT id, start_at_ms, end_at_ms, duration_ms, wav_path, transcript, speaker_id, asr_engine FROM audio_segments WHERE start_at_ms >= ${from} AND start_at_ms < ${to} AND transcript IS NOT NULL AND transcript != '' ORDER BY start_at_ms ASC LIMIT 200;`, true);
    } catch {
      return [];
    }
  }

  /** 最近一场会（N-MEETING-SESSION，meetings 表由「记这场会」写）；没有或表不存在则 null */
  getLatestMeeting(): { id: string; title: string; started_at_ms: number; ended_at_ms: number | null } | null {
    const sqlitePath = this.getSqliteDbPath();
    if (!fs.existsSync(sqlitePath)) return null;
    try {
      const rows = this.querySqlite<{ id: string; title: string; started_at_ms: number; ended_at_ms: number | null }>(
        sqlitePath, 'SELECT id, title, started_at_ms, ended_at_ms FROM meetings ORDER BY started_at_ms DESC LIMIT 1;', true,
      );
      return rows[0] ?? null;
    } catch {
      return null;
    }
  }

  /** [from, to) 内最近的 limit 段转写，按时间正序（会议长时保留最近的，不是最早的） */
  listRecentAudioSegments(from: number, to: number, limit: number): AudioSegment[] {
    const sqlitePath = this.getSqliteDbPath();
    if (!fs.existsSync(sqlitePath)) return [];
    try {
      return this.querySqlite<AudioSegment>(sqlitePath,
        `SELECT id, start_at_ms, end_at_ms, duration_ms, wav_path, transcript, speaker_id, asr_engine FROM audio_segments WHERE start_at_ms >= ${Math.trunc(from)} AND start_at_ms < ${Math.trunc(to)} AND transcript IS NOT NULL AND transcript != '' ORDER BY start_at_ms DESC LIMIT ${Math.trunc(limit)};`).reverse();
    } catch {
      return [];
    }
  }

  getStats(query: DesktopTimelineQuery = {}): DesktopActivityStats {
    const events = this.getTimeline({ ...query, limit: query.limit || 1000 });
    const byAppMap = new Map<string, number>();

    for (const event of events) {
      byAppMap.set(event.appName, (byAppMap.get(event.appName) || 0) + 1);
    }

    return {
      totalEvents: events.length,
      uniqueApps: byAppMap.size,
      withUrls: events.filter((event) => !!event.browserUrl).length,
      firstEventAtMs: events.length > 0 ? events[events.length - 1]?.capturedAtMs : null,
      lastEventAtMs: events.length > 0 ? events[0]?.capturedAtMs : null,
      byApp: Array.from(byAppMap.entries())
        .map(([appName, count]) => ({ appName, count }))
        .sort((a, b) => b.count - a.count),
    };
  }
}

let instance: NativeDesktopService | null = null;

export function getNativeDesktopService(): NativeDesktopService {
  if (!instance) {
    instance = new NativeDesktopService();
  }
  return instance;
}
