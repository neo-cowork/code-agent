// ============================================================================
// 退出前关闭所有指向主库的 SQLite 连接
// ----------------------------------------------------------------------------
// SQLite 只在**最后一个**连接调用 sqlite3_close 时才 checkpoint 并删掉
// -wal / -shm。少关一个连接，这两个文件就会留在数据目录里 —— 下次启动如果
// 恰好赶上一次大写入（如全库 VACUUM），陈旧 -shm 会被越界映射，直接 SIGBUS
// 崩掉 webServer（2026-07-31 生产事故）。
//
// 所以这里必须列全「持有主库连接的服务」，不是只关 databaseService：
//   - databaseService  —— 主连接
//   - folderTrustService —— 独立 new Database(getUserConfigDir()/code-agent.db)
//
// ⚠️ 新增任何自己 `new Database()` 打开主库的服务时，必须同时在这里登记，
// 否则 -wal/-shm 会重新开始残留，而且这个失败是**静默的**（要到下次启动
// 撞上大写入才炸）。判据：正常退出后数据目录里不该剩 code-agent.db-wal /
// code-agent.db-shm，剩了就是有连接没关。
// ============================================================================

import { existsSync } from 'node:fs';
import type BetterSqlite3 from 'better-sqlite3';

/** 让主库的写连接最后关闭。单个服务失败不阻断其余，也不阻断退出。 */
export async function closeAllDatabaseConnections(platform: NodeJS.Platform = process.platform): Promise<void> {
  try {
    const { closeFolderTrustService } = await import('../host/security/folderTrustService');
    closeFolderTrustService();
  } catch (error) {
    console.warn('[shutdown] folderTrustService close failed:', error);
  }
  try {
    const { getDatabase } = await import('../host/services/core/databaseService');
    const service = getDatabase();
    const db = platform === 'win32' ? service.getDb() : null;
    service.close();
    if (db && !db.readonly && !db.memory && existsSync(db.name + '-wal')) {
      retryWindowsCheckpoint(db);
    }
  } catch (error) {
    console.warn('[shutdown] databaseService close failed:', error);
  }
}

// 当最后一个读者略晚于写者离开时，SQLite 会保留 WAL。复用原生绑定，
// 只重开已有库一次，不等锁、不删除文件。仍有读者时由 SQLite 保留快照。
function retryWindowsCheckpoint(db: BetterSqlite3.Database): void {
  try {
    const Database = db.constructor as typeof BetterSqlite3;
    const writer = new Database(db.name, { fileMustExist: true, timeout: 0 });
    try {
      console.info('[shutdown] Windows WAL checkpoint', writer.pragma('wal_checkpoint(PASSIVE)'));
    } finally {
      writer.close();
    }
  } catch (error) {
    console.warn('[shutdown] Windows WAL checkpoint failed:', error);
  }
}
