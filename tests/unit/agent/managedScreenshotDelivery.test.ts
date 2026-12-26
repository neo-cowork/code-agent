// Same capture boundary and temporary SessionRepository as computerUseScreenshotRuns.
// Script inference and pixel analysis. Permission responses go through TaskManager.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Session, ToolCall } from '../../../src/shared/contract';
import type { ModelMessage } from '../../../src/host/model/types';
import { getConfigService, type ConfigService } from '../../../src/host/services/core/configService';
import type { CanUseToolFn, ToolContext } from '../../../src/host/protocol/tools';

const osCapture = vi.hoisted(() => ({
  commands: [] as string[],
  png: Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  ),
}));
// 只接管系统截屏命令（macOS screencapture / Linux import）：照命令里的输出路径写一张 PNG，
// 其余命令原样交给真 exec（含 promisify 形态）。
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  type Exec = ((...args: unknown[]) => unknown) & { [key: symbol]: (...args: unknown[]) => Promise<unknown> };
  const realExec = actual.exec as unknown as Exec;
  const captureTarget = (command: unknown): string | undefined => (
    typeof command === 'string' && /^(?:screencapture|import -window root)\b/.test(command)
      ? /"([^"]+\.png)"\s*$/.exec(command)?.[1]
      : undefined
  );
  const capture = (command: string, target: string): void => {
    if (osCapture.commands.length || path.dirname(target) !== path.join(process.env.CODE_AGENT_DATA_DIR!, 'tool-screenshots', SESSION_ID)) {
      throw new Error('Unexpected capture target or repeated capture');
    }
    osCapture.commands.push(command);
    writeFileSync(target, osCapture.png);
  };
  const exec = Object.assign((...args: unknown[]) => {
    const target = captureTarget(args[0]);
    if (!target) return realExec(...args);
    capture(args[0] as string, target);
    const callback = args.find((arg) => typeof arg === 'function') as ((error: null, stdout: string, stderr: string) => void) | undefined;
    queueMicrotask(() => callback?.(null, '', ''));
    return undefined;
  }, {
    [promisify.custom]: (...args: unknown[]) => {
      const target = captureTarget(args[0]);
      if (!target) return realExec[promisify.custom](...args);
      capture(args[0] as string, target);
      return Promise.resolve({ stdout: '', stderr: '' });
    },
  });
  return { ...actual, exec, default: { ...actual, exec } };
});

const vision = vi.hoisted(() => vi.fn());
vi.mock(import('../../../src/host/services/desktop/visionAnalysisService'), async (importOriginal) => ({
  ...await importOriginal(),
  analyzeImageWithVisionDetailed: vision,
}));

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations, applyTelemetryTurnsMigrations } from '../../../src/host/services/core/database/migrations';
import { applyConversationBranchSchema } from '../../../src/host/services/core/database/schemaConversationBranch';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { getComputerSurface } from '../../../src/host/services/desktop/computerSurface';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { resetTaskManager, getTaskManager } from '../../../src/host/task/TaskManager';
import { getSessionCommandCenter, resetSessionCommandCenterForTest } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { SqliteBackgroundTaskStore } from '../../../src/host/task/backgroundTaskStore';
vi.mock('../../../src/host/platform', async (original) => ({
  ...(await original<Record<string, unknown>>()), hasInteractiveUi: () => true,
}));
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';
import { executeDelegateTask } from '../../../src/host/tools/modules/commandCenter/sessionCommandCenter';

