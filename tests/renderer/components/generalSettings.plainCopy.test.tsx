// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import { OS_SANDBOX_DOCTOR_ITEM_NAME } from '../../../src/shared/constants/sandbox';
import { GeneralSettings } from '../../../src/renderer/components/features/settings/tabs/GeneralSettings';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useAuthStore } from '../../../src/renderer/stores/authStore';
import { useDoctorStore } from '../../../src/renderer/stores/doctorStore';
import type { DoctorItem } from '../../../src/renderer/types/doctor';

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: vi.fn(async (channel: string) => channel === IPC_CHANNELS.PERMISSION_GET_MODE ? 'default' : undefined),
    invokeDomain: vi.fn(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.SETTINGS && action === 'get') {
        return { permissions: { _legacyPermissions: true, deny: ['Write(/etc/*)'] } };
      }
      return undefined;
    }),
  },
}));

const copy = { zh: zh.settings.general.permissions, en: en.settings.general.permissions };
const diagnosticCases: {
  name: string;
  state: 'available' | 'disabled' | 'unavailable';
  item: Pick<DoctorItem, 'status' | 'message' | 'details' | 'suggestion'>;
}[] = [
  {
    name: 'available',
    state: 'available',
    item: {
      status: 'pass',
      message: 'available · seatbelt',
      details: 'Writes are confined to the workspace, TMPDIR.\nrollout: default, acceptEdits',
    },
  },
  {
    name: 'turned off',
    state: 'disabled',
    item: {
      status: 'warn',
      message: 'disabled by OS_SANDBOX_ENABLED=false',
      suggestion: 'Unset OS_SANDBOX_ENABLED to restore the default-on OS sandbox.',
    },
  },
  {
    name: 'unavailable',
    state: 'unavailable',
    item: {
      status: 'warn',
      message: 'unavailable · darwin',
      suggestion: 'sandbox-exec unavailable; Bash in default/acceptEdits runs without the OS sandbox.',
    },
  },
  {
    name: 'failed',
    state: 'unavailable',
    item: {
      status: 'fail',
      message: 'sandbox probe failed · unexpectedly disabled',
    },
  },
];

function renderedCopy(container: HTMLElement) {
  const page = container.cloneNode(true) as HTMLElement;
  page.querySelectorAll('code').forEach((example) => example.remove());
  page.querySelectorAll('textarea').forEach((textarea) => textarea.removeAttribute('placeholder'));
  const attributes = Array.from(page.querySelectorAll('[title], [aria-label], [placeholder]'), (element) =>
    ['title', 'aria-label', 'placeholder'].map((name) => element.getAttribute(name)).join('\n'),
  );
  return [page.textContent, ...attributes].join('\n');
}

async function renderPermissions(language: keyof typeof copy) {
  useAppStore.setState({ language });
  const page = render(<GeneralSettings />);
  await screen.findByText(copy[language].permissionModes.bypassPermissions.title);
  return page;
}

beforeEach(() => {
  useAuthStore.setState({ user: { id: 'test-admin', email: 'admin@test.dev', isAdmin: true } });
  useDoctorStore.setState({ report: null });
});

afterEach(cleanup);

describe.each(['zh', 'en'] as const)('Permissions & Safety copy (%s)', (language) => {
  it('shows the default isolation condition in the first cell and wraps both summary captions', async () => {
    await renderPermissions(language);
    const mode = copy[language].permissionModes.default;
    const cell = screen.getByText(mode.title, { selector: 'td div' }).closest('td')!;
    expect(cell.cellIndex).toBe(0);
    expect(within(cell).getByText(mode.description).textContent).toContain(
      language === 'zh' ? '不能隔离时先问你' : "If a command can't be isolated, Neo asks first",
    );
    for (const text of [mode.operationScope, mode.description]) {
      const caption = screen.getByTitle(text);
      expect(caption.textContent).toBe(text);
      expect(caption.classList.contains('truncate')).toBe(false);
      expect(caption.classList.contains('break-words')).toBe(true);
    }
  });

  it.each(diagnosticCases)('renders the sandbox pack copy when $name', async ({ state, item }) => {
    useDoctorStore.setState({
      report: {
        timestamp: 0,
        durationMs: 0,
        items: [{ category: 'environment', name: OS_SANDBOX_DOCTOR_ITEM_NAME, ...item }],
        summary: { pass: 0, warn: 0, fail: 0, skip: 0, [item.status]: 1 },
      },
    });
    const { container } = await renderPermissions(language);
    const sandbox = copy[language].sandbox[state];
    expect(screen.getByTestId('os-sandbox-settings-hint').textContent).toBe(sandbox.hint);
    expect(screen.getByText(sandbox.description)).toBeTruthy();

    if (language === 'zh') {
      const text = renderedCopy(container);
      expect(text.match(/Writes are confined|TMPDIR|rollout|acceptEdits|OS_SANDBOX_ENABLED|grandfathering|\be2e\b|\bCLI\b|topology|Tool\(glob\)|plan → coder|release notes|\b(?:deny|ask|allow)\b/gi)).toBeNull();
      for (const label of Object.values(copy.zh.userRules.kindLabels)) {
        expect(screen.getByText(label, { selector: 'div' })).toBeTruthy();
      }
      expect(screen.getByText(copy.zh.highestPriorityPrefix + '禁止')).toBeTruthy();
    }
  });

  it('uses the on copy before a diagnostic report arrives', async () => {
    await renderPermissions(language);
    expect(screen.getByTestId('os-sandbox-settings-hint').textContent).toBe(copy[language].sandbox.available.hint);
  });
});

it('preserves existing English permission strings outside the sandbox', () => {
  const { sandbox, userRules, ...permissions } = copy.en;
  const { kindLabels, savedKindLabels, ...existingUserRules } = userRules;
  // Pin the localized strings alongside the rendered settings behavior.
  expect({ ...permissions, userRules: existingUserRules }).toMatchSnapshot();
  expect(kindLabels).toEqual({ deny: 'Deny', ask: 'Ask', allow: 'Allow' });
  expect(savedKindLabels).toEqual({ deny: 'deny', ask: 'ask', allow: 'allow' });
  expect(sandbox.title).toBe('OS sandbox');
});

it('states the consequences of Full access and Independent mode before a choice', async () => {
  await renderPermissions('zh');
  const { permissionModes, inheritanceModes, bypassWarning, switchAction } = copy.zh;
  const fullAccess = screen.getByText(permissionModes.bypassPermissions.title).closest('tr')!;
  const independent = screen.getByText(inheritanceModes.independent.title).closest('tr')!;

  expect(within(fullAccess).getByText(permissionModes.bypassPermissions.description).textContent)
    .toMatch(/开启后.*普通文件.*可能不再询问.*关闭后.*恢复.*确认规则/);
  expect(within(independent).getByText(inheritanceModes.independent.description).textContent)
    .toMatch(/不用问你.*比主对话更宽/);
  expect(within(independent).getByText(inheritanceModes.independent.warning).textContent)
    .toMatch(/不经你确认就修改文件或运行命令.*改回「严格继承」后.*不会超过主对话/);

  fireEvent.click(within(fullAccess).getByRole('button', { name: switchAction }));
  const dialog = within(screen.getByRole('dialog'));
  const warning = dialog.getByText(bypassWarning.description).textContent;
  expect(warning).toMatch(/开启后.*普通文件.*可能不再询问.*关闭后.*恢复.*确认规则/);
  expect(warning).toContain('系统仍可能拦下部分命令');
});
