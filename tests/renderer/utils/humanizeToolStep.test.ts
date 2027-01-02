import { describe, expect, it } from 'vitest';
import {
  usableBashDescription,
  humanizeToolStep,
  humanizeToolGroupLabel,
  isInternalStreamTool,
  getToolFilePath,
} from '../../../src/renderer/utils/humanizeToolStep';
import { humanizeInterruptedToolAction } from '../../../src/renderer/utils/streamInterruptionPresentation';
import { runCodeDeclaration } from '../../../src/host/tools/programmaticDeclaration';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

describe('usableBashDescription', () => {
  it('filters rm after cd but keeps plain copy', () => {
    const command = 'cd /tmp && rm -v a.tmp b.tmp';
    expect(usableBashDescription('Bash', { command, description: '用 rm 删除临时文件' }, zh)).toBeUndefined();
    const description = '删除两个临时文件';
    expect(usableBashDescription('Bash', { command, description }, zh)).toBe(description);
  });

  it.each(['||', ';', '|', '|&', '&', '\n'])('checks basenames after %j', separator => {
    const command = 'cd /tmp' + separator + '/bin/rm a.tmp';
    expect(usableBashDescription('bash', { command, description: 'Delete with rm' }, en)).toBeUndefined();
  });
});

describe('project-memory draft step', () => {
  it.each([
    ['pending-approval', '请求保存项目记忆草稿', 'Request to save a project-memory draft'],
    ['running', '正在保存项目记忆草稿', 'Saving a project-memory draft'],
    ['completed', '保存了项目记忆草稿', 'Saved a project-memory draft'],
    ['failed', '保存项目记忆草稿未成功', 'Could not save a project-memory draft'],
  ] as const)('names the draft in both languages when %s', (status, expectedZh, expectedEn) => {
    const args = { topic: 'purpose', content: 'Summarizes daily rainfall readings.' };
    expect(humanizeToolStep('ProposeProjectMemory', args, zh, undefined, status)).toBe(expectedZh);
    expect(humanizeToolStep('ProposeProjectMemory', args, en, undefined, status)).toBe(expectedEn);
  });

  it('does not call a same-key call saved: the host returned the existing memory without writing', () => {
    const args = { topic: 'conventions', content: 'Write amounts in plain sentences.' };
    // proposeProjectMemory.ts: same project + topic returns `meta: { outcome: 'exists', id, topic, status }`.
    const meta = (outcome: string, status: string) => ({
      resultMetadata: { outcome, id: 'initmem_5f0c2b8a', topic: 'conventions', status, executionStarted: true, userApproved: true },
    });
    for (const status of ['active', 'candidate']) {
      expect(humanizeToolStep('ProposeProjectMemory', args, zh, undefined, 'completed', undefined, meta('exists', status))).toBe('项目记忆已存在，未覆盖');
      expect(humanizeToolStep('ProposeProjectMemory', args, en, undefined, 'completed', undefined, meta('exists', status))).toBe('Project memory already exists; not overwritten');
    }
    expect(humanizeToolStep('ProposeProjectMemory', args, zh, undefined, 'completed', undefined, meta('written', 'candidate'))).toBe('保存了项目记忆草稿');
    expect(humanizeToolStep('ProposeProjectMemory', args, en, undefined, 'completed', undefined, meta('written', 'candidate'))).toBe('Saved a project-memory draft');
  });
});

describe('event reply step', () => {
  it.each([
    ['pending-approval', '请求回复消息', 'Request to reply to a message'],
    ['running', '正在处理回复', 'Processing the reply'],
    ['completed', '已处理回复', 'Processed the reply'],
    ['failed', '处理回复未成功', 'Could not process the reply'],
  ] as const)('shows the localized %s label without implying delivery', (status, expectedZh, expectedEn) => {
    const args = { text: 'RR51-PONG', event_id: 'event-1' };
    expect(humanizeToolStep('reply_to_event', args, zh, undefined, status)).toBe(expectedZh);
    expect(humanizeToolStep('reply_to_event', args, en, undefined, status)).toBe(expectedEn);
  });
});

describe('run_code step', () => {
  const stepLabel = runCodeDeclaration.stepLabel?.default;
  const args = { code: 'return 1;', purpose: 'count' };

  it.each([
    ['pending-approval', '请求运行脚本', 'Request to run a script'],
    ['running', '正在运行脚本', 'Running a script'],
    ['completed', '运行了脚本', 'Ran a script'],
    ['failed', '运行脚本未成功', 'Could not run a script'],
  ] as const)('names the script run in both languages when %s', (status, expectedZh, expectedEn) => {
    expect(humanizeToolStep(runCodeDeclaration.name, args, zh, undefined, status, stepLabel)).toBe(expectedZh);
    expect(humanizeToolStep(runCodeDeclaration.name, args, en, undefined, status, stepLabel)).toBe(expectedEn);
  });

  it('an interrupted run shows the bare intent: no terminal verb and no code body on the row', () => {
    expect(humanizeInterruptedToolAction({ name: runCodeDeclaration.name, arguments: args, stepLabel }, zh)).toBe('运行脚本');
    expect(humanizeInterruptedToolAction({ name: runCodeDeclaration.name, arguments: args, stepLabel }, en)).toBe('Run a script');
  });
});

