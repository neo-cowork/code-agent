import Database from 'better-sqlite3';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { app } from '../../../src/host/platform';
import { browserActionSchema } from '../../../src/host/plugins/builtin/browserControl/browserAction.schema';
import { browserSchema } from '../../../src/host/plugins/builtin/browserControl/browser.schema';
import { createRunContext } from '../../../src/host/runtime/runContext';
import {
  MANAGED_BROWSER_ARTIFACT_DIR,
  MANAGED_BROWSER_ARTIFACT_ROOT_DIR,
} from '../../../src/host/services/infra/browser/managedBrowserHelpers';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { createBrowserShellDetourScope } from '../../../src/host/tools/browserShellDetourGate';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import type { AppSettings } from '../../../src/shared/contract';

vi.unmock('better-sqlite3');

const origin = 'http://127.0.0.1:4173';
const browserPrompt = `帮我打开报名页 ${origin}/form，页面先留着别关`;
const userFillPrompt = `帮我打开社区羽毛球活动的报名页 ${origin}/badminton，页面先留着别关，我自己来填`;

describe('ToolExecutor auxiliary browser shell detours', () => {
  let cwd: string;
  let db: InstanceType<typeof Database>;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'browser-shell-detour-'));
    db = new Database(':memory:');
    db.exec(`CREATE TABLE pending_approvals (
      id TEXT PRIMARY KEY, kind TEXT, agent_id TEXT, agent_name TEXT, coordinator_id TEXT,
      payload_json TEXT, status TEXT, submitted_at INTEGER, resolved_at INTEGER, feedback TEXT
    )`);
  });

  afterEach(async () => {
    db.close();
    await rm(cwd, { recursive: true, force: true });
  });

  function executor(openingPrompt?: string, forcePermissionHandler = true, mode?: 'auxiliary' | 'foreground', userPrompt?: string) {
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
    // Only final tool dispatch is substituted. Permission classification, approval, and SQLite are real.
    const dispatchTool = vi.fn(async () => ({ success: true, output: 'Navigated' }));
    const runContext = createRunContext({
      cwd,
      sessionId: 'browser-detour-session',
      browserShellDetour: openingPrompt === undefined
        ? undefined
        : createBrowserShellDetourScope('browser-detour-task', openingPrompt, mode, userPrompt),
    });
    const tool = new ToolExecutor({ workingDirectory: runContext.cwd, requestPermission })
      .forRun(runContext, dispatchTool, undefined, forcePermissionHandler);
    tool.setAuditEnabled(false);
    return { tool, requestPermission, dispatchTool };
  }

  const approvalRows = () => db.prepare('SELECT id FROM pending_approvals').all();

  it.each(['auxiliary', 'foreground'] as const)('refuses an OS opener before %s approval', async (mode) => {
    const { tool, requestPermission, dispatchTool } = executor(userFillPrompt, true, mode);
    const result = await tool.execute('Bash', { command: `open "${origin}/badminton"; echo "exit=$?"` }, {});
    expect(result).toMatchObject({ success: false, metadata: { code: 'BROWSER_SHELL_OPEN_DETOUR' } });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(approvalRows()).toEqual([]);
    expect(dispatchTool).not.toHaveBeenCalled();
  });

  it.each([
    `curl -sS -o /dev/null -w "%{http_code}" ${origin}/form`,
    `URL=${origin}/submit; env curl -d name=sample --url "$URL" && cat result-page.html`,
    `bash -c 'wget -qO- ${origin}/form'`,
  ])('refuses same-origin background %s before any approval or dispatch', async (command) => {
    const { tool, requestPermission, dispatchTool } = executor(browserPrompt);
    const result = await tool.execute('Bash', { command }, {});
    expect(result).toMatchObject({ success: false, metadata: { code: 'BROWSER_SHELL_PAGE_DETOUR' } });
    expect(requestPermission).not.toHaveBeenCalled();
    expect(approvalRows()).toEqual([]);
    expect(dispatchTool).not.toHaveBeenCalled();
  });

  it.each([
    ['another host', 'http://example.test:4173', browserPrompt],
    ['another port', 'http://127.0.0.1:4174', browserPrompt],
    ['another scheme', 'https://127.0.0.1:4173', browserPrompt],
    ['foreground', origin, undefined],
    ['non-browser opening prompt', origin, `Check the API response at ${origin}/form`],
  ])('passes %s to the existing permission path', async (_label, target, openingPrompt) => {
    const { tool, requestPermission } = executor(openingPrompt);
    const result = await tool.execute('Bash', { command: `curl ${target}/form` }, {});
    expect(result.metadata?.code).not.toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(approvalRows()).toHaveLength(1);
  });

  it.each([
    ['English', `POST the signup form to ${origin}/ingest`],
    ['Chinese', `把表单数据提交到 ${origin}/ingest`],
  ])('routes a direct %s form submission to the existing approval path', async (_language, openingPrompt) => {
    const { tool, requestPermission, dispatchTool } = executor(openingPrompt);
    const result = await tool.execute('Bash', { command: `curl -d name=sample ${origin}/ingest` }, {});
    expect(result.metadata?.code).not.toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(approvalRows()).toHaveLength(1);
    expect(dispatchTool).not.toHaveBeenCalled();
  });

  it.each([
    ['English', `Open the signup form at ${origin}/form`],
    ['Chinese', `打开报名表单 ${origin}/form`],
  ])('refuses a shell probe before opening the form requested in %s', async (_language, openingPrompt) => {
    const { tool, requestPermission } = executor(openingPrompt);
    const result = await tool.execute('Bash', { command: `curl ${origin}/form` }, {});
    expect(result.metadata?.code).toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(approvalRows()).toEqual([]);
  });

  const fetchUrl = 'https://example.com';
  const fetchPlan = `抓取网页 ${fetchUrl}`;
  const fetchRequest = `用 curl 帮我把 ${fetchUrl} 的网页抓下来`;
  const fetchCommand = `curl ${fetchUrl} -o example.html`;

  it.each([
    ['curl', fetchRequest, fetchCommand],
    ['wget', `Fetch ${fetchUrl} with wget`, `wget ${fetchUrl} -O example.html`],
    ['two separate commands', `用两条单独的 curl 命令抓取网页 ${fetchUrl} 和 https://example.org`, fetchCommand],
    ['literal command', fetchCommand, fetchCommand],
    ['literal command with options before the URL', `Please curl -sS -o example.html "${fetchUrl}"`, fetchCommand],
  ])('routes an original %s request to approval before any navigation', async (_label, userPrompt, command) => {
    const { tool, requestPermission } = executor(fetchPlan, true, 'auxiliary', userPrompt);
    const result = await tool.execute('Bash', { command }, {});
    expect(result.metadata?.code).not.toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(approvalRows()).toHaveLength(1);
  });

  it.each([
    ['a plan-only subdomain', 'https://accounts.example.com', fetchRequest],
    ['a plan-only port', 'https://example.com:8443', fetchRequest],
    ['a plan-only scheme', 'http://example.com', fetchRequest],
    ['a plan URL with no target in the original request', fetchUrl, '用 curl 抓取这个网页'],
    ['a target the user forbids fetching with curl', fetchUrl, `请勿用 curl 抓取 ${fetchUrl} 的网页`],
  ])('preserves the pre-navigation refusal for %s', async (_label, target, userPrompt) => {
    const { tool, requestPermission, dispatchTool } = executor(
      `${fetchPlan}，并检查网页 ${target}/status`, false, 'auxiliary', userPrompt,
    );
    const result = await tool.execute('Bash', { command: `curl -sS ${target}/status` }, {});
    expect(result.metadata?.code).toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(approvalRows()).toEqual([]);
    expect(dispatchTool).not.toHaveBeenCalled();
  });

  const otherFetchUrl = 'https://example.org';

  it.each([fetchUrl, otherFetchUrl])('routes original fetch target %s to approval while guarding a plan-only target', async (url) => {
    const planOnlyUrl = 'https://accounts.example.com';
    const { tool, requestPermission, dispatchTool } = executor(
      `${fetchPlan} 和 ${otherFetchUrl}，并检查网页 ${planOnlyUrl}`,
      true, 'auxiliary', `用两条单独的 curl 命令抓取网页 ${fetchUrl} 和 ${otherFetchUrl}`,
    );
    const result = await tool.execute('Bash', { command: `curl ${url} -o example.html` }, {});
    expect(result.metadata?.code).not.toBe('BROWSER_SHELL_PAGE_DETOUR');
    const planOnly = await tool.execute('Bash', { command: `curl -sS ${planOnlyUrl}` }, {});
    expect(planOnly.metadata?.code).toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).toHaveBeenCalledOnce();
    expect(approvalRows()).toHaveLength(1);
    expect(dispatchTool).not.toHaveBeenCalled();
  });

  it('refuses curl after the same task navigates even when the original user requested curl', async () => {
    const registry = getProtocolRegistry();
    registry.register(browserSchema, async () => { throw new Error('Expected injected dispatch'); });
    try {
      const { tool, requestPermission } = executor(fetchPlan, false, 'auxiliary', fetchRequest);
      const navigation = await tool.execute(browserSchema.name, { action: 'navigate', url: fetchUrl }, {});
      expect(navigation).toMatchObject({ success: true });
      const result = await tool.execute('Bash', { command: fetchCommand }, {});
      expect(result.metadata?.code).toBe('BROWSER_SHELL_PAGE_DETOUR');
      expect(requestPermission).not.toHaveBeenCalled();
      expect(approvalRows()).toEqual([]);
    } finally {
      registry.unregister(browserSchema.name);
    }
  });

  it.each([`Open the form at ${fetchUrl}`, undefined])(
    'keeps the form probe guard when only the drafted plan names curl and original prompt is %s',
    async (userPrompt) => {
      const { tool, requestPermission } = executor(`${fetchPlan} with curl`, true, 'auxiliary', userPrompt);
      const result = await tool.execute('Bash', { command: fetchCommand }, {});
      expect(result.metadata?.code).toBe('BROWSER_SHELL_PAGE_DETOUR');
      expect(requestPermission).not.toHaveBeenCalled();
      expect(approvalRows()).toEqual([]);
    },
  );

  it.each([
    `打开报名表单 ${fetchUrl}，别用 curl`,
    `Open the form at ${fetchUrl}. Don't use curl.`,
    `Open the form at ${fetchUrl}. Curl is installed.`,
    `Open the form at ${fetchUrl}. Use curl to check the HTTP status of the form.`,
  ])('refuses a read-only shell probe before opening the requested form in %s', async (userPrompt) => {
    const { tool, requestPermission, dispatchTool } = executor(`Open the form at ${fetchUrl}`, true, 'auxiliary', userPrompt);
    const result = await tool.execute('Bash', { command: `curl -sS ${fetchUrl}` }, {});
    expect(result.metadata?.code).toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(approvalRows()).toEqual([]);
    expect(dispatchTool).not.toHaveBeenCalled();
  });

  it.each([
    `通过日志看到 curl 报错，打开 ${fetchUrl} 这个网页`,
    `Use the browser to open ${fetchUrl} and check whether curl is installed`,
    `Curl failed earlier. Open the page at ${fetchUrl}`,
  ])('refuses a read-only shell probe when curl is incidental in %s', async (userPrompt) => {
    const { tool, requestPermission, dispatchTool } = executor(`Open the page at ${fetchUrl}`, true, 'auxiliary', userPrompt);
    const result = await tool.execute('Bash', { command: `curl -sS ${fetchUrl}` }, {});
    expect(result.metadata?.code).toBe('BROWSER_SHELL_PAGE_DETOUR');
    expect(requestPermission).not.toHaveBeenCalled();
    expect(approvalRows()).toEqual([]);
    expect(dispatchTool).not.toHaveBeenCalled();
  });

  it.each([browserActionSchema, browserSchema])('records a successful $name navigate only in its own task', async (schema) => {
    const registry = getProtocolRegistry();
    registry.register(schema, async () => { throw new Error('Expected injected dispatch'); });
    try {
      const { tool, requestPermission } = executor('Inspect the browser', false);
      const navigation = await tool.execute(schema.name, { action: 'navigate', url: `${origin}/form` }, {});
      expect(navigation).toMatchObject({ success: true });
      const command = `curl ${origin}/form`;
      const sameTask = await tool.execute('Bash', { command }, {});
      expect(sameTask.metadata?.code).toBe('BROWSER_SHELL_PAGE_DETOUR');
      expect(requestPermission).not.toHaveBeenCalled();
      expect(approvalRows()).toEqual([]);

      const sibling = executor('Inspect the browser');
      const otherTask = await sibling.tool.execute('Bash', { command }, {});
      expect(otherTask.metadata?.code).not.toBe('BROWSER_SHELL_PAGE_DETOUR');
      expect(sibling.requestPermission).toHaveBeenCalledOnce();
    } finally {
      registry.unregister(schema.name);
    }
  });

  it.each([MANAGED_BROWSER_ARTIFACT_DIR, MANAGED_BROWSER_ARTIFACT_ROOT_DIR])(
    'refuses copying a browser artifact from %s before approval',
    async (directory) => {
      const { tool, requestPermission, dispatchTool } = executor('Inspect files');
      const screenshot = join(app.getPath('userData'), directory, 'screenshot.png');
      const result = await tool.execute('bash', { command: `cp "${screenshot}" copy.png` }, {});
      expect(result).toMatchObject({ success: false, metadata: { code: 'BROWSER_SHELL_ARTIFACT_DETOUR' } });
      expect(requestPermission).not.toHaveBeenCalled();
      expect(approvalRows()).toEqual([]);
      expect(dispatchTool).not.toHaveBeenCalled();
    },
  );
});
