import { describe, expect, it } from 'vitest';
import { en, zh } from '../../../src/renderer/i18n';
import { CONNECTOR_TOOL_NAMES } from '../../../src/shared/contract/workbenchTools';
import { toolUserLabel } from '../../../src/shared/utils/toolUserLabel';
import { getHumanToolLabel } from '../../../src/renderer/utils/toolHumanLabel';

describe('getHumanToolLabel', () => {
  it.each([
    ['mail', '邮件', 'Mail'],
    ['calendar', '日历', 'Calendar'],
    ['reminders', '提醒事项', 'Reminders'],
    ['tmeet', '腾讯会议', 'Tencent Meeting'],
  ])('connector %s 优先使用双语人话名', (connector, expectedZh, expectedEn) => {
    expect(getHumanToolLabel({
      connector,
      toolName: 'internal_tool_name',
      labels: zh.receiptPresentation.humanToolLabels,
    })).toBe(expectedZh);
    expect(getHumanToolLabel({
      connector,
      toolName: 'internal_tool_name',
      labels: en.receiptPresentation.humanToolLabels,
    })).toBe(expectedEn);
  });

  it.each([
    ['web_fetch', '网页抓取', 'Web fetch'],
    ['WebSearch', '联网搜索', 'Web search'],
    ['analyst · Read', '读取文件', 'Read file'],
    ['memory_search', '记忆检索', 'Memory search'],
  ])('常见工具 %s 使用双语人话名', (toolName, expectedZh, expectedEn) => {
    expect(getHumanToolLabel({
      toolName,
      labels: zh.receiptPresentation.humanToolLabels,
    })).toBe(expectedZh);
    expect(getHumanToolLabel({
      toolName,
      labels: en.receiptPresentation.humanToolLabels,
    })).toBe(expectedEn);
  });

  it.each([
    ['mcp__kdocs__sheet.update_range_data', '金山文档', 'Kingsoft Docs'],
    ['mcp_kdocs_search_files', '金山文档', 'Kingsoft Docs'],
    ['mcp__lark__calendar_v4_calendarEvent_list', '飞书', 'Feishu'],
    ['mcp__tencent-docs__create_doc', '腾讯文档', 'Tencent Docs'],
    ['mcp__amap__maps_weather', '高德地图', 'Amap'],
    ['mcp__github__search_code', 'GitHub', 'GitHub'],
    ['mcp__my-server__run', 'My Server', 'My Server'],
  ])('%s：目录连接器用目录里的双语名，已登记和不在目录里的保持原样', (toolName, expectedZh, expectedEn) => {
    expect(getHumanToolLabel({ toolName, labels: zh.receiptPresentation.humanToolLabels })).toBe(expectedZh);
    expect(getHumanToolLabel({ toolName, labels: en.receiptPresentation.humanToolLabels })).toBe(expectedEn);
  });

  it.each([
    ['zh', zh, '写入金山文档'],
    ['en', en, 'Write to Kingsoft Docs'],
  ] as const)('%s：调用方自带更具体的说法时不被目录名盖掉（权限列表的授权行）', (language, t, expected) => {
    const toolName = 'mcp__kdocs__sheet.update_range_data';
    expect(getHumanToolLabel({
      toolName, labels: t.receiptPresentation.humanToolLabels, fallback: () => toolUserLabel(toolName, language),
    })).toBe(expected);
  });

  it('未知工具复用 getToolDisplayName 兜底且永不空白', () => {
    expect(getHumanToolLabel({
      toolName: 'brand_new_tool',
      labels: zh.receiptPresentation.humanToolLabels,
    })).toBe('brand_new_tool');
    expect(getHumanToolLabel({
      toolName: '',
      labels: zh.receiptPresentation.humanToolLabels,
    })).toBe('工具');
  });

  it('fail-loud：连接器注册表里的每个工具都必须脱离内部名', () => {
    const missing = Object.entries(CONNECTOR_TOOL_NAMES).flatMap(([connector, toolNames]) => (
      toolNames
        .filter((toolName) => getHumanToolLabel({
          toolName,
          labels: zh.receiptPresentation.humanToolLabels,
        }) === toolName)
        .map((toolName) => `${connector}:${toolName}`)
    ));

    expect(missing, `连接器工具缺少人话标签：${missing.join(', ')}`).toEqual([]);
  });

  it('Bash/Write/Edit 不进共享映射：审批记录靠 connectorLabel !== request.tool 去重前缀', () => {
    for (const toolName of ['Bash', 'Write', 'Edit']) {
      expect(getHumanToolLabel({
        toolName,
        labels: zh.receiptPresentation.humanToolLabels,
      })).toBe(toolName);
    }
  });
});
