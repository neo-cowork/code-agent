// @vitest-environment jsdom
// ============================================================================
// PermissionGrantList 授权时间口径（N-CRON-DETAIL-TIME-FORMAT-MIXED-FU1 返修）：
// grantedOn/expiresOn 模板里的 {date} 改走 utils/formatDateTime(value, language)，
// zh 24 小时制带年份、绝不跟机器 locale 出 AM/PM；en 维持 en-US 原样。
// ============================================================================
import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PermissionGrantEntry } from '@shared/contract';
import { registerMigratedTools } from '../../../src/host/tools/modules';
import { ToolRegistry } from '../../../src/host/tools/registry';
import { en, zh } from '../../../src/renderer/i18n';

const invokeDomain = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    isAvailable: () => false,
    invoke: vi.fn(),
    invokeDomain: (...args: unknown[]) => invokeDomain(...args),
    on: () => () => {},
    off: vi.fn(),
  },
}));

import PermissionGrantList from '../../../src/renderer/components/features/settings/tabs/PermissionGrantList';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { formatDateTime } from '../../../src/renderer/utils/formatDateTime';

// 本地时区构造（不跨时区换算），任何 TZ 下时分字段都是构造值本身。
const GRANTED_AT = new Date(2026, 10, 9, 16, 5, 0).getTime(); // 2026-11-09 16:05
const EXPIRES_AT = new Date(2026, 10, 9, 17, 30, 0).getTime(); // 2026-11-09 17:30
const ZH = '2026/11/09 16:05';
const ZH_EXPIRES = '2026/11/09 17:30';
const EN = formatDateTime(GRANTED_AT, 'en');
const EN_EXPIRES = formatDateTime(EXPIRES_AT, 'en');

function grantsPayload() {
  return [
    { id: 'grant-1', kind: 'app' as const, label: '应用 A', source: 'user', grantedAt: GRANTED_AT, expiresAt: EXPIRES_AT },
    { id: 'grant-2', kind: 'tool-session' as const, label: '工具 B', source: 'user', grantedAt: GRANTED_AT, expiresAt: null },
  ];
}

beforeEach(() => {
  invokeDomain.mockReset();
  invokeDomain.mockResolvedValue(grantsPayload());
  useAppStore.setState({ language: 'zh' });
});

afterEach(cleanup);

describe('PermissionGrantList 授权/有效期时间（跟随 UI language）', () => {
  it('zh UI：授权于/有效期至为 24 小时制带年份，无 AM/PM', async () => {
    const { container } = render(<PermissionGrantList />);
    // 行内 meta 用 {' · '} 分隔（多文本节点），断言走容器 textContent
    await waitFor(() => {
      expect(container.textContent).toContain(`授权于 ${ZH}`);
    });
    expect(container.textContent).toContain(`有效期至 ${ZH_EXPIRES}`);
    expect(container.textContent).not.toMatch(/AM|PM/);
  });

  it('en UI：授权/有效期时间跟随 formatDateTime', async () => {
    useAppStore.setState({ language: 'en' });
    const { container } = render(<PermissionGrantList />);
    await waitFor(() => {
      expect(container.textContent).toContain(`Granted ${EN}`);
    });
    expect(container.textContent).toContain(`Valid until ${EN_EXPIRES}`);
    expect(container.textContent).toMatch(/(?<!\d)2026(?!\d).*\s(?:16|4):05(?!\d)/);
  });
});


