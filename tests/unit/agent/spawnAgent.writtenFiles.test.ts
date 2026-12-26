import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { ToolContext } from '../../../src/host/protocol/tools';

vi.unmock('better-sqlite3');
let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'helper-written-'));
  vi.stubEnv('CODE_AGENT_HOME', root);
  vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(root, 'data'));
  vi.stubEnv('CODE_AGENT_LOG_DIR', path.join(root, 'logs'));
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function startScriptedModel(file: string, write: boolean, ending: string, firstActions?: { name: string; arguments: string } | { name: string; arguments: string }[]) {
  let sequence = 0;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const first = write && !body.includes('"role":"tool"');
      if (!first && ending === 'thrown error') {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'scripted invalid request', type: 'invalid_request_error' } }));
        return;
      }
      const action = first
        ? firstActions ?? { name: 'Write', arguments: JSON.stringify({ file_path: file, content: 'written' }) }
        : ending === 'doom loop'
          ? { name: 'Read', arguments: JSON.stringify({ file_path: file }) }
          : { name: 'Bash', arguments: JSON.stringify({ command: 'cp helper-note.md ../copy.md', description: 'Copy the note outside' }) };
      const message = !first && ending === 'text-tool-call failure'
        ? { role: 'assistant', content: 'Calling Grep({"path":"x","pattern":"."})' }
        : !first && ending === 'empty reply' ? { role: 'assistant', content: '' }
        : !first && ending === 'markup-only reply' ? { role: 'assistant', content: '<!--neo-look app="Shop"-->' }
        : !first && ending === 'normal reply' ? { role: 'assistant', content: 'The order page now shows the receipt.' }
        : { role: 'assistant', content: null,
          tool_calls: [action].flat().map(call => ({ id: String(++sequence), type: 'function', function: call })) };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        id: 'scripted', object: 'chat.completion', created: 1, model: 'glm-5.3',
        choices: [{ index: 0, message, finish_reason: message.content === null ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { baseUrl: `http://127.0.0.1:${address.port}/v4`, close() { server.close(); server.closeAllConnections(); } };
}

it.each([
  'wrote, then denied', 'denied without writing', 'timeout', 'cancelled',
  'text-tool-call failure', 'doom loop', 'thrown error',
])('%s', async ending => {
  const write = ending !== 'denied without writing';
  const { getSpawnGuard } = await import('../../../src/host/agent/spawnGuard');
  const { spawnAgentModule } = await import('../../../src/host/tools/modules/multiagent/spawnAgent');
  const { getBackgroundSubagentRegistry } = await import('../../../src/host/agent/backgroundSubagentRegistry');
  const { formatSystemReminderForCompletions } = await import('../../../src/host/agent/subagentCompletionNotification');
  const { getToolResolver } = await import('../../../src/host/tools/dispatch/toolResolver');
  const { createLogger } = await import('../../../src/host/services/infra/logger');
  const workingDir = await mkdtemp(path.join(root, 'workspace-'));
  const sessionId = path.basename(workingDir);
  const file = path.join(workingDir, 'helper-note.md');
  const isolated = ending === 'cancelled';
  if (isolated) {
    execFileSync('git', ['init', '-q'], { cwd: workingDir });
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      'commit', '--allow-empty', '-qm', 'base'], { cwd: workingDir });
  }
  const model = await startScriptedModel(isolated ? 'helper-note.md' : file, write, ending);
  try {
    const handler = await spawnAgentModule.createHandler();
    const context = {
      sessionId, workingDir, workspace: workingDir, abortSignal: new AbortController().signal,
      logger: createLogger('written-files'), emit: () => {}, resolver: getToolResolver(),
      modelConfig: { provider: 'zhipu', model: 'glm-5.3', apiKey: 'scripted-test-key', baseUrl: model.baseUrl, temperature: 0 },
    } as unknown as ToolContext;
    const started = await handler.execute({ role: 'coder', isolation: isolated ? 'worktree' : 'none', task: 'Prepare the note and copy it outside', run_in_background: true },
      context, async (tool, _args, _reason, request) => {
        if (tool !== 'Bash') return { allow: true };
        if (ending === 'timeout' || ending === 'cancelled') {
          getSpawnGuard().cancel(request!.agentId!, undefined, isolated ? 'user-cancel' : 'timeout');
          return { allow: false, reason: 'Helper stopped' };
        }
        return { allow: false, reason: 'Copy not approved', denialSource: 'user' };
      });
    expect(started.ok).toBe(true);
    const registry = getBackgroundSubagentRegistry();
    const [handle] = registry.listBySession(sessionId);
    expect(handle.agentId).toMatch(/^subagent-bg-/);
    const result = await registry.await(handle.agentId);
    expect(result?.success).toBe(false);
    const records = registry.drainCompletionNotifications({ sessionId });
    expect(records).toHaveLength(1);
    const reminder = formatSystemReminderForCompletions(records, { delivery: 'wake' });
    const payload = JSON.parse(reminder.split('<subagent_notification>')[1].split('<completion_ack_instruction>')[0]);
    if (ending === 'wrote, then denied' || ending === 'denied without writing') {
      expect(result?.error).toBe('Subagent stopped: permission-denied');
      expect(payload.failure_code).toBe('permission-denied');
      expect(payload.user_approvals).toEqual({ approved: 0, denied: 1 });
      expect(payload.denied_step).toBe('Copy the note outside');
    } else {
      expect(payload).not.toHaveProperty('user_approvals');
      expect(payload).not.toHaveProperty('denied_step');
      if (ending === 'timeout') expect(payload.failure_code).toBe('timeout');
      if (ending === 'cancelled') expect(payload.failure_code).toBe('cancelled-by-user');
      if (ending === 'text-tool-call failure') expect(payload.summary).toContain('Tools run earlier');
      if (ending === 'doom loop') expect(payload.summary).toContain('doom-loop guard');
      if (ending === 'thrown error') expect(payload.summary).toContain('Failed to spawn agent');
    }
    if (write) {
      if (isolated) {
        expect(payload.summary).toContain('Worktree: discarded after cancellation');
        expect(payload.files_written_scope).toContain('no longer available');
        await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
        const { taskStatusModule } = await import('../../../src/host/tools/modules/commandCenter/sessionCommandCenter');
        const listed = await (await taskStatusModule.createHandler()).execute({}, context, async () => ({ allow: true }));
        expect(listed.ok && listed.output).toContain('写过 1 个文件（没带完整路径的写在单独的副本里，副本已删除，这些文件已经没有了）：helper-note.md');
      } else {
        expect(await readFile(file, 'utf8')).toBe('written');
      }
      expect(payload.files_written).toEqual(['helper-note.md']);
    } else {
      await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(payload).not.toHaveProperty('files_written');
    }
  } finally { model.close(); }
}, 60_000);

