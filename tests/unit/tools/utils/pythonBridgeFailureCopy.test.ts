import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { executePythonScript } from '../../../../src/host/tools/utils/pythonBridge';

const config = vi.hoisted(() => ({ root: '', locale: 'en', python: 'python3' }));
vi.mock('../../../../src/host/platform', () => ({ app: { getAppPath: () => config.root } }));
vi.mock('../../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => config.locale }));
vi.mock('../../../../src/host/tools/modules/shell/managedPythonEnv', () => ({
  applyManagedPython(env: Record<string, string>) {
    env.NEO_PYTHON = config.python;
    return null;
  },
}));

beforeAll(() => {
  config.root = mkdtempSync(join(tmpdir(), 'neo-bridge-'));
  mkdirSync(join(config.root, 'scripts'));
});
afterAll(() => rmSync(config.root, { recursive: true, force: true }));

const copy = {
  timeout: {
    zh: '这一步用时过长，已停止。请先看看文件有没有变化，再重试。',
    en: 'This step took too long and was stopped. Check whether the file changed before trying again.',
  },
  missing: {
    zh: 'Neo 缺少处理这类文件的组件。请重新安装 Neo 后再试。',
    en: 'Neo is missing a component it needs for this file. Reinstall Neo and try again.',
  },
  failure: {
    zh: '处理文件的组件出错了，这一步没有完成。请重试，仍不行就重启 Neo。',
    en: 'The component that handles this file ran into a problem, so this step did not finish. Try again, or restart Neo if it keeps happening.',
  },
};

const cases = [
  ['timeout', 'import time; time.sleep(10)', /did not finish within 0\.1s and was stopped/, 'timeout'],
  ['missing', '', /script not found/, 'missing'],
  ['exit', 'import sys; sys.stderr.write("busy"); sys.exit(7)', /code 7: busy/, 'failure'],
  ['json', 'print("broken")', /invalid JSON: broken/, 'failure'],
  ['shape', 'print("{}")', /boolean success field: \{\}/, 'failure'],
  ['spawn', 'pass', /spawn .*ENOENT/, 'failure'],
] as const;

describe.each(['zh', 'en'] as const)('executePythonScript %s', (language) => {
  it.each(cases)('resolves %s with cause and guidance', async (name, source, cause, reason) => {
    const file = name + '.py';
    config.locale = language;
    config.python = name === 'spawn' ? join(config.root, 'absent-python') : 'python3';
    if (source) writeFileSync(join(config.root, 'scripts', file), source);
    const result = await executePythonScript(file, [], name === 'timeout' ? 100 : undefined);
    expect(result.success).toBe(false);
    expect(result.code).toBeUndefined();
    expect(result.error).toContain(file);
    expect(result.error).not.toMatch(/\p{Script=Han}/u);
    expect(result.error).toMatch(cause);
    expect(result.userMessage).toBe(copy[reason][language]);
  });
});

it('keeps unrelated script failures diagnostic only', async () => {
  config.python = 'python3';
  writeFileSync(join(config.root, 'scripts', 'other.py'), 'print(\'{"success":false,"error":"busy"}\')');
  expect(await executePythonScript('other.py', [])).toEqual({ success: false, error: 'busy' });
});
