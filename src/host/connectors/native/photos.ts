// ============================================================================
// Native Photos Connector - macOS Photos.app via AppleScript
// ============================================================================
//
// 提供编程接口给 photo-archive skill / photoLibraryTagger service：
//   - list_albums: 枚举所有相册名 + 照片数量
//   - list_photos: 给定相册返回 media item 元数据（uuid/filename/date）
//   - export_photos: 导出相册或指定 uuid 到临时目录（供 vision-tagger 处理）
//
// Photos.app 不允许直接读取 library 内文件路径，必须通过 AppleScript export。
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Connector, ConnectorExecutionResult, ConnectorStatus } from '../base';
import { createLogger } from '../../services/infra/logger';
import { AUTOMATION_BUNDLE_IDS } from '../../../shared/constants/envAssist';
import type { NativeConnectorDetailCode } from '../../../shared/ipc';
import type { ProbeResult } from '../../permissions/envAssist/probes/types';
import { appleScriptFailureLogDetail, describeAppleScriptFailure } from './appleScriptFailure';
import { NATIVE_APP_NAMES } from './appNames';
import { readAutomationAnswer, readPassiveAutomationStatus, resetPassiveAutomationTarget } from './passiveAutomation';
import {
  escapeAppleScriptString,
  runAppleScript as runAppleScriptForTarget,
} from './osascript';

const logger = createLogger('NativePhotos', { lane: 'mcp' });

type PhotosStatusCode = Extract<NativeConnectorDetailCode,
  'unchecked' | 'ready' | 'photos_failed' | 'photos_unavailable' | 'awaiting_permission' | 'timeout'>;

let photosStatusCode: PhotosStatusCode = 'unchecked';
let photosErrorCode: ConnectorStatus['errorCode'];
let photosCheckedAt: number | undefined;
let photosGrantUnconfirmed = false;
let photosTimeoutWhileGranted = false;
let photosStateEpoch = 0;

function clearPhotosReadinessState(): void {
  photosStatusCode = 'unchecked';
  photosErrorCode = undefined;
  photosCheckedAt = undefined;
  photosGrantUnconfirmed = false;
  photosTimeoutWhileGranted = false;
  photosStateEpoch += 1;
}

function markPhotosReadReady(): void {
  photosStatusCode = 'ready';
  photosErrorCode = undefined;
  photosCheckedAt = Date.now();
  photosGrantUnconfirmed = false;
  photosTimeoutWhileGranted = false;
  photosStateEpoch += 1;
}

function recordPhotosScriptFailure(err: unknown, passiveBefore?: string): { code: ReturnType<typeof describeAppleScriptFailure>['code']; message: string } {
  const { code, message } = describeAppleScriptFailure(NATIVE_APP_NAMES.photos, err);
  photosStatusCode = code === 'awaiting_permission' || code === 'timeout' ? code
    : code === 'not_authorized' ? 'photos_failed' : 'photos_unavailable';
  photosErrorCode = code === 'not_authorized' ? 'not_authorized' : undefined;
  photosCheckedAt = Date.now();
  photosGrantUnconfirmed = false;
  photosTimeoutWhileGranted = code === 'timeout' && passiveBefore === 'granted';
  photosStateEpoch += 1;
  return { code, message };
}

export function getPhotosStateEpoch(): number {
  return photosStateEpoch;
}

export function resetPhotosConnectorReadiness(): void {
  clearPhotosReadinessState();
  resetPassiveAutomationTarget(AUTOMATION_BUNDLE_IDS.photos);
}

