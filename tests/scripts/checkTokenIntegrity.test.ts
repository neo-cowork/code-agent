import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(__dirname, '../../scripts/check-token-integrity.mjs');
let root: string | undefined;

/** 脚本按自身位置推仓根，拷到临时目录即可对着最小夹具跑。 */
function runWithClass(className: string) {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'token-integrity-'));
  const write = (rel: string, text: string) => {
    const file = path.join(root!, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  write('scripts/check-token-integrity.mjs', fs.readFileSync(SCRIPT, 'utf8'));
  write('tailwind.config.js', "export default { colors: { 'surface-subtle': 'var(--surface-subtle)' } };");
  write('src/renderer/styles/global.css', ':root { --x: 1px; }');
  write('src/renderer/styles/themes/dark.css', ':root { --surface-subtle: #111; }');
  write('src/renderer/Card.tsx', `export const c = "${className}";`);
  return spawnSync(process.execPath, [path.join(root, 'scripts/check-token-integrity.mjs')], { encoding: 'utf8' });
}

afterEach(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true });
  root = undefined;
});

describe('check-token-integrity 表面色类名', () => {
  it('已注册的类名通过', () => {
    expect(runWithClass('p-3 bg-surface-subtle').status).toBe(0);
  });

  it('没注册的类名报错并指出位置', () => {
    const result = runWithClass('p-3 bg-surface-primary');
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('src/renderer/Card.tsx:1  surface-primary');
  });
});
