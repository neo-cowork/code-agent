import { mkdir } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Browser, Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SidebarSessionItem, type SidebarSessionItemProps } from '../../../src/renderer/components/features/sidebar/SidebarSessionItem';
import { loadPlaywrightChromium } from '../../../src/host/agent/runtime/browser/playwrightRuntime';
import { waitForGlobalCss } from '../fixtures/waitForGlobalCss';

// 定时运行行的终态标签走标题下方的状态行（2026-12-10 返修）：
// 侧栏定宽 240，行内宽 212。标签 + xN 开关留在行尾时，两次运行那一行的任务名
// 中文 81→41 px、英文 54→8 px（文字需要 66/65 px）；hover 归档层从 x=197 起，
// 又压住行尾标签右缘 3 px。这里用真 CSS 量几何，钉住两件事：
//   1. 任务名不被截断，标签与历史开关都在标题下方那一行；
//   2. 静止、hover、键盘聚焦三种状态下归档层都不碰标签。

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface RowGeometry {
  row: Box;
  prefix: Box | null;
  name: (Box & { text: string; scrollWidth: number; clientWidth: number }) | null;
  statusLine: Box | null;
  label: (Box & { text: string }) | null;
  toggle: Box | null;
  overlay: Box & { opacity: string };
  spinnerCount: number;
}

// renderToStaticMarkup 读的是 store 的 server 快照，setState 切不过语言；语言经 useI18n 的桩切。
const locale = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { languages } = await import('../../../src/renderer/i18n');
  return { useI18n: () => ({ t: languages[locale.language], language: locale.language }) };
});

// 同理，cron store 也走可变的桩：被拒标签取 latestExecutions[jobId]；
// 绿色完成只认这次运行自己的执行记录，取 executionsBySessionId[sessionId]。
const cronStore = vi.hoisted(() => ({
  latestExecutions: {} as Record<string, unknown>,
  executionsBySessionId: {} as Record<string, unknown>,
}));
vi.mock('../../../src/renderer/stores/cronStore', () => ({
  useCronStore: (selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      executionsBySessionId: cronStore.executionsBySessionId,
      latestExecutions: cronStore.latestExecutions,
      recentExecutions: [],
      executionsByJobId: {},
    };
    return selector ? selector(state) : state;
  },
}));

const TASK_NAME = '周会行动项';
const COMPLETED_LABEL = { zh: '完成', en: 'Done' } as const;
const DECLINED_LABEL = { zh: '需处理', en: 'Needs attention' } as const;

function cronSession(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    title: `[Schedule] ${TASK_NAME}`,
    type: 'schedule',
    status: 'completed',
    createdAt: 1,
    updatedAt: 2,
    messageCount: 4,
    turnCount: 2,
    modelConfig: { provider: 'openai', model: 'gpt-5' },
    origin: { kind: 'cron', id: 'job-single', name: TASK_NAME },
    ...overrides,
  } as any;
}

type SharedProps = Omit<SidebarSessionItemProps, 'session'>;

function itemProps(overrides: Partial<SharedProps> = {}): SharedProps {
  return {
    unreadSessionIds: new Set(),
    automationSummariesBySessionId: {},
    currentSessionId: null,
    selectedSessionIds: new Set(),
    pinnedSessionIds: new Set(),
    renamingId: null,
    sessionRuntimes: new Map(),
    backgroundSessionMap: new Map(),
    sessionStates: {},
    hasNeedsInputForSession: () => false,
    searchQuery: '',
    messageSearchHitsBySessionId: {},
    replayEvidenceBySessionId: new Map(),
    reviewItemsBySessionId: {},
    trajectoryQualityBySessionId: {},
    multiSelectMode: false,
    hoveredSession: null,
    renameValue: '',
    renameInputRef: React.createRef<HTMLInputElement>(),
    setHoveredSession: vi.fn(),
    setRenameValue: vi.fn(),
    handleSelectSession: vi.fn(),
    handleContextMenu: vi.fn(),
    handleRenameSubmit: vi.fn(),
    handleRenameKeyDown: vi.fn(),
    handleDoubleClick: vi.fn(),
    handleOpenReplayEvidence: vi.fn(),
    handleSelectMessageSearchHit: vi.fn(),
    handleArchiveSession: vi.fn(),
    ...overrides,
  };
}

