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
  /** Where the relative paths of the current call start. */
  cwd?: string;
  outer?: RoleTextScope;
}

const scopes = new AsyncLocalStorage<RoleTextScope>();

/** Everything started inside a role's work also counts as that role's. */
export function withRoleText<T>(work: { byRole: boolean; cwd?: string }, run: () => T): T {
  const outer = scopes.getStore();
  return scopes.run({
    carriesRoleText: work.byRole || outer?.carriesRoleText === true, cwd: work.cwd ?? outer?.cwd, outer,
  }, run);
}

/** A call that made a role read its materials returns their text, so the calls around it carry it too. */
export function markRoleText(): void {
  for (let scope = scopes.getStore(); scope; scope = scope.outer) scope.carriesRoleText = true;
}

export function carriesRoleText(): boolean {
  return scopes.getStore()?.carriesRoleText === true;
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
/** Log fields that hold what a model wrote. Identifiers, codes, names, counts and timings stay. */
const MODEL_TEXT_FIELDS = new Set([
  'args', 'arguments', 'command', 'commandSummary', 'content', 'from', 'input', 'output', 'params', 'pattern', 'preview',
  'query', 'rawArguments', 'url', 'validationIssues',
]);

/** Log data as it may reach a shared file. */
export function sharedLogData<T>(data: T): T {
  if (!carriesRoleText() || !data || typeof data !== 'object' || Array.isArray(data) || data instanceof Error) return data;
  return Object.fromEntries(Object.entries(data).map(([key, value]) => {
    if (MODEL_TEXT_FIELDS.has(key) && value !== null && ['string', 'object'].includes(typeof value)) {
      return [key, omittedRoleText(typeof value === 'string' ? value : JSON.stringify(value))];
    }
    if (typeof value !== 'string') return [key, value];
    if (PATH_FIELDS.has(key)) return [key, sharedPath(value)];
    return [key, key === 'reason' ? sharedReason(value) : value];
  })) as T;
}

/** An error message as it may reach a shared file: tools and parsers quote their input in it. */
export function sharedErrorText(message: string): string {
  return carriesRoleText() ? omittedRoleText(message) : message;
}
