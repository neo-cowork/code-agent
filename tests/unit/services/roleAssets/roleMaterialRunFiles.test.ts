// Besides the audit and the logs, a run leaves files that every chat can read: the list of repeated work, helper
// conversations, page proofs, desktop failures and running commands. An expert that used a private number must leave
// none of it there, and an ordinary chat's files must stay as they were.
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const { root, dataDir } = await vi.hoisted(async () => {
  const { mkdtempSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'role-run-files-')));
  process.env.CODE_AGENT_LOG_DIR = join(directory, 'app-data', 'logs');
  process.env.CODE_AGENT_DATA_DIR = join(directory, 'app-data');
  process.env.CODE_AGENT_HOME = join(directory, 'home');
  process.env.CODE_AGENT_CUA_STATS_PATH = join(directory, 'app-data', 'logs', 'cua-failures.jsonl');
  return { root: directory, dataDir: join(directory, 'app-data') };
});

vi.mock('../../../../src/host/platform', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/host/platform')>();
  return { ...original, app: { ...original.app, getPath: () => dataDir } };
});

import { AgentTask } from '../../../../src/host/agent/agentTask';
import { recordCapabilityGapTurn } from '../../../../src/host/agent/capabilityGapTurnRecorder';
import { withPersistedSubagentLifecycle } from '../../../../src/host/agent/subagentContextLifecycle';
import type { SubagentExecutionRequest, SubagentResult } from '../../../../src/host/agent/subagentExecutorTypes';
import { getSubagentContextStore, SubagentContextStore } from '../../../../src/host/context/subagentContextStore';
import { recordCuaFailure } from '../../../../src/host/mcp/cuaFailureStats';
import { resetAuditLogger } from '../../../../src/host/security/auditLogger';
import { withRoleText } from '../../../../src/host/security/roleTextScope';
import { getCapabilityCandidateStore } from '../../../../src/host/services/skills/capabilityCandidateStore';
import { getComboRecorder } from '../../../../src/host/services/skills/comboRecorder';
import { addRoleMaterial } from '../../../../src/host/services/roleAssets/roleMaterials';
import { persistBrowserComputerProofFromResult } from '../../../../src/host/session/browserComputerProofStore';
import { killBackgroundTask, persistRunningTasks, startBackgroundTask } from '../../../../src/host/tools/shell/backgroundTasks';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';

const OWNER = 'Harbor Ops';
const OTHER = 'Quay';
/** From the expert's material. */
const PRIVATE_DOCK = 'Cedar-731';
/** From an ordinary file that every chat may know. */
const PUBLIC_DOCK = 'Birch-204';

const asExpert = <T>(run: () => T) => withRoleText({ byRole: true }, run);
const asChat = <T>(run: () => T) => withRoleText({ byRole: false }, run);
const stored = (...file: string[]) => fs.readFile(path.join(dataDir, ...file), 'utf8');

beforeAll(async () => {
  await fs.mkdir(path.join(dataDir, 'logs'), { recursive: true });
  await fs.mkdir(path.join(root, 'work'));
  await addRoleMaterial(OWNER, { kind: 'text', title: 'Arrival', content: `Loading dock ${PRIVATE_DOCK}` });
});

afterAll(async () => {
  resetAuditLogger();
  for (const name of ['CODE_AGENT_LOG_DIR', 'CODE_AGENT_DATA_DIR', 'CODE_AGENT_HOME', 'CODE_AGENT_CUA_STATS_PATH']) delete process.env[name];
  await fs.rm(root, { recursive: true, force: true });
});