/** 一种语言一套行：单次运行、两次运行（收起 / 展开各一行 + 缩进的旧运行）、失败、被拒、普通会话。 */
function renderRows(suffix: string): string {
  const job = (jobId: string) => ({ kind: 'cron', id: jobId, name: TASK_NAME });
  const shared: SharedProps = itemProps({
    cronRunAggregatesByTaskId: {
      'job-group': { runCount: 2, latestSessionId: `latest${suffix}` },
      'job-open': { runCount: 2, latestSessionId: `open${suffix}` },
      'job-failed': { runCount: 2, latestSessionId: `failed${suffix}` },
      [`job-denied${suffix}`]: { runCount: 2, latestSessionId: `denied${suffix}` },
    },
    onToggleCronRuns: vi.fn(),
  });
  const row = (session: unknown, extra: Partial<SharedProps> = {}) => renderToStaticMarkup(
    <SidebarSessionItem {...shared} session={session as SidebarSessionItemProps['session']} {...extra} />,
  );
  return [
    row(cronSession(`one${suffix}`)),
    row(cronSession(`latest${suffix}`, { origin: job('job-group') })),
    row(cronSession(`failed${suffix}`, { status: 'error', origin: job('job-failed') })),
    row(cronSession(`denied${suffix}`, { status: 'idle', turnCount: 1, origin: job(`job-denied${suffix}`) })),
    `<div class="pl-4" data-testid="sidebar-cron-older-run">${
      row(cronSession(`older${suffix}`, { origin: job('job-group') }))}</div>`,
    row(cronSession(`open${suffix}`, { origin: job('job-open') }), { cronRunsExpanded: true }),
    row(cronSession(`manual${suffix}`, {
      type: 'chat', status: 'idle', title: '整理会议纪要', origin: { kind: 'manual' },
    })),
  ].join('');
}

async function readRows(page: Page, ids: string[]): Promise<Record<string, RowGeometry>> {
  return page.evaluate((rowIds) => {
    const box = (element: Element | null) => {
      if (!element) return null;
      const { x, y, width, height, top, right, bottom, left } = element.getBoundingClientRect();
      return { x, y, width, height, top, right, bottom, left };
    };
    const rows: Record<string, RowGeometry> = {};
    for (const id of rowIds) {
      const row = document.querySelector(`[data-session-id="${id}"]`);
      if (!row) throw new Error(`cron run status line fixture row missing: ${id}`);
      const name = row.querySelector('[data-testid="sidebar-cron-task-name"]');
      const nameBox = box(name);
      const label = row.querySelector('[data-testid="sidebar-cron-run-completed"], [data-testid="sidebar-cron-permission-denied"]');
      const labelBox = box(label);
      const overlay = row.querySelector('[data-archive]');
      const overlayBox = box(overlay);
      if (!overlay || !overlayBox) throw new Error(`archive overlay missing on row ${id}`);
      rows[id] = {
        row: box(row)!,
        prefix: box(row.querySelector('[data-testid="sidebar-cron-task-prefix"]')),
        name: name && nameBox ? { ...nameBox, text: name.textContent ?? '', scrollWidth: name.scrollWidth, clientWidth: name.clientWidth } : null,
        statusLine: box(row.querySelector('[data-testid="sidebar-cron-run-status-line"]')),
        label: label && labelBox ? { ...labelBox, text: label.textContent ?? '' } : null,
        toggle: box(row.querySelector('[data-testid="sidebar-cron-run-toggle"]')),
        overlay: { ...overlayBox, opacity: getComputedStyle(overlay).display === 'none' ? '0' : getComputedStyle(overlay).opacity },
        spinnerCount: row.querySelectorAll('[data-testid="session-active-dot"]').length,
      };
    }
    return rows;
  }, ids);
}

/** 键盘 Tab 走到该行（role=button, tabIndex=0），让 :focus-visible 真命中，而不是脚本 focus。 */
async function focusRowByKeyboard(page: Page, id: string) {
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => document.activeElement?.getAttribute('data-session-id') ?? null);
    if (focused === id) return;
  }
  throw new Error(`keyboard focus never reached row ${id}`);
}

