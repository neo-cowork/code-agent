import { existsSync, readFileSync, realpathSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { CONFIG_DIR_NEW } from '../../../src/shared/constants/configDir';

// configPaths imports named exports from 'os', the guard uses the default export.
vi.mock('os', async (original) => {
  const actual = await original<typeof import('os')>();
  return { ...actual, homedir: () => os.homedir() };
});

const confirmMemory = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/memory/directiveMemoryConfirmation', async (original) => ({
  ...await original<typeof import('../../../src/host/memory/directiveMemoryConfirmation')>(),
  requestDirectiveMemoryConfirmation: confirmMemory,
}));
vi.mock('../../../src/host/platform/windowBridge', async (original) => ({
  ...await original<typeof import('../../../src/host/platform/windowBridge')>(),
  hasInteractiveUi: () => true,
}));
vi.mock('../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: async () => null,
}));

const tools = ['Write', 'Edit', 'Bash'] as const;
function args(tool: typeof tools[number], file: string) {
  if (tool === 'Bash') return { command: `printf entry >> "${file}"` };
  if (tool === 'Edit') return { file_path: file, edits: [{ old_text: 'old', new_text: 'entry' }] };
  return { file_path: file, content: 'entry' };
}

describe('ToolExecutor memory slot isolation', () => {
  let root: string;
  let passwdHome: string;
  let current: string;
  let foreign: string;
  const requestPermission = vi.fn(async () => false);

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'memory-slot-'));
    passwdHome = path.join(root, 'passwd');
    const home = path.join(root, 'run');
    current = path.join(home, CONFIG_DIR_NEW, 'memory');
    foreign = path.join(passwdHome, CONFIG_DIR_NEW, 'memory', 'x.md');
    mkdirSync(current, { recursive: true });
    mkdirSync(path.dirname(foreign), { recursive: true });
    vi.spyOn(os, 'userInfo').mockReturnValue({ ...os.userInfo(), homedir: passwdHome });
    vi.stubEnv('HOME', home);
    vi.stubEnv('CODE_AGENT_HOME', home);
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.dirname(current));
    vi.stubEnv('CODE_AGENT_ALLOW_CROSS_SLOT_READ', undefined);
    vi.stubEnv('CODE_AGENT_CROSS_SLOT_READ_ALLOWLIST', undefined);
    requestPermission.mockClear();
    confirmMemory.mockReset().mockResolvedValue({
      confirmed: false, requestId: 'memory-card', respondedAt: Date.now(), timedOut: false,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  function executor(permissionModeOverride: 'default' | 'bypassPermissions') {
    const instance = new ToolExecutor({ workingDirectory: root, requestPermission, permissionModeOverride });
    instance.setAuditEnabled(false);
    return instance;
  }

  describe.each(['default', 'bypassPermissions'] as const)('%s', (mode) => {
    for (const name of ['x.md', 'INDEX.md']) {
      it.each(tools)(`5a %s requests memory card for ${name}`, async (tool) => {
        const file = path.join(current, name);
        const result = await executor(mode).execute(tool, args(tool, file), {});
        expect(result.metadata?.code).toBe('DIRECTIVE_MEMORY_CONFIRMATION_REQUIRED');
        expect(confirmMemory).toHaveBeenCalledTimes(1);
        expect(existsSync(file)).toBe(false);
      });

      it(`5a relative Bash requests memory card for memory/${name} from the data directory`, async () => {
        const result = await executor(mode).execute('Bash', {
          working_directory: path.dirname(current),
          command: `printf entry >> memory/${name}`,
        }, {});

        expect(confirmMemory).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({
          success: false,
          metadata: {
            code: 'DIRECTIVE_MEMORY_CONFIRMATION_REQUIRED',
            targets: [path.join(realpathSync(current), name)],
          },
        });
        expect(existsSync(path.join(current, name))).toBe(false);
        expect(existsSync(path.join(root, 'memory', name))).toBe(false);
      });
    }

    it.each(tools)('5b %s denies hidden passwd memory before approval', async (tool) => {
      const result = await executor(mode).execute(tool, args(tool, foreign), {});
      expect(result).toMatchObject({ success: false, metadata: { code: 'FOREIGN_SLOT_DATA_DIR' } });
      expect(result.error).toContain('MemoryWrite');
      expect(requestPermission).not.toHaveBeenCalled();
      expect(confirmMemory).not.toHaveBeenCalled();
      expect(existsSync(foreign)).toBe(false);
    });

    it.each(tools)('5c %s requests memory card without overrides', async (tool) => {
      for (const key of ['HOME', 'CODE_AGENT_HOME', 'CODE_AGENT_DATA_DIR']) vi.stubEnv(key, undefined);
      vi.spyOn(os, 'homedir').mockReturnValue(passwdHome);
      const result = await executor(mode).execute(tool, args(tool, foreign), {});
      expect(result.metadata?.code).toBe('DIRECTIVE_MEMORY_CONFIRMATION_REQUIRED');
      expect(confirmMemory).toHaveBeenCalledTimes(1);
      expect(existsSync(foreign)).toBe(false);
    });
  });

  it.each([
    { scenario: 'between memory folders', session: 'memory', cwd: 'child', target: 'notes.md', cards: 1 },
    { scenario: 'outside memory', session: 'memory', cwd: 'temp', target: 'notes.md', cards: 0 },
    { scenario: 'from project', session: 'project', cwd: 'home', target: `${CONFIG_DIR_NEW}/memory/notes.md`, cards: 1 },
  ] as const)('dispatches relative Bash writes $scenario', async ({ session, cwd, target, cards }) => {
    const sessionDir = session === 'memory' ? current : root;
    const directories = { child: 'child', temp: root, home: path.join(root, 'run') };
    const workingDirectory = directories[cwd];
    const file = path.resolve(sessionDir, workingDirectory, target);
    mkdirSync(path.dirname(file), { recursive: true });
    const instance = new ToolExecutor({
      workingDirectory: sessionDir,
      requestPermission: async () => true,
      permissionModeOverride: 'default',
    });
    instance.setAuditEnabled(false);
    confirmMemory.mockResolvedValueOnce({
      confirmed: true, requestId: 'memory-card', respondedAt: Date.now(), timedOut: false,
    });

    const result = await instance.execute('Bash', {
      working_directory: workingDirectory,
      command: `printf entry >> ${target}`,
    }, {});

    expect(confirmMemory).toHaveBeenCalledTimes(cards);
    expect(result.success, result.error).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('entry');
    expect(existsSync(path.resolve(sessionDir, target))).toBe(false);
  });

  it('anchors relative Bash writes at the command working directory', async () => {
    const result = await executor('bypassPermissions').execute('Bash', {
      working_directory: passwdHome,
      command: `printf entry >> ${CONFIG_DIR_NEW}/memory/x.md`,
    }, {});
    expect(result.metadata?.code).toBe('FOREIGN_SLOT_DATA_DIR');
    expect(result.error).toContain('MemoryWrite');
    expect(existsSync(foreign)).toBe(false);
  });

  it('keeps the read hint for hidden passwd memory', async () => {
    const result = await executor('default').execute('Read', { file_path: foreign }, {});
    expect(result.error).toContain('MemoryRead');
    expect(result.error).not.toContain('MemoryWrite');
  });

  it.each(tools)('%s cannot use a diagnostic read grant to write memory', async (tool) => {
    vi.stubEnv('CODE_AGENT_ALLOW_CROSS_SLOT_READ', '1');
    const result = await executor('default').execute(tool, args(tool, foreign), {});
    expect(result.metadata?.code).toBe('FOREIGN_SLOT_DATA_DIR');
  });
});
