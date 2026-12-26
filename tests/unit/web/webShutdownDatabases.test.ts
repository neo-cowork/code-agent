vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { closeAllDatabaseConnections } from '../../../src/web/webShutdownDatabases';

const state = vi.hoisted(() => ({ db: null as Database.Database | null, trust: vi.fn(), afterClose: vi.fn() }));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ close: () => { state.db?.close(); state.db = null; state.afterClose(); } }),
}));
vi.mock('../../../src/host/security/folderTrustService', () => ({
  closeFolderTrustService: () => state.trust(),
}));

const dir = mkdtempSync(join(tmpdir(), 'neo-close-'));
let sequence = 0;
const handles: Database.Database[] = [];
function open(file: string, readonly = false) {
  const db = new Database(file, { readonly });
  handles.push(db);
  return db;
}
function checkpoint(file: string) {
  const code = readFileSync('src-tauri/src/windows_checkpoint.cjs', 'utf8');
  return spawnSync(process.execPath, ['-e', code, '--', resolve('node_modules/better-sqlite3'), file]);
}

function setup() {
  const file = join(dir, String(++sequence));
  const db = state.db = open(file);
  db.pragma('journal_mode = WAL');
  db.exec('CREATE TABLE t(x); INSERT INTO t VALUES(1)');
  const reader = open(file, true);
  reader.exec('BEGIN; SELECT * FROM t');
  db.exec('INSERT INTO t VALUES(2)');
  return { db, reader, file };
}
afterEach(() => {
  state.trust.mockReset();
  state.afterClose.mockReset();
  for (const db of handles.splice(0)) if (db.open) db.close();
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

it('leaves checkpoint to the last writable connection and preserves committed rows', async () => {
  const { db, reader, file } = setup();
  let writerOpen = false;
  state.trust.mockImplementation(() => {
    writerOpen = db.open;
    reader.close();
  });
  await closeAllDatabaseConnections();
  expect(writerOpen).toBe(true);
  expect(existsSync(file + '-wal')).toBe(false);
  expect(existsSync(file + '-shm')).toBe(false);
  expect(open(file).prepare('SELECT x FROM t ORDER BY x').pluck().all()).toEqual([1, 2]);
});

it('leaves a live reader and its WAL intact during shutdown', async () => {
  const { reader, file } = setup();
  await closeAllDatabaseConnections();
  expect(checkpoint(file).status).toBe(2);
  expect(existsSync(file + '-wal')).toBe(true);
  expect(reader.prepare('SELECT count(*) FROM t').pluck().get()).toBe(1);
  reader.close();
  expect(open(file).prepare('SELECT count(*) FROM t').pluck().get()).toBe(2);
});

it('allows SQLite to checkpoint if the last reader released immediately after the writer', async () => {
  const { reader, file } = setup();
  let leftWal = false;
  state.afterClose.mockImplementation(() => {
    reader.close();
    leftWal = existsSync(file + '-wal');
  });
  await closeAllDatabaseConnections();
  expect(leftWal).toBe(true);
  expect(checkpoint(file).status).toBe(0);
  expect(existsSync(file + '-wal')).toBe(false);
  expect(existsSync(file + '-shm')).toBe(false);
  expect(open(file).prepare('SELECT count(*) FROM t').pluck().get()).toBe(2);
});

it('never creates a database when no WAL exists', () => {
  const file = join(dir, 'missing');
  expect(checkpoint(file).status).toBe(0);
  expect(existsSync(file)).toBe(false);
});

it('does not replace a missing database with a fresh one even if an orphan WAL remains', () => {
  const file = join(dir, 'missing-after-rename');
  writeFileSync(file + '-wal', 'leftover');
  const result = checkpoint(file);
  expect(result.status).toBe(1);
  expect(result.stderr.toString()).toContain('SQLITE_CANTOPEN');
  expect(result.stderr.toString()).not.toContain(dir);
  expect(existsSync(file)).toBe(false);
  expect(readFileSync(file + '-wal', 'utf8')).toBe('leftover');
});

it('uses the bounded child reap path before returning to the installer', () => {
  const source = readFileSync('src-tauri/src/windows_checkpoint.rs', 'utf8');
  expect(source).toMatch(/Command::new\(node\)[\s\S]*\.spawn\(\)[\s\S]*resident_host::wait_then_force_kill\(&mut child,/);
});
