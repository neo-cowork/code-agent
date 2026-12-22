import type { Page } from 'playwright';
import type { DemoRunState, DemoSkill } from '../../../shared/contract/demoRun';
import type { DemoDraft } from '../../../shared/contract/demoDraft';
import { createLogger } from '../infra/logger';
import { installedDemos, snapshot } from './demoJournal';
import { DemoOutbound, type RoutineGuard } from './demoOutbound';
import { demoInputs, replayDemo } from './demoTrial';
import type { BrowserService } from '../infra/browserService';

const logger = createLogger('DemoRuns');

const reserved = new Set<string>();

export class DemoRuns {
  private readonly active = new Map<string, DemoOutbound>();
  private readonly latest = new Map<string, DemoRunState>();

  busy(id: string) { return this.active.has(id); }

  state(id: string) {
    const gate = this.active.get(id);
    return gate ? snapshot(gate.journal.entry, true) : this.latest.get(id);
  }

  stop(id: string) {
    const gate = this.active.get(id);
    if (gate) {
      gate.journal.entry.status = 'stopped';
      gate.cancel();
    }
    return this.state(id);
  }

  async list(id: string, page?: Page): Promise<DemoSkill[]> {
    if (!page || page.isClosed()) return [];
    const { getSessionManager } = await import('../infra/sessionManager');
    const dir = (await getSessionManager().getSession(id, 1))?.workingDirectory;
    if (!dir) return [];
    const found = await installedDemos(new URL(page.url()).origin, dir);
    return found.map(({ skill }) => {
      const state = this.state(id);
      if (state?.skill === skill.id && state.started >= (skill.last?.started ?? 0)) skill.last = state;
      return skill;
    });
  }

  async scheduled(id: string, skillId: string, origin: string, folder: string, hash: string,
    occurrence: string | undefined, guard: RoutineGuard,
    run: (gate: DemoOutbound, draft: DemoDraft) => Promise<DemoRunState['result']>) {
    if (reserved.has(skillId) || [...this.active.values()].some(g => g.journal.entry.skill === skillId)) {
      throw new Error('DEMO_BUSY');
    }
    reserved.add(skillId);
    try {
      const [installed] = await installedDemos(origin, folder, skillId);
      if (!installed?.skill.draft || installed.skill.hash !== hash) throw new Error('DEMO_CHANGED');
      const { journal } = installed;
      if (occurrence) journal.reserve(occurrence);
      const { getTaskManager } = await import('../../task');
      const owner = getTaskManager().getOrCreateCurrentOrchestrator(id);
      if (!owner) throw new Error('DEMO_UNAVAILABLE');
      const gate = new DemoOutbound(folder, id, owner, journal, guard);
      this.active.set(id, gate);
      try {
        await journal.save();
        journal.entry.result = await run(gate, installed.skill.draft);
      } finally {
        await gate.drain();
        if (journal.entry.status === 'running') journal.entry.status = journal.entry.result?.passed ? 'completed' : 'failed';
        await journal.save();
      }
      return snapshot(journal.entry);
    } finally {
      this.active.delete(id);
      reserved.delete(skillId);
    }
  }

  async start(id: string, skillId: string, values: string[][], browser: BrowserService | undefined,
    busy: () => 'DEMO_RECORDING' | 'DEMO_BUSY' | undefined) {
    if (reserved.has(skillId) || this.busy(id) ||
        [...this.active.values()].some(g => g.journal.entry.skill === skillId)) return { error: 'DEMO_BUSY' };
    // Reserve before reading history so a slow start cannot overwrite a newer claim.
    reserved.add(skillId);
    try {
      return await this.prepare(id, skillId, values, browser, busy);
    } catch {
      return { error: 'DEMO_UNAVAILABLE' };
    } finally {
      if (!this.active.has(id) || this.active.get(id)?.journal.entry.skill !== skillId) reserved.delete(skillId);
    }
  }

  private async prepare(id: string, skillId: string, values: string[][], browser: BrowserService | undefined,
    busy: () => 'DEMO_RECORDING' | 'DEMO_BUSY' | undefined) {
    const page = browser?.getActiveTab()?.page;
    if (!browser || !page || page.isClosed()) return { error: 'DEMO_NO_TAB' };
    if (!skillId || typeof skillId !== 'string') return { error: 'DEMO_UNAVAILABLE' };
    const origin = new URL(page.url()).origin;
    const { getSessionManager } = await import('../infra/sessionManager');
    const dir = (await getSessionManager().getSession(id, 1))?.workingDirectory;
    if (!dir) return { error: 'DEMO_UNAVAILABLE' };
    const [installed] = await installedDemos(origin, dir, skillId);
    if (!installed) return { error: 'DEMO_WRONG_SITE' };
    const { skill, journal } = installed;
    if (!skill.draft) return { error: 'DEMO_CHANGED' };
    if (!Array.isArray(values)) return { error: 'DEMO_VALUES' };
    const inputs = demoInputs(skill.draft, values);
    if (skill.draft.steps.some((row, i) => row.kind === 'field' && (!Array.isArray(inputs[i]) ||
        inputs[i].length !== row.targets.length || inputs[i].some(v => typeof v !== 'string' || !v.trim())))) {
      return { error: 'DEMO_VALUES' };
    }
    const { getTaskManager } = await import('../../task');
    const owner = getTaskManager().getOrCreateCurrentOrchestrator(id);
    if (!owner || browser.getActiveTab()?.page !== page || page.isClosed() ||
        new URL(page.url()).origin !== origin) return { error: 'DEMO_NO_TAB' };
    const error = busy();
    if (error) return { error };
    if (this.busy(id)) return { error: 'DEMO_BUSY' };
    const gate = new DemoOutbound(dir, id, owner, journal);
    this.active.set(id, gate);
    try {
      await journal.save();
    } catch {
      this.active.delete(id);
      return { error: 'DEMO_UNAVAILABLE' };
    }
    void this.execute(gate, page, browser, skill.draft, values, id);
    return snapshot(journal.entry, true);
  }

  private async execute(gate: DemoOutbound, page: Page, browser: BrowserService, draft: DemoDraft, values: string[][], id: string) {
    const { entry } = gate.journal;
    try {
      entry.result = await replayDemo(page, draft, gate.workspace, values,
        () => gate.active, step => { entry.step = step; }, url => browser.isUrlAllowed(url), gate);
    } catch {
      logger.warn('Replay failed');
    } finally {
      await gate.drain();
      if (entry.status === 'running') entry.status = entry.result?.passed ? 'completed' : 'failed';
      await gate.journal.save().catch(() => logger.warn('Result persistence failed'));
      reserved.delete(entry.skill);
      this.latest.set(id, snapshot(entry));
      this.active.delete(id);
    }
  }
}

export const demoRuns = new DemoRuns();