export function applyPhotosPassiveAutomationStatus(
  status: ProbeResult['status'],
  options?: { promoteUnchecked?: boolean; expectedEpoch?: number; clearFailedOnInconclusive?: boolean },
): boolean {
  if (options?.expectedEpoch !== undefined && photosStateEpoch !== options.expectedEpoch) {
    return false;
  }
  if (status === 'denied') {
    if (photosStatusCode !== 'photos_failed' || photosErrorCode !== 'not_authorized') {
      photosCheckedAt = Date.now();
    }
    photosStatusCode = 'photos_failed';
    photosErrorCode = 'not_authorized';
    photosGrantUnconfirmed = false;
    photosTimeoutWhileGranted = false;
    photosStateEpoch += 1;
  } else if (status === 'undecided') {
    photosTimeoutWhileGranted = false;
    if (photosStatusCode === 'ready' || (photosStatusCode === 'photos_failed' && photosErrorCode === 'not_authorized')) {
      clearPhotosReadinessState();
    }
  } else if (status === 'not_running' || status === 'unavailable') {
    if (
      options?.clearFailedOnInconclusive === true
      && (
        photosStatusCode === 'awaiting_permission'
        || (photosStatusCode === 'photos_failed' && photosErrorCode === 'not_authorized')
      )
    ) {
      clearPhotosReadinessState();
    } else if (status === 'not_running') {
      const nextUnconfirmed = photosStatusCode === 'ready';
      if (photosGrantUnconfirmed !== nextUnconfirmed) {
        photosGrantUnconfirmed = nextUnconfirmed;
        photosStateEpoch += 1;
      }
    }
  } else if (status === 'granted') {
    photosGrantUnconfirmed = false;
    if (
      (options?.promoteUnchecked && photosStatusCode === 'unchecked')
      || photosStatusCode === 'awaiting_permission'
      || (photosStatusCode === 'photos_failed' && photosErrorCode === 'not_authorized')
      || (photosStatusCode === 'timeout' && !photosTimeoutWhileGranted)
    ) {
      markPhotosReadReady();
    } else if (photosStatusCode === 'ready') {
      // Only an authoritative ready -> ready confirmation advances the epoch; a no-op passive
      // granted while still unchecked must not abort an in-flight probe_access / repair_permissions.
      photosStateEpoch += 1;
    }
  }
  return true;
}

async function syncPhotosPassiveAuthorization(): Promise<void> {
  const startEpoch = photosStateEpoch;
  const status = await readPassiveAutomationStatus(AUTOMATION_BUNDLE_IDS.photos);
  applyPhotosPassiveAutomationStatus(status, { expectedEpoch: startEpoch });
}

function runAppleScript(lines: string[]): Promise<string> {
  return runAppleScriptForTarget(lines, { permissionTarget: AUTOMATION_BUNDLE_IDS.photos });
}

function buildPhotosStatus(capabilities: string[]): ConnectorStatus {
  if (process.platform !== 'darwin') {
    return {
      connected: false,
      readiness: 'unavailable',
      detailCode: 'platform_unsupported',
      actions: [],
      capabilities,
    };
  }
  if (photosStatusCode === 'ready' && !photosGrantUnconfirmed) {
    return {
      connected: true,
      readiness: 'ready',
      checkedAt: photosCheckedAt,
      detailCode: 'ready',
      actions: ['disconnect', 'remove'],
      capabilities,
    };
  }
  if (photosStatusCode === 'unchecked' || (photosStatusCode === 'ready' && photosGrantUnconfirmed)) {
    return {
      connected: false,
      readiness: 'unchecked',
      detailCode: 'unchecked',
      actions: ['repair_permissions', 'disconnect', 'remove'],
      capabilities,
    };
  }
  if (photosStatusCode === 'photos_unavailable') {
    return {
      connected: false,
      readiness: 'unavailable',
      checkedAt: photosCheckedAt,
      detailCode: 'photos_unavailable',
      actions: ['repair_permissions', 'disconnect', 'remove'],
      capabilities,
    };
  }
  return {
    connected: false,
    readiness: 'failed',
    ...(photosErrorCode ? { errorCode: photosErrorCode } : {}),
    checkedAt: photosCheckedAt,
    detailCode: photosStatusCode,
    actions: ['repair_permissions', 'disconnect', 'remove'],
    capabilities,
  };
}

// AppleScript 不擅长返回结构化数据，约定用 "|" 分隔字段、"\n" 分隔行。
const FIELD_SEPARATOR = ''; // unit separator，避免跟相册名里的 | 冲突
const RECORD_SEPARATOR = '';

interface AlbumInfo {
  name: string;
  count: number;
}

interface MediaItemInfo {
  uuid: string;
  filename: string;
  date: number | null; // ms timestamp
  width: number | null;
  height: number | null;
}

