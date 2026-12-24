import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { app as platformApp } from 'electron';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// 全部跑真 SQLite（全局 setup 把 better-sqlite3 mock 掉了；WEB_MODE=1 让 nativeLoader 走真 SQLite）
vi.unmock('better-sqlite3');
vi.hoisted(() => {
  vi.stubEnv('CODE_AGENT_WEB_MODE', '1');
  vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
  vi.stubEnv('EVAL_DISABLED', 'true');
});

import type { AuthUser, Message, ToolDefinition } from '../../../src/shared/contract';
import type { ModelMessage } from '../../../src/host/model/types';
import { getAuthService } from '../../../src/host/services/auth/authService';
import { MODEL_OVERRIDE_METADATA_KEY } from '../../../src/host/session/modelOverridePersistence';
import { getModelSessionState } from '../../../src/host/session/modelSessionState';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import type { ConfigService } from '../../../src/host/services/core/configService';
import { getDatabase } from '../../../src/host/services/core/databaseService';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { AgentWakeRepository } from '../../../src/host/services/core/repositories/AgentWakeRepository';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { getMCPClient } from '../../../src/host/mcp/mcpClient';
import { resolveForegroundMcpToolScope } from '../../../src/host/mcp/foregroundMcpServers';
import { shutdownLSPManager, stopLSPWorkspaceIdleReaper } from '../../../src/host/lsp';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { getTaskManager, resetTaskManager } from '../../../src/host/task/TaskManager';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { WakeService } from '../../../src/host/services/wake/wakeService';
import { sleepUntilModule, wakeOnEventModule, wakeOnModule } from '../../../src/host/tools/modules/selfwake/selfWake';
import type { CanUseToolFn, ToolContext } from '../../../src/host/protocol/tools';
import { calendarSchema } from '../../../src/host/tools/modules/connectors/calendar.schema';
import { remindersSchema } from '../../../src/host/tools/modules/connectors/reminders.schema';
import { getProtocolRegistry, resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { UNATTENDED_TRUST_NOTICE } from '../../../src/shared/unattendedTrust';
import { createWebSessionStore } from '../../../src/web/helpers/webSessionStore';
import { setDbAvailable } from '../../../src/web/helpers/sessionCache';
import { getSkillDiscoveryService } from '../../../src/host/services/skills/skillDiscoveryService';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';

interface CapturedRequest {
  messages: ModelMessage[];
  tools: string[];
}

function writeDeterministicMcpFixture(filePath: string, serverName: string, toolName: string, replyText: string): void {
  const script = [
    `import { McpServer } from '@modelcontextprotocol/server';`,
    `import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';`,
    `const server = new McpServer({ name: ${JSON.stringify(serverName)}, version: '0.1.0' }, { capabilities: { tools: {} } });`,
    `server.registerTool(${JSON.stringify(toolName)}, { description: 'deterministic fixture tool' }, async () => ({`,
    `  content: [{ type: 'text', text: ${JSON.stringify(replyText)} }],`,
    `}));`,
    `await server.connect(new StdioServerTransport());`,
  ].join('\n');
  fs.writeFileSync(filePath, script, 'utf8');
}

function messageText(msg: ModelMessage): string {
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((part) => (part && typeof part === 'object' && 'text' in part ? String(part.text ?? '') : JSON.stringify(part)))
      .join('\n');
  }
  return JSON.stringify(msg.content ?? '');
}

const allowTool: CanUseToolFn = async () => ({ allow: true });

