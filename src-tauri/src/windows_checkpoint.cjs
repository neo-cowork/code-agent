// Embedded in the shell. The host has exited, so all its native handles are gone.
// Only SQLite decides whether removing the WAL is safe. Never remove it ourselves.
const fs = require('node:fs');
const [binding, file] = process.argv.slice(1);
if (fs.existsSync(file + '-wal')) {
  try {
    const Database = require(binding);
    const writer = new Database(file, { fileMustExist: true, timeout: 0 });
    try {
      writer.pragma('wal_checkpoint(PASSIVE)');
    } finally {
      writer.close();
    }
    if (fs.existsSync(file + '-wal') || fs.existsSync(file + '-shm')) process.exitCode = 2;
  } catch (error) {
    // No paths or SQL in shutdown diagnostics.
    console.error('[shutdown] SQLite checkpoint failed', error.code ?? 'UNKNOWN');
    process.exitCode = 1;
  }
}