async function probePhotosAccess(options?: { signal?: AbortSignal }): Promise<string | undefined> {
  // 简单的 access probe：调一次 count of every album。
  // 如果用户没授权，AppleScript 会抛错被 catch 标记 failed。
  if (options?.signal?.aborted) return undefined;
  const startEpoch = photosStateEpoch;
  const passiveBeforeProbe = process.platform === 'darwin'
    ? await readAutomationAnswer(AUTOMATION_BUNDLE_IDS.photos)
    : undefined;
  if (options?.signal?.aborted || photosStateEpoch !== startEpoch) return undefined;
  try {
    const output = await runAppleScript([
      'tell application "Photos"',
      '  return count of every album',
      'end tell',
    ]);
    if (options?.signal?.aborted || photosStateEpoch !== startEpoch) return undefined;
    const n = parseInt(output.trim(), 10);
    if (!Number.isFinite(n)) {
      photosStatusCode = 'photos_failed';
      photosErrorCode = undefined;
      photosCheckedAt = Date.now();
      photosGrantUnconfirmed = false;
      photosTimeoutWhileGranted = false;
      photosStateEpoch += 1;
      return describeAppleScriptFailure(NATIVE_APP_NAMES.photos, undefined).message;
    }
    markPhotosReadReady();
    return undefined;
  } catch (err) {
    if (options?.signal?.aborted || photosStateEpoch !== startEpoch) return undefined;
    const { code, message } = recordPhotosScriptFailure(err, passiveBeforeProbe);
    logger.warn('Photos access probe failed', { code, detail: appleScriptFailureLogDetail(err) });
    return message;
  }
}

async function runFreshPhotosProbe(options?: { signal?: AbortSignal }): Promise<{ status: ConnectorStatus; failure?: string }> {
  if (options?.signal?.aborted) {
    return { status: buildPhotosStatus(photosConnector.capabilities) };
  }
  resetPhotosConnectorReadiness();
  const failure = process.platform === 'darwin' ? await probePhotosAccess(options) : undefined;
  return { status: buildPhotosStatus(photosConnector.capabilities), failure };
}

/** Clear cached failure state and force a fresh Photos probe (used only by explicit user/tool probe paths). */
export async function reprobePhotosAccess(options?: { signal?: AbortSignal }): Promise<ConnectorStatus> {
  return (await runFreshPhotosProbe(options)).status;
}

/**
 * Purely passive retry refresh for Photos (never launches Photos.app or prompts):
 * - granted -> ready
 * - denied -> keep failed/not_authorized
 * - undecided or inconclusive (-600 not_running / unavailable) -> clear stale failed cache back to unchecked
 *   so workbenchTurnContext unblocks photo_archive and the actual tool execution performs the fresh probe.
 */
export async function refreshPhotosConnectorAuthorization(options?: {
  signal?: AbortSignal;
}): Promise<ConnectorStatus> {
  if (process.platform !== 'darwin' || options?.signal?.aborted) {
    return buildPhotosStatus(photosConnector.capabilities);
  }
  const startEpoch = photosStateEpoch;
  const passive = await readPassiveAutomationStatus(AUTOMATION_BUNDLE_IDS.photos);
  if (options?.signal?.aborted) {
    return buildPhotosStatus(photosConnector.capabilities);
  }
  applyPhotosPassiveAutomationStatus(passive, {
    expectedEpoch: startEpoch,
    clearFailedOnInconclusive: true,
  });
  return buildPhotosStatus(photosConnector.capabilities);
}

async function withPhotosPermissionTracking<T>(operation: () => Promise<T>): Promise<T> {
  const startEpoch = photosStateEpoch;
  try {
    const result = await operation();
    if (photosStateEpoch === startEpoch) {
      markPhotosReadReady();
    }
    return result;
  } catch (err) {
    if (photosStateEpoch === startEpoch) {
      const { code } = describeAppleScriptFailure(NATIVE_APP_NAMES.photos, err);
      if (code === 'not_authorized' || code === 'awaiting_permission') {
        recordPhotosScriptFailure(err);
      }
    }
    throw err;
  }
}

