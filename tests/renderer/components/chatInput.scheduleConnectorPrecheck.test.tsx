// @vitest-environment jsdom
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, IPC_DOMAINS, type ConnectorEvent, type ConnectorStatusSummary } from '@shared/ipc';
import type { PendingScheduleDraft } from '../../../src/renderer/components/features/chat/ChatInput/useScheduleDraft';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useScheduleSettingsDraftStore } from '../../../src/renderer/stores/scheduleSettingsDraftStore';

const mocks = vi.hoisted(() => ({
  language: 'en' as 'zh' | 'en',
  invokeDomain: vi.fn(),
  connectorListeners: new Set<(event: ConnectorEvent) => void>(),
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return {
    useI18n: () => ({ t: mocks.language === 'en' ? en : zh, language: mocks.language }),
  };
});

vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: {
    getRecentExecutions: vi.fn().mockResolvedValue([]),
    listMailSources: vi.fn().mockResolvedValue({ ok: true, accounts: [], mailboxesByAccount: {} }),
  },
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: (...args: unknown[]) => mocks.invokeDomain(...args),
    on: (channel: string, listener: (event: ConnectorEvent) => void) => {
      if (channel === IPC_CHANNELS.CONNECTOR_EVENT) {
        mocks.connectorListeners.add(listener);
        return () => { mocks.connectorListeners.delete(listener); };
      }
      return () => undefined;
    },
  },
}));

import { scheduleActionPlan } from '../../../src/renderer/components/features/chat/ChatInput/scheduleActionPlan';
import { ScheduleConfirmCard } from '../../../src/renderer/components/features/chat/ChatInput/ScheduleConfirmCard';

function emitConnectorEvent(statuses: ConnectorStatusSummary[]): void {
  const event: ConnectorEvent = { type: 'status_changed', data: statuses };
  for (const listener of Array.from(mocks.connectorListeners)) {
    listener(event);
  }
}

function makeDraft(
  description: string,
  overrides?: Partial<PendingScheduleDraft['input']>,
): PendingScheduleDraft {
  return {
    description,
    sourceSessionId: 'session-1',
    draftId: 1,
    requestId: 'req-1',
    input: {
      name: 'Morning digest',
      description,
      enabled: true,
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'agent', agentType: 'default', prompt: description },
      ...overrides,
    },
  };
}

function stubConnectorIpc(options?: {
  statuses?: ConnectorStatusSummary[];
  mailbox?: { configured: boolean; connected: boolean; needsReconnect: boolean; address: string | null };
  probeResult?: ConnectorStatusSummary[];
}): void {
  const statuses = options?.statuses ?? [];
  const mailbox = options?.mailbox ?? {
    configured: false,
    connected: false,
    needsReconnect: false,
    address: null,
  };
  mocks.invokeDomain.mockImplementation(async (domain: string, action: string) => {
    if (domain === IPC_DOMAINS.CONNECTOR) {
      if (action === 'listStatuses') return statuses;
      if (action === 'mailboxGet') return mailbox;
      if (action === 'probe') return options?.probeResult ?? statuses;
    }
    return undefined;
  });
}

