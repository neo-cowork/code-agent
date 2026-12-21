// ============================================================================
// Doctor Check - Environment / Database / Config / Disk
// 从原 src/host/ipc/doctor.ipc.ts 抽出，逻辑保持一致
// ============================================================================

import { existsSync } from 'fs';
import { stat } from 'fs/promises';
import { join } from 'path';
import { DOCTOR_FIX_CODES } from '../../../shared/constants/doctor';
import { SQLITE_INTEGRITY } from '../../../shared/constants/database';
import { getUserConfigDir } from '../../config/configPaths';
import { describeIntegrityCheckStatus } from '../../services/core/database/integrityGate';
import { getLedgerCorruptionStreak } from '../../services/core/database/ledgerCorruptionMonitor';
import { describeBackupStatus } from '../../services/infra/dbBackup';
import type { DoctorItem } from '../types';
import { doctorCopy } from '../i18n/doctorCopy';

const REQUIRED_SESSION_COLUMNS = ['id', 'title', 'is_deleted', 'is_archived'] as const;

export function checkNodeVersion(): DoctorItem {
  const { names, environment: copy } = doctorCopy();
  const version = process.version;
  const major = parseInt(version.slice(1).split('.')[0], 10);
  const isPass = major >= 18;
  return {
    category: 'environment',
    name: names.nodeVersion,
    status: isPass ? 'pass' : 'fail',
    message: `Node.js ${version}`,
    details: isPass ? undefined : 'Requires Node.js >= 18',
    suggestion: isPass ? undefined : copy.upgradeNode,
    fix: isPass ? undefined : { code: DOCTOR_FIX_CODES.OPEN_RUNTIME_HELP },
  };
}

export function checkConfigDir(): DoctorItem {
  const { names, environment: copy } = doctorCopy();
  const configDir = getUserConfigDir();
  const exists = existsSync(configDir);
  return {
    category: 'config',
    name: names.configDir,
    status: exists ? 'pass' : 'warn',
    message: exists ? copy.folderFound : copy.folderMissing,
    details: configDir,
    includeDetailsInText: exists,
    suggestion: exists ? undefined : copy.configDirAutoCreated,
    fix: exists ? undefined : { code: DOCTOR_FIX_CODES.OPEN_DATA_DIRECTORY },
  };
}

export async function checkDatabase(): Promise<DoctorItem> {
  const { names, environment: copy } = doctorCopy();
  const dbPath = join(getUserConfigDir(), 'code-agent.db');
  if (!existsSync(dbPath)) {
    return {
      category: 'database',
      name: names.database,
      status: 'warn',
      message: copy.databaseMissing,
      details: dbPath,
      suggestion: copy.databaseAutoCreated,
    };
  }
  try {
    const stats = await stat(dbPath);
    const sizeMB = (stats.size / (1024 * 1024)).toFixed(1);
    const { getDatabase } = await import('../../services/core/databaseService');
    const database = getDatabase();
    const db = database.getDb();
    if (!db) {
      return {
        category: 'database',
        name: names.database,
        status: 'warn',
        message: `${sizeMB} MB · ${copy.databaseUnchecked}`,
        details: dbPath,
        suggestion: copy.databaseNotReady,
      };
    }
    const columns = db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name?: unknown }>;
    const columnNames = new Set(
      columns.map((column) => column.name).filter((name): name is string => typeof name === 'string'),
    );
    const missingColumns = REQUIRED_SESSION_COLUMNS.filter((column) => !columnNames.has(column));
    const backupStatus = describeBackupStatus(dbPath);
    const integrityStatus = describeIntegrityCheckStatus(getUserConfigDir());
    const readonly = typeof database.isDegradedMode === 'function' && database.isDegradedMode();
    const ledgerCorrupt = getLedgerCorruptionStreak();
    const extras = `backups ${backupStatus} · quick_check ${integrityStatus} · mode ${readonly ? 'readonly' : 'normal'} · ledger_corrupt ${ledgerCorrupt}`;
    if (missingColumns.length > 0) {
      return {
        category: 'database',
        name: names.database,
        status: 'fail',
        message: `${sizeMB} MB · ${copy.needsRepair}`,
        details: `${dbPath}\n${extras}\nsessions schema missing: ${missingColumns.join(', ')}`,
        includeDetailsInText: true,
        suggestion: copy.restartForMigration,
        fix: { code: DOCTOR_FIX_CODES.OPEN_DATA_DIRECTORY },
      };
    }
    const integrityFailed = integrityStatus.startsWith('failed')
      || integrityStatus === 'unrecoverable'
      || readonly
      || ledgerCorrupt >= SQLITE_INTEGRITY.LEDGER_CORRUPTION_THRESHOLD;
    return {
      category: 'database',
      name: names.database,
      status: integrityFailed ? 'warn' : 'pass',
      message: `${sizeMB} MB · ${readonly ? copy.readOnly : integrityFailed ? copy.needsRepair : copy.normal}`,
      details: `${dbPath}\n${extras}`,
      includeDetailsInText: true,
      suggestion: integrityFailed
        ? readonly
          ? copy.readOnlySuggestion
          : copy.restoreSuggestion
        : undefined,
    };
  } catch (err) {
    return {
      category: 'database',
      name: names.database,
      status: 'fail',
      message: copy.databaseUnreadable,
      details: `${dbPath}\n${err instanceof Error ? err.message : String(err)}`,
      suggestion: copy.checkDatabasePermissions,
      fix: { code: DOCTOR_FIX_CODES.OPEN_DATA_DIRECTORY },
    };
  }
}

export async function checkDiskUsage(): Promise<DoctorItem> {
  const { names, environment: copy } = doctorCopy();
  const configDir = getUserConfigDir();
  if (!existsSync(configDir)) {
    return {
      category: 'disk',
      name: names.diskUsage,
      status: 'pass',
      message: copy.folderMissing,
      details: configDir,
    };
  }
  try {
    await stat(configDir);
    return {
      category: 'disk',
      name: names.configDirSize,
      status: 'pass',
      message: copy.checked,
      details: configDir,
    };
  } catch {
    return {
      category: 'disk',
      name: names.diskUsage,
      status: 'warn',
      message: copy.diskUnavailable,
      details: configDir,
      suggestion: copy.checkConfigDirAccess,
      fix: { code: DOCTOR_FIX_CODES.OPEN_DATA_DIRECTORY },
    };
  }
}
