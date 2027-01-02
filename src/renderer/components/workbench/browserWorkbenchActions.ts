import type {
  BrowserAreaInspectionResult,
  BrowserInspectedElement,
  BrowserInspectedElementRect,
  BrowserStylePreviewPatch,
  BrowserStylePreviewResult,
  ManagedBrowserSessionState,
} from '@shared/contract/desktop';
import type { SurfaceConversationSnapshotV1 } from '@shared/contract/surfaceExecution';
import { IPC_DOMAINS } from '@shared/ipc';
import { useSurfaceExecutionStore } from '../../stores/surfaceExecutionStore';

function domainBridge() {
  return window.codeAgentDomainAPI || window.domainAPI;
}

type BrowserTabControlAction = 'new' | 'switch' | 'close';

interface ControlUserBrowserTabResponse {
  snapshot: SurfaceConversationSnapshotV1;
  managedSession: ManagedBrowserSessionState;
}

export async function controlUserBrowserTab(input: {
  conversationId: string | null | undefined;
  workspace: string | null | undefined;
  action: BrowserTabControlAction;
  tabId?: string;
  url?: string;
}): Promise<ControlUserBrowserTabResponse | null> {
  const conversationId = input.conversationId?.trim();
  const workspace = input.workspace?.trim() ?? '';
  const bridge = domainBridge();
  if (!bridge || !conversationId) {
    throw new Error('Browser tab control requires conversation.');
  }
  const response = await bridge.invoke<ControlUserBrowserTabResponse | null>(
    IPC_DOMAINS.WORKSPACE,
    'controlUserBrowserTab',
    {
      conversationId,
      workspace,
      action: input.action,
      ...(input.tabId ? { tabId: input.tabId } : {}),
      ...(input.url ? { url: input.url } : {}),
    },
  );
  if (!response.success) {
    throw new Error(response.error?.message || `Browser tab ${input.action} failed.`);
  }
  if (response.data?.snapshot) {
    useSurfaceExecutionStore.getState().setNativeSnapshot(conversationId, response.data.snapshot);
  }
  return response.data ?? null;
}

export async function inspectBrowserElementAtPoint(input: {
  conversationId: string | null | undefined;
  workspace: string | null | undefined;
  x: number;
  y: number;
}): Promise<BrowserInspectedElement | null> {
  const conversationId = input.conversationId?.trim();
  const workspace = input.workspace?.trim() ?? '';
  const bridge = domainBridge();
  if (!bridge || !conversationId) return null;
  const response = await bridge.invoke<{ mode: 'point'; element: BrowserInspectedElement | null }>(
    IPC_DOMAINS.WORKSPACE,
    'inspectBrowserElementAtPoint',
    {
      conversationId,
      workspace,
      mode: 'point',
      x: input.x,
      y: input.y,
    },
  );
  if (!response.success || !response.data) return null;
  return response.data.element ?? null;
}

export async function inspectBrowserElementsInRect(input: {
  conversationId: string | null | undefined;
  workspace: string | null | undefined;
  rect: BrowserInspectedElementRect;
}): Promise<BrowserAreaInspectionResult | null> {
  const conversationId = input.conversationId?.trim();
  const workspace = input.workspace?.trim() ?? '';
  const bridge = domainBridge();
  if (!bridge || !conversationId) return null;
  const response = await bridge.invoke<{ mode: 'rect'; area: BrowserAreaInspectionResult }>(
    IPC_DOMAINS.WORKSPACE,
    'inspectBrowserElementAtPoint',
    {
      conversationId,
      workspace,
      mode: 'rect',
      rect: input.rect,
    },
  );
  if (!response.success || !response.data) return null;
  return response.data.area ?? null;
}

export async function applyBrowserStylePreview(input: {
  conversationId: string | null | undefined;
  workspace: string | null | undefined;
  selector: string;
  patch: BrowserStylePreviewPatch;
}): Promise<BrowserStylePreviewResult | null> {
  const conversationId = input.conversationId?.trim();
  const workspace = input.workspace?.trim() ?? '';
  const bridge = domainBridge();
  if (!bridge || !conversationId) return null;
  const response = await bridge.invoke<{ action: 'apply'; result: BrowserStylePreviewResult }>(
    IPC_DOMAINS.WORKSPACE,
    'applyBrowserStylePreview',
    {
      conversationId,
      workspace,
      action: 'apply',
      selector: input.selector,
      patch: input.patch,
    },
  );
  if (!response.success || !response.data) {
    throw new Error(response.error?.message || 'Style preview failed.');
  }
  return response.data.result;
}

export async function clearBrowserStylePreview(input: {
  conversationId: string | null | undefined;
  workspace: string | null | undefined;
  selector?: string;
}): Promise<boolean> {
  const conversationId = input.conversationId?.trim();
  const workspace = input.workspace?.trim() ?? '';
  const bridge = domainBridge();
  if (!bridge || !conversationId) return false;
  const response = await bridge.invoke<{ action: 'clear'; cleared: boolean }>(
    IPC_DOMAINS.WORKSPACE,
    'applyBrowserStylePreview',
    {
      conversationId,
      workspace,
      action: 'clear',
      ...(input.selector ? { selector: input.selector } : {}),
    },
  );
  return Boolean(response.success && response.data?.cleared);
}
