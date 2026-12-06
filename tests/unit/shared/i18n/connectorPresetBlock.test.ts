// N-CONNECTOR-PRESET-BLOCK-EXPLAIN：后台任务回执（mail_send_blocked）按拦下发信的那条设置说话：
// 连接器页的「阻止」用连接器那同一句话（聊天里：改完再让我重试；定时任务里：改成「每次询问」后下次运行会停下来请你批准），
// 其他用户规则指回「设置 → 权限与安全」。
import { describe, expect, it } from 'vitest';
import {
  formatMailSendBlockedReceipt,
  formatSessionTaskDeliveryFailure,
} from '../../../../src/shared/constants/sessionCommandCenter';
import { connectorPresetsEn, connectorPresetsZh } from '../../../../src/renderer/i18n/connectorPresets';

describe('mail_send_blocked 回执', () => {
  it.each([
    ['zh', '能力中心 > 连接器 > 邮件', '「发送邮件」', '「阻止」', '要继续的话，请把它改成「每次询问」，再让我重试'],
    ['en', 'Capability Hub > Connectors > Mail', '"Send an email"', '"Block"', 'to go ahead, change it to "Ask every time", then ask me to try again'],
  ] as const)('%s：说清是哪个操作设为了阻止、去哪改、改完怎么继续（后台任务默认在聊天里跑）', (locale, location, action, block, next) => {
    const receipt = formatSessionTaskDeliveryFailure('mail_send_blocked', locale) ?? '';
    expect(receipt).toContain(location);
    expect(receipt).toContain(action);
    expect(receipt).toContain(block);
    expect(receipt).toContain(next);
    expect(receipt).not.toMatch(/Permissions & security|权限与安全|mail_send|「允许」|"Allow"|下次运行|next run/);
  });

  it.each([
    ['zh', '改成「每次询问」后，下次运行到这一步会停下来请你批准', '再让我重试'],
    ['en', 'after you change it to "Ask every time", the next run will pause at this step and wait for your approval', 'ask me to try again'],
  ] as const)('%s：定时任务里被「阻止」，回执说改完后下次运行会怎样', (locale, nextRun, chatOnly) => {
    const receipt = formatMailSendBlockedReceipt(locale, 'unattended');
    expect(receipt).toContain(nextRun);
    expect(receipt).not.toContain(chatOnly);
    expect(receipt).not.toMatch(/Permissions & security|权限与安全|mail_send/);
  });

  it.each([
    ['zh', '「设置 → 权限与安全」'],
    ['en', 'Settings → Permissions & security'],
  ] as const)('%s：其他用户规则拦下发信时指回权限设置，不说连接器开关', (locale, settings) => {
    const receipt = formatMailSendBlockedReceipt(locale, 'rule');
    expect(receipt).toContain(settings);
    expect(receipt).not.toMatch(/能力中心|Capability Hub|「阻止」|"Block"|mail_send/);
  });

  it('按宿主写下的那句取同一说法，换成界面语言；认不出时用聊天那句', () => {
    for (const by of ['chat', 'unattended', 'rule'] as const) {
      for (const [from, to] of [['zh', 'en'], ['en', 'zh'], ['zh', 'zh']] as const) {
        const stored = formatMailSendBlockedReceipt(from, by);
        expect(formatSessionTaskDeliveryFailure('mail_send_blocked', to, stored), `${by} ${from}→${to}`).toBe(formatMailSendBlockedReceipt(to, by));
      }
    }
    expect(formatSessionTaskDeliveryFailure('mail_send_blocked', 'en', 'unrelated text')).toBe(formatMailSendBlockedReceipt('en', 'chat'));
    // 其他判决不看宿主那句。
    expect(formatSessionTaskDeliveryFailure('approval_timeout', 'en', formatMailSendBlockedReceipt('zh', 'rule')))
      .toBe(formatSessionTaskDeliveryFailure('approval_timeout', 'en'));
  });

  it('回执里的操作名与档位词就是连接器页开关上的字', () => {
    const zh = formatSessionTaskDeliveryFailure('mail_send_blocked', 'zh') ?? '';
    const en = formatSessionTaskDeliveryFailure('mail_send_blocked', 'en') ?? '';
    expect(zh).toContain(`「${connectorPresetsZh.levels.block}」`);
    expect(zh).toContain(`「${connectorPresetsZh.levels.ask}」`);
    expect(en).toContain(`"${connectorPresetsEn.levels.block}"`);
    expect(en).toContain(`"${connectorPresetsEn.levels.ask}"`);
  });
});
