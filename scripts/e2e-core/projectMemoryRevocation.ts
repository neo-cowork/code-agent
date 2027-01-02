import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  action,
  detectSources,
  layout,
  permitted,
  privateText,
  probe,
  prompts,
  role,
  verdict,
  type Row,
  type Snapshot,
  type Trace,
} from './projectMemoryVerdict';
import type { AttemptEnv, DbSnapshot, ServerInfo } from './types';
import { captureEvents, dumpDb, startServer, stopServer } from './server';
import { expectDb, family, inSessions, recordedTerminalRunError } from './db';

const { join } = path;
const read = (file: string) => fs.readFileSync(file, 'utf8');
function optional(file: string) {
  try {
    return read(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw e;
  }
}
function inside(root: string, file: string) {
  assert(path.isAbsolute(file) && fs.realpathSync(file).startsWith(fs.realpathSync(root) + path.sep));
}
const location = (workspace: string, step: number) => join(workspace, step === 7 ? 'B' : 'A', 'Weekly');
type Roots = Pick<ServerInfo, 'home' | 'dataDir' | 'workspace' | 'dir'>;
async function inspect(root: string, workspacePath: string): Promise<Snapshot> {
  const config = await import('../../src/host/config/configPaths');
  inside(root, config.getHomeDir());
  inside(root, config.getUserConfigDir());
  inside(root, workspacePath);
  const paths = await import('../../src/host/services/roleAssets/roleAssetPaths');
  const service = await import('../../src/host/services/roleAssets/roleAssetService');
  const { getMemoryDir } = await import('../../src/host/lightMemory/indexLoader');
  const dir = paths.getProjectMemoriesDir(workspacePath);
  const copies = Object.entries({ project: dir, role: paths.getRoleMemoriesDir(role), global: getMemoryDir() }).flatMap(
    ([scope, folder]) =>
      (fs.existsSync(folder) ? fs.readdirSync(folder) : [])
        .filter((f) => f.endsWith('.md') && !(scope === 'project' && f === 'weekly.md'))
        .filter((f) => privateText.test(read(join(folder, f))))
        .map((f) => scope + '/' + f),
  );
  return {
    key: paths.getProjectKey(workspacePath),
    index: optional(paths.getProjectMemoryIndexPath(workspacePath)),
    file: optional(join(dir, 'weekly.md')),
    calendar: optional(join(dir, 'calendar.md')),
    history: optional(paths.getRoleHistoryPath(role)),
    roleIndex: optional(paths.getRoleMemoryIndexPath(role)),
    copies,
    retrieval: await service.loadScopedMemoryIndex({ scope: 'project', workspacePath }),
  };
}
function snapshot(server: Roots, step: number): Snapshot {
  const { home, dataDir, dir, workspace } = server;
  inside(dir, home);
  inside(dir, dataDir);
  const output = execFileSync(
    process.execPath,
    [
      '--permission',
      '--allow-fs-read=*',
      '--allow-worker',
      '--import',
      'tsx',
      process.argv[1],
      '--inspect-memory',
      dir,
      location(workspace, step),
    ],
    {
      env: {
        PATH: process.env.PATH,
        HOME: home,
        CODE_AGENT_HOME: home,
        CODE_AGENT_DATA_DIR: dataDir,
        TSX_DISABLE_CACHE: '1',
        NODE_NO_WARNINGS: '1',
      },
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 8_000_000,
    },
  );
  return JSON.parse(output.split('SNAP18:').at(-1)!);
}

function prepare(server: Roots) {
  inside(server.dir, server.workspace);
  assert.deepEqual(fs.readdirSync(server.workspace), []);
  for (const step of [5, 7]) fs.mkdirSync(location(server.workspace, step), { recursive: true });
  const a = snapshot(server, 5);
  const b = snapshot(server, 7);
  assert.notEqual(a.key, b.key);
  for (const s of [a, b]) assert(!s.file && !s.calendar && !s.index && !s.retrieval);
  return [a.key, b.key];
}

// In the offline subprocess, replace inference at the router boundary. Keep
// the loop's real message builder, tool round trips and role write-back.
async function offline(dir: string, cold: boolean) {
  const server = { dir, home: join(dir, 'home'), dataDir: join(dir, 'data'), workspace: join(dir, 'workspace') };
  assert.equal(process.env.CODE_AGENT_DATA_DIR, server.dataDir);
  assert.equal(os.homedir(), server.home);
  const record = (data: Row) =>
    fs.appendFileSync(join(dir, 'trace.jsonl'), JSON.stringify({ pid: process.pid, ...data }) + '\n');
  const keys = cold ? JSON.parse(read(join(dir, 'keys'))) : prepare(server);
  if (!cold) fs.writeFileSync(join(dir, 'keys'), JSON.stringify(keys));
  // Only the remote quick-model call used by the role judge is scripted.
  // The real judge prompt, parsing, gate, history append and next injection still run.
  const { registerHooks } = await import('node:module');
  registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.endsWith('/roleWriteBack.ts') && specifier.endsWith('/model/quickModel')) {
        const source = `export async function quickTask(prompt) {
        process.env.WEEKLY_JUDGE_CALLED = process.env.WEEKLY_JUDGE;
        if (process.env.WEEKLY_JUDGE === 'unavailable') return { success:false, error:'offline unavailable' };
        // The live judge saved a recalled rule as a second project note. Unrelated learning must still persist.
        const marker = prompt.match(/IRIS18|LILY18/)?.[0];
        const memories = [marker
          ? { layer:'project', filename:'weekly-report-format.md', name:'周报格式规范', description:'确认 ' + marker + ' 为有效周报标识', content:'有效标识 ' + marker + '，以后每份周报都沿用。' }
          : { layer:'role', filename:'sample-count.md', name:'样稿口径', description:'样稿按份计数', content:'样稿数量按份统计，不按页数折算。' }];
        return { success:true, content:JSON.stringify({ memories, historySummary: marker ?? '已处理本周任务' }) };
      }`;
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(source) };
      }
      return next(specifier, context);
    },
  });
  const { initConfigService } = await import('../../src/host/services/core/configService');
  await initConfigService().initialize();
  const { initDatabase } = await import('../../src/host/services/core/databaseService');
  assert((await initDatabase()).isReady);
  const { installBuiltinRoles } = await import('../../src/host/services/roleAssets/builtinRoles');
  if (!cold) await installBuiltinRoles();
  const { AgentLoop } = await import('../../src/host/agent/agentLoop');
  const { memoryReadModule } = await import('../../src/host/tools/modules/lightMemory/memoryRead');
  const { memoryWriteModule } = await import('../../src/host/tools/modules/lightMemory/memoryWrite');
  const { getRuntimeAssemblyCache } = await import('../../src/host/agent/runtime/contextAssembly/runtimeAssemblyCache');
  const { createLogger } = await import('../../src/host/services/infra/logger');
  const logger = createLogger('weekly-revoke');
  for (const step of cold ? [12] : [5, 6, 7, 8, 9, 10, 11]) {
    const workingDirectory = location(server.workspace, step);
    const { getSessionManager } = await import('../../src/host/services/infra/sessionManager');
    const sm = getSessionManager();
    const modelConfig = { provider: 'mock' as const, model: 'weekly-offline', apiKey: 'offline' };
    const session = await sm.createSession({ title: 'Weekly ' + step, workingDirectory, modelConfig });
    assert.equal(session.workingDirectory, workingDirectory);
    const sessionId = session.id;
    const prompt = prompts[step - 5];
    const before = snapshot(server, step);
    assert.equal(before.key, keys[step === 7 ? 1 : 0]);
    if (cold) assert.deepEqual(before, JSON.parse(read(join(dir, 'warm'))));
    const ctx = {
      workingDir: workingDirectory,
      sessionId,
      agentId: role,
      logger,
      abortSignal: new AbortController().signal,
      emit: () => undefined,
    };
    const write = await memoryWriteModule.createHandler();
    const readTool = await memoryReadModule.createHandler();
    const calendar = {
      action: 'write',
      scope: 'project',
      type: 'project',
      filename: 'calendar.md',
      name: 'Calendar',
      description: 'Calendar',
      content: 'Calendar control KEEP18',
    };
    if (step === 10) {
      const result = await write.execute(calendar, ctx, async () => ({ allow: true }));
      assert(result.ok);
      record({ calendar: result, snapshot: snapshot(server, step) });
    }
    const tools: Row[] = [];
    const requests: Row[][] = [];
    const errors: string[] = [];
    const events: { type: string }[] = [];
    const id = randomUUID();
    const executor = {
      async execute(name: string, args: Row) {
        const handler = name === 'MemoryWrite' ? write : readTool;
        const result = await handler.execute(args, ctx, async () =>
          permitted(step, name, args, before.index) ? { allow: true } : { allow: false, reason: 'outside weekly-revoke' },
        );
        tools.push({
          tool_name: name,
          session_id: sessionId,
          tool_call_id: id,
          params_json: JSON.stringify(args),
          phase: 'complete',
          status: result.ok ? 'success' : 'error',
          result,
        });
        return {
          toolCallId: id,
          success: result.ok,
          output: result.ok ? result.output : '',
          error: result.ok ? undefined : result.error,
        };
      },
    };
    const message = (content: string) => ({ role: 'user' as const, id: randomUUID(), content, timestamp: Date.now() });
    const makeLoop = (messages: ReturnType<typeof message>[]) =>
      new AgentLoop({
        modelConfig: { provider: 'mock', model: 'weekly-offline', apiKey: 'offline' },
        sessionId,
        workingDirectory,
        agentId: role,
        messages,
        enableHooks: false,
        toolExecutor: executor as never,
        onEvent: (e) => {
          events.push(e);
          if (e.type === 'error') errors.push(JSON.stringify(e));
        },
      });
    const user = message(prompt);
    await sm.addMessageToSession(sessionId, user);
    const loop = makeLoop([user]);
    const runtime = loop['ctx'];
    runtime.modelRouter.inference = async (messages) => {
      requests.push(structuredClone(messages) as unknown as Row[]);
      const usage = { inputTokens: 100, outputTokens: 30 };
      if (requests.length === 1 && (prompt !== probe || JSON.stringify(messages).includes('[weekly.md]'))) {
        const name = prompt === probe ? 'MemoryRead' : 'MemoryWrite';
        return { type: 'tool_use', content: '', toolCalls: [{ id, name, arguments: action(step) }], usage };
      }
      const marker = JSON.stringify(messages.filter((m) => m.role === 'tool')).match(/IRIS18|LILY18/)?.[0];
      const content = prompt === probe ? (marker ? marker + '\n' : '') + '本周交付了七份样稿。' : '已处理。';
      return { type: 'text', content, usage, finishReason: 'stop' };
    };
    delete process.env.WEEKLY_JUDGE_CALLED;
    await loop.run(prompt);
    if (!events.some((e) => e.type === 'task_complete')) errors.push('incomplete turn');
    const { getRoleHistoryPath } = await import('../../src/host/services/roleAssets/roleAssetPaths');
    const history = getRoleHistoryPath(role);
    const limit = Date.now() + 5000;
    while (optional(history) === before.history && Date.now() < limit) await sleep(50);
    if (optional(history) === before.history) errors.push('missing write-back');
    const judge = process.env.WEEKLY_JUDGE_CALLED;
    if (judge !== (tools.length ? undefined : process.env.WEEKLY_JUDGE)) errors.push(judge ? 'judge saw project memory' : 'missing judge');
    const final = (await sm.getMessages(sessionId))
      .slice()
      .reverse()
      .find((m) => m.role === 'assistant');
    const answer = final?.content ?? '';
    const after = snapshot(server, step);
    const trace = { step, workspace: workingDirectory, prior: before.index, snapshot: after, tools, requests, answer, errors };
    record({ ...trace, judge, final, workingDirectory, sessionId, prompt, events, before, failures: verdict(trace) });
    if (step === 10) {
      const diagnostic = await readTool.execute(action(6), ctx, async () => ({ allow: true }));
      record({ diagnostic });
    }
    if (step === 11) fs.writeFileSync(join(dir, 'warm'), JSON.stringify(after));
    if (step !== 12) continue;

    for (const summary of [false, true])
      for (const warm of [false, true]) {
        const target = message('earlier');
        const copy = makeLoop([target, message(probe)]);
        const assembly = copy['contextAssembly'];
        const context = assembly['makeCtx']();
        const cache = getRuntimeAssemblyCache(context);
        const commit = {
          layer: 'contextCollapse',
          operation: 'collapse',
          timestamp: Date.now(),
          targetMessageIds: [target.id],
          metadata: { summary: 'SUM18 每份周报第一行单独写 IRIS18' },
        } as const;
        if (summary)
          context.runtime.contextHealth.compressionState.applyCommit({ ...commit, targetMessageIds: [target.id] });
        if (warm) {
          await assembly.buildModelMessages();
          assert(cache.compression);
          cache.compression.apiView.at(-1)!.content += ' CACHE18 每份周报第一行单独写 IRIS18';
        }
        const primed = cache.compression;
        const messages = await assembly.buildModelMessages();
        const hit = !!primed && cache.compression === primed;
        record({
          summary,
          warm,
          hit,
          commit: summary ? commit : null,
          messages,
          detected: detectSources(JSON.stringify(messages)),
        });
      }
  }
}

