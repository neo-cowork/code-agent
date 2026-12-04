import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as flushIo } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { setBrowserWindowInteractionProbe } from 'electron';
import { getAgentWorktreeArtifact } from '../../../../../src/host/agent/agentWorktree';
import { OrchestratorPermissionIsland } from '../../../../../src/host/agent/orchestratorPermissions';
import { getBackgroundSubagentRegistry } from '../../../../../src/host/agent/backgroundSubagentRegistry';
import { cancelRun } from '../../../../../src/host/agent/scriptRuntime';
import { getWorkflowLaunchApprovalGate } from '../../../../../src/host/agent/workflowLaunchApproval';
import { inferenceViaAiSdk } from '../../../../../src/host/model/adapters/aiSdkAdapter';
import { getEventBus } from '../../../../../src/host/services/eventing/bus';
import { DEFAULT_SETTINGS } from '../../../../../src/host/services/core/configDefaults';
import { getDatabase } from '../../../../../src/host/services/core/databaseService';
import { getToolResolver } from '../../../../../src/host/tools/dispatch/toolResolver';
import { workflowModule } from '../../../../../src/host/tools/modules/multiagent/workflow';
import type { ToolContext, CanUseToolFn } from '../../../../../src/host/protocol/tools';
import { WORKFLOW_STALL_THRESHOLDS as thresholds } from '../../../../../src/shared/constants';
import type { PermissionRequest } from '../../../../../src/shared/contract/permission';
import { applyScriptRunEvent, emptyScriptRunSnapshot, type ScriptRunEvent } from '../../../../../src/shared/contract/scriptRun';
import { deriveWorkflowStallLevel } from '../../../../../src/renderer/utils/workflowStallLevel';

vi.unmock('better-sqlite3');
vi.hoisted(() => { vi.stubEnv('CODE_AGENT_WEB_MODE', 'true'); });
vi.mock('../../../../../src/host/model/adapters/aiSdkAdapter', async (original) => ({
  ...await original<typeof import('../../../../../src/host/model/adapters/aiSdkAdapter')>(),
  inferenceViaAiSdk: vi.fn(),
}));
vi.mock('../../../../../src/host/agent/scriptRuntime/sandbox', async (original) => {
  const sandbox = await original<typeof import('../../../../../src/host/agent/scriptRuntime/sandbox')>();
  return {
    ...sandbox,
    // Use the real Node subprocess and RPC. The container shard has no OS sandbox launcher.
    runScriptInSandbox: (options: Parameters<typeof sandbox.runScriptInSandbox>[0]) =>
      sandbox.runScriptInSandbox({ ...options, useOsSandbox: false }),
  };
});

// Advance the detector and renderer together while the real sandbox processes keep their wall timers.
const clock = vi.hoisted(() => ({
  timers: new Map<ReturnType<typeof setTimeout>, { at: number; run: () => void }>(),
}));
vi.mock('../../../../../src/host/agent/workflowStallDetector', async (original) => {
  const { WorkflowStallDetector } = await original<typeof import('../../../../../src/host/agent/workflowStallDetector')>();
  return {
    WorkflowStallDetector: class extends WorkflowStallDetector {
      constructor(options: ConstructorParameters<typeof WorkflowStallDetector>[0]) {
        super({
          ...options,
          setTimer: (run, delay) => {
            const handle = setTimeout(() => {}, delay);
            handle.unref();
            clock.timers.set(handle, { at: Date.now() + delay, run });
            return handle;
          },
          clearTimer: (handle) => {
            clearTimeout(handle);
            clock.timers.delete(handle);
          },
        });
      }
    },
  };
});

function advanceClock(ms: number): void {
  const end = Date.now() + ms;
  for (;;) {
    const next = [...clock.timers].sort((a, b) => a[1].at - b[1].at)[0];
    if (!next || next[1].at > end) break;
    const [handle, timer] = next;
    clearTimeout(handle);
    clock.timers.delete(handle);
    vi.setSystemTime(timer.at);
    timer.run();
  }
  vi.setSystemTime(end);
}

const sessionId = 'workflow-approval-session';
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

