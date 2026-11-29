// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Locator, Page } from 'playwright';
import { sidebarZh } from '../../../src/renderer/i18n/sidebar';
import { f16 } from '../../../scripts/e2e-core/longSessionFlow';
import type { AttemptEnv, ServerInfo } from '../../../scripts/e2e-core/types';
import { openFolderSession, revealSidebarRow } from '../../../scripts/e2e-core/ui';

const SESSION_ROW_CAP = 5;
const EXPAND_NOTE = '会话在侧栏被 5 条上限折叠，已点「Show all / 展开全部」展开';

interface SessionRowSpec {
  id: string;
  title: string;
  status: 'error' | 'idle';
}

interface InternalLocator {
  _resolve: () => HTMLElement[];
}

const norm = (value: string | null | undefined): string => (value ?? '').replace(/\s+/g, ' ').trim();
const isVisibleEl = (el: HTMLElement): boolean => !el.hidden && el.closest('[hidden]') === null;

function createLocator(resolve: () => HTMLElement[], description: string): Locator {
  const loc = {
    _resolve: resolve,
    filter(opts: { hasText?: string; visible?: boolean }): Locator {
      const suffix =
        opts.hasText !== undefined
          ? `.filter({ hasText: '${opts.hasText}' })`
          : `.filter({ visible: ${String(opts.visible)} })`;
      return createLocator(
        () =>
          resolve().filter((el) => {
            if (opts.visible !== undefined && isVisibleEl(el) !== opts.visible) return false;
            if (opts.hasText !== undefined && !norm(el.textContent).includes(norm(opts.hasText))) return false;
            return true;
          }),
        `${description}${suffix}`,
      );
    },
    or(other: Locator): Locator {
      const otherResolve = (other as unknown as InternalLocator)._resolve;
      return createLocator(
        () => {
          const seen = new Set<HTMLElement>();
          const merged: HTMLElement[] = [];
          for (const el of [...resolve(), ...otherResolve()]) {
            if (!seen.has(el)) {
              seen.add(el);
              merged.push(el);
            }
          }
          return merged;
        },
        `${description}.or(...)`,
      );
    },
    first(): Locator {
      return createLocator(() => {
        const firstEl = resolve()[0];
        return firstEl ? [firstEl] : [];
      }, `${description}.first()`);
    },
    nth(index: number): Locator {
      return createLocator(() => {
        const target = resolve()[index];
        return target ? [target] : [];
      }, `${description}.nth(${index})`);
    },
    async count(): Promise<number> {
      return resolve().length;
    },
    async isVisible(): Promise<boolean> {
      const firstEl = resolve()[0];
      return firstEl ? isVisibleEl(firstEl) : false;
    },
    async waitFor(opts?: { state?: 'visible' | 'attached' | 'hidden' | 'detached'; timeout?: number }): Promise<void> {
      const state = opts?.state ?? 'visible';
      const timeout = opts?.timeout ?? 30_000;
      const matches = resolve();
      const ok = state === 'attached' ? matches.length > 0 : matches.some(isVisibleEl);
      if (!ok) {
        throw new Error(
          `locator.waitFor: Timeout ${timeout}ms exceeded.\nCall log:\n  - waiting for ${description} to be ${state}`,
        );
      }
    },
    async click(opts?: { timeout?: number }): Promise<void> {
      const timeout = opts?.timeout ?? 30_000;
      const target = resolve().find(isVisibleEl);
      if (!target) {
        throw new Error(
          `locator.click: Timeout ${timeout}ms exceeded.\nCall log:\n  - waiting for ${description} to be visible`,
        );
      }
      target.click();
    },
    async getAttribute(name: string): Promise<string | null> {
      const target = resolve()[0];
      return target ? target.getAttribute(name) : null;
    },
  };
  return loc as unknown as Locator;
}

