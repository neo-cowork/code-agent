// A wake that has read a material suggests work in the words of that material. The cards, and the titles that later wakes
// are told not to repeat, stay in wake-proposals.json, which roleWakeFindWork writes. This file keeps a list of the
// suggestions that came from such wakes and takes them back when the user deletes a material of the expert.
//
// A wake starts with the whole index, so its text cannot be traced to a single material: deleting one takes back all of
// them. The next wake suggests again from what is left. Suggestions of wakes that read no material stay.
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROLE_ASSETS } from '../../../shared/constants';
import type { RoleWakeProposal } from '../../../shared/contract/roleAssets';
import { withScopedMemoryLock } from '../../memory/scopedManualGuard';
import { getRoleDir, getRoleWakeProposalsPath } from './roleAssetPaths';
import { sessionUsedMaterials, usedMaterialsDuringWake } from './roleMaterialPrivacy';

interface StoredSuggestions {
  proposals?: RoleWakeProposal[];
  dismissed?: Array<{ title: string }>;
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function writeJson(file: string, value: unknown): void {
  const next = `${file}.tmp-${process.pid}-materials`;
  writeFileSync(next, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(next, file);
}

const listPath = (roleId: string) => path.join(getRoleDir(roleId), ROLE_ASSETS.MATERIAL_SUGGESTIONS_FILENAME);
const materialsPath = (roleId: string) => path.join(getRoleDir(roleId), ROLE_ASSETS.MATERIALS_SUBDIR);
const readList = (roleId: string) => readJson<string[]>(listPath(roleId)) ?? [];
const stored = (roleId: string) => {
  const { proposals = [], dismissed = [] } = readJson<StoredSuggestions>(getRoleWakeProposalsPath(roleId)) ?? {};
  return { proposals, dismissed };
};

/** When this process last deleted a material of an expert. A wake under way at that time may still know its text. */
const lastDeletion = new Map<string, number>();

/** Longer than any title, so it never names a suggestion. */
const NO_SUGGESTION = '-'.repeat(200);

async function takeBack(roleId: string, titles: readonly string[]): Promise<void> {
  if (!titles.length) return;
  const { acceptWakeProposal } = await import('./roleWakeFindWork');
  const stays = ({ title }: { title: string }) => !titles.includes(title);
  for (;;) {
    // roleWakeFindWork writes one change after the other. Accepting nothing waits for those under way, and one of them may
    // write back what it had read before. The rest is one synchronous step, so no change can come in between.
    await acceptWakeProposal(roleId, NO_SUGGESTION);
    const { proposals, dismissed } = stored(roleId);
    if ([...proposals, ...dismissed].every(stays)) return;
    writeJson(getRoleWakeProposalsPath(roleId), { proposals: proposals.filter(stays), dismissed: dismissed.filter(stays) });
  }
}

/** What each running wake has suggested so far, if it has read a material. Such a wake can go on long after its suggestions. */
const running = new Map<string, Set<() => string[]>>();

/** Runs a wake inside withMaterialReadTracking and lists what it suggests in case it reads a material. */
export async function withListedSuggestions<T>({ roleId, startedAt, resuming }: { roleId: string; startedAt: number; resuming: boolean }, run: () => Promise<T>): Promise<T> {
  const before = stored(roleId);
  const known = new Set([...before.proposals, ...before.dismissed].map(({ title }) => title));
  const usedMaterials = AsyncLocalStorage.bind(usedMaterialsDuringWake);
  const made = () => {
    if (!usedMaterials()) return [];
    const { proposals, dismissed } = stored(roleId);
    // A resumed wake may have stored its suggestions before it was interrupted.
    return [...proposals.filter(({ title, createdAt }) => !known.has(title) || Date.parse(createdAt ?? '') >= startedAt),
      ...dismissed.filter(({ title }) => !known.has(title))].map(({ title }) => title);
  };
  const wakes = running.get(roleId) ?? new Set();
  running.set(roleId, wakes.add(made));
  try {
    return await run();
  } finally {
    wakes.delete(made);
    await withScopedMemoryLock(materialsPath(roleId), async () => {
      const titles = made();
      if (!titles.length) return;
      // After a restart only the folder shows that a material went, or came, since the wake began.
      const changedAt = Math.max(lastDeletion.get(roleId) ?? 0,
        resuming ? statSync(materialsPath(roleId), { throwIfNoEntry: false })?.mtimeMs ?? 0 : 0);
      if (changedAt >= startedAt) {
        await takeBack(roleId, titles);
        return;
      }
      const { proposals, dismissed } = stored(roleId);
      const present = new Set([...proposals, ...dismissed].map(({ title }) => title));
      writeJson(listPath(roleId), [...new Set([...readList(roleId).filter(title => present.has(title)), ...titles])]);
    });
  }
}

/** Call inside the lock of the expert's materials, before one of them goes. */
export async function takeBackMaterialSuggestions(roleId: string): Promise<void> {
  lastDeletion.set(roleId, Date.now());
  await takeBack(roleId, [...readList(roleId), ...[...running.get(roleId) ?? []].flatMap(made => made())]);
  rmSync(listPath(roleId), { force: true });
  const { getFirstWakeSnapshot, skipFirstWake } = await import('./roleFirstWake');
  const first = await getFirstWakeSnapshot(roleId);
  if (first?.sessionId && ['running', 'completed'].includes(first.state) && await sessionUsedMaterials(first.sessionId)) {
    const { success } = await skipFirstWake(roleId);
    if (!success) throw new Error('ROLE_MATERIAL_SUGGESTIONS_KEPT');
  }
}
