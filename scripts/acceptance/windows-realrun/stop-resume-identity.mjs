import { isDeepStrictEqual as equal } from 'node:util';
import { Buffer } from 'node:buffer';

export function requireProof(condition, message) {
  if (!condition) throw new Error(message);
}

export function verifyTimeline(samples, obs, result, common, checklist) {
  const r = result.stopResume;
  const pids = [r.shellPid, r.hostPid];
  requireProof(samples.length === 12 && Number.isSafeInteger(obs.clickedAt), 'missing one-second samples');
  const first = samples[0];
  const last = samples.at(-1);
  requireProof(first.at < samples[1].at && samples[1].at <= obs.clickedAt && obs.clickedAt - samples[1].at < 2000 &&
    first.bytes > 0 && first.bytes < samples[1].bytes, 'no active growth immediately before quit');
  const lines = checklist.split('\n');
  requireProof(lines.shift() === '# Release checklist' && lines.pop() === '' && lines.length > 0 && lines.length < 60 &&
    lines.every((s, i) => s === `${i + 1}. MNOTE-4821 keyboard shortcut check`) &&
    Buffer.byteLength(checklist) === last.bytes && last.bytes === r.finalBytes, 'wrong or naturally completed checklist');
  const gone = new Set();
  let stable;
  for (const [index, sample] of samples.entries()) {
    const { second, at, bytes, processes, tasklist } = sample;
    requireProof(second === index - 1 && Number.isSafeInteger(at) && Number.isSafeInteger(bytes) &&
      (index === 0 || bytes >= samples[index - 1].bytes) &&
      (second <= 0 || Math.abs(at - obs.clickedAt - second * 1000) < 400), 'invalid timeline cadence or byte count');
    const rows = tasklist.map(line => line.match(/^"([^"]+)","(\d+)","/)).filter(Boolean);
    requireProof(rows.length && Array.isArray(processes) && processes.every(p => pids.includes(p.pid)), 'invalid tasklist or CIM');
    for (const pid of pids) {
      const identity = first.processes.find(p => p.pid === pid);
      const row = rows.find(m => Number(m[2]) === pid);
      const proc = processes.find(p => p.pid === pid);
      requireProof(identity && Number.isFinite(Date.parse(identity.started)) &&
        (pid === r.hostPid ? /^node\.exe$/i : /^(Agent Neo|code-agent-tauri)\.exe$/i).test(identity.image),
      'invalid owned identity');
      if (row || proc) {
        requireProof(!gone.has(pid) && row?.[1] === identity.image &&
          (equal(proc, identity) || (second > 0 && !proc)), 'tasklist and PID identity disagree');
      } else {
        requireProof(second > 0, 'missing pre-quit PID');
        gone.add(pid);
      }
    }
    if (gone.size === 2) {
      stable ??= bytes;
      requireProof(stable === bytes, 'file grew after exit');
    }
    if (second >= 9) requireProof(gone.size === 2, 'owned process survived');
  }
  requireProof(!common.postStopTasklistRows.some(row => pids.includes(row.pid)) &&
    r.shellExited === true && r.hostExited === true && r.growthStopped === true, 'exit verdict mismatch');
}
