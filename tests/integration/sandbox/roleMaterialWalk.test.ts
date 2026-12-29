// ============================================================================
// 从数据目录上级开始的递归命令（真实 seatbelt，经生产 Bash 入口）
//
// 任一专家有资料后，find ~ 这类命令仍要照常列出用户自己的文件，同时看不到任何专家的文件夹。
// 只在 macOS 上跑：Linux 沙箱本来就不挂载用户的主目录，两种后端的遮挡参数由 bash.test.ts 核对。
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getSandboxManager } from '@host/sandbox';
import { addRoleMaterial, deleteRoleMaterial, listRoleMaterials } from '@host/services/roleAssets/roleMaterials';
import { bashModule } from '@host/tools/modules/shell/bash';
import type { ToolContext } from '@host/protocol/tools';

const sandboxReady = process.platform === 'darwin' && getSandboxManager().isAvailable();

(sandboxReady ? describe : describe.skip)('a recursive command above the data directory', () => {
  let home: string;
  let workingDir: string;
  let material: string;

  const run = async (command: string) => {
    const handler = await bashModule.createHandler();
    const askUser = vi.fn(async () => ({ allow: true as const }));
    const result = await handler.execute({ command }, {
      sessionId: 'walk', workingDir, abortSignal: new AbortController().signal, emit: vi.fn(),
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, subagent: { agentRole: 'quay' },
    } as unknown as ToolContext, askUser);
    return { sandboxed: result.meta?.sandboxed, text: result.ok ? result.output : result.error, asked: askUser.mock.calls.length };
  };

  beforeAll(async () => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'role-walk-')));
    workingDir = path.join(home, 'work');
    vi.stubEnv('OS_SANDBOX_ENABLED', 'true');
    vi.stubEnv('CODE_AGENT_DATA_DIR', path.join(home, 'app-data'));
    fs.mkdirSync(path.join(home, 'documents'), { recursive: true });
    fs.mkdirSync(workingDir);
    fs.writeFileSync(path.join(home, 'documents', 'invoice.pdf'), 'public-invoice');
    material = (await addRoleMaterial('harbor', { kind: 'text', title: 'Dock', content: 'The dock is Cedar-731.' })).id;
    await addRoleMaterial('harbor', { kind: 'file', title: 'plan.pdf', base64: Buffer.from('%PDF Cedar-731').toString('base64') });
    fs.writeFileSync(path.join(home, 'app-data', 'roles', 'harbor', 'wake-ledger.jsonl'), '{"reason":"Cedar-731 is closed"}\n');
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('finds the files of the user and nothing of an expert', async () => {
    const commands = [
      `find "${home}" -name "*.pdf"`, `find "${home}" -type f`, `nice -n 5 find "${home}" -type f`, `ls -R "${home}"`,
      `grep -rn -e public-invoice -e Cedar "${home}"`, `cd "${home}" && grep -rn -e public-invoice -e Cedar .`,
      `find "${home}" -type f | sort`, `time find "${home}" -type f`, `if true; then find "${home}" -type f; fi`,
    ];
    for (const command of commands) {
      const { sandboxed, text, asked } = await run(command);
      expect(sandboxed, command).toBe(true);
      expect(text, command).toContain('invoice.pdf');
      expect(text, command).not.toMatch(/Cedar|harbor|materials|material-|wake-ledger/);
      expect(text, command).not.toContain(material);
      // The hidden folder is no reason to ask the user for more access, neither by the app nor by the model.
      expect(asked, command).toBe(1);
      expect(text, command).toContain("Experts' private folders were left out of this command.");
      expect(text, command).not.toMatch(/not permitted|沙盒/);
    }
    expect((await run(`du -sk "${home}"`)).text).toMatch(new RegExp(`^\\d+\\s+${home}$`, 'm'));
    // A refusal that has nothing to do with experts keeps its own explanation.
    const keys = path.join(home, 'app-data', 'secure-storage.json');
    fs.writeFileSync(keys, '{}');
    const other = (await run(`find "${home}" -name "*.pdf"; cat "${keys}"`)).text;
    expect(other).toContain('secure-storage.json: Operation not permitted');
    expect(other).toContain('沙盒拒绝');
  });

  it('still refuses to walk the data directory itself, until the last material is deleted', async () => {
    const command = `find "${path.join(home, 'app-data')}" -type f`;
    expect((await run(command)).text).toBe('This location is unavailable.');
    for (const { id } of await listRoleMaterials('harbor')) await deleteRoleMaterial('harbor', id);
    expect((await run(command)).text).toContain('app-data');
    // The notes of a wake may repeat a deleted material, so they stay closed.
    expect((await run(`grep -rn Cedar "${home}"`)).text).not.toContain('Cedar-731 is closed');
  });
});
