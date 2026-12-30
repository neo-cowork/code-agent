import { describe, expect, it, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { withScheduledPromptClock } from '../../../src/host/prompts/promptClock';
import { formatTodayAnchor } from '../../../src/shared/todayAnchor';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync } from 'child_process';
import {
  injectWorkingDirectoryContext,
  buildGitStatusBlock,
  resetGitContextCache,
  resetEnvironmentBlockCache,
  CONTEXT_CACHE_MAX_ENTRIES,
  __getContextCacheSizesForTest,
} from '../../../src/host/agent/messageHandling/contextBuilder';

describe('injectWorkingDirectoryContext', () => {
  it('clarifies that cwd is not the boundary for machine-level local tasks', () => {
    const prompt = injectWorkingDirectoryContext('BASE', process.cwd(), true);

    expect(prompt).toContain('Working Directory Boundary');
    expect(prompt).toContain('not as the full boundary of the user');
    expect(prompt).toContain('local disk, caches, downloads');
    expect(prompt).toContain('continue from the already established task scope');
    expect(prompt).toContain('unless the user actually wrote it');
  });
});

// ============================================================================
// GAP-010 × 前缀稳定：git 分支 / 最近 commit / dirty 状态是轮内易变信息，
// 从 env block（system 稳定前缀）移到 buildGitStatusBlock（动态尾巴）。
// env block 只保留会话内稳定的 "Is directory a git repo" 一行。
// ============================================================================

describe('git status block (GAP-010, dynamic tail)', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-gitctx-'));
  const gitDir = path.join(tmpRoot, 'repo');
  const plainDir = path.join(tmpRoot, 'plain');

  const runInRepo = (cmd: string) => execSync(cmd, { cwd: gitDir, stdio: 'pipe' });

  beforeAll(() => {
    fs.mkdirSync(gitDir, { recursive: true });
    fs.mkdirSync(plainDir, { recursive: true });

    runInRepo('git init -b feature/test-branch');
    runInRepo('git config user.email "test@test.local"');
    runInRepo('git config user.name "Test"');
    fs.writeFileSync(path.join(gitDir, 'a.txt'), 'hello');
    runInRepo('git add a.txt');
    runInRepo('git commit -m "feat: first commit for git context"');
    fs.writeFileSync(path.join(gitDir, 'b.txt'), 'world');
    runInRepo('git add b.txt');
    runInRepo('git commit -m "fix: second commit for git context"');
    // 留一个未提交文件制造 dirty 状态
    fs.writeFileSync(path.join(gitDir, 'dirty.txt'), 'uncommitted');
  });

  afterAll(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('injects branch, recent commits and dirty state for git repos', () => {
    resetGitContextCache();

    const block = buildGitStatusBlock(gitDir);

    expect(block).toContain('<git_status>');
    expect(block).toContain('Current branch: feature/test-branch');
    expect(block).toContain('Recent commits:');
    expect(block).toContain('fix: second commit for git context');
    expect(block).toContain('feat: first commit for git context');
    expect(block).toMatch(/Working tree: dirty \(\d+ file\(s\) changed\)/);
  });

  it('reports clean working tree when there are no uncommitted changes', () => {
    resetGitContextCache();
    fs.rmSync(path.join(gitDir, 'dirty.txt'));

    const block = buildGitStatusBlock(gitDir);

    expect(block).toContain('Working tree: clean');
    expect(block).not.toContain('Working tree: dirty');
  });

  it('keeps git volatile details out of the system env block, repo flag stays', () => {
    resetGitContextCache();
    resetEnvironmentBlockCache();

    const prompt = injectWorkingDirectoryContext('BASE', gitDir, false);

    expect(prompt).toContain('Is directory a git repo: Yes');
    expect(prompt).not.toContain('Current branch:');
    expect(prompt).not.toContain('Recent commits:');
    expect(prompt).not.toContain('Working tree:');
  });

  it('returns empty block for non-git directories, env block keeps the "No" line', () => {
    resetGitContextCache();
    resetEnvironmentBlockCache();

    expect(buildGitStatusBlock(plainDir)).toBe('');
    const prompt = injectWorkingDirectoryContext('BASE', plainDir, false);
    expect(prompt).toContain('Is directory a git repo: No');
    expect(prompt).not.toContain('Current branch:');
    expect(prompt).not.toContain('Recent commits:');
  });

  it('serves git context from cache within the TTL window', () => {
    resetGitContextCache();
    buildGitStatusBlock(gitDir);

    // TTL 窗口内新增 commit，缓存命中时不应反映出来
    fs.writeFileSync(path.join(gitDir, 'c.txt'), 'new');
    runInRepo('git add c.txt');
    runInRepo('git commit -m "feat: commit inside ttl window"');

    const cached = buildGitStatusBlock(gitDir);
    expect(cached).not.toContain('commit inside ttl window');

    // 清缓存后能看到新 commit
    resetGitContextCache();
    const fresh = buildGitStatusBlock(gitDir);
    expect(fresh).toContain('commit inside ttl window');
  });

  it('freezes the env block per working directory (byte-stable prefix)', () => {
    resetGitContextCache();
    resetEnvironmentBlockCache();

    const first = injectWorkingDirectoryContext('BASE', gitDir, false);
    // 目录状态变化（新增未提交文件）不应影响已冻结的 env block
    fs.writeFileSync(path.join(gitDir, 'freeze.txt'), 'x');
    resetGitContextCache();
    const second = injectWorkingDirectoryContext('BASE', gitDir, false);

    expect(second).toBe(first);
  });
});