describe('files a run leaves for every chat', () => {
  it('counts an expert’s repeated work without its request or failure text', async () => {
    const turn = async (sessionId: string, dock: string, tools: [string, string]) => {
      const recorder = getComboRecorder();
      recorder.startRecording(sessionId);
      recorder.markTurn(sessionId, `Check ${dock}`);
      recorder.recordStep(sessionId, `${sessionId}-1`, tools[0], { command: `ls ${dock}.txt` },
        { toolCallId: `${sessionId}-1`, success: false, error: `ls: ${dock}.txt: No such file or directory`, duration: 5 });
      recorder.recordStep(sessionId, `${sessionId}-2`, tools[1], { file_path: 'manifest.csv' },
        { toolCallId: `${sessionId}-2`, success: true, output: 'dock,berth', duration: 5 });
      await recordCapabilityGapTurn(sessionId);
    };
    await asExpert(() => turn('expert', PRIVATE_DOCK, ['Bash', 'Read']));
    await asChat(() => turn('chat', PUBLIC_DOCK, ['Bash', 'Glob']));

    expect(getCapabilityCandidateStore().list()).toMatchObject([
      { occurrences: 1, failureRate: 0.5, sampleUserMessages: [], signals: { missingDependency: true, missingHints: [] } },
      { occurrences: 1, failureRate: 0.5, sampleUserMessages: [`Check ${PUBLIC_DOCK}`],
        signals: { missingDependency: true, missingHints: [`ls: ${PUBLIC_DOCK}.txt: No such file or directory`] } },
    ]);
    await vi.waitFor(async () => expect(await stored('capability-candidates.json')).toContain(PUBLIC_DOCK), { timeout: 10_000 });
    expect(await stored('capability-candidates.json')).not.toContain(PRIVATE_DOCK);
  });

  it('keeps an expert helper’s conversation in memory and only the facts of its run on disk', async () => {
    const helper = (agentId: string, roleId: string, explicitName: string, task: string, dock: string) => withPersistedSubagentLifecycle({
      prompt: task,
      config: { name: roleId, roleId, explicitName, systemPrompt: '', availableTools: [] },
      context: { sessionId: 'chat', executionAgentId: agentId, events: {} },
    } as unknown as SubagentExecutionRequest, async () => {
      getSubagentContextStore().upsert({
        sessionId: 'chat', agentId, updatedAt: Date.now(),
        messages: [{ id: `${agentId}-1`, role: 'assistant', content: `The dock is ${dock}`, timestamp: 1 }],
      });
      return { success: true, output: dock } as SubagentResult;
    });
    await asChat(() => helper('expert-helper', OWNER, 'Dock check', 'Which dock?', PRIVATE_DOCK));
    await asExpert(() => helper('helper-of-expert', 'explore', `${PRIVATE_DOCK} check`, `Find ${PRIVATE_DOCK}`, PRIVATE_DOCK));
    await asChat(() => helper('ordinary-helper', 'explore', `${PUBLIC_DOCK} check`, `Find ${PUBLIC_DOCK}`, PUBLIC_DOCK));

    expect(getSubagentContextStore().get('chat', 'expert-helper')?.messages[0]?.content).toBe(`The dock is ${PRIVATE_DOCK}`);
    // What another process or a restart finds.
    const file = path.join(dataDir, 'subagent-context-store.json');
    const reopened = new SubagentContextStore(file);
    expect(reopened.get('chat', 'expert-helper')).toMatchObject({
      messages: [], lifecycle: { status: 'completed', role: OWNER, explicitName: 'Dock check', task: 'Which dock?', finishedAt: expect.any(Number) },
    });
    expect(reopened.get('chat', 'helper-of-expert')).toMatchObject({ messages: [], lifecycle: { status: 'completed', role: 'explore', task: '' } });
    expect(reopened.get('chat', 'ordinary-helper')).toMatchObject({
      messages: [{ content: `The dock is ${PUBLIC_DOCK}` }],
      lifecycle: { status: 'completed', task: `Find ${PUBLIC_DOCK}`, explicitName: `${PUBLIC_DOCK} check` },
    });
    expect(await fs.readFile(file, 'utf8')).not.toContain(PRIVATE_DOCK);
  });

  it('saves a stopped helper’s steps without the expert’s words', async () => {
    const stop = async (id: string, dock: string) => {
      const task = new AgentTask(id, { agentType: 'explore', parentSessionId: 'chat', spawnTime: 1, model: 'test-model', toolPool: ['Read'] });
      task.appendTranscript({ role: 'assistant', content: `The dock is ${dock}`, timestamp: 7 });
      await task.saveToDisk(path.join(dataDir, 'sessions', 'chat'));
      return JSON.parse(await stored('sessions', 'chat', 'agents', id, 'transcript.jsonl')) as unknown;
    };
    expect(await asExpert(() => stop('expert-stopped', PRIVATE_DOCK))).toMatchObject({
      role: 'assistant', content: expect.stringMatching(/^\[role conversation text omitted: \d+ characters\]$/), timestamp: 7,
    });
    expect(await asChat(() => stop('chat-stopped', PUBLIC_DOCK))).toMatchObject({ content: `The dock is ${PUBLIC_DOCK}` });
  });

  it('records that an expert opened a page or failed on the desktop, not which page or text', async () => {
    const open = (sessionId: string, dock: string) => {
      const card = { status: 'captured', summary: `Opened https://example.org/${dock}`, evidenceRefIds: [`shot-${sessionId}`] };
      return persistBrowserComputerProofFromResult(
        { success: true, output: '', metadata: { browserComputerProof: { url: `https://example.org/${dock}` }, browserComputerEvidenceCard: card } },
        { sessionId, toolCallId: `call-${sessionId}`, toolName: 'browser_action' });
    };
    // The caller still gets the whole record for its own message.
    expect(asExpert(() => open('expert', PRIVATE_DOCK))?.summary).toContain(PRIVATE_DOCK);
    asChat(() => open('chat', PUBLIC_DOCK));
    const proofs = (await stored('sessions', 'browser-computer-proof-ledger.jsonl')).trim().split('\n').map((line) => JSON.parse(line) as unknown);
    expect(proofs).toMatchObject([
      { sessionId: 'expert', toolCallId: 'call-expert', toolName: 'browser_action', status: 'captured', targetKind: 'browser', evidenceRefIds: ['shot-expert'] },
      { sessionId: 'chat', summary: `Opened https://example.org/${PUBLIC_DOCK}`, proof: { url: `https://example.org/${PUBLIC_DOCK}` } },
    ]);
    expect(JSON.stringify(proofs[0])).not.toContain(PRIVATE_DOCK);

    await asExpert(() => recordCuaFailure('click', 'expert', `Element not found: "${PRIVATE_DOCK}"`));
    await asChat(() => recordCuaFailure('click', 'chat', `Element not found: "${PUBLIC_DOCK}"`));
    const failures = (await stored('logs', 'cua-failures.jsonl')).trim().split('\n').map((line) => JSON.parse(line) as { error: string });
    expect(failures).toMatchObject([
      { tool: 'click', sessionId: 'expert', category: 'element' },
      { sessionId: 'chat', error: `Element not found: "${PUBLIC_DOCK}"` },
    ]);
    expect(failures[0]?.error).toMatch(/^Element not found/);
    expect(failures[0]?.error).not.toContain(PRIVATE_DOCK);
  });

  it('lists an expert’s running command without its words', async () => {
    const start = (dock: string) => startBackgroundTask(`sleep 30; : ${dock}`, path.join(root, 'work')).taskId!;
    const tasks = [asExpert(() => start(PRIVATE_DOCK)), asChat(() => start(PUBLIC_DOCK))];
    try {
      persistRunningTasks();
      expect(JSON.parse(await stored('background-tasks.json'))).toMatchObject([
        { taskId: tasks[0], status: 'running', command: `[role conversation text omitted: ${`sleep 30; : ${PRIVATE_DOCK}`.length} characters]` },
        { taskId: tasks[1], status: 'running', command: `sleep 30; : ${PUBLIC_DOCK}` },
      ]);
    } finally {
      for (const task of tasks) await killBackgroundTask(task);
    }
  });

  it('gives another expert’s search of all these files the ordinary number and not the private one', async () => {
    const executor = new ToolExecutor({ workingDirectory: path.join(root, 'work'), requestPermission: async () => true });
    const files = ['capability-candidates.json', 'subagent-context-store.json', 'background-tasks.json',
      'sessions/chat/agents/expert-stopped/transcript.jsonl', 'sessions/chat/agents/chat-stopped/transcript.jsonl',
      'sessions/browser-computer-proof-ledger.jsonl', 'logs/cua-failures.jsonl'];
    const command = `grep -oE '[A-Z][a-z]+-[0-9]{3}' ${files.map((file) => `'${path.join(dataDir, file)}'`).join(' ')} | sort -u`;
    const found = await executor.execute('Bash', { command }, { agentRole: OTHER, sessionId: 'other' });
    // Every file was searched and holds the ordinary number, except the stopped expert's own steps.
    for (const file of files.filter((name) => !name.includes('expert-stopped'))) expect(found.output).toContain(`${file}:${PUBLIC_DOCK}`);
    expect(found.output).not.toContain(PRIVATE_DOCK);
  });
});