describe('humanizeToolStep — per-category snapshots (zh)', () => {
  it.each([
    [zh, '读取了 逐字稿.txt', '查看了目录', '查看了 …/neo/workspace 目录'],
    [en, 'Read 逐字稿.txt', 'Viewed a directory', 'Viewed …/neo/workspace'],
  ] as const)('keeps internal workspace segments out of the default read and folder labels', (t, read, list, description) => {
    const path = '/var/isolated/neo/workspace';
    expect.soft(humanizeToolStep('Read', { file_path: `${path}/逐字稿.txt` }, t)).toBe(read);
    expect.soft(humanizeToolStep('ListDirectory', { path }, t, description)).toBe(list);
  });

  it('read: absolute path uses the filename', () => {
    expect(humanizeToolStep('Read', { file_path: '/Users/me/project/docs/报告.md' }, zh))
      .toBe('读取了 报告.md');
  });

  it('read: fallback with no path', () => {
    expect(humanizeToolStep('Read', {}, zh)).toBe('读取了一个文件');
  });

  it('write', () => {
    expect(humanizeToolStep('Write', { file_path: 'notes.md' }, zh)).toBe('写入了 notes.md');
  });

  it('edit', () => {
    expect(humanizeToolStep('Edit', { file_path: 'src/index.ts' }, zh)).toBe('编辑了 src/index.ts');
  });

  it('bash: uses localized narration without command preview', () => {
    expect(humanizeToolStep('Bash', { command: 'ls src/' }, zh)).toBe('运行了一条命令');
  });

  it('bash: uses trusted localized narration instead of model shortDescription', () => {
    expect(humanizeToolStep('Bash', { command: 'ls src/' }, zh, '列出源码目录')).toBe('运行了一条命令');
  });

  it('bash: usable arguments.description is the row text', () => {
    expect(humanizeToolStep('Bash', { command: 'ls src/', description: '列出源码目录' }, zh))
      .toBe('列出源码目录');
  });

  // 2026-11-13 owner decision: command details belong in explicit inspection, not timeline labels.
  it('terminal_write: keeps command text out of the timeline row', () => {
    expect(humanizeToolStep('terminal_write', { input: 'grok ask "hi"' }, zh))
      .toBe('运行了一条命令');
  });

  it('search: Grep pattern', () => {
    expect(humanizeToolStep('Grep', { pattern: 'TODO' }, zh)).toBe('搜索了 TODO');
  });

  it('search: Glob pattern', () => {
    expect(humanizeToolStep('Glob', { pattern: '**/*.ts' }, zh)).toBe('查找了 .ts 文件');
  });

  it('listDir', () => {
    expect(humanizeToolStep('list_directory', { path: '/Users/me/project/src/renderer' }, zh))
      .toBe('查看了目录');
  });

  it('webSearch', () => {
    expect(humanizeToolStep('WebSearch', { query: '飞书 MCP' }, zh)).toBe('搜索了网页 飞书 MCP');
  });

  it('webFetch', () => {
    expect(humanizeToolStep('WebFetch', { url: 'https://example.com/docs' }, zh))
      .toBe('打开了 https://example.com/docs');
  });

  it('mcp: generic server/tool', () => {
    expect(humanizeToolStep('mcp__github__create_issue', {}, zh))
      .toBe('通过 github 创建了内容');
  });

  it('mcp: legacy single-underscore naming', () => {
    expect(humanizeToolStep('mcp_exa_search', {}, zh)).toBe('通过 exa 查询了信息');
  });

  it('mcp channel: lark message send', () => {
    expect(humanizeToolStep('mcp__lark__im_v1_message_create', {}, zh))
      .toBe('在飞书发了一条消息');
  });

  it('mcp channel: non-messaging lark tool names the catalog connector, never the raw id', () => {
    expect(humanizeToolStep('mcp__lark__calendar_v4_event_list', {}, zh))
      .toBe('已读取飞书');
  });

  it('subagent spawn: with description', () => {
    expect(humanizeToolStep('spawn_agent', { description: '核对发版清单' }, zh))
      .toBe('启动了代理 — 核对发版清单');
  });

  it('subagent spawn: fallback with no description', () => {
    expect(humanizeToolStep('Task', {}, zh)).toBe('启动了一个代理');
  });

  it('subagent message', () => {
    expect(humanizeToolStep('agent_message', {}, zh)).toBe('正在跟代理说话');
  });

  it('agent conversation uses the peer name from caller-provided arguments', () => {
    expect(humanizeToolStep('teammate', { name: '研究代理' }, zh)).toBe('正在跟 研究代理 说话');
    expect(humanizeToolStep('send_input', { agentId: '审阅代理' }, zh)).toBe('正在跟 审阅代理 说话');
  });

  it('delegate_task: uses args.description when present', () => {
    expect(humanizeToolStep('delegate_task', { description: '统计三个配置文件行数' }, zh))
      .toBe('派出后台任务：统计三个配置文件行数');
  });

  it('delegate_task: falls back without args.description', () => {
    expect(humanizeToolStep('delegate_task', {}, zh)).toBe('派出后台任务');
  });

  it('delegate_task: uses the current schema title when description is absent', () => {
    expect(humanizeToolStep('delegate_task', { title: '统计配置文件' }, zh))
      .toBe('派出后台任务：统计配置文件');
  });

  it('task_status: has a stable progress template', () => {
    expect(humanizeToolStep('task_status', {}, zh)).toBe('查看后台任务进度');
  });

  it('todo', () => {
    expect(humanizeToolStep('todo_write', { todos: [] }, zh)).toBe('更新了待办清单');
  });

  it('plan update', () => {
    expect(humanizeToolStep('plan_update', {}, zh)).toBe('更新了计划');
  });

  it('plan read', () => {
    expect(humanizeToolStep('plan_read', {}, zh)).toBe('查看了计划');
  });

  it('skill (lowercase): uses skill name', () => {
    expect(humanizeToolStep('skill', { skill: 'lark-doc' }, zh)).toBe('使用了技能 lark-doc');
  });

  it('Skill (PascalCase schema name): reads command arg', () => {
    expect(humanizeToolStep('Skill', { command: 'frontend-slides' }, zh))
      .toBe('使用了技能 frontend-slides');
  });

  it('TaskManager: human verb, never the internal tool name on the main line', () => {
    const line = humanizeToolStep('TaskManager', { action: 'update', taskId: '1' }, zh);
    expect(line).toBe('更新了任务');
    expect(line).not.toMatch(/TaskManager/i);
  });

  it('ToolSearch: detail wording only; never leaks ToolSearch as "使用了 …"', () => {
    const line = humanizeToolStep('ToolSearch', { query: 'browser' }, zh);
    expect(line).toBe('查找了可用工具');
    expect(line).not.toMatch(/ToolSearch/i);
    expect(line).not.toMatch(/使用了/);
  });

  it('screenshot', () => {
    expect(humanizeToolStep('screenshot', {}, zh)).toBe('截了一张图');
  });

  it('askUser', () => {
    expect(humanizeToolStep('AskUserQuestion', { question: '要继续吗？' }, zh)).toBe('向你提了一个问题');
  });

  it('memory store', () => {
    expect(humanizeToolStep('memory_store', {}, zh)).toBe('记住了一条信息');
  });

  it('memory search', () => {
    expect(humanizeToolStep('memory_search', {}, zh)).toBe('搜索了记忆');
  });

  // 未识别工具没有用户语义，原始 id 只留在展开明细的次级小字。
  it('unknown tool: 确实推不出动作时使用中性兜底', () => {
    const line = humanizeToolStep('some_future_tool', {}, zh);
    expect(line).toBe('执行了工具操作');
    expect(line).not.toContain('some_future_tool');
  });

  it('unknown tool failed: 失败行主文案不暴露工具名', () => {
    const line = humanizeToolStep('MemoryWrite', { action: 'write', filename: 'x.md' }, zh, undefined, 'failed');
    expect(line).toBe('创建内容未成功');
    expect(line).not.toContain('MemoryWrite');
  });

  it('unknown tool failed (en): 失败行主文案不暴露工具名', () => {
    expect(humanizeToolStep('MemoryWrite', {}, en, undefined, 'failed')).toBe('Could not run the tool operation');
  });

  // 钉住原规矩：isInternalStreamTool 命中的纯内部动作（ToolSearch）仍不带内部名进主行。
  it('internal stream tool: 兜底仍不暴露内部名', () => {
    for (const name of ['ToolSearch', 'tool_search']) {
      expect(isInternalStreamTool(name)).toBe(true);
      const line = humanizeToolStep(name, {}, zh);
      expect(line).not.toContain(name);
    }
  });

  it('shortDescription wins over the template when it matches the UI language', () => {
    expect(humanizeToolStep('some_future_tool', {}, zh, '做了一件事')).toBe('做了一件事');
  });

  it.each([
    ['tmeetMeetingList', { scope: 'upcoming' }, 'tmeetMeetingListUpcoming', '查了待开始/进行中的会议'],
    ['tmeetMeetingList', { scope: 'ended' }, 'tmeetMeetingListEnded', '查了近 30 天已结束的会议'],
    ['tmeetMeetingCreate', {}, 'tmeetMeetingCreate', '创建了一场会议'],
    ['tmeetMeetingSearch', {}, 'tmeetMeetingSearch', '搜索了会议'],
    ['tmeetRecordList', {}, 'tmeetRecordList', '查了腾讯会议录制'],
    ['tmeetRecordRead', {}, 'tmeetRecordRead', '读了腾讯会议转写和纪要'],
    ['feishuMinutesSearch', {}, 'feishuMinutesSearch', '搜了飞书妙记'],
    ['feishuMinutesRead', {}, 'feishuMinutesRead', '读了一条飞书妙记'],
    ['meeting_records', {}, 'meetingRecords', '查了会议记录'],
  ] as const)('schema stepLabel: %s 使用本地化人话句', (name, args, stepLabel, expected) => {
    expect(humanizeToolStep(name, args, zh, 'Use internal tool', 'completed', stepLabel)).toBe(expected);
  });

  it.each([
    ['tmeetMeetingCreate', {}, 'tmeetMeetingCreate', '创建会议未成功'],
    ['tmeetMeetingSearch', {}, 'tmeetMeetingSearch', '搜索会议未成功'],
    ['mcp__github__create_issue', {}, undefined, '通过 github 创建内容未成功'],
    ['mcp__lark__im_v1_message_create', {}, undefined, '在飞书发消息未成功'],
    ['Read', { file_path: 'report.md' }, undefined, '读取 report.md 未成功'],
    ['Bash', { command: 'npm test' }, undefined, '运行命令未成功'],
    ['todo_write', {}, undefined, '更新待办清单未成功'],
  ] as const)('failed %s 使用未遂式，不声称动作已经完成', (name, args, stepLabel, expected) => {
    expect(humanizeToolStep(name, args, zh, '执行了这个动作', 'failed', stepLabel)).toBe(expected);
  });

  it('failed 类目忽略模型写成过去时的 shortDescription', () => {
    expect(humanizeToolStep('WebFetch', { url: 'https://example.com' }, zh, '打开了网页', 'failed'))
      .toBe('打开 https://example.com 未成功');
  });

  it('failed 类目在英文界面也使用 intent phrasing', () => {
    expect(humanizeToolStep('mcp__lark__im_v1_message_create', {}, en, 'Sent the message', 'failed'))
      .toBe('Could not send a message in Lark');
    expect(humanizeToolStep('Bash', { command: 'npm test' }, en, undefined, 'failed'))
      .toBe('Could not run a command');
  });

  it.each([
    ['Write', { file_path: 'notes.md' }, '写入 notes.md 未成功'],
    ['Edit', { file_path: 'src/index.ts' }, '编辑 src/index.ts 未成功'],
    ['Grep', { pattern: 'TODO' }, '搜索 TODO 未成功'],
    ['list_directory', { path: 'src' }, '查看 src 目录未成功'],
    ['WebSearch', { query: 'Neo' }, '联网搜索 Neo 未成功'],
    ['spawn_agent', { description: '核对清单' }, '启动代理未成功 — 核对清单'],
    ['wait_agent', {}, '给代理发消息未成功'],
    ['teammate', { name: '劳拉' }, '联系 劳拉 未成功'],
    ['delegate_task', { description: '核对清单' }, '派出后台任务未成功：核对清单'],
    ['task_status', {}, '查看后台任务进度未成功'],
    ['steer_task', {}, '调整后台任务未成功'],
    ['cancel_task', {}, '取消后台任务未成功'],
    ['plan_update', {}, '更新计划未成功'],
    ['plan_read', {}, '查看计划未成功'],
    ['TaskManager', {}, '更新任务未成功'],
    ['Skill', { command: 'lark-doc' }, '使用技能 lark-doc 未成功'],
    ['screenshot', {}, '截图未成功'],
    ['computer_use', { action: 'click', selector: '#save' }, '操作电脑未成功 · #save'],
    ['browser_action', { action: 'click', selector: '#save' }, '操作浏览器未成功 · #save'],
    ['AskUserQuestion', {}, '向你提问未成功'],
    ['memory_store', {}, '保存记忆未成功'],
    ['memory_search', {}, '搜索记忆未成功'],
    ['ToolSearch', {}, '查找可用工具未成功'],
    ['some_future_tool', {}, '执行工具操作未成功'],
  ] as const)('failed category matrix: %s', (name, args, expected) => {
    expect(humanizeToolStep(name, args, zh, undefined, 'failed')).toBe(expected);
  });

  // ai-review #1693 第四轮：连接器类动作会在包完 intentWrap 之后再追加 ` · <操作目标>`，
  // 终态词被顶到中间；只看整串首尾就剥不掉，一行里于是出现两个终态。
  it('带操作目标的中断动作也要剥掉终态词（终态由状态行统一给）', () => {
    const text = humanizeInterruptedToolAction({
      name: 'browser_action',
      arguments: { action: 'click', selector: '#save' },
    }, zh);
    expect(text).not.toContain('未成功');
    expect(text).toContain('#save');
  });

  it('interrupted 连接器和 MCP 复用同一套意图式', () => {
    expect(humanizeInterruptedToolAction({
      name: 'tmeetMeetingCreate',
      arguments: {},
      stepLabel: 'tmeetMeetingCreate',
    }, zh)).toBe('创建会议');
    expect(humanizeInterruptedToolAction({
      name: 'mcp__github__create_issue',
      arguments: {},
    }, zh)).toBe('通过 github 创建内容');
  });
});