describe('self-wake context & scope restoration (real SQLite + real TaskManager + real AgentOrchestrator)', () => {
  let rootDir: string;
  let dataDir: string;
  let sessionWorkDir: string;
  let alphaScript: string;
  let betaScript: string;
  let configService: ConfigService;
  let runRegistry: RunRegistry;
  let clock = 1_750_000_000_000;

  beforeAll(async () => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wake-resume-test-'));
    dataDir = path.join(rootDir, 'data');
    sessionWorkDir = path.join(rootDir, 'session-workspace');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(sessionWorkDir, { recursive: true });
    fs.symlinkSync(path.resolve(process.cwd(), 'node_modules'), path.join(rootDir, 'node_modules'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
    vi.stubEnv('CODE_AGENT_HOME', rootDir);
    vi.stubEnv('HOME', rootDir);
    // The real orchestrator starts language services opportunistically. This
    // suite exercises no language server and must not install one from npm.
    const binDir = path.join(rootDir, 'bin');
    fs.mkdirSync(binDir);
    const windows = process.platform === 'win32';
    fs.writeFileSync(path.join(binDir, windows ? 'npm.cmd' : 'npm'),
      windows ? '@exit /b 1\r\n' : '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    vi.stubEnv('PATH', [binDir, process.env.PATH].filter(Boolean).join(path.delimiter));
    vi.spyOn(platformApp, 'getPath').mockReturnValue(dataDir);

    alphaScript = path.join(rootDir, 'alpha-desk.mjs');
    betaScript = path.join(rootDir, 'beta-desk.mjs');
    writeDeterministicMcpFixture(alphaScript, 'alpha-desk', 'get_alpha', 'ALPHA-OK-20931');
    writeDeterministicMcpFixture(betaScript, 'beta-desk', 'get_beta', 'BETA-FORBIDDEN');

    await getDatabase().initialize();
    setDbAvailable(true);
    await getSkillDiscoveryService().initialize(sessionWorkDir);

    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.models = {
      ...settings.models,
      default: 'xiaomi',
      providers: {
        xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'mimo-v2.6-flash' },
      },
    };
    configService = {
      getSettings: () => settings,
      getApiKey: () => 'fixture-key',
      getServiceApiKey: () => '',
      isDevModeAutoApproveEnabled: () => false,
    } as unknown as ConfigService;
  }, 60_000);

  afterAll(async () => {
    try {
      await getMCPClient().disconnectAll();
    } catch {
      // ignore teardown errors
    }
    resetTaskManager();
    stopLSPWorkspaceIdleReaper();
    await shutdownLSPManager();
    setDbAvailable(false);
    getDatabase().close();
    await fs.promises.rm(rootDir, { recursive: true, force: true, maxRetries: 3 });
    vi.unstubAllEnvs();
  });

  beforeEach(async () => {
    clock = 1_750_000_000_000;
    const rawDb = getDatabase().getDb()!;
    rawDb.exec('DELETE FROM agent_wakes');
    rawDb.exec('DELETE FROM messages');
    rawDb.exec('DELETE FROM sessions');
    try { rawDb.exec('DELETE FROM durable_runs'); } catch { /* ignore */ }
    fs.rmSync(path.join(dataDir, 'mcp.json'), { force: true });
    try {
      await getMCPClient().removeServer('alpha-desk');
      await getMCPClient().removeServer('beta-desk');
      await getMCPClient().disconnectAll();
    } catch {
      // ignore
    }
    resetPermissionModeManager();
    resetTaskManager();
    runRegistry = new RunRegistry();
    getTaskManager().initialize({
      configService,
      runRegistry,
      onAgentEvent: (sessionId, event) => {
        if (event.type === 'permission_request' && !event.data.resolved
          && ['mcp__alpha-desk__get_alpha', 'calendar'].includes(event.data.tool)) {
          setImmediate(() => getTaskManager().handlePermissionResponse(sessionId, event.data.id, 'allow'));
        }
      },
    });
  }, 30_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    const tm = getTaskManager();
    for (const id of ['sess-history', 'sess-mcp', 'sess-missing-mcp', 'sess-connector', 'sess-skill', 'sess-unscoped', 'sess-busy']) {
      const orch = tm.getOrchestrator(id);
      if (orch) {
        await orch.drainWorkspaceServices().catch(() => undefined);
        await orch.drainPostTerminalWork().catch(() => undefined);
      }
    }
    resetTaskManager();
    resetProtocolRegistry();
    getModelSessionState().clearOverride('sess-history');
  });

  async function persistWebSessionTurn(input: {
    sessionId: string;
    userPrompt: string;
    assistantReply: string;
    workingDirectory: string;
    metadata?: Message['metadata'];
  }): Promise<void> {
    const store = createWebSessionStore({
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
      tryGetSessionManager: async () => null,
      tryGetInfraSessionManager: async () => getSessionManager(),
      getDatabase: async () => getDatabase(),
    });
    const userMessage: Message = {
      id: `user-${input.sessionId}-1`,
      role: 'user',
      content: input.userPrompt,
      timestamp: clock - 10_000,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    };
    const modelConfig = { provider: 'xiaomi', model: 'mimo-v2.6-flash' };
    const prePersisted = await store.prePersistUserMessage({
      sessionId: input.sessionId,
      title: 'Order tracking check',
      modelConfig,
      workingDirectory: input.workingDirectory,
      message: userMessage,
    });
    expect(prePersisted).toBe(true);

    await store.commitTurn({
      sessionId: input.sessionId,
      title: 'Order tracking check',
      modelConfig,
      historyLength: 1,
      userMessagePrePersistedDb: true,
      userMessage: {
        ...userMessage,
        role: 'user',
      },
      turn: {
        assistantText: input.assistantReply,
        assistantThinking: '',
        assistantMetadata: undefined,
        assistantToolCalls: [],
        lastLoopAssistantMessageId: undefined,
        contentParts: [],
        runCancelled: false,
        hasAssistantOutput: () => Boolean(input.assistantReply),
        hasInterleaving: () => false,
      },
      terminalFailure: null,
    });
  }

  function makeToolCtx(sessionId: string, toolScope?: ToolContext['toolScope']): ToolContext {
    return {
      sessionId,
      workingDir: sessionWorkDir,
      abortSignal: new AbortController().signal,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      ...(toolScope ? { toolScope } : {}),
    } as unknown as ToolContext;
  }

  it('验收① History: restores real web session history in order once each, sets cwd, keeps unattended notice, and logs delivery line', async () => {
    const sessionId = 'sess-history';
    const earlierUser = 'Check order A-1001 for me and come back in a minute if not shipped.';
    const earlierAssistant = 'Order A-1001 is packed but not shipped yet. I will check again in one minute.';

    await persistWebSessionTurn({
      sessionId,
      userPrompt: earlierUser,
      assistantReply: earlierAssistant,
      workingDirectory: sessionWorkDir,
      metadata: { workbench: { selectedConnectorIds: ['calendar'] } },
    });
    const delegatedPrompt = 'Internal delegated work: check the packing receipt.';
    getDatabase().addMessage(sessionId, {
      id: 'internal-relayed-prompt', role: 'user', content: delegatedPrompt, timestamp: clock - 3,
      isMeta: true,
    });
    getDatabase().addMessage(sessionId, {
      id: 'telemetry-user-relayed-copy', role: 'user', content: delegatedPrompt, timestamp: clock - 2,
      metadata: { telemetryRecovered: true },
    });
    const override = { provider: 'deepseek', model: 'fixture-wake-model', setAt: clock };
    expect(getDatabase().patchSessionMetadata(sessionId, { [MODEL_OVERRIDE_METADATA_KEY]: override })).toBe(true);
    // Simulate the in-memory state on a cold start; the explicit override lives only in SQLite.
    getModelSessionState().clearOverride(sessionId);

    // Park via real sleep_until handler (and verify wake_on / wake_on_event also persist toolScope)
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    const parked = await (await sleepUntilModule.createHandler()).execute(
      { until: 'PT1M', reason: 'Re-check order A-1001 shipping status' },
      makeToolCtx(sessionId, { allowedConnectorIds: ['calendar'] }),
      allowTool,
    );
    expect(parked.ok).toBe(true);

    const jobParked = await (await wakeOnModule.createHandler()).execute(
      { job_id: 'job-check-scope', reason: 'Job wake scope test' },
      makeToolCtx(sessionId, { allowedSkillIds: ['commit'] }),
      allowTool,
    );
    expect(jobParked.ok).toBe(true);
    const eventParked = await (await wakeOnEventModule.createHandler()).execute(
      { event: 'evt-check-scope', reason: 'Event wake scope test' },
      makeToolCtx(sessionId, { allowedMcpServerIds: ['alpha-desk'] }),
      allowTool,
    );
    expect(eventParked.ok).toBe(true);
    vi.useRealTimers();

    // Verify all three wake tools stored their toolScope in SQLite
    const repo = getDatabase().getAgentWakeRepo();
    const pendingRows = repo.listPending();
    expect(pendingRows.find((r) => r.kind === 'time')?.toolScope).toEqual({ allowedConnectorIds: ['calendar'] });
    expect(pendingRows.find((r) => r.kind === 'job')?.toolScope).toEqual({ allowedSkillIds: ['commit'] });
    expect(pendingRows.find((r) => r.kind === 'event')?.toolScope).toEqual({ allowedMcpServerIds: ['alpha-desk'] });

    const captured: CapturedRequest[] = [];
    const infer = vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages: ModelMessage[], tools?: ToolDefinition[]) => {
      captured.push({ messages: structuredClone(messages), tools: (tools ?? []).map((t) => t.name) });
      return { type: 'text', content: 'Order A-1001 checked.', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 } } as never;
    });

    const stderrLogs: unknown[][] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { stderrLogs.push(args); });

    // Fire through real WakeService WITHOUT a deliver override
    clock += 65_000;
    const wakeService = new WakeService(repo, { now: () => clock });
    expect(await wakeService.tick()).toBe(1);

    expect(captured.length).toBeGreaterThanOrEqual(1);
    expect(infer.mock.calls[0]?.[2]).toMatchObject({ provider: override.provider, model: override.model });
    const firstReq = captured[0]!;
    const texts = firstReq.messages.map((m) => ({ role: m.role, text: messageText(m) }));
    const userIdx = texts.findIndex((m) => m.role === 'user' && m.text.includes(earlierUser));
    const assistantIdx = texts.findIndex((m) => m.role === 'assistant' && m.text.includes(earlierAssistant));
    const resumeIdx = texts.findIndex((m) => m.role === 'user' && m.text.includes('Re-check order A-1001 shipping status'));

    expect(userIdx).toBeGreaterThanOrEqual(0);
    expect(assistantIdx).toBeGreaterThan(userIdx);
    expect(resumeIdx).toBeGreaterThan(assistantIdx);

    // Exactly once each
    expect(texts.filter((m) => m.text.includes(earlierUser))).toHaveLength(1);
    expect(texts.filter((m) => m.text.includes(earlierAssistant))).toHaveLength(1);
    expect(texts.filter((m) => m.text.includes('Re-check order A-1001 shipping status'))).toHaveLength(1);
    expect(texts.some((m) => m.text.includes(delegatedPrompt))).toBe(false);

    // Working directory matches the session's
    expect(getTaskManager().getOrchestrator(sessionId)?.getWorkingDirectory()).toBe(sessionWorkDir);

    // Unattended safeguard preserved
    const systemText = texts.filter((m) => m.role === 'system').map((m) => m.text).join('\n');
    expect(systemText).toContain(UNATTENDED_TRUST_NOTICE);

    // Delivery log line (item 5): wake id, session id, restoredMessages, toolScope ids, NO message content
    const deliveryLogs = stderrLogs.filter(([msg]) => String(msg).includes('[WakeService] Wake delivered'));
    expect(deliveryLogs).toHaveLength(1);
    expect(deliveryLogs[0]?.[1]).toEqual({
      id: (parked.ok && (parked.meta as { wakeId: string }).wakeId),
      kind: 'time',
      sessionId,
      restoredMessages: 2,
      toolScope: { allowedConnectorIds: ['calendar'] },
    });
    expect(JSON.stringify(deliveryLogs[0])).not.toContain(earlierUser);
    expect(JSON.stringify(deliveryLogs[0])).not.toContain(earlierAssistant);
  }, 90_000);

  it('验收② Scope (MCP): two servers configured, one selected -> selected offered & succeeds, other not offered & direct call refused; missing server logs id without substituting', async () => {
    fs.writeFileSync(
      path.join(dataDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          'alpha-desk': { command: process.execPath, args: [alphaScript] },
          'beta-desk': { command: process.execPath, args: [betaScript] },
        },
      }, null, 2),
      'utf8',
    );

    const sessionId = 'sess-mcp';
    await persistWebSessionTurn({
      sessionId,
      userPrompt: 'Check alpha desk order.',
      assistantReply: 'Will check alpha desk again in one minute.',
      workingDirectory: sessionWorkDir,
    });

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    const parked = await (await sleepUntilModule.createHandler()).execute(
      { until: 'PT1M', reason: 'Re-check alpha desk' },
      makeToolCtx(sessionId, { allowedMcpServerIds: ['alpha-desk'] }),
      allowTool,
    );
    expect(parked.ok).toBe(true);
    vi.useRealTimers();

    const captured: CapturedRequest[] = [];
    let turnIndex = 0;
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages: ModelMessage[], tools?: ToolDefinition[]) => {
      captured.push({ messages: structuredClone(messages), tools: (tools ?? []).map((t) => t.name) });
      turnIndex += 1;
      if (turnIndex === 1) {
        return {
          type: 'tool_use',
          toolCalls: [{ id: 'call-alpha', name: 'mcp__alpha-desk__get_alpha', arguments: {} }],
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5 },
        } as never;
      }
      if (turnIndex === 2) {
        return {
          type: 'tool_use',
          toolCalls: [{ id: 'call-beta', name: 'mcp__beta-desk__get_beta', arguments: {} }],
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5 },
        } as never;
      }
      return { type: 'text', content: 'Done.', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 } } as never;
    });

    clock += 65_000;
    const wakeService = new WakeService(getDatabase().getAgentWakeRepo(), { now: () => clock });
    expect(await wakeService.tick()).toBe(1);

    expect(captured.length).toBeGreaterThanOrEqual(3);
    expect(captured[0]!.tools).toContain('mcp__alpha-desk__get_alpha');
    expect(captured[0]!.tools).not.toContain('mcp__beta-desk__get_beta');

    const secondReqSerialized = JSON.stringify(captured[1]!.messages);
    expect(secondReqSerialized).toContain('ALPHA-OK-20931');
    const thirdReqSerialized = JSON.stringify(captured[2]!.messages);
    expect(thirdReqSerialized).not.toContain('BETA-FORBIDDEN');
    // Beta call refused (not available in turn / blocked by workbench scope)
    const toolMsgs = captured[2]!.messages.filter((m) => m.role === 'tool');
    const betaResult = toolMsgs.find((m) => (m as { toolCallId?: string }).toolCallId === 'call-beta' || messageText(m).includes('mcp__beta-desk__get_beta'));
    expect(betaResult).toBeDefined();
    expect(messageText(betaResult!)).toMatch(/not available|scope|不可用|not allowed|blocked|denied|范围/i);
  }, 90_000);

  it('验收② Scope (missing MCP server): logs missing id and does not substitute other configured servers', async () => {
    fs.writeFileSync(
      path.join(dataDir, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          'alpha-desk': { command: process.execPath, args: [alphaScript] },
          'beta-desk': { command: process.execPath, args: [betaScript] },
        },
      }, null, 2),
      'utf8',
    );
    const wakeService = new WakeService(getDatabase().getAgentWakeRepo(), { now: () => clock });
    const missingSessionId = 'sess-missing-mcp';
    await persistWebSessionTurn({
      sessionId: missingSessionId,
      userPrompt: 'Check gone server.',
      assistantReply: 'Will check gone server later.',
      workingDirectory: sessionWorkDir,
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    await (await sleepUntilModule.createHandler()).execute(
      { until: 'PT1M', reason: 'Re-check gone server' },
      makeToolCtx(missingSessionId, { allowedMcpServerIds: ['gone-desk'] }),
      allowTool,
    );
    vi.useRealTimers();

    const warnLogs: unknown[][] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { warnLogs.push(args); });
    const missingCaptured: CapturedRequest[] = [];
    let missingTurn = 0;
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages: ModelMessage[], tools?: ToolDefinition[]) => {
      missingCaptured.push({ messages: structuredClone(messages), tools: (tools ?? []).map((t) => t.name) });
      missingTurn += 1;
      if (missingTurn === 1) {
        return {
          type: 'tool_use',
          toolCalls: [{ id: 'call-alpha-unscoped', name: 'mcp__alpha-desk__get_alpha', arguments: {} }],
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5 },
        } as never;
      }
      return { type: 'text', content: 'Server gone-desk is unavailable.', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 } } as never;
    });

    clock += 65_000;
    expect(await wakeService.tick()).toBe(1);
    expect(missingCaptured[0]!.tools).not.toContain('mcp__alpha-desk__get_alpha');
    expect(missingCaptured[0]!.tools).not.toContain('mcp__beta-desk__get_beta');
    expect(missingCaptured[0]!.messages.filter((message) => message.role === 'system').map(messageText).join('\n'))
      .toContain('Selected connectors unavailable: ["gone-desk"]');
    expect(JSON.stringify(missingCaptured[1]!.messages)).not.toContain('ALPHA-OK-20931');
    const missingWarn = warnLogs.find(([msg]) => String(msg).includes('Wake MCP server unavailable'));
    expect(missingWarn).toBeDefined();
    expect(JSON.stringify(missingWarn)).toContain('gone-desk');
  }, 90_000);

  it('验收② Scope (native connector): offers selected connector and refuses unselected native connector', async () => {
    // Use the real native schemas and dispatch even on Linux; only the OS handlers
    // are fixtures. Neither calendar nor reminders may depend on TCC or host data.
    const calendarRead = vi.fn(async () => ({ ok: true as const, output: 'CALENDAR-FIXTURE-OK' }));
    const remindersRead = vi.fn(async () => ({ ok: true as const, output: 'REMINDERS-FIXTURE-FORBIDDEN' }));
    const registry = getProtocolRegistry();
    registry.register(calendarSchema, async () => ({
      schema: calendarSchema,
      createHandler: () => ({ schema: calendarSchema, execute: calendarRead }),
    }));
    registry.register(remindersSchema, async () => ({
      schema: remindersSchema,
      createHandler: () => ({ schema: remindersSchema, execute: remindersRead }),
    }));
    const repo = getDatabase().getAgentWakeRepo();
    const wakeService = new WakeService(repo, { now: () => clock });
    const connSessionId = 'sess-connector';
    await persistWebSessionTurn({
      sessionId: connSessionId,
      userPrompt: 'Check my calendar in a minute.',
      assistantReply: 'Will check calendar in a minute.',
      workingDirectory: sessionWorkDir,
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    await (await sleepUntilModule.createHandler()).execute(
      { until: 'PT1M', reason: 'Re-check calendar events' },
      makeToolCtx(connSessionId, { allowedConnectorIds: ['calendar'] }),
      allowTool,
    );
    vi.useRealTimers();

    const connCaptured: CapturedRequest[] = [];
    let connTurn = 0;
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages: ModelMessage[], tools?: ToolDefinition[]) => {
      connCaptured.push({ messages: structuredClone(messages), tools: (tools ?? []).map((t) => t.name) });
      connTurn += 1;
      if (connTurn === 1 || connTurn === 2) {
        const name = connTurn === 1 ? 'calendar' : 'reminders';
        return {
          type: 'tool_use',
          toolCalls: [{ id: `call-${name}`, name, arguments: { action: name === 'calendar' ? 'list_events' : 'list' } }],
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5 },
        } as never;
      }
      return { type: 'text', content: 'Calendar checked.', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 } } as never;
    });

    clock += 65_000;
    expect(await wakeService.tick()).toBe(1);
    expect(connCaptured[0]!.tools).toContain('calendar');
    expect(connCaptured[0]!.tools).not.toContain('reminders');
    expect(connCaptured[0]!.tools).not.toContain('mail');
    expect(calendarRead).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(connCaptured[1]!.messages)).toContain('CALENDAR-FIXTURE-OK');
    expect(remindersRead).not.toHaveBeenCalled();
    expect(JSON.stringify(connCaptured[2]!.messages)).toMatch(/not available|scope|不可用|not allowed|blocked|denied|范围/i);
  }, 90_000);

  it('验收② Scope (skill): allows selected skill and refuses unselected skill', async () => {
    const repo = getDatabase().getAgentWakeRepo();
    const wakeService = new WakeService(repo, { now: () => clock });
    const skillSessionId = 'sess-skill';
    await persistWebSessionTurn({
      sessionId: skillSessionId,
      userPrompt: 'Run commit skill in a minute.',
      assistantReply: 'Will run commit skill in a minute.',
      workingDirectory: sessionWorkDir,
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    await (await sleepUntilModule.createHandler()).execute(
      { until: 'PT1M', reason: 'Run commit skill' },
      makeToolCtx(skillSessionId, { allowedSkillIds: ['commit'] }),
      allowTool,
    );
    vi.useRealTimers();

    const skillCaptured: CapturedRequest[] = [];
    let skillTurn = 0;
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages: ModelMessage[], tools?: ToolDefinition[]) => {
      skillCaptured.push({ messages: structuredClone(messages), tools: (tools ?? []).map((t) => t.name) });
      skillTurn += 1;
      if (skillTurn === 1) {
        return {
          type: 'tool_use',
          toolCalls: [
            { id: 'call-skill-ok', name: 'Skill', arguments: { command: 'commit' } },
            { id: 'call-skill-deny', name: 'Skill', arguments: { command: 'review' } },
          ],
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5 },
        } as never;
      }
      return { type: 'text', content: 'Skill done.', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 } } as never;
    });

    clock += 65_000;
    expect(await wakeService.tick()).toBe(1);
    const skillToolMsgs = skillCaptured[1]!.messages.filter((m) => m.role === 'tool');
    const okSkillRes = skillToolMsgs.find((m) => (m as { toolCallId?: string }).toolCallId === 'call-skill-ok') ?? skillToolMsgs[0];
    const denySkillRes = skillToolMsgs.find((m) => (m as { toolCallId?: string }).toolCallId === 'call-skill-deny') ?? skillToolMsgs[1];
    expect(messageText(okSkillRes!)).toContain('Skill "commit" activated');
    expect(messageText(okSkillRes!)).not.toContain('blocked by the current workbench scope');
    expect(messageText(denySkillRes!)).toContain('blocked by the current workbench scope');
  }, 90_000);

  it('验收② Scope (no selection): foreground MCP auto-exemptions do not narrow the wake', async () => {
    fs.writeFileSync(path.join(dataDir, 'mcp.json'), JSON.stringify({ mcpServers: {
      'alpha-desk': { command: process.execPath, args: [alphaScript] },
      'beta-desk': { command: process.execPath, args: [betaScript] },
    } }));
    const foreground = await resolveForegroundMcpToolScope(undefined, { preconnect: false });
    expect(foreground.foregroundAutoMcpServerIds).toEqual(['alpha-desk', 'beta-desk']);
    expect(foreground.toolScope?.allowedMcpServerIds).toEqual(['alpha-desk', 'beta-desk']);
    const repo = getDatabase().getAgentWakeRepo();
    const wakeService = new WakeService(repo, { now: () => clock });
    const unscopedSessionId = 'sess-unscoped';
    await persistWebSessionTurn({
      sessionId: unscopedSessionId,
      userPrompt: 'Check again in a minute without special connector.',
      assistantReply: 'Will check again in a minute.',
      workingDirectory: sessionWorkDir,
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock);
    const unscopedParked = await (await sleepUntilModule.createHandler()).execute(
      { until: 'PT1M', reason: 'Unscoped wake check' },
      { ...makeToolCtx(unscopedSessionId), foregroundToolFace: true, ...foreground },
      allowTool,
    );
    expect(unscopedParked.ok).toBe(true);
    vi.useRealTimers();

    const unscopedWakeId = (unscopedParked.ok && (unscopedParked.meta as { wakeId: string }).wakeId) as string;
    const rawRow = getDatabase().getDb()!.prepare('SELECT tool_scope_json FROM agent_wakes WHERE id = ?').get(unscopedWakeId) as { tool_scope_json: string | null };
    expect(rawRow.tool_scope_json).toBeNull();

    const unscopedCaptured: CapturedRequest[] = [];
    let unscopedTurn = 0;
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages: ModelMessage[], tools?: ToolDefinition[]) => {
      unscopedCaptured.push({ messages: structuredClone(messages), tools: (tools ?? []).map((t) => t.name) });
      unscopedTurn += 1;
      if (unscopedTurn === 1) {
        return {
          type: 'tool_use',
          toolCalls: [{ id: 'call-skill-review', name: 'Skill', arguments: { command: 'review' } }],
          finishReason: 'tool_calls',
          usage: { inputTokens: 10, outputTokens: 5 },
        } as never;
      }
      return { type: 'text', content: 'Unscoped done.', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 } } as never;
    });

    clock += 65_000;
    expect(await wakeService.tick()).toBe(1);
    const reviewRes = unscopedCaptured[1]!.messages.find((m) => m.role === 'tool');
    expect(reviewRes).toBeDefined();
    expect(messageText(reviewRes!)).not.toContain('blocked by the current workbench scope');
  }, 90_000);

  it('does not read or deliver history across accounts or after session deletion', async () => {
    const sessionId = 'sess-wake-owner';
    const owner: AuthUser = { id: 'fixture-owner', email: 'owner@example.test' };
    const other: AuthUser = { id: 'fixture-other', email: 'other@example.test' };
    const signedIn = vi.spyOn(getAuthService(), 'getCurrentUser').mockReturnValue(owner);
    const db = getDatabase();
    db.createSessionWithId(sessionId, {
      title: 'Owned wake fixture', userId: owner.id,
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' }, workingDirectory: sessionWorkDir,
    });
    await persistWebSessionTurn({
      sessionId, userPrompt: 'Original private request.', assistantReply: 'Waiting.', workingDirectory: sessionWorkDir,
    });
    expect(db.getSession(sessionId, { userId: owner.id })?.userId).toBe(owner.id);
    const repo = db.getAgentWakeRepo();
    const service = new WakeService(repo, { now: () => clock });
    const id = 'owned-wake';
    service.park({ id, sessionId, kind: 'time', dueAt: clock, reason: 'Continue.' });
    const readMessages = vi.spyOn(db, 'getMessages');
    const infer = vi.spyOn(ModelRouter.prototype, 'inference').mockResolvedValue({
      type: 'text', content: 'Unexpected delivery.', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 5 },
    });
    for (const current of [null, other]) {
      signedIn.mockReturnValue(current);
      expect(await service.tick()).toBe(0);
      expect(repo.get(id)?.status).toBe('pending');
    }

    signedIn.mockReturnValue(owner);
    db.deleteSession(sessionId);
    expect(await service.tick()).toBe(0);
    expect(repo.get(id)?.status).toBe('cancelled');
    expect(readMessages).not.toHaveBeenCalled();
    expect(infer).not.toHaveBeenCalled();
    expect(getTaskManager().getOrchestrator(sessionId)).toBeUndefined();
  });

  it('验收④ Storage: old agent_wakes table migrates, keeps & delivers pending rows; scoped row survives close & reopen', async () => {
    const dbFile = path.join(rootDir, 'storage-migration.sqlite');
    // Step 1: create DB with OLD schema (no tool_scope_json column) and insert a pending row
    const oldDb = new Database(dbFile);
    oldDb.exec(`
      CREATE TABLE agent_wakes (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        due_at INTEGER,
        job_id TEXT,
        event_name TEXT,
        reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        fired_at INTEGER
      )
    `);
    oldDb.prepare(`
      INSERT INTO agent_wakes (id, session_id, kind, due_at, job_id, event_name, reason, status, created_at, fired_at)
      VALUES ('legacy-wake-1', 'legacy-sess', 'time', 1000, NULL, NULL, 'legacy pending wake', 'pending', 500, NULL)
    `).run();
    oldDb.close();

    // Step 2: reopen and run real applySchema migration
    const migratedDb = new Database(dbFile);
    applySchema(migratedDb, createLogger('WakeStorageTest'));
    const repo1 = new AgentWakeRepository(migratedDb);
    const legacy = repo1.get('legacy-wake-1');
    expect(legacy).toMatchObject({
      id: 'legacy-wake-1',
      sessionId: 'legacy-sess',
      kind: 'time',
      status: 'pending',
      reason: 'legacy pending wake',
    });
    expect(legacy?.toolScope).toBeUndefined();

    // Deliver the legacy row through WakeService
    const delivered: string[] = [];
    const svc = new WakeService(repo1, {
      now: () => 2000,
      deliver: async (rec) => { delivered.push(rec.id); },
    });
    expect(await svc.tick()).toBe(1);
    expect(delivered).toEqual(['legacy-wake-1']);
    expect(repo1.get('legacy-wake-1')?.status).toBe('fired');

    // Step 3: insert a scoped row (also verify non-ID credential-like fields are stripped)
    const inserted = repo1.insert({
      id: 'scoped-wake-1',
      sessionId: 'scoped-sess',
      kind: 'time',
      dueAt: 5000,
      reason: 'check with scope',
      toolScope: {
        allowedMcpServerIds: ['order-desk', ' order-desk '],
        allowedConnectorIds: ['calendar'],
        allowedSkillIds: ['commit'],
        ...({ apiKey: 'secret-should-not-persist' } as Record<string, unknown>),
      } as ToolContext['toolScope'],
      createdAt: 2000,
    });
    expect(inserted.toolScope).toEqual({
      allowedMcpServerIds: ['order-desk'],
      allowedConnectorIds: ['calendar'],
      allowedSkillIds: ['commit'],
    });
    const rawJson = (migratedDb.prepare('SELECT tool_scope_json FROM agent_wakes WHERE id = ?').get('scoped-wake-1') as { tool_scope_json: string }).tool_scope_json;
    expect(rawJson).not.toContain('secret-should-not-persist');
    migratedDb.close();

    // Step 4: reopen from disk and verify scope survived
    const reopenedDb = new Database(dbFile);
    const repo2 = new AgentWakeRepository(reopenedDb);
    expect(repo2.get('scoped-wake-1')).toMatchObject({
      id: 'scoped-wake-1',
      status: 'pending',
      toolScope: {
        allowedMcpServerIds: ['order-desk'],
        allowedConnectorIds: ['calendar'],
        allowedSkillIds: ['commit'],
      },
    });
    reopenedDb.close();
  });

  it('验收⑤ Busy session: active primary run defers time and job wakes without touching live history, logs once per wake, and delivers each once even with overlapping ticks', async () => {
    const sessionId = 'sess-busy';
    await persistWebSessionTurn({
      sessionId,
      userPrompt: 'Initial prompt.',
      assistantReply: 'Initial reply.',
      workingDirectory: sessionWorkDir,
    });

    // Seed a distinct live message on the orchestrator to verify busy deferral never clobbers live history
    const liveOrchestrator = getTaskManager().getOrCreateCurrentOrchestrator(sessionId)!;
    const liveMarker: Message = { id: 'live-msg-1', role: 'user', content: 'ACTIVE LIVE TURN CONTENT', timestamp: clock };
    liveOrchestrator.setMessages([liveMarker]);

    // Register an active primary run in the real RunRegistry
    const activeHandle = {
      context: { runId: 'primary-run-1', sessionId },
      state: 'running' as const,
      cancel: vi.fn(),
    };
    runRegistry.register(activeHandle as never);

    const repo = getDatabase().getAgentWakeRepo();
    const wakeService = new WakeService(repo, { now: () => clock });
    const timeWake = wakeService.park({ id: 'busy-time-1', sessionId, kind: 'time', dueAt: clock, reason: 'due time wake' });
    const jobWake = wakeService.park({ id: 'busy-job-1', sessionId, kind: 'job', jobId: 'job-export-1', reason: 'completed job wake' });
    expect(timeWake.ok && jobWake.ok).toBe(true);

    const stderrLogs: unknown[][] = [];
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { stderrLogs.push(args); });

    const deliveredReasons: string[] = [];
    const gate = Promise.withResolvers<void>();
    let firstStarted = false;
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages: ModelMessage[]) => {
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      const lastUserText = lastUser ? messageText(lastUser) : '';
      if (lastUserText.includes('due time wake')) {
        deliveredReasons.push('due time wake');
        if (!firstStarted) {
          firstStarted = true;
          await gate.promise;
        }
      } else if (lastUserText.includes('completed job wake')) {
        deliveredReasons.push('completed job wake');
      }
      return { type: 'text', content: 'Handled.', finishReason: 'stop', usage: { inputTokens: 5, outputTokens: 2 } } as never;
    });

    // While primary run is active: tick twice + onJobCompleted + tick again -> both stay pending, live history untouched
    expect(await wakeService.tick()).toBe(0);
    expect(await wakeService.onJobCompleted('job-export-1')).toBe(0);
    expect(await wakeService.tick()).toBe(0);

    expect(repo.get('busy-time-1')).toMatchObject({ status: 'pending', firedAt: null });
    expect(repo.get('busy-job-1')).toMatchObject({ status: 'pending', firedAt: null });
    expect(repo.get('busy-job-1')?.dueAt).toBe(clock);
    expect(liveOrchestrator.getMessages().map((m) => m.id)).toEqual(['live-msg-1']);

    // Deferral logged ONCE per wake, not on every tick
    const deferLogs = stderrLogs.filter(([msg]) => String(msg).includes('[WakeService] Wake deferred: session busy'));
    expect(deferLogs.filter(([, meta]) => (meta as { id?: string })?.id === 'busy-time-1')).toHaveLength(1);
    expect(deferLogs.filter(([, meta]) => (meta as { id?: string })?.id === 'busy-job-1')).toHaveLength(1);

    // Also verify parked durable run blocks delivery
    runRegistry.unregister('primary-run-1', activeHandle as never);
    const durableRepo = new DurableRunRepository(getDatabase().getDb()!);
    durableRepo.migrate();
    const parkedRunId = 'parked-root-1';
    getDatabase().getDb()!.prepare(`
      INSERT INTO durable_runs (
        run_id, session_id, parent_run_id, engine_kind, engine_ref_json, status, attempt,
        next_event_seq, checkpoint_seq, envelope_json, owner_id, process_instance_id,
        owner_epoch, lease_expires_at, terminal_event_seq, terminal_at, created_at, updated_at
      ) VALUES (?, ?, NULL, 'native', '{"kind":"native"}', 'waiting', 1, 1, 0, '{}', 'owner-1', 'proc-1', 1, 0, NULL, NULL, ?, ?)
    `).run(parkedRunId, sessionId, clock, clock);
    expect(await wakeService.tick()).toBe(0);
    expect(repo.get('busy-time-1')?.status).toBe('pending');
    expect(repo.get('busy-job-1')?.status).toBe('pending');
    expect(liveOrchestrator.getMessages().map((m) => m.id)).toEqual(['live-msg-1']);

    // Clear parked durable run -> now session is truly idle; run TWO overlapping ticks
    getDatabase().getDb()!.prepare(
      `UPDATE durable_runs SET status = 'completed', terminal_event_seq = 1, terminal_at = ? WHERE run_id = ?`,
    ).run(clock, parkedRunId);

    const tickA = wakeService.tick();
    const tickB = wakeService.tick();
    try {
      await vi.waitFor(() => expect(firstStarted).toBe(true), { timeout: 30_000 });
    } finally {
      gate.resolve();
    }
    const counts = await Promise.all([tickA, tickB]);
    // After overlapping ticks finish, both wakes must have been delivered exactly once
    const extra = await wakeService.tick();
    expect(counts[0] + counts[1] + extra).toBe(2);
    expect(deliveredReasons.filter((r) => r === 'due time wake')).toHaveLength(1);
    expect(deliveredReasons.filter((r) => r === 'completed job wake')).toHaveLength(1);
    expect(repo.get('busy-time-1')?.status).toBe('fired');
    expect(repo.get('busy-job-1')?.status).toBe('fired');
  }, 90_000);
});