it.each(['empty reply', 'markup-only reply', 'normal reply'])('background helper clicked, then ended: %s', async ending => {
  const { spawnAgentModule } = await import('../../../src/host/tools/modules/multiagent/spawnAgent');
  const { getBackgroundSubagentRegistry } = await import('../../../src/host/agent/backgroundSubagentRegistry');
  const { getToolResolver } = await import('../../../src/host/tools/dispatch/toolResolver');
  const { createLogger } = await import('../../../src/host/services/infra/logger');
  const workingDir = await mkdtemp(path.join(root, 'workspace-'));
  const sessionId = path.basename(workingDir);
  const model = await startScriptedModel('', true, ending, {
    name: 'computer_use', arguments: JSON.stringify({ action: 'smart_click', text: 'Pay now' }),
  });
  const resolver = getToolResolver();
  // Only the desktop driver is replaced: no real window may be clicked from a unit test.
  const define = resolver.getDefinition.bind(resolver);
  const lookup = vi.spyOn(resolver, 'getDefinition').mockImplementation(name => name === 'computer_use' ? {
    name, description: 'Click in a window', inputSchema: { type: 'object', properties: {}, required: [] },
    outputSchema: { type: 'string' },
    requiresPermission: true, permissionLevel: 'execute',
  } : define(name));
  const run = vi.spyOn(resolver, 'execute').mockResolvedValue({ success: true, output: 'clicked' });
  try {
    const handler = await spawnAgentModule.createHandler();
    const started = await handler.execute({
      customPrompt: 'You submit orders.', customTools: ['computer_use'], isolation: 'none', task: 'Submit the order', run_in_background: true,
    }, {
      sessionId, workingDir, workspace: workingDir, abortSignal: new AbortController().signal,
      logger: createLogger('written-files'), emit: () => {}, resolver,
      modelConfig: { provider: 'zhipu', model: 'glm-5.3', apiKey: 'scripted-test-key', baseUrl: model.baseUrl, temperature: 0 },
    } as unknown as ToolContext, async () => ({ allow: true }));
    expect(started.ok).toBe(true);
    const registry = getBackgroundSubagentRegistry();
    const [handle] = registry.listBySession(sessionId);
    await registry.await(handle.agentId);
    expect(run).toHaveBeenCalledTimes(1);
    const [record] = registry.drainCompletionNotifications({ sessionId });
    const payload = JSON.parse(record.content.split('<subagent_notification>')[1].split('<completion_ack_instruction>')[0]);
    if (ending === 'normal reply') {
      expect(payload.status).toBe('completed');
      expect(payload).not.toHaveProperty('executed_actions');
      return;
    }
    expect(payload.status).toBe('failed');
    expect(payload.executed_actions).toEqual(['点击']);
    expect(payload.executed_actions_note).toContain('请用户先查看目标窗口或页面');
  } finally { lookup.mockRestore(); run.mockRestore(); model.close(); }
}, 60_000);

