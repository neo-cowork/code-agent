import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');
const policy = readFileSync(join(root, 'REVIEW.md'), 'utf8');
const instructions = policy.split('## 三遍怎么过')[0];
const output = policy.split('## 输出格式')[1];

describe('4(a) REVIEW.md', () => {
  it('uses ship hits first and reserves Node for prompts without that section', () => {
    expect(instructions).toContain('# 预计算的清单命中（ship 用 origin/main 的可信匹配器算好，审查器不要再跑匹配脚本）');
    expect(instructions).toContain('有这一节就直接用它，不再运行匹配脚本');
    expect(instructions).toContain('仅当提示中没有这一节时，才运行 `node scripts/review/checklist-match.mjs --base origin/main`');
    expect(instructions).toMatch(/Node 不可用.*unconfirmed.*说明原因.*不能写 `verified`/);
  });

  it('match-failed is not zero hits and produces no checks', () => {
    const failure = instructions.split('\n').find(line => line.includes('match-failed'));
    expect(failure).toMatch(/不能当作零命中.*照常做三遍审查.*不写 `checks`.*不得声称自己跑过脚本/);
  });

  it('omits checks for zero hits and counts only incremental rules in delta', () => {
    expect(instructions).toMatch(/零命中示例.*明确为 0.*省略 `checks`/);
    expect(instructions).toMatch(/delta.*只核本轮增量.*只写 RC-09.*RC-03 不计为新检查/);
  });

  it('requires per-rule evidence and both RC-09 locations', () => {
    expect(output).toContain('可选数组 `checks`');
    expect(output).toMatch(/`rule`.*规则 ID.*`file`.*path:line.*`evidence`.*实际比较/);
    expect(output).toMatch(/`result`.*`verified`.*`issue`.*`important`.*`nits`.*`unconfirmed`.*缺什么/);
    expect(output).toMatch(/RC-09 还要写 `mock` 和 `real`.*各为 `path:line`.*核对结果/);
    expect(output).toContain('旧评论不得补记为新 `checks`');
  });

  it('preserves the original JSON examples and consequence', () => {
    const example = JSON.parse(output.split('\n').find(line => line.startsWith('{"important":'))!);
    expect(Object.keys(example)).toEqual(['important', 'nits', 'pre_existing']);
    expect(example.important[0]).toHaveProperty('consequence');
    expect(output).toContain('{"important":[],"nits":[],"pre_existing":[]}');
  });
});

function replay(name: string, added: string) {
  const dir = mkdtempSync(join(tmpdir(), 'review-policy-'));
  try {
    const file = `tests/renderer/components/${name}.test.tsx`;
    const diff = join(dir, 'change.diff');
    writeFileSync(diff, [
      `diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`,
      '@@ -0,0 +1 @@', `+${added}`, '',
    ].join('\n'));
    const stdout = execFileSync(process.execPath, [
      'scripts/review/checklist-match.mjs', '--diff', diff, '--json',
    ], { cwd: root, encoding: 'utf8' });
    return { file, hits: JSON.parse(stdout).hits };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('4(b) offline --diff', () => {
  it.each([
    [5127, 'permissionToggle.defaultScopeCopy', "vi.mock('../../../src/renderer/services/ipcService', () => {"],
    [5129, 'newSessionWelcomeProjectLabel', "vi.mock('../../../src/renderer/services/projectClient', () => ({ getProjectDetail: vi.fn() }));"],
    [5146, 'generalSettings.permissionRules', "vi.mock('../../../src/renderer/utils/platform', () => ({ isWebMode }));"],
  ] as const)('#%i RC-09 hit', (_, name, added) => {
    const { hits, file } = replay(name, added);
    expect(hits).toContainEqual(expect.objectContaining({
      id: 'RC-09', matches: [expect.objectContaining({ file })],
    }));
  });

  it('control without mock: zero hits', () => {
    expect(replay('generalSettings.permissionRules', 'const enabled = true;').hits).toEqual([]);
  });
});