// 模型自写的 shortDescription 语种不受控（工具 schema 的示例本身就是英文），
// 中文界面上原样上屏会被 CSS 截成半句英文。语种不一致时必须退回本地化模板。
describe('humanizeToolStep — shortDescription 语种不符时退回模板', () => {
  it('中文界面拒绝英文 shortDescription，走模板', () => {
    expect(humanizeToolStep('Write', { file_path: 'gear.txt' }, zh, 'Create gear.txt with gear list'))
      .toBe('写入了 gear.txt');
  });

  it('中文界面下未识别的工具退回中文兜底', () => {
    expect(humanizeToolStep('some_future_tool', {}, zh, 'Did something'))
      .toBe('执行了工具操作');
  });

  it('英文界面拒绝中文 shortDescription，走模板', () => {
    expect(humanizeToolStep('Write', { file_path: 'gear.txt' }, en, '创建 gear.txt 齿轮清单'))
      .toBe('Wrote gear.txt');
  });

  it('中英混排只要带汉字就算中文界面可用', () => {
    expect(humanizeToolStep('Write', { file_path: 'gear.txt' }, zh, '打开 Baidu 搜索 Claude'))
      .toBe('打开 Baidu 搜索 Claude');
  });
});

describe('humanizeToolStep — en locale parity', () => {
  it('renders the same categories in English', () => {
    expect(humanizeToolStep('Read', { file_path: 'report.md' }, en)).toBe('Read report.md');
    expect(humanizeToolStep('Bash', { command: 'ls src/' }, en)).toBe('Ran a command');
    expect(humanizeToolStep('unknown_tool', {}, en)).toBe('Ran a tool operation');
    expect(humanizeToolStep('TaskManager', {}, en)).toBe('Updated tasks');
    expect(humanizeToolStep('mcp__lark__im_v1_message_create', {}, en)).toBe('Sent a message in Lark');
  });

  it('英文命令行也使用可信的本地化描述', () => {
    expect(humanizeToolStep('Bash', { command: 'ls src/' }, en, 'List the source directory'))
      .toBe('Ran a command');
  });
});

