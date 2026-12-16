// @vitest-environment jsdom
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { SubagentPermissionRequest } from '../../../src/host/agent/subagentExecutorTypes';
import { getSubagentPipeline, resetSubagentPipeline } from '../../../src/host/agent/subagentPipeline';
import { createSubagentToolRuntime } from '../../../src/host/agent/subagentToolRuntime';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import '../../../src/host/tools/protocolRegistry';
import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';

vi.mock('../../../src/host/services/project/projectService', () => ({
  getProjectService: () => ({ getProjectDetail: (id: string) => id === 'photos' ? { id } : undefined }),
}));

const state = vi.hoisted(() => ({
  sessionId: 'photo-session',
  language: 'zh' as 'zh' | 'en',
  request: undefined as (SubagentPermissionRequest & { id: string }) | undefined,
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const [{ zh }, { en }] = await Promise.all([
    import('../../../src/renderer/i18n/zh'),
    import('../../../src/renderer/i18n/en'),
  ]);
  return { useI18n: () => ({ t: state.language === 'zh' ? zh : en, language: state.language }) };
});
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: () => ({
    pendingPermissionRequest: state.request,
    pendingPermissionSessionId: state.sessionId,
    setPendingPermissionRequest: vi.fn(),
    recordPermissionDecision: vi.fn(),
    developerMode: false,
  }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (value: { currentSessionId: string }) => unknown) =>
    selector({ currentSessionId: state.sessionId }),
}));
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => false, invoke: vi.fn() },
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast: { error: vi.fn() } }));

afterEach(() => {
  cleanup();
  resetSubagentPipeline();
});

it.each(['read_only', 'read_write'])('asks once for folder access from a detached helper (%s)', async (access) => {
  const root = mkdtempSync(join(tmpdir(), 'photo-helper-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'project');
  const path = join(root, 'Downloads');
  mkdirSync(cwd);
  mkdirSync(path);
  const workspaceScope = createWorkspaceScope('photos', [
    { sourceId: 'primary', path: cwd, role: 'primary', access: 'read_write' },
  ]);
  const tool = 'request_directory';
  const { sessionId } = state;
  const pipeline = getSubagentPipeline();
  const policyContext = pipeline.createContext(
    { name: 'helper', prompt: 'Organize photos', tools: [tool], permissionPreset: 'development' }, cwd,
  );
  // Let a regressed pre-gate continue so both requests are observable. Never grant the folder.
  const request = vi.fn(async (req: SubagentPermissionRequest) => req.type === 'file_write');
  const identity = { agentId: 'helper', runId: 'photo-run', parentToolUseId: 'spawn' };
  const { executor, policy } = createSubagentToolRuntime({
    context: {
      sessionId, cwd, workspace: cwd, workspaceScope, runId: identity.runId,
      modelConfig: { provider: 'mock', model: 'unused' },
      executionTopology: 'async_agent', resolver: getToolResolver(),
      permission: { request }, events: { emit: vi.fn(), detached: true },
      abortSignal: new AbortController().signal,
    },
    sessionId, identity, effectiveMode: 'default',
    allowedToolNames: new Set([tool]), policyName: 'development',
    checkToolExecution: (req) => pipeline.checkToolExecution(policyContext, req),
  });
  executor.setAuditEnabled(false);
  await executor.execute(tool, { path, access, reason: 'Organize photos' }, { sessionId, subagentPolicy: policy });
  const requests = request.mock.calls.map(([req]) => req);
  expect(requests.map(req => req.type)).toEqual(['directory_access']);
  expect(requests[0]).toMatchObject({ tool, details: { path, requestedAccess: access } });

  expectFolderCard(requests[0], access);
  // Replay the same module request with only the permission-level type changed.
  expectFolderCard({ ...requests[0], type: 'file_write' }, access);
  expectFolderCard({ ...requests[0], type: 'file_read' }, access);
});

function expectFolderCard(request: SubagentPermissionRequest, access: string) {
  state.request = { ...request, id: 'folder-request' };
  for (const language of ['zh', 'en'] as const) {
    state.language = language;
    const card = render(createElement(PermissionCard));
    const text = card.container.textContent;
    const zh = language === 'zh';
    expect(text).toContain(zh ? '访问其他文件夹' : 'Access another folder');
    expect(text).toContain(zh ? '允许访问这个文件夹？' : 'Allow access to this folder?');
    expect(text).toContain('Downloads');
    expect(text).toContain(access === 'read_only' ? (zh ? '仅查看' : 'only view') : (zh ? '查看和修改' : 'view and change'));
    expect(text).not.toMatch(/写入文件|将写入|可能覆盖现有内容|约|Write|overwrite/iu);
    card.unmount();
  }
}

it('does not present a generic executor pre-gate as a folder grant', () => {
  state.language = 'zh';
  state.request = {
    id: 'pre-gate', tool: 'request_directory', type: 'file_write',
    details: { path: '/Downloads', access: 'read_write' },
  };
  const card = render(createElement(PermissionCard));
  expect(card.container.textContent).not.toContain('允许访问这个文件夹？');
  expect(card.container.textContent).toContain('Downloads');
});