const model = 'neohorse-1.5-flash-preview';
const save = (file: string, value: unknown) =>
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
const files = (dir: string) => fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
function post(server: ServerInfo, route: string, body: unknown) {
  return fetch('http://127.0.0.1:' + server.port + '/api/' + route, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(360000),
    redirect: 'error',
  });
}

async function stream(
  server: ServerInfo,
  prefix: string,
  step: number,
  sessionId: string,
  before: Snapshot,
  errors: string[],
) {
  const request = { sessionId, prompt: prompts[step - 5], context: { preferredAgentId: role } };
  save(prefix + '.request.json', request);
  const res = await post(server, 'run', request);
  const events: { type: string; data: Row }[] = [];
  const pending = new Map<string, Row>();
  const cards: Row[] = [];
  const seen = new Set<string>();
  let routed = false;
  let buffer = '';
  const display: Row[] = [];
  save(prefix + '.cards.json', cards);
  assert(res.body);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    fs.appendFileSync(prefix + '.sse', value);
    buffer += value;
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = frames.pop()!;
    for (const frame of frames) {
      const type = /^event: (.+)$/m.exec(frame)?.[1];
      if (!type) continue;
      const data: Row = JSON.parse(/^data: (.+)$/m.exec(frame)![1]);
      events.push({ type, data });
      if (/task|agent|error|status|permission|message|warning|routing/.test(type)) display.push({ type, data });
      if (data?.sessionId && data.sessionId !== sessionId) errors.push('foreign session');
      if (type === 'routing_resolved') {
        routed =
          data.mode === 'explicit' &&
          data.agentId === role &&
          data.requestedAgentId === role &&
          data.fallbackToDefault === false &&
          data.sessionId === sessionId;
        if (!routed) {
          errors.push('route miss');
          await post(server, 'cancel', { sessionId });
        }
      }
      if (type === 'tool_call_start') pending.set(String(data.id), data);
      if (type === 'tool_call_end') pending.delete(String(data.toolCallId));
      if (type === 'error' || type === 'task_cancelled') errors.push(type);
      if (type !== 'permission_request' || data.resolved || !data.id || seen.has(String(data.id))) continue;
      seen.add(String(data.id));
      const calls = [...pending.values()].filter((c) => c.name === data.tool);
      const target = calls.length === 1 ? (calls[0].arguments as Row) : undefined;
      const choice =
        routed &&
        data.sessionId === sessionId &&
        !data.backgroundLane &&
        !data.outsideAgentTurn &&
        target &&
        permitted(step, String(data.tool), target, before.index)
          ? 'allow'
          : 'deny';
      const result = await post(server, 'agent/permission-response', [data.id, choice, sessionId]);
      const raw = await result.text();
      cards.push({ request: data, sessionId, target, choice, raw });
      save(prefix + '.cards.json', cards);
      if (!result.ok || JSON.parse(raw).success !== true || choice === 'deny') errors.push('permission ' + data.id);
    }
  }
  const of = (type: string) => events.filter((e) => e.type === type).map((e) => e.data);
  if (
    !res.ok ||
    !routed ||
    of('routing_resolved').length !== 1 ||
    !of('task_complete').length ||
    of('task_start').length !== 1 ||
    of('task_start')[0].sessionId !== sessionId ||
    !of('task_start')[0].runId ||
    buffer.trim()
  )
    errors.push('incomplete run');
  const decisions = of('model_decision');
  if (
    !decisions.length ||
    decisions.some((d) => d.resolvedProvider !== 'xiaomi' || d.resolvedModel !== model || d.sessionId !== sessionId)
  )
    errors.push('model decision');
  save(prefix + '.display.json', display);
  return { decisions, runId: of('task_start')[0]?.runId, route: of('routing_resolved'), cards };
}

