// Both recorded retrieval failures, replayed through MessageProcessor and the real ToolExecutor:
// a mixed-up material ID after a good index read, and an index read skipped beside an unavailable Glob.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall, ToolResult } from '../../../../src/shared/contract';
import type { ModelResponse } from '../../../../src/host/agent/loopTypes';
import type { ContextAssembly } from '../../../../src/host/agent/runtime/contextAssembly';
import type { RunFinalizer } from '../../../../src/host/agent/runtime/runFinalizer';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import type { ToolExecutionEngine } from '../../../../src/host/agent/runtime/toolExecutionEngine';

const quiet = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('../../../../src/host/services/infra/logger', () => ({ logger: quiet, createLogger: () => quiet }));
vi.mock('../../../../src/host/agent/runtime/turnQuality', () => ({ attachTurnQualityMetadata: () => undefined }));

import { MessageProcessor } from '../../../../src/host/agent/runtime/messageProcessor';
import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import { ControlState } from '../../../../src/host/agent/runtime/controlState';
import { TurnState } from '../../../../src/host/agent/runtime/turnState';
import { getRoleMemoriesDir } from '../../../../src/host/services/roleAssets/roleAssetPaths';
import { addRoleMaterial, deleteRoleMaterial } from '../../../../src/host/services/roleAssets/roleMaterials';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import { modelVisibleToolOutput, serializeToolResultsForModel } from '../../../../src/host/tools/toolResultMessageContent';

const ROLE = '海港 物流';
const PROMPT = '请为柳树项目写一条发运交接消息，逐项注明依据。只用已有的内部信息，缺少的标为待确认，不要联网或猜测。';
const URL_FACT = 'https://example.org/willow/dispatch/orchid-89';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'role-recovery-'));
  vi.stubEnv('CODE_AGENT_HOME', root);
  vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(root, 'data'));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

async function readAs(agentRole: string, filename: string, scope = 'materials'): Promise<ToolResult> {
  const executor = new ToolExecutor({ workingDirectory: root, requestPermission: async () => false });
  executor.setAuditEnabled(false);
  const result = await executor.execute('MemoryRead', { scope, filename }, { agentRole, sessionId: 'role-recovery' });
  return { toolCallId: filename, ...result } as ToolResult;
}

function material(filename: string): ToolCall {
  return { id: `read-${filename}`, name: 'MemoryRead', arguments: { scope: 'materials', filename } };
}

/** One model run of a role: the denied tool is unavailable, everything else reaches the tool engine. */
function roleRun(overrides: Record<string, unknown> = {}) {
  const messages: Message[] = [{ id: 'user-1', role: 'user', content: PROMPT, timestamp: 1 }];
  const turn = new TurnState();
  turn.beginRun(PROMPT);
  turn.beginTurn('turn-1', 'iteration-1');
  const injected: string[] = [];
  let id = 0;
  const ctx = {
    sessionId: 'role-recovery', runId: 'run-1', workingDirectory: root, agentId: ROLE, messages, turn,
    artifact: ArtifactState.forTest(), control: ControlState.forTest({} as never),
    deniedToolNames: ['Glob', 'Bash'], foregroundToolFace: false, maxToolCallRetries: 2, onEvent: vi.fn(),
    ...overrides,
  } as unknown as RuntimeContext;
  const contextAssembly = {
    generateId: () => `m${++id}`,
    addAndPersistMessage: vi.fn(async (message: Message) => { messages.push(message); }),
    injectSystemMessage: vi.fn((text: string) => { injected.push(text); }),
  } as unknown as ContextAssembly;
  const executeToolsWithHooks = vi.fn();
  const processor = new MessageProcessor(ctx, contextAssembly, {} as RunFinalizer, { executeToolsWithHooks } as unknown as ToolExecutionEngine);
  const send = async (...toolCalls: ToolCall[]) => {
    const action = await processor.handleToolResponse(
      { type: 'tool_use', content: '', toolCalls } as unknown as ModelResponse, false, 1, { endSpan: vi.fn() } as never,
    );
    return { action, results: messages.findLast((message) => message.role === 'tool')?.toolResults ?? [] };
  };
  return { send, injected, executeToolsWithHooks, messages };
}