async function listAlbums(): Promise<AlbumInfo[]> {
  const lines = [
    'tell application "Photos"',
    '  set out to ""',
    '  repeat with anAlbum in every album',
    '    set albumName to name of anAlbum',
    '    set itemCount to count of media items of anAlbum',
    `    set out to out & albumName & "${FIELD_SEPARATOR}" & itemCount & "${RECORD_SEPARATOR}"`,
    '  end repeat',
    '  return out',
    'end tell',
  ];
  const output = await runAppleScript(lines);
  const albums: AlbumInfo[] = [];
  for (const record of output.split(RECORD_SEPARATOR)) {
    const trimmed = record.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(FIELD_SEPARATOR);
    const name = (parts[0] ?? '').trim();
    const count = parseInt((parts[1] ?? '0').trim(), 10);
    if (!name) continue;
    albums.push({ name, count: Number.isFinite(count) ? count : 0 });
  }
  return albums;
}

async function listPhotosInAlbum(payload: Record<string, unknown>): Promise<MediaItemInfo[]> {
  const album = typeof payload.album === 'string' ? payload.album.trim() : '';
  if (!album) {
    throw new Error('list_photos 必须提供 album 字段（相册名）');
  }
  const limitRaw = payload.limit;
  const limit = typeof limitRaw === 'number' && limitRaw > 0 ? Math.floor(limitRaw) : 200;

  const lines = [
    'tell application "Photos"',
    `  set theAlbum to first album whose name is "${escapeAppleScriptString(album)}"`,
    '  set theItems to media items of theAlbum',
    '  set total to count of theItems',
    `  set maxItems to ${limit}`,
    '  if total < maxItems then set maxItems to total',
    '  set out to ""',
    '  repeat with i from 1 to maxItems',
    '    set anItem to item i of theItems',
    '    set itemId to id of anItem',
    '    try',
    '      set itemName to filename of anItem',
    '    on error',
    '      set itemName to ""',
    '    end try',
    '    try',
    '      set itemDate to date of anItem',
    '      set dateString to (year of itemDate as string) & "-" & (month of itemDate as integer as string) & "-" & (day of itemDate as string) & " " & (time string of itemDate)',
    '    on error',
    '      set dateString to ""',
    '    end try',
    '    try',
    '      set itemW to width of anItem',
    '      set itemH to height of anItem',
    '    on error',
    '      set itemW to ""',
    '      set itemH to ""',
    '    end try',
    `    set out to out & itemId & "${FIELD_SEPARATOR}" & itemName & "${FIELD_SEPARATOR}" & dateString & "${FIELD_SEPARATOR}" & itemW & "${FIELD_SEPARATOR}" & itemH & "${RECORD_SEPARATOR}"`,
    '  end repeat',
    '  return out',
    'end tell',
  ];
  const output = await runAppleScript(lines);
  const items: MediaItemInfo[] = [];
  for (const record of output.split(RECORD_SEPARATOR)) {
    const trimmed = record.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(FIELD_SEPARATOR);
    const uuid = (parts[0] ?? '').trim();
    if (!uuid) continue;
    const filename = (parts[1] ?? '').trim();
    const dateStr = (parts[2] ?? '').trim();
    const widthStr = (parts[3] ?? '').trim();
    const heightStr = (parts[4] ?? '').trim();
    items.push({
      uuid,
      filename,
      date: dateStr ? new Date(dateStr).getTime() || null : null,
      width: widthStr ? parseInt(widthStr, 10) : null,
      height: heightStr ? parseInt(heightStr, 10) : null,
    });
  }
  return items;
}

interface ExportResult {
  exportDir: string;
  count: number;
  files: string[];
}

