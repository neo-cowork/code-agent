// Launch / reclaim helpers for desktop-shell-packaged-smoke.
// 红线：禁止直接 exec *.app/Contents/MacOS/*（沙箱里 AppKit 拿不到 WindowServer 会 abort）。
// 启动只走 LaunchServices（open）；只「读」进程命令行（ps），绝不执行 bundle 内二进制。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { setTimeout } from 'node:timers';

const OPEN_TIMEOUT_MS = 30_000;
const KILL_GRACE_MS = 1000;
const COMMAND_LOG_LIMIT = 180;

export function buildOpenArgv(appPath, dataDir, port) {
  return [
    '-n', '-g', '-j',
    '--env', 'NEO_VERIFY_NO_FOREGROUND=1',
    '--env', `CODE_AGENT_DATA_DIR=${dataDir}`,
    '--env', `CODE_AGENT_WEB_PORT=${port}`,
    '--env', `WEB_PORT=${port}`,
    appPath,
  ];
}

// pids whose command line starts with <appPath>/Contents/MacOS/ (read-only via ps).
export function listAppPids(appPath) {
  const prefix = `${path.join(appPath, 'Contents', 'MacOS')}${path.sep}`;
  let out;
  try {
    out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  } catch {
    return new Set();
  }
  const pids = new Set();
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (m && m[2].startsWith(prefix)) pids.add(Number(m[1]));
  }
  return pids;
}

