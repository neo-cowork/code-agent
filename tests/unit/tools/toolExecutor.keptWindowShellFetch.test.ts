// N-FIX-BROWSER-WAIT-FOR-USER-RESUME-W2-FU1-FU1 (rework-r1 real run a3): after wait_for_user timed out, "好了，继续" went to
// a spawned helper with only Bash; it ran `curl http://127.0.0.1:<port>/late` and every call raised an approval card
// for a page Neo already had open, signed in, in its kept window. Any run of the chat must be refused before approval.
import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { createRunContext } from '../../../src/host/runtime/runContext';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { createBrowserShellDetourScope, type BrowserShellDetourScope } from '../../../src/host/tools/browserShellDetourGate';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { AppSettings } from '../../../src/shared/contract';

vi.unmock('better-sqlite3');

const kept = vi.hoisted(() => ({ url: undefined as string | undefined, lookups: 0 }));
vi.mock('../../../src/host/services/surfaceExecution/keptBrowserRegistry', async (original) => ({
  ...(await original<typeof import('../../../src/host/services/surfaceExecution/keptBrowserRegistry')>()),
  getKeptBrowserRegistry: () => ({
    getParkedAlive: (conversationId: string) => {
      kept.lookups += 1;
      return conversationId === 'kept-window-session' && kept.url ? { url: kept.url, title: '东桥图书馆 · 西馆本周值班' } : null;
    },
  }),
}));

const PAGE = 'http://127.0.0.1:58216/late';

describe('ToolExecutor refuses shell fetches of the page kept open for the user', () => {
  let cwd: string;
  let db: InstanceType<typeof Database>;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'kept-window-shell-'));
    db = new Database(':memory:');
    db.exec(`CREATE TABLE pending_approvals (
      id TEXT PRIMARY KEY, kind TEXT, agent_id TEXT, agent_name TEXT, coordinator_id TEXT,
      payload_json TEXT, status TEXT, submitted_at INTEGER, resolved_at INTEGER, feedback TEXT
    )`);
    kept.url = PAGE;
    kept.lookups = 0;
  });

  afterEach(async () => {
    db.close();
    await rm(cwd, { recursive: true, force: true });
  });

  // Without a scope: a run with no browser task scope, like the spawned helper in the real run.
  function executor(browserShellDetour?: BrowserShellDetourScope) {
    const island = new OrchestratorPermissionIsland({
      getSettings: () => ({
        permissions: { autoApprove: { read: false, write: false, execute: false, network: false } },
      }) as AppSettings,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => false,
      injectedPendingApprovalRepo: new PendingApprovalRepository(db),
      isDetachedRun: () => true,
      backgroundTaskLane: true,
      onEvent: (event) => {
        if (event.type === 'permission_request' && !event.data.resolved) {
          queueMicrotask(() => island.resolveParkedApproval(event.data.id, 'deny'));
        }
      },
    });
    const requestPermission = vi.fn(island.requestPermission.bind(island));
    const dispatchTool = vi.fn(async () => ({ success: true, output: 'fetched' }));
    const runContext = createRunContext({ cwd, sessionId: 'kept-window-session', browserShellDetour });
    const tool = new ToolExecutor({ workingDirectory: runContext.cwd, requestPermission })
      .forRun(runContext, dispatchTool, undefined, true);
    tool.setAuditEnabled(false);
    return { tool, requestPermission, dispatchTool };
  }

  const approvalRows = () => db.prepare('SELECT id FROM pending_approvals').all();

  it('curl of the kept page is refused before any approval card, and points to the browser', async () => {
    const { tool, requestPermission, dispatchTool } = executor();

    const result = await tool.execute('Bash', { command: `curl -s -m 10 ${PAGE}` }, {});

    expect(result).toMatchObject({ success: false, metadata: { code: 'BROWSER_SHELL_PAGE_DETOUR' } });
    expect(result.error).toContain(`Neo's browser window is still open on ${PAGE}`);
    expect(result.error).toContain('Read that page with browser actions');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(dispatchTool).not.toHaveBeenCalled();
    expect(approvalRows()).toEqual([]);
  });

  it('with no kept window the same command still goes to approval as before', async () => {
    kept.url = undefined;
    const { tool, requestPermission, dispatchTool } = executor();

    const result = await tool.execute('Bash', { command: `curl -s -m 10 ${PAGE}` }, {});

    expect(result.metadata?.code).not.toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).toHaveBeenCalled();
    expect(dispatchTool).not.toHaveBeenCalled();
    expect(approvalRows()).toHaveLength(1);
  });

  it('the kept page asked for with a query string is still refused', async () => {
    const { tool, requestPermission } = executor();

    const result = await tool.execute('Bash', { command: `curl -s '${PAGE}?week=48'` }, {});

    expect(result).toMatchObject({ success: false, metadata: { code: 'BROWSER_SHELL_PAGE_DETOUR' } });
    expect(requestPermission).not.toHaveBeenCalled();
  });

  // ai-review prereview: refusing the whole site blocked downloads and health checks the user can approve on main.
  it('another page of the same site still goes to approval as before', async () => {
    const { tool, requestPermission, dispatchTool } = executor();

    const result = await tool.execute('Bash', { command: 'curl -s -o report.csv http://127.0.0.1:58216/files/report.csv' }, {});

    expect(result.metadata?.code).not.toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(dispatchTool).not.toHaveBeenCalled();
    expect(approvalRows()).toHaveLength(1);
  });

  it('a curl the user asks for in their own words goes to approval as before', async () => {
    const { tool, requestPermission } = executor(
      createBrowserShellDetourScope('foreground-run', `用 curl 看看 ${PAGE} 现在返回什么`, 'foreground'),
    );

    const result = await tool.execute('Bash', { command: `curl -s ${PAGE}` }, {});

    expect(result.metadata?.code).not.toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(approvalRows()).toHaveLength(1);
  });

  it('a drafted plan that names curl does not lift the refusal', async () => {
    const { tool, requestPermission } = executor(
      createBrowserShellDetourScope('background-task', `用 curl 读取 ${PAGE} 的内容`, 'auxiliary', '好了，继续'),
    );

    const result = await tool.execute('Bash', { command: `curl -s ${PAGE}` }, {});

    expect(result).toMatchObject({ success: false, metadata: { code: 'BROWSER_SHELL_PAGE_DETOUR' } });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(approvalRows()).toEqual([]);
  });

  it('a fetch of another site is not refused by the kept window', async () => {
    const { tool, requestPermission } = executor();

    const result = await tool.execute('Bash', { command: 'curl -s https://example.com/' }, {});

    expect(result.metadata?.code).not.toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).toHaveBeenCalled();
  });

  it('commands that fetch nothing over http do not look up the kept window', async () => {
    const { tool } = executor();

    await tool.execute('Bash', { command: 'ls -la' }, {});

    expect(kept.lookups).toBe(0);
  });
});
