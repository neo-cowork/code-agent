import { describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { createCliIndexes, createCliTables, migrateCliSessionsTable } from '../../../src/cli/cliDatabaseSchema';
import { createCliLedgerSink } from '../../../src/cli/cliLedgerSink';

describe('CLI 账本 schema', () => {
  it('建表与迁移可幂等重跑，并补齐 origin/wait_ms/tool_call_id', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`
        CREATE TABLE permission_decisions (
          id INTEGER PRIMARY KEY, session_id TEXT, tool_name TEXT, summary TEXT, final_outcome TEXT,
          history_outcome TEXT, reason TEXT, duration_ms INTEGER, recorded_at INTEGER, trace_json TEXT
        );
        CREATE TABLE tool_execution_events (
          id INTEGER PRIMARY KEY, execution_id TEXT, session_id TEXT, tool_name TEXT, summary TEXT,
          params_json TEXT, phase TEXT, status TEXT, error TEXT, recorded_at INTEGER
        );
      `);
      // 与 CLIDatabaseService.initialize 同序（tables → migrate → indexes），并重跑一遍验幂等
      createCliTables(db);
      migrateCliSessionsTable(db);
      createCliIndexes(db);
      createCliTables(db);
      migrateCliSessionsTable(db);
      createCliIndexes(db);
      const decisionColumns = db.prepare('PRAGMA table_info(permission_decisions)').all().map((row) => (row as { name: string }).name);
      const executionColumns = db.prepare('PRAGMA table_info(tool_execution_events)').all().map((row) => (row as { name: string }).name);
      expect(decisionColumns).toEqual(expect.arrayContaining(['origin', 'wait_ms']));
      expect(executionColumns).toEqual(expect.arrayContaining(['origin', 'tool_call_id', 'replay_safety']));

      const sink = createCliLedgerSink({ getDb: () => db });
      sink.appendToolExecutionBegin({
        executionId: 'exec-cli-1',
        sessionId: 'sess-cli-1',
        toolName: 'mail',
        summary: 'list_accounts',
        params: { action: 'list_accounts' },
        origin: 'cli',
        toolCallId: 'call-cli-1',
        replaySafety: 'automatic',
        recordedAt: 1_700_000_000_000,
      });
      const row = db.prepare('SELECT execution_id, tool_call_id, replay_safety, phase FROM tool_execution_events WHERE execution_id = ?')
        .get('exec-cli-1') as { execution_id: string; tool_call_id: string | null; replay_safety: string | null; phase: string } | undefined;
      expect(row).toEqual({
        execution_id: 'exec-cli-1',
        tool_call_id: 'call-cli-1',
        replay_safety: 'automatic',
        phase: 'begin',
      });
    } finally {
      db.close();
    }
  });
});
