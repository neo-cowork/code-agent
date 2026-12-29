import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { getUserConfigDir } from '../config/configPaths';
import { carriesRoleText, markRoleText, roleAtWork } from './roleTextScope';
import { ROLE_ASSETS } from '../../shared/constants';

/**
 * Background commands and terminal sessions outlive the call that started them, and every chat can list them. One that
 * an expert started may repeat its materials in the command, the output and the log. It belongs to the chat that
 * started it, and there to that expert. Everyone else gets the answer for an ID that does not exist.
 */
export interface RoleTaskOwner {
  sessionId?: string;
  /** Missing when an ordinary chat started it with an expert's text. True when the expert's name is not known. */
  role?: string | true;
}

/** Undefined for ordinary work, which every chat may keep reading. */
export function roleTaskOwner(sessionId: string | undefined): RoleTaskOwner | undefined {
  return carriesRoleText() ? { sessionId, role: roleAtWork() } : undefined;
}

export function mayReadRoleTask(owner: RoleTaskOwner | undefined, sessionId: string | undefined): boolean {
  if (!owner) return true;
  if (!sessionId || sessionId !== owner.sessionId) return false;
  const reader = roleAtWork();
  if (reader && owner.role !== true && reader !== owner.role) return false;
  // The reader now holds the expert's text as well.
  markRoleText();
  return true;
}

const logBase = (id: string) => path.join(getUserConfigDir(), ROLE_ASSETS.TASK_LOGS_DIR, id);

/** These logs lie in a folder that is closed to file tools and commands. The owner is kept beside each for later readers. */
export function createRoleTaskLog(id: string, owner: RoleTaskOwner): string {
  mkdirSync(path.dirname(logBase(id)), { recursive: true });
  writeFileSync(`${logBase(id)}.json`, JSON.stringify(owner));
  return `${logBase(id)}.log`;
}

/** The log of work that is no longer in memory, for the chat that started it. */
export function findRoleTaskLog(id: string, sessionId: string | undefined): string | undefined {
  try {
    const owner = JSON.parse(readFileSync(`${logBase(id)}.json`, 'utf8')) as RoleTaskOwner;
    return mayReadRoleTask(owner, sessionId) ? `${logBase(id)}.log` : undefined;
  } catch {
    return undefined;
  }
}

/** The start receipt names the log. An expert that has no Process tool reads its output there. */
export function isOwnRoleTaskLog(file: string, sessionId: string | undefined): boolean {
  return findRoleTaskLog(path.basename(file, '.log'), sessionId) === file;
}