describe('PermissionGrantList time-boxed tool grants', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 9, 16, 5, 0));
  });

  afterEach(() => vi.useRealTimers());

  async function renderTimedGrant(minutes: number | null, language: 'zh' | 'en' = 'zh', detail?: string) {
    useAppStore.setState({ language });
    invokeDomain.mockResolvedValue([{
      id: 'tool-timed-row', kind: 'tool-timed', label: '发送周报',
      source: minutes === null ? 'run' : '24h', grantedAt: GRANTED_AT,
      expiresAt: minutes === null ? null : GRANTED_AT + minutes * 60_000, detail,
    }]);
    const view = render(<PermissionGrantList />);
    const row = await view.findByTestId('permission-grant-row');
    return { ...view, row };
  }

  it.each([
    [121, '剩余 3 小时'],
    [60, '剩余 1 小时'],
    [42.1, '剩余 43 分钟'],
    [59.9, '剩余 60 分钟'],
    [0.1, '剩余 1 分钟'],
    [0, '剩余 1 分钟'],
  ])('zh remaining time at %s minutes: %s', async (minutes, expected) => {
    const { row } = await renderTimedGrant(minutes);
    expect(row.textContent).toContain('限时放行 · 24 小时内');
    expect(row.textContent).toContain(`授权于 ${ZH}`);
    expect(row.textContent).toContain(expected);
    expect(row.textContent).not.toContain('有效期至');
    expect(row.textContent).not.toContain('对象：');
  });

  it('run tier shows 本次任务 and target, with no expiry suffix when null', async () => {
    const { row } = await renderTimedGrant(null, 'zh', 'team@example.com');
    expect(row.textContent).toContain('本次任务 · 授权于');
    expect(row.textContent).not.toContain('限时放行');
    expect(row.querySelector('.text-zinc-500')?.textContent).not.toMatch(/^\s*·/);
    expect(row.textContent).toContain('对象：team@example.com');
    expect(row.textContent).not.toMatch(/剩余|有效期至/);
  });

  it('24h tier also shows its target line', async () => {
    const { row } = await renderTimedGrant(121, 'zh', 'team@example.com');
    expect(row.textContent).toContain('对象：team@example.com');
  });

  it.each([[121, '3 h left'], [42.1, '43 min left']])('en remaining time at %s minutes: %s', async (minutes, expected) => {
    const { row } = await renderTimedGrant(minutes, 'en', 'team@example.com');
    expect(row.textContent).toContain('Temporary allow · 24 hours');
    expect(row.textContent).toContain(`Granted ${EN}`);
    expect(row.textContent).toContain(expected);
    expect(row.textContent).toContain('Target: team@example.com');
    expect(row.textContent).not.toContain('Valid until');
  });

  it('en run tier shows This task without a target or expiry suffix', async () => {
    const { row } = await renderTimedGrant(null, 'en');
    expect(row.textContent).toContain('This task · Granted');
    expect(row.textContent).not.toContain('Temporary allow');
    expect(row.querySelector('.text-zinc-500')?.textContent).not.toMatch(/^\s*·/);
    expect(row.textContent).not.toMatch(/left|Valid until|Target:/);
  });

  it('revoke forwards the listed id and removes the row after host acknowledgement', async () => {
    const { getByTestId, queryByTestId } = await renderTimedGrant(121);
    invokeDomain.mockResolvedValue({ revoked: true });
    fireEvent.click(getByTestId('permission-grant-revoke'));
    await waitFor(() => expect(queryByTestId('permission-grant-row')).toBeNull());
    expect(invokeDomain).toHaveBeenLastCalledWith('domain:settings', 'revokePermissionGrant', { id: 'tool-timed-row' });
  });
});


describe('PermissionGrantList human tool names', () => {
  it.each(['zh', 'en'] as const)('%s labels all tool grant kinds through the shared human-label layer', async (language) => {
    useAppStore.setState({ language });
    invokeDomain.mockResolvedValue([
      { id: 'run', kind: 'tool-timed', label: 'Bash', source: 'run', grantedAt: GRANTED_AT, expiresAt: null },
      { id: 'day', kind: 'tool-timed', label: 'mail_send', source: '24h', grantedAt: GRANTED_AT, expiresAt: Date.now() + 121 * 60_000 },
      { id: 'write', kind: 'tool-session', label: 'Write', source: 'conversation', grantedAt: GRANTED_AT, expiresAt: null },
      { id: 'edit', kind: 'tool-target', label: 'Edit', source: '周报', detail: 'summary.md', grantedAt: GRANTED_AT, expiresAt: null },
    ]);
    const view = render(<PermissionGrantList />);
    const rows = await view.findAllByTestId('permission-grant-row');
    expect(rows).toHaveLength(4);
    const names = language === 'zh'
      ? ['运行命令', '邮件', '写入文件', '编辑文件']
      : ['Run command', 'Mail', 'Write file', 'Edit file'];
    for (const [index, name] of names.entries()) {
      expect(rows[index].querySelector('.text-sm')?.textContent).toBe(name);
      expect(rows[index].textContent).not.toMatch(/Bash|mail_send/);
      expect(['Bash', 'mail_send', 'Write', 'Edit']).not.toContain(rows[index].querySelector('.text-sm')?.textContent);
    }
    expect(rows[0].textContent).toContain(language === 'zh' ? '本次任务' : 'This task');
    expect(rows[1].textContent).toContain(language === 'zh' ? '24 小时内' : '24 hours');
  });

  it.each(['zh', 'en'] as const)('%s preserves app labels even when they match an internal tool name', async (language) => {
    useAppStore.setState({ language });
    invokeDomain.mockResolvedValue([
      { id: 'app', kind: 'app', label: 'Bash', source: 'settings', grantedAt: GRANTED_AT, expiresAt: EXPIRES_AT },
    ]);
    const view = render(<PermissionGrantList />);
    const row = await view.findByTestId('permission-grant-row');
    expect(row.querySelector('.text-sm')?.textContent).toBe('Bash');
    expect(row.textContent).toContain(language === 'zh' ? `有效期至 ${ZH_EXPIRES}` : `Valid until ${EN_EXPIRES}`);
  });
});