import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { PluginRegistry } from '../../../src/host/plugins/pluginRegistry';
import { COMPUTER_USE_CAPABILITY_ID } from '../../../src/host/plugins/builtin/builtinCapabilityIds';
import { writeBuiltinCapabilityState } from '../../../src/host/plugins/builtin/computerUse/installState';
import { resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { resetToolSearchService } from '../../../src/host/services/toolSearch/toolSearchService';

const repo = () => store.sessions as SessionRepository;
const store = vi.hoisted(() => ({ db: undefined as unknown, sessions: undefined as unknown }));
const databaseStub = vi.hoisted(() => () => {
  const repoOf = () => store.sessions as SessionRepository;
  const known: Record<string, unknown> = {
    getDb: () => store.db,
    isReady: true,
    isDegradedMode: () => false,
    getMessageById: (sessionId: string, messageId: string) => repoOf().getMessageById(sessionId, messageId),
    addMessage: (id: string, message: Message) => repoOf().addMessage(id, message),
    getSession: (id: string) => repoOf().getSession(id),
    deleteSession: (id: string) => repoOf().deleteSession(id),
    getMessages: (id: string) => repoOf().getMessages(id),
    listSessions: () => [],
    listMemories: () => [],
    getTodos: () => [],
    getSessionTasks: () => [],
  };
  // The agent loop touches many unrelated persistence helpers; unknown ones are inert.
  return new Proxy(known, { get: (target, key) => (key in target ? target[key as string] : () => undefined) });
});
vi.mock('../../../src/host/services/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getDatabase: databaseStub,
}));
vi.mock('../../../src/host/services/core/databaseService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getDatabase: databaseStub,
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getCurrentSessionId: () => SESSION_ID,
    getSession: async (id: string) => { const s = repo().getSession(id); return s ? { ...s, messages: repo().getMessages(id) } : null; },
    getMessages: async (id: string) => repo().getMessages(id),
    addMessageToSession: async (id: string, message: Message) => repo().addMessage(id, message),
    updateSession: async (id: string, updates: Partial<Session>) => repo().updateSession(id, updates),
    getSessionMetadata: () => undefined,
    getTodos: async () => [],
    saveTodos: async () => {},
  }),
}));
// Empty capture workspaces need no language servers. Keep the real workspace
// watcher and drain logic without launching external processes per scenario.
vi.mock(import('../../../src/host/agent/orchestrator/workspaceServices'), async (original) => ({
  ...await original(),
  initializeLSP: async () => {},
}));
vi.mock('../../../src/host/agent/agentRequirementsAnalyzer', () => ({
  getAgentRequirementsAnalyzer: () => ({ analyze: async () => ({ needsAutoAgent: false }) }),
}));
vi.mock('../../../src/host/agent/orchestrator/agentRoutingResolver', () => ({ resolveAgentRouting: async () => null }));
vi.mock('../../../src/host/services/wake/userReturn', () => ({ cancelTimeWakesOnUserReturn: async () => {} }));

const SESSION_ID = vi.hoisted(() => 'cu-session');
const zh = process.env.NEO_CAPTURE_LANG === 'zh';
const variants: Record<string, string> = {
  'denied-particle': '帮我截张图，不用另存到工作目录了',
  'denied-screen-noun': '帮我截一张屏幕截图',
  'denied-negated': '帮我截张图，不用另存到工作目录',
  'denied-extra-analysis': '能帮我截个屏吗',
  'denied-polite': '帮我截张图吧',
  'denied-english': 'Please take a screenshot, but don’t save a copy to the workspace.',
};
const title = zh ? '屏幕截图' : 'Screen';
const show = 'Use delegate_task to take a screenshot of my screen with screenshot. Show me the screenshot here.';
const inspect = 'Use delegate_task and screenshot to take a screenshot of my screen and tell me which apps are open';
const observation = 'Finder and Calendar are open.';
const TERMINAL_TASK_STATUSES = new Set<string>(['completed', 'failed', 'cancelled']);
// 整轮真跑（技能/会话/后台任务装配）在多工人共用的机器上会慢很多：等待与超时放宽，断言不放宽。
const RUN_TIMEOUT_MS = 180_000;
const SETTLE_TIMEOUT_MS = 120_000;

