import type { UserBrowserLinkService } from '../services/surfaceExecution/UserBrowserLinkService';
import { resolveUserBrowserWorkspace } from './workspaceKeptResultPage';

type BrowserWorkbenchRouteLinks = Partial<Pick<
  UserBrowserLinkService,
  'controlTab' | 'inspectElement' | 'applyStylePreview'
>>;

interface BrowserWorkbenchRouteCtx {
  getUserBrowserLinks: () => BrowserWorkbenchRouteLinks;
}

export const browserWorkbenchRoutes = {
  controlUserBrowserTab: async ({ getUserBrowserLinks }: BrowserWorkbenchRouteCtx, payload: unknown) => {
    const tabPayload = payload as {
      conversationId: string;
      workspace?: string;
      action: 'new' | 'switch' | 'close';
      tabId?: string;
      url?: string;
    };
    const links = getUserBrowserLinks();
    if (!links.controlTab) {
      throw new Error('User browser tab control is unavailable.');
    }
    return await links.controlTab({
      conversationId: tabPayload.conversationId,
      workspace: await resolveUserBrowserWorkspace(
        tabPayload.conversationId,
        tabPayload.workspace,
      ),
      action: tabPayload.action,
      tabId: tabPayload.tabId,
      url: tabPayload.url,
    });
  },
  inspectBrowserElementAtPoint: async ({ getUserBrowserLinks }: BrowserWorkbenchRouteCtx, payload: unknown) => {
    const inspectPayload = payload as
      | { conversationId: string; workspace?: string; mode?: 'point'; x: number; y: number }
      | {
        conversationId: string;
        workspace?: string;
        mode: 'rect';
        rect: { x: number; y: number; width: number; height: number };
      };
    const links = getUserBrowserLinks();
    if (!links.inspectElement) {
      throw new Error('Browser element inspection is unavailable.');
    }
    const workspace = await resolveUserBrowserWorkspace(
      inspectPayload.conversationId,
      inspectPayload.workspace,
    );
    if (inspectPayload.mode === 'rect') {
      return await links.inspectElement({
        conversationId: inspectPayload.conversationId,
        workspace,
        mode: 'rect',
        rect: inspectPayload.rect,
      });
    }
    return await links.inspectElement({
      conversationId: inspectPayload.conversationId,
      workspace,
      mode: 'point',
      x: inspectPayload.x,
      y: inspectPayload.y,
    });
  },
  applyBrowserStylePreview: async ({ getUserBrowserLinks }: BrowserWorkbenchRouteCtx, payload: unknown) => {
    const stylePayload = payload as
      | {
        conversationId: string;
        workspace?: string;
        action: 'apply';
        selector: string;
        patch: Record<string, string | undefined>;
      }
      | {
        conversationId: string;
        workspace?: string;
        action: 'clear';
        selector?: string;
      };
    const links = getUserBrowserLinks();
    if (!links.applyStylePreview) {
      throw new Error('Browser style preview is unavailable.');
    }
    const workspace = await resolveUserBrowserWorkspace(
      stylePayload.conversationId,
      stylePayload.workspace,
    );
    if (stylePayload.action === 'clear') {
      return await links.applyStylePreview({
        conversationId: stylePayload.conversationId,
        workspace,
        action: 'clear',
        selector: stylePayload.selector,
      });
    }
    return await links.applyStylePreview({
      conversationId: stylePayload.conversationId,
      workspace,
      action: 'apply',
      selector: stylePayload.selector,
      patch: stylePayload.patch,
    });
  },
};
