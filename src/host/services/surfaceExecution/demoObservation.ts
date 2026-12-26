import type { Download, Frame, Page } from 'playwright';
import { DEMO_OBSERVATION } from '../../../shared/constants/timeouts';
import type { DemoAction, DemoState, DemoStep } from '../../../shared/contract/demoObservation';
import { siteOriginFromUrl } from '../../../shared/utils/browserLoginWall';
import type { UserBrowserInputPayload } from '../../../shared/utils/userBrowserInputPayload';
import type { BrowserService } from '../infra/browserService';
import { createLogger } from '../infra/logger';
import { probeDemoTarget } from './demoTarget';

const logger = createLogger('DemoObservation');
type StopReason = Extract<DemoState, { state: 'stopped' }>['reason'];
type Entry = {
  siteOrigin: string;
  status: Pick<DemoState, 'state' | 'reason'> & { recordingId?: string };
  steps: DemoStep[];
  pending?: Extract<DemoStep, { kind: 'field' }>;
  index?: number;
  deadline: number;
  revision: number;
  navigation: number;
  page?: Page;
  valid?: () => boolean;
  detach?: () => void;
};

function log(entry: Entry) {
  logger.info(`state=${entry.status.state} reason=${entry.status.reason ?? 'none'} steps=${entry.steps.length}`);
}

function commit(entry: Entry) {
  if (entry.pending) entry.steps.push(entry.pending);
  entry.pending = undefined;
}

function pause(entry: Entry, reason: 'user' | 'sensitive-input') {
  entry.revision++;
  entry.pending = undefined;
  entry.status = { state: 'paused', reason };
  log(entry);
}

function stop(entry: Entry, reason: StopReason) {
  if (entry.status.state === 'stopped') return;
  if (reason === 'done' || reason === 'time-limit') commit(entry);
  entry.pending = undefined;
  entry.revision++;
  entry.detach?.();
  delete entry.detach;
  delete entry.valid;
  delete entry.page;
  entry.status = { state: 'stopped', reason, recordingId: crypto.randomUUID() };
  log(entry);
}

function recording(entry: Entry) {
  if (entry.status.state === 'stopped') return false;
  if (Date.now() >= entry.deadline) stop(entry, 'time-limit');
  else if (!entry.valid?.()) stop(entry, 'left-page');
  return entry.status.state === 'recording';
}

export class DemoObservations {
  private entries = new Map<string, Entry>();

  interrupt(id: string) {
    const entry = this.entries.get(id);
    if (entry) stop(entry, 'interrupted');
  }

  control(id: string, action: DemoAction, browser?: BrowserService): DemoState {
    let entry = this.entries.get(id);
    if (action === 'discard' && entry) {
      entry.revision++;
      entry.detach?.();
      entry.pending = undefined;
      entry.steps.length = 0;
      this.entries.delete(id);
      logger.info('state=discarded reason=user steps=0');
      entry = undefined;
    }
    if (!entry && action === 'start') {
      const tab = browser?.getActiveTab();
      if (!browser || !tab || !/^https?:\/\//i.test(tab.page.url()) || tab.page.isClosed()) {
        throw new Error('DEMO_PAGE_REQUIRED');
      }
      entry = this.watch(browser, tab.page, tab.id);
      this.entries.set(id, entry);
    }
    if (!entry) return { state: 'idle', steps: [], remainingMs: 0 };
    const active = recording(entry);
    if (action === 'pause' && active) {
      commit(entry);
      pause(entry, 'user');
    }
    if (action === 'resume' && entry.status.state === 'paused') {
      entry.status = { state: 'recording' };
      log(entry);
    }
    if (action === 'finish') stop(entry, 'done');
    const stopped = entry.status.state === 'stopped';
    return {
      ...entry.status, ...(stopped && { siteOrigin: entry.siteOrigin }), steps: stopped ? structuredClone(entry.steps) : [],
      remainingMs: stopped ? 0 : Math.max(0, entry.deadline - Date.now()),
    } as DemoState;
  }