function createFakePage(onGoto?: (url: string) => void): Page {
  return {
    async goto(url: string): Promise<void> {
      onGoto?.(url);
    },
    locator(selector: string): Locator {
      return createLocator(
        () => Array.from(document.querySelectorAll<HTMLElement>(selector)),
        `locator('${selector}')`,
      );
    },
    getByTestId(testId: string): Locator {
      return createLocator(
        () => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`)),
        `getByTestId('${testId}')`,
      );
    },
    getByText(text: string): Locator {
      return createLocator(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>('*')).filter((el) =>
            norm(el.textContent).includes(norm(text)),
          ),
        `getByText('${text}')`,
      );
    },
    getByRole(role: string, opts?: { name?: string | RegExp; exact?: boolean }): Locator {
      const selector = role === 'button' ? 'button, [role="button"]' : `[role="${role}"]`;
      return createLocator(
        () =>
          Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((el) => {
            if (!opts?.name) return true;
            const accessibleName = norm(el.getAttribute('aria-label') ?? el.textContent);
            if (opts.name instanceof RegExp) return opts.name.test(accessibleName);
            return opts.exact ? accessibleName === norm(opts.name) : accessibleName.includes(norm(opts.name));
          }),
        `getByRole('${role}')`,
      );
    },
  } as unknown as Page;
}

function fiveFailedRows(prefix = 'err'): SessionRowSpec[] {
  return [
    { id: `${prefix}-1`, title: '三个页面整理周报', status: 'error' },
    { id: `${prefix}-2`, title: '三个页面整理周报', status: 'error' },
    { id: `${prefix}-3`, title: '三个页面整理周报', status: 'error' },
    { id: `${prefix}-4`, title: '抓四个页面做汇总', status: 'error' },
    { id: `${prefix}-5`, title: '抓四个页面做汇总', status: 'error' },
  ];
}

/**
 * Mirrors SidebarProjectGroup.tsx SESSION_ROW_CAP = 5 + RECOVERY_PRIORITY (error before idle):
 * only the first 5 ordered rows are mounted until the user clicks "展开全部 {count} 条" / "Show all {count}".
 */
function mountSidebarShell(groups: Array<{ key: string; rows: SessionRowSpec[] }>, lang: 'zh' | 'en' = 'zh'): void {
  document.body.innerHTML = '';

  const newTaskBtn = document.createElement('button');
  newTaskBtn.type = 'button';
  newTaskBtn.setAttribute('data-testid', 'sidebar-new-task');
  newTaskBtn.textContent = lang === 'zh' ? '新任务' : 'New task';
  document.body.appendChild(newTaskBtn);

  const sidebar = document.createElement('aside');
  const main = document.createElement('main');
  document.body.append(sidebar, main);

  const selectSession = (id: string): void => {
    for (const row of document.querySelectorAll<HTMLElement>('[data-session-id]')) {
      if (row.getAttribute('data-session-id') === id) {
        row.setAttribute('aria-current', 'true');
      } else {
        row.removeAttribute('aria-current');
      }
    }
    main.innerHTML = `<div data-trace-turn-id="turn-1">第 1 轮</div>`;
  };

  for (const group of groups) {
    const ordered = [...group.rows].sort((a, b) => {
      const pa = a.status === 'error' ? 2 : 3;
      const pb = b.status === 'error' ? 2 : 3;
      return pa - pb;
    });
    let showAll = false;
    const section = document.createElement('section');
    section.setAttribute('data-sidebar-group-rows', group.key);
    sidebar.appendChild(section);

    const renderGroup = (): void => {
      section.innerHTML = '';
      const visibleRows = showAll ? ordered : ordered.slice(0, SESSION_ROW_CAP);
      for (const item of visibleRows) {
        const rowEl = document.createElement('div');
        rowEl.setAttribute('data-session-id', item.id);
        rowEl.textContent = item.title;
        rowEl.addEventListener('click', () => selectSession(item.id));
        section.appendChild(rowEl);
      }
      if (ordered.length > SESSION_ROW_CAP) {
        const toggle = document.createElement('button');
        toggle.type = 'button';
        const expandTemplate = lang === 'zh' ? sidebarZh.sidebarProject.expandAll : 'Show all {count}';
        const collapseLabel = lang === 'zh' ? sidebarZh.sidebarProject.collapse : 'Collapse';
        toggle.textContent = showAll
          ? collapseLabel
          : expandTemplate.replace('{count}', String(ordered.length));
        toggle.addEventListener('click', () => {
          showAll = !showAll;
          renderGroup();
        });
        section.appendChild(toggle);
      }
    };

    renderGroup();
  }
}

const TEST_SERVER: ServerInfo = {
  port: 18180,
  token: 'test-session-token',
  home: '/tmp/e2e-sidebar-test/home',
  dataDir: '/tmp/e2e-sidebar-test/data',
  workspace: '/tmp/e2e-sidebar-test/workspace',
  dir: '/tmp/e2e-sidebar-test',
  model: 'xiaomi/test-model',
};

function createAttemptEnv(page: Page): AttemptEnv {
  return {
    page,
    server: TEST_SERVER,
    sessionIds: [],
    startedAtMs: 0,
    sseFile: '/tmp/e2e-sidebar-test/test.sse',
    note: vi.fn(),
    readDb: vi.fn(async () => ({
      file: 'db-1.json',
      data: {
        sessions: [],
        messages: [],
        toolEvents: [],
        pendingApprovals: [],
        permissionDecisions: [],
        cronJobs: [],
        cronExecutions: [],
      },
    })),
    scratch: {},
  };
}

async function runWithFakeTimers<T>(fn: () => Promise<T>, advanceMs = 5_000): Promise<T> {
  vi.useFakeTimers();
  try {
    const settled = fn().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await vi.advanceTimersByTimeAsync(advanceMs);
    const outcome = await settled;
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  } finally {
    vi.useRealTimers();
  }
}

describe('e2e-core sidebar 5-row cap reveal (ui.ts + longSessionFlow.ts)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('revealSidebarRow returns without clicking or noting when target row is already within the 5-row cap', async () => {
    mountSidebarShell([
      {
        key: 'proj_1',
        rows: [
          { id: 'err-1', title: '三个页面整理周报', status: 'error' },
          { id: 'idle-target', title: '项目进展复盘（长会话）', status: 'idle' },
        ],
      },
    ]);
    const page = createFakePage();
    const note = vi.fn();
    const row = page.locator('[data-session-id="idle-target"]').first();

    await revealSidebarRow(page, row, 5_000, note);

    expect(await row.isVisible()).toBe(true);
    expect(note).not.toHaveBeenCalled();
  });

  it('revealSidebarRow clicks visible zh/en Show-all toggles across groups and records the expand note', async () => {
    for (const lang of ['zh', 'en'] as const) {
      mountSidebarShell(
        [
          {
            key: 'proj_other',
            rows: [...fiveFailedRows('other'), { id: 'other-idle', title: '别的分组闲置会话', status: 'idle' }],
          },
          {
            key: 'proj_workspace',
            rows: [...fiveFailedRows('ws'), { id: 'ws-target', title: '目标会话', status: 'idle' }],
          },
        ],
        lang,
      );
      const page = createFakePage();
      const note = vi.fn();
      const row = page.locator('[data-session-id="ws-target"]').first();
      expect(await row.isVisible()).toBe(false);

      await revealSidebarRow(page, row, 5_000, note);

      expect(await row.isVisible()).toBe(true);
      expect(note).toHaveBeenCalledTimes(1);
      expect(note).toHaveBeenCalledWith(EXPAND_NOTE);
    }
  });

  it('revealSidebarRow preserves Playwright visibility timeout when neither row nor toggle exists', async () => {
    mountSidebarShell([{ key: 'proj_small', rows: [{ id: 's-1', title: '普通会话', status: 'idle' }] }]);
    const page = createFakePage();
    const missing = page.locator('[data-session-id="no-such-session"]').first();

    await expect(revealSidebarRow(page, missing, 5_000)).rejects.toThrow(/Timeout 5000ms exceeded[\s\S]*to be visible/);
  });

  it('openFolderSession expands a folded workspace group when 5 failed sessions fill the cap', async () => {
    const groupRows: SessionRowSpec[] = [...fiveFailedRows('cascade')];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      expect(url).toBe(`http://127.0.0.1:${TEST_SERVER.port}/api/sessions`);
      const body = JSON.parse(String(init?.body ?? '{}')) as { title: string; workingDirectory: string };
      expect(body.workingDirectory).toBe(TEST_SERVER.workspace);
      const createdId = 'session_open_folder_folded';
      groupRows.push({ id: createdId, title: body.title, status: 'idle' });
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { id: createdId } }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const page = createFakePage(() => {
      mountSidebarShell([{ key: 'proj_workspace', rows: groupRows }], 'zh');
    });
    const note = vi.fn();

    const id = await runWithFakeTimers(() =>
      openFolderSession({ page, server: TEST_SERVER, note }, '抓四个页面做汇总'),
    );

    expect(id).toBe('session_open_folder_folded');
    expect(note).toHaveBeenCalledWith(EXPAND_NOTE);
    expect(
      document.querySelector('[data-session-id="session_open_folder_folded"]')?.getAttribute('aria-current'),
    ).toBe('true');
  });

  it('f16 step 1 reveals and opens the seeded long session when 5 failed sessions fold it away', async () => {
    mountSidebarShell(
      [
        {
          key: 'proj_workspace',
          rows: [
            ...fiveFailedRows('f08f09'),
            { id: 'session_f16_folded', title: '项目进展复盘（长会话）', status: 'idle' },
          ],
        },
      ],
      'zh',
    );
    const page = createFakePage();
    const env = createAttemptEnv(page);

    await f16.steps[0].run(env);

    expect(env.sessionIds).toEqual(['session_f16_folded']);
    expect(env.note).toHaveBeenCalledWith(EXPAND_NOTE);
    expect(document.querySelector('[data-session-id="session_f16_folded"]')?.getAttribute('aria-current')).toBe('true');
  });
});