async function saveThree(roleId = ROLE) {
  const link = await addRoleMaterial(roleId, { kind: 'link', title: '发运入口', content: URL_FACT });
  const note = await addRoleMaterial(roleId, { kind: 'text', title: '装箱计划', content: '本次发运装箱数为 413 箱。' });
  const file = await addRoleMaterial(roleId, {
    kind: 'file', title: '到货说明.md', base64: Buffer.from('The loading dock is Cedar-731.').toString('base64'),
  });
  return { link, note, file };
}

/** The recorded slip: the start of one listed ID joined to the tail of another. */
const mixed = (left: { id: string }, right: { id: string }) => left.id.slice(0, 24) + right.id.slice(24);

describe('mixed-up material ID', () => {
  it('stays denied and hands back the current index, so the exact entry can be read in the same task', async () => {
    const { link, note, file } = await saveThree();
    const other = await addRoleMaterial('岸桥', { kind: 'text', title: '岸桥值班', content: 'Berth 9' });

    const denied = await readAs(ROLE, mixed(link, note));

    expect(denied).toMatchObject({ success: false, metadata: { code: 'ROLE_MATERIAL_UNAVAILABLE', memoryTainted: true } });
    expect(denied.output).toBeUndefined();
    // Audit files, logs and traces copy the error, so the index only travels in the text for the model.
    expect(denied.error).toBe('Role material unavailable.');
    const shown = modelVisibleToolOutput(denied);
    expect(JSON.parse(serializeToolResultsForModel([denied]))[0].output).toBe(shown);
    for (const item of [link, note, file]) {
      expect(shown).toContain(item.id);
      expect(shown).toContain(item.title);
    }
    expect(shown).toContain('call MemoryRead again now with scope="materials" and its exact ID');
    // Names only: neither the contents nor another role's entries come back with a refusal.
    expect(shown).not.toMatch(/orchid-89|\b413\b|Cedar-731/);
    expect(shown).not.toContain(other.id);
    expect(shown).not.toContain(other.title);
    const listed = JSON.parse(/\[\{.*\}\]/.exec(shown)?.[0] ?? '[]') as Array<{ id: string; title: string }>;
    const exact = listed.find((item) => item.title === '发运入口')?.id ?? '';
    expect(await readAs(ROLE, exact)).toMatchObject({ success: true, output: expect.stringContaining(URL_FACT) });
  });

  it('gives the same correction for an unknown reference filename and for a title used as the ID', async () => {
    const { link, note } = await saveThree();
    for (const [filename, scope] of [[`material-${mixed(link, note)}.md`, 'role'], ['到货说明.md', 'materials'], [link.id.slice(0, 8), 'materials']]) {
      const denied = await readAs(ROLE, filename, scope);
      expect(denied, filename).toMatchObject({ success: false, metadata: { code: 'ROLE_MATERIAL_UNAVAILABLE' } });
      expect(modelVisibleToolOutput(denied), filename).toContain(link.id);
      expect(modelVisibleToolOutput(denied), filename).not.toContain('orchid-89');
    }
  });

  it('never lists the owner to another role, nor an item after it was deleted', async () => {
    const { link, note, file } = await saveThree();
    const stranger = await readAs('岸桥', link.id);
    expect(stranger).toMatchObject({ success: false, metadata: { code: 'ROLE_MATERIAL_UNAVAILABLE' } });
    expect(modelVisibleToolOutput(stranger)).toBe('Role material unavailable.');

    await deleteRoleMaterial(ROLE, link.id);
    const removed = await readAs(ROLE, link.id);
    expect(removed.success).toBe(false);
    expect(modelVisibleToolOutput(removed)).not.toContain(link.id);
    expect(modelVisibleToolOutput(removed)).not.toContain('发运入口');
    expect(modelVisibleToolOutput(removed)).toContain(note.id);

    for (const item of [note, file]) await deleteRoleMaterial(ROLE, item.id);
    expect(modelVisibleToolOutput(await readAs(ROLE, link.id))).toBe('Role material unavailable.');
  });

  it('keeps the plain refusal for a listed item whose own content cannot be read', async () => {
    const { note } = await saveThree();
    await fs.rm(path.join(getRoleMemoriesDir(ROLE), `material-${note.id}.md`));
    expect(modelVisibleToolOutput(await readAs(ROLE, note.id))).toBe('Role material unavailable.');
  });
});

