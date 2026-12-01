import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

// CANONICAL_HOME_DIR 在分类器模块求值时取 os.homedir()。vi.hoisted 先于 import，
// 回调里不能用顶层 import，所以目录在动态 import 分类器之前建好再写入 state。
// 家目录不能放在系统临时目录：分类器对临时目录有单独的自动放行。
const homeState = vi.hoisted(() => ({ home: '' }));

vi.mock('os', async () => {
  const actual = await vi.importActual<typeof import('os')>('os');
  const homedir = () => homeState.home || actual.homedir();
  return { ...actual, homedir, default: { ...actual, homedir } };
});

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

const homeBase = path.join(process.cwd(), '.tilde-classify-homes');
fs.mkdirSync(homeBase, { recursive: true });
homeState.home = fs.realpathSync(fs.mkdtempSync(path.join(homeBase, 'home-')));
const fakeHome = homeState.home;

const { classifyPermission, getPermissionClassifier } = await import('../../../src/host/tools/permissionClassifier');

const taskFolder = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'tilde-classify-task-')));

afterAll(() => {
  fs.rmSync(homeBase, { recursive: true, force: true });
  fs.rmSync(taskFolder, { recursive: true, force: true });
});

describe('tilde write paths are never an in-project auto-approve', () => {
  const contexts = {
    project: { workingDirectory: taskFolder, workspaceRoot: taskFolder, permissionLevel: 'write' as const },
    home: { workingDirectory: fakeHome, workspaceRoot: fakeHome, permissionLevel: 'write' as const },
  };

  beforeEach(() => {
    getPermissionClassifier().clearCache();
  });

  async function classifyFresh(
    toolName: string,
    filePath: string,
    context: { workingDirectory: string; workspaceRoot: string; permissionLevel: 'write' },
  ) {
    getPermissionClassifier().clearCache();
    return classifyPermission(toolName, { file_path: filePath, content: 'note' }, context);
  }

  it.each(['Write', 'write_file', 'Append', 'append_file'] as const)(
    '%s asks for ~/.zshrc, ~/x.txt, and ~ under a project folder and under the home folder',
    async (toolName) => {
      for (const [label, context] of Object.entries(contexts)) {
        for (const filePath of ['~/.zshrc', '~/x.txt', '~'] as const) {
          const result = await classifyFresh(toolName, filePath, context);
          const where = `${toolName} ${filePath} @ ${label}`;
          expect(result.decision, where).not.toBe('approve');
          expect(result.reason, where).not.toBe('写入项目目录内');
          expect(result.reason, where).not.toContain(`${taskFolder}/~`);
          const asksForProtectedPath = result.reason.includes('protected write path');
          const asksForOutsideProject = result.reason.includes('写入项目目录外');
          expect(asksForProtectedPath || asksForOutsideProject, where).toBe(true);
          if (filePath === '~/.zshrc') {
            expect(result.decision, where).toBe('ask');
            expect(result.reason, where).toContain(path.join(fakeHome, '.zshrc'));
          }
          if (filePath === '~/x.txt') {
            expect(result.reason, where).toContain('写入项目目录外');
            expect(result.reason, where).toContain(path.join(fakeHome, 'x.txt'));
          }
          if (filePath === '~') {
            expect(result.reason, where).toContain('写入项目目录外');
            expect(result.reason, where).toContain(fakeHome);
            expect(result.reason, where).not.toContain(`${fakeHome}/`);
          }
        }
      }
    },
  );

  it('does not reuse an in-project approval for ~ or a protected-path decision for ~/x.txt', async () => {
    const classifier = getPermissionClassifier();
    classifier.clearCache();
    const inside = await classifyPermission(
      'Write',
      { file_path: 'notes.txt', content: 'in project' },
      contexts.project,
    );
    expect(inside.decision).toBe('approve');
    expect(inside.reason).toBe('写入项目目录内');

    const homeItself = await classifyPermission('Write', { file_path: '~', content: 'home' }, contexts.project);
    expect(homeItself.decision).toBe('ask');
    expect(homeItself.reason).toContain('写入项目目录外');
    expect(homeItself.reason).toContain(fakeHome);
    expect(homeItself.cached).not.toBe(true);

    const shellRc = await classifyPermission('Write', { file_path: '~/.zshrc', content: 'rc' }, contexts.project);
    expect(shellRc.decision).toBe('ask');
    expect(shellRc.reason).toContain(path.join(fakeHome, '.zshrc'));
    expect(shellRc.cached).not.toBe(true);

    const homeFile = await classifyPermission('Write', { file_path: '~/x.txt', content: 'x' }, contexts.project);
    expect(homeFile.decision).toBe('ask');
    expect(homeFile.reason).toContain('写入项目目录外');
    expect(homeFile.reason).toContain(path.join(fakeHome, 'x.txt'));
    expect(homeFile.cached).not.toBe(true);
  });

  it('Edit ~/x.txt still resolves as a literal directory inside the task folder', async () => {
    const classifier = getPermissionClassifier();
    const edit = await classifier.classify(
      'Edit',
      { file_path: '~/x.txt', old_string: 'a', new_string: 'b' },
      contexts.project,
    );
    expect(edit.decision).toBe('approve');
    expect(edit.reason).toBe('写入项目目录内');
    expect(edit.reason).not.toContain(fakeHome);

    const alias = await classifyPermission('edit_file', { file_path: '~/x.txt' }, contexts.project);
    expect(alias.decision).toBe('approve');
    expect(alias.reason).toBe('写入项目目录内');
    expect(alias.reason).not.toContain(fakeHome);
  });
});
