import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const logSpy = vi.hoisted(() => ({
  infos: [] as Array<{ message: string; meta?: unknown }>,
  warns: [] as Array<{ message: string; meta?: unknown }>,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: (message: string, meta?: unknown) => { logSpy.infos.push({ message, meta }); },
    warn: (message: string, meta?: unknown) => { logSpy.warns.push({ message, meta }); },
    debug: () => {},
    error: () => {},
  }),
  LogLevel: { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 },
}));

import { getPermissionModeManager, resetPermissionModeManager, type PermissionMode } from '../../../src/host/permissions/modes';
import {
  isTaskOutputPathAuthorized,
  taskOutputDirectoryForShell,
  taskOutputSandboxForShell,
  withTaskOutputDirectory,
} from '../../../src/host/permissions/taskOutputDirectory';
import { PermissionClassifier } from '../../../src/host/tools/permissionClassifier';
import { resolveToolPermissionClassification } from '../../../src/host/tools/toolPermissionClassification';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import type { MessageMetadata } from '../../../src/shared/contract';

const SESSION = 'task-output-session';
let directory: string;
let dataDir: string;
const originalDataDir = process.env.CODE_AGENT_DATA_DIR;
const authorized = (target = path.join(directory, 'minutes.md'), mode: PermissionMode = 'bypassPermissions', sessionId = SESSION) =>
  isTaskOutputPathAuthorized({ sessionId, mode, target, cwd: directory });
const taskFor = (sessionId: string, userText: string, run: () => Promise<void>, metadata?: MessageMetadata, internal = false) =>
  withTaskOutputDirectory({ sessionId, userText, metadata, internal }, run);
