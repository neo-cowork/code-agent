// ============================================================================
// request_directory (native ToolModule) Tests
//
// 核心验证点：授权前工具真的碰不到目标目录——只有 canUseTool 放行之后才会调用
// setFolderTrust/updateProject 做实际授权；deny/未过审批一律不落地任何 grant。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type {
  ToolContext,
  CanUseToolFn,
  Logger,
} from '../../../../../src/host/protocol/tools';
import type { WorkspaceScope } from '../../../../../src/shared/contract/project';
import { canonicalizeWorkspacePath } from '../../../../../src/host/runtime/workspaceScope';

await vi.hoisted(async () => {
  const nodeFs = await import('node:fs');
  const nodeOs = await import('node:os');
  const nodePathMod = await import('node:path');
  process.env.CODE_AGENT_DATA_DIR = nodeFs.mkdtempSync(nodePathMod.join(nodeOs.tmpdir(), 'req-dir-data-'));
});

const getProjectDetailMock = vi.fn();
const updateProjectMock = vi.fn();
const setFolderTrustMock = vi.fn();

vi.mock('../../../../../src/host/services/project/projectService', () => ({
  getProjectService: () => ({
    getProjectDetail: getProjectDetailMock,
    updateProject: updateProjectMock,
  }),
}));

vi.mock('../../../../../src/host/security/folderTrustService', () => ({
  setFolderTrust: (...args: unknown[]) => setFolderTrustMock(...args),
}));

import { getPermissionModeManager, resetPermissionModeManager } from '../../../../../src/host/permissions/modes';
import { withTaskOutputDirectory } from '../../../../../src/host/permissions/taskOutputDirectory';
import { getUserConfigDir } from '../../../../../src/host/config/configPaths';
import { requestDirectoryModule } from '../../../../../src/host/tools/modules/file/requestDirectory';

function makeLogger(): Logger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ctrl = new AbortController();
  return {
    sessionId: 'test-session',
    workingDir: process.cwd(),
    abortSignal: ctrl.signal,
    logger: makeLogger(),
    emit: () => void 0,
    ...overrides,
  } as unknown as ToolContext;
}

const allowAll: CanUseToolFn = async () => ({ allow: true });
const denyAll: CanUseToolFn = async () => ({ allow: false, reason: 'user denied' });

async function run(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn = allowAll,
) {
  const handler = await requestDirectoryModule.createHandler();
  return handler.execute(args, ctx, canUseTool);
}

