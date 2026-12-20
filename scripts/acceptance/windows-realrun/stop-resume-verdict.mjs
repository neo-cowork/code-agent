// Report measurements even when the caller must stop before relaunch.
// Only read the disk inventory when the caller has finished enumerating it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const [dir, shell, host, phase] = process.argv.slice(2);
const read = name => JSON.parse(readFileSync(join(dir, name), 'utf8'));
const samples = read('timeline.json').slice(2);
if (!['exit', 'directory'].includes(phase) || samples.length !== 10 ||
    samples.some((s, i) => s.second !== i + 1 || !s.tasklist.some(line => /^"[^"]+","\d+",/.test(line)))) {
  throw new Error('Incomplete shutdown samples');
}
const present = (s, pid) => s.processes.some(p => p.pid === Number(pid)) ||
  s.tasklist.some(line => /^"[^"]+","(\d+)",/.exec(line)?.[1] === pid);
const exited = pid => samples.slice(-2).every(s => !present(s, pid));
const firstGone = samples.findIndex(s => !present(s, shell) && !present(s, host));
const finalBytes = samples.at(-1).bytes;
const stable = samples.slice(firstGone < 0 ? -2 : Math.min(firstGone, 8));
console.log(JSON.stringify({
  shellExited: exited(shell),
  hostExited: exited(host),
  finalBytes,
  growthStopped: stable.every(s => s.bytes === finalBytes),
  noSidecars: phase === 'directory'
    ? !read('before-reopen.json').files.some(file => /\.db-(wal|shm)$/i.test(file))
    : null,
}));
