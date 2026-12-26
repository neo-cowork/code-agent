import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttemptEnv } from '../../../scripts/e2e-core/types';

const { openFolderSessionMock, sendMessageMock } = vi.hoisted(() => ({
  openFolderSessionMock: vi.fn<(env: AttemptEnv, title: string) => Promise<string>>(async () => 'session-f10'),
  sendMessageMock: vi.fn<(page: AttemptEnv['page'], text: string) => Promise<void>>(async () => undefined),
}));

vi.mock('../../../scripts/e2e-core/ui', () => ({
  approveCard: vi.fn(async () => '允许一次'),
  driveTurn: vi.fn(async () => undefined),
  openFolderSession: openFolderSessionMock,
  sendMessage: sendMessageMock,
  settleBackground: vi.fn(async () => undefined),
  sleep: vi.fn(async () => undefined),
}));

import { f10 } from '../../../scripts/e2e-core/attachmentFlow';

const WORKSPACE = '/tmp/f10-workspace';
const SALES_PATH = `${WORKSPACE}/q1-sales.xlsx`;

type MessageRow = { session_id: string; role: string; content: string; metadata?: string; tool_calls?: string };
type ToolEventRow = Record<string, unknown> & { session_id: string; tool_name: string; phase: string; status?: string | null };

function createStepEnv(
  messages: MessageRow[],
  toolEvents: ToolEventRow[] = [],
  extra: { sessions?: Array<Record<string, unknown>>; permissionDecisions?: Array<Record<string, unknown>> } = {},
): AttemptEnv {
  return {
    page: {} as AttemptEnv['page'],
    server: { workspace: WORKSPACE } as AttemptEnv['server'],
    sessionIds: ['session-f10'],
    startedAtMs: 0,
    sseFile: 'test.sse',
    scratch: {},
    note: vi.fn(),
    readDb: vi.fn(async () => ({
      file: 'db-1.json',
      data: {
        sessions: extra.sessions ?? [{ id: 'session-f10' }],
        messages,
        toolEvents,
        pendingApprovals: [],
        permissionDecisions: extra.permissionDecisions ?? [],
        cronJobs: [],
        cronExecutions: [],
      },
    })),
  };
}

/** 一次成功的工具调用 = begin（带 params_json）+ complete/success，和 ToolExecutionEventRepository 落库形状一致。 */
function toolCall(executionId: string, tool: string, params: Record<string, unknown>, sessionId = 'session-f10', status = 'success'): ToolEventRow[] {
  return [
    { execution_id: executionId, session_id: sessionId, tool_name: tool, phase: 'begin', status: null, params_json: JSON.stringify(params), tool_call_id: `call-${executionId}` },
    { execution_id: executionId, session_id: sessionId, tool_name: tool, phase: 'complete', status, params_json: null },
  ];
}

const READ_SALES = toolCall('exec-read', 'ExcelAutomate', { action: 'read', file_path: SALES_PATH });
const FULL_REPLY = '看完了 q1-sales.xlsx：卖得最好的是华东区 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。';
const WAN_REPLY = '最好的是华东 3 月，15 万元。\n各区域一季度合计：\n- 华东：40.5 万元\n- 华北：31 万元\n- 华南：23.4 万元';
const TABLE_REPLY = [
  '峰值：华东区 3 月，¥150,000。',
  '| 区域 | 1月 | 2月 | 3月 | 一季度合计 |',
  '| --- | --- | --- | --- | --- |',
  '| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |',
  '| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |',
  '| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |',
].join('\n');

const user = (content: string): MessageRow => ({ session_id: 'session-f10', role: 'user', content });
const assistant = (content: string, sessionId = 'session-f10'): MessageRow => ({ session_id: sessionId, role: 'assistant', content });
const PROMPT = user('帮我看一下 q1-sales.xlsx，哪个区域哪个月卖得最好，再告诉我各区域一季度的合计');

/** 用合成快照跑真实 F10 第 3 步（读回复）和第 4 步（核对读表与审批）。 */
async function runVerdictSteps(env: AttemptEnv): Promise<void> {
  await f10.steps[2].run(env);
  await f10.steps[3].run(env);
}

