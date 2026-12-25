// N-FIX-UI-RAW-TOOL-NAMES-EXPOSED：host 通知/收件箱不得把内部工具名、原始命令露给用户
import { describe, expect, it } from 'vitest';
import { runCodeDeclaration } from '../../../src/host/tools/programmaticDeclaration';
import { externalApprovalFunction, mcpToolPartsLabel, permissionNotice, toolUserLabel } from '../../../src/shared/utils/toolUserLabel';

describe('toolUserLabel', () => {
  it('preserves structured MCP server names containing double underscores without splitting on __', () => {
    const parts = { server: 'github__staging', tool: 'close_deal' };
    expect(mcpToolPartsLabel(parts, 'zh')).toBe('Github Staging · 外部工具');
    expect(mcpToolPartsLabel(parts, 'en')).toBe('Github Staging · External tool');
    expect(externalApprovalFunction(parts)).toBe('close_deal');
  });

  it('names valid registered service slugs with repeated separators and preserves the approval function', () => {
    const tool = 'mcp__team--crm__close_deal';
    expect(toolUserLabel(tool, 'zh')).toBe('Team Crm · 外部工具');
    expect(toolUserLabel(tool, 'en')).toBe('Team Crm · External tool');
    expect(externalApprovalFunction(tool)).toBe('close_deal');
  });
  it('keeps invalid names neutral but makes complete references inspectable on approval', () => {
    const tool = 'mcp__acme crm__close_deal';
    expect(toolUserLabel(tool, 'zh')).toBe('外部工具');
    expect(toolUserLabel(tool, 'en')).toBe('External tool');
    expect(externalApprovalFunction(tool)).toBe(tool);
    expect(externalApprovalFunction('mcp__broken')).toBeUndefined();
  });
  it.each(['approval', 'parked', 'first_wake', 'role_wake'] as const)(
    'omits English session names from Chinese %s notices without losing the action or instructions',
    context => {
      const name = 'Review Q4 budget';
      expect(permissionNotice('Bash', 'zh', context, name)).toEqual(permissionNotice('Bash', 'zh', context));
      expect(permissionNotice('Bash', 'en', context, name).title).toBe('Approval needed: Review Q4 budget');
    },
  );

  it.each([
    ['DocEdit', '编辑文档', 'Edit document'],
    ['excel_generate', '导出表格', 'Export spreadsheet'],
    ['docx_generate', '生成文档', 'Create document'],
    ['Bash', '运行命令', 'Run command'],
    ['mail_send', '邮件：发送', 'Mail: send an email'],
  ])('%s labels name the action in zh/en without tool ids', (tool, zh, en) => {
    expect(toolUserLabel(tool, 'zh')).toContain(zh);
    expect(toolUserLabel(tool, 'en')).toContain(en);
    for (const locale of ['zh', 'en'] as const) {
      expect(toolUserLabel(tool, locale)).not.toContain(tool);
    }
    expect(toolUserLabel(tool, 'en')).not.toMatch(/[\u3400-\u9fff]/);
  });
  // The parent's own approval names the script run: read-only children never make the parent a read.
  it('names the run_code parent as a script run in labels and approval notices', () => {
    expect(toolUserLabel(runCodeDeclaration.name, 'zh')).toBe('运行脚本');
    expect(toolUserLabel(runCodeDeclaration.name, 'en')).toBe('Run a script');
    expect(permissionNotice(runCodeDeclaration.name, 'zh').body).toBe('等你确认：运行脚本');
    expect(permissionNotice(runCodeDeclaration.name, 'en').body).toBe('Needs your approval: Run a script');
  });
  // 浏览器插件注册的工具名（Browser / browser_navigate）；回窗提醒和作废卡都经 toolUserLabel
  it('names the browser plugin tools in approval notifications instead of a generic action', () => {
    expect(toolUserLabel('Browser', 'zh')).toBe('浏览器操作');
    expect(toolUserLabel('browser_navigate', 'zh')).toBe('打开网页');
    expect(toolUserLabel('browser_navigate', 'en')).toBe('Open a web page');
    expect(permissionNotice('Browser', 'zh').body).toBe('等你确认：浏览器操作');
    expect(permissionNotice('Browser', 'en').body).toBe('Needs your approval: Browser action');
  });
  it('names the draft in both labels and approval notifications', () => {
    const tool = 'ProposeProjectMemory';
    expect(toolUserLabel(tool, 'zh')).toBe('保存记忆草稿');
    expect(toolUserLabel(tool, 'en')).toBe('Save memory draft');
    expect(permissionNotice(tool, 'zh').body).toBe('等你确认：保存记忆草稿');
    expect(permissionNotice(tool, 'en').body).toBe('Needs your approval: Save memory draft');
  });
  it('unknown and missing tools use a complete localized approval sentence', () => {
    expect(permissionNotice(undefined, 'en')).toEqual({ title: 'Approval needed', body: 'An action is waiting for your approval' });
    expect(permissionNotice('internal_tool', 'en').body).toBe('An action is waiting for your approval');
    expect(permissionNotice('internal_tool', 'zh').body).toBe('有一项操作等你确认');
    expect(permissionNotice('internal_tool', 'en', 'parked').body).toBe('An action is waiting for your approval. The task is paused. Open Agent Neo to review the unattended task.');
  });
  it('approval 与 parked 两档文案逐字节钉死（zh/en × 有无工具名）', () => {
    expect(permissionNotice('Bash', 'zh', 'approval')).toEqual({ title: '需要授权', body: '等你确认：运行命令' });
    expect(permissionNotice(undefined, 'zh', 'approval')).toEqual({ title: '需要授权', body: '有一项操作等你确认' });
    expect(permissionNotice('Bash', 'en', 'approval')).toEqual({ title: 'Approval needed', body: 'Needs your approval: Run command' });
    expect(permissionNotice(undefined, 'en', 'approval')).toEqual({ title: 'Approval needed', body: 'An action is waiting for your approval' });
    expect(permissionNotice('Bash', 'zh', 'parked')).toEqual({ title: '需要授权', body: '等你确认：运行命令。任务已暂停，到「自动化」→「运行记录」处理。' });
    expect(permissionNotice(undefined, 'zh', 'parked')).toEqual({ title: '需要授权', body: '有一项操作等你确认。任务已暂停，到「自动化」→「运行记录」处理。' });
    expect(permissionNotice('Bash', 'en', 'parked')).toEqual({ title: 'Approval needed', body: 'Needs your approval: Run command. The task is paused. Open Agent Neo to review the unattended task.' });
    expect(permissionNotice(undefined, 'en', 'parked')).toEqual({ title: 'Approval needed', body: 'An action is waiting for your approval. The task is paused. Open Agent Neo to review the unattended task.' });
  });
  it('内置工具给动作名，不露原名', () => {
    expect(toolUserLabel('Bash')).toBe('运行命令');
    expect(toolUserLabel('Write')).toBe('写入文件');
    expect(toolUserLabel('web_fetch')).toBe('网页抓取');
  });
  it('连接器工具给连接器名，外部工具给「外部工具」，未知给「操作」', () => {
    expect(toolUserLabel('mail_send')).toContain('邮件');
    expect(toolUserLabel('mcp__feishu__sendMessage')).toBe('Feishu · 外部工具'); // 未登记的服务只显示服务名和中性标签
    expect(toolUserLabel('some_internal_tool_v2')).toBe('操作');
    expect(toolUserLabel(undefined)).toBe('操作');
  });
  it('授权通知正文只含动作，不含原始工具名或命令', () => {
    const body = permissionNotice('Bash', 'zh').body;
    expect(body).toBe('等你确认：运行命令');
    expect(body).not.toMatch(/Bash|rm |npm/);
    expect(permissionNotice('mail_send', 'zh').body).not.toContain('mail_send');
    expect(permissionNotice(undefined, 'zh').body).toBe('有一项操作等你确认');
  });
  it('英文界面给英文动作名', () => {
    expect(toolUserLabel('Bash', 'en')).toBe('Run command');
    expect(toolUserLabel('mcp__x__y', 'en')).toBe('X · External tool');
    expect(toolUserLabel('some_internal_tool_v2', 'en')).toBe('Action');
    expect(toolUserLabel('Grep')).toBe('搜索内容');
  });
  it('目录连接器（飞书）写入给「在飞书创建日程」，不露 mcp__ / lark / 参数名', () => {
    const tool = 'mcp__lark__calendar_v4_calendarEvent_create';
    expect(toolUserLabel(tool)).toBe('在飞书创建日程');
    expect(toolUserLabel(tool, 'en')).toBe('Create an event in Feishu');
    expect(permissionNotice(tool, 'zh').body).toBe('等你确认：在飞书创建日程');
    expect(permissionNotice(tool, 'en').body).toBe('Needs your approval: Create an event in Feishu');
    for (const text of [toolUserLabel(tool), toolUserLabel(tool, 'en'), permissionNotice(tool, 'zh').body, permissionNotice(tool, 'en').body]) {
      expect(text).not.toMatch(/mcp__|lark|start_time|start time/i);
    }
  });
  it('目录连接器认不出的动作退到「写入/读取 + 连接器名」，绝不回落原名', () => {
    expect(toolUserLabel('mcp__lark__weird_thing_do')).toBe('写入飞书');
    expect(toolUserLabel('mcp__lark__weird_thing_do', 'en')).toBe('Write to Feishu');
    expect(toolUserLabel('mcp__lark__bitable_v1_appTable_list')).toBe('读取飞书');
  });
  it('CLI/原生连接器标签不变', () => {
    expect(toolUserLabel('mail_send')).toBe('邮件：发送邮件');
    expect(toolUserLabel('mail_send', 'en')).toBe('Mail: send an email');
  });
  it.each([
    ['terminal_write', '向终端输入', 'Type into terminal'],
    ['process_write', '向终端输入', 'Type into terminal'],
    ['process_submit', '向终端输入', 'Type into terminal'],
    ['Process', '管理终端进程', 'Manage terminal processes'],
    ['Terminal_Write', '向终端输入', 'Type into terminal'],
    ['terminal-write', '向终端输入', 'Type into terminal'],
  ])('%s names the terminal action in zh/en without the raw id', (tool, zh, en) => {
    expect(toolUserLabel(tool, 'zh')).toBe(zh);
    expect(toolUserLabel(tool, 'en')).toBe(en);
    expect(toolUserLabel(tool, 'zh')).not.toBe('操作');
    expect(toolUserLabel(tool, 'en')).not.toBe('Action');
    expect(permissionNotice(tool, 'zh').body).toBe(`等你确认：${zh}`);
    expect(permissionNotice(tool, 'en').body).toBe(`Needs your approval: ${en}`);
    for (const raw of ['terminal_write', 'process_write', 'process_submit', 'Process', 'Terminal_Write', 'terminal-write']) {
      expect(toolUserLabel(tool, 'zh')).not.toContain(raw);
      expect(toolUserLabel(tool, 'en')).not.toContain(raw);
      expect(permissionNotice(tool, 'zh').body).not.toContain(raw);
      expect(permissionNotice(tool, 'en').body).not.toContain(raw);
    }
  });
  it('names the MemoryWrite approval action in both languages', () => {
    expect(permissionNotice('MemoryWrite', 'zh').body).toBe('等你确认：保存到记忆');
    expect(permissionNotice('MemoryWrite', 'en').body).toBe('Needs your approval: Save to memory');
  });

  it('unmapped future tools stay 操作/Action', () => {
    expect(toolUserLabel('some_future_tool')).toBe('操作');
    expect(toolUserLabel('some_future_tool', 'en')).toBe('Action');
    expect(toolUserLabel('ppt_generate')).toBe('生成演示文稿');
    expect(toolUserLabel('spawn_agent', 'en')).toBe('Start a collaborating assistant');
  });
});
