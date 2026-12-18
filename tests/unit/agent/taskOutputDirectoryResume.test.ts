// 续跑/重启后，用户点名的输出目录在 Bash 沙箱里仍可写。
// 走生产入口：AgentLoop.run（真实 withTaskOutputDirectory 接线）→ 真实 ToolExecutor → 真实 Bash handler →
// 真实 macOS seatbelt。只替身模型回合本身（ConversationRuntime.run 里直接发 Bash 工具调用）。
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';

const probe = vi.hoisted(() => ({
  command: '',
  sessionId: '',
  result: undefined as undefined | { success?: boolean; error?: string; output?: string; metadata?: unknown },
  infos: [] as Array<{ message: string; meta: unknown }>,
  warns: [] as Array<{ message: string; meta: unknown }>,
  execute: undefined as undefined | ((command: string, sessionId: string) => Promise<never>),
}));

vi.mock('../../../src/host/agent/runtime/conversationRuntime', () => ({
  ConversationRuntime: class {
    constructor(private readonly ctx: RuntimeContext) {}
    setModules(): void {}
    async run(): Promise<void> {
      probe.result = await (probe.execute as (c: string, s: string) => Promise<never>)(probe.command, this.ctx.sessionId ?? '');
    }
    wasInterrupted(): boolean { return false; }
  },
}));
vi.mock('../../../src/host/agent/runtime/toolExecutionEngine', () => ({
  ToolExecutionEngine: class { setModules(): void {} resetRepairGate(): void {} },
}));
vi.mock('../../../src/host/agent/runtime/contextAssembly', () => ({ ContextAssembly: class { setModules(): void {} } }));
vi.mock('../../../src/host/agent/runtime/runFinalizer', () => ({ RunFinalizer: class { setModules(): void {} } }));
vi.mock('../../../src/host/agent/runtime/learningPipeline', () => ({ LearningPipeline: class {} }));
vi.mock('../../../src/host/agent/runtime/runtimeStatePersistence', () => ({ loadPersistedRuntimeState: vi.fn(() => null) }));
vi.mock('../../../src/host/agent/runtime/scaffoldProfile', () => ({
  resolveScaffoldProfileForModel: vi.fn(() => ({ tier: 'standard', auditNudgeIntervalMultiplier: 1 })),
}));
vi.mock('../../../src/host/agent/runtime/turnCostPersistence', () => ({
  createTurnCostEventHandler: vi.fn(({ onEvent }: { onEvent: (event: unknown) => void }) => onEvent),
}));
vi.mock('../../../src/host/agent/persistentRoleResolution', () => ({ resolvePersistentRoleId: vi.fn(async () => undefined) }));
vi.mock('../../../src/host/agent/capabilityGapTurnRecorder', () => ({ recordCapabilityGapTurn: vi.fn(async () => undefined) }));
vi.mock('../../../src/host/services/cloud/featureFlagService', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMaxIterations: vi.fn(() => 1),
}));
vi.mock('../../../src/host/services/skills/comboRecorder', () => ({
  getComboRecorder: () => ({ startRecording: vi.fn(), markTurn: vi.fn() }),
}));
vi.mock('../../../src/host/context/autoCompressor', () => ({ getAutoCompressor: vi.fn(() => ({})) }));
vi.mock('../../../src/host/telemetry/telemetryAdapter', () => ({ createTelemetryAdapter: vi.fn(() => ({})) }));
vi.mock('../../../src/host/agent/metricsCollector', () => ({ composeTelemetryAdapters: vi.fn((adapter: unknown) => adapter) }));
vi.mock('../../../src/host/services/infra/logger', () => {
  const log = {
    info: (message: string, meta?: unknown) => { probe.infos.push({ message, meta }); },
    debug: vi.fn(),
    warn: (message: string, meta?: unknown) => { probe.warns.push({ message, meta }); },
    error: vi.fn(),
  };
  return { createLogger: vi.fn(() => log), logger: log, LogLevel: { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 } };
});
vi.mock('../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: () => Promise.resolve(null),
}));

import { wrapWithTurnSystemContext } from '../../../src/shared/utils/turnScaffold';
import { createRunTraceContext } from '../../../src/host/telemetry/runTraceContext';
import type { AgentLoopConfig } from '../../../src/host/agent/loopTypes';
import { AgentLoop } from '../../../src/host/agent/agentLoop';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { getSandboxManager } from '../../../src/host/sandbox';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