  private watch(browser: BrowserService, page: Page, tabId: string) {
    const origin = siteOriginFromUrl(page.url());
    const entry: Entry = {
      siteOrigin: origin, status: { state: 'recording' }, steps: [], revision: 0, navigation: 0, page,
      deadline: Date.now() + DEMO_OBSERVATION.limitMs,
      valid: () => {
        const tab = browser.getActiveTab();
        return tab?.id === tabId && tab.page === page && !page.isClosed() &&
          siteOriginFromUrl(page.url()) === origin;
      },
    };
    const left = () => stop(entry, 'left-page');
    const offSwitch = browser.onSessionChanged(reason => {
      if (reason === 'new_tab') left();
      else if (reason === 'crashed') stop(entry, 'interrupted');
      else recording(entry);
    });
    const context = page.context();
    const timer = setTimeout(() => stop(entry, 'time-limit'), DEMO_OBSERVATION.limitMs);
    const download = (file: Download) => {
      if (recording(entry)) entry.steps.push({ kind: 'download', name: file.suggestedFilename().split(/[\\/]/).pop() ?? '' });
    };
    const navigate = (frame: Frame) => {
      if (frame !== page.mainFrame()) return;
      if (siteOriginFromUrl(frame.url()) !== origin) return left();
      if (!recording(entry)) return;
      commit(entry);
      entry.navigation++;
      const revision = entry.revision;
      const step = { kind: 'navigation' as const, path: new URL(frame.url()).pathname, title: '' };
      entry.steps.push(step);
      void page.title().then(title => {
        if (revision === entry.revision && recording(entry)) step.title = title;
      }).catch(() => undefined);
    };
    context.on('page', left);
    page.on('close', left).on('download', download).on('framenavigated', navigate);
    entry.detach = () => {
      clearTimeout(timer);
      offSwitch();
      context.off('page', left);
      page.off('close', left).off('download', download).off('framenavigated', navigate);
    };
    log(entry);
    return entry;
  }

  inputObserver(id: string) {
    const entry = this.entries.get(id);
    if (!entry || !recording(entry)) return;
    const generation = entry.revision;
    return (page: Page, input: UserBrowserInputPayload) => {
      if (entry.revision === generation && recording(entry)) return this.beforeInput(entry, page, input);
    };
  }

  private async beforeInput(entry: Entry, page: Page, input: UserBrowserInputPayload) {
    if (page !== entry.page) return stop(entry, 'interrupted');
    if (input.kind === 'wheel') return;
    if (input.kind === 'drag') return pause(entry, 'sensitive-input');
    // Navigation commits the pending field. Never read back from the destination.
    const { revision, navigation } = entry;
    const current = () => revision === entry.revision && navigation === entry.navigation && recording(entry);
    const target = await page.evaluate(probeDemoTarget, input.kind === 'click'
      ? { point: [input.x, input.y] as [number, number] } : {}).catch(() => null);
    if (!current()) return;
    if (!target) return pause(entry, 'sensitive-input');
    const { control, index } = target;
    if (input.kind === 'click' || index !== entry.index) commit(entry);
    if (index < 0 && input.kind !== 'click') return;
    if (input.kind === 'click') {
      if (control.name) entry.steps.push({ kind: 'click', ...control });
      if (control.role !== 'select') return;
    }
    return async () => {
      if (!current()) return;
      const result = await page.evaluate(probeDemoTarget, { readIndex: index }).catch(() => null);
      if (!current()) return;
      if (input.kind === 'key' && result && result.index !== index) return commit(entry);
      if (!result || !('value' in result) || result.value === undefined || result.control.name !== control.name ||
          result.control.role !== control.role) return pause(entry, 'sensitive-input');
      entry.index = index;
      entry.pending = { kind: 'field', ...control, value: result.value };
    };
  }
}
