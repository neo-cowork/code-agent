// Run with npx tsx scripts/inspect/replay-observation-stall.ts [--end <ISO time>] [--db <path>]...
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { CONFIG_DIR_NEW } from '../../src/shared/constants/configDir';
import { AntiPatternDetector } from '../../src/host/agent/antiPattern/detector';
import { collectGuardStepResults } from '../../src/host/agent/runtime/doomLoopGuard';
import { ObservationStallGuard } from '../../src/host/agent/runtime/observationStallGuard';

type RecordedMessage = Parameters<typeof collectGuardStepResults>[0][number];

type Hit = { title: string; tools: string[]; nextStepBlocked: boolean | null };

function safeTitle(title: string): string {
  return title.replace(/(?:data:|https?:|\S*[/\\]|--|\{|\[|\w+=).*$/is, '[redacted]')
    .replace(/[\r\n]/g, ' ').replace(/\S+@\S+|[\w-]{30,}/g, '[redacted]');
}

function replay(db: DatabaseSync, end: number): void {
  const ctx = { antiPatternDetector: new AntiPatternDetector() };
  const hits = new Map<string, Hit>();
  let pending: Hit | undefined;
  let time = 0;
  const guard = new ObservationStallGuard(() => time);
  let session = '';
  let tools: string[] = [];
  let assistant: RecordedMessage | undefined;
  const rows = db.prepare(`
    SELECT session_id, title, role, timestamp, tool_calls, tool_results
    FROM messages m JOIN sessions s ON s.id = m.session_id
    WHERE timestamp BETWEEN ? AND ?
    ORDER BY session_id, timestamp, m.rowid
  `);
  for (const row of rows.iterate(end - 30 * 86400000, end)) {
    time = Number(row.timestamp);
    const id = String(row.session_id);
    if (session !== id || row.role === 'user' || (row.role === 'assistant' && !row.tool_calls)) {
      pending = undefined;
      guard.reset();
      session = id;
      tools = [];
      assistant = undefined;
    }
    if (row.role === 'assistant' && row.tool_calls) {
      const toolCalls: NonNullable<RecordedMessage['toolCalls']> = JSON.parse(String(row.tool_calls));
      if (pending && toolCalls.length) {
        pending.nextStepBlocked = guard.blocks(ctx, [...toolCalls]);
        pending = undefined;
      }
      assistant = { role: 'assistant', toolCalls };
    }
    if (row.role !== 'tool' || !row.tool_results) continue;
    const tool = { role: 'tool', toolResults: JSON.parse(String(row.tool_results)) };
    const calls = collectGuardStepResults(assistant ? [assistant, tool] : [tool], 0);
    for (const call of calls) tools.push(/^[\w.-]+$/.test(call.name) ? call.name : '[unknown]');
    if (guard.record(ctx, calls) && !hits.has(id)) {
      pending = { title: safeTitle(String(row.title)), tools: tools.slice(), nextStepBlocked: null };
      hits.set(id, pending);
    }
  }
  console.log('Triggering sessions:', hits.size);
  for (const [id, hit] of hits) {
    console.log(JSON.stringify({ ...hit, testId: id.startsWith('test-') }));
  }
}

async function replaySnapshot(path: string, end: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'observation-stall-'));
  const file = join(dir, 'snapshot.db');
  try {
    const source = new DatabaseSync(path, { readOnly: true });
    try {
      // Pin a read snapshot so concurrent writes cannot restart a large backup.
      source.exec('BEGIN; SELECT count(*) FROM sqlite_schema');
      await backup(source, file, { rate: 4096 });
    } finally {
      source.close();
    }
    const db = new DatabaseSync(file, { readOnly: true });
    try { replay(db, end); } finally { db.close(); }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { end: { type: 'string' }, db: { type: 'string', multiple: true } } });
  const databases = values.db ?? [join(homedir(), CONFIG_DIR_NEW, 'code-agent.db')];
  const end = values.end === undefined ? Date.now() : Date.parse(values.end);
  if (!Number.isFinite(end)) throw new Error('Expected --end <ISO time>');
  for (const [index, path] of databases.entries()) {
    if (databases.length > 1) console.log('Database', index + 1);
    await replaySnapshot(path, end);
  }
}

void main();