const sandboxReady = process.platform === 'darwin' && getSandboxManager().isAvailable();
const suite = sandboxReady ? describe : describe.skip;
const sha = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const APPLIED = 'Task output directory applied to shell sandbox';

suite('named output directory survives resume / restart (real AgentLoop.run + real seatbelt)', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-resume-data-'));
  // N-FIX-FULL-ACCESS-STILL-PROMPTS-RELEASE: the visible in-workspace write is inside home.
  const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), '.neo-resume-ws-')));
  // Outside cwd and outside the temp roots the sandbox always allows.
  const outDir = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), '.neo-resume-成品-')));
  const originalSandbox = process.env.OS_SANDBOX_ENABLED;
  let n = 0;
  let sessionId: string;

  beforeAll(() => {
    process.env.CODE_AGENT_DATA_DIR = dataDir;
    process.env.OS_SANDBOX_ENABLED = 'true';
    getProtocolRegistry();
    probe.execute = async (command, sid) => {
      const executor = new ToolExecutor({
        workingDirectory: workspace,
        requestPermission: async () => ({ approved: false, denialSource: 'user' as const }),
      });
      executor.setAuditEnabled(false);
      return executor.execute('Bash', { command }, { sessionId: sid, abortSignal: new AbortController().signal }) as never;
    };
  });
  afterAll(() => {
    delete process.env.CODE_AGENT_DATA_DIR;
    if (originalSandbox === undefined) delete process.env.OS_SANDBOX_ENABLED;
    else process.env.OS_SANDBOX_ENABLED = originalSandbox;
    for (const dir of [dataDir, workspace, outDir]) fs.rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    sessionId = `resume-session-${++n}`;
    probe.infos.length = 0;
    probe.warns.length = 0;
    probe.result = undefined;
    resetPermissionModeManager();
    getPermissionModeManager().setSessionMode(sessionId, 'bypassPermissions', true);
  });

  async function runTurn(text: string, command: string, extra: Pick<AgentLoopConfig, 'delegationOrigin' | 'historyVisibility' | 'unattendedTurn' | 'publishContextHealth' | 'runTraceContext'> & {
    isMeta?: boolean; sid?: string; displayPrompt?: string;
  } = {}) {
    probe.command = command;
    const { sid = sessionId, isMeta, displayPrompt, ...config } = extra;
    const loop = new AgentLoop({
      modelConfig: { provider: 'mock', model: 'test-model', apiKey: 'test' },
      toolExecutor: {} as never,
      messages: [{ id: `u-${++n}`, role: 'user', content: text, timestamp: 1, isMeta } as never],
      onEvent: vi.fn(),
      workingDirectory: workspace,
      sessionId: sid,
      enableHooks: false,
      ...config,
    });
    await loop.run(text, displayPrompt);
    return probe.result;
  }
  const q = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;

  it('authorizes a scaffolded visible turn using only the original directory directive', async () => {
    const deck = path.join(outDir, `scaffold-${n}.pptx`);
    const displayPrompt = `输出目录：${outDir}`;
    const scaffolded = wrapWithTurnSystemContext([`输出目录：${workspace}`], displayPrompt);
    const result = await runTurn(scaffolded, `printf 'deck' > ${q(deck)}`, { displayPrompt });

    expect(probe.infos).toContainEqual({
      message: 'Task output directory authorized',
      meta: { sessionId, directory: outDir },
    });
    expect(result?.success, JSON.stringify(result)).toBe(true);
    expect(fs.readFileSync(deck, 'utf8')).toBe('deck');
  });

  it.each(['recovered', 'meta source', 'hidden history', 'unattended', 'relayed', 'auxiliary'] as const)(
    'does not mint a fresh grant for a scaffolded %s turn', async (kind) => {
      const options = {
        recovered: { runTraceContext: createRunTraceContext({
          runId: 'recovered', sessionId, attempt: 2, ownerEpoch: 1, engine: 'test', processInstanceId: 'test',
        }) },
        'meta source': { isMeta: true },
        'hidden history': { historyVisibility: 'meta' as const },
        unattended: { unattendedTurn: true },
        relayed: { delegationOrigin: { delegationId: 'relay', actionFingerprint: 'test' } },
        auxiliary: { publishContextHealth: false },
      }[kind];
      const deck = path.join(outDir, `excluded-${n}.pptx`);
      const displayPrompt = `输出目录：${outDir}`;
      const scaffolded = wrapWithTurnSystemContext(['Host turn context'], displayPrompt);

      await runTurn(scaffolded, `printf 'deck' > ${q(deck)}`, { displayPrompt, ...options });

      expect(probe.infos.some((e) => e.message === 'Task output directory authorized')).toBe(false);
      expect(fs.existsSync(deck)).toBe(false);
    },
  );

  it('path A: after a restart, a same-session follow-up overwrites the delivered file on the first Bash call', async () => {
    const deck = path.join(outDir, `deck-${n}.pptx`);
    await runTurn(`做三页演示稿，成品都存到同一目录：${outDir}`, `printf 'first-version' > ${q(deck)}`);
    expect(fs.readFileSync(deck, 'utf8')).toBe('first-version');
    // Restart: in-memory state gone, only the persisted session mode / record remain.
    resetPermissionModeManager();
    probe.infos.length = 0;
    const before = sha(deck);
    const result = await runTurn('把第三页改一下', `printf 'second-version-longer' > ${q(deck)}`);
    expect(result?.success, JSON.stringify(result)).toBe(true);
    expect(probe.infos.some((e) => e.message === APPLIED)).toBe(true);
    expect(fs.readFileSync(deck, 'utf8')).toBe('second-version-longer');
    expect(sha(deck)).not.toBe(before);
  });

  it('path B: a meta (delegated) continuation of the same session overwrites too', async () => {
    const deck = path.join(outDir, `meta-${n}.pptx`);
    await runTurn(`输出目录：${outDir}`, `printf 'v1' > ${q(deck)}`);
    const result = await runTurn('<drafted_task_plan>改第三页</drafted_task_plan>', `printf 'v2-meta-run' > ${q(deck)}`, { isMeta: true });
    expect(result?.success, JSON.stringify(result)).toBe(true);
    expect(probe.infos.some((e) => e.message === APPLIED)).toBe(true);
    expect(fs.readFileSync(deck, 'utf8')).toBe('v2-meta-run');
  });

  it('a delegated run after a refused visible turn gets no output-directory grant', async () => {
    const deck = path.join(outDir, `delegated-refused-${n}.pptx`);
    const dirB = path.join(outDir, `refused-b-${n}`);
    fs.mkdirSync(dirB, { recursive: true });
    await runTurn(`输出目录：${outDir}`, `printf 'v1' > ${q(deck)}`);
    expect(fs.readFileSync(deck, 'utf8')).toBe('v1');
    const visibleScratch = path.join(workspace, `visible-refused-${n}.txt`);
    const visible = await runTurn(`输出目录：${dirB}\n不要覆盖旧文件`, `printf 'visible-ok' > ${q(visibleScratch)}`);
    expect(visible?.success, JSON.stringify(visible)).toBe(true);

    probe.infos.length = 0;
    probe.warns.length = 0;
    const result = await runTurn(
      '<drafted_task_plan>再写一份英文版</drafted_task_plan>',
      `printf 'delegated-after-refusal' > ${q(deck)}`,
      { delegationOrigin: { delegationId: `delegation-${n}`, actionFingerprint: `fingerprint-${n}` } },
    );
    expect(result?.success).not.toBe(true);
    expect(probe.warns.some((e) => e.message === 'Task output directory restore skipped for derived run after refused directive'
      && (e.meta as { sessionId?: string; reason?: string } | undefined)?.sessionId === sessionId
      && (e.meta as { sessionId?: string; reason?: string } | undefined)?.reason === 'negation_or_fence')).toBe(true);
    expect(probe.infos.some((e) => e.message === 'Task output directory restored for session')).toBe(false);
    expect(probe.infos.some((e) => e.message === APPLIED)).toBe(false);
    expect(fs.readFileSync(deck, 'utf8')).toBe('v1');
  });

  it('FB-2337 shape: a resumed overwrite that echoes $? / $# / $$ keeps the output root', async () => {
    const deck = path.join(outDir, `dollar-${n}.pptx`);
    await runTurn(`输出目录：${outDir}`, `printf 'v1' > ${q(deck)}`);
    resetPermissionModeManager();
    probe.infos.length = 0;
    const result = await runTurn('把第 3 页改一下', `printf 'v2-after-dollar-question' > ${q(deck)}; echo "exit=$? n=$# pid=$$ bang=$!"`);
    expect(result?.success, JSON.stringify(result)).toBe(true);
    expect(probe.infos.some((e) => e.message === APPLIED)).toBe(true);
    expect(fs.readFileSync(deck, 'utf8')).toBe('v2-after-dollar-question');
  });

  it('a python heredoc overwrite (the usual pptx edit) keeps the output root', async () => {
    const deck = path.join(outDir, `heredoc-${n}.pptx`);
    await runTurn(`输出目录：${outDir}`, `printf 'v1' > ${q(deck)}`);
    resetPermissionModeManager();
    probe.infos.length = 0;
    const result = await runTurn('把第 3 页改一下', `python3 - <<'PY'\nopen(${JSON.stringify(deck)}, 'w').write('v2-from-heredoc')\nprint("$HOME stays literal")\nPY`);
    expect(result?.success, JSON.stringify(result)).toBe(true);
    expect(probe.infos.some((e) => e.message === APPLIED)).toBe(true);
    expect(fs.readFileSync(deck, 'utf8')).toBe('v2-from-heredoc');
  });

  it.each([
    ['$HOME', 'echo $HOME'],
    ['${X}', 'echo ${X}'],
    ['$(pwd)', 'echo $(pwd)'],
    ['backtick', 'echo `pwd`'],
  ])('%s still gets no output root', async (_name, tail) => {
    const deck = path.join(outDir, `exp-${n}.pptx`);
    await runTurn(`输出目录：${outDir}`, `printf 'v1' > ${q(deck)}`);
    probe.infos.length = 0;
    const result = await runTurn('改一下', `printf 'sneaky' > ${q(deck)}; ${tail}`);
    expect(probe.infos.some((e) => e.message === APPLIED)).toBe(false);
    expect(result?.success === true && !JSON.stringify(result).includes('Operation not permitted') ? 'wrote' : 'blocked').toBe('blocked');
    expect(fs.readFileSync(deck, 'utf8')).toBe('v1');
  });

  it('negative: another session, or a non-full-access mode, gets no write root', async () => {
    const deck = path.join(outDir, `neg-${n}.pptx`);
    await runTurn(`输出目录：${outDir}`, `printf 'v1' > ${q(deck)}`);
    probe.infos.length = 0;
    getPermissionModeManager().setSessionMode(`other-${n}`, 'bypassPermissions', true);
    const other = await runTurn('改一下', `printf 'intruder' > ${q(deck)}`, { sid: `other-${n}` });
    expect(probe.infos.some((e) => e.message === APPLIED)).toBe(false);
    expect(other?.success).toBe(false);
    expect(fs.readFileSync(deck, 'utf8')).toBe('v1');
    getPermissionModeManager().setSessionMode(sessionId, 'default');
    probe.infos.length = 0;
    const down = await runTurn('改一下', `printf 'downgraded' > ${q(deck)}`);
    expect(probe.infos.some((e) => e.message === APPLIED)).toBe(false);
    expect(down?.success).not.toBe(true);
    expect(fs.readFileSync(deck, 'utf8')).toBe('v1');
  });

  it('exact save-as file in visible Full access turn allows foreground cp to that file only and blocks siblings/follow-ups', async () => {
    const src = path.join(workspace, `src-${n}.pptx`);
    const dest = path.join(outDir, `远程办公小贴士-${n}.pptx`);
    const sibling = path.join(outDir, `sibling-${n}.pptx`);
    fs.writeFileSync(src, 'pptx-payload');
    const prompt = `/ppt 帮我做一份 3 页的「远程办公效率小贴士」PPT，用 minimal。成品用 Bash cp 复制，保存为 ${dest}`;

    const copyResult = await runTurn(prompt, `cp ${q(src)} ${q(dest)}`);
    expect(copyResult?.success, JSON.stringify(copyResult)).toBe(true);
    expect(fs.readFileSync(dest, 'utf8')).toBe('pptx-payload');
    expect(probe.infos.some((e) => e.message === 'Task output file applied to shell sandbox'
      && (e.meta as { file?: string } | undefined)?.file === dest)).toBe(true);

    // Sibling write in the same parent folder is still denied by real seatbelt
    const siblingResult = await runTurn(prompt, `cp ${q(src)} ${q(sibling)}`);
    expect(siblingResult?.success).not.toBe(true);
    expect(fs.existsSync(sibling)).toBe(false);

    // Follow-up turn without save-as does not retain the previous turn's exact-file grant
    const followUp = await runTurn('再复制一次', `printf 'overwritten' > ${q(dest)}`);
    expect(followUp?.success).not.toBe(true);
    expect(fs.readFileSync(dest, 'utf8')).toBe('pptx-payload');
  });
});
