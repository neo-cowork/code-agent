import { statSync } from 'node:fs';
import path from 'node:path';
import { parseShellCommand } from './commandParse';
import { omittedRoleText, PATH_FIELDS, sharedLogData, sharedPath, sharedReason } from './roleTextScope';

interface SharedEntry {
  eventType: string;
  input: Record<string, unknown>;
  output?: string;
  error?: string;
  metadata?: Record<string, unknown>;
}

/** Fixed words of a tool's own schema or of the permission check. */
const FIXED_WORD_FIELDS = new Set(['action', 'level', 'scope']);
const STORED_ITEM = /^(?:index|(?:material-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:\.md)?)$/;

function isProgram(name: string): boolean {
  return (process.env.PATH ?? '').split(path.delimiter)
    .some((dir) => dir && statSync(path.join(dir, name), { throwIfNoEntry: false })?.isFile());
}

/** The programs a command runs, named only when this machine has them. Their arguments are the role's words. */
export function roleCommandRecord(command: string): string {
  const names = new Set(parseShellCommand(command).executions.map(({ program }) => path.basename(program)));
  const programs = [...names].filter(isProgram);
  return omittedRoleText(command, programs.length ? `programs: ${programs.join(', ')}` : '');
}

function recordedValue(key: string, value: unknown): unknown {
  if (value === null || !['string', 'object'].includes(typeof value)) return value;
  if (typeof value !== 'string') return omittedRoleText(JSON.stringify(value));
  if (key === 'command') return roleCommandRecord(value);
  if (PATH_FIELDS.has(key)) return sharedPath(value);
  return FIXED_WORD_FIELDS.has(key) || (key === 'filename' && STORED_ITEM.test(value)) ? value : omittedRoleText(value);
}

/**
 * The audit entry of a role's call: tool, targets, programs, decision, rule, flags, outcome, sizes and timings, without
 * the words the role wrote or read. A permission check and a security incident keep the host's explanation.
 */
export function roleAuditEntry<T extends SharedEntry>(entry: T): T {
  const explained = {
    ...entry, output: entry.output && sharedReason(entry.output), error: entry.error && sharedReason(entry.error),
    ...(entry.metadata ? { metadata: sharedLogData(entry.metadata) } : {}),
  };
  if (entry.eventType === 'security_incident') {
    const { command } = entry.input;
    return {
      ...explained,
      input: { ...sharedLogData(entry.input), ...(typeof command === 'string' ? { command: roleCommandRecord(command) } : {}) },
    };
  }
  const input = Object.fromEntries(Object.entries(entry.input).map(([key, value]) => [key, recordedValue(key, value)]));
  if (entry.eventType === 'permission_check') {
    return { ...explained, input };
  }
  const code = entry.metadata?.code;
  return {
    ...entry,
    input,
    output: entry.output && omittedRoleText(entry.output),
    error: entry.error && (typeof code === 'string' ? code : omittedRoleText(entry.error)),
  };
}