it('filters deleted paths, deduplicates aliases and counts surviving files before truncation', async () => {
  const { SUBAGENT_COMPLETION_NOTIFICATIONS: limits } = await import('../../../src/shared/constants');
  const { SubagentCompletionFacts } = await import('../../../src/host/agent/subagentCompletionFacts');
  const { formatManagedAgentNotification } = await import('../../../src/host/agent/spawnGuardNotification');
  const cwd = await mkdtemp(path.join(root, 'managed-'));
  const alias = path.join(root, 'logical-root');
  await symlink(cwd, alias, 'junction');
  const facts = new SubagentCompletionFacts(alias, true);
  const files = Array.from({ length: limits.FILES_WRITTEN_LIMIT + 1 }, (_, i) => String(i));
  await Promise.all([...files, 'deleted'].map(file => writeFile(path.join(cwd, file), 'data')));
  await rm(path.join(cwd, 'deleted'));
  const filesChanged = ['deleted', '.', './0', path.join(cwd, '0'), ...files];
  const content = formatManagedAgentNotification({
    id: 'managed', status: 'completed', task: 'write', completion: { getFacts: () => facts },
    result: { filesChanged },
  } as unknown as Parameters<typeof formatManagedAgentNotification>[0]);
  const payload = JSON.parse(content.split('<subagent_notification>')[1].split('<completion_ack_instruction>')[0]);
  expect(payload.files_written).toEqual(files.slice(0, limits.FILES_WRITTEN_LIMIT));
  expect(payload.files_written_total).toBe(files.length);
  const { findToolResultArchiveRef, readToolResultArchive } = await import('../../../src/host/utils/toolResultSpill');
  const archived = findToolResultArchiveRef(payload.files_written_archive);
  expect(archived && JSON.parse(readToolResultArchive(archived)!.content)).toEqual(files);
  expect(payload.files_written_scope).toContain('isolated worktree');
  expect(payload.files_written_scope).toContain('If a branch was preserved');
  // task_status tells a kept copy from a removed one; a file outside the copy carries its full path.
  const { formatBackgroundSubagentRows } = await import('../../../src/host/tools/modules/commandCenter/backgroundSubagentTaskRows');
  const outside = path.join(root, 'outside.md');
  await writeFile(outside, 'data');
  const mixed = new SubagentCompletionFacts(cwd, true);
  const row = () => formatBackgroundSubagentRows([{ id: 'managed', role: 'coder', status: 'completed' }] as never, 0, false, new Set(), () => mixed.writtenFiles(['0', outside]))[0];
  expect(row()).toContain(`已写好 2 个文件（没带完整路径的写在单独的副本里，不在当前文件夹）：0、${outside}`);
  await rm(cwd, { recursive: true });
  expect(row()).toContain(`写过 2 个文件（没带完整路径的写在单独的副本里，副本已删除，这些文件已经没有了）：0、${outside}`);
  expect(filesChanged[0]).toBe('deleted');
});