describe('humanizeToolStep — 写入动作四态', () => {
  it.each([
    ['pending-approval', '请求写入 notes.md'],
    ['running', '正在写入 notes.md'],
    ['completed', '写入了 notes.md'],
    ['failed', '写入 notes.md 未成功'],
  ] as const)('%s 使用对应动词形态', (status, expected) => {
    expect(humanizeToolStep('Write', { file_path: 'notes.md' }, zh, undefined, status)).toBe(expected);
  });

  it('英文四态与中文状态对齐', () => {
    expect(humanizeToolStep('Write', { file_path: 'notes.md' }, en, undefined, 'pending-approval')).toBe('Request to write notes.md');
    expect(humanizeToolStep('Write', { file_path: 'notes.md' }, en, undefined, 'running')).toBe('Writing notes.md');
    expect(humanizeToolStep('Write', { file_path: 'notes.md' }, en, undefined, 'failed')).toBe('Could not write notes.md');
  });
});

describe('humanizeToolGroupLabel', () => {
  it('aggregates adjacent tool calls into a bucketed overview', () => {
    expect(humanizeToolGroupLabel(['Read', 'Read', 'Bash'], zh))
      .toBe('查看了 2 次内容、运行了 1 条命令');
  });

  it('buckets mcp and subagent tools separately from explored/ran', () => {
    expect(humanizeToolGroupLabel(['mcp__github__create_issue', 'spawn_agent'], zh))
      .toBe('调用了 1 次工具、派发了 1 次代理任务');
  });

  it('TaskManager/todo land in planned bucket — never "使用了 N 次工具"', () => {
    const label = humanizeToolGroupLabel(['TaskManager', 'TaskManager', 'todo_write'], zh);
    expect(label).toBe('更新了 3 次任务');
    expect(label).not.toMatch(/使用了/);
    expect(label).not.toMatch(/TaskManager/i);
  });

  // 反例：TaskManager 不得出现在用户可见主行
  it('anti: TaskManager never appears in user-visible main-line group label', () => {
    const label = humanizeToolGroupLabel(['TaskManager', 'Bash'], zh);
    expect(label).toContain('更新了 1 次任务');
    expect(label).toContain('运行了 1 条命令');
    expect(label).not.toMatch(/TaskManager/i);
    expect(label).not.toMatch(/使用了/);
  });

  // 反例：ToolSearch 不进主流
  it('anti: ToolSearch is excluded from main-stream aggregate label', () => {
    expect(humanizeToolGroupLabel(['ToolSearch'], zh)).toBe('');
    expect(humanizeToolGroupLabel(['ToolSearch', 'ToolSearch'], zh)).toBe('');
    const mixed = humanizeToolGroupLabel(['Read', 'ToolSearch', 'Bash'], zh);
    expect(mixed).toBe('查看了 1 次内容、运行了 1 条命令');
    expect(mixed).not.toMatch(/ToolSearch/i);
    expect(mixed).not.toMatch(/查找了/);
  });

  it('unrecognized tools fall into the neutral "ran N steps" used bucket', () => {
    expect(humanizeToolGroupLabel(['some_future_tool', 'another_mystery'], zh))
      .toBe('执行了 2 个步骤');
  });

  it('todo + askUser split into planned + used buckets', () => {
    expect(humanizeToolGroupLabel(['todo_write', 'AskUserQuestion'], zh))
      .toBe('更新了 1 次任务、执行了 1 个步骤');
  });
});

