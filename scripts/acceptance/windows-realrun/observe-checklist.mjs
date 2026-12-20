// Subscribe before submitting the skill. Only persist the seeded task's execution receipts.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';

const [root, dataDir, output, sessionId] = process.argv.slice(2);
async function connect() {
  for (const dir of [root, dataDir]) {
    const file = path.join(dir, '.dev-token');
    if (!fs.existsSync(file)) continue;
    const token = fs.readFileSync(file, 'utf8').trim();
    if (!/^[a-f0-9-]{36}$/i.test(token)) continue;
    const res = await globalThis.fetch('http://127.0.0.1:8180/api/events', {
      headers: { Authorization: `Bearer ${token}` }, redirect: 'error',
      signal: globalThis.AbortSignal.timeout(120000),
    });
    if (res.ok) return res.body;
    await res.body?.cancel();
  }
  throw new Error('Observer connection failed');
}

try {
  const stream = await connect();
  fs.writeFileSync(output, '', { flag: 'wx' });
  for await (const line of createInterface({ input: Readable.fromWeb(stream) })) {
    if (!line.startsWith('data:')) continue;
    const { channel, args } = JSON.parse(line.slice(5));
    if (channel !== 'agent:event' || args?.sessionId !== sessionId) continue;
    if (!['task_start', 'turn_start', 'tool_call_start', 'tool_call_end', 'permission_request'].includes(args.type)) continue;
    fs.appendFileSync(output, JSON.stringify({ at: Date.now(), event: args }) + '\n');
  }
} catch {
  // Host shutdown also disconnects this observer. Missing receipts fail the scenario.
  process.exitCode = 1;
}