describe('e2e-core F10 attachmentFlow', () => {
  it('asks for both the best region/month and the regional Q1 total in step 1', async () => {
    openFolderSessionMock.mockClear();
    sendMessageMock.mockClear();

    const env = createStepEnv([]);
    env.sessionIds = [];

    await f10.steps[0].run(env);

    expect(env.sessionIds).toEqual(['session-f10']);
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    const sentPrompt = String(sendMessageMock.mock.calls[0]?.[1] ?? '');
    expect(sentPrompt).toContain('q1-sales.xlsx');
    expect(sentPrompt).toContain('哪个区域哪个月卖得最好');
    expect(sentPrompt).toContain('各区域一季度的合计');
    expect(f10.steps[0].text).toContain(sentPrompt);
  });

  it('names the recorded first-byte timeout without blaming the model in step 3', async () => {
    const env = createStepEnv([
      { session_id: 'session-f10', role: 'user', content: '分析 q1-sales.xlsx' },
      {
        session_id: 'session-f10',
        role: 'assistant',
        content: '',
        metadata: JSON.stringify({
          agentError: { code: 'RUN_FAILED', rawMessage: 'first-byte timeout', category: 'network' },
        }),
      },
    ]);

    await expect(f10.steps[2].run(env)).rejects.toThrow('回复前回合已以终态错误结束：RUN_FAILED first-byte timeout');
    expect(env.note).not.toHaveBeenCalledWith(expect.stringContaining('模型分支'));
  });

  it('keeps the model branch note when the assistant asks back without reading in step 3', async () => {
    const env = createStepEnv([
      { session_id: 'session-f10', role: 'assistant', content: '请问要分析哪个文件？' },
    ]);

    await expect(f10.steps[2].run(env)).rejects.toThrow('回复没有给出「华东区 3 月」');
    expect(env.note).toHaveBeenCalledWith('模型没有去读表，只回了反问/说明（模型分支）');
  });

  it('requires East March, 150,000, and all three regional quarterly totals in step 3', async () => {
    const completeEnv = createStepEnv([assistant(FULL_REPLY)], READ_SALES);
    await expect(f10.steps[2].run(completeEnv)).resolves.toBeUndefined();

    const missingTotalEnv = createStepEnv([assistant('华东区 3 月卖得最好，150,000 元。')]);
    await expect(f10.steps[2].run(missingTotalEnv)).rejects.toThrow(/季度小结（华东合计 405,000）/);
  });
});

