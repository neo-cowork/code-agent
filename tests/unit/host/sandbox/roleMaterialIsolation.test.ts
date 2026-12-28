// ============================================================================
// 角色资料在 OS 沙箱里的遮挡（两种后端，任何宿主都执行）
//
// 从生产入口 wrapCommandForSandbox 生成真实的 bwrap 参数和 seatbelt profile，只替换
// 平台判断与可用性探测。内核是否照参数拒绝读取，由 tests/integration/sandbox 验证。
// ============================================================================

import * as fs from 'fs';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getBubblewrap } from '../../../../src/host/sandbox/bubblewrap';
import { resetSandboxManager, wrapCommandForSandbox } from '../../../../src/host/sandbox/manager';
import { getSeatbelt } from '../../../../src/host/sandbox/seatbelt';
import { collectRoleMaterialProtection } from '../../../../src/host/security/slotDataDirGuard';
import { getRoleDir } from '../../../../src/host/services/roleAssets/roleAssetPaths';
import { addRoleMaterial, deleteRoleMaterial } from '../../../../src/host/services/roleAssets/roleMaterials';
import { memoryReadModule } from '../../../../src/host/tools/modules/lightMemory/memoryRead';
import { createRoleMaterialFixture } from '../../../integration/sandbox/roleMaterialFixture';

const host = vi.hoisted(() => ({ platform: 'linux', home: '' }));

vi.mock('os', async () => {
  const actual = await vi.importActual<typeof import('os')>('os');
  return { ...actual, platform: () => host.platform, homedir: () => host.home || actual.homedir() };
});

// sandbox-exec 只存在于 macOS，这里只跳过 profile 的语法预检。
vi.mock('child_process', async () => {
  const actual = await vi.importActual<typeof import('child_process')>('child_process');
  return { ...actual, execFileSync: vi.fn(() => Buffer.from('')) };
});

const fileEntry = (target: string) => `file ${target}`;
const directoryEntry = (target: string) => `directory ${target}`;

describe.each([
  { platform: 'linux', denial: /--ro-bind \S+\/code-agent-bwrap-sensitive-deny\/\S+ (?<file>\S+)|--tmpfs (?<directory>\S+)/g },
  { platform: 'darwin', denial: /\(deny file-read\* \((?:literal "(?<file>[^"]+)"|subpath "(?<directory>[^"]+)")\)\)/g },
])('role materials in the $platform sandbox', ({ platform, denial }) => {
  let root: string;
  let workspace: string;

  beforeEach(async () => {
    const { tmpdir } = await vi.importActual<typeof import('os')>('os');
    root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'role-material-sandbox-')));
    workspace = path.join(root, 'workspace');
    fs.mkdirSync(workspace);
    Object.assign(host, { platform, home: root });
    vi.stubEnv('CODE_AGENT_HOME', root);
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(root, 'data'));
    vi.spyOn(getBubblewrap(), 'checkAvailability').mockReturnValue({ available: true });
    vi.spyOn(getSeatbelt(), 'checkAvailability').mockReturnValue({ available: true });
    resetSandboxManager();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetSandboxManager();
    host.home = '';
    fs.rmSync(root, { recursive: true, force: true });
  });

  function wrap(configDir?: string): string {
    const { directories, files } = collectRoleMaterialProtection(configDir);
    const { command, cleanup } = wrapCommandForSandbox('true', {
      workingDirectory: workspace, deniedReadFiles: files, deniedReadRoots: directories,
    });
    cleanup();
    return command;
  }

  function deniedReads(command: string): string[] {
    return [...command.matchAll(denial)].map(({ groups }) =>
      groups?.file ? fileEntry(groups.file) : directoryEntry(groups?.directory ?? '')).sort();
  }

  async function readAs(agentRole: string, id: string) {
    const handler = await memoryReadModule.createHandler();
    return handler.execute(
      { scope: 'materials', filename: id },
      {
        sessionId: 'role-material-sandbox', workingDir: workspace, abortSignal: new AbortController().signal, emit: vi.fn(),
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        subagent: { agentRole },
      },
      async () => ({ allow: true }),
    );
  }

  it('denies each private entry by its real kind even inside the writable workspace', () => {
    const before = deniedReads(wrap());
    const config = path.join(workspace, 'role-data');
    const { note, index, folder } = createRoleMaterialFixture(config);
    const command = wrap(config);
    const expected = [
      fileEntry(note), fileEntry(index), directoryEntry(folder),
      ...['intact', 'damaged'].map((role) => directoryEntry(path.join(config, 'roles', role, 'materials'))),
    ];
    // Names that are missing or lead elsewhere are left out, so they cannot fail the whole command.
    expect(deniedReads(command)).toEqual([...before, ...expected].sort());

    // Both backends apply rules in order, so a denial only holds after the access it narrows.
    const access = command.indexOf(platform === 'linux' ? `--bind ${workspace} ${workspace}` : '(allow default)');
    expect(access).toBeGreaterThanOrEqual(0);
    const positions = [...command.matchAll(denial)]
      .filter(([rule]) => rule.includes(config)).map((match) => match.index);
    expect(positions).toHaveLength(expected.length);
    expect(Math.min(...positions)).toBeGreaterThan(access);
  });

  it('denies every role store, keeps the owner reading, and lifts the denial after deletion', async () => {
    const before = deniedReads(wrap());
    const note = await addRoleMaterial('owner', { kind: 'text', title: 'Dock', content: 'The dock is Cedar-731.' });
    const file = await addRoleMaterial('owner', {
      kind: 'file', title: 'plan.md', base64: Buffer.from('Pack 413 cartons.').toString('base64'),
    });
    const other = await addRoleMaterial('reader', { kind: 'link', title: 'Portal', content: 'https://example.org/orchid-89' });
    const memories = path.join(getRoleDir('owner'), 'memories');
    fs.writeFileSync(path.join(memories, 'preference.md'), 'An ordinary memory.');
    const store = (roleId: string, id: string) => [
      directoryEntry(path.join(getRoleDir(roleId), 'materials')),
      fileEntry(path.join(getRoleDir(roleId), 'MEMORY.md')),
      fileEntry(path.join(getRoleDir(roleId), 'memories', `material-${id}.md`)),
    ];

    // The exact list also proves that ordinary memories and the role folder stay readable.
    expect(deniedReads(wrap())).toEqual([...before, ...store('owner', note.id), ...store('reader', other.id)].sort());
    expect(await readAs('owner', note.id)).toMatchObject({ ok: true, output: expect.stringContaining('Cedar-731') });
    expect(await readAs('owner', file.id)).toMatchObject({ ok: true, output: expect.stringContaining('413 cartons') });
    for (const id of [note.id, file.id]) expect(await readAs('reader', id)).toMatchObject({ ok: false });
    expect(await readAs('owner', other.id)).toMatchObject({ ok: false });
    expect(await readAs('reader', other.id)).toMatchObject({ ok: true, output: expect.stringContaining('orchid-89') });

    for (const id of [note.id, file.id]) expect(await deleteRoleMaterial('owner', id)).toBe(true);
    expect(deniedReads(wrap())).toEqual([...before, ...store('reader', other.id)].sort());
    for (const id of [note.id, file.id]) expect(await readAs('owner', id)).toMatchObject({ ok: false });
    expect(await deleteRoleMaterial('reader', other.id)).toBe(true);
    expect(deniedReads(wrap())).toEqual(before);
  });
});