// NO_PROJECT 指引的契约（Rework r1）：说清是哪个文件夹、发生了什么（没加进对话、没授予访问权、
// 没问过用户）、为什么（对话没有项目文件夹）；「怎么继续」只给真跑验证过的那一条（直接读写，写入
// 照常确认），并要求写进汇报——后台任务的汇报是主会话唯一看得到的东西。做不做得下去不替任务定
// （用户点名的方法算不算任务要求由派单方定）。工具看不到用户在哪种客户端上，其余指路一律明令
// 不许编：设置页、换对话、许诺重试。
function expectRefusalGuidance(error: string, folder: string) {
  expect(error).toContain(folder);
  expect(error).toMatch(/was not added to this conversation/);
  expect(error).toMatch(/no folder access was granted/);
  expect(error).toMatch(/no project folder/);
  expect(error).toMatch(/The user was not asked about this folder/);
  expect(error).toMatch(/Do not call request_directory for this folder again in this conversation/);
  expect(error).toMatch(/that this folder could not be added to the conversation and why/);
  expect(error).toMatch(/the files in that folder can still be read and written directly/);
  expect(error).toMatch(/with writing going through the usual write confirmation/);
  expect(error).toMatch(/Do not say that the user declined anything/);
  expect(error).toMatch(/Do not send the user to settings to grant folder access/);
  expect(error).toMatch(/do not link to settings pages/);
  expect(error).toMatch(/do not suggest doing this task in another conversation/);
  expect(error).toMatch(/do not promise that asking again in this conversation will work/);
  expect(error).not.toMatch(/neo:\/\//);
  // 不替任务定做不做下去：那条会顶掉派单方的「用户点名的方法算任务要求」规则。
  expect(error).not.toMatch(/[Ff]inish the task/);
}

let primaryDir: string;
let outsideDir: string;
let scope: WorkspaceScope;

beforeEach(() => {
  getProjectDetailMock.mockReset();
  updateProjectMock.mockReset();
  setFolderTrustMock.mockReset();

  primaryDir = canonicalizeWorkspacePath(mkdtempSync(path.join(tmpdir(), 'req-dir-primary-')));
  outsideDir = canonicalizeWorkspacePath(mkdtempSync(path.join(tmpdir(), 'req-dir-outside-')));
  scope = {
    projectId: 'proj_test',
    primaryRoot: primaryDir,
    roots: [{ sourceId: 'src_primary', path: primaryDir, role: 'primary', access: 'read_write' }],
    version: 'v1',
  };
});

afterEach(() => {
  rmSync(primaryDir, { recursive: true, force: true });
  rmSync(outsideDir, { recursive: true, force: true });
});

describe('requestDirectoryModule (native)', () => {
  describe('schema', () => {
    it('has correct metadata', () => {
      expect(requestDirectoryModule.schema.name).toBe('request_directory');
      expect(requestDirectoryModule.schema.permissionLevel).toBe('write');
      expect(requestDirectoryModule.schema.requiresPermission).toBe(false);
      expect(requestDirectoryModule.schema.readOnly).toBe(false);
      expect(requestDirectoryModule.schema.inputSchema.required).toEqual(['path', 'reason']);
    });

    // 工具说明是调用它的模型经 ToolSearch 加载时读到的：无项目文件夹的对话不会出审批卡，原文只写
    // 「用户在审批箱里批准/拒绝」，读起来像必出卡。说明里先讲清事实，免得模型替用户预告一张不会出现的卡。
    it('description states that no card appears without a project folder', () => {
      const description = String(requestDirectoryModule.schema.description);
      expect(description).toContain('cannot add another folder: there the call returns NO_PROJECT and the user is not asked, so no approval card appears');
      expect(description).toContain('Its files can still be read directly, and writing them goes through the usual write confirmation');
      expect(description).toContain('Do not say that an approval card for this request is waiting or has appeared unless the task reports it');
    });
  });

  describe('validation & pre-checks', () => {
    it('rejects missing path', async () => {
      const result = await run({ reason: 'need it' }, makeCtx({ workspaceScope: scope }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects missing reason', async () => {
      const result = await run({ path: outsideDir }, makeCtx({ workspaceScope: scope }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('rejects a directory that does not exist, without asking permission', async () => {
      const askSpy = vi.fn(allowAll);
      const result = await run(
        { path: path.join(outsideDir, 'does-not-exist'), reason: 'x' },
        makeCtx({ workspaceScope: scope }),
        askSpy,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('NOT_FOUND');
      expect(askSpy).not.toHaveBeenCalled();
    });

    it('rejects a path that is a file, not a directory', async () => {
      const filePath = path.join(outsideDir, 'file.txt');
      writeFileSync(filePath, 'x');
      const result = await run({ path: filePath, reason: 'x' }, makeCtx({ workspaceScope: scope }));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('INVALID_ARGS');
    });

    it('short-circuits without asking permission when the directory is already in scope', async () => {
      const askSpy = vi.fn(allowAll);
      const result = await run({ path: primaryDir, reason: 'x' }, makeCtx({ workspaceScope: scope }), askSpy);
      expect(result.ok).toBe(true);
      expect(askSpy).not.toHaveBeenCalled();
      expect(setFolderTrustMock).not.toHaveBeenCalled();
      expect(updateProjectMock).not.toHaveBeenCalled();
    });

    it('errors with NO_PROJECT when session has no workspaceScope, without asking permission', async () => {
      const logger = makeLogger();
      const askSpy = vi.fn(allowAll);
      const result = await run(
        { path: outsideDir, reason: 'x' },
        makeCtx({ workspaceScope: undefined, logger }),
        askSpy,
      );
      expect(result.ok).toBe(false);
      expect(askSpy).not.toHaveBeenCalled();
      if (!result.ok) {
        expect(result.code).toBe('NO_PROJECT');
        expectRefusalGuidance(result.error, outsideDir);
      }
      expect(logger.warn).toHaveBeenCalledWith('request_directory refused before asking', {
        reason: 'no_scope',
        projectId: undefined,
        path: outsideDir,
      });
    });

    it('refuses legacy-background-authority scope with NO_PROJECT before asking permission', async () => {
      const legacyScope: WorkspaceScope = { ...scope, projectId: 'legacy-background-authority' };
      const logger = makeLogger();
      const askSpy = vi.fn(allowAll);
      const result = await run(
        { path: outsideDir, reason: 'need desktop' },
        makeCtx({ workspaceScope: legacyScope, logger }),
        askSpy,
      );
      expect(result.ok).toBe(false);
      expect(askSpy).not.toHaveBeenCalled();
      expect(getProjectDetailMock).not.toHaveBeenCalled();
      expect(setFolderTrustMock).not.toHaveBeenCalled();
      expect(updateProjectMock).not.toHaveBeenCalled();
      if (!result.ok) {
        expect(result.code).toBe('NO_PROJECT');
        expectRefusalGuidance(result.error, outsideDir);
        expect(result.error).not.toContain('legacy-background-authority');
      }
      expect(logger.warn).toHaveBeenCalledWith('request_directory refused before asking', {
        reason: 'legacy_scope',
        projectId: 'legacy-background-authority',
        path: outsideDir,
      });
    });
  });

  describe('permission gate — this is the actual root-admission chokepoint', () => {
    it('honors the emergency stop before requesting or writing a real project grant', async () => {
      getProjectDetailMock.mockReturnValue({
        project: { id: 'proj_test', name: 'Test', description: null, sourceRevision: 0 },
        sources: [],
      });
      updateProjectMock.mockResolvedValue({ project: { sourceRevision: 1 } });
      const askSpy = vi.fn(allowAll);
      const sentinel = path.join(getUserConfigDir(), 'ESTOP');
      writeFileSync(sentinel, '', { flag: 'wx' });
      try {
        const result = await run({ path: outsideDir, reason: 'need it' }, makeCtx({ workspaceScope: scope }), askSpy);
        expect(result).toMatchObject({ ok: false, code: 'ESTOP' });
        expect(askSpy).not.toHaveBeenCalled();
        expect(setFolderTrustMock).not.toHaveBeenCalled();
        expect(updateProjectMock).not.toHaveBeenCalled();
      } finally {
        rmSync(sentinel);
      }
    });

    it('denied: does NOT grant access (no folder-trust write, no Project Source update)', async () => {
      getProjectDetailMock.mockReturnValue({
        project: { id: 'proj_test', name: 'Test', description: null, sourceRevision: 0 },
        sources: [],
      });
      const denySpy = vi.fn(denyAll);
      const result = await run({ path: outsideDir, reason: 'need it' }, makeCtx({ workspaceScope: scope }), denySpy);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe('PERMISSION_DENIED');
      expect(denySpy).toHaveBeenCalledTimes(1);
      expect(setFolderTrustMock).not.toHaveBeenCalled();
      expect(updateProjectMock).not.toHaveBeenCalled();
    });

    it('approved: grants access via setFolderTrust + updateProject with the requested access level', async () => {
      getProjectDetailMock.mockReturnValue({
        project: { id: 'proj_test', name: 'Test', description: null, sourceRevision: 3 },
        sources: [
          { id: 'src_primary', path: primaryDir, canonicalPath: primaryDir, role: 'primary', access: 'read_write', trustState: 'trusted' },
        ],
      });
      updateProjectMock.mockResolvedValue({ project: { sourceRevision: 4 } });
      const askSpy = vi.fn(allowAll);

      const result = await run(
        { path: outsideDir, reason: 'need to read sibling config', access: 'read_write' },
        makeCtx({ workspaceScope: scope }),
        askSpy,
      );

      expect(result.ok).toBe(true);
      if (result.ok) expect(result.output).toContain(outsideDir);
      expect(askSpy).toHaveBeenCalledTimes(1);
      expect(askSpy).toHaveBeenCalledWith(
        'request_directory',
        { path: outsideDir, reason: 'need to read sibling config', access: 'read_write' },
        'need to read sibling config',
        expect.objectContaining({
          type: 'directory_access',
          details: expect.objectContaining({ path: outsideDir, requestedAccess: 'read_write' }),
        }),
      );
      expect(setFolderTrustMock).toHaveBeenCalledWith(outsideDir, 'trusted', 'request_directory');
      expect(updateProjectMock).toHaveBeenCalledTimes(1);
      const [input] = updateProjectMock.mock.calls[0];
      expect(input.projectId).toBe('proj_test');
      expect(input.revision).toBe(3);
      expect(input.sources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: outsideDir, role: 'additional', access: 'read_write', trustState: 'trusted' }),
        ]),
      );
    });

    it('defaults to read_only access when not specified', async () => {
      getProjectDetailMock.mockReturnValue({
        project: { id: 'proj_test', name: 'Test', description: null, sourceRevision: 0 },
        sources: [],
      });
      updateProjectMock.mockResolvedValue({ project: { sourceRevision: 1 } });

      await run({ path: outsideDir, reason: 'x' }, makeCtx({ workspaceScope: scope }), allowAll);

      const [input] = updateProjectMock.mock.calls[0];
      expect(input.sources).toEqual(
        expect.arrayContaining([expect.objectContaining({ path: outsideDir, access: 'read_only' })]),
      );
    });

    it('Project not found: refuses with NO_PROJECT before asking permission', async () => {
      getProjectDetailMock.mockReturnValue(undefined);
      const logger = makeLogger();
      const askSpy = vi.fn(allowAll);
      const result = await run({ path: outsideDir, reason: 'x' }, makeCtx({ workspaceScope: scope, logger }), askSpy);
      expect(result.ok).toBe(false);
      expect(askSpy).not.toHaveBeenCalled();
      expect(setFolderTrustMock).not.toHaveBeenCalled();
      expect(updateProjectMock).not.toHaveBeenCalled();
      if (!result.ok) {
        expect(result.code).toBe('NO_PROJECT');
        expectRefusalGuidance(result.error, outsideDir);
        expect(result.error).not.toContain('proj_test');
      }
      expect(logger.warn).toHaveBeenCalledWith('request_directory refused before asking', {
        reason: 'project_missing',
        projectId: 'proj_test',
        path: outsideDir,
      });
    });

    it('approved but Project disappears while card waits: post-approval re-check returns NO_PROJECT', async () => {
      getProjectDetailMock
        .mockReturnValueOnce({
          project: { id: 'proj_test', name: 'Test', description: null, sourceRevision: 1 },
          sources: [],
        })
        .mockReturnValueOnce(undefined);
      const logger = makeLogger();
      const askSpy = vi.fn(allowAll);
      const result = await run({ path: outsideDir, reason: 'x' }, makeCtx({ workspaceScope: scope, logger }), askSpy);
      expect(askSpy).toHaveBeenCalledTimes(1);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('NO_PROJECT');
        // 用户确实点了允许：指引要先让模型承认收到批准，再说没加成，同样不指路、不许诺重试。
        expect(result.error).toMatch(new RegExp(`The user approved access to ${outsideDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
        expect(result.error).toMatch(/the folder was not added and no access was granted/);
        expect(result.error).toMatch(/although the approval was received/);
        expect(result.error).toMatch(/Do not say that the user declined anything/);
        expect(result.error).toMatch(/Say that the files in that folder can still be read and written directly/);
        expect(result.error).toMatch(/Do not send the user to settings to grant folder access/);
        expect(result.error).toMatch(/do not link to settings pages/);
        expect(result.error).toMatch(/do not suggest doing this task in another conversation/);
        expect(result.error).toMatch(/do not promise that asking again in this conversation will work/);
      }
      expect(updateProjectMock).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith('request_directory refused after approval', {
        projectId: 'proj_test',
        path: outsideDir,
      });
    });

    it('approved but updateProject rejects (revision race): surfaces a clean error', async () => {
      getProjectDetailMock.mockReturnValue({
        project: { id: 'proj_test', name: 'Test', description: null, sourceRevision: 3 },
        sources: [],
      });
      updateProjectMock.mockRejectedValue(new Error('Project Sources changed; expected revision 3.'));
      const result = await run({ path: outsideDir, reason: 'x' }, makeCtx({ workspaceScope: scope }), allowAll);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('GRANT_FAILED');
        expect(result.error).toContain('expected revision 3');
      }
    });
  });
});

// 完全访问 + 走开：交接出去的后台/辅助执行继承任务输出目录，对已授权目录 request_directory
// 不能再停车等「需要授权」，否则走开的用户永远收不到成品。
describe('request_directory inside the task output directory lease', () => {
  const SESSION = 'req-dir-bypass-session';
  const asked = vi.fn(async () => ({ allow: true }) as const);

  beforeEach(() => {
    asked.mockClear();
    resetPermissionModeManager();
    getPermissionModeManager().setSessionMode(SESSION, 'bypassPermissions', true, 'user-ui');
  });
  afterEach(() => resetPermissionModeManager());

  const lease = <T,>(dir: string, fn: () => Promise<T>, inherit = false) => withTaskOutputDirectory({
    sessionId: SESSION, internal: false, inherit, userText: `做两份成品，成品都存到同一目录：${dir}`,
  }, fn);

  it('bypass session: the granted directory resolves without asking anyone', async () => {
    const result = await lease(outsideDir, () => run(
      { path: outsideDir, reason: '写成品', access: 'read_write' }, makeCtx({ sessionId: SESSION, workspaceScope: scope }), asked));
    expect(result.ok).toBe(true);
    expect(asked).not.toHaveBeenCalled();
    expect(updateProjectMock).not.toHaveBeenCalled();
  });

  it('auxiliary run inheriting the lease resolves without asking too', async () => {
    const result = await lease(outsideDir, () => lease(outsideDir, () => run(
      { path: outsideDir, reason: '写成品', access: 'read_write' }, makeCtx({ sessionId: SESSION, workspaceScope: scope }), asked), true));
    expect(result.ok).toBe(true);
    expect(asked).not.toHaveBeenCalled();
  });

  it('a different directory, an expired lease and a non-bypass session still ask', async () => {
    const other = canonicalizeWorkspacePath(mkdtempSync(path.join(tmpdir(), 'req-dir-other-')));
    getProjectDetailMock.mockReturnValue({ project: { name: 'p', sourceRevision: 0 }, sources: [] });
    updateProjectMock.mockResolvedValue(true);
    try {
      await lease(outsideDir, () => run({ path: other, reason: 'x' }, makeCtx({ sessionId: SESSION, workspaceScope: scope }), asked));
      expect(asked).toHaveBeenCalledTimes(1);
      await run({ path: outsideDir, reason: 'x', access: 'read_write' }, makeCtx({ sessionId: SESSION, workspaceScope: scope }), asked);
      expect(asked).toHaveBeenCalledTimes(2);
      getPermissionModeManager().setSessionMode(SESSION, 'default', false, 'user-ui');
      await lease(outsideDir, () => run({ path: outsideDir, reason: 'x', access: 'read_write' }, makeCtx({ sessionId: SESSION, workspaceScope: scope }), asked));
      expect(asked).toHaveBeenCalledTimes(3);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('exact-file save-as authority never widens request_directory on its parent folder and hides legacy-background-authority from the model', async () => {
    const homeOut = realpathSync(mkdtempSync(path.join(homedir(), '.neo-reqdir-fileonly-')));
    const dest = path.join(homeOut, '远程办公小贴士.pptx');
    const legacyScope: WorkspaceScope = {
      projectId: 'legacy-background-authority',
      primaryRoot: primaryDir,
      roots: [{ sourceId: 'src_primary', path: primaryDir, role: 'primary', access: 'read_write' }],
      version: 'v1',
    };
    const logger = makeLogger();
    try {
      await withTaskOutputDirectory({
        sessionId: SESSION,
        runId: 'run-file-only',
        internal: false,
        userText: `/ppt 帮我做一份 PPT，保存为 ${dest}`,
      }, async () => {
        // Synthetic legacy-background-authority scope -> NO_PROJECT without leaking internal ID
        const legacyResult = await run(
          { path: homeOut, reason: '检查交付目录', access: 'read_write' },
          makeCtx({ sessionId: SESSION, workspaceScope: legacyScope, logger }),
          asked,
        );
        expect(legacyResult.ok).toBe(false);
        expect(asked).not.toHaveBeenCalled();
        expect(setFolderTrustMock).not.toHaveBeenCalled();
        expect(updateProjectMock).not.toHaveBeenCalled();
        if (!legacyResult.ok) {
          expect(legacyResult.code).toBe('NO_PROJECT');
          expectRefusalGuidance(legacyResult.error, homeOut);
          expect(legacyResult.error).not.toContain('legacy-background-authority');
          expect(legacyResult.error).not.toContain('legacy_scope');
        }
        expect(logger.warn).toHaveBeenCalledWith('request_directory refused before asking', {
          reason: 'legacy_scope',
          projectId: 'legacy-background-authority',
          path: homeOut,
        });

        // Project-backed scope -> still asks; file-only grant does not auto-authorize folder
        getProjectDetailMock.mockReturnValue({ project: { id: 'proj_test', name: 'p', sourceRevision: 0 }, sources: [] });
        const deniedResult = await run(
          { path: homeOut, reason: '检查交付目录', access: 'read_write' },
          makeCtx({ sessionId: SESSION, workspaceScope: scope }),
          denyAll,
        );
        expect(deniedResult.ok).toBe(false);
        expect(setFolderTrustMock).not.toHaveBeenCalled();
        expect(updateProjectMock).not.toHaveBeenCalled();
      });
    } finally {
      rmSync(homeOut, { recursive: true, force: true });
    }
  });
});