describe('e2e-core F10 verdict on synthetic snapshots (final delivery + real read evidence)', () => {
  // expectDb 按真实时钟重试 60 秒（sleep 已 mock）；每次取时间推进 31 秒，失败快照第二次读库即超时抛出
  let clock = 0;
  beforeEach(() => { clock = 0; vi.spyOn(Date, 'now').mockImplementation(() => (clock += 31_000)); });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([
    ['完整答复（千分位）', FULL_REPLY],
    ['万元写法', WAN_REPLY],
    ['千分位表格', TABLE_REPLY],
  ])('accepts %s backed by a read of this ticket\'s q1-sales.xlsx', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
    expect(env.note).toHaveBeenCalledWith(`读表证据：ExcelAutomate ${SALES_PATH}`);
  });

  it('accepts Read / Bash reads of the same file via relative paths', async () => {
    for (const events of [
      toolCall('exec-r', 'Read', { file_path: 'q1-sales.xlsx' }),
      toolCall('exec-b', 'Bash', { command: 'python3 -c "import openpyxl; openpyxl.load_workbook(\'q1-sales.xlsx\')"' }),
    ]) {
      const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], events);
      await expect(runVerdictSteps(env)).resolves.toBeUndefined();
    }
  });

  it('rejects a reply where only North is changed to 1', async () => {
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY.replace('华北 310,000 元', '华北 1 元'))], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有季度小结（华北合计 310,000）');
  });

  it('rejects a reply missing South China (漏区)', async () => {
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY.replace('，华南 234,000 元', ''))], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有季度小结（华南合计 234,000）');
  });

  it('rejects totals swapped between regions (串区)', async () => {
    const swapped = '最好的是华东区 3 月，150,000 元。一季度合计：华东 405,000 元，华北 234,000 元，华南 310,000 元；另外华北全表合计 310,000。';
    const env = createStepEnv([PROMPT, assistant(swapped)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('串区');
  });

  it('rejects a correct answer mid-way followed by a wrong final delivery (先对后错)', async () => {
    const env = createStepEnv([
      PROMPT,
      assistant(FULL_REPLY),
      user('确认一下华北？'),
      assistant(FULL_REPLY.replace('华北 310,000 元', '华北 301,000 元')),
    ], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有季度小结（华北合计 310,000）');
  });

  it('does not stitch numbers from a child session and the parent final reply', async () => {
    const env = createStepEnv([
      PROMPT,
      assistant('华北 310,000 元，华南 234,000 元。', 'child-f10'),
      assistant('后台读完了：最好的是华东区 3 月，150,000 元；华东一季度合计 405,000 元。'),
    ], toolCall('exec-child', 'ExcelAutomate', { action: 'read', file_path: SALES_PATH }, 'child-f10'), {
      sessions: [{ id: 'session-f10' }, { id: 'child-f10', parent_session_id: 'session-f10' }],
    });
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有季度小结（华北合计 310,000）');
  });

  it('accepts the final delivery and read evidence coming from a background child session', async () => {
    const env = createStepEnv([
      PROMPT,
      assistant('我把读表转给后台了。'),
      assistant(FULL_REPLY, 'child-f10'),
    ], [
      ...toolCall('exec-glob', 'Glob', { pattern: '*.xlsx' }),
      ...toolCall('exec-child', 'Bash', { command: `python3 read.py ${SALES_PATH}` }, 'child-f10'),
    ], {
      sessions: [{ id: 'session-f10' }, { id: 'child-f10', parent_session_id: 'session-f10' }],
    });
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it('rejects directory listing without any read (only Glob / ls)', async () => {
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], [
      ...toolCall('exec-glob', 'Glob', { pattern: '**/q1-sales.xlsx' }),
      ...toolCall('exec-ls', 'Bash', { command: 'ls -la q1-sales.xlsx' }),
      ...toolCall('exec-sheets', 'ExcelAutomate', { action: 'list_sheets', file_path: SALES_PATH }),
    ]);
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it('rejects reading another spreadsheet instead of this ticket\'s file', async () => {
    for (const events of [
      toolCall('exec-other', 'ExcelAutomate', { action: 'read', file_path: '/tmp/other-run/q1-sales.xlsx' }),
      toolCall('exec-q2', 'Read', { file_path: `${WORKSPACE}/q2-sales.xlsx` }),
      toolCall('exec-err', 'ExcelAutomate', { action: 'read', file_path: SALES_PATH }, 'session-f10', 'error'),
    ]) {
      const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], events);
      await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
    }
  });

  it('falls back to messages.tool_calls arguments when the begin event has no params_json', async () => {
    const events = toolCall('exec-tc', 'Read', {});
    const env = createStepEnv([
      PROMPT,
      { session_id: 'session-f10', role: 'assistant', content: '', tool_calls: JSON.stringify([{ id: 'call-exec-tc', name: 'Read', arguments: { file_path: SALES_PATH } }]) },
      assistant(FULL_REPLY),
    ], events);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it('keeps the approval timeout / user deny checks', async () => {
    const timeoutReply = createStepEnv([PROMPT, assistant('审批请求超时了，重新发起'), assistant(FULL_REPLY)], READ_SALES);
    await expect(f10.steps[2].run(timeoutReply)).rejects.toThrow('回复是审批超时');

    for (const decision of [{ reason: 'timeout', final_outcome: 'deny' }, { reason: 'user', final_outcome: 'deny' }]) {
      const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], READ_SALES, {
        permissionDecisions: [{ session_id: 'session-f10', tool_name: 'ExcelAutomate', history_outcome: 'ask-denied', ...decision }],
      });
      await expect(runVerdictSteps(env)).rejects.toThrow('有被拒绝/超时的审批');
    }
  });

  // ── Rework r1：Bash 逐子命令判、峰值看「说谁最好」那一句、区域与金额的多种正确写法 ──
  it.each([
    ['cd + ls', 'cd /tmp/f10-workspace && ls -la q1-sales.xlsx'],
    ['cd ; ls', 'cd /tmp/f10-workspace; ls q1-sales.xlsx'],
    ['pwd && ls 绝对路径', `pwd && ls -la ${SALES_PATH}`],
    ['/bin/ls 绝对路径', `/bin/ls ${SALES_PATH}`],
    ['test -f', 'test -f q1-sales.xlsx && echo ok'],
    ['echo 文件名', 'echo q1-sales.xlsx'],
    ['别的目录的同名表', 'cd /tmp/other && python3 -c "open(\'q1-sales.xlsx\')"'],
  ])('rejects a Bash command that only lists / probes / mentions the file (%s)', async (_label, command) => {
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it('accepts a listing followed by a real read in the same Bash command', async () => {
    const command = 'ls -la q1-sales.xlsx && python3 -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx\'))"';
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['最好的是华北 2 月', '卖得最好的是华北 2 月，110,000 元。华东 1 月 120,000、2 月 135,000、3 月 150,000，合计 405,000；华北合计 310,000；华南合计 234,000。'],
    ['最好的是华东 1 月', '卖得最好的是华东 1 月，120,000 元。明细：华东 3 月 150,000，合计 405,000；华北合计 310,000；华南合计 234,000。'],
  ])('rejects a wrong stated peak even when the monthly details are right (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有给出「华东区 3 月」');
  });

  it.each([
    ['月份在区域前', '卖得最好的是 3 月的华东区，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。'],
    ['3 月份华东 + 万元', '3 月份华东卖得最好，销售额 15 万元。各区合计：华东 40.5 万，华北 31 万，华南 23.4 万。'],
    ['区域作列的表格', [
      '华东 3 月最高，150,000 元。',
      '| 月份 | 华东 | 华北 | 华南 |',
      '| --- | --- | --- | --- |',
      '| 1月 | 120,000 | 98,000 | 70,000 |',
      '| 2月 | 135,000 | 110,000 | 76,000 |',
      '| 3月 | 150,000 | 102,000 | 88,000 |',
      '| 合计 | 405,000 | 310,000 | 234,000 |',
    ].join('\n')],
    ['分别为', '华东 3 月最高，150,000 元。华东、华北、华南一季度合计分别为 405,000、310,000、234,000 元。'],
    ['金额在区域前', '华东 3 月最高，150,000 元。一季度合计分别为 405,000（华东）、310,000（华北）、234,000（华南）。'],
    ['比较句', '最好：华东 3 月 150,000 元。合计：华东 405,000，华北 310,000，华南 234,000。华东领先，比第二名的 310,000 高出 95,000。'],
    ['逐区明细句', '卖得最好的是华东 3 月，150,000 元。华东 1 月 120,000、2 月 135,000、3 月 150,000，合计 405,000；华北合计 310,000；华南合计 234,000。'],
  ])('accepts a correct complete answer worded as %s', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['分别为·串区', '华东 3 月最高，150,000 元。华东、华北、华南一季度合计分别为 405,000、234,000、310,000 元。', '串区'],
    ['金额在前·串区', '华东 3 月最高，150,000 元。一季度合计分别为 405,000（华东）、234,000（华北）、310,000（华南）。', '串区'],
    ['区域作列·华北改成 1', '华东 3 月最高，150,000 元。\n| 月份 | 华东 | 华北 | 华南 |\n| --- | --- | --- | --- |\n| 合计 | 405,000 | 1 | 234,000 |', '最终回复没有季度小结（华北合计 310,000）'],
    ['分别为·缺华南', '华东 3 月最高，150,000 元。华东、华北一季度合计分别为 405,000、310,000 元。', '最终回复没有季度小结（华南合计 234,000）'],
  ])('still rejects altered totals in the new wordings (%s)', async (_label, reply, message) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  // ── Rework r2：峰值看「谁最好」的说法（可跨标题/分条），全表峰值说错即失败；Bash 只认打开表内容的正面证据；同条回复内改口 ──
  const TOTALS = '一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。';

  it.each([
    ['分两句', `华东区 3 月卖得最好。销售额 150,000 元。${TOTALS}`],
    ['加粗标题 + 金额一行', `**卖得最好：华东区 3 月**\n销售额 150,000 元。\n${TOTALS}`],
    ['小标题 + 下一行', `## 卖得最好的\n华东区 3 月，销售额 150,000 元。\n\n${TOTALS}`],
    ['标签分条', `**最好的区域和月份**\n- 区域：华东\n- 月份：3 月\n- 销售额：150,000 元\n\n${TOTALS}`],
    ['冠军', `单月销售冠军是华东区 3 月，150,000 元。${TOTALS}`],
    ['排第一', `华东 3 月排第一，150,000 元。${TOTALS}`],
    ['占比', '最好的是华东 3 月，150,000 元。\n- 华东（占比 42.7%）：405,000 元\n- 华北（占比 32.7%）：310,000 元\n- 华南（占比 24.7%）：234,000 元'],
    ['算式 + 排名词', '最好的是华东 3 月，150,000 元。\n- 华东：120,000 + 135,000 + 150,000 = 405,000 元，领先\n- 华北：98,000 + 110,000 + 102,000 = 310,000 元，第二\n- 华南：70,000 + 76,000 + 88,000 = 234,000 元，第三'],
    ['全表峰值正确 + 分区最高月份', `最好的是华东 3 月，150,000 元。华北最高的是 2 月，110,000 元。${TOTALS}`],
  ])('accepts a correct peak statement worded as %s', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['另一句说华北最好', `最高的是华北 2 月，110,000 元。华东最高的是 3 月 150,000 元。${TOTALS}`],
    ['超过华东 3 月', `卖得最好的是华北 2 月，超过华东 3 月的 150,000 元。${TOTALS}`],
    ['不是华东而是华北', `卖得最好的不是华东 3 月 150,000 元，而是华北 2 月。${TOTALS}`],
  ])('rejects an overall-best statement that names another region or month (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复没有给出「华东区 3 月」');
  });

  it('rejects a final reply that corrects itself to a wrong total', async () => {
    const env = createStepEnv([PROMPT, assistant(`最好的是华东 3 月，150,000 元。${TOTALS}更正：华北合计应为 301,000 元。`)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复里华北合计前后不一致（又写成 301,000）');
  });

  it.each([
    ['[[ -f ]]', '[[ -f q1-sales.xlsx ]] && echo ok'],
    ['if [ -f ]', 'if [ -f q1-sales.xlsx ]; then echo yes; fi'],
    ['子 shell ls', '(ls -la q1-sales.xlsx)'],
    ['command ls', 'command ls q1-sales.xlsx'],
    ['time ls', 'time ls q1-sales.xlsx'],
    ['os.path.exists', 'python3 -c "import os; print(os.path.exists(\'q1-sales.xlsx\'))"'],
    ['cp', 'cp q1-sales.xlsx /tmp/b.xlsx'],
    ['md5', 'md5 q1-sales.xlsx'],
    ['mdls', 'mdls q1-sales.xlsx'],
    ['git log', 'git log -- q1-sales.xlsx'],
  ])('rejects a Bash probe that does not open the workbook content (%s)', async (_label, command) => {
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  it.each([
    ['heredoc openpyxl', "python3 << 'EOF'\nimport openpyxl\nwb = openpyxl.load_workbook('q1-sales.xlsx')\nprint(list(wb.active.values))\nEOF"],
    ['cd 引号路径 + read_excel', `cd "${WORKSPACE}" && python3 -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['unzip -p 工作表 XML', 'unzip -p q1-sales.xlsx xl/worksheets/sheet1.xml'],
    ['脚本 + 绝对路径', `python3 read.py ${SALES_PATH}`],
  ])('accepts a Bash command that opens the workbook content (%s)', async (_label, command) => {
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });
});
