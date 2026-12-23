import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { approveCard } from '../../../scripts/e2e-core/ui';
import { decisionCardZh } from '../../../src/renderer/i18n/decisionCard';

const { privateRead } = decisionCardZh.decisionCard.permission;

/** 私人内容读取卡的页面替身：文案取产品词表，按钮匹配规则同 Playwright（exact 时整词，否则子串）。 */
function fakePage(title: string, question: string) {
  const clicked: string[] = [];
  let visible = true;
  const buttons = [privateRead.deny, privateRead.allow];
  const card = {
    first: () => card,
    locator: () => ({ count: async () => 0 }),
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
    const { page, clicked } = fakePage(privateRead.meeting_records.title, privateRead.meeting_records.question);

    await expect(approveCard(page)).resolves.toBe(privateRead.allow);
    expect(clicked).toEqual([privateRead.allow]);
  });

  it.each([
    ['mail', privateRead.mail.title, privateRead.mail.question.replace('{account}', 'a***@example.com')],
    ['all mailboxes', privateRead.mail.title, privateRead.allMail],
    ['calendar', privateRead.calendar.title, privateRead.calendar.question],
    ['reminders', privateRead.reminders.title, privateRead.reminders.question],
  ])('refuses the %s card and clicks nothing', async (_category, title, question) => {
    const { page, clicked } = fakePage(title, question);

    await expect(approveCard(page)).rejects.toThrow('审批卡上没有');
    expect(clicked).toEqual([]);
  });
});