it.each([20, 21])('wrote %i files and clicked, then denied: the main chat can reach every file', async count => {
  const { spawnAgentModule } = await import('../../../src/host/tools/modules/multiagent/spawnAgent');
  const { collectAgentModule } = await import('../../../src/host/tools/modules/multiagent/collectAgent');
  const { taskStatusModule } = await import('../../../src/host/tools/modules/commandCenter/sessionCommandCenter');
  const { getTextForegroundToolNames } = await import('../../../src/host/tools/protocolRegistry');
  const { toolResultArchiveModule } = await import('../../../src/host/tools/modules/file/toolResultArchive');
  const { getBackgroundSubagentRegistry } = await import('../../../src/host/agent/backgroundSubagentRegistry');
  const { formatSystemReminderForCompletions } = await import('../../../src/host/agent/subagentCompletionNotification');
  const { SUBAGENT_COMPLETION_NOTIFICATIONS: limits } = await import('../../../src/shared/constants');
  const { getToolResolver } = await import('../../../src/host/tools/dispatch/toolResolver');
  const { createLogger } = await import('../../../src/host/services/infra/logger');
  const workingDir = await mkdtemp(path.join(root, 'workspace-'));
  const sessionId = path.basename(workingDir);
  const files = Array.from({ length: count }, (_, i) => `note-${String(i + 1).padStart(2, '0')}.md`);
  const model = await startScriptedModel('', true, 'denied', [...files.map(file => (
    { name: 'Write', arguments: JSON.stringify({ file_path: path.join(workingDir, file), content: 'written' }) })),
  { name: 'computer_use', arguments: JSON.stringify({ action: 'smart_click', text: 'Pay now' }) }]);
  const resolver = getToolResolver();
  // Only the desktop driver is replaced: no real window may be clicked from a unit test.
  const define = resolver.getDefinition.bind(resolver);
  const lookup = vi.spyOn(resolver, 'getDefinition').mockImplementation(name => name === 'computer_use' ? {
    name, description: 'Click in a window', inputSchema: { type: 'object', properties: {}, required: [] },
    outputSchema: { type: 'string' }, requiresPermission: true, permissionLevel: 'execute',
  } : define(name));
  const execute = resolver.execute.bind(resolver);
  const run = vi.spyOn(resolver, 'execute').mockImplementation(async (...call) => call[0] === 'computer_use'
    ? { success: true, output: 'clicked' } : execute(...call));
  try {
    const context = {
      sessionId, workingDir, workspace: workingDir, abortSignal: new AbortController().signal,
      logger: createLogger('written-files'), emit: () => {}, resolver,
      modelConfig: { provider: 'zhipu', model: 'glm-5.3', apiKey: 'scripted-test-key', baseUrl: model.baseUrl, temperature: 0 },
    } as unknown as ToolContext;
    const started = await (await spawnAgentModule.createHandler()).execute(
      { customPrompt: 'You write notes.', customTools: ['Write', 'Bash', 'computer_use'], isolation: 'none', task: 'Write the notes and copy one outside', run_in_background: true },
      context, async tool => tool === 'Bash'
        ? { allow: false, reason: 'Copy not approved', denialSource: 'user' } : { allow: true });
    expect(started.ok).toBe(true);
    const registry = getBackgroundSubagentRegistry();
    const [handle] = registry.listBySession(sessionId);
    await registry.await(handle.agentId);
    // Drain before any other wait: the idle wake takes the notice after a short debounce.
    const reminder = formatSystemReminderForCompletions(registry.drainCompletionNotifications({ sessionId }), { delivery: 'wake' });
    for (const file of files) expect(await readFile(path.join(workingDir, file), 'utf8')).toBe('written');
    const payload = JSON.parse(reminder.split('<subagent_notification>')[1].split('<completion_ack_instruction>')[0]);
    expect(payload.failure_code).toBe('permission-denied');
    expect(payload.user_approvals).toEqual({ approved: 0, denied: 1 });
    expect(payload.denied_step).toBe('Copy the note outside');
    expect(payload.executed_actions).toEqual(['点击']);
    expect(payload.files_written).toHaveLength(limits.FILES_WRITTEN_LIMIT);

    // The report turn cannot call tools, and later turns no longer see its notice. The chat
    // foreground offers task_status but not collect_agent, which serves the other surfaces.
    expect(getTextForegroundToolNames()).toContain('task_status');
    for (const [module, args] of [[taskStatusModule, {}], [collectAgentModule, { agentId: handle.agentId }]] as const) {
      const listed = await (await module.createHandler()).execute(args, context, async () => ({ allow: true }));
      if (!listed.ok) throw new Error(listed.error);
      for (const file of files) expect(listed.output).toContain(file);
    }

    if (count === limits.FILES_WRITTEN_LIMIT) {
      for (const field of ['files_written_total', 'files_written_archive', 'files_written_note']) expect(payload).not.toHaveProperty(field);
      return;
    }
    expect(payload.files_written_total).toBe(count);
    expect(payload.files_written_note).toContain(`first ${limits.FILES_WRITTEN_LIMIT} of ${count}`);
    const archive = await (await toolResultArchiveModule.createHandler())
      .execute({ artifact_id: payload.files_written_archive }, context, async () => ({ allow: true }));
    if (!archive.ok) throw new Error(archive.error);
    for (const file of files) expect(archive.output).toContain(file);
  } finally { lookup.mockRestore(); run.mockRestore(); model.close(); }
}, 60_000);