describe('定时运行行的终态标签走状态行', () => {
  let vite: ViteDevServer;
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    const declined = (suffix: string) => ({
      id: `denied-run${suffix}`, jobId: `job-denied${suffix}`, sessionId: `denied${suffix}`, status: 'completed',
      scheduledAt: 1, startedAt: 1, completedAt: 2, retryAttempt: 0,
      result: {
        sessionId: `denied${suffix}`, urgency: 'fyi',
        permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: 'Move Downloads into folders', reason: 'user' }] },
      },
    });
    cronStore.latestExecutions = { 'job-denied-zh': declined('-zh'), 'job-denied-en': declined('-en') };
    const succeeded = (sessionId: string) => ({
      id: `run-${sessionId}`, jobId: 'job-single', sessionId, status: 'completed',
      scheduledAt: 1, startedAt: 1, completedAt: 2, retryAttempt: 0,
    });
    cronStore.executionsBySessionId = Object.fromEntries(
      ['one', 'latest', 'older', 'open'].flatMap((prefix) => ['-zh', '-en'].map((suffix) => {
        const sessionId = `${prefix}${suffix}`;
        return [sessionId, succeeded(sessionId)];
      })),
    );

    vite = await createServer({
      configFile: 'vite.config.ts',
      root: 'src/renderer',
      server: { host: '127.0.0.1', port: 0, strictPort: false },
      logLevel: 'error',
    });
    await vite.listen();
    const origin = vite.resolvedUrls?.local[0];
    if (!origin) throw new Error('Vite test origin unavailable');

    const playwright = await loadPlaywrightChromium();
    if (!playwright.ok || !playwright.chromium) {
      throw new Error(`Playwright Chromium unavailable: ${playwright.error ?? 'unknown error'}`);
    }
    browser = await playwright.chromium.launch({ headless: true });
    page = await browser.newPage({ viewport: { width: 420, height: 900 }, deviceScaleFactor: 1 });
    locale.language = 'zh';
    const zh = renderRows('-zh');
    locale.language = 'en';
    const en = renderRows('-en');
    // 行宽 212 = 240 侧栏里的真实行宽（行右缘距侧栏右缘 10）。
    await page.setContent(
      `<!doctype html><html><head><link rel="stylesheet" href="${origin}styles/global.css"></head>`
      + '<body class="bg-zinc-950 text-zinc-200"><main style="width:240px;margin:40px"><div style="width:212px">'
      + zh + en
      + '</div></main></body></html>',
      { waitUntil: 'networkidle' },
    );
    // networkidle can return before the Tailwind stylesheet is compiled/applied under load;
    // never measure an unstyled DOM.
    await waitForGlobalCss(page);

    const screenshotDir = process.env.CRON_RUN_STATUS_LINE_SCREENSHOT_DIR;
    if (screenshotDir) {
      await mkdir(screenshotDir, { recursive: true });
      await page.mouse.move(0, 0);
      await page.locator('main').screenshot({ path: `${screenshotDir}/cron-run-status-line-rest.png` });
    }
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
  });

  it.each(['zh', 'en'] as const)('任务名不截断，标签和历史开关落在标题下方的状态行（%s）', async (language) => {
    const ids = [`one-${language}`, `latest-${language}`, `open-${language}`, `older-${language}`];
    const rows = await readRows(page, ids);
    console.info(`[cron-run-status-line ${language}]`, JSON.stringify(rows));
    for (const id of ids) {
      const row = rows[id];
      expect(row.name?.text).toBe(TASK_NAME);
      expect(row.name!.clientWidth).toBeGreaterThanOrEqual(row.name!.scrollWidth);
      expect(row.statusLine).not.toBeNull();
      expect(row.label?.text).toBe(COMPLETED_LABEL[language]);
      expect(row.label!.top).toBeGreaterThanOrEqual(row.name!.bottom);
      // 状态行与标题同一条左缘（前缀的左缘），不随前缀宽度漂移。
      expect(row.statusLine!.left).toBe(row.prefix!.left);
      expect(row.label!.left).toBe(row.statusLine!.left);
      expect(row.label!.bottom).toBeLessThanOrEqual(row.row.bottom);
      expect(row.spinnerCount).toBe(0);
    }
    for (const id of [`latest-${language}`, `open-${language}`]) {
      const row = rows[id];
      expect(row.toggle).not.toBeNull();
      expect(row.toggle!.top).toBeGreaterThanOrEqual(row.name!.bottom);
      expect(row.toggle!.left).toBeGreaterThanOrEqual(row.label!.right);
      expect(row.toggle!.right).toBeLessThanOrEqual(row.row.right);
    }
    expect(rows[`one-${language}`].toggle).toBeNull();
    expect(rows[`older-${language}`].toggle).toBeNull();
  });

  it.each(['zh', 'en'] as const)('静止、hover、键盘聚焦时归档层都不压标签和开关（%s）', async (language) => {
    for (const id of [`one-${language}`, `latest-${language}`]) {
      const row = page.locator(`[data-session-id="${id}"]`);
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
      const rest = (await readRows(page, [id]))[id];
      expect(rest.overlay.opacity).toBe('0');
      expect(rest.overlay.width).toBe(0);

      await row.hover();
      await page.waitForTimeout(300);
      const hovered = (await readRows(page, [id]))[id];
      expect(hovered.overlay.opacity).toBe('1');
      expect(hovered.overlay.left - hovered.label!.right).toBeGreaterThanOrEqual(4);
      // hover 不改排版：标签位置与静止时逐像素相同。
      expect([hovered.label!.left, hovered.label!.top, hovered.label!.width]).toEqual([rest.label!.left, rest.label!.top, rest.label!.width]);

      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
      await focusRowByKeyboard(page, id);
      await page.waitForTimeout(300);
      const focused = (await readRows(page, [id]))[id];
      expect(focused.overlay.opacity).toBe('1');
      expect(focused.overlay.left - focused.label!.right).toBeGreaterThanOrEqual(4);
      console.info(`[cron-run-status-line ${language} ${id}]`, JSON.stringify({
        rest: { labelRight: rest.label!.right, overlayLeft: rest.overlay.left, overlayOpacity: rest.overlay.opacity },
        hover: { overlayOpacity: hovered.overlay.opacity, gapPx: hovered.overlay.left - hovered.label!.right },
        keyboard: { overlayOpacity: focused.overlay.opacity, gapPx: focused.overlay.left - focused.label!.right },
      }));
    }
  });

  it.each(['zh', 'en'] as const)('被拒标签同样落在状态行，任务名不被挤（%s）', async (language) => {
    const row = (await readRows(page, [`denied-${language}`]))[`denied-${language}`];
    expect(row.label?.text).toBe(DECLINED_LABEL[language]);
    expect(row.name!.clientWidth).toBeGreaterThanOrEqual(row.name!.scrollWidth);
    expect(row.label!.top).toBeGreaterThanOrEqual(row.name!.bottom);
    expect(row.toggle!.left).toBeGreaterThanOrEqual(row.label!.right);
    expect(row.toggle!.right).toBeLessThanOrEqual(row.row.right);
  });

  it('没有终态标签的行保持单行：历史开关仍在标题行的行尾，普通会话不出状态行', async () => {
    const rows = await readRows(page, ['failed-zh', 'failed-en', 'manual-zh', 'manual-en']);
    console.info('[cron-run-status-line label-less]', JSON.stringify(rows));
    for (const id of ['failed-zh', 'failed-en']) {
      expect(rows[id].statusLine).toBeNull();
      expect(rows[id].label).toBeNull();
      expect(rows[id].toggle!.top).toBeLessThan(rows[id].name!.bottom);
      expect(rows[id].toggle!.right).toBeLessThanOrEqual(rows[id].row.right);
    }
    for (const id of ['manual-zh', 'manual-en']) {
      expect(rows[id].statusLine).toBeNull();
      expect(rows[id].toggle).toBeNull();
      expect(rows[id].row.height).toBe(32);
    }
  });

});