export function listPortListeners(port) {
  try {
    const out = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' });
    return out.split('\n').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

function resolvePackagedRuntimePaths(appPath) {
  const resourcesRoot = path.join(appPath, 'Contents', 'Resources');
  const legacyRoot = path.join(resourcesRoot, '_up_');
  const root = fs.existsSync(legacyRoot) && fs.statSync(legacyRoot).isDirectory() ? legacyRoot : resourcesRoot;
  return {
    scriptPath: path.join(root, 'dist', 'web', 'webServer.cjs'),
    bundledNodePath: path.join(root, 'dist', 'bundled-node', 'bin', 'node'),
  };
}

function commandStartsWithPath(command, candidate) {
  if (!command.startsWith(candidate)) return false;
  const next = command[candidate.length];
  return next === undefined || /\s/.test(next);
}

function executableBasename(token) {
  return token.split(/[\\/]/).pop() ?? token;
}

function consumeNodeExecutable(command, bundledNodePath) {
  const trimmed = command.trimStart();
  if (commandStartsWithPath(trimmed, bundledNodePath)) {
    return trimmed.slice(bundledNodePath.length).trimStart();
  }
  const firstToken = trimmed.split(/\s+/, 1)[0] ?? '';
  const basename = executableBasename(firstToken).toLowerCase();
  if (basename !== 'node' && basename !== 'node.exe') return null;
  return trimmed.slice(firstToken.length).trimStart();
}

function readProcessCommandLine(pid) {
  try {
    return execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8', timeout: 2000 }).trim();
  } catch {
    return '';
  }
}

function redactAndBoundCommand(command) {
  const flattened = String(command || '<command unavailable>').replace(/[\r\n\t]+/g, ' ');
  const redacted = flattened
    .replace(/(Bearer\s+)\S+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|authorization|token|secret|password|passwd)(?:=|\s+))([^\s"']+)/gi, '$1[redacted]');
  if (redacted.length <= COMMAND_LOG_LIMIT) return redacted;
  return `${redacted.slice(0, COMMAND_LOG_LIMIT - 15)}... [truncated]`;
}

function readProcessStartTime(pid) {
  try {
    return execFileSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8', timeout: 2000 }).trim();
  } catch {
    return '';
  }
}

function canonicalPath(filePath) {
  const resolved = path.resolve(filePath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function readWebServerOwnerRecord(dataDir) {
  if (!dataDir) return null;
  let raw;
  try {
    raw = fs.readFileSync(path.join(dataDir, 'web-server-owner.json'), 'utf8');
  } catch {
    return null;
  }
  if (raw.length > 4096) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.schemaVersion !== 1) return null;
  if (!Number.isInteger(parsed.pid) || parsed.pid <= 0) return null;
  if (!Number.isInteger(parsed.port) || parsed.port <= 0) return null;
  if (typeof parsed.entry !== 'string' || !parsed.entry) return null;
  if (typeof parsed.startTime !== 'string' || !parsed.startTime) return null;
  return parsed;
}

function hasWebServerOwnerEvidence(pid, runtimePaths, dataDir, port) {
  const record = readWebServerOwnerRecord(dataDir);
  if (!record) return false;
  if (record.pid !== pid || record.port !== port) return false;
  if (record.startTime !== readProcessStartTime(pid)) return false;
  return canonicalPath(record.entry) === canonicalPath(runtimePaths.scriptPath);
}

function flattenedPackagedMatchIsAmbiguous(runtimePaths) {
  return /\s/.test(runtimePaths.bundledNodePath) || /\s/.test(runtimePaths.scriptPath);
}

function verifyPackagedWebServerListener(pid, runtimePaths, dataDir, port) {
  const command = readProcessCommandLine(pid);
  if (!command) return { verified: false, command: '', reason: 'process identity unavailable' };
  const rest = consumeNodeExecutable(command, runtimePaths.bundledNodePath);
  if (!rest) return { verified: false, command, reason: 'not a Node process' };
  if (rest.startsWith('-')) return { verified: false, command, reason: 'no packaged webServer entry argument' };
  if (!commandStartsWithPath(rest, runtimePaths.scriptPath)) {
    return { verified: false, command, reason: 'entry is not the packaged Neo webServer entry' };
  }
  if (flattenedPackagedMatchIsAmbiguous(runtimePaths) && !hasWebServerOwnerEvidence(pid, runtimePaths, dataDir, port)) {
    return { verified: false, command, reason: 'flattened command is argv-ambiguous and independent ownership evidence is unavailable' };
  }
  return { verified: true, command, reason: 'verified packaged Neo webServer entry' };
}

export function launchApp(appPath, dataDir, port) {
  if (process.platform !== 'darwin') {
    throw new Error('desktop-shell packaged smoke can only launch a .app on macOS');
  }
  if (!fs.existsSync(appPath)) {
    throw new Error(`Packaged app not found: ${appPath}`);
  }
  const preexistingPids = listAppPids(appPath);
  const openArgv = ['open', ...buildOpenArgv(appPath, dataDir, port)];
  const res = spawnSync(openArgv[0], openArgv.slice(1), { encoding: 'utf8', timeout: OPEN_TIMEOUT_MS });
  const launch = {
    openArgv,
    openExitCode: res.status,
    ...(res.error ? { openError: res.error.message } : {}),
    ...(res.stderr ? { openStderr: String(res.stderr).slice(-2000) } : {}),
  };
  if (res.error || res.status !== 0) {
    throw new Error(`open failed (exit ${res.status ?? 'null'}): ${res.error?.message ?? String(res.stderr || '').trim()}`);
  }
  return { appPath, dataDir, port, preexistingPids, launch };
}

// 只回收「启动后新增的同 bundle 进程」+「LISTEN 在冒烟端口上的进程」；按 pid 集合差，不按进程名。
export async function reclaimLaunchedApp(launched) {
  const current = listAppPids(launched.appPath);
  const targets = new Set([...current].filter((pid) => !launched.preexistingPids.has(pid)));
  const runtimePaths = resolvePackagedRuntimePaths(launched.appPath);
  for (const pid of listPortListeners(launched.port)) {
    if (launched.preexistingPids.has(pid)) continue;
    const identity = verifyPackagedWebServerListener(pid, runtimePaths, launched.dataDir, launched.port);
    if (identity.verified) {
      targets.add(pid);
    } else {
      console.error(`[desktop-shell-smoke] skipping process on port ${launched.port}: PID ${pid}, command: ${redactAndBoundCommand(identity.command)}, reason: ${identity.reason}`);
    }
  }
  targets.delete(process.pid);
  const send = (sig) => {
    for (const pid of targets) {
      try { process.kill(pid, sig); } catch { /* already gone */ }
    }
  };
  send('SIGTERM');
  if (targets.size > 0) {
    await new Promise((resolve) => setTimeout(resolve, KILL_GRACE_MS));
    send('SIGKILL');
  }
  return [...targets];
}