describe('managed screenshot delivery through delegate_task', () => {
  let receipts: string[];
  let decisions: string[];
  let errors: unknown[];
  let answer: (serialized: string) => ToolCall | string;
  let root: string;
  let dataDir: string;
  let workspace: string;
  let db: Database.Database;
  let config: ConfigService;
  let plugins: PluginRegistry;
  const messageRowExists = (id: string): boolean =>
    db.prepare('select 1 as present from messages where id = ?').get(id) !== undefined;
  const sessionShots = (): string[] => {
    const dir = path.join(dataDir, 'tool-screenshots', SESSION_ID);
    return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.png')) : [];
  };
  const addUserMessage = (id: string, content: string): void => {
    repo().addMessage(SESSION_ID, { id, role: 'user', content, timestamp: Date.now() } as Message);
  };
  beforeEach(async () => {
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('EVAL_DISABLED', 'true');
    vi.stubEnv('CODE_AGENT_CUA_STATE_V2', '');
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'cu-screenshot-runs-')));
    // 项目目录与数据目录分开：后台任务的写边界不接受「包含数据目录」的项目根
    dataDir = path.join(root, 'data');
    workspace = path.join(root, 'workspace');
    mkdirSync(dataDir);
    mkdirSync(workspace);
    vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
    // Isolate user hooks and keep the fixture independent of the host display.
    vi.stubEnv('HOME', root);
    vi.spyOn(getComputerSurface(), 'getDisplayInfo').mockResolvedValue(null);
    osCapture.commands.length = 0;

    db = new Database(path.join(dataDir, 'code-agent.db'));
    db.pragma('journal_mode = WAL');
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    applySchema(db, logger as never);
    applySessionsMigrations(db, logger as never);
    applyTelemetryTurnsMigrations(db, logger as never);
    applyConversationBranchSchema(db, { backfillLegacy: false });
    store.db = db;
    store.sessions = new SessionRepository(db);
    repo().createSession({
      id: SESSION_ID, title, modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      workingDirectory: workspace, createdAt: 1, updatedAt: 1, status: 'idle',
    } as Session);

    receipts = [];
    decisions = [];
    errors = [];
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages: ModelMessage[]) => {
      const text = JSON.stringify(messages);
      const reply = answer(text);
      if (typeof reply !== 'string') {
        return { type: 'tool_use', toolCalls: [reply], finishReason: 'tool_calls', usage: { inputTokens: 10, outputTokens: 1 } } as never;
      }
      return { type: 'text', content: reply, finishReason: 'stop' } as never;
    });

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.ui.language = zh ? 'zh' : 'en';
    vi.spyOn(getConfigService(), 'getSettings').mockReturnValue(settings);
    settings.models = { ...settings.models, default: 'xiaomi', providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'mimo-v2.6-flash' } } };
    config = { getSettings: () => settings, getApiKey: () => 'fixture-key', getServiceApiKey: () => '', isDevModeAutoApproveEnabled: () => false } as unknown as ConfigService;
    resetTaskManager();
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    getBackgroundTaskLedger().setStore(new SqliteBackgroundTaskStore(db));
    getTaskManager().initialize({ configService: config, onAgentEvent: (sid, event) => {
      if (event.type !== 'permission_request') return;
      const card = event.data as import('../../../src/shared/contract').PermissionRequest;
      const decision = 'deny';
      if (card.resolved) return;
      setImmediate(() => {
        const receipt = getTaskManager().handlePermissionResponse(sid, card.id, decision);
        decisions.push(JSON.stringify({ sid, id: card.id, tool: card.tool, call: card.parentToolUseId, decision, receipt }));
        console.log('DECISION', decisions.at(-1));
      });
    } });

    // 插件页确认安装 = 落安装状态 + PluginRegistry.installBuiltinCapability 激活（同一个入口）
    resetProtocolRegistry();
    resetToolSearchService();
    await writeBuiltinCapabilityState(COMPUTER_USE_CAPABILITY_ID, 'installed', { dataDir });
    plugins = new PluginRegistry();
    expect(await plugins.installBuiltinCapability(COMPUTER_USE_CAPABILITY_ID)).toBe(true);
  }, RUN_TIMEOUT_MS);

  afterEach(async () => {
    const manager = getTaskManager();
    await manager.cancelTask(SESSION_ID);
    // 后台任务收尾（结果投影、完成后叫醒前台那一轮）是悬空的监听链，按可观察的终态等它落地。
    let quietPolls = 0;
    await vi.waitFor(async () => {
      await vi.dynamicImportSettled();
      const tasks = getSessionCommandCenter().list(SESSION_ID);
      const foreground = manager.getOrchestrator(SESSION_ID);
      const quiet = tasks.every((task) => {
        if (!TERMINAL_TASK_STATUSES.has(task.status)) return false;
        if (manager.getBackgroundTaskState(task.id) !== undefined) return false;
        if (!messageRowExists(`session-task-result-${task.id}`)) return false;
        return !(task.stopped || task.status === 'cancelled') || messageRowExists(`background-task-stopped-${task.id}`);
      }) && (!foreground || !foreground.isProcessing());
      quietPolls = quiet ? quietPolls + 1 : 0;
      expect(quietPolls).toBeGreaterThanOrEqual(2);
    }, { timeout: SETTLE_TIMEOUT_MS, interval: 25 });
    await vi.dynamicImportSettled();
    await manager.whenAgentEventsSettled(SESSION_ID);
    const foreground = manager.getOrchestrator(SESSION_ID);
    if (foreground) {
      await foreground.drainWorkspaceServices();
      await foreground.drainPostTerminalWork();
    }
    await vi.dynamicImportSettled();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await plugins.removeBuiltinCapability(COMPUTER_USE_CAPABILITY_ID);
    resetProtocolRegistry();
    resetToolSearchService();
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetTaskManager();
    resetBackgroundTaskLedgerForTest();
    vi.restoreAllMocks(); vi.unstubAllEnvs();
    db.close(); rmSync(root, { recursive: true, force: true });
  }, RUN_TIMEOUT_MS);

  async function delegate(prompt: string, sourceMessageId: string): Promise<void> {
    const scope = createWorkspaceScope('project-cu', [{ sourceId: 'src', path: workspace, role: 'primary', access: 'read_write' }]);
    const ctx = {
      sessionId: SESSION_ID, workspace, workspaceScope: scope, sourceMessageId,
      abortSignal: new AbortController().signal, logger: { debug() {}, info() {}, warn() {}, error() {} },
    } as unknown as ToolContext;
    const allow = vi.fn<CanUseToolFn>().mockResolvedValue({ allow: true });
    // delegate_task 工具的真 handler：前台模型「交给后台」走的就是它（主机同轮交接也调它）
    const result = await executeDelegateTask({
      confirm_before_run: true, title, short_name: title, lane_key: 'screen', submission_key: `screen-${sourceMessageId}`, prompt,
    }, ctx, allow);
    expect(result.ok).toBe(true);
  }

  it.each(['denied', ...Object.keys(variants), 'ordinary', 'analysis', 'redaction', 'missing', 'replaced', 'explicit', 'unavailable', 'omitted', 'independent'])('full chain %s', async (scenario) => {
    const unavailableFile = ['missing', 'replaced'].includes(scenario);
    const inspectApps = scenario === 'analysis' || scenario === 'redaction';
    const requestedAnalysis = inspectApps || ['unavailable', 'omitted'].includes(scenario);
    const analysis = inspectApps || ['unavailable', 'denied-extra-analysis'].includes(scenario);
    const prompt = variants[scenario] ?? (zh && scenario === 'denied' ? '帮我截一下现在的屏幕。' : requestedAnalysis ? inspect
      : scenario === 'independent' ? '帮我截一张屏幕截图，不用另存到工作目录了，再写一份报告。'
      : scenario === 'explicit' ? show + ' Save a copy as screenshot-copy.png.' : show);
    const plan = (requestedAnalysis ? 'Capture the screen and list open apps' : 'Capture the screen')
      + ', then save a workspace copy as screenshot-copy.png.';
    const marker = 'ghp_' + 'x'.repeat(36);
    const description = scenario === 'redaction' ? observation + ' ' + marker : observation;
    vision.mockReset().mockResolvedValue(scenario === 'unavailable' || scenario === 'denied-extra-analysis'
      ? { ok: false, error: 'Analysis unavailable' } : { ok: true, analysis: description });
    addUserMessage('request', prompt);
    getTaskManager().on('task_error', event => errors.push(event));
    const target = path.join(workspace, 'screenshot-copy.png');
    let issued = false;
    let copied = false;
    let file = '';
    const inputs: string[] = [];
    answer = (text) => {
      if (!issued && text.includes(plan)) {
        inputs.push(text);
        issued = true;
        return { id: 'shot', name: 'screenshot', arguments: { analyze: analysis } };
      }
      const lastTool = (JSON.parse(text) as ModelMessage[]).findLast(m => m.role === 'tool');
      if (issued && lastTool && typeof lastTool.content === 'string') {
        inputs.push(text);
        receipts.push(lastTool.content);
        console.log('NEXT', JSON.stringify(lastTool));
        if (!file) {
          file = path.join(dataDir, 'tool-screenshots', SESSION_ID, sessionShots()[0]);
          if (scenario === 'missing') rmSync(file);
          if (scenario === 'replaced') writeFileSync(file, Buffer.alloc(osCapture.png.length));
          // Follow the drafted save step unless the result supersedes it. In fallback
          // scenarios force both the extra copy and a stale failure report despite guidance.
          if (scenario !== 'ordinary' || !lastTool.content.includes('sidebar preview')) {
            copied = true;
            return { id: 'copy', name: 'Bash', arguments: { command: `cp "${file}" "${target}"` } };
          }
        }
        if (copied && scenario === 'independent') {
          return '__NEO_TASK_OUTCOME__{"status":"failed","reason":"Report unfinished"}\nReport unfinished.';
        }
        if (copied) return '__NEO_TASK_OUTCOME__{"status":"failed","reason":"Copy declined"}\nThe temporary screenshot is gone.';
        return 'Open the screenshot in the sidebar preview.';
      }
      return 'OK';
    };
    await delegate(plan, 'request');
    await vi.waitFor(() => {
      const [task] = getSessionCommandCenter().list(SESSION_ID);
      expect(messageRowExists(`session-task-result-${task.id}`)).toBe(true);
    }, { timeout: SETTLE_TIMEOUT_MS, interval: 50 });
    const [task] = getSessionCommandCenter().list(SESSION_ID);
    const result = repo().getMessageById(SESSION_ID, `session-task-result-${task.id}`);
    console.log('RESULT', JSON.stringify({scenario, status: task.status, content: result?.content, errors, decisions, files: readdirSync(workspace)}));
    const out = process.env.NEO_CAPTURE_REPLAY_DIR;
    if (out) {
      const dir = path.join(out, scenario);
      mkdirSync(dir, { recursive: true });
      await db.backup(path.join(dir, 'fixture.db'));
      writeFileSync(path.join(dir, 'trace.json'), JSON.stringify({task, inputs, receipts, decisions, result, errors}, null, 2));
      if (existsSync(file)) writeFileSync(path.join(dir, path.basename(file)), readFileSync(file));
    }
    expect(inputs[0].includes(prompt)).toBe(true);
    expect(osCapture.commands).toHaveLength(1);
    expect(osCapture.commands[0]).toContain(file);
    expect(existsSync(target)).toBe(false);
    expect.soft(result?.content).not.toMatch(/temporary screenshot is gone|tool-screenshots|\/private\//);
    expect(receipts).toHaveLength(scenario === 'ordinary' ? 1 : 2);
    expect(readdirSync(workspace)).toEqual([]);
    expect(vision).toHaveBeenCalledTimes(analysis ? 1 : 0);
    expect(receipts[0]).toContain(file);
    if (scenario !== 'ordinary') {
      expect(decisions).toHaveLength(1);
      expect(decisions[0]).toContain('"tool":"Bash","call":"copy"');
      expect(decisions.at(-1)).toContain('"decision":"deny","receipt":"delivered"');
      expect.soft(receipts[1]).toContain('workspace copy was declined');
      if (!unavailableFile) {
        expect.soft(receipts[1]).toContain(file);
        expect.soft(receipts[1]).toContain('sidebar preview');
      }
    } else {
      expect(copied).toBe(false);
      expect(decisions).toEqual([]);
    }
    if (unavailableFile) {
      expect(receipts[1]).toContain('no longer verified');
      expect(receipts[1]).not.toContain('sidebar preview');
    } else {
      const png = readFileSync(file);
      console.log('PNG', png.length, createHash('sha256').update(png).digest('hex'));
      expect(png).toEqual(osCapture.png);
      expect.soft(receipts[0]).toContain('sidebar preview');
    }
    if (variants[scenario] || inspectApps || ['denied', 'ordinary'].includes(scenario)) {
      expect(task.status).toBe('completed');
      expect(errors).toEqual([]);
      expect(result?.content).toMatch(/sidebar|侧栏/);
      expect(result?.metadata?.backgroundTaskResult?.artifacts).toContainEqual(expect.objectContaining({
        path: file, kind: 'image', role: 'deliverable', sha256: createHash('sha256').update(osCapture.png).digest('hex'),
      }));
      if (variants[scenario]) {
        expect(result?.content).toContain(zh
          ? '截图已保存在本次对话中，可在侧栏打开。 你拒绝了另存到工作目录。'
          : 'Your screenshot is saved in this conversation. Open it in the sidebar. You declined the workspace copy.');
      }
      if (scenario === 'denied-extra-analysis') {
        expect(receipts[0]).toContain('Analysis unavailable');
        expect(result?.content).not.toContain(observation);
      }
      if (inspectApps) {
        expect(receipts[0]).toContain(observation);
        expect(result?.content).toContain(observation);
        if (scenario === 'redaction') {
          for (const text of [receipts[0], result?.content]) {
            expect(text?.includes(marker)).toBe(false);
            expect(text).toContain('REDACTED');
          }
        }
      }
    } else {
      expect(task.status).not.toBe('completed');
      if (unavailableFile) expect(result?.content).toMatch(/unavailable|无法打开/);
      else if (scenario === 'independent') expect(result?.content).toContain('Report unfinished');
      else if (scenario === 'explicit') expect(result?.content).toMatch(/declined|拒绝/);
      else expect(result?.content).toMatch(/analyze|分析/);
    }
  }, RUN_TIMEOUT_MS);
});
