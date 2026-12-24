import { stat } from 'node:fs/promises';
import type { CronJobDefinition, DemonstrationAction } from '../../shared/contract/cron';
import type { DemoDraft } from '../../shared/contract/demoDraft';
import { installedDemos } from '../services/surfaceExecution/demoJournal';
import { lastWeek } from '../services/surfaceExecution/demoTrial';
import { isPersistentRole } from '../services/roleAssets/roleAssetService';
import { demoWriter } from './demoBinding';

export function bindings(draft: DemoDraft, answers: DemonstrationAction['answers'], date: Date) {
  let index = 0;
  const week = lastWeek(date);
  const values = draft.steps.map(row => {
    if (row.value?.source !== 'ask') return [];
    const answer = answers[index++];
    if (row.value.type === 'text' && typeof answer === 'object' && answer.text.trim()) return [answer.text];
    if (row.value.type !== 'text' && answer === 'lastWeek') return week.slice(0, row.targets.length);
    throw new Error('DEMO_VALUES');
  });
  if (index !== answers.length) throw new Error('DEMO_VALUES');
  return values;
}

export async function lostAccess(action: DemonstrationAction): Promise<DemonstrationAction['stop']> {
  if (action.stop === 'revoked') return 'revoked';
  if (!await isPersistentRole(action.roleId)) return 'expert';
  if (!await stat(action.folder).then(s => s.isDirectory(), () => false)) return 'folder';
  const [found] = await installedDemos(new URL(action.startUrl).origin, action.folder, action.skillId);
  if (!found) return 'disabled';
  if (!found.skill.draft || found.skill.hash !== action.hash) return 'changed';
  bindings(found.skill.draft, action.answers, new Date());
}

const running = new Map<string, () => void>();
export function cancelRoutine(id: string) { running.get(id)?.(); }
export function watchRoutine(id: string, cancel: () => void) {
  if (running.has(id)) throw new Error('DEMO_BUSY');
  running.set(id, cancel);
  return () => running.delete(id);
}

export async function checkDemoUpdate(job: CronJobDefinition, updates: Partial<CronJobDefinition>, writer?: symbol) {
  if (writer === demoWriter && job.action.type === 'demonstration') {
    cancelRoutine(job.id);
    return;
  }
  if (updates.action?.type === 'demonstration') throw new Error('DEMO_REQUIRED');
  if (job.action.type !== 'demonstration') return;
  if (typeof updates.enabled !== 'boolean' || Object.keys(updates).some(k => k !== 'enabled')) throw new Error('DEMO_REQUIRED');
  if (!updates.enabled) cancelRoutine(job.id);
  else {
    if (await lostAccess(job.action)) throw new Error('DEMO_UNAVAILABLE');
    const { stop: _stop, ...resumed } = job.action;
    updates.action = resumed;
  }
}