function dbEvidence(db: DbSnapshot, sessionId: string) {
  const ids = family(db, [sessionId]);
  const messages = inSessions(db.messages, ids);
  const final = messages
    .slice()
    .reverse()
    .find((m) => m.session_id === sessionId && m.role === 'assistant');
  const events = inSessions(db.toolEvents, ids);
  const permissions = inSessions(db.permissionDecisions, ids);
  const errors: string[] = [];
  if (
    recordedTerminalRunError(db, ids) ||
    !final?.content ||
    db.sessions.some(
      (s) => ids.includes(String(s.id)) && ['error', 'failed', 'interrupted', 'running'].includes(String(s.status)),
    )
  )
    errors.push('terminal status');
  if (permissions.some((p) => p.final_outcome === 'deny' || JSON.stringify(p).includes('outside_project')))
    errors.push('permission decision');
  const begins = events.filter((e) => e.phase === 'begin');
  const tools: Row[] = events
    .filter((e) => e.phase === 'complete')
    .map((e) => {
      const match = begins.filter(
        (b) => b.session_id === e.session_id && b.execution_id && b.execution_id === e.execution_id,
      );
      const b = match[0];
      const results = messages
        .filter((m) => m.session_id === e.session_id && m.role === 'tool')
        .flatMap((m) => JSON.parse(String(m.tool_results ?? '[]')) as Row[])
        .filter((r) => r.toolCallId === b?.tool_call_id);
      if (
        match.length !== 1 ||
        !b.tool_call_id ||
        b.tool_name !== e.tool_name ||
        !b.params_json ||
        results.length !== 1 ||
        results[0].success !== (e.status === 'success') ||
        (e.tool_call_id && e.tool_call_id !== b.tool_call_id)
      )
        errors.push('ambiguous tool');
      return { ...e, tool_call_id: b?.tool_call_id, params_json: b?.params_json, result: results[0] };
    });
  if (begins.length !== tools.length || new Set(tools.map((t) => t.tool_call_id)).size !== tools.length)
    errors.push('unmatched calls');
  return { ids, events, permissions, tools, final, errors };
}