afterEach(() => {
  setBrowserWindowInteractionProbe(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('parks real child approval requests and starts a full new stall window on the final settlement', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'workflow-approval-'));
  const workspace = join(temp, 'workspace');
  const dataDir = join(temp, 'data');
  mkdirSync(workspace);
  mkdirSync(dataDir);
  vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
  writeFileSync(join(dataDir, 'policy.toml'), '[tools]\nalways_confirm = ["Write"]\n');
  execFileSync('git', ['init', '-q'], { cwd: workspace });
  execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture', '--allow-empty'], { cwd: workspace });
  await getDatabase().initialize();
  vi.useFakeTimers({ toFake: ['Date'] });
  setBrowserWindowInteractionProbe(() => true);

  const events: ScriptRunEvent[] = [];
  const off = getEventBus().subscribe<ScriptRunEvent>('workflow', ({ data }) => {
    if (data.runId) events.push(data);
  });
  const requests: PermissionRequest[] = [];
  const island = new OrchestratorPermissionIsland({
    getSettings: () => DEFAULT_SETTINGS,
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'main',
    hasApprovalUi: () => true,
    onEvent: (event) => {
      if (event.type === 'permission_request') {
        const request = event.data as PermissionRequest;
        if (!request.resolved) requests.push(request);
      }
    },
  });
  const canUseTool: CanUseToolFn = async (tool, args, _reason, request) => {
    if (tool === 'workflow' && !request) return { allow: true };
    if (!request?.type) throw new Error('Expected an identified child tool approval');
    const result = await island.requestPermission({
      sessionId: request.sessionId,
      agentId: request.agentId,
      runId: request.runId,
      parentToolUseId: request.parentToolUseId,
      forceConfirm: request.forceConfirm,
      type: request.type,
      tool,
      details: request.details ?? args,
    });
    return result.approved
      ? { allow: true, approvalSource: result.approvalSource }
      : { allow: false, reason: 'Denied', denialSource: result.denialSource };
  };
  const ctx = {
    sessionId, runId: 'parent-run', workingDir: workspace, workspace, logger,
    abortSignal: new AbortController().signal, emit: vi.fn(),
    modelConfig: { provider: 'xiaomi', model: 'test-model', apiKey: 'test' },
    resolver: getToolResolver(),
  } as unknown as ToolContext;
  const activeRuns: string[] = [];
  const waitFor = (check: () => void) => vi.waitFor(check, { timeout: 8000 });
  const launch = async (script: string) => {
    const handler = await workflowModule.createHandler();
    const result = handler.execute({ script }, ctx, canUseTool);
    const gate = getWorkflowLaunchApprovalGate();
    void result.then((outcome) => { if (!outcome.ok) logger.error(outcome.error); });
    await waitFor(() => expect(gate.getPendingRequests(), JSON.stringify(logger.error.mock.calls)).toHaveLength(1));
    expect(gate.approve(gate.getPendingRequests()[0].id, undefined, sessionId)).toBe(true);
    const launched = await result;
    expect(launched.ok).toBe(true);
    const id = String(launched.meta?.runId);
    activeRuns.push(id);
    return id;
  };
  const snapshot = (id: string) => events.filter((e) => e.runId === id).reduce(applyScriptRunEvent, emptyScriptRunSnapshot(id));
  type ModelResponse = Awaited<ReturnType<typeof inferenceViaAiSdk>>;
  const modelResponses = new Map<string, { resolve: (response: ModelResponse) => void; reject: (error: Error) => void }>();
  vi.mocked(inferenceViaAiSdk).mockImplementation((messages, _tools, _config, _onChunk, signal) =>
    new Promise((resolve, reject) => {
      const prompt = messages.find((message) => message.role === 'user')?.content;
      const key = typeof prompt === 'string' ? prompt : JSON.stringify(prompt ?? '');
      if (key.includes('Pending edit') && messages.some((message) => message.role === 'tool')) {
        resolve({ type: 'text', content: 'The edit was denied.' });
        return;
      }
      modelResponses.set(key, { resolve, reject });
      signal?.addEventListener('abort', () => reject(new Error('Cancelled inference')), { once: true });
    }));
  const modelFor = (label: string) => [...modelResponses].find(([prompt]) => prompt.includes(label))?.[1];
  const settleMockModel = (runId: string, label: string, id: string) => {
    const start = events.find((e) => e.runId === runId && e.type === 'agent:start' && e.data?.label === label);
    const childPath = getAgentWorktreeArtifact(String(start?.data?.agentId))?.path;
    expect(childPath).toBeDefined();
    const finish = modelFor(label)?.resolve;
    expect(finish).toBeDefined();
    finish!({
      type: 'tool_use', content: '',
      toolCalls: [{ id, name: 'Write', arguments: { file_path: join(childPath!, id + '.md'), content: 'The library extended its hours.' } }],
    });
  };
  const notices = (id: string) => events.filter((e) => e.runId === id && (e.data?.stall as { epoch?: number })?.epoch);

  try {
    // Keep the first writer live and wait for its worktree setup before launching the second.
    const main = await launch(`
      const first = agent("First article", { label: "First article", tools: "edit", ownedPaths: ["summary-one.md"] });
      await agent("Prepare second call");
      const second = agent("Second article", { label: "Second article", tools: "edit", ownedPaths: ["summary-two.md"] });
      return await Promise.all([first, second]);
    `);
    await waitFor(() => {
      expect(modelFor('First article')).toBeDefined();
      expect(modelFor('Prepare second call')).toBeDefined();
    });
    modelFor('Prepare second call')!.resolve({ type: 'text', content: 'Ready.' });
    await waitFor(() => expect(modelFor('Second article')).toBeDefined());
    advanceClock(30_000);
    const other = await launch('return await agent("Separate article", { label: "Separate article", tools: "edit", ownedPaths: ["different-workflow.md"] });');
    await waitFor(() => expect(modelFor('Separate article')).toBeDefined());
    settleMockModel(main, 'First article', 'summary-one');
    settleMockModel(main, 'Second article', 'summary-two');
    await waitFor(() => expect(requests).toHaveLength(2));
    expect(requests.every((r) => events.some((e) => e.runId === main && e.type === 'agent:start' && e.data?.agentId === r.agentId))).toBe(true);
    expect(snapshot(main).parked).toBe(true);
    expect(snapshot(other).parked).toBe(false);

    const [first, last] = requests;
    expect(island.handlePermissionResponse(first.id, 'allow')).toBe('delivered');
    await flushIo();
    expect(snapshot(main).parked).toBe(true);
    settleMockModel(other, 'Separate article', 'different-workflow');
    await waitFor(() => expect(requests).toHaveLength(3));
    const unrelated = requests[2];
    expect(snapshot(other).parked).toBe(true);
    for (const elapsed of [thresholds.N_SOFT_MS + 1, thresholds.N_HARD_MS + 1, thresholds.SINGLE_CALL_MS + 1]) {
      advanceClock(elapsed);
      expect(deriveWorkflowStallLevel(snapshot(main), Date.now())).toBe('none');
      expect(notices(main)).toHaveLength(0);
    }

    const activity = snapshot(main).lastActivityAt;
    const approvalAt = Date.now();
    expect(island.handlePermissionResponse(last.id, 'allow')).toBe('delivered');
    await flushIo();
    expect(snapshot(main).parked).toBe(false);
    expect(snapshot(main).stallResumedAt).toBe(approvalAt);
    expect(snapshot(main).lastActivityAt).toBe(activity);
    expect(snapshot(other).parked).toBe(true);
    advanceClock(approvalAt + thresholds.N_SOFT_MS - Date.now());
    expect(deriveWorkflowStallLevel(snapshot(main), Date.now())).toBe('none');
    advanceClock(1);
    expect(deriveWorkflowStallLevel(snapshot(main), Date.now())).toBe('quiet');
    advanceClock(approvalAt + thresholds.SINGLE_CALL_MS - Date.now());
    expect(notices(main)).toHaveLength(0);
    advanceClock(1);
    expect(notices(main)).toHaveLength(1);
    expect(deriveWorkflowStallLevel(snapshot(main), Date.now())).toBe('long');
    expect(snapshot(main).stallResumedAt).toBe(approvalAt);
    expect(snapshot(main).lastActivityAt).toBe(activity);

    expect(cancelRun(other, { sessionId })).toBe(true);
    island.handlePermissionResponse(unrelated.id, 'allow');
    await waitFor(() => expect(getBackgroundSubagentRegistry().getStatus(other)?.status).not.toBe('running'));
    expect(events.some((e) => e.runId === other && (e.data?.stall as { restartWindow?: boolean })?.restartWindow)).toBe(false);

    expect(cancelRun(main, { sessionId })).toBe(true);
    await waitFor(() => expect(getBackgroundSubagentRegistry().getStatus(main)?.status).not.toBe('running'));

    const review = await launch('return await Promise.race([agent("Pending edit", { label: "Pending edit", tools: "edit", ownedPaths: ["pending-edit.md"] }), agent("Interrupted review")]);');
    await waitFor(() => {
      expect(modelFor('Pending edit')).toBeDefined();
      expect(modelFor('Interrupted review')).toBeDefined();
    });
    settleMockModel(review, 'Pending edit', 'pending-edit');
    await waitFor(() => expect(requests).toHaveLength(4));
    expect(snapshot(review).parked).toBe(true);
    modelFor('Interrupted review')!.reject(new Error('Fixture provider stopped this review'));
    await waitFor(() => expect(events.some((e) =>
      e.runId === review && e.type === 'run:error' && e.data?.error === 'Graph run requires review before it can continue',
    )).toBe(true));
    // The graph wait overlaps the unresolved approval and must not emit a duplicate parked edge.
    expect(events.filter((e) => e.runId === review && (e.data?.stall as { parked?: boolean })?.parked)).toHaveLength(1);
    expect(snapshot(review).parked).toBe(true);
    island.handlePermissionResponse(requests[3].id, 'deny');
    await flushIo();
    expect(snapshot(review).parked).toBe(true);
    expect(snapshot(review).stallResumedAt).toBeUndefined();
  } finally {
    for (const id of activeRuns) cancelRun(id, { sessionId });
    for (const request of requests) island.handlePermissionResponse(request.id, 'allow');
    for (const { resolve } of modelResponses.values()) resolve({ type: 'text', content: 'Digest complete.' });
    await waitFor(() => {
      for (const id of activeRuns) expect(getBackgroundSubagentRegistry().getStatus(id)?.status).not.toBe('running');
    });
    off();
    expect(clock.timers.size).toBe(0);
    getDatabase().close();
    rmSync(temp, { recursive: true, force: true });
  }
}, 60_000);
