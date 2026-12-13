// Run with npx tsx scripts/inspect/replay-observation-stall.ts
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { AntiPatternDetector } from '../../src/host/agent/antiPattern/detector';
import { collectGuardStepResults } from '../../src/host/agent/runtime/doomLoopGuard';
import { ObservationStallGuard } from '../../src/host/agent/runtime/observationStallGuard';

type RecordedMessage = Parameters<typeof collectGuardStepResults>[0][number];

function safeTitle(title: string): string {
  return title.replace(/(?:data:|https?:|\S*[/\\]|--|\{|\[|\w+=).*$/is, '[redacted]')
    .replace(/[\r\n]/g, ' ').replace(/\S+@\S+|[\w-]{30,}/g, '[redacted]');
}

function replay(db: DatabaseSync): void {
  const ctx = { antiPatternDetector: new AntiPatternDetector() };
  const hits = new Map<string, { title: string; tools: string[] }>();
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
  const end = Date.now();
  for (const row of rows.iterate(end - 30 * 86400000, end)) {
    time = Number(row.timestamp);
    const id = String(row.session_id);
    if (session !== id || row.role === 'user' || (row.role === 'assistant' && !row.tool_calls)) {
      guard.reset();
      session = id;
      tools = [];
      assistant = undefined;
    }
    if (row.role === 'assistant' && row.tool_calls) {
      assistant = { role: 'assistant', toolCalls: JSON.parse(String(row.tool_calls)) };
    }
    if (row.role !== 'tool' || !row.tool_results) continue;
    const tool = { role: 'tool', toolResults: JSON.parse(String(row.tool_results)) };
    const calls = collectGuardStepResults(assistant ? [assistant, tool] : [tool], 0);
    for (const call of calls) tools.push(/^[\w.-]+$/.test(call.name) ? call.name : '[unknown]');
    if (guard.record(ctx, calls) && !hits.has(id)) {
      hits.set(id, { title: safeTitle(String(row.title)), tools: tools.slice() });
    }
  }
  console.log('Triggering sessions:', hits.size);
  for (const hit of hits.values()) console.log(JSON.stringify(hit));
}

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'observation-stall-'));
  const file = join(dir, 'snapshot.db');
  try {
    const source = new DatabaseSync(join(homedir(), '.code-agent', 'code-agent.db'), { readOnly: true });
    try { await backup(source, file); } finally { source.close(); }
    const db = new DatabaseSync(file, { readOnly: true });
    try { replay(db); } finally { db.close(); }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

void main();