describe('isInternalStreamTool / getToolFilePath', () => {
  it('marks ToolSearch as internal stream activity', () => {
    expect(isInternalStreamTool('ToolSearch')).toBe(true);
    expect(isInternalStreamTool('Read')).toBe(false);
    expect(isInternalStreamTool('TaskManager')).toBe(false);
  });

  it('extracts full file path for preview routing', () => {
    expect(getToolFilePath('Read', { file_path: '/Users/me/project/docs/report.md' }))
      .toBe('/Users/me/project/docs/report.md');
    expect(getToolFilePath('Bash', { command: 'ls' })).toBeNull();
  });
});


describe('file selection patterns use plain step copy', () => {
  it.each([undefined, 'Find files matching **/项目周报.md'])(
    'Glob **/项目周报.md zh with description %s',
    (description) => {
      expect(humanizeToolStep('Glob', { pattern: '**/项目周报.md' }, zh, description)).toBe('查找了 项目周报.md');
    },
  );
  it.each([undefined, 'Find files matching **/项目周报.md'])(
    'Glob **/项目周报.md en with description %s',
    (description) => {
      expect(humanizeToolStep('Glob', { pattern: '**/项目周报.md' }, en, description)).toBe('Looked for 项目周报.md');
    },
  );
  it.each([
    ['项目周报.md', '查找了 项目周报.md'],
    ['*.md', '查找了 .md 文件'],
  ])('keeps %s beyond the preview limit in zh Glob steps with a host description', (target, expected) => {
    const pattern = `**/${'directory/'.repeat(9)}${target}`;
    expect(humanizeToolStep('Glob', { pattern }, zh, `Find files matching ${pattern}`)).toBe(expected);
  });
  it('distinguishes bare queries from file selections without a description', () => {
    expect(humanizeToolStep('Glob', { pattern: '周报' }, zh)).toBe('搜索了 周报');
    expect(humanizeToolStep('Glob', { pattern: 'report' }, en)).toBe('Searched for report');
    expect(humanizeToolStep('Glob', { pattern: '周报.md' }, zh)).toBe('查找了 周报.md');
    expect(humanizeToolStep('Glob', { pattern: '**/README' }, en)).toBe('Looked for README');
  });
  it('names concrete files and keeps dollar replacements literal', () => {
    expect(humanizeToolStep('Glob', { pattern: '**/report.md' }, en)).toBe('Looked for report.md');
    expect(humanizeToolStep('glob', { pattern: '交接/**/$& 周报.md' }, zh)).toBe('查找了 $& 周报.md');
  });
  it('uses extension and browse copy under Unicode folders', () => {
    expect(humanizeToolStep('Glob', { pattern: '交接/**/*.md' }, zh)).toBe('查找了 .md 文件');
    expect(humanizeToolStep('Glob', { pattern: '**/交接/**' }, en)).toBe('Viewed files in the folder');
  });
  it('keeps Unicode content regexes in Grep searches', () => {
    expect(humanizeToolStep('Grep', { pattern: '错误.*超时' }, zh)).toBe('搜索了 错误.*超时');
  });
  it.each(['Glob', 'glob', 'Grep', 'grep'])('%s humanizes wildcard and file-glob patterns', (tool) => {
    expect(humanizeToolStep(tool, { pattern: '**/*' }, zh)).toBe('查看了文件夹里的文件');
    expect(humanizeToolStep(tool, { pattern: '**/*' }, en)).toBe('Viewed files in the folder');
    expect(humanizeToolStep(tool, { pattern: '**/*' }, en, 'Find files matching **/*')).toBe('Viewed files in the folder');
    expect(humanizeToolStep(tool, { pattern: '**/*.md' }, zh)).toBe('查找了 .md 文件');
    expect(humanizeToolStep(tool, { pattern: '*.md' }, en)).toBe('Looked for .md files');
    expect(humanizeToolStep(tool, { pattern: 'src/**/*.{ts,tsx}' }, zh)).toBe('查看了文件夹里的文件');
  });
  it('preserves ordinary searches and meaningful content regexes', () => {
    for (const pattern of ['meeting notes', 'TODO', 'error.*timeout', '(foo|bar)']) {
      expect(humanizeToolStep('Grep', { pattern }, zh)).toBe(`搜索了 ${pattern}`);
    }
  });
});

