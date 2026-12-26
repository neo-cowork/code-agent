import type { DemoAction } from '../../shared/contract/demoObservation';
import type { UserBrowserLinkService } from '../services/surfaceExecution/UserBrowserLinkService';

import { demoReadiness, type DemoDraft } from '../../shared/contract/demoDraft';
import { demoText } from '../../shared/demoDraftText';
import { synthesizeDemo, editDemo } from '../services/surfaceExecution/demoDraft';
import { enqueueSkillDraft, pendingDemo } from '../services/skills/skillDraftQueue';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('DemoDraft');
type Context = { getUserBrowserLinks: () => Pick<UserBrowserLinkService, 'demo'> };

function draftHandler(action: 'demoSynthesize' | 'demoSave' | 'demoRead' | 'demoUpdate') {
  return async ({ getUserBrowserLinks }: Context, payload: unknown) => {
    const input = payload as { conversationId: string; language?: string; recordingId?: string; draftId?: string; draft?: DemoDraft };
    const sessionId = input?.conversationId;
    if (typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('DEMO_SESSION_REQUIRED');
    let draftId = input.draftId;
    let draft: DemoDraft;
    if (action === 'demoRead' || action === 'demoUpdate') {
      if (typeof draftId !== 'string' || (action === 'demoUpdate' && !input.draft)) throw new Error('DEMO_REQUIRED');
      draft = await pendingDemo(draftId, sessionId, action === 'demoUpdate' ? input.draft : undefined);
    } else {
      const links = getUserBrowserLinks();
      const recording = links.demo(sessionId, 'state');
      if (recording.state !== 'stopped' || recording.recordingId !== input.recordingId ||
          !recording.steps.length) throw new Error('DEMO_STOPPED_REQUIRED');
      draft = synthesizeDemo(recording.steps, input.language === 'en' ? 'en' : 'zh');
      draft.siteOrigin = recording.siteOrigin;
      if (action === 'demoSave') {
        if (!input.draft) throw new Error('DEMO_REQUIRED');
        draft = editDemo(draft, input.draft);
        const meta = await enqueueSkillDraft({
          name: 'browser-steps-' + recording.recordingId.slice(0, 8),
          description: demoText[draft.language].title, sessionId,
          patternKey: 'demo:' + recording.recordingId, origin: 'demonstration', demonstration: draft,
        });
        if (!meta) throw new Error('DEMO_SAVE_FAILED');
        draftId = meta.id;
        const state = links.demo(sessionId, 'state');
        if (state.state === 'stopped' && state.recordingId === recording.recordingId) links.demo(sessionId, 'discard');
      }
    }
    const readiness = demoReadiness(draft);
    logger.info(`${action} steps=${draft.steps.length} missing=${readiness.missing.length}`);
    return { draft, draftId, readiness };
  };
}

function handler(action: DemoAction) {
  return ({ getUserBrowserLinks }: { getUserBrowserLinks: () => Pick<UserBrowserLinkService, 'demo'> }, payload: unknown) => {
    const id = (payload as { conversationId?: unknown } | null)?.conversationId;
    if (typeof id !== 'string' || !id.trim()) throw new Error('DEMO_SESSION_REQUIRED');
    return getUserBrowserLinks().demo(id, action);
  };
}

type TrialContext = {
  getUserBrowserLinks: () => Pick<UserBrowserLinkService, 'demo'> &
    Partial<Pick<UserBrowserLinkService, 'demoTrial' | 'demoTrialProgress'>>;
};

type RunAction = 'demoSkills' | 'demoRun' | 'demoRunState' | 'demoRunStop';

function runHandler(action: RunAction) {
  return ({ getUserBrowserLinks }: { getUserBrowserLinks: () => Pick<UserBrowserLinkService, 'demo'> & Partial<Pick<UserBrowserLinkService, RunAction>> }, payload: unknown) => {
    const input = payload as { conversationId: string; skill: string; values?: string[][] };
    if (typeof input?.conversationId !== 'string' || !input.conversationId.trim()) throw new Error('DEMO_SESSION_REQUIRED');
    const links = getUserBrowserLinks();
    const id = input.conversationId.trim();
    if (action === 'demoRun') {
      if (!links.demoRun) throw new Error('DEMO_UNAVAILABLE');
      return links.demoRun(id, input.skill, input.values);
    }
    if (!links[action]) throw new Error('DEMO_UNAVAILABLE');
    return links[action](id);
  };
}

export const demoRoutes = {
  demoRoutine: async ({ getUserBrowserLinks }: Context, payload: unknown) => {
    const { routineRequest } = await import('./demoRoutine');
    const links = getUserBrowserLinks() as Partial<UserBrowserLinkService>;
    return routineRequest(payload, id => links.demoStartUrl?.(id));
  },
  demoSkills: runHandler('demoSkills'),
  demoRun: runHandler('demoRun'),
  demoRunState: runHandler('demoRunState'),
  demoRunStop: runHandler('demoRunStop'),
  demoTrial: ({ getUserBrowserLinks }: TrialContext, payload: unknown) => {
    const input = payload as { conversationId: string; draftId: string; values?: string[][] };
    if (typeof input?.conversationId !== 'string') throw new Error('DEMO_SESSION_REQUIRED');
    const links = getUserBrowserLinks();
    if (!links.demoTrial) throw new Error('DEMO_UNAVAILABLE');
    return links.demoTrial(input.conversationId, input.draftId, input.values);
  },
  demoTrialProgress: ({ getUserBrowserLinks }: TrialContext, payload: unknown) => {
    const id = (payload as { conversationId?: string })?.conversationId;
    if (typeof id !== 'string') throw new Error('DEMO_SESSION_REQUIRED');
    const links = getUserBrowserLinks();
    if (!links.demoTrialProgress) throw new Error('DEMO_UNAVAILABLE');
    return links.demoTrialProgress(id);
  },
  demoSynthesize: draftHandler('demoSynthesize'),
  demoSave: draftHandler('demoSave'),
  demoRead: draftHandler('demoRead'),
  demoUpdate: draftHandler('demoUpdate'),
  demoStart: handler('start'),
  demoPause: handler('pause'),
  demoResume: handler('resume'),
  demoDiscard: handler('discard'),
  demoFinish: handler('finish'),
  demoState: handler('state'),
};
