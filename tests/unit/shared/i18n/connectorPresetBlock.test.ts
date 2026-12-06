// N-CONNECTOR-PRESET-BLOCK-EXPLAIN：后台任务回执（mail_send_blocked）用的是连接器「阻止」那同一句话，
// 指回能力中心 > 连接器 > 邮件，并说明改成「每次询问」后下次运行会在发送这一步停下来等批准。
import { describe, expect, it } from 'vitest';
import { formatSessionTaskDeliveryFailure } from '../../../../src/shared/constants/sessionCommandCenter';
import { connectorPresetsEn, connectorPresetsZh } from '../../../../src/renderer/i18n/connectorPresets';

describe('mail_send_blocked 回执', () => {
  it.each([
    ['zh', '能力中心 > 连接器 > 邮件', '「发送邮件」', '「阻止」', '改成「每次询问」后，下次运行到这一步会停下来等你批准'],
    ['en', 'Capability Hub > Connectors > Mail', '"Send an email"', '"Block"', 'after you change it to "Ask every time", the next run will pause at this step and wait for your approval'],
  ] as const)('%s：说清是哪个操作设为了阻止、去哪改、改完下次会怎样', (locale, location, action, block, nextRun) => {
    const receipt = formatSessionTaskDeliveryFailure('mail_send_blocked', locale) ?? '';
    expect(receipt).toContain(location);
    expect(receipt).toContain(action);
    expect(receipt).toContain(block);
    expect(receipt).toContain(nextRun);
    expect(receipt).not.toMatch(/Permissions & security|权限与安全|mail_send|「允许」|"Allow"/);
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
