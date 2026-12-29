import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Audit files, logs and completion summaries are shared by every chat and outlive a deleted role material. A role can
 * put material text into whatever it writes: a command, a search pattern, a file name. The writers of those files ask
 * here whether the current work belongs to a role, and then record what happened without the words.
 * The words stay in the role's own conversation, which the entry names.
 */
interface RoleTextScope {
  carriesRoleText: boolean;
  /** The expert at work. True when a saved conversation shows that it was one, but not which. */
  role?: string | true;
  /** Where the relative paths of the current call start. */
  cwd?: string;
  outer?: RoleTextScope;
}

const scopes = new AsyncLocalStorage<RoleTextScope>();

/** Everything started inside a role's work also counts as that role's. */
export function withRoleText<T>(work: { byRole: string | boolean | undefined; cwd?: string }, run: () => T): T {
  const outer = scopes.getStore();
  return scopes.run({
    carriesRoleText: Boolean(work.byRole) || outer?.carriesRoleText === true, role: work.byRole || outer?.role,
    cwd: work.cwd ?? outer?.cwd, outer,
  }, run);
}

/** A call that made a role read its materials returns their text, so the calls around it carry it too. */
export function markRoleText(): void {
  for (let scope = scopes.getStore(); scope; scope = scope.outer) scope.carriesRoleText = true;
}

/** For handlers of later events, such as a page that finishes loading: they count as the work that set them up. */
export function inThisRoleText<A extends unknown[]>(handle: (...args: A) => void): (...args: A) => void {
  const scope = scopes.getStore();
  return (...args) => (scope ? scopes.run(scope, handle, ...args) : handle(...args));
}

export function carriesRoleText(): boolean {
  return scopes.getStore()?.carriesRoleText === true;
}

/** The expert whose work this is. An ordinary chat has none, even after it received an expert's text. */
export function roleAtWork(): string | true | undefined {
  return scopes.getStore()?.role;
}

export function omittedRoleText(value: string, kept = ''): string {
  return `[role conversation text omitted: ${value.length} characters${kept && `; ${kept}`}]`;
}

/** A path that exists says nothing the disk does not. One that does not exist is only the role's words. */
export function sharedPath(value: string): string {
  const cwd = scopes.getStore()?.cwd ?? process.cwd();
  return existsSync(path.resolve(cwd, value.replace(/^~(?=\/|$)/, os.homedir()))) ? value : omittedRoleText(value);
}

/** The host's own explanation. What it quotes, such as a refused path or host name, comes from the call. */
export function sharedReason(value: string): string {
  return value.replace(/"([^"]+)"/g, (_, quoted: string) => `"${sharedPath(quoted)}"`);
}

export const PATH_FIELDS = new Set(['cwd', 'file_path', 'filePath', 'path', 'working_directory']);
/** Log fields that hold what a model wrote. They are left out whole, even when the text looks like a code. */
const MODEL_TEXT_FIELDS = new Set([
  'args', 'arguments', 'command', 'commandSummary', 'content', 'from', 'input', 'output', 'params', 'pattern', 'preview',
  'prompt', 'query', 'rawArguments', 'text', 'title', 'url', 'validationIssues',
]);
/** Identifiers and the host's own names, which may mix letters, digits and spaces. */
const NAMING_FIELD = /^(?:ids?|model|tools?|version)$|(?:I[dD]s?|Model|Tools?|Version|(?:agent|error|role|server|[tT]ool)Name)$/;
/** A code such as completed, sandboxed_command or ENOENT. */
const CODE = /^[A-Za-z]+(?:[_-][A-Za-z]+)*$/;
/** Where a log sentence starts to repeat a value: a link, path, quote or mixed number, or anything after a colon but one plain word. */
const VALUE_START = /https?:\/\/|["“'‘`「《]|[:：=](?! ?(?:[A-Za-z]+(?:[_-][A-Za-z]+)*)?$)|(?<![\w/])~?\/\w|[A-Za-z]-?\d|\d(?!ms\b|s\b|x\b)[A-Za-z]/;

/** Log data as it may reach a shared file. Text that is not known to be harmless is left out, so a new field needs no rule. */
function sharedLogValue(value: unknown, key: string, seen: Set<object>): unknown {
  if (typeof value === 'string') {
    if (key === 'stack') return value.split('\n').filter((line) => /^\s+at /.test(line)).join('\n');
    if (MODEL_TEXT_FIELDS.has(key)) return omittedRoleText(value);
    if (key === 'reason') return sharedLogMessage(value);
    if (PATH_FIELDS.has(key) || /^~?\//.test(value)) return sharedPath(value);
    return !value || NAMING_FIELD.test(key) || CODE.test(value) ? value : omittedRoleText(value);
  }
  if (!value || typeof value !== 'object' || value instanceof Date) return value;
  if (MODEL_TEXT_FIELDS.has(key)) return `[role conversation text omitted: ${Object.keys(value).length} fields]`;
  if (seen.has(value)) return '[Circular]';
  const inside = new Set(seen).add(value);
  if (Array.isArray(value)) return value.map((item) => sharedLogValue(item, key, inside));
  const fields = value instanceof Error
    ? { name: value.name, code: (value as { code?: unknown }).code, stack: value.stack } : value;
  return Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, sharedLogValue(field, name, inside)]));
}

export function sharedLogData<T>(data: T): T {
  return carriesRoleText() ? sharedLogValue(data, '', new Set()) as T : data;
}

/** The host's own sentence of a log line, up to the first value it repeats: tools and parsers quote their input in errors. */
export function sharedLogMessage(message: string): string {
  const start = carriesRoleText() ? message.search(VALUE_START) : -1;
  return start < 0 ? message : message.slice(0, start) + omittedRoleText(message.slice(start));
}
