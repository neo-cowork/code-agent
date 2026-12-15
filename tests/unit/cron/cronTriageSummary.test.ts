import { describe, expect, it } from 'vitest';
import { alignTriageSummary } from '../../../src/host/cron/cronTriageSummary';
import { parseCronRunDigest } from '../../../src/shared/cronRunDigest';
import { splitCronRunMessage } from '../../../src/shared/cronRunMessage';

const calendar = '未读取：日历（日历还没连接，请去连接器开启。）';
const chat = '未读取：微信/IM（定时任务默认不读个人聊天记录）';
const report = `下午5点前确认报价单\n${calendar}\n${chat}`;
const wrap = (body: string) => `${report}\n<cron_summary>\nurgency: must_today\n报价单\n${body}\n</cron_summary>`;

describe('morning triage source notices', () => {
  it('keeps findings and exposes separate notices in the stored digest and the session card', () => {
    const text = alignTriageSummary(wrap(`日历这边没有读到任何内容，原因是日历还没连接，请去连接器开启。\n即时消息这边没有读到任何内容，原因是${chat}。`));
    for (const output of [parseCronRunDigest(text).summary, splitCronRunMessage(text)[1].text]) {
      expect(output).toContain('报价单');
      expect(output).toMatch(/^未读取：日历.*连接器/m);
      expect(output).toMatch(/^未读取：微信\/IM/m);
      expect(output?.match(/未读取：/g)).toHaveLength(2);
    }
    expect(alignTriageSummary(text)).toBe(text);
  });

  it('copies only stated omissions and preserves mixed findings and machine fields', () => {
    const text = alignTriageSummary(wrap(`另有报价单。${chat}\nartifact: report.md\noutcome: not_done`));
    expect(parseCronRunDigest(text)).toEqual({
      summary: `urgency: must_today\n报价单\n另有报价单。\n${chat}\n\n${calendar}`,
      artifacts: ['report.md'], notDone: true,
    });
  });

  it.each([report, wrap(`${calendar}\n${chat}`), wrap('日历').replace(report, '已读日历')])('leaves compliant or unsupported input unchanged', text => {
    expect(alignTriageSummary(text)).toBe(text);
  });
});