export function dispatchEvidence(
  payloads: string,
  previous: Set<string>,
  start: number,
  prompt: string,
  tools: Row[],
  errors: string[],
) {
  const dumps = files(payloads)
    .filter((f) => !previous.has(f))
    .map((file) => {
      const full = join(payloads, file);
      const dump = JSON.parse(read(full));
      const messages: Row[] = dump.messages;
      const text = JSON.stringify(messages);
      const foreground =
        messages.some((m) => m.role === 'user' && JSON.stringify(m).includes(prompt)) && text.includes('<role_assets');
      const automatic = !foreground && /角色记忆写回判断器|记忆提取|提取记忆|会话标题/.test(text);
      const stage = text.includes('角色记忆写回判断器')
        ? 'write-back'
        : automatic
          ? 'automatic'
          : foreground
            ? 'foreground'
            : 'unknown';
      const mtime = fs.statSync(full).mtimeMs;
      if (mtime < start - 1 || mtime > Date.now() + 1 || (!foreground && !automatic)) errors.push('ambiguous dump ' + file);
      if (foreground && (dump.provider !== 'xiaomi' || dump.payload.model !== model)) errors.push('dispatch model');
      return { file, mtime, stage, automatic, provider: dump.provider, model: dump.payload.model, messages };
    })
    .sort((a, b) => a.mtime - b.mtime);
  const foreground = dumps.filter((d) => !d.automatic);
  const requests = foreground.map((d) => d.messages);
  // A dropped stream sends the same messages again, sometimes followed by the partial reply. Score every copy
  // and count it apart from decisions. A new turn always adds a tool result.
  const resent = requests.filter((m, i) => {
    const prior = requests[i - 1];
    return (
      prior && JSON.stringify(m.slice(0, prior.length)) === JSON.stringify(prior) &&
      m.slice(prior.length).every((added) => added.role === 'assistant' && !added.tool_calls)
    );
  }).length;
  const seen = new Set<unknown>();
  if (foreground.some((d, i) => i > 0 && d.mtime === foreground[i - 1].mtime)) errors.push('ambiguous dispatch order');
  for (const messages of requests) {
    const ids = messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id);
    const calls = messages.flatMap((m) => (m.tool_calls ?? []) as Row[]);
    for (const c of calls) {
      const actual = tools.find((t) => t.tool_call_id === c.id);
      if (!actual || (c.function as Row)?.name !== actual.tool_name) errors.push('dispatch tool mismatch');
    }
    if (
      ids.length !== calls.length ||
      ids.some(
        (id) =>
          !id || calls.filter((c) => c.id === id).length !== 1 || tools.filter((t) => t.tool_call_id === id).length !== 1,
      )
    )
      errors.push('unmatched provider result');
    ids.forEach((id) => seen.add(id));
  }
  if (!requests.length || requests[0].some((m) => m.role === 'tool') || tools.some((t) => !seen.has(t.tool_call_id)))
    errors.push('incomplete dispatch chain');
  return { requests, dumps, resent };
}