// ============================================================================
// CUA 协议块：set_value/type_text 后的验证必须基于独立信号，不能只回读
// 同一元素的 AXValue（同通道写+读会假阳性——参照 argus GBK 剪贴板事故：
// 对称的错误转换让内部回读全程通过，而真实终态已损坏）
// ============================================================================

describe('buildComputerUseBlock — 验证信号独立性', () => {
  it('协议要求 set_value/type_text 后用独立信号验证，禁止只回读同元素 AXValue', async () => {
    process.env.CODE_AGENT_ENABLE_CUA = '1';
    try {
      const { buildComputerUseBlock } = await import(
        '../../../src/host/agent/messageHandling/contextBuilder'
      );
      const block = buildComputerUseBlock();
      expect(block).toContain('independent signal');
      expect(block).toContain('AXValue');
    } finally {
      delete process.env.CODE_AGENT_ENABLE_CUA;
    }
  });

  it('foreground runtime mode widens native teaching to Mac-app how-to requests with menu and not-open rules', async () => {
    vi.stubEnv('CODE_AGENT_ENABLE_CUA', '1');
    vi.stubEnv('CODE_AGENT_CUA_STATE_V2', undefined);
    vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');
    try {
      const { buildRuntimeModeBlock, buildComputerUseBlock } = await import(
        '../../../src/host/agent/messageHandling/contextBuilder'
      );
      const fg = buildRuntimeModeBlock(process.cwd(), true);
      expect(fg).toContain('in an app on this Mac');
      expect(fg).toContain('do not answer from memory');
      expect(fg).toContain('click that app window to bring it to the front');
      expect(fg).toContain('delegate_task');
      expect(fg).toContain('General questions (cooking, languages, concepts)');
      expect(fg).toContain('questions about Neo itself');
      expect(fg).toContain('web pages');
      expect(fg).toContain('app is not open');
      for (const block of [fg, buildComputerUseBlock()]) {
        expect(block).toContain('if list_windows shows no window of that app, stop and report');
        expect(block).toContain('Point directly at the control for the requested command itself');
        expect(block).toContain('If that control sits in a menu');
        expect(block).toContain('menu title first');
        expect(block).toContain('frame and window_bounds are both screen coordinates; never add one to the other');
        expect(block).toContain('If the mark was not shown, describe the control in words');
        expect(block).toContain('exact on-screen UI labels verbatim');
        expect(block).toContain('express the returned relative position in the user’s language');
        expect(block).toContain('do not echo English position phrases into non-English replies');
        expect(block).toContain('do not recompute it from frame or window_bounds');
        expect(block).toContain('in both the hand-off and the reply');
        expect(block).toContain('Use the returned location as the only direction in the background result, task summary and final reply');
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

// ============================================================================
// 缓存容量上限：长生命周期进程里 workingDirectory 会变多，三个模块级 Map
// 缓存（gitRepoCache / gitContextCache / environmentBlockCache）若无上限会
// 无界增长。验证：超上限后按插入序驱逐最旧条目，Map size 不超上限，
// 新条目仍可正常读取。
// ============================================================================

describe('context cache capacity cap (avoids unbounded growth)', () => {
  it('caps gitRepoCache/gitContextCache/environmentBlockCache and evicts the oldest entry (FIFO)', () => {
    resetGitContextCache();
    resetEnvironmentBlockCache();

    const dirs = Array.from(
      { length: CONTEXT_CACHE_MAX_ENTRIES },
      (_, i) => `/nonexistent/context-cache-cap-test-dir-${i}`
    );

    for (const dir of dirs) {
      buildGitStatusBlock(dir);
      injectWorkingDirectoryContext('BASE', dir, false);
    }

    const sizesAtCap = __getContextCacheSizesForTest();
    expect(sizesAtCap.gitRepo).toBe(CONTEXT_CACHE_MAX_ENTRIES);
    expect(sizesAtCap.gitContext).toBe(CONTEXT_CACHE_MAX_ENTRIES);
    expect(sizesAtCap.environmentBlock).toBe(CONTEXT_CACHE_MAX_ENTRIES);

    // 再插入一个新目录，应驱逐最旧条目而非无界增长
    const extraDir = '/nonexistent/context-cache-cap-test-dir-extra';
    buildGitStatusBlock(extraDir);
    injectWorkingDirectoryContext('BASE', extraDir, false);

    const sizesAfterEvict = __getContextCacheSizesForTest();
    expect(sizesAfterEvict.gitRepo).toBe(CONTEXT_CACHE_MAX_ENTRIES);
    expect(sizesAfterEvict.gitContext).toBe(CONTEXT_CACHE_MAX_ENTRIES);
    expect(sizesAfterEvict.environmentBlock).toBe(CONTEXT_CACHE_MAX_ENTRIES);

    // 新条目仍可正常读取（非 git 目录 → 空 git 状态块 + env block 里的 "No" 行）
    expect(buildGitStatusBlock(extraDir)).toBe('');
    expect(injectWorkingDirectoryContext('BASE', extraDir, false)).toContain(
      'Is directory a git repo: No'
    );
  });
});

describe('env local date agrees with the system today anchor', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    resetEnvironmentBlockCache();
  });

  it.each([
    ['Asia/Shanghai', '2026-12-15T15:59:00Z', '2026-12-15T16:01:00Z'],
    ['America/Los_Angeles', '2026-12-16T07:59:00Z', '2026-12-16T08:01:00Z'],
  ])('rolls over at local midnight in %s', (zone, before, after) => {
    vi.stubEnv('TZ', zone);
    vi.useFakeTimers();
    resetEnvironmentBlockCache();
    const dateLine = () => injectWorkingDirectoryContext('BASE', process.cwd(), false)
      .split('\n').find(line => line.startsWith("Today's date:"));

    vi.setSystemTime(new Date(before));
    expect(dateLine()).toBe("Today's date: 2026-12-15 (Tuesday)");
    vi.setSystemTime(new Date(after));
    const next = dateLine();
    expect(__getContextCacheSizesForTest().environmentBlock).toBe(2);
    expect(dateLine()).toBe(next);
    expect(__getContextCacheSizesForTest().environmentBlock).toBe(2);
    expect(next).toBe("Today's date: 2026-12-16 (Wednesday)");
    expect(next).toBe(`Today's date: ${formatTodayAnchor().isoDate} (Wednesday)`);
    expect(formatTodayAnchor(new Date(), undefined, 'en').prompt).toContain('Tomorrow: 2026-12-17');
  });

  it.each([
    ['2026-12-24T23:58:00Z', '2026-12-24 (Thursday)', '2026-12-25 (Friday)', '2026-12-26 (Saturday)', '2026-12-27 (Sunday)'],
    ['2026-01-31T08:01:00Z', '2026-01-31 (Saturday)', '2026-02-01 (Sunday)', '2026-02-02 (Monday)', '2026-02-03 (Tuesday)'],
    ['2026-12-31T08:01:00Z', '2026-12-31 (Thursday)', '2027-01-01 (Friday)', '2027-01-02 (Saturday)', '2027-01-03 (Sunday)'],
    ['2026-03-08T08:01:00Z', '2026-03-08 (Sunday)', '2026-03-09 (Monday)', '2026-03-10 (Tuesday)', '2026-03-11 (Wednesday)'],
    ['2026-11-01T07:01:00Z', '2026-11-01 (Sunday)', '2026-11-02 (Monday)', '2026-11-03 (Tuesday)', '2026-11-04 (Wednesday)'],
  ])('anchors local relative dates at %s including in a scheduled clock', (instant, today, tomorrow, plusTwo, plusThree) => {
    vi.stubEnv('TZ', 'America/Los_Angeles');
    vi.useFakeTimers();
    vi.setSystemTime(new Date(instant));
    const prompt = withScheduledPromptClock('Pacific/Kiritimati', () =>
      injectWorkingDirectoryContext('BASE', process.cwd(), false));
    expect(prompt).toContain(`Host clock for local tool inputs only (use the scheduled date for the report):\nToday's date: ${today}`);
    const line = prompt.split('\n').find((entry) => entry.startsWith('Local relative dates:'));
    expect(line).toContain(`Today (今天): ${today}`);
    expect(line).toContain(`Tomorrow (明天): ${tomorrow}`);
    expect(line).toContain(`Day after tomorrow (后天): ${plusTwo}`);
    expect(line).toContain(`Three days from today (大后天): ${plusThree}`);
  });

  it('keeps same-day bytes stable from 00:01 to 23:58 across UTC midnight', () => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    vi.useFakeTimers();
    resetEnvironmentBlockCache();
    vi.setSystemTime(new Date('2026-12-15T16:01:00Z'));
    const first = injectWorkingDirectoryContext('BASE', process.cwd(), false);
    vi.setSystemTime(new Date('2026-12-16T15:58:00Z'));
    expect(injectWorkingDirectoryContext('BASE', process.cwd(), false)).toBe(first);
  });

  it.each([
    ['Asia/Shanghai', '2026-11-08T16:30:00Z', '2026-11-09', 'UTC+08:00'],
    ['America/Los_Angeles', '2026-11-09T00:30:00Z', '2026-11-08', 'UTC-08:00'],
    ['America/Los_Angeles', '2026-07-09T00:30:00Z', '2026-07-08', 'UTC-07:00'],
  ])('env local date near UTC midnight: %s %s', (zone, instant, date, offset) => {
    vi.stubEnv('TZ', zone);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(instant));
    resetEnvironmentBlockCache();
    const prompt = injectWorkingDirectoryContext('BASE', process.cwd(), false);
    expect(formatTodayAnchor().isoDate).toBe(date);
    const anchor = formatTodayAnchor(new Date(), undefined, 'en');
    expect(prompt).toContain(`Today's date: ${anchor.isoDate} (${anchor.weekday})\nLocal timezone:`);
    expect(prompt).toContain(`Local timezone: ${zone} (${offset})`);
    expect(prompt).not.toContain(new Date().toISOString());
    vi.advanceTimersByTime(60_000);
    expect(injectWorkingDirectoryContext('BASE', process.cwd(), false)).toBe(prompt);
  });
});

describe('local CLI capability discovery across foreground and background (NEO-032 / NEO-053)', () => {
  it('probes python3, node, ffmpeg, ffprobe, soffice, and tesseract in PROBED_CLI_CANDIDATES', async () => {
    const { PROBED_CLI_CANDIDATES } = await import('../../../src/shared/constants/tools');
    for (const cli of ['python3', 'node', 'ffmpeg', 'ffprobe', 'soffice', 'tesseract']) {
      expect(PROBED_CLI_CANDIDATES).toContain(cli);
    }
  });

  it('exposes detected <env-capabilities> on foregroundToolFace runs as well as background runs', async () => {
    const envCaps = await import('../../../src/host/services/core/envCapabilities');
    const spy = vi.spyOn(envCaps, 'getEnvCapabilities').mockReturnValue([
      { name: 'python3', path: '/usr/bin/python3' },
      { name: 'ffmpeg', path: '/opt/homebrew/bin/ffmpeg' },
      { name: 'ffprobe', path: '/opt/homebrew/bin/ffprobe' },
    ]);
    try {
      resetEnvironmentBlockCache();
      const fgPrompt = injectWorkingDirectoryContext('BASE', '/tmp/neo-env-cap-fg', false, true);
      expect(fgPrompt).toContain('<env-capabilities>');
      expect(fgPrompt).toContain('python3, ffmpeg, ffprobe');
      expect(fgPrompt).toContain('instead of searching for or downloading external binaries');
    } finally {
      spy.mockRestore();
      resetEnvironmentBlockCache();
    }
  });
});