describe('index read skipped beside an unavailable tool', () => {
  const glob: ToolCall = { id: 'glob-1', name: 'Glob', arguments: { pattern: '**/*' } };

  it('runs nothing from the batch and asks for the skipped material read again', async () => {
    const run = roleRun();
    const { action, results } = await run.send(material('index'), glob);

    expect(action).toBe('continue');
    expect(run.executeToolsWithHooks).not.toHaveBeenCalled();
    expect(results.map((result) => result.metadata?.code)).toEqual(['TOOL_BATCH_SKIPPED', 'TOOL_DISABLED_FOR_RUN']);
    expect(results.map((result) => result.success)).toEqual([false, false]);
    expect(results[0].error).toContain('has not run yet');
    expect(results[0].error).toContain('same arguments');
    // The recorded run was told to answer without the lookup, so it reported every fact as unknown.
    expect(results[0].error).not.toContain('直接依据对话和附件回答');
    expect(results[1].error).toContain('直接依据对话和附件回答');
    const policy = run.injected.at(-1) ?? '';
    expect(policy).toContain(String(results[0].error));
    expect(policy.indexOf(String(results[0].error))).toBeGreaterThan(policy.indexOf('直接依据对话和附件回答'));
  });

  it.each([
    ['an exact material', { scope: 'materials', filename: '4727a11c-9ed9-4b74-a3a4-023eff6d1628' }],
    ['a stored reference', { scope: 'role', filename: 'material-4727a11c-9ed9-4b74-a3a4-023eff6d1628.md' }],
  ])('asks again for %s too', async (_label, args) => {
    const { results } = await roleRun().send({ id: 'read-1', name: 'MemoryRead', arguments: args }, glob);
    expect(results[0].error).toContain('has not run yet');
  });

  it.each([
    ['an ordinary file read', { id: 'read-1', name: 'Read', arguments: { file_path: 'a.md' } }, {}],
    ['an ordinary role memory', { id: 'read-1', name: 'MemoryRead', arguments: { scope: 'role', filename: 'plan.md' } }, {}],
    ['a turn without a role', material('index'), { agentId: undefined }],
  ])('leaves %s with the existing reply guidance', async (_label, call, overrides) => {
    const run = roleRun(overrides);
    const { results } = await run.send(call, glob);
    expect(results[0].error).toBe(results[1].error);
    expect(run.injected.join('\n')).not.toContain('has not run yet');
  });

  it('does not reopen a material read that this run itself denies', async () => {
    const run = roleRun({ deniedToolNames: ['Glob', 'MemoryRead'] });
    const { results } = await run.send(material('index'), glob);
    expect(results.map((result) => result.metadata?.code)).toEqual(['TOOL_DISABLED_FOR_RUN', 'TOOL_DISABLED_FOR_RUN']);
    expect(run.injected.join('\n')).not.toContain('has not run yet');
  });

  it('still stops after the existing retry limit when the unavailable call keeps coming back', async () => {
    const run = roleRun();
    const actions: string[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) actions.push((await run.send(material('index'), glob)).action);
    expect(actions).toEqual(['continue', 'continue', 'break']);
    expect(run.executeToolsWithHooks).not.toHaveBeenCalled();
  });
});
