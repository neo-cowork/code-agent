import { createHash, randomUUID } from 'node:crypto';
import { open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { demoReadiness, passedDesktopTrial, type DemoDraft } from '../../../shared/contract/demoDraft';
import type { DemoRunState, DemoSkill } from '../../../shared/contract/demoRun';
import { getSkillsDir } from '../../config/configPaths';
import { getProjectSkillPreferenceStore } from '../skills/projectSkillPreferenceService';
import { getSkillRepositoryService } from '../skills/skillRepositoryService';
import { demoBody } from './demoDraft';

export function digest(bytes: string | Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

type Claim = {
  runId: string;
  step: number;
  origin: string;
  parts: string[];
  inputs: string;
  time: number;
  result?: DemoRunState['delivery'];
};
type Entry = DemoRunState & { occurrence?: string; claims: Claim[] };

export function snapshot({ claims, ...state }: Entry, live = false): DemoRunState {
  // A terminal state also promises the lock is free and the receipt is readable.
  if (live) state.status = 'running';
  else if (state.status === 'running') state.status = 'interrupted';
  if (claims.length) {
    state.delivery = claims.some(c => !c.result || c.result === 'unknown') ? 'unknown'
      : claims.some(c => c.result === 'sent') ? 'sent' : 'rejected';
  }
  return state;
}

export class DemoJournal {
  readonly entry: Entry;
  constructor(private readonly path: string, private readonly history: Entry[], skill: string) {
    this.entry = { skill, id: randomUUID(), started: Date.now(), status: 'running', step: 1, claims: [] };
  }

  reserve(occurrence: string) {
    if (this.history.some(run => run.occurrence === occurrence)) throw new Error('DEMO_DUPLICATE');
    this.entry.occurrence = occurrence;
  }

  prior(step: number, inputs: string) {
    for (let i = this.history.length - 1; i >= 0; i--) {
      const matching = this.history[i].claims.filter(c => c.step === step && c.inputs === inputs);
      if (matching.some(c => !c.result || c.result === 'unknown')) return 'unknown';
      if (matching.some(c => c.result === 'sent')) return 'sent';
    }
    return undefined;
  }

  async save() {
    const tmp = this.path + '.' + randomUUID();
    const file = await open(tmp, 'wx', 0o600);
    try {
      try {
        await file.writeFile(JSON.stringify([...this.history, this.entry]));
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(tmp, this.path);
    } catch (error) {
      await unlink(tmp).catch(() => undefined);
      throw error;
    }
  }

  async claim(origin: string, parts: string[], inputs: string): Promise<Claim> {
    const claim: Claim = { runId: this.entry.id, step: this.entry.step, origin, parts, inputs, time: Date.now() };
    this.entry.claims.push(claim);
    try {
      await this.save();
    } catch (error) {
      this.entry.claims.pop();
      throw error;
    }
    return claim;
  }
}

export async function installedDemos(origin: string, workspace: string, only?: string) {
  return installed(id => id.startsWith('browser-steps-'), draft => draft.siteOrigin === origin, workspace, only);
}

/** Enabled Excel skills belong to no site: the draft names the app instead. */
export async function installedDesktopDemos(workspace: string, only?: string) {
  return installed(id => id.startsWith('desktop-steps-'), draft => !draft.siteOrigin && !!draft.desktopSource,
    workspace, only);
}

async function installed(named: (id: string) => boolean, bound: (draft: DemoDraft) => boolean,
  workspace: string, only?: string) {
  const root = getSkillsDir().user.new;
  const entries = await readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  const found: { skill: DemoSkill; journal: DemoJournal }[] = [];
  const repository = getSkillRepositoryService();
  await repository.initialize();
  for (const item of entries) {
    const id = item.name;
    if (!item.isDirectory() || !named(id) || (only && id !== only)) continue;
    if (!(getProjectSkillPreferenceStore(workspace).getOverride(id) ?? repository.isSkillEnabled(id))) continue;
    const dir = join(root, id);
    const path = join(dir, 'runs.json');
    try {
      const raw = await readFile(join(dir, 'steps.json'));
      const draft = JSON.parse(raw.toString()) as DemoDraft;
      if (!bound(draft)) continue;
      const skill: DemoSkill = { id, version: 0, summary: '' };
      const history = JSON.parse(await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return '[]';
      })) as Entry[];
      if (!Array.isArray(history) || history.some(run => run.skill !== id || !Array.isArray(run.claims))) continue;
      if (history.length) skill.last = snapshot(history[history.length - 1]);
      found.push({ skill, journal: new DemoJournal(path, history, id) });
      const version = JSON.parse(await readFile(join(dir, 'version.json'), 'utf8')) as {
        version: number; revision: number; hash: string; trial?: Parameters<typeof passedDesktopTrial>[2];
      };
      if (Number.isSafeInteger(version.version)) skill.version = version.version;
      const md = await readFile(join(dir, 'SKILL.md'), 'utf8');
      if (version.version !== 1 || version.hash !== digest(raw) || version.revision !== draft.revision ||
          (draft.desktopSource && !passedDesktopTrial(draft, version.hash, version.trial)) ||
          !demoReadiness(draft).trialReady || !md.includes(demoBody(draft)) ||
          !/^user-invocable: false$/m.test(md) || !/^disable-model-invocation: true$/m.test(md)) continue;
      skill.summary = draft.steps.map(row => row.cells.action.text.slice(0, 32)).join(' → ').slice(0, 180);
      skill.hash = version.hash;
      skill.draft = draft;
    } catch {
      // Only show entries whose site could be established. Never execute partial installs.
    }
  }
  return found;
}
