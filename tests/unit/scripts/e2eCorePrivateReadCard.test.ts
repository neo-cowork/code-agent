import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { approveCard } from '../../../scripts/e2e-core/ui';
import { decisionCardZh } from '../../../src/renderer/i18n/decisionCard';

const { privateRead } = decisionCardZh.decisionCard.permission;

/** 审批卡的页面替身：文案取产品词表，category 对应卡片上的 data-private-read，按钮匹配规则同 Playwright（exact 时整词，否则子串）。 */
function fakePage(category: string | null, title: string, question: string, buttons = [privateRead.deny, privateRead.allow]) {
  const clicked: string[] = [];
  let visible = true;
  const card = {
    first: () => card,
    locator: () => ({ count: async () => 0 }),
    getAttribute: async (name: string) => (name === 'data-private-read' ? category : null),
    innerText: async () => `${title}\n${question}\n${privateRead.scope}`,
    isVisible: async () => visible,
    getByRole: (_role: string, opts: { name: string; exact?: boolean }) => {
      const match = () => buttons.filter((label) => (opts.exact ? label === opts.name : label.includes(opts.name)));
      return {
        count: async () => match().length,
        click: async () => {
          clicked.push(...match());
          visible = false;
        },
      };
    },
  };
  const page = {
    getByTestId: () => card,
    locator: () => ({ filter: () => ({ evaluateAll: async () => ['only'] }), getByTestId: () => card }),
  } as unknown as Page;
  return { page, clicked };
}

describe('e2e-core approveCard on private-read cards', () => {
  it('approves the meeting-records card with its own button', async () => {
    const { page, clicked } = fakePage('meeting_records', privateRead.meeting_records.title, privateRead.meeting_records.question);

    await expect(approveCard(page)).resolves.toBe(privateRead.allow);
    expect(clicked).toEqual([privateRead.allow]);
  });

  it.each([
    ['mail', 'mail', privateRead.mail.title, privateRead.mail.question.replace('{account}', 'a***@example.com')],
    ['all mailboxes', 'mail', privateRead.mail.title, privateRead.allMail],
    ['mailbox named like the meeting question', 'mail', privateRead.mail.title, privateRead.mail.question.replace('{account}', privateRead.meeting_records.question)],
    ['calendar', 'calendar', privateRead.calendar.title, privateRead.calendar.question],
    ['reminders', 'reminders', privateRead.reminders.title, privateRead.reminders.question],
    ['uncategorised', null, privateRead.meeting_records.title, privateRead.meeting_records.question],
  ])('refuses the %s card and clicks nothing', async (_label, category, title, question) => {
    const { page, clicked } = fakePage(category, title, question);

    await expect(approveCard(page)).rejects.toThrow('审批卡上没有');
    expect(clicked).toEqual([]);
  });

  it('still approves an ordinary command card', async () => {
    const { page, clicked } = fakePage(null, '运行命令', '允许 Neo 运行这条命令吗？', ['不允许', '允许']);

    await expect(approveCard(page)).resolves.toBe('允许');
    expect(clicked).toEqual(['允许']);
  });
});
