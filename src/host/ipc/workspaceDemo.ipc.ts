import type { DemoAction } from '../../shared/contract/demoObservation';
import type { UserBrowserLinkService } from '../services/surfaceExecution/UserBrowserLinkService';

function handler(action: DemoAction) {
  return ({ getUserBrowserLinks }: { getUserBrowserLinks: () => Pick<UserBrowserLinkService, 'demo'> }, payload: unknown) => {
    const id = (payload as { conversationId?: unknown } | null)?.conversationId;
    if (typeof id !== 'string' || !id.trim()) throw new Error('DEMO_SESSION_REQUIRED');
    return getUserBrowserLinks().demo(id, action);
  };
}

export const demoRoutes = {
  demoStart: handler('start'),
  demoPause: handler('pause'),
  demoResume: handler('resume'),
  demoDiscard: handler('discard'),
  demoFinish: handler('finish'),
  demoState: handler('state'),
};