describe('ScheduleConfirmCard — connector precheck readiness', () => {
  beforeEach(() => {
    mocks.language = 'en';
    mocks.invokeDomain.mockReset();
    mocks.connectorListeners.clear();
    useScheduleSettingsDraftStore.getState().clearDraft();
    useAppStore.setState({
      showSettings: false,
      showCapabilityHub: false,
      settingsCapabilityFocus: null,
    });
  });

  afterEach(() => {
    useScheduleSettingsDraftStore.getState().clearDraft();
  });

  it.each([
    ['zh', '汇总当前未读邮件和日历，生成简洁摘要；针对需要回复的邮件起草回复草稿，保留收件人、主题和正文建议，但不要发送邮件。'],
    ['en', 'Review my unread mail and upcoming calendar items, then triage what needs attention and draft reply suggestions where appropriate. Never send any email or create scheduled sends; only prepare drafts and summarize what was found.'],
    ['zh', '汇总当前未读邮件和日历安排，识别需要回复的邮件并起草回复内容；只生成草稿，不要发送任何邮件。'],
    ['en', 'Triage my unread email and upcoming calendar events. Summarize what needs attention, identify scheduling context relevant to email threads, draft reply messages for emails that appear to need a response, and do not send anything. Leave all replies as drafts only.'],
    ['en', 'Review the unread mail and the calendar, triage anything that needs attention, and draft replies where appropriate. Never send anything.'],
    ['zh', '汇总未读邮件和日历，起草回复但不要发出去'],
    ['zh', '每个工作日 8:30 帮我汇总未读邮件和日历，起草回复但不要发出去'],
    ['en', 'Triage my unread mail and calendar, and draft replies when appropriate. Never send any emails or messages automatically.'],
    ['en', 'Create a scheduled task every weekday 8:30 that triages my unread mail and calendar, drafts replies but never sends'],
  ] as const)('shows only the reviewed triage actions in %s for %s', (lang, prompt) => {
    mocks.language = lang;
    stubConnectorIpc();
    const draft = makeDraft(prompt);
    render(<ScheduleConfirmCard draft={draft} confirming={false} onConfirm={vi.fn()} onDismiss={vi.fn()} />);
    const zh = lang === 'zh';
    const plan = screen.getByRole('region', { name: zh ? '计划执行的操作' : 'Planned actions' });
    expect(Array.from(plan.querySelectorAll('dt'), el => el.textContent))
      .toEqual(zh ? ['邮件', '日历'] : ['Email', 'Calendar']);
    const actions = Array.from(plan.querySelectorAll('[data-schedule-action]'));
    expect(actions.map(el => el.getAttribute('data-schedule-action')))
      .toEqual(['mail.read', 'mail.reply', 'calendar.read']);
    expect(actions.map(el => el.textContent)).toEqual(zh
      ? ['读取邮件', '起草回复', '读取日历']
      : ['Read messages', 'Draft replies', 'Read calendar']);
    expect(plan.textContent).toContain(zh
      ? '任务运行时，实际操作可能有所不同。仍需遵守现有权限设置。'
      : 'The actions may vary when this task runs. Existing permissions still apply.');
  });

  it.each([
    ['do not read the calendar', []],
    ['识别紧急邮件，别起草回复。', []],
    ['never send', []],
    ['notify me about calendar conflicts', []],
    ['Do not read calendar, draft replies or send email.', []],
    ['不要整理日程，也不要起草回复。', []],
    ['Save a note. Review the calendar and my inbox.', ['mail.read', 'calendar.read', 'file.note']],
    ['梳理今天的日程。', ['calendar.read']],
  ] as const)('scopes calendar reads and replies in %s', (prompt, expected) => {
    expect(scheduleActionPlan(makeDraft(prompt).input.action)).toEqual(expected);
  });

  it.each([
    ['en', 'Planned actions', 'Email', 'Read messages', 'Files', 'Save a note',
      'The actions may vary when this task runs. Existing permissions still apply.'],
    ['zh', '计划执行的操作', '邮件', '读取邮件', '文件', '保存笔记',
      '任务运行时，实际操作可能有所不同。仍需遵守现有权限设置。'],
  ] as const)('keeps the reviewed plan through connection settings in %s', async (lang, title, mail, read, files, save, hint) => {
    mocks.language = lang;
    stubConnectorIpc();
    const draft = makeDraft(lang === 'en'
      ? 'Use mail to read only the message titled ‘Send email’ in my inbox. Use Write to save it to contract-summary.md. Do not send or draft any email.'
      : '读取测试邮箱的邮件，将日期保存到合同.md。不要发送邮件或起草邮件。');
    const card = (value: PendingScheduleDraft) => (
      <ScheduleConfirmCard draft={value} confirming={false} onConfirm={vi.fn()} onDismiss={vi.fn()} />
    );
    const { container, rerender } = render(card(draft));
    const check = () => {
      const plan = screen.getByRole('region', { name: title });
      for (const label of [title, mail, read, files, save, hint]) expect(plan.textContent).toContain(label);
      expect(Array.from(plan.querySelectorAll('[data-schedule-action]'), el => el.getAttribute('data-schedule-action')))
        .toEqual(['mail.read', 'file.note']);
    };
    check();
    expect(container.querySelector('[data-connector-readiness="disconnected"]')).toBeTruthy();
    fireEvent.click(container.querySelector('[data-schedule-connector-connect="mail"]')!);
    rerender(<></>);
    rerender(card(useScheduleSettingsDraftStore.getState().draft!));
    check();
  });

  it.each([
    ['Draft an email. Never send email.', ['mail.draft']],
    ['发送一封邮件。不要保存笔记。', ['mail.send']],
    ['Read email and draft an email. Send the email.', ['mail.read', 'mail.draft', 'mail.send']],
    ['Write a file.', ['file.write']],
    ['Review the project draft. Save a draft in the project folder.', []],
    ['Check whether to send email. Do not read mail or write a file.', []],
    ['Read the file and draft a report about email.', []],
    ['不读取邮件，也不发送邮件。', []],
  ] as const)('limits the plan to explicit operations in %s', (prompt, expected) => {
    stubConnectorIpc();
    const { container } = render(<ScheduleConfirmCard draft={makeDraft(prompt)}
      confirming={false} onConfirm={vi.fn()} onDismiss={vi.fn()} />);
    expect(Array.from(container.querySelectorAll('[data-schedule-action]'), el => el.getAttribute('data-schedule-action')))
      .toEqual(expected);
    if (!expected.length) expect(screen.queryByText('Planned actions')).toBeNull();
  });

  it('shows amber Mail row with Connect when mail is disconnected, then turns green on live CONNECTOR_EVENT while keeping confirm enabled', async () => {
    stubConnectorIpc({ statuses: [] });
    const draft = makeDraft('Every morning at 9, summarize the new contract emails in my mailbox.');

    const { container } = render(
      <ScheduleConfirmCard
        draft={draft}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const mailRow = await waitFor(() => {
      const row = container.querySelector('[data-schedule-connector-row="mail"]');
      expect(row).not.toBeNull();
      return row as HTMLElement;
    });
    expect(mailRow.getAttribute('data-connector-readiness')).toBe('disconnected');
    expect(mailRow.className).toContain('bg-amber-500/10');
    expect(screen.getByText('Connect Mail first')).toBeTruthy();
    expect(container.querySelector('[data-schedule-connector-connect="mail"]')).not.toBeNull();
    expect(container.querySelector('[data-schedule-connector-skip-hint]')).not.toBeNull();
    expect(container.querySelector('[data-schedule-connector-row="calendar"]')).toBeNull();
    expect(container.querySelector('[data-schedule-connector-row="reminders"]')).toBeNull();

    const confirmBtn = container.querySelector('[data-schedule-confirm-submit]') as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(false);

    act(() => {
      emitConnectorEvent([
        {
          id: 'mail',
          label: 'Mail',
          connected: true,
          readiness: 'ready',
          capabilities: ['read'],
        },
      ]);
    });

    await waitFor(() => {
      expect(mailRow.getAttribute('data-connector-readiness')).toBe('ready');
    });
    expect(mailRow.className).toContain('bg-emerald-500/10');
    expect(screen.getByText('Mail connected, can read')).toBeTruthy();
    expect(container.querySelector('[data-schedule-connector-connect="mail"]')).toBeNull();
    expect(container.querySelector('[data-schedule-connector-skip-hint]')).toBeNull();
    expect(confirmBtn.disabled).toBe(false);

    // mailboxGet is queried on mount and re-queried on each CONNECTOR_EVENT.
    const mailboxCalls = mocks.invokeDomain.mock.calls.filter(
      ([domain, action]) => domain === IPC_DOMAINS.CONNECTOR && action === 'mailboxGet',
    );
    expect(mailboxCalls.length).toBeGreaterThanOrEqual(2);
  });

  it('shows green Mail row when IMAP mailboxGet is connected even with no native mail connector', async () => {
    stubConnectorIpc({
      statuses: [],
      mailbox: {
        configured: true,
        connected: true,
        needsReconnect: false,
        address: 'user@example.com',
      },
    });
    const draft = makeDraft('Every morning at 9 summarize new contract emails in my mailbox.');

    const { container } = render(
      <ScheduleConfirmCard
        draft={draft}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    await waitFor(() => {
      const row = container.querySelector('[data-schedule-connector-row="mail"]');
      expect(row?.getAttribute('data-connector-readiness')).toBe('ready');
    });
    expect(container.querySelector('[data-schedule-connector-connect="mail"]')).toBeNull();
    expect((container.querySelector('[data-schedule-confirm-submit]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('renders no connector row for "remind me to drink water every morning" and keeps confirm enabled', () => {
    stubConnectorIpc({ statuses: [] });
    const draft = makeDraft('Remind me to drink water every morning at 10.');

    const { container } = render(
      <ScheduleConfirmCard
        draft={draft}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(container.querySelector('[data-schedule-connector-precheck]')).toBeNull();
    expect(container.querySelectorAll('[data-schedule-connector-row]').length).toBe(0);
    expect((container.querySelector('[data-schedule-confirm-submit]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('inspects draft.description only (ignoring generated action prompt) and skips event drafts', () => {
    stubConnectorIpc({ statuses: [] });
    const promptOnlyDraft = makeDraft('Check the pricing page every morning', {
      action: { type: 'agent', agentType: 'default', prompt: 'Check the pricing page and email me the summary' },
    });
    const { container, rerender } = render(
      <ScheduleConfirmCard
        draft={promptOnlyDraft}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-schedule-connector-precheck]')).toBeNull();

    const eventDraft = makeDraft('When a new email arrives in my mailbox, summarize it', {
      scheduleType: 'event',
      schedule: { type: 'event', source: 'connector', connector: 'mail', accountId: '', eventName: 'message' },
    });
    rerender(
      <ScheduleConfirmCard
        draft={eventDraft}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-schedule-connector-precheck]')).toBeNull();
  });

  it('shows Check now button for enabled-but-unchecked connectors and invokes probe with connectorId', async () => {
    stubConnectorIpc({
      statuses: [
        {
          id: 'calendar',
          label: 'Calendar',
          connected: false,
          readiness: 'unchecked',
          capabilities: ['read'],
        },
      ],
      probeResult: [
        {
          id: 'calendar',
          label: 'Calendar',
          connected: true,
          readiness: 'ready',
          capabilities: ['read'],
        },
      ],
    });
    const draft = makeDraft('Every weekday at 8 check my calendar and list today meetings.');

    const { container } = render(
      <ScheduleConfirmCard
        draft={draft}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const probeBtn = await waitFor(() => {
      const btn = container.querySelector('[data-schedule-connector-probe="calendar"]');
      expect(btn).not.toBeNull();
      return btn as HTMLButtonElement;
    });
    expect(screen.getByText('Calendar enabled, not checked yet')).toBeTruthy();

    fireEvent.click(probeBtn);

    await waitFor(() => {
      expect(mocks.invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.CONNECTOR, 'probe', { connectorId: 'calendar' });
      expect(container.querySelector('[data-schedule-connector-row="calendar"]')?.getAttribute('data-connector-readiness')).toBe('ready');
    });
  });

  it('stashes the draft and opens connector settings without wiping the stashed draft when Connect is clicked', async () => {
    mocks.language = 'zh';
    stubConnectorIpc({ statuses: [] });
    const draft = makeDraft('每天早上 9 点整理邮箱里的新合同邮件');

    const { container } = render(
      <ScheduleConfirmCard
        draft={draft}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const connectBtn = await waitFor(() => {
      const btn = container.querySelector('[data-schedule-connector-connect="mail"]');
      expect(btn).not.toBeNull();
      return btn as HTMLButtonElement;
    });
    expect(screen.getByText('需要先连接 邮件')).toBeTruthy();

    fireEvent.click(connectBtn);

    expect(useScheduleSettingsDraftStore.getState().draft?.requestId).toBe('req-1');
    expect(useAppStore.getState().showCapabilityHub).toBe(true);
    expect(useAppStore.getState().capabilityHubTab).toBe('connectors');
    expect(useAppStore.getState().settingsCapabilityFocus).toMatchObject({
      kind: 'connector',
      id: 'mail',
      source: 'schedule-confirm',
    });

    // Opening Capability Hub directly (e.g. from sidebar) still clears any stashed schedule draft.
    useAppStore.getState().openCapabilityHub('connectors');
    expect(useScheduleSettingsDraftStore.getState().draft).toBeNull();
  });

  it('shows Mail only (no Reminders false positive) for "每天早上9点查看邮箱里的新合同邮件，整理摘要并提醒我。"', async () => {
    mocks.language = 'zh';
    stubConnectorIpc({ statuses: [] });
    const draft = makeDraft('每天早上9点查看邮箱里的新合同邮件，整理摘要并提醒我。');

    const { container } = render(
      <ScheduleConfirmCard
        draft={draft}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const mailRow = await waitFor(() => {
      const row = container.querySelector('[data-schedule-connector-row="mail"]');
      expect(row).not.toBeNull();
      return row as HTMLElement;
    });
    expect(mailRow.getAttribute('data-connector-readiness')).toBe('disconnected');
    expect(container.querySelector('[data-schedule-connector-row="reminders"]')).toBeNull();
    expect(container.querySelector('[data-schedule-connector-row="calendar"]')).toBeNull();
    expect(container.querySelectorAll('[data-schedule-connector-row]').length).toBe(1);
  });

  it('preserves genuine reminder-management tasks by showing the Reminders row', async () => {
    mocks.language = 'zh';
    stubConnectorIpc({ statuses: [] });
    const draft = makeDraft('每天早上9点查看我的提醒事项并整理待办');

    const { container } = render(
      <ScheduleConfirmCard
        draft={draft}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const remindersRow = await waitFor(() => {
      const row = container.querySelector('[data-schedule-connector-row="reminders"]');
      expect(row).not.toBeNull();
      return row as HTMLElement;
    });
    expect(remindersRow.getAttribute('data-connector-readiness')).toBe('disconnected');
    expect(screen.getByText('需要先连接 提醒事项')).toBeTruthy();
    expect(container.querySelector('[data-schedule-connector-row="mail"]')).toBeNull();
  });

  it('treats Calendar unchecked status with denied/write-only/undecided detailCode as disconnected with Connect (not Check now)', async () => {
    for (const detailCode of ['calendar_denied', 'calendar_write_only', 'calendar_undecided'] as const) {
      stubConnectorIpc({
        statuses: [
          {
            id: 'calendar',
            label: 'Calendar',
            connected: false,
            readiness: 'unchecked',
            detailCode,
            ...(detailCode !== 'calendar_undecided' ? { settingsPane: 'calendars' as const } : {}),
            capabilities: ['list_events'],
          },
        ],
      });
      const draft = makeDraft('Every weekday at 8 check my calendar and summarize today meetings.');
      const { container, unmount } = render(
        <ScheduleConfirmCard
          draft={draft}
          confirming={false}
          onConfirm={vi.fn()}
          onDismiss={vi.fn()}
        />,
      );
      await waitFor(() => {
        const row = container.querySelector('[data-schedule-connector-row="calendar"]');
        expect(row?.getAttribute('data-connector-readiness')).toBe('disconnected');
      });
      expect(container.querySelector('[data-schedule-connector-connect="calendar"]')).not.toBeNull();
      expect(container.querySelector('[data-schedule-connector-probe="calendar"]')).toBeNull();
      unmount();
    }
  });

  it('shows Mail only (no Reminders false positive) for action items extracted from email body', async () => {
    mocks.language = 'zh';
    stubConnectorIpc({ statuses: [] });
    const draft = makeDraft('每天早上9点查看邮箱里的新合同邮件，整理摘要并列出邮件正文中的待办问题。');

    const { container } = render(
      <ScheduleConfirmCard
        draft={draft}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    const mailRow = await waitFor(() => {
      const row = container.querySelector('[data-schedule-connector-row="mail"]');
      expect(row).not.toBeNull();
      return row as HTMLElement;
    });
    expect(mailRow.getAttribute('data-connector-readiness')).toBe('disconnected');
    expect(container.querySelector('[data-schedule-connector-row="reminders"]')).toBeNull();
    expect(container.querySelector('[data-schedule-connector-row="calendar"]')).toBeNull();
    expect(container.querySelectorAll('[data-schedule-connector-row]').length).toBe(1);
    expect((container.querySelector('[data-schedule-confirm-submit]') as HTMLButtonElement).disabled).toBe(false);
  });

  it.each([
    '每天早上9点汇总项目文件夹里的合同，在本地保存草稿。',
    '每天汇总合同，存草稿到项目文件夹。',
    'Every morning at 9, summarize the project contracts and save a draft locally.',
  ])('keeps confirmation enabled without connectors for local saves: %s', (description) => {
    stubConnectorIpc({ statuses: [] });
    const { container } = render(
      <ScheduleConfirmCard draft={makeDraft(description)} confirming={false} onConfirm={vi.fn()} onDismiss={vi.fn()} />,
    );

    expect(container.querySelectorAll('[data-schedule-connector-row]')).toHaveLength(0);
    expect((container.querySelector('[data-schedule-confirm-submit]') as HTMLButtonElement).disabled).toBe(false);
  });

  it.each([
    '每天早上9点汇总邮箱里的合同，在本地保存草稿。',
    '每天早上9点整理回复草稿。',
    'Every morning, save a draft reply in the project folder.',
  ])('retains explicit mail cues when saving drafts: %s', async (description) => {
    stubConnectorIpc({ statuses: [] });
    const { container } = render(
      <ScheduleConfirmCard draft={makeDraft(description)} confirming={false} onConfirm={vi.fn()} onDismiss={vi.fn()} />,
    );

    await waitFor(() => expect(container.querySelector('[data-schedule-connector-row="mail"]')).not.toBeNull());
    expect(container.querySelectorAll('[data-schedule-connector-row]')).toHaveLength(1);
  });

  it('renders no connector row for local contract drafts in a project folder', () => {
    mocks.language = 'zh';
    stubConnectorIpc({ statuses: [] });
    const draft = makeDraft('每天早上9点汇总项目文件夹里的合同草稿。');

    const { container } = render(
      <ScheduleConfirmCard
        draft={draft}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(container.querySelector('[data-schedule-connector-precheck]')).toBeNull();
    expect(container.querySelectorAll('[data-schedule-connector-row]').length).toBe(0);
    expect((container.querySelector('[data-schedule-confirm-submit]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('avoids false positives for English email-extracted to-do items and local document drafts while keeping genuine mail drafts and personal to-do lists', async () => {
    stubConnectorIpc({ statuses: [] });

    const enEmailTodo = makeDraft('Every morning at 9 check new contract emails in my mailbox and list to-do questions from the email body.');
    const r1 = render(
      <ScheduleConfirmCard draft={enEmailTodo} confirming={false} onConfirm={vi.fn()} onDismiss={vi.fn()} />,
    );
    await waitFor(() => {
      expect(r1.container.querySelector('[data-schedule-connector-row="mail"]')).not.toBeNull();
    });
    expect(r1.container.querySelector('[data-schedule-connector-row="reminders"]')).toBeNull();
    expect(r1.container.querySelectorAll('[data-schedule-connector-row]').length).toBe(1);
    r1.unmount();

    const enLocalDraft = makeDraft('Every morning at 9 summarize the contract draft in the project folder.');
    const r2 = render(
      <ScheduleConfirmCard draft={enLocalDraft} confirming={false} onConfirm={vi.fn()} onDismiss={vi.fn()} />,
    );
    expect(r2.container.querySelector('[data-schedule-connector-precheck]')).toBeNull();
    expect(r2.container.querySelectorAll('[data-schedule-connector-row]').length).toBe(0);
    r2.unmount();

    const zhMailDraftsBox = makeDraft('每天早上9点检查草稿箱里的未发内容');
    mocks.language = 'zh';
    const r3 = render(
      <ScheduleConfirmCard draft={zhMailDraftsBox} confirming={false} onConfirm={vi.fn()} onDismiss={vi.fn()} />,
    );
    await waitFor(() => {
      expect(r3.container.querySelector('[data-schedule-connector-row="mail"]')).not.toBeNull();
    });
    expect(r3.container.querySelectorAll('[data-schedule-connector-row]').length).toBe(1);
    r3.unmount();

    const zhPersonalTodo = makeDraft('每天早上9点查看我的待办清单');
    const r4 = render(
      <ScheduleConfirmCard draft={zhPersonalTodo} confirming={false} onConfirm={vi.fn()} onDismiss={vi.fn()} />,
    );
    await waitFor(() => {
      expect(r4.container.querySelector('[data-schedule-connector-row="reminders"]')).not.toBeNull();
    });
    expect(r4.container.querySelector('[data-schedule-connector-row="mail"]')).toBeNull();
    expect(r4.container.querySelectorAll('[data-schedule-connector-row]').length).toBe(1);
    r4.unmount();
  });
});