describe('PermissionGrantList localized fallback titles', () => {
  async function renderGrantTitle(language: 'zh' | 'en', kind: Exclude<PermissionGrantEntry['kind'], 'preset'>, label: string) {
    useAppStore.setState({ language });
    const grant: PermissionGrantEntry = {
      id: 'grant', kind, label, source: 'conversation', grantedAt: GRANTED_AT, expiresAt: null,
    };
    invokeDomain.mockResolvedValue([grant]);
    const { findByTestId } = render(<PermissionGrantList />);
    const row = await findByTestId('permission-grant-row');
    return row.querySelector('.text-sm')?.textContent;
  }

  describe.each(['zh', 'en'] as const)('%s', (language) => {
    it.each([
      ['mcp__github__create_issue', 'GitHub'],
      ['mcp__obsidian__read_note', 'Obsidian'],
    ])('%s keeps its registered server display name', async (label, name) => {
      expect(await renderGrantTitle(language, 'tool-session', label)).toBe(name);
    });

    it.each(['app', 'tool-target', 'tool-session', 'tool-timed'] as const)(
      '%s uses the network approval title for http_request',
      async (kind) => {
        const title = await renderGrantTitle(language, kind, 'http_request');
        const copy = language === 'zh' ? zh : en;
        expect(title).toBe(copy.decisionCard.permission.titleNetwork);
        expect(title).not.toContain('http_request');
      },
    );

    it.each([
      ['http_request', '网络请求', 'Network request'],
      ['excel_generate', '导出表格', 'Export spreadsheet'],
      ['ppt_generate', '生成演示文稿', 'Create a presentation'],
      ['spawn_agent', '启动协作助手', 'Start a collaborating assistant'],
      ['jira', '管理工单', 'Manage tracked issues'],
      ['mcp__srv__tool', 'Srv · 外部工具', 'Srv · External tool'],
      ['some_future_tool', '操作', 'Action'],
      ['constructor', '操作', 'Action'],
    ])('%s renders a plain-language title', async (label, zhTitle, enTitle) => {
      const title = await renderGrantTitle(language, 'tool-timed', label);
      expect(title).toBe(language === 'zh' ? zhTitle : enTitle);
      expect(title).not.toMatch(/\w_+\w/);
      if (language === 'zh') expect(title).toMatch(/\p{Script=Han}/u);
    });
  });
});


describe('PermissionGrantList terminal grant titles', () => {
  const terminalGrants = [
    { id: 'terminal-write', label: 'terminal_write', zh: '向终端输入', en: 'Type into terminal' },
    { id: 'process-write', label: 'process_write', zh: '向终端输入', en: 'Type into terminal' },
    { id: 'process-submit', label: 'process_submit', zh: '向终端输入', en: 'Type into terminal' },
    { id: 'process', label: 'Process', zh: '管理终端进程', en: 'Manage terminal processes' },
    { id: 'terminal-write-case', label: 'Terminal_Write', zh: '向终端输入', en: 'Type into terminal' },
    { id: 'terminal-write-hyphen', label: 'terminal-write', zh: '向终端输入', en: 'Type into terminal' },
  ];
  const rawNames = ['terminal_write', 'process_write', 'process_submit', 'Process', 'Terminal_Write', 'terminal-write'];

  it.each(['zh', 'en'] as const)('%s row titles are the shared terminal copy, never the raw name or 操作/Action', async (language) => {
    useAppStore.setState({ language });
    invokeDomain.mockResolvedValue(terminalGrants.map((grant) => ({
      id: grant.id,
      kind: 'tool-timed' as const,
      label: grant.label,
      source: '24h',
      grantedAt: GRANTED_AT,
      expiresAt: GRANTED_AT + 24 * 60 * 60 * 1000,
    })));
    const view = render(<PermissionGrantList />);
    const rows = await view.findAllByTestId('permission-grant-row');
    expect(rows).toHaveLength(terminalGrants.length);
    const rendered = view.container.textContent ?? '';
    for (const raw of rawNames) expect(rendered).not.toContain(raw);
    for (const [index, grant] of terminalGrants.entries()) {
      const title = rows[index].querySelector('.text-sm')?.textContent;
      expect(title).toBe(language === 'zh' ? grant.zh : grant.en);
      expect(title).not.toBe('操作');
      expect(title).not.toBe('Action');
    }
    expect(rows[0].textContent).toContain(language === 'zh' ? '限时放行 · 24 小时内' : 'Temporary allow · 24 hours');
    expect(view.getAllByTestId('permission-grant-revoke')).toHaveLength(terminalGrants.length);
  });
});