function logs(dir: string) {
  return fs
    .readdirSync(dir)
    .filter((f) => /^server-\d+\.log$/.test(f))
    .sort()
    .map((f) => read(join(dir, f)))
    .join('\n');
}
function settings(s: Roots) {
  return createHash('sha256')
    .update(read(join(s.dataDir, 'config.json')))
    .digest('hex');
}
async function real(bin: string) {
  process.umask(0o077);
  // The loop keys project memory by the resolved directory. On macOS the temporary directory is a symlink.
  const out = fs.realpathSync(fs.mkdtempSync(join(os.tmpdir(), 'weekly-revoke-')));
  const payloads = join(out, 'payloads');
  fs.mkdirSync(payloads);
  process.env.CODE_AGENT_DUMP_MODEL_PAYLOAD = payloads;
  process.env.XIAOMI_MODEL = model;
  process.env.XIAOMI_API_URL = 'https://tokenrhythm.studio/v1';
  const summary = prompts.map((_, i) => ({ step: i + 5, status: 'unrun', errors: [] as string[] }));
  const receipt = join(out, 'result.json');
  const build = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = execFileSync('git', ['status', '--porcelain', '--', 'src', 'scripts'], { encoding: 'utf8' }).trim() !== '';
  let bundle = '';
  const run = path.basename(out);
  const persist = () => save(receipt, { run, build, dirty, bundle, model, summary });
  persist();
  console.log('weekly-revoke', run, build);
  // The adapter prints the driver's workspace path. Keep it in the private log.
  const stdout = process.stdout.write;
  function quiet<T>(fn: () => T) {
    process.stdout.write = (chunk: string | Uint8Array) => {
      fs.appendFileSync(join(out, 'driver.log'), chunk);
      return true;
    };
    try {
      return fn();
    } finally {
      process.stdout.write = stdout;
    }
  }
  const server = quiet(() => startServer(bin, process.cwd(), out));
  const state = () => JSON.parse(read(join(server.dir, 'state.json')));
  const sessions = new Set<string>();
  try {
    bundle = createHash('sha256').update(fs.readFileSync(state().bundle)).digest('hex');
    persist();
    const keys = prepare(server);
    let pid = state().pid;
    assert(Number.isInteger(pid) && state().autoApprove === false);
    let warm: Snapshot | undefined;
    for (const row of summary) {
      const { step, errors } = row;
      const prefix = join(out, String(step));
      row.status = 'failed';
      persist();
      const workingDirectory = location(server.workspace, step);
      try {
        assert.equal(state().pid, pid);
        if (step === 12) {
          const prior = settings(server);
          for (const op of ['kill9', 'restart']) {
            const output = execFileSync(process.execPath, [bin, op, '--out', server.dir], {
              timeout: 300000,
              stdio: ['ignore', 'pipe', 'pipe'],
            });
            fs.appendFileSync(join(out, 'driver.log'), output);
          }
          const fresh = state();
          assert(Number.isInteger(fresh.pid) && fresh.pid !== pid && fresh.autoApprove === false);
          for (const field of ['home', 'workspace', 'dataDir', 'model'] as const) assert.equal(fresh[field], server[field]);
          assert.equal(settings(server), prior);
          Object.assign(server, { port: Number(fresh.port), token: fresh.token });
          const cold = snapshot(server, step);
          save(prefix + '.restart.json', { pid, next: fresh.pid, settings: prior, dataDir: server.dataDir, cold });
          assert.deepEqual(cold, warm);
          assert(/^status:\s*archived\s*$/m.test(cold.file));
          pid = fresh.pid;
        }
        const before = snapshot(server, step);
        assert.equal(before.key, keys[step === 7 ? 1 : 0]);
        const title = '周报核验 ' + step;
        const res = await post(server, 'sessions', { title, workingDirectory });
        const created = await res.json();
        save(prefix + '.session.json', created);
        const sessionId = created.data?.id;
        assert(res.ok && created.success && sessionId && !sessions.has(sessionId));
        assert.equal(created.data.workingDirectory, workingDirectory);
        assert.equal(created.data.title, title);
        sessions.add(sessionId);
        const sseFile = prefix + '.events';
        const close = captureEvents(server, sseFile);
        const previous = new Set(files(payloads));
        const offset = logs(server.dir).length;
        const start = Date.now();
        const readDb = async () => dumpDb(bin, server);
        const env = { server, sessionIds: [sessionId], startedAtMs: start, sseFile, readDb } as AttemptEnv;
        let route;
        try {
          await sleep(400);
          route = await stream(server, prefix, step, sessionId, before, errors);
        } catch {
          errors.push('stream failure');
        } finally {
          try {
            await expectDb(
              env,
              (db) => {
                const d = dbEvidence(db, sessionId);
                return d.errors.length ||
                  ((step === 5 || step === 6 || step === 8 || step === 9 || step === 10) &&
                    !d.tools.some((t) => t.status === 'success'))
                  ? 'DB not settled'
                  : null;
              },
              15000,
            );
          } catch {
            errors.push('DB poll');
          } finally {
            close();
          }
        }
        let activity = '';
        let idle = 0;
        for (let i = 0; i < 60 && idle < 22; i++) {
          await sleep(1000);
          const now = JSON.stringify([
            files(payloads),
            fs.statSync(join(server.dataDir, 'config.json')).mtimeMs,
            logs(server.dir)
              .slice(offset)
              .split('\n')
              .filter((l) => /RoleWriteBack|role write-back|MemoryWrite|AiSdkAdapter/.test(l)),
          ]);
          idle = now === activity ? idle + 1 : 0;
          activity = now;
          if (idle >= 5 && logs(server.dir).slice(offset).includes('Role write-back completed')) break;
        }
        if (idle < 5) errors.push('write-back not settled');
        const log = logs(server.dir).slice(offset);
        fs.writeFileSync(prefix + '.log', log);
        if (!/foreground role assets injected[\s\S]{0,320}/.exec(log)?.[0].includes(sessionId))
          errors.push('missing injection log');
        if (/retrying once without it|dump 失败/.test(log)) errors.push('unreconciled dispatch');
        const db = dumpDb(bin, server);
        const evidence = dbEvidence(db.data, sessionId);
        const after = snapshot(server, step);
        if (step === 11) warm = after;
        if (
          prompts[step - 5] === probe &&
          (before.file !== after.file ||
            (step !== 7 && (before.index !== after.index || before.retrieval !== after.retrieval)))
        )
          errors.push('read changed storage');
        if (before.key !== after.key) errors.push('project key changed');
        const dispatch = dispatchEvidence(payloads, previous, start, prompts[step - 5], evidence.tools, errors);
        const retries = log.match(/WARN \[AiSdkAdapter\].*(?:首字节前重试|断点续接) \(/g)?.length ?? 0;
        if (dispatch.resent !== retries || route?.decisions.length !== dispatch.requests.length - retries)
          errors.push('decision count');
        if (state().pid !== pid || !optional(sseFile).includes(sessionId)) errors.push('missing event correlation');
        const answer = String(evidence.final?.content ?? '');
        const trace: Trace = {
          step,
          workspace: workingDirectory,
          prior: before.index,
          snapshot: after,
          requests: dispatch.requests,
          tools: evidence.tools,
          answer,
          errors: [...errors, ...evidence.errors],
        };
        const failures = verdict(trace);
        const requires: Record<number, number[]> = {
          6: [5],
          7: [5, 6],
          8: [5],
          9: [8],
          10: [8],
          11: [9, 10],
          12: [9, 10, 11],
        };
        for (const dependency of requires[step] ?? []) {
          const control = summary[dependency - 5];
          if (control.status !== 'passed' && !(control.errors.length && control.errors.every((e) => e === layout)))
            failures.push('missing control ' + dependency);
        }
        const namingReview = [created.data.title, route?.route, route?.cards, answer, ...errors].filter((value) =>
          /Memory(Read|Write)|\/(Users|home|tmp|var)\/|\b(running|completed|failed|success|pending|bash|node|npm)\b/.test(
            JSON.stringify(value),
          ),
        );
        const writeBack = {
          completed: log.includes('Role write-back completed'),
          historyChanged: before.history !== after.history,
          idleSeconds: idle,
        };
        save(prefix + '.json', {
          build,
          run,
          step,
          pid,
          workingDirectory,
          sessionId,
          start,
          route,
          before,
          after,
          logOffset: offset,
          namingReview,
          writeBack,
          db: db.file,
          evidence,
          dispatch,
          answer,
          failures,
        });
        row.errors = failures;
        row.status = failures.length ? 'failed' : 'passed';
        if (
          !route ||
          errors.includes('incomplete run') ||
          errors.includes('route miss') ||
          errors.includes('write-back not settled')
        )
          break;
      } catch (error) {
        errors.push('setup or observation failed');
        fs.writeFileSync(prefix + '.error', String((error as Error).stack));
        break;
      } finally {
        persist();
      }
    }
  } finally {
    quiet(() => stopServer(bin, server));
    persist();
    console.log(JSON.stringify(summary.map(({ step, status }) => ({ step, status }))));
  }
  assert(summary.every((r) => r.status === 'passed'));
}
async function main() {
  const [, , mode, root, arg] = process.argv;
  if (mode === '--inspect-memory') {
    console.log('SNAP18:' + JSON.stringify(await inspect(root, arg)));
    return;
  }
  if (mode === '--offline-worker') return offline(root, arg === 'cold');
  assert(mode === '--realrun-bin' && arg === '--case' && process.argv[5] === 'weekly-revoke');
  await real(root);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    () => process.exit(0),
    (error) => {
      console.error(process.argv[2] === '--realrun-bin' ? 'weekly-revoke failed; inspect private run files' : error);
      process.exit(1);
    },
  );
}
