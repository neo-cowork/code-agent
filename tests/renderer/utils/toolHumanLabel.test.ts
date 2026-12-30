import { describe, expect, it } from 'vitest';
import { en, zh } from '../../../src/renderer/i18n';
import { CONNECTOR_TOOL_NAMES } from '../../../src/shared/contract/workbenchTools';
import { resolveToolUserLabel, toolUserLabel } from '../../../src/shared/utils/toolUserLabel';
import { humanizeInternalText } from '../../../src/shared/humanizeInternalText';
import { approvalMcpLabel } from '../../../src/renderer/components/PermissionDialog/approvalText';
import { getHumanToolLabel } from '../../../src/renderer/utils/toolHumanLabel';

describe.each([['zh', zh, 1], ['en', en, 2]] as const)('shared tool wording (%s)', (language, copy, index) => {
  const names = [
    ['mcp__kdocs__sheet.update_range_data', '写入金山文档', 'Write to Kingsoft Docs'],
    ['mcp__cua-driver__click', '电脑操作', 'Computer action'],
    ['mcp__acme-crm__close_deal', 'Acme Crm · 外部工具', 'Acme Crm · External tool'],
    ['mcp__acme.crm__close_invoice', 'Acme.crm · 外部工具', 'Acme.crm · External tool'],
    ['mcp__broken', '外部工具', 'External tool'],
    ['mcp__', '外部工具', 'External tool'],
    ['MemoryWrite', '保存到记忆', 'Save to memory'],
    ['http_request', '网络请求', 'Network request'],
  ] as const;
  it.each(names)('uses the same vocabulary for %s', (...fixture) => {
    const [toolName] = fixture;
    const label = fixture[index];
    expect(resolveToolUserLabel(toolName, language)).toBe(label);
    expect(toolUserLabel(toolName, language)).toBe(label);
    expect(getHumanToolLabel({ toolName, labels: copy.receiptPresentation.humanToolLabels })).toBe(label);
    expect(approvalMcpLabel(toolName, language)).toBe(toolName.startsWith('mcp__') ? label : undefined);
    expect(humanizeInternalText(`(${toolName}).`, language).text).toBe(`(${label}).`);
  });

  it.each([
    'Process the Plan and finish the Task.',
    'Fix readFile and update `taskList`.',
    '修复 readFile 报错，再修改 `taskList` 组件。',
    'MemoryWrite.md and http_request.json',
    'Open ~/notes/MemoryWrite or docs/http_request.',
    String.raw`Open C:\notes\MemoryWrite or Windows\http_request.`,
    'Run `printf "%s" MemoryWrite` from the project.',
    'https://example.test/mcp__kdocs__sheet.update_range_data?method=http_request',
    '$ printf "%s\\n" MemoryWrite http_request',
    '```bash\nprintf "%s" mcp__acme-crm__close_deal\n```',
  ])('leaves non-tool text literal: %s', (input) => {
    expect(humanizeInternalText(input, language).text).toBe(input);
  });
});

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
    ['mcp__kdocs__sheet.update_range_data', '写入金山文档', 'Write to Kingsoft Docs'],
    ['mcp_kdocs_search_files', '读取金山文档', 'Read from Kingsoft Docs'],
    ['mcp__lark__calendar_v4_calendarEvent_list', '在飞书查看日程', 'View events in Feishu'],
    ['mcp__tencent-docs__create_doc', '腾讯文档', 'Tencent Docs'],
    ['mcp__amap__maps_weather', '高德地图', 'Amap'],
    ['mcp__github__search_code', 'GitHub', 'GitHub'],
    ['mcp__my-server__run', 'My Server · 外部工具', 'My Server · External tool'],
  ])('%s：目录连接器沿用目录用语，未登记的只显示服务名和中性标签', (toolName, expectedZh, expectedEn) => {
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

  it('未知工具使用中性标签且永不空白', () => {
    expect(getHumanToolLabel({
      toolName: 'History',
      labels: zh.receiptPresentation.humanToolLabels,
    })).toBe('历史对话');
    expect(getHumanToolLabel({
      toolName: 'History',
      labels: en.receiptPresentation.humanToolLabels,
    })).toBe('past conversations');
    expect(getHumanToolLabel({
      toolName: 'brand_new_tool',
      labels: zh.receiptPresentation.humanToolLabels,
    })).toBe('工具');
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