const task = (userText: string, run: () => Promise<void>, metadata?: MessageMetadata, internal = false) =>
  taskFor(SESSION, userText, run, metadata, internal);

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-output-data-'));
  process.env.CODE_AGENT_DATA_DIR = dataDir;
  directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'task-output-')));
  logSpy.infos.length = 0;
  logSpy.warns.length = 0;
  resetPermissionModeManager();
  getPermissionModeManager().setSessionMode(SESSION, 'bypassPermissions', true);
});
afterEach(() => {
  if (originalDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR; else process.env.CODE_AGENT_DATA_DIR = originalDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(directory, { recursive: true, force: true }); resetPermissionModeManager(); });

describe('explicit task output directory authorization', () => {
  it('covers only the named directory, current session and full-access mode', async () => {
    await task(`请处理表格，成品都存到同一目录：${directory}/`, async () => {
      expect(authorized()).toBe(true);
      expect(authorized(path.join(directory, 'slides', 'report.pptx'))).toBe(true);
      expect(authorized(`${directory}-sibling/minutes.md`)).toBe(false);
      expect(authorized(path.join(directory, '..', 'escape.md'))).toBe(false);
      expect(authorized(undefined, 'default')).toBe(false);
      expect(authorized(undefined, 'readOnly')).toBe(false);
      expect(authorized(undefined, 'bypassPermissions', 'other-session')).toBe(false);
      expect(authorized(path.join(directory, '.git', 'config'))).toBe(false);
    });
    expect(authorized()).toBe(false);
  });

  it('expires in detached async descendants after task completion', async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    let detached!: Promise<boolean>;
    await task(`输出目录：${directory}`, async () => {
      expect(authorized()).toBe(true);
      detached = waiting.then(() => authorized());
    });
    release();
    expect(await detached).toBe(false);
  });

  it('expires after failure; a later run of the SAME session restores it from the host record, never from history text', async () => {
    await expect(task(`输出目录：${directory}`, async () => { throw new Error('task failed'); })).rejects.toThrow('task failed');
    await task('继续处理会议纪要', async () => { expect(authorized()).toBe(true); });
    await task('继续处理会议纪要', async () => { expect(authorized()).toBe(true); }, undefined, true);
    // other session / other mode / automated or unattended input never restore
    await withTaskOutputDirectory({ sessionId: 'other-session', userText: 'x', internal: false }, async () => {
      expect(authorized(undefined, 'bypassPermissions', 'other-session')).toBe(false);
    });
    await task('x', async () => { expect(authorized()).toBe(false); }, { automation: { automationType: 'role_wake' } } as MessageMetadata);
    await task('x', async () => { expect(authorized()).toBe(false); }, { channel: {} } as MessageMetadata);
    await withTaskOutputDirectory({ sessionId: SESSION, userText: 'x', internal: true, unattended: true }, async () => {
      expect(authorized()).toBe(false);
    });
    getPermissionModeManager().setSessionMode(SESSION, 'default');
    await task('x', async () => { expect(authorized()).toBe(false); });
  });

  it('does not restore when the recorded folder became a symlink elsewhere, and a new directive replaces the record', async () => {
    const inside = path.join(directory, 'original');
    const elsewhere = path.join(directory, 'elsewhere');
    const link = path.join(directory, 'selected');
    fs.mkdirSync(inside); fs.mkdirSync(elsewhere); fs.symlinkSync(inside, link);
    await task(`输出目录：${link}`, async () => undefined);
    fs.unlinkSync(link); fs.symlinkSync(elsewhere, link);
    await task('继续', async () => { expect(authorized(path.join(elsewhere, 'a.md'))).toBe(false); });
    await task(`输出目录：${elsewhere}`, async () => undefined);
    await task('继续', async () => {
      expect(authorized(path.join(elsewhere, 'a.md'))).toBe(true);
      expect(authorized(path.join(inside, 'a.md'))).toBe(false);
    });
  });

  it.each([
    '资料里提到 PATH',
    '不要写入，输出目录：PATH',
    '> 输出目录：PATH',
    '```text\n输出目录：PATH\n```',
    '输出目录："PATH"',
    '输出目录：PATH/../other',
    '输出目录：PATH\n输出目录：PATH/other',
    '输出目录：relative/deliver',
    '输出目录：/',
  ])('does not infer consent from a mention or ambiguous instruction: %s', async (prompt) => {
    await task(prompt.replaceAll('PATH', directory), async () => { expect(authorized()).toBe(false); });
  });

  it('a negated directive turn grants neither the new folder nor the session\'s previous folder', async () => {
    const dirA = path.join(directory, 'out-a');
    const dirB = path.join(directory, 'out-b');
    fs.mkdirSync(dirA); fs.mkdirSync(dirB);
    await task(`输出目录：${dirA}`, async () => { expect(authorized(path.join(dirA, 'x.md'))).toBe(true); });
    await task(`输出目录：${dirB}\n不要覆盖旧文件`, async () => {
      expect(authorized(path.join(dirA, 'x.md'))).toBe(false);
      expect(authorized(path.join(dirB, 'x.md'))).toBe(false);
    });
    expect(logSpy.warns).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('directive refused'),
        meta: { sessionId: SESSION, reason: 'negation_or_fence' },
      }),
    ]);
    // The persisted record is untouched by the refused turn: a plain continue restores A.
    logSpy.warns.length = 0; logSpy.infos.length = 0;
    await task('继续', async () => { expect(authorized(path.join(dirA, 'x.md'))).toBe(true); });
    expect(logSpy.warns).toHaveLength(0);
    expect(logSpy.infos.some((e) => e.message === 'Task output directory restored for session')).toBe(true);
  });

  it('carries a refused directive into derived internal runs of the same session', async () => {
    const sessionId = `${SESSION}-derived-refusal`;
    getPermissionModeManager().setSessionMode(sessionId, 'bypassPermissions', true);
    const dirA = path.join(directory, 'derived-a');
    const dirB = path.join(directory, 'derived-b');
    fs.mkdirSync(dirA); fs.mkdirSync(dirB);
    await taskFor(sessionId, `输出目录：${dirA}`, async () => {
      expect(authorized(path.join(dirA, 'x.md'), 'bypassPermissions', sessionId)).toBe(true);
    });
    await taskFor(sessionId, `输出目录：${dirB}\n不要覆盖旧文件`, async () => {
      expect(authorized(path.join(dirA, 'x.md'), 'bypassPermissions', sessionId)).toBe(false);
      expect(authorized(path.join(dirB, 'x.md'), 'bypassPermissions', sessionId)).toBe(false);
    });
    expect(logSpy.warns).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('directive refused'),
        meta: { sessionId, reason: 'negation_or_fence' },
      }),
    ]);

    logSpy.warns.length = 0; logSpy.infos.length = 0;
    await taskFor(sessionId, '<drafted_task_plan>再写一份英文版</drafted_task_plan>', async () => {
      expect(authorized(path.join(dirA, 'x.md'), 'bypassPermissions', sessionId)).toBe(false);
      expect(authorized(path.join(dirB, 'x.md'), 'bypassPermissions', sessionId)).toBe(false);
    }, undefined, true);
    expect(logSpy.warns).toEqual([
      expect.objectContaining({
        message: 'Task output directory restore skipped for derived run after refused directive',
        meta: { sessionId, reason: 'negation_or_fence' },
      }),
    ]);
    expect(logSpy.infos.some((e) => e.message === 'Task output directory restored for session')).toBe(false);
  });

  it('clears the remembered refusal on a plain visible continue, so later internal runs restore again', async () => {
    const sessionId = `${SESSION}-derived-cleared`;
    getPermissionModeManager().setSessionMode(sessionId, 'bypassPermissions', true);
    const dirA = path.join(directory, 'cleared-a');
    const dirB = path.join(directory, 'cleared-b');
    fs.mkdirSync(dirA); fs.mkdirSync(dirB);
    await taskFor(sessionId, `输出目录：${dirA}`, async () => undefined);
    await taskFor(sessionId, `输出目录：${dirB}\n不要覆盖旧文件`, async () => undefined);

    logSpy.warns.length = 0; logSpy.infos.length = 0;
    await taskFor(sessionId, '继续', async () => {
      expect(authorized(path.join(dirA, 'x.md'), 'bypassPermissions', sessionId)).toBe(true);
    });
    expect(logSpy.warns).toHaveLength(0);
    expect(logSpy.infos.some((e) => e.message === 'Task output directory restored for session')).toBe(true);

    logSpy.warns.length = 0; logSpy.infos.length = 0;
    await taskFor(sessionId, '<background_task_hidden_wake>继续</background_task_hidden_wake>', async () => {
      expect(authorized(path.join(dirA, 'x.md'), 'bypassPermissions', sessionId)).toBe(true);
    }, undefined, true);
    expect(logSpy.warns).toHaveLength(0);
    expect(logSpy.infos.some((e) => e.message === 'Task output directory restored for session'
      && (e.meta as { sessionId?: string }).sessionId === sessionId)).toBe(true);
  });

  it('does not let a refusal in one session affect internal runs of another session', async () => {
    const sessionX = `${SESSION}-refusal-x`;
    const sessionY = `${SESSION}-refusal-y`;
    getPermissionModeManager().setSessionMode(sessionX, 'bypassPermissions', true);
    getPermissionModeManager().setSessionMode(sessionY, 'bypassPermissions', true);
    const dirX = path.join(directory, 'session-x');
    const dirY = path.join(directory, 'session-y');
    const refusedDir = path.join(directory, 'session-x-refused');
    fs.mkdirSync(dirX); fs.mkdirSync(dirY); fs.mkdirSync(refusedDir);
    await taskFor(sessionX, `输出目录：${dirX}`, async () => undefined);
    await taskFor(sessionY, `输出目录：${dirY}`, async () => undefined);
    await taskFor(sessionX, `输出目录：${refusedDir}\n不要覆盖旧文件`, async () => undefined);
    expect(logSpy.warns.some((e) => e.message === 'Task output directory directive refused; session grant restore skipped'
      && (e.meta as { sessionId?: string }).sessionId === sessionX)).toBe(true);

    logSpy.warns.length = 0; logSpy.infos.length = 0;
    await taskFor(sessionY, '<drafted_task_plan>继续另一会话</drafted_task_plan>', async () => {
      expect(authorized(path.join(dirY, 'x.md'), 'bypassPermissions', sessionY)).toBe(true);
    }, undefined, true);
    expect(logSpy.warns).toHaveLength(0);
    expect(logSpy.infos.some((e) => e.message === 'Task output directory restored for session'
      && (e.meta as { sessionId?: string }).sessionId === sessionY)).toBe(true);
  });

  it('any refused directive revives neither folder; the refusal reason is logged', async () => {
    const dirA = path.join(directory, 'out-a');
    const dirB = path.join(directory, 'out-b');
    fs.mkdirSync(dirA); fs.mkdirSync(dirB);
    const cases: Array<[string, string]> = [
      ['```text\n输出目录：' + dirB + '\n```', 'negation_or_fence'],
      ['输出目录：' + dirB + '\n输出目录：' + dirA, 'multiple_directives'],
      ['输出目录：relative/deliver', 'invalid_path'],
      ['输出目录：' + path.join(dataDir, 'hooks'), 'root_or_protected'],
    ];
    for (const [prompt, reason] of cases) {
      // re-mint A each round: the refusal must hold on top of a live previous grant
      await task(`输出目录：${dirA}`, async () => { expect(authorized(path.join(dirA, 'x.md'))).toBe(true); });
      logSpy.warns.length = 0;
      await task(prompt, async () => {
        expect(authorized(path.join(dirA, 'x.md'))).toBe(false);
        expect(authorized(path.join(dirB, 'x.md'))).toBe(false);
      });
      expect(logSpy.warns).toEqual([
        expect.objectContaining({
          message: expect.stringContaining('directive refused'),
          meta: { sessionId: SESSION, reason },
        }),
      ]);
    }
  });

  it.each([
    { automation: { automationType: 'role_wake' } },
    { telemetryRecovered: true },
    { runtimeSteer: true },
    { agentTeam: {} },
    { channel: {} },
  ])('does not mint from automated, recovered or relayed input: %j', async (metadata) => {
    await task(`输出目录：${directory}`, async () => { expect(authorized()).toBe(false); }, metadata as MessageMetadata);
  });

  it('does not mint for internal tasks or tasks started outside full access', async () => {
    await task(`输出目录：${directory}`, async () => { expect(authorized()).toBe(false); }, undefined, true);
    getPermissionModeManager().setSessionMode(SESSION, 'default');
    await task(`输出目录：${directory}`, async () => { expect(authorized()).toBe(false); });
  });

  it('shares the grant with an already-started auxiliary task until all task executions end', async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    let child!: Promise<void>;
    let late!: Promise<boolean>;
    let releaseLate!: () => void;
    const lateWaiting = new Promise<void>((resolve) => { releaseLate = resolve; });
    await task(`输出目录：${directory}`, async () => {
      child = withTaskOutputDirectory({ sessionId: SESSION, userText: 'delegated work', internal: true, inherit: true }, async () => {
        await waiting;
        expect(authorized()).toBe(true);
        late = lateWaiting.then(() => authorized());
      });
    });
    release(); await child;
    releaseLate(); expect(await late).toBe(false);
  });

  it('adds only the selected directory to plain shell commands, retaining substitution and mode boundaries', async () => {
    expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', 'cp report.pptx output.pptx')).toBeUndefined();
    await task(`输出目录：${directory}`, async () => {
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', 'cp report.pptx output.pptx')).toBe(directory);
      expect(taskOutputDirectoryForShell(SESSION, 'default', 'cp report.pptx output.pptx')).toBeUndefined();
      expect(taskOutputDirectoryForShell('other-session', 'bypassPermissions', 'cp report.pptx output.pptx')).toBeUndefined();
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', 'cp report.pptx "$(pwd)/output.pptx"')).toBeUndefined();
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', 'cp report.pptx `pwd`/output.pptx')).toBeUndefined();
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', 'cp report.pptx output.pptx; echo "exit=$? $# $$ $!"')).toBe(directory);
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', 'cp report.pptx $HOME/output.pptx')).toBeUndefined();
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', "python3 - <<'PY'\nprint('$HOME', `x`)\nPY")).toBe(directory);
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', "cat <<'X' | bash\ncp a $HOME/b\nX")).toBeUndefined();
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', "cat <<'X' | sh\ncp a $HOME/b\nX")).toBeUndefined();
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', "cat <<'X' | xargs sh -c\ncp a $HOME/b\nX")).toBeUndefined();
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', "bash <<'SH'\ncp a $HOME/b\nSH")).toBeUndefined();
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', 'python3 - <<PY\nprint("$HOME")\nPY')).toBeUndefined();
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', 'cp report.pptx ${X}/output.pptx')).toBeUndefined();
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', 'cp report.pptx output.pptx; echo $?$X')).toBeUndefined();
      const primary = { sourceId: 'primary', role: 'primary' as const, access: 'read_write' as const, path: `${directory}-workspace` };
      const scope = createWorkspaceScope('project', [primary, { sourceId: 'readonly', role: 'additional', access: 'read_only', path: directory }]);
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', 'cp report.pptx output.pptx', scope)).toBeUndefined();
      const childScope = createWorkspaceScope('project', [primary, { sourceId: 'readonly', role: 'additional', access: 'read_only', path: path.join(directory, 'source') }]);
      expect(taskOutputDirectoryForShell(SESSION, 'bypassPermissions', 'cp report.pptx output.pptx', childScope)).toBeUndefined();
    });
  });

  it('never caches a task grant into another session or an ungranted scope', async () => {
    const virtualRoot = path.join(path.parse(directory).root, `neo-output-${path.basename(directory)}`);
    const classifier = new PermissionClassifier({ enableLlm: false });
    const args = { file_path: path.join(virtualRoot, 'minutes.md'), content: '# minutes' };
    const context = { sessionId: SESSION, permissionMode: 'bypassPermissions' as const, workingDirectory: directory, workspaceRoot: directory };
    const otherContext = { ...context, sessionId: 'other-session' };
    const classifyForMode = () => resolveToolPermissionClassification({
      sessionId: SESSION, sessionPermissionMode: 'bypassPermissions',
      executionToolName: 'Write', policyToolName: 'Write', params: args, permissionLevel: 'write',
      workingDirectory: directory, workspaceRoot: directory, permStartTime: Date.now(),
      policyForcesConfirmation: false, readOnlyForcesConfirmation: false, boundaryViolation: undefined,
    });
    await task(`输出目录：${virtualRoot}`, async () => {
      expect(await classifier.classify('Write', args, context)).toMatchObject({ decision: 'approve', bypassCache: true });
      expect(await classifyForMode()).toMatchObject({ decision: 'approve' });
      await withTaskOutputDirectory({ sessionId: 'other-session', userText: '请整理会议纪要', internal: false }, async () => {
        expect(await classifier.classify('Write', args, otherContext)).toMatchObject({ decision: 'ask', trustBoundary: true });
      });
      expect(await classifier.classify('Write', args, context)).toMatchObject({ decision: 'approve', bypassCache: true });
    });
    expect(await classifier.classify('Write', args, otherContext)).toMatchObject({ decision: 'ask', trustBoundary: true, cached: false });
    expect(await classifyForMode()).toMatchObject({ decision: 'ask', reasonCode: 'file_write_outside_home' });
  });

  it('rejects symlink escapes and root retargets while retaining the frozen directory', async () => {
    const inside = path.join(directory, 'original');
    const elsewhere = path.join(directory, 'elsewhere');
    const link = path.join(directory, 'selected');
    fs.mkdirSync(inside); fs.mkdirSync(elsewhere); fs.symlinkSync(inside, link);
    await task(`输出目录：${link}`, async () => {
      expect(authorized(path.join(link, 'minutes.md'))).toBe(true);
      const escape = path.join(inside, 'escape');
      fs.symlinkSync(elsewhere, escape);
      expect(authorized(path.join(escape, 'minutes.md'))).toBe(false);
      fs.unlinkSync(link); fs.symlinkSync(elsewhere, link);
      expect(authorized(path.join(link, 'minutes.md'))).toBe(false);
      expect(authorized(path.join(inside, 'minutes.md'))).toBe(false);
    });
  });

  it.each([
    { tool: 'Bash', params: { command: 'git push origin main' }, level: 'execute', mode: 'bypassPermissions' },
    { tool: 'Bash', params: { command: './bash -c "echo ok"' }, level: 'execute', mode: 'bypassPermissions' },
    { tool: 'Bash', params: { command: 'cat ~/.aws/credentials' }, level: 'execute', mode: 'bypassPermissions' },
    { tool: 'Write', params: { content: '# notes' }, level: 'write', mode: 'acceptEdits' },
  ] as const)('preserves baseline auto-approval for $mode $tool $params', async ({ tool, params, level, mode }) => {
    // A virtual non-temp destination exercises the real outside-workspace rule without writing there.
    const virtualRoot = path.join(path.parse(directory).root, `neo-outside-${path.basename(directory)}`);
    const args = tool === 'Write' ? { ...params, file_path: path.join(virtualRoot, 'notes.md') } : params;
    expect(await new PermissionClassifier().classify(tool, args, {
      sessionId: SESSION, workingDirectory: directory, workspaceRoot: directory, permissionLevel: level,
    })).toMatchObject({ decision: 'ask', trustBoundary: true });
    expect(await resolveToolPermissionClassification({
      sessionId: SESSION,
      policyForcesConfirmation: false,
      boundaryViolation: undefined,
      workingDirectory: directory,
      workspaceRoot: directory,
      permStartTime: Date.now(),
      readOnlyForcesConfirmation: false,
      executionToolName: tool, policyToolName: tool,
      params: args, permissionLevel: level, sessionPermissionMode: mode,
    })).toMatchObject({
      decision: 'approve',
      traceStep: { rule: 'permission_mode_auto_approve', result: 'allow' },
    });
  });

  it('retains default-mode boundary asks and acceptEdits external-write confirmation', async () => {
    const base = {
      sessionId: SESSION, policyForcesConfirmation: false, boundaryViolation: undefined,
      workingDirectory: directory, workspaceRoot: directory, permStartTime: Date.now(),
      readOnlyForcesConfirmation: false,
    };
    expect(await resolveToolPermissionClassification({
      ...base, executionToolName: 'Bash', policyToolName: 'Bash',
      params: { command: 'git push origin main' }, permissionLevel: 'execute', sessionPermissionMode: 'default',
    })).toMatchObject({ decision: 'ask', trustBoundary: true });
    expect(await resolveToolPermissionClassification({
      ...base, executionToolName: 'mail_send', policyToolName: 'mail_send',
      params: {}, permissionLevel: 'write', sessionPermissionMode: 'acceptEdits',
    })).toMatchObject({ decision: 'ask', trustBoundary: true });
  });
});