it.each(['internal', 'user_visible', 'shell'] as const)('keeps conditional instructions on %s wake and inline', async kind => {
  const { buildSubagentCompletionRecord, formatSystemReminderForCompletions } = await import('../../../src/host/agent/subagentCompletionNotification');
  const { SubagentCompletionFacts } = await import('../../../src/host/agent/subagentCompletionFacts');
  const facts = new SubagentCompletionFacts(root);
  facts.recordDenial({ description: ' ', path: 'target.md', command: 'ignored' });
  const record = buildSubagentCompletionRecord({ agentId: 'a', status: 'failed', kind, completionFacts: facts });
  for (const delivery of ['wake', 'inline'] as const) {
    const reminder = formatSystemReminderForCompletions([record], { delivery });
    const [json, instruction] = reminder.split('<subagent_notification>')[1].split('<completion_ack_instruction>');
    expect(JSON.parse(json).denied_step).toBe('target.md');
    expect(JSON.parse(json)).not.toHaveProperty('files_written');
    expect(instruction).toContain('没有 files_written 时，不对文件作任何断言');
    expect(instruction).toContain('有 denied_step 时');
    if (kind === 'user_visible') {
      expect(JSON.parse(json)).not.toHaveProperty('user_approvals');
      expect(instruction).toContain('除 denied_step 明示的未获批准步骤外');
    }
    expect(instruction).toContain('绝不能说没有执行或没有改动');
  }
});

it.each(['../outside.md', '~/outside.md'])('shortens %s and bounds the command fallback', async file => {
  const { buildSubagentCompletionRecord } = await import('../../../src/host/agent/subagentCompletionNotification');
  const { SubagentCompletionFacts } = await import('../../../src/host/agent/subagentCompletionFacts');
  const { SUBAGENT_COMPLETION_NOTIFICATIONS: limits } = await import('../../../src/shared/constants');
  const cwd = await mkdtemp(path.join(root, 'child-'));
  await writeFile(path.join(root, 'outside.md'), 'outside');
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', root);
  try {
    const facts = new SubagentCompletionFacts(cwd);
    facts.recordDenial({ command: 'x'.repeat(limits.DENIED_STEP_LIMIT + 1) });
    const { content } = buildSubagentCompletionRecord({
      agentId: 'outside', status: 'failed', completionFacts: facts, filesChanged: [file],
    });
    const payload = JSON.parse(content.split('<subagent_notification>')[1].split('<completion_ack_instruction>')[0]);
    expect(payload.files_written).toEqual([path.join('~', 'outside.md')]);
    expect(payload).not.toHaveProperty('files_written_total');
    expect(payload.denied_step).toHaveLength(limits.DENIED_STEP_LIMIT);
  } finally { vi.unstubAllEnvs(); }
});