// ============================================================================
// N-FIX-STEP-ROW-GENERIC-TOOL-VERB-OFFICE-LISTDIR
// ListDirectory（schema 注册名）此前漏在 LISTDIR_TOOLS 分类表外，落「执行了工具操作」
// 兜底；Office 文档工具（excel/docx/ppt/pdf/chart 生成 + DocEdit）同样落兜底。
// 这里钉四态专句；注册表全量的「不落兜底」门见 toolStepRegistryVerbs.gate.test.ts。
// ============================================================================
describe('ListDirectory — schema 注册名复用 listDir 句式', () => {
  it('completed: 与 list_directory 同句式（zh/en）', () => {
    expect(humanizeToolStep('ListDirectory', { path: '/Users/me/project/src/renderer' }, zh))
      .toBe('查看了目录');
    expect(humanizeToolStep('ListDirectory', { path: '/Users/me/project/src/renderer' }, en))
      .toBe('Viewed a directory');
  });

  it('四态使用 listDir 词表，不落工具操作兜底、不露内部名', () => {
    expect(humanizeToolStep('ListDirectory', { path: 'src' }, zh, undefined, 'pending-approval')).toBe('请求查看 src 目录');
    expect(humanizeToolStep('ListDirectory', { path: 'src' }, zh, undefined, 'running')).toBe('正在查看 src 目录');
    expect(humanizeToolStep('ListDirectory', { path: 'src' }, zh, undefined, 'completed')).toBe('查看了 src 目录');
    expect(humanizeToolStep('ListDirectory', { path: 'src' }, zh, undefined, 'failed')).toBe('查看 src 目录未成功');
    expect(humanizeToolStep('ListDirectory', { path: 'src' }, zh)).not.toContain('ListDirectory');
    expect(humanizeToolStep('ListDirectory', { path: 'src' }, en, undefined, 'pending-approval')).toBe('Request to view the src directory');
    expect(humanizeToolStep('ListDirectory', { path: 'src' }, en, undefined, 'running')).toBe('Viewing the src directory');
    expect(humanizeToolStep('ListDirectory', { path: 'src' }, en, undefined, 'completed')).toBe('Viewed the src directory');
    expect(humanizeToolStep('ListDirectory', { path: 'src' }, en, undefined, 'failed')).toBe('Could not view the src directory');
  });

  it.each([
    ['pending-approval', '请求查看当前工作目录', 'Request to view the working folder'],
    ['running', '正在查看当前工作目录', 'Viewing the working folder'],
    ['completed', '查看了当前工作目录', 'Viewed the working folder'],
    ['failed', '查看当前工作目录未成功', 'Could not view the working folder'],
  ] as const)('ListDirectory treats a missing path or "." as the working folder (%s, zh/en)', (status, expectedZh, expectedEn) => {
    for (const args of [{}, { path: '.' }]) {
      expect(humanizeToolStep('ListDirectory', args, zh, undefined, status)).toBe(expectedZh);
      expect(humanizeToolStep('ListDirectory', args, en, undefined, status)).toBe(expectedEn);
    }
  });

  // 返修 r1：path 为 "."/"./"/缺省 = 工作目录本身（schema 默认 workingDir），
  // 不许把裸点「.」当目标上屏（真跑实测「查看了 . 目录」缺陷）。
  it('path 为 . / ./ / 缺省时渲染「当前工作目录」而非裸点（zh/en 四态）', () => {
    expect(humanizeToolStep('ListDirectory', { path: '.' }, zh, undefined, 'pending-approval')).toBe('请求查看当前工作目录');
    expect(humanizeToolStep('ListDirectory', { path: '.' }, zh, undefined, 'running')).toBe('正在查看当前工作目录');
    expect(humanizeToolStep('ListDirectory', { path: '.' }, zh, undefined, 'completed')).toBe('查看了当前工作目录');
    expect(humanizeToolStep('ListDirectory', { path: '.' }, zh, undefined, 'failed')).toBe('查看当前工作目录未成功');
    expect(humanizeToolStep('ListDirectory', { path: './' }, zh)).toBe('查看了当前工作目录');
    expect(humanizeToolStep('ListDirectory', {}, zh)).toBe('查看了当前工作目录');
    expect(humanizeToolStep('ListDirectory', { path: '.' }, en, undefined, 'pending-approval')).toBe('Request to view the working folder');
    expect(humanizeToolStep('ListDirectory', { path: './' }, en, undefined, 'running')).toBe('Viewing the working folder');
    expect(humanizeToolStep('ListDirectory', { path: '.' }, en)).toBe('Viewed the working folder');
    expect(humanizeToolStep('ListDirectory', { path: './' }, en, undefined, 'failed')).toBe('Could not view the working folder');
  });

  it.each(['.', './', ''] as const)('path=%j 的四态句子里不出现裸点目标', (path) => {
    for (const status of ['pending-approval', 'running', 'completed', 'failed'] as const) {
      expect(humanizeToolStep('ListDirectory', path === '' ? {} : { path }, zh, undefined, status))
        .not.toContain(' . ');
      expect(humanizeToolStep('ListDirectory', path === '' ? {} : { path }, en, undefined, status))
        .not.toContain(' . ');
    }
  });

  it('path 为 ~ / ~/ 时渲染「主目录」而非裸波浪号（zh/en 四态）', () => {
    expect(humanizeToolStep('ListDirectory', { path: '~' }, zh, undefined, 'completed')).toBe('查看了主目录');
    expect(humanizeToolStep('ListDirectory', { path: '~' }, zh, undefined, 'pending-approval')).toBe('请求查看主目录');
    expect(humanizeToolStep('ListDirectory', { path: '~/' }, zh, undefined, 'failed')).toBe('查看主目录未成功');
    expect(humanizeToolStep('ListDirectory', { path: '~' }, en)).toBe('Viewed the home folder');
    expect(humanizeToolStep('ListDirectory', { path: '~/' }, en, undefined, 'running')).toBe('Viewing the home folder');
  });

  it.each([
    ['pending-approval', '请求查看主目录', 'Request to view the home folder'],
    ['running', '正在查看主目录', 'Viewing the home folder'],
    ['completed', '查看了主目录', 'Viewed the home folder'],
    ['failed', '查看主目录未成功', 'Could not view the home folder'],
  ] as const)('ListDirectory ~ uses the localized home folder sentence (%s, zh/en)', (status, expectedZh, expectedEn) => {
    for (const [translations, expected] of [[zh, expectedZh], [en, expectedEn]] as const) {
      const sentence = humanizeToolStep('ListDirectory', { path: '~' }, translations, undefined, status);
      expect(sentence).not.toBe(translations.toolStepHumanize.domainActions[status].tool.operate);
      expect(sentence).not.toContain('ListDirectory');
      expect(sentence).toBe(expected);
    }
  });

  it('具名路径保持既有 {target} 句式', () => {
    expect(humanizeToolStep('ListDirectory', { path: 'src' }, zh)).toBe('查看了 src 目录');
    expect(humanizeToolStep('list_directory', { path: '.' }, zh)).toBe('查看了当前工作目录');
    expect(humanizeToolStep('LS', { path: '.' }, en)).toBe('Viewed the working folder');
  });

  it('组聚合落 explored 桶（与 list_directory 一致，不再算「执行了 N 个步骤」）', () => {
    expect(humanizeToolGroupLabel(['ListDirectory'], zh)).toBe('查看了 1 次内容');
  });
});

