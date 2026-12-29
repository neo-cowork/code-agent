import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { JSONReport } from '@playwright/test/reporter';
import { describe, expect, it } from 'vitest';

const e2e = 'tests/e2e';
const panel = 'roles-tab-panel.spec.ts';
const history = 'roles-tab-skill-history.spec.ts';
const proactivity = 'roles-tab-proactivity.spec.ts';
const proposal = 'roles-tab-wake-proposal.spec.ts';
const files = [panel, history, proactivity, proposal];
const wake = {
  file: proposal,
  title: 'accepting a wake proposal opens a new role session with an editable draft',
  tags: ['@role-wake'],
};

function discover(config: string, specs: string[] = []) {
  const cli = createRequire(import.meta.url).resolve('@playwright/test/cli');
  const output = execFileSync(process.execPath, [
    cli, 'test', '--config', join(e2e, config), ...specs.map(file => join(e2e, file)),
    '--list', '--reporter=json',
  ], { encoding: 'utf8', timeout: 20_000, stdio: 'pipe' });
  const report: JSONReport = JSON.parse(output);
  expect(report.errors).toEqual([]);
  // Playwright's JSON reporter omits the leading @ from each tag.
  return report.suites.flatMap(suite => suite.specs.map(({ file, title, tags }) => ({
    file, title, tags: tags.map(tag => `@${tag}`),
  })));
}

describe('roles tab scenario split', () => {
  it('keeps the shared helper, scenario timeouts and screenshot paths', () => {
    expect(existsSync(join(e2e, 'roles-tab.spec.ts'))).toBe(false);
    expect(existsSync(join(e2e, 'rolesTabHelpers.ts'))).toBe(true);
    const sources = files.map(file => {
      const source = readFileSync(join(e2e, file), 'utf8');
      expect(source, file).toContain('test.setTimeout(60_000)');
      if (file === proposal) expect(source).toContain("{ tag: '@role-wake' }");
      return source;
    }).join('\n');
    for (const path of [
      'screenshots/roles-tab-list.png',
      'screenshots/roles-tab-detail.png',
      'screenshots/roles-tab-standing-boundary.png',
      'screenshots/roles-tab-proactivity.png',
    ]) {
      expect(sources).toContain(`page.screenshot({ path: '${path}'`);
    }
  });

  it('discovers the five original tests in their scenario files', () => {
    const tests = discover('playwright.e2e.config.ts', files);
    expect(tests).toHaveLength(5);
    expect(tests).toEqual(expect.arrayContaining([
      { file: panel, title: '专家面板渲染预设角色卡片', tags: [] },
      { file: panel, title: '角色详情：记录 tab 的 主动性 / 记忆 / 履历 + 个性化 tab 的角色定义', tags: [] },
      { file: history, title: 'role skill history shows the line diff and restores the saved version', tags: [] },
      { file: proactivity, title: '主动性开关：开启每日简报 → 立即生效并持久化', tags: [] },
      wake,
    ]));
  });

  it('discovers only the tagged proposal and confirmation flow in the wake suite', () => {
    const tests = discover('playwright.wake-role.config.ts');
    expect(tests).toHaveLength(2);
    expect(tests).toContainEqual(wake);
    expect(tests).toContainEqual(expect.objectContaining({
      file: 'role-wake-confirmation.flow.ts', tags: ['@role-wake'],
    }));
  });
});