async function exportPhotos(payload: Record<string, unknown>): Promise<ExportResult> {
  const album = typeof payload.album === 'string' ? payload.album.trim() : '';
  const uuidsRaw = payload.uuids;
  const uuids = Array.isArray(uuidsRaw)
    ? uuidsRaw.filter((v): v is string => typeof v === 'string' && v.length > 0)
    : [];

  if (!album && uuids.length === 0) {
    throw new Error('export_photos 必须提供 album 或 uuids 之一');
  }

  // 创建临时目录
  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-archive-'));

  const useOriginals = payload.useOriginals !== false;
  const originalsFlag = useOriginals ? 'with using originals' : 'without using originals';
  const exportDirEscaped = escapeAppleScriptString(exportDir);

  let scriptLines: string[];
  if (uuids.length > 0) {
    // 按 uuid 导出
    const idList = uuids.map((id) => `"${escapeAppleScriptString(id)}"`).join(', ');
    scriptLines = [
      'tell application "Photos"',
      `  set targetItems to {}`,
      `  set candidateIds to {${idList}}`,
      '  repeat with anId in candidateIds',
      '    try',
      '      set end of targetItems to media item id anId',
      '    end try',
      '  end repeat',
      `  export targetItems to (POSIX file "${exportDirEscaped}") ${originalsFlag}`,
      '  return count of targetItems',
      'end tell',
    ];
  } else {
    scriptLines = [
      'tell application "Photos"',
      `  set theAlbum to first album whose name is "${escapeAppleScriptString(album)}"`,
      '  set targetItems to media items of theAlbum',
      `  export targetItems to (POSIX file "${exportDirEscaped}") ${originalsFlag}`,
      '  return count of targetItems',
      'end tell',
    ];
  }

  try {
    const output = await runAppleScript(scriptLines);
    const reported = parseInt(output.trim(), 10);

    // 读 export 目录列文件（递归）
    const files: string[] = [];
    const entries = fs.readdirSync(exportDir, { withFileTypes: true, recursive: true });
    for (const entry of entries as unknown as Array<{ name: string; isFile: () => boolean; parentPath?: string }>) {
      if (entry.isFile?.()) {
        const parent = (entry as { parentPath?: string }).parentPath ?? exportDir;
        files.push(path.join(parent, entry.name));
      }
    }
    return {
      exportDir,
      count: Number.isFinite(reported) ? reported : files.length,
      files,
    };
  } catch (error) {
    try {
      fs.rmSync(exportDir, { recursive: true, force: true });
    } catch (cleanupError) {
      logger.warn('Photos export cleanup failed', { detail: appleScriptFailureLogDetail(cleanupError) });
    }
    throw error;
  }
}

export const photosConnector: Connector = {
  id: 'photos',
  label: 'Photos',
  capabilities: [
    'get_status',
    'probe_access',
    'repair_permissions',
    'list_albums',
    'list_photos',
    'export_photos',
  ],
  getCachedStatus(): ConnectorStatus {
    return buildPhotosStatus(this.capabilities);
  },
  async getStatus(): Promise<ConnectorStatus> {
    if (process.platform === 'darwin') await syncPhotosPassiveAuthorization();
    return buildPhotosStatus(this.capabilities);
  },
  async execute(action: string, payload: Record<string, unknown>): Promise<ConnectorExecutionResult> {
    switch (action) {
      case 'get_status':
        return { data: await this.getStatus() };
      case 'probe_access':
      case 'repair_permissions': {
        const { status, failure } = await runFreshPhotosProbe();
        return {
          data: status,
          summary: failure ?? (status.readiness === 'ready'
            ? (action === 'probe_access' ? 'Photos 自动化权限可用' : 'Photos 权限修复检查通过')
            : 'Photos 权限检查状态已更新，请重新确认'),
        };
      }
      case 'disconnect':
      case 'remove':
        resetPhotosConnectorReadiness();
        return {
          data: await this.getStatus(),
          summary: action === 'disconnect' ? 'Photos connector 已断开。' : 'Photos connector 已移除。',
        };
      case 'list_albums': {
        const albums = await withPhotosPermissionTracking(() => listAlbums());
        return {
          data: albums,
          summary: `Photos 共 ${albums.length} 个相册`,
        };
      }
      case 'list_photos': {
        const photos = await withPhotosPermissionTracking(() => listPhotosInAlbum(payload));
        return {
          data: photos,
          summary: `相册 "${payload.album}" 返回 ${photos.length} 张照片元数据`,
        };
      }
      case 'export_photos': {
        const result = await withPhotosPermissionTracking(() => exportPhotos(payload));
        return {
          data: result,
          summary: `导出 ${result.count} 张照片到 ${result.exportDir}`,
        };
      }
      default:
        throw new Error(`未知 action: ${action}`);
    }
  },
};
