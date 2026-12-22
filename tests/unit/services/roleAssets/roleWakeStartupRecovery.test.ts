import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { runStartupSweeps } from '../../../../src/web/startupSweeps';

vi.unmock('better-sqlite3');
const getDb = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/services/core/databaseService', () => ({ getDatabase: () => ({ getDb }) }));
vi.mock('../../../../src/host/lsp/processOwnership', () => ({ cleanupOwnedLanguageServersAfterDaemonLock: vi.fn() }));
vi.mock('../../../../src/host/loop/loopStartupRecovery', () => ({ markInterruptedLoops: () => 0 }));
vi.mock('../../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery', () => ({
  recoverInterruptedSessionCommandTasks: () => 0,
}));
vi.mock('../../../../src/host/agent/runtime/workDirectoryMaterializer', () => ({
  sweepOrphanMetadataOnlyWorkDirectories: async () => undefined,
}));
vi.mock('../../../../src/host/loop/loopOwnership', async (original) => {
  const ownership = await original<typeof import('../../../../src/host/loop/loopOwnership')>();
  return {
    ...ownership,
    resolveLoopOwnerLiveness: (owner: Parameters<typeof ownership.resolveLoopOwnerLiveness>[0]) =>
      ownership.resolveLoopOwnerLiveness(owner, { isPidAlive: pid => pid === 2, readProcessIdentity: () => null }),
  };
});

it('settles only dead running wakes once through web startup', async () => {
  const db = new Database(':memory:');
  getDb.mockReturnValue(db);
  try {
    db.exec('CREATE TABLE session_automations (id TEXT PRIMARY KEY, type TEXT, status TEXT, config_json TEXT, updated_at INTEGER)');
    const add = db.prepare('INSERT INTO session_automations VALUES (?, ?, ?, ?, 1)');
    const config = (pid?: number) => JSON.stringify({ roleId: 'digest', ownerProcess: pid ? { pid } : undefined });
    add.run('dead', 'role_wake', 'running', config(1));
    add.run('alive', 'role_wake', 'running', config(2));
    add.run('legacy', 'role_wake', 'running', config());
    add.run('finished', 'role_wake', 'completed', config(1));
    add.run('other', 'loop', 'running', config(1));
    const logger = { info: vi.fn(), warn: vi.fn() };
    const rows = () => db.prepare('SELECT * FROM session_automations ORDER BY id').all();
    const before = rows();
    await runStartupSweeps(logger);
    const after = rows();
    expect(after[0]).toMatchObject({ id: 'alive', status: 'running' });
    expect(after[1]).toMatchObject({
      id: 'dead', status: 'failed', config_json: JSON.stringify({ roleId: 'digest', interruptedByRestart: true }),
    });
    expect(after.filter((_, i) => i !== 1)).toEqual(before.filter((_, i) => i !== 1));
    await runStartupSweeps(logger);
    expect(rows()).toEqual(after);
    expect(logger.info).toHaveBeenCalledExactlyOnceWith('Marked 1 interrupted role wake(s) at startup');
    expect(logger.warn).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});