describe('Office 文档工具四态专句', () => {
  const STATUSES = ['pending-approval', 'running', 'completed', 'failed'] as const;
  const GENERIC = {
    zh: {
      'pending-approval': '请求执行工具操作', running: '正在执行工具操作',
      completed: '执行了工具操作', failed: '执行工具操作未成功',
    },
    en: {
      'pending-approval': 'Request to run a tool operation', running: 'Running a tool operation',
      completed: 'Ran a tool operation', failed: 'Could not run the tool operation',
    },
  } as const;

  it.each([
    ['excel_generate', { title: '月度销售', data: 'x', output_path: '/Users/me/reports/sales.xlsx' }, '导出了表格 sales.xlsx'],
    ['docx_generate', { title: '周报', content: 'x', output_path: '/Users/me/reports/weekly.docx' }, '生成了文档 weekly.docx'],
    ['ppt_generate', { topic: '复盘', output_path: '/Users/me/reports/deck.pptx' }, '生成了演示文稿 deck.pptx'],
    ['pdf_generate', { title: '简报', content: 'x', output_path: '/Users/me/reports/brief.pdf' }, '生成了 PDF brief.pdf'],
    ['chart_generate', { type: 'bar', output_path: '/Users/me/reports/chart.png' }, '生成了图表 chart.png'],
    ['DocEdit', { file_path: '/Users/me/reports/plan.docx', operations: [] }, '编辑了文档 plan.docx'],
  ] as const)('%s 完成态命名文档种类并带文件名', (name, args, expected) => {
    expect(humanizeToolStep(name, args, zh)).toBe(expected);
  });

  it('文件名参数缺失时句子仍成立（不带文件名后缀）', () => {
    expect(humanizeToolStep('excel_generate', { title: '月度销售', data: 'x' }, zh)).toBe('导出了表格');
    expect(humanizeToolStep('DocEdit', { operations: [] }, zh)).toBe('编辑了文档');
  });

  it('四态（zh/en）动词形态对齐，失败态不带文件名', () => {
    const args = { output_path: '/Users/me/reports/sales.xlsx' };
    expect(humanizeToolStep('excel_generate', args, zh, undefined, 'pending-approval')).toBe('请求导出表格 sales.xlsx');
    expect(humanizeToolStep('excel_generate', args, zh, undefined, 'running')).toBe('正在导出表格 sales.xlsx');
    expect(humanizeToolStep('excel_generate', args, zh, undefined, 'failed')).toBe('导出表格未成功');
    expect(humanizeToolStep('excel_generate', args, en, undefined, 'pending-approval')).toBe('Request to export spreadsheet sales.xlsx');
    expect(humanizeToolStep('excel_generate', args, en, undefined, 'running')).toBe('Exporting spreadsheet sales.xlsx');
    expect(humanizeToolStep('excel_generate', args, en, undefined, 'completed')).toBe('Exported spreadsheet sales.xlsx');
    expect(humanizeToolStep('excel_generate', args, en, undefined, 'failed')).toBe('Could not export spreadsheet');
  });

  it('DocEdit 待批/进行/失败态（en）', () => {
    const args = { file_path: '/Users/me/reports/plan.docx', operations: [] };
    expect(humanizeToolStep('DocEdit', args, en, undefined, 'pending-approval')).toBe('Request to edit a document plan.docx');
    expect(humanizeToolStep('DocEdit', args, en, undefined, 'running')).toBe('Editing a document plan.docx');
    expect(humanizeToolStep('DocEdit', args, en, undefined, 'failed')).toBe('Could not edit a document');
  });

  // 全矩阵：ListDirectory + 六个 Office 工具 × 四态 × zh/en 都不等于兜底句，且不露原始工具名。
  const NO_FALLBACK_TOOLS = ['ListDirectory', 'excel_generate', 'docx_generate', 'ppt_generate', 'pdf_generate', 'chart_generate', 'DocEdit'] as const;
  it.each(NO_FALLBACK_TOOLS)('%s 空参四态不落「工具操作」兜底、不含原始工具名', (name) => {
    for (const status of STATUSES) {
      const zhLine = humanizeToolStep(name, {}, zh, undefined, status);
      expect(zhLine, `zh ${status}`).not.toBe(GENERIC.zh[status]);
      expect(zhLine, `zh ${status}`).not.toContain(name);
      const enLine = humanizeToolStep(name, {}, en, undefined, status);
      expect(enLine, `en ${status}`).not.toBe(GENERIC.en[status]);
      expect(enLine, `en ${status}`).not.toContain(name);
    }
  });
});

// ============================================================================
// 返修 r1（2026-11-19）：Blob 不许再落「执行了工具操作」兜底 —— 它在本单用户路径
// （列目录 → 导出 Excel）上真实出现（zh 真跑 FALLBACK-ROWS 实测）。
// read_text/read_base64 是读内容 → 复用 read 句；stat 只看元信息 → 专属「文件信息」句。
// ============================================================================
describe('Blob — 文件查看族专句', () => {
  const STATUSES = ['pending-approval', 'running', 'completed', 'failed'] as const;
  const GENERIC = {
    zh: {
      'pending-approval': '请求执行工具操作', running: '正在执行工具操作',
      completed: '执行了工具操作', failed: '执行工具操作未成功',
    },
    en: {
      'pending-approval': 'Request to run a tool operation', running: 'Running a tool operation',
      completed: 'Ran a tool operation', failed: 'Could not run the tool operation',
    },
  } as const;

  it('read_text / read_base64 复用 read 句（带文件路径）', () => {
    expect(humanizeToolStep('Blob', { action: 'read_text', file_path: 'monthly-sales.csv' }, zh))
      .toBe('读取了 monthly-sales.csv');
    expect(humanizeToolStep('Blob', { action: 'read_base64', file_path: 'monthly-sales.csv' }, zh))
      .toBe('读取了 monthly-sales.csv');
    expect(humanizeToolStep('Blob', { action: 'read_text', file_path: 'report.md' }, en))
      .toBe('Read report.md');
    expect(humanizeToolStep('Blob', { action: 'read_text', file_path: 'notes.md' }, zh, undefined, 'failed'))
      .toBe('读取 notes.md 未成功');
  });

  it('stat 用「文件信息」专句（zh/en 四态，带文件路径）', () => {
    const args = { action: 'stat', file_path: 'monthly-sales.xlsx' };
    expect(humanizeToolStep('Blob', args, zh, undefined, 'pending-approval')).toBe('请求查看 monthly-sales.xlsx 的文件信息');
    expect(humanizeToolStep('Blob', args, zh, undefined, 'running')).toBe('正在查看 monthly-sales.xlsx 的文件信息');
    expect(humanizeToolStep('Blob', args, zh, undefined, 'completed')).toBe('查看了 monthly-sales.xlsx 的文件信息');
    expect(humanizeToolStep('Blob', args, zh, undefined, 'failed')).toBe('查看 monthly-sales.xlsx 的文件信息未成功');
    expect(humanizeToolStep('Blob', args, en, undefined, 'completed')).toBe('Checked file info for monthly-sales.xlsx');
    expect(humanizeToolStep('Blob', args, en, undefined, 'failed')).toBe('Could not check file info for monthly-sales.xlsx');
  });

  // 全矩阵：三种 action × 四态 × zh/en 都不等于兜底句、不露原始工具名。
  it.each(['read_text', 'read_base64', 'stat'] as const)('action=%s 空参四态不落兜底、不含原始工具名', (action) => {
    for (const status of STATUSES) {
      const zhLine = humanizeToolStep('Blob', { action }, zh, undefined, status);
      expect(zhLine, `zh ${status}`).not.toBe(GENERIC.zh[status]);
      expect(zhLine, `zh ${status}`).not.toContain('Blob');
      const enLine = humanizeToolStep('Blob', { action }, en, undefined, status);
      expect(enLine, `en ${status}`).not.toBe(GENERIC.en[status]);
      expect(enLine, `en ${status}`).not.toContain('Blob');
    }
  });
});