describe('PermissionGrantList registered tool titles', () => {
  const toolNames = new Set<string>();
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    const registry = new ToolRegistry();
    registerMigratedTools(registry, platform, true);
    for (const schema of registry.getSchemas()) toolNames.add(schema.name);
  }

  // These English titles use the same words as the tool ID. The
  // normalized substring check flags them, so pin the exact displayed copy.
  const expectedOverlaps = {
    zh: {},
    en: {
      Append: 'Append to file',
      Edit: 'Edit file',
      Process: 'Manage terminal processes',
      Read: 'Read file',
      WebFetch: 'Web fetch',
      WebSearch: 'Web search',
      Write: 'Write file',
      calendar: 'Calendar',
      mail: 'Mail',
      ReadDocument: 'Read document',
      task_status: 'Check task status',
      view_settings: 'View settings',
      meeting_records: 'View meeting records',
      memory_search: 'Memory search',
      read_clipboard: 'Read clipboard',
      reminders: 'Reminders',
      task_list: 'View task list',
      task_output: 'View task output',
      web_fetch: 'Web fetch',
    },
  };

  it.each(['zh', 'en'] as const)(`%s titles for all ${toolNames.size} registered tools avoid raw IDs`, async (language) => {
    useAppStore.setState({ language });
    const names = [...toolNames];
    expect(names).toContain('terminal_write');
    invokeDomain.mockResolvedValue(names.map((name): PermissionGrantEntry => ({
      id: `tool-24h:${name}`,
      kind: 'tool-timed',
      label: name,
      source: '24h',
      grantedAt: GRANTED_AT,
      expiresAt: GRANTED_AT + 24 * 60 * 60 * 1000,
    })));

    const view = render(<PermissionGrantList />);
    const rows = await view.findAllByTestId('permission-grant-row');
    expect(rows).toHaveLength(names.length);
    const overlaps: Record<string, string> = {};
    const normalize = (value: string) => value.toLowerCase().replace(/[-_\s]/g, '');
    for (const [index, name] of names.entries()) {
      const title = rows[index].querySelector('.text-sm')?.textContent?.trim() ?? '';
      expect(title, name).not.toBe('');
      if (normalize(title).includes(normalize(name))) overlaps[name] = title;
    }
    expect(overlaps).toEqual(expectedOverlaps[language]);
  });
});

describe('PermissionGrantList connector read grants', () => {
  it.each([
    ['zh', 'run', '只读 · 本次任务 · 授权于'],
    ['zh', '24h', '限时放行 · 只读 · 24 小时内 · 授权于'],
    ['en', 'run', 'Read-only · This task · Granted'],
    ['en', '24h', 'Temporary allow · Read-only · 24 hours · Granted'],
  ] as const)('%s %s preserves the read-only marker and tier scope', async (language, source, expected) => {
    useAppStore.setState({ language });
    invokeDomain.mockResolvedValue([{
      id: `connector-${source}`, kind: 'tool-timed', label: '飞书', connectorAccess: 'read',
      source, grantedAt: GRANTED_AT, expiresAt: source === 'run' ? null : Date.now() + 121 * 60_000,
    }]);
    const view = render(<PermissionGrantList />);
    const row = await view.findByTestId('permission-grant-row');
    expect(row.querySelector('.text-zinc-500')?.textContent).toMatch(new RegExp(`^${expected}`));
    expect(row.querySelector('.text-sm')?.textContent).toBe('飞书');
  });

  it.each(['zh', 'en'] as const)('%s shows connector name, read-only scope, remaining time and revokes by stable id', async (language) => {
    useAppStore.setState({ language });
    invokeDomain.mockResolvedValue([{
      id: 'tool-24h:connector-read%3Alark', kind: 'tool-timed', label: '飞书', connectorAccess: 'read',
      source: '24h', grantedAt: Date.now(), expiresAt: Date.now() + 121 * 60_000,
    }]);
    const view = render(<PermissionGrantList />);
    const row = await view.findByTestId('permission-grant-row');
    expect(row.querySelector('.text-sm')?.textContent).toBe('飞书');
    expect(row.textContent).toContain(language === 'zh' ? '只读' : 'Read-only');
    expect(row.textContent).toContain(language === 'zh' ? '剩余 3 小时' : '3 h left');
    invokeDomain.mockResolvedValue({ revoked: true });
    fireEvent.click(view.getByTestId('permission-grant-revoke'));
    await waitFor(() => expect(view.queryByTestId('permission-grant-row')).toBeNull());
    expect(invokeDomain).toHaveBeenLastCalledWith('domain:settings', 'revokePermissionGrant', { id: 'tool-24h:connector-read%3Alark' });
  });
});