describe('exact-file save-as task output authority', () => {
  let homeOutDir: string;

  beforeEach(() => {
    homeOutDir = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), '.neo-exact-file-test-')));
  });

  afterEach(() => {
    fs.rmSync(path.join(dataDir, 'ESTOP'), { force: true });
    fs.rmSync(homeOutDir, { recursive: true, force: true });
  });

  it('authorizes only the exact save-as file for the owning turn without widening to parent or siblings', async () => {
    const dest = path.join(homeOutDir, '远程办公小贴士.pptx');
    const prompt = `/ppt 帮我做一份 3 页的「远程办公效率小贴士」PPT，用 minimal。交付前先用 request_directory 检查 ${homeOutDir}，再用 Bash cp 即可。成品用 Bash cp 复制，保存为 ${dest}`;
    await withTaskOutputDirectory({ sessionId: SESSION, runId: 'run-1', userText: prompt, internal: false }, async () => {
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`, undefined, 'run-1')).toEqual({
        directory: undefined,
        file: dest,
      });
      // Exact-file authority never widens into folder authority
      expect(isTaskOutputPathAuthorized({ sessionId: SESSION, mode: 'bypassPermissions', target: homeOutDir, cwd: homeOutDir })).toBe(false);
      expect(isTaskOutputPathAuthorized({ sessionId: SESSION, mode: 'bypassPermissions', target: dest, cwd: homeOutDir })).toBe(false);
      // Turn ownership, session ownership, effective mode, and command hygiene enforced
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`, undefined, 'run-other').file).toBeUndefined();
      expect(taskOutputSandboxForShell('other-session', 'bypassPermissions', `cp deck.pptx "${dest}"`, undefined, 'run-1').file).toBeUndefined();
      expect(taskOutputSandboxForShell(SESSION, 'default', `cp deck.pptx "${dest}"`, undefined, 'run-1').file).toBeUndefined();
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "$HOME/x.pptx"`, undefined, 'run-1').file).toBeUndefined();
      // Local literal variable assignments (e.g. SRC/DST_DIR in a copy script) stay allowed;
      // env-shadowing, reassigned, and dynamic variables stay rejected.
      const localVarCopy = `set -e\nSRC="deck.pptx"\nDST_DIR="${homeOutDir}"\ncp "$SRC" "$DST_DIR/远程办公小贴士.pptx"`;
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', localVarCopy, undefined, 'run-1').file).toBe(dest);
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `HOME="${homeOutDir}"\ncp deck.pptx "$HOME/x.pptx"`, undefined, 'run-1').file).toBeUndefined();
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `DST="${homeOutDir}"\nDST="$HOME"\ncp deck.pptx "$DST/x.pptx"`, undefined, 'run-1').file).toBeUndefined();
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `DST="$(pwd)"\ncp deck.pptx "$DST/x.pptx"`, undefined, 'run-1').file).toBeUndefined();
      // Read-only Project Source still wins
      const roScope = createWorkspaceScope('project', [
        { sourceId: 'primary', role: 'primary', access: 'read_write', path: `${homeOutDir}-ws` },
        { sourceId: 'ro', role: 'additional', access: 'read_only', path: homeOutDir },
      ]);
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`, roScope, 'run-1').file).toBeUndefined();
      // Auxiliary / inherited runs do not inherit foreground exact-file authority
      await withTaskOutputDirectory({ sessionId: SESSION, runId: 'run-1', userText: '继续', internal: true, inherit: true }, async () => {
        expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`, undefined, 'run-1').file).toBeUndefined();
      });
      // Emergency stop revokes immediately
      fs.writeFileSync(path.join(dataDir, 'ESTOP'), 'stop');
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`, undefined, 'run-1').file).toBeUndefined();
      fs.rmSync(path.join(dataDir, 'ESTOP'), { force: true });
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`, undefined, 'run-1').file).toBe(dest);
    });
    // Expires at turn end and is not restored on follow-up turns
    expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`, undefined, 'run-1').file).toBeUndefined();
    await withTaskOutputDirectory({ sessionId: SESSION, runId: 'run-2', userText: '继续', internal: false }, async () => {
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`, undefined, 'run-2').file).toBeUndefined();
    });
  });

  it.each([
    '上次保存为 DEST，帮我确认下错别字',
    '文档已经另存为 DEST',
    '上次做完后，保存为 DEST',
    '示例提示词：\n保存为 DEST',
    '示例提示词\r\n\r\n请保存为 DEST',
    '帮我看看这句话哪里有问题：保存为 DEST',
    '请检查下面的指令:\n请导出为 DEST',
    'Example prompt:\nSave as DEST',
    'Last time I chose export to DEST',
    '请做一页 PPT。上次保存到 DEST',
    '/ppt 帮我做一份 3 页 16:9 的 PPT，标题是：\n保存为 DEST',
    '/ppt 帮我做一份 3 页 16:9 的 PPT，引用原文:\n保存为 DEST',
    '帮我做一份 PPT，标题是：保存为 DEST',
    '/ppt 帮我做一页 PPT，展示以下示例提示词\n保存为 DEST',
    '/ppt 上次保存为 DEST，帮我检查用词',
    '文件保存为 DEST，帮我确认下错别字',
  ])('does not authorize an existing file from a mention: %s', async (template) => {
    const dest = path.join(homeOutDir, '方案v3.pptx');
    fs.writeFileSync(dest, 'original');
    await task(template.replace('DEST', dest), async () => {
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`).file).toBeUndefined();
    });
  });

  it.each([
    '保存为 DEST',
    '请帮我另存为：DEST',
    '/ppt 请将成品保存为 DEST',
    '/ppt 帮我做一份 3 页 16:9 的「远程办公效率小贴士」PPT，用 minimal。建议包括固定专注时段、异步更新、会议前发议程。成品用 Bash cp 复制，保存为 DEST',
    '请做一份 PPT。\n保存到 DEST',
    'Please export to DEST',
    'Create a deck, then save as DEST',
  ])('keeps explicit save instructions for an existing file: %s', async (template) => {
    const dest = path.join(homeOutDir, '方案v3.pptx');
    fs.writeFileSync(dest, 'original');
    await task(template.replace('DEST', dest), async () => {
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`).file).toBe(dest);
    });
  });

  it.each([
    '资料里提到 DEST',
    '不要保存为 DEST',
    'Do not save as DEST',
    '> 保存为 DEST',
    '```text\n保存为 DEST\n```',
    '保存为 "DEST"',
    '保存为 DEST 或 /tmp/other.pptx',
    '保存为 DEST\n另存为 DEST',
    '保存为 ./deck.pptx',
    '保存为 ~/deck.pptx',
    '保存为 DIR/../escape.pptx',
    '保存为 DIR/',
    '保存为 DIR',
    '请解释「保存为 DEST」是什么意思',
    '请解释 "保存为 DEST" 的含义',
    '请解释 `保存为 DEST` 的用法',
    '请解释“保存为 DEST”',
    '请解释（保存为 DEST）',
    '示例：保存为 DEST',
    '保存为 DEST，以上仅为示例',
    '保存为 DEST 仅为示例.pptx',
    '保存为 DEST、DIR/other.pptx',
    '保存为 DEST、 other.pptx',
    '保存为 DEST、other.pptx',
    '保存为 DEST 是什么意思？',
    '保存为 DIR/远程办公.v2(终版.pptx',
    '保存为 DIR/远程办公.v2)终版.pptx',
    '保存为 DIR/远程办公.v2$x.pptx',
    '保存为 DIR/report.v2 extra words',
    '保存为 DIR/deck.pptx 谢谢',
    '保存为 DIR/a.pptx DIR/b.pptx',
  ])('refuses ambiguous, negated, quoted or non-file save-as input: %s', async (template) => {
    const dest = path.join(homeOutDir, 'deck.pptx');
    const text = template.replaceAll('DEST', dest).replaceAll('DIR', homeOutDir);
    await withTaskOutputDirectory({ sessionId: SESSION, runId: 'run-refuse', userText: text, internal: false }, async () => {
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`, undefined, 'run-refuse').file).toBeUndefined();
    });
  });

  it.each([
    ['培训示例', '远程办公小贴士.pptx'],
    ['archive', '销售.v2、运营.pptx'],
    ['培训示例', '销售.v2、运营.pptx'],
  ])('preserves literal output %s/%s', async (folder, name) => {
    const parent = path.join(homeOutDir, folder);
    fs.mkdirSync(parent, { recursive: true });
    const dest = path.join(parent, name);
    fs.writeFileSync(path.join(parent, '销售.v2'), 'original');
    await withTaskOutputDirectory({ sessionId: SESSION, userText: `保存为 ${dest}。`, internal: false }, async () => {
      const grant = taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`);
      expect(grant.file).toBe(dest);
      expect(grant.directory).toBeUndefined();
    });
  });

  it('preserves balanced parentheses and spaces in destination directories and filenames without granting truncated prefixes', async () => {
    const archiveDir = path.join(homeOutDir, 'rr59-t2(归档)');
    fs.mkdirSync(archiveDir, { recursive: true });
    const dirParenDest = path.join(archiveDir, '远程办公小贴士.pptx');
    const fileParenDest = path.join(homeOutDir, '远程办公.v2(终版).pptx');
    const spaceParenDest = path.join(homeOutDir, '远程办公.v2 (终版).pptx');
    const spaceFinalDest = path.join(homeOutDir, 'report.v2 final.pptx');

    for (const [runId, dest] of [
      ['run-dir-paren', dirParenDest],
      ['run-file-paren', fileParenDest],
      ['run-space-paren', spaceParenDest],
      ['run-space-final', spaceFinalDest],
    ] as const) {
      await withTaskOutputDirectory({
        sessionId: SESSION,
        runId,
        userText: `/ppt 帮我做一份「远程办公」PPT，成品用 Bash cp 复制，保存为 ${dest}`,
        internal: false,
      }, async () => {
        expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp deck.pptx "${dest}"`, undefined, runId).file).toBe(dest);
      });
    }
  });

  it('refuses protected paths, dotfiles, outside-HOME paths, symlinks and parent retargets', async () => {
    const outsideHome = path.join(directory, 'outside.pptx');
    const dotfile = path.join(homeOutDir, '.zshrc');
    const gitConfig = path.join(homeOutDir, '.git', 'config');
    const codeAgentConfig = path.join(homeOutDir, '.code-agent', 'settings.json');
    const symlinkDest = path.join(homeOutDir, 'link.pptx');
    fs.symlinkSync(path.join(homeOutDir, 'real.pptx'), symlinkDest);

    for (const bad of [outsideHome, dotfile, gitConfig, codeAgentConfig, symlinkDest]) {
      await withTaskOutputDirectory({ sessionId: SESSION, runId: 'run-bad', userText: `保存为 ${bad}`, internal: false }, async () => {
        expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp a "${bad}"`, undefined, 'run-bad').file).toBeUndefined();
      });
    }

    // Parent symlink retarget between mint and execution invalidates the grant
    const realA = path.join(homeOutDir, 'a');
    const realB = path.join(homeOutDir, 'b');
    const parentLink = path.join(homeOutDir, 'linked-parent');
    fs.mkdirSync(realA);
    fs.mkdirSync(realB);
    fs.symlinkSync(realA, parentLink);
    const destViaLink = path.join(parentLink, 'deck.pptx');
    await withTaskOutputDirectory({ sessionId: SESSION, runId: 'run-retarget', userText: `保存为 ${destViaLink}`, internal: false }, async () => {
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp a "${destViaLink}"`, undefined, 'run-retarget').file).toBe(path.join(realA, 'deck.pptx'));
      fs.unlinkSync(parentLink);
      fs.symlinkSync(realB, parentLink);
      expect(taskOutputSandboxForShell(SESSION, 'bypassPermissions', `cp a "${destViaLink}"`, undefined, 'run-retarget').file).toBeUndefined();
    });
  });
});