describe('Append step row', () => {
  it.each([
    ['pending-approval', '请求追加到 notes.md', '请求追加到文件', 'Request to append to notes.md', 'Request to append to a file'],
    ['running', '正在追加到 notes.md', '正在追加到文件', 'Appending to notes.md', 'Appending to a file'],
    ['completed', '已追加到 notes.md', '已追加到文件', 'Appended to notes.md', 'Appended to a file'],
    ['failed', '追加到 notes.md 未成功', '追加到文件未成功', 'Could not append to notes.md', 'Could not append to a file'],
  ] as const)('uses localized %s copy with and without file_path', (status, targetZh, fallbackZh, targetEn, fallbackEn) => {
    const args = { file_path: '/project/meeting/notes.md' };
    expect(humanizeToolStep('Append', args, zh, undefined, status)).toBe(targetZh);
    expect(humanizeToolStep('Append', {}, zh, undefined, status)).toBe(fallbackZh);
    expect(humanizeToolStep('Append', args, en, undefined, status)).toBe(targetEn);
    expect(humanizeToolStep('Append', {}, en, undefined, status)).toBe(fallbackEn);
  });
});

describe.each(['Read', 'Write', 'Edit'])('%s project tool rows', (tool) => {
  it.each([
    '/Users/me/.code-agent/projects/proj_abc123def456/notes.md',
    'proj_abc123def456/notes.md',
    '…/proj_unsorted/notes.md',
  ])('shows only the filename for %s in zh and en', (file_path) => {
    for (const locale of [zh, en]) {
      const step = humanizeToolStep(tool, { file_path }, locale);
      expect(step).toMatch(/ notes\.md$/);
      expect(step).not.toContain('proj_');
    }
  });
});

describe('close action classification across domains', () => {
  it.each([
    ['pending-approval', '请求执行工具操作', 'Request to run a tool operation'],
    ['running', '正在执行工具操作', 'Running a tool operation'],
    ['completed', '执行了工具操作', 'Ran a tool operation'],
    ['failed', '执行工具操作未成功', 'Could not run the tool operation'],
  ] as const)('mcp__acme-crm__close_deal (%s) uses the operate sentence', (status, expectedZh, expectedEn) => {
    expect(humanizeToolStep('mcp__acme-crm__close_deal', {}, zh, undefined, status)).toBe(expectedZh);
    expect(humanizeToolStep('mcp__acme-crm__close_deal', {}, en, undefined, status)).toBe(expectedEn);
  });

  it.each([
    ['pending-approval', '请求调用 github', 'Request to call github'],
    ['running', '正在调用 github', 'Calling github'],
    ['completed', '调用了 github', 'Called github'],
    ['failed', '调用 github 未成功', 'Could not call github'],
  ] as const)('mcp__github__close_issue (%s) uses the mcp operate sentence', (status, expectedZh, expectedEn) => {
    expect(humanizeToolStep('mcp__github__close_issue', {}, zh, undefined, status)).toBe(expectedZh);
    expect(humanizeToolStep('mcp__github__close_issue', {}, en, undefined, status)).toBe(expectedEn);
  });

  it.each([
    ['pending-approval', '请求删除内容', 'Request to delete content'],
    ['running', '正在删除内容', 'Deleting content'],
    ['completed', '删除了内容', 'Deleted content'],
    ['failed', '删除内容未成功', 'Could not delete content'],
  ] as const)('mcp__acme-crm__delete_deal (%s) keeps the delete sentence', (status, expectedZh, expectedEn) => {
    expect(humanizeToolStep('mcp__acme-crm__delete_deal', {}, zh, undefined, status)).toBe(expectedZh);
    expect(humanizeToolStep('mcp__acme-crm__delete_deal', {}, en, undefined, status)).toBe(expectedEn);
    expect(humanizeToolStep('mcp__acme-crm__close_and_delete', {}, zh, undefined, status)).toBe(expectedZh);
    expect(humanizeToolStep('mcp__acme-crm__close_and_delete', {}, en, undefined, status)).toBe(expectedEn);
  });

  it.each([
    ['pending-approval', '请求清理浏览器数据', 'Request to clear browser data'],
    ['running', '正在清理浏览器数据', 'Clearing browser data'],
    ['completed', '清理了浏览器数据', 'Cleared browser data'],
    ['failed', '清理浏览器数据未成功', 'Could not clear browser data'],
  ] as const)('browser_action close_tab (%s) keeps its browser sentence', (status, expectedZh, expectedEn) => {
    expect(humanizeToolStep('browser_action', { action: 'close_tab' }, zh, undefined, status)).toBe(expectedZh);
    expect(humanizeToolStep('browser_action', { action: 'close_tab' }, en, undefined, status)).toBe(expectedEn);
  });

  it.each([
    ['pending-approval', '请求清理电脑内容', 'Request to clear computer content'],
    ['running', '正在清理电脑内容', 'Clearing computer content'],
    ['completed', '清理了电脑内容', 'Cleared computer content'],
    ['failed', '清理电脑内容未成功', 'Could not clear computer content'],
  ] as const)('mcp__cua-driver__close_window (%s) keeps its computer sentence', (status, expectedZh, expectedEn) => {
    expect(humanizeToolStep('mcp__cua-driver__close_window', {}, zh, undefined, status)).toBe(expectedZh);
    expect(humanizeToolStep('mcp__cua-driver__close_window', {}, en, undefined, status)).toBe(expectedEn);
  });
});

it('③ distinguishes Mail hand-off from direct delivery in both languages', () => {
  for (const t of [zh, en]) {
    const text = humanizeToolStep('mail_send', {}, t, undefined, 'completed', undefined, {
      resultMetadata: { sent: false, deliveryState: 'handed_off' },
    });
    expect(text).toContain(t === zh ? '尚未确认发出' : 'not yet confirmed as sent');
    expect(humanizeToolStep('mail_send', {}, t)).not.toBe(text);
  }
});
