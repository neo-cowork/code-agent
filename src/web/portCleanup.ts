import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { verifyWebServerOwnerRecord } from './webServerOwner';

type PortCleanupOptions = {
  currentPid?: string;
  dataDir?: string;
  expectedEntry?: string;
  exec?: (file: string, args: string[]) => string;
  log?: (message: string) => void;
  wait?: (ms: number) => Promise<void>;
};

type Exec = (file: string, args: string[]) => string;

type LexToken = {
  text: string;
  start: number;
};

type EntryScan =
  | { kind: 'entry'; rest: string }
  | { kind: 'not-node' }
  | { kind: 'no-entry' };

const COMMAND_UNAVAILABLE = '<command unavailable>';
const COMMAND_LOG_LIMIT = 180;

const defaultExec = (file: string, args: string[]): string => (
  execFileSync(file, args, { encoding: 'utf-8' })
);

function readCommand(pid: string, exec: Exec): string | null {
  try {
    return exec('ps', ['-p', pid, '-o', 'command=']).trim() || null;
  } catch {
    return null;
  }
}

function redactAndBoundCommand(command: string): string {
  const flattened = command.replace(/[\r\n\t]+/g, ' ');
  const redacted = flattened
    .replace(/(Bearer\s+)\S+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|authorization|token|secret|password|passwd)(?:=|\s+))([^\s"']+)/gi, '$1[redacted]');
  if (redacted.length <= COMMAND_LOG_LIMIT) return redacted;
  return `${redacted.slice(0, COMMAND_LOG_LIMIT - 15)}... [truncated]`;
}

function lexCommand(command: string): LexToken[] {
  const tokens: LexToken[] = [];
  let index = 0;
  while (index < command.length) {
    while (index < command.length && /\s/.test(command[index])) index += 1;
    if (index >= command.length) break;
    const start = index;
    let text = '';
    let quote: string | null = null;
    while (index < command.length && (quote !== null || !/\s/.test(command[index]))) {
      const char = command[index];
      if (quote !== null) {
        if (char === quote) {
          quote = null;
        } else {
          text += char;
        }
        index += 1;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        index += 1;
        continue;
      }
      if (char === '\\' && index + 1 < command.length) {
        text += command[index + 1];
        index += 2;
        continue;
      }
      text += char;
      index += 1;
    }
    tokens.push({ text, start });
  }
  return tokens;
}

function executableBasename(token: string): string {
  return token.split(/[\\/]/).pop() ?? token;
}

function isNodeExecutable(token: string): boolean {
  const basename = executableBasename(token).toLowerCase();
  return basename === 'node' || basename === 'node.exe' || basename === 'nodejs' || basename === 'nodejs.exe';
}

function scanNodeEntry(command: string): EntryScan {
  const tokens = lexCommand(command);
  if (tokens.length === 0 || !isNodeExecutable(tokens[0].text)) return { kind: 'not-node' };

  // Any option other than the explicit `--` delimiter fails closed. Node has
  // options whose values are separate argv items; scanning past an unrecognized
  // one could mistake that value for the script entry.
  let index = 1;
  if (tokens[index]?.text === '--') {
    index += 1;
  } else if (tokens[index]?.text.startsWith('-')) {
    return { kind: 'no-entry' };
  }

  if (index >= tokens.length || tokens[index].text === '-') return { kind: 'no-entry' };
  return { kind: 'entry', rest: command.slice(tokens[index].start) };
}

function matchCandidateAtEntryStart(rest: string, candidate: string): string | null {
  if (!candidate) return null;
  const text = rest.trimStart();
  for (const quote of ['"', "'"]) {
    const quoted = `${quote}${candidate}${quote}`;
    if (text.startsWith(quoted)) {
      const next = text[quoted.length];
      if (!next || /\s/.test(next)) return candidate;
    }
  }
  if (!text.startsWith(candidate)) return null;
  const next = text[candidate.length];
  return !next || /\s/.test(next) ? candidate : null;
}

function canonicalPath(filePath: string): string {
  const resolved = path.resolve(filePath);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

function readProcessStartTime(pid: string, exec: Exec): string | null {
  try {
    return exec('ps', ['-p', pid, '-o', 'lstart=']).trim() || null;
  } catch {
    return null;
  }
}

function verifyFlattenedEntryMatch(input: {
  operand: string;
  pid: string;
  port: number;
  dataDir: string | undefined;
  expectedEntry: string;
  exec: Exec;
}): { verified: boolean; reason: string } {
  if (!/\s/.test(input.operand)) {
    return { verified: true, reason: 'verified Neo server entry' };
  }
  const processStartTime = readProcessStartTime(input.pid, input.exec);
  if (verifyWebServerOwnerRecord({
    dataDir: input.dataDir,
    pid: input.pid,
    port: input.port,
    expectedEntry: input.expectedEntry,
    processStartTime,
  })) {
    return { verified: true, reason: 'verified Neo server entry and ownership record' };
  }
  return {
    verified: false,
    reason: 'flattened command is argv-ambiguous and independent ownership evidence is unavailable',
  };
}

function readProcessCwd(pid: string, exec: Exec): string | null {
  try {
    const output = exec('lsof', ['-a', '-p', pid, '-d', 'cwd', '-Fn']);
    const line = output.split(/\r?\n/).find((entry) => entry.startsWith('n') && entry.length > 1);
    return line ? line.slice(1) : null;
  } catch {
    return null;
  }
}

function isAbsolutePath(filePath: string): boolean {
  return path.isAbsolute(filePath) || /^[A-Za-z]:[\\/]/.test(filePath) || filePath.startsWith('\\\\');
}

function relativeCandidates(expectedVariants: string[], cwd: string): string[] {
  const cwdVariants = unique([path.resolve(cwd), canonicalPath(cwd)]);
  const candidates: string[] = [];
  for (const cwdVariant of cwdVariants) {
    for (const expected of expectedVariants) {
      const relative = path.relative(cwdVariant, expected);
      if (!relative || isAbsolutePath(relative)) continue;
      candidates.push(relative, `./${relative}`);
    }
  }
  return unique(candidates).sort((a, b) => b.length - a.length);
}

function samePath(left: string, right: string): boolean {
  return path.resolve(left) === path.resolve(right) || canonicalPath(left) === canonicalPath(right);
}

function verifyNeoEntry(command: string, pid: string, port: number, expectedEntry: string | undefined, dataDir: string | undefined, exec: Exec): { verified: boolean; reason: string } {
  if (!expectedEntry?.trim()) {
    return { verified: false, reason: 'expected Neo server entry unavailable' };
  }
  const scanned = scanNodeEntry(command);
  if (scanned.kind === 'not-node') return { verified: false, reason: 'not a Node process' };
  if (scanned.kind === 'no-entry') return { verified: false, reason: 'no Node script entry argument' };

  const expectedResolved = path.resolve(expectedEntry);
  const expectedCanonical = canonicalPath(expectedResolved);
  const expectedVariants = unique([expectedResolved, expectedCanonical]);
  const absoluteCandidates = expectedVariants.sort((a, b) => b.length - a.length);
  for (const candidate of absoluteCandidates) {
    const operand = matchCandidateAtEntryStart(scanned.rest, candidate);
    if (operand) return verifyFlattenedEntryMatch({ operand, pid, port, dataDir, expectedEntry: candidate, exec });
  }

  const firstToken = lexCommand(scanned.rest)[0]?.text ?? '';
  if (isAbsolutePath(firstToken)) {
    return { verified: false, reason: 'entry is not the expected Neo server entry' };
  }

  const cwd = readProcessCwd(pid, exec);
  if (cwd) {
    for (const candidate of relativeCandidates(expectedVariants, cwd)) {
      const operand = matchCandidateAtEntryStart(scanned.rest, candidate);
      if (!operand) continue;
      const resolvedOperand = path.resolve(cwd, operand);
      if (expectedVariants.some((expected) => samePath(resolvedOperand, expected))) {
        return verifyFlattenedEntryMatch({ operand, pid, port, dataDir, expectedEntry: resolvedOperand, exec });
      }
    }
  }
  if (executableBasename(firstToken) !== executableBasename(expectedResolved)) {
    return { verified: false, reason: 'entry is not the expected Neo server entry' };
  }
  if (!cwd) {
    return { verified: false, reason: 'process cwd unavailable for relative entry' };
  }
  return { verified: false, reason: 'entry is not the expected Neo server entry' };
}

function parseListenerPids(output: string, currentPid: string): string[] {
  const seen = new Set<string>();
  const pids: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const pid = line.trim();
    if (!/^\d+$/.test(pid) || pid === '0' || pid === currentPid || seen.has(pid)) continue;
    seen.add(pid);
    pids.push(pid);
  }
  return pids;
}

function logSkipped(port: number, pid: string, command: string, reason: string, log: (message: string) => void): void {
  log(`  Skipping process on port ${port}: PID ${pid}, command: ${command}, reason: ${reason}`);
}

/** Kill only verified leftover Neo webServer listeners on the target port. */
export async function killPortHolder(port: number, {
  currentPid = process.pid.toString(),
  dataDir,
  expectedEntry = process.argv[1],
  exec = defaultExec,
  log = console.log,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: PortCleanupOptions = {}): Promise<void> {
  let listenersOutput: string;
  try {
    listenersOutput = exec('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
  } catch {
    // lsof exits nonzero when nothing listens. Probe failures are likewise fail-closed.
    return;
  }

  const targetPids = parseListenerPids(listenersOutput, currentPid);
  if (targetPids.length === 0) return;

  let signaled = 0;
  for (const pid of targetPids) {
    const command = readCommand(pid, exec);
    if (!command) {
      logSkipped(port, pid, COMMAND_UNAVAILABLE, 'process identity unavailable', log);
      continue;
    }
    const printableCommand = redactAndBoundCommand(command);
    const identity = verifyNeoEntry(command, pid, port, expectedEntry, dataDir, exec);
    if (!identity.verified) {
      logSkipped(port, pid, printableCommand, identity.reason, log);
      continue;
    }

    log(`  Killing verified Neo webServer listener on port ${port}: PID ${pid}, command: ${printableCommand}`);
    try {
      exec('kill', ['-9', pid]);
      signaled += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logSkipped(port, pid, printableCommand, `kill failed: ${redactAndBoundCommand(message)}`, log);
    }
  }

  if (signaled > 0) {
    // Brief wait for OS to release the port.
    await wait(300);
  }
}
