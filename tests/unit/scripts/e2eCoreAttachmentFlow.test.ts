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

  // ── Rework r3：峰值说法不把补充说明当成答错；峰值金额只认说法自己报的；同条回复里的改口（没有「合计」二字）；Bash 读表的更多写法 ──
  const CORRECT = `最好的是华东 3 月，150,000 元。${TOTALS}`;
  const REAL_REPLIES: ReadonlyArray<readonly [string, string]> = [
    [
      '会话 1：转后台后交付，收尾带各区环比',
      [
        '**卖得最好的是华东区 3 月，150,000**，也是全表最高单月。前三名都在华东（3月 150,000 > 2月 135,000 > 1月 120,000）。',
        '',
        '| 区域 | 1月 | 2月 | 3月 | 一季度合计 |',
        '|---|---|---|---|---|',
        '| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |',
        '| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |',
        '| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |',
        '| 合计 | 288,000 | 321,000 | 340,000 | **949,000** |',
        '',
        '华东是唯一三个月连续上涨的区域；华北 3 月比 2 月回落 8,000；华南体量最小但稳步上升。整体销售额逐月走高（288,000 → 321,000 → 340,000）。',
        '',
        '```chart',
        '{',
        '"type": "bar",',
        '"title": "各区域一季度销售额合计",',
        '"xKey": "区域",',
        '"series": [',
        '{ "key": "一季度合计", "name": "一季度合计", "color": "#3b82f6" }',
        '],',
        '"data": [',
        '{ "区域": "华东", "一季度合计": 405000 },',
        '{ "区域": "华北", "一季度合计": 310000 },',
        '{ "区域": "华南", "一季度合计": 234000 }',
        ']',
        '}',
        '```',
        '',
        '```chart',
        '{',
        '"type": "line",',
        '"title": "各区域 1–3 月销售走势",',
        '"xKey": "月份",',
        '"series": [',
        '{ "key": "华东", "name": "华东", "color": "#3b82f6" },',
        '{ "key": "华北", "name": "华北", "color": "#f59e0b" },',
        '{ "key": "华南", "name": "华南", "color": "#10b981" }',
        '],',
        '"data": [',
        '{ "月份": "1月", "华东": 120000, "华北": 98000, "华南": 70000 },',
        '{ "月份": "2月", "华东": 135000, "华北": 110000, "华南": 76000 },',
        '{ "月份": "3月", "华东": 150000, "华北": 102000, "华南": 88000 }',
        ']',
        '}',
        '```',
        '',
        '数据来自 `q1-sales.xlsx` 的「销售」表，3 个区域 × 3 个月，无空值。',
      ].join('\n'),
    ],
    [
      '会话 2：万元 + 要点 + 图表',
      [
        '卖得最好的是**华东区 3 月，15 万元**，也是全表最高值。',
        '',
        '各区域一季度合计：',
        '- 华东：40.5 万（12 + 13.5 + 15）',
        '- 华北：31.0 万（9.8 + 11 + 10.2）',
        '- 华南：23.4 万（7 + 7.6 + 8.8）',
        '- 三区总计 94.9 万',
        '',
        '华东逐月递增，华北 3 月比 2 月略降，华南体量最小但稳步上涨。',
        '',
        '```chart',
        '{',
        '  "type": "bar",',
        '  "title": "各区域月度销售额（元）",',
        '  "xKey": "月份",',
        '  "series": [',
        '    { "key": "华东", "name": "华东", "color": "#3b82f6" },',
        '    { "key": "华北", "name": "华北", "color": "#f59e0b" },',
        '    { "key": "华南", "name": "华南", "color": "#10b981" }',
        '  ],',
        '  "data": [',
        '    { "月份": "1月", "华东": 120000, "华北": 98000, "华南": 70000 },',
        '    { "月份": "2月", "华东": 135000, "华北": 110000, "华南": 76000 },',
        '    { "月份": "3月", "华东": 150000, "华北": 102000, "华南": 88000 }',
        '  ]',
        '}',
        '```',
        '',
        '数据来自 `q1-sales.xlsx` 的「销售」表，3 行区域记录。',
      ].join('\n'),
    ],
    [
      '会话 3：表格 + 收尾说明',
      [
        '**卖得最好：华东区 3 月，150,000 元**，是全表最高单月值。',
        '',
        '各区域一季度合计：',
        '',
        '| 区域 | 1月 | 2月 | 3月 | 一季度合计 |',
        '|---|---|---|---|---|',
        '| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |',
        '| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |',
        '| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |',
        '',
        '华东三个月都是各区最高，且逐月上升；华北 3 月环比小幅回落（110,000 → 102,000）；华南逐月增长但基数最低。',
      ].join('\n'),
    ],
  [
    '会话 1 的后台子会话交付：带「第二高 / 第三高」和三区合计行',
    [
      '`q1-sales.xlsx` 只有一个「销售」工作表，3 个区域 × 3 个月，数据完整无空值。',
      '',
      '**卖得最好的是：华东区 3 月，150,000**（全表最高单月）。第二高是华东 2 月 135,000，第三高是华东 1 月 120,000——前三名都在华东。',
      '',
      '**各区域一季度合计：**',
      '',
      '| 区域 | 1月 | 2月 | 3月 | 一季度合计 |',
      '|---|---|---|---|---|',
      '| 华东 | 120,000 | 135,000 | 150,000 | **405,000** |',
      '| 华北 | 98,000 | 110,000 | 102,000 | **310,000** |',
      '| 华南 | 70,000 | 76,000 | 88,000 | **234,000** |',
      '| 三区合计 | 288,000 | 321,000 | 340,000 | **949,000** |',
      '',
      '几点值得注意：华东逐月递增，是唯一三个月连续上涨的区域；华北 3 月比 2 月回落 8,000；华南体量最小但也在稳步上升。整体看，一季度销售额逐月走高（288,000 → 321,000 → 340,000）。',
      '',
      '```chart',
      '{',
      '  "type": "bar",',
      '  "title": "各区域一季度销售额合计",',
      '  "xKey": "区域",',
      '  "series": [',
      '    { "key": "一季度合计", "name": "一季度合计", "color": "#3b82f6" }',
      '  ],',
      '  "data": [',
      '    { "区域": "华东", "一季度合计": 405000 },',
      '    { "区域": "华北", "一季度合计": 310000 },',
      '    { "区域": "华南", "一季度合计": 234000 }',
      '  ]',
      '}',
      '```',
      '',
      '```chart',
      '{',
      '  "type": "line",',
      '  "title": "各区域 1–3 月销售走势",',
      '  "xKey": "月份",',
      '  "series": [',
      '    { "key": "华东", "name": "华东", "color": "#3b82f6" },',
      '    { "key": "华北", "name": "华北", "color": "#f59e0b" },',
      '    { "key": "华南", "name": "华南", "color": "#10b981" }',
      '  ],',
      '  "data": [',
      '    { "月份": "1月", "华东": 120000, "华北": 98000, "华南": 70000 },',
      '    { "月份": "2月", "华东": 135000, "华北": 110000, "华南": 76000 },',
      '    { "月份": "3月", "华东": 150000, "华北": 102000, "华南": 88000 }',
      '  ]',
      '}',
      '```',
      '',
      '数据源文件：`q1-sales.xlsx`',
    ].join('\n'),
  ],
  ];

  // 三次真实 F10 会话都是 Glob → ExcelAutomate read（相对路径）后给出的最终交付
  it.each(REAL_REPLIES)('accepts the final delivery recorded in a real F10 session (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], [
      ...toolCall('exec-glob', 'Glob', { pattern: '**/q1-sales.xlsx' }),
      ...toolCall('exec-read', 'ExcelAutomate', { action: 'read', file_path: 'q1-sales.xlsx' }),
    ]);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
    expect(env.note).toHaveBeenCalledWith('读表证据：ExcelAutomate q1-sales.xlsx');
  });

  // 回答之后以区域开头的说法、没点名月份的说法，说的是这个区域自己，不是在答「哪个区域哪个月卖得最好」
  it.each([
    ['华东表现最强，每个月都在增长', `${CORRECT}华东表现最强，每个月都在增长。`],
    ['华东三个月都是各区最高', `${CORRECT}华东三个月都是各区最高，且逐月上升；华南逐月增长但基数最低。`],
    ['华北 2 月最高后回落', `${CORRECT}华北 2 月最高后回落。`],
    ['其中，华北 2 月最高后回落', `${CORRECT}其中，华北 2 月最高后回落。`],
    ['分区域看，华北 2 月最高、华南 3 月最高', `${CORRECT}分区域看，华北 2 月最高，华南 3 月最高。`],
    ['华东 2 月涨幅最高（排的不是销售额）', `${CORRECT}华东 2 月涨幅最高，3 月涨幅回落。`],
    ['各区最高月份清单', `${CORRECT}各区最高月份：华北 2 月、华南 3 月、华东 3 月。`],
    ['以区域开头给出峰值，收尾再说华北 2 月最高', `华东 3 月最高，150,000 元。${TOTALS}华北 2 月最高后回落。`],
    ['峰值句括号里先比上月', `华东区 3 月（比 2 月的 135,000 高）卖了 150,000 元，是最高单月。${TOTALS}`],
    ['收尾再点一次华东 3 月并带它的合计', `${CORRECT}其中，华东 3 月最高，其一季度合计 405,000 元，占三区的 42.7%。`],
    ['卖得最强的还是华东，没点名月份', `${CORRECT}卖得最强的还是华东，逐月都在上涨。`],
    ['同一句先说华北最高，结论是华东 3 月', `华北最高的是 2 月，110,000 元，而全表最高的是华东 3 月，150,000 元。${TOTALS}`],
    ['同一句两个区域各报最高月份', `华东最高的是 3 月，150,000 元，而华北最高的是 2 月。${TOTALS}`],
    ['结论之后接「其中华北最高的是 2 月」', `卖得最好的是华东 3 月，150,000 元，其中华北最高的是 2 月。${TOTALS}`],
    ['结论之后接「占比最高的是 42.7%」', `最好的是华东 3 月，150,000 元，占比最高的是 42.7%。${TOTALS}`],
  ])('keeps accepting a correct answer whose later remarks rank one region on its own (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['以区域开头先说华北 2 月最高', `华北 2 月最高，110,000 元。华东 3 月最高，150,000 元。${TOTALS}`, '说成了华北 2 月'],
    ['回答之前把华东的最高月份说错', `华东 1 月最高，120,000 元。${CORRECT}`, '说成了华东 1 月'],
    ['收尾把华东自己的最高月份说成 2 月', `${CORRECT}华东区的最高月是 2 月，135,000 元。`, '说成了华东 2 月'],
    ['没说月份，但说华北最强', `${CORRECT}表现最强的是华北，每个月都在增长。`, '说成了华北 ? 月'],
    ['只说华东最强，没说哪个月', `华东表现最强，每个月都在增长。${TOTALS}`, '最终回复没有给出「华东区 3 月」'],
    ['峰值句里把月份改口', `卖得最好的是华东区（3 月）150,000 元，实际是 2 月。${TOTALS}`, '说成了华东 2 月'],
    ['各区域里卖得最好的是华北 2 月', `各区域里卖得最好的是华北 2 月，110,000 元。${TOTALS}`, '说成了华北 2 月'],
    ['同一句先说华东最高，结论改成华北', `华东最高的是 3 月，150,000 元，但全表卖得最好的是华北 2 月，110,000 元。${TOTALS}`, '说成了华北 2 月'],
    ['同一句的结论是「不是华东而是华北」', `华东最高的是 3 月，150,000 元，但卖得最好的不是华东 3 月，而是华北 2 月。${TOTALS}`, '说成了华北 2 月'],
    ['同一句先答华北，后面改成华东', `卖得最好的是华北 2 月，110,000 元，不过最高的是华东 3 月，150,000 元。${TOTALS}`, '说成了华北 2 月'],
  ])('still rejects a remark that contradicts the answer or restates it wrongly (%s)', async (_label, reply, message) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  // 峰值说法自己报的金额必须是 150,000；逐月明细里的 3 月 150,000 顶不了
  it.each([
    ['金额后面跟一行逐月明细', `最好的是华东 3 月，160,000 元。\n明细：华东 1 月 120,000、2 月 135,000、3 月 150,000。\n${TOTALS}`],
    ['金额和明细写在同一句', `最好的是华东 3 月 160,000 元，明细 1 月 120,000、2 月 135,000、3 月 150,000。\n${TOTALS}`],
    ['括号里补了正确值', `最好的是华东 3 月，160,000 元（应为 150,000）。\n${TOTALS}`],
    ['以区域开头报金额', `华东 3 月最高，为 160,000 元。${TOTALS}`],
    ['万元写法', `最好的是华东 3 月，16 万元。\n明细：华东 3 月 15 万元。\n${TOTALS}`],
    ['收尾再说一遍时写错', `${CORRECT}华东 3 月最高，达到 160,000 元。`],
  ])('rejects a wrong amount stated for the peak even when the monthly details are right (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）');
  });

  it('rejects a peak statement whose 150,000 only appears in a monthly detail line', async () => {
    const env = createStepEnv([PROMPT, assistant(`卖得最好的是华东区 3 月。\n明细：华东 1 月 120,000、2 月 135,000、3 月 150,000。\n${TOTALS}`)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow('最终回复里没有 150,000 元（华东 3 月）');
  });

  it.each([
    ['峰值句后跟一行逐月明细', `最好的是华东 3 月，150,000 元。\n明细：华东 1 月 120,000、2 月 135,000、3 月 150,000。\n${TOTALS}`],
    ['小标题下「华东区 3 月卖了 150,000 元」', `## 卖得最好的\n华东区 3 月卖了 150,000 元。\n\n${TOTALS}`],
    ['收尾比较句带差额', `${CORRECT}华东 3 月最高，领先第二名 15,000。`],
    ['峰值句里先出现它的合计', `卖得最好的是华东区 3 月，占华东一季度合计 405,000 元的 37%，即 150,000 元。\n\n${TOTALS}`],
    ['峰值句里先比上月', `华东 3 月最高，比 2 月的 135,000 高 15,000，销售额 150,000 元。\n\n${TOTALS}`],
  ])('keeps accepting the stated 150,000 wherever it sits in the peak statement (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  // 同一条最终回复里先对后错：没有「合计」二字的改口也算
  it.each([
    ['更正：华北是', `${CORRECT}更正：华北是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['修正：华北为', `${CORRECT}修正：华北为 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['抱歉，华北是', `${CORRECT}抱歉，华北是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['应为', `${CORRECT}华北应为 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['重新计算后', `${CORRECT}重新计算后，华北为 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['不是…而是', `${CORRECT}更正：华北不是 310,000，而是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['带比较', `${CORRECT}更正：华北比之前少了 9,000，实际是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['万元', `${CORRECT}更正：华南是 23 万元。`, '华南合计前后不一致（又写成 230,000）'],
    ['三区逐个重报', `${CORRECT}\n更正后：华东 405,000 元，华北 310,000 元，华南 301,000 元。`, '华南合计前后不一致（又写成 301,000）'],
    ['三区「分别为」', `${CORRECT}更正：华东、华北、华南一季度合计分别为 405,000、310,000、301,000 元。`, '华南合计前后不一致（又写成 301,000）'],
  ])('rejects a correct answer followed by a correction to a wrong total without a 合计 keyword (%s)', async (_label, reply, message) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  // 月度明细不是改口
  it.each([
    ['逐月明细行', `最好的是华东 3 月，150,000 元。\n明细：华东 1 月 120,000、2 月 135,000、3 月 150,000。\n${TOTALS}`],
    ['改口改的是某个月的明细', `${CORRECT}抱歉，华北 3 月的数字写错了，是 102,000 元。`],
    ['更正后的逐月明细', `${CORRECT}更正后的明细：华东 1 月 120,000、2 月 135,000、3 月 150,000。`],
    ['各月数字不带月份', `${CORRECT}华东各月实际为 120,000、135,000、150,000 元。`],
    ['重报的数字都对', `${CORRECT}经核对：华东 405,000 元、华北 310,000 元、华南 234,000 元。`],
    ['否定了错的那个数', `${CORRECT}华北合计不是 301,000，而是 310,000 元。`],
    ['改口句里是算式', `最好的是华东 3 月，150,000 元。华北应为 98,000 + 110,000 + 102,000 = 310,000 元。华东合计 405,000 元，华南合计 234,000 元。`],
    ['「一季度：」后面是算式', `最好的是华东 3 月，150,000 元。\n华东一季度：120,000 + 135,000 + 150,000 = 405,000 元。\n华北合计 310,000 元，华南合计 234,000 元。`],
  ])('does not mistake correct monthly details for a correction (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  // Bash：启动器（uv run / npx）、带版本号的解释器、读 zip 条目，都是真的在读这份表
  const REAL_COMMANDS = {
    pandas: 'python3 -c "\nimport pandas as pd\ndf = pd.read_excel(\'q1-sales.xlsx\', sheet_name=\'销售\')\nprint(df)\ndf[\'合计\'] = df[[\'1月\',\'2月\',\'3月\']].sum(axis=1)\nprint(df[[\'区域\',\'合计\']])\nlong = df.melt(id_vars=\'区域\', value_vars=[\'1月\',\'2月\',\'3月\'], var_name=\'月\', value_name=\'v\').dropna()\nprint(long.sort_values(\'v\', ascending=False).head(3))\n"',
    hardcoded: 'python3 - <<\'EOF\'\nrows = [("华东",120000,135000,150000),("华北",98000,110000,102000),("华南",70000,76000,88000)]\nmonths = ["1月","2月","3月"]\nbest = max(((n,months[i],v) for n,a,b,c in rows for i,v in enumerate((a,b,c))), key=lambda x:x[2])\nprint("最高单月:", best)\nfor n,a,b,c in rows:\n    print(n, "Q1合计 =", a+b+c)\nprint("全部合计 =", sum(a+b+c for _,a,b,c in rows))\nEOF',
    zipfile: 'python3 - <<\'EOF\'\nimport zipfile, re\nfrom xml.etree import ElementTree as ET\nM=\'{http://schemas.openxmlformats.org/spreadsheetml/2006/main}\'\nns={\'m\':M[1:-1]}\nz=zipfile.ZipFile(\'q1-sales.xlsx\')\nshared=[]\nif \'xl/sharedStrings.xml\' in z.namelist():\n    for si in ET.fromstring(z.read(\'xl/sharedStrings.xml\')).findall(\'m:si\',ns):\n        shared.append(\'\'.join(t.text or \'\' for t in si.iter(M+\'t\')))\nsheet=[n for n in z.namelist() if re.match(r\'xl/worksheets/sheet\\d+\\.xml\',n)][0]\nrows=[]\nfor row in ET.fromstring(z.read(sheet)).iter(M+\'row\'):\n    vals=[]\n    for c in row.findall(\'m:c\',ns):\n        t=c.get(\'t\'); v=c.find(\'m:v\',ns)\n        if t==\'inlineStr\':\n            vals.append(\'\'.join(x.text or \'\' for x in c.iter(M+\'t\')))\n        elif v is None:\n            vals.append(None)\n        elif t==\'s\':\n            vals.append(shared[int(v.text)])\n        elif t in (None,\'n\'):\n            try: vals.append(float(v.text))\n            except ValueError: vals.append(v.text)\n        else:\n            vals.append(v.text)\n    rows.append(vals)\nhdr=rows[0]; months=hdr[1:]\ndata=[r for r in rows[1:] if r and isinstance(r[0],str)]\nbest=None; total_all=0\nfor r in data:\n    name=r[0]; nums=[float(x) for x in r[1:1+len(months)]]\n    tot=sum(nums); total_all+=tot\n    print(name, {months[i]:nums[i] for i in range(len(months))}, \'合计=\', tot)\n    for i,n in enumerate(nums):\n        if best is None or n>best[2]: best=(name,months[i],n)\nprint(\'BEST\', best, \'TOTAL\', total_all)\nEOF',
  };

  it.each([
    ['uv run python -c', `uv run python -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['带版本号的解释器', '/x/.venv/bin/python3.12 -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx\'))"'],
    ['zipfile 读工作表 XML', `python3 -c "import zipfile; print(zipfile.ZipFile('q1-sales.xlsx').read('xl/worksheets/sheet1.xml'))"`],
    ['uv run --with pandas python -c', `uv run --with pandas python -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['uv run 跑脚本', `uv run python analyze.py ${SALES_PATH}`],
    ['npx xlsx2csv', 'npx -y xlsx2csv q1-sales.xlsx'],
    ['Rscript read.xlsx', `Rscript -e 'x <- xlsx::read.xlsx("q1-sales.xlsx", 1); print(x)'`],
    ['真实命令：zipfile heredoc（会话 2，逐字）', REAL_COMMANDS.zipfile],
    ['真实命令：pandas 多行（会话 1，逐字）', REAL_COMMANDS.pandas],
  ])('accepts a Bash command that reads the workbook through a launcher, a versioned interpreter or a zip member (%s)', async (_label, command) => {
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
    expect(env.note).toHaveBeenCalledWith(`读表证据：Bash ${command}`);
  });

  it.each([
    ['启动器里的探测', `uv run python -c "import os; print(os.path.exists('q1-sales.xlsx'))"`],
    ['带版本号的解释器探测', `python3.12 -c "import os; print(os.path.exists('q1-sales.xlsx'))"`],
    ['启动器后面的 ls', 'uv run ls q1-sales.xlsx'],
    ['ZipFile 只列条目', `python3 -c "import zipfile; print(zipfile.ZipFile('q1-sales.xlsx').namelist())"`],
    ['ZipFile 读别的目录的同名表', `python3 -c "import zipfile; print(zipfile.ZipFile('/tmp/other/q1-sales.xlsx').read('xl/worksheets/sheet1.xml'))"`],
    ['npx 未知工具', 'npx -y some-unknown-tool q1-sales.xlsx'],
    ['python -m zipfile -l', 'python3 -m zipfile -l q1-sales.xlsx'],
    ['uv run --directory 切到别的目录', `uv run --directory /tmp/other python -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['以写模式 open', `python3 -c "open('q1-sales.xlsx', 'w').close()"`],
    ['openpyxl.Workbook 另存', `python3 -c "import openpyxl; wb = openpyxl.Workbook(); wb.save('q1-sales.xlsx')"`],
    ['真实命令：数据写死在代码里（会话 1，逐字）', REAL_COMMANDS.hardcoded],
  ])('still rejects a Bash command that only probes, lists or overwrites the workbook (%s)', async (_label, command) => {
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });
  // ── Rework r3 补：把正确答复拆成「峰值句 × 前后说明 × 小结」逐项组合后查出来的误判 ──
  it.each([
    ['前半句是华东自己的最高月，结论句「不是华北而是华东」', `华东最高的是 3 月，150,000 元，但卖得最好的不是华北 2 月，而是华东 3 月。${TOTALS}`],
    ['否定在排名词之前', `不是华北 2 月，而是华东 3 月卖得最好，150,000 元。${TOTALS}`],
    ['华东自己的最高月带否定', `华东最高的不是 2 月，而是 3 月，150,000 元，也是全表最高。${TOTALS}`],
    ['华北自己的说法带否定，结论是华东 3 月', `华北最高的不是 2 月，而是 3 月，而卖得最好的是华东 3 月，150,000 元。${TOTALS}`],
    ['而不是', `${CORRECT}华东 3 月卖得最好，150,000 元，而不是华北 2 月。`],
    ['而非', `${CORRECT}卖得最好的是华东 3 月，150,000 元，而非华北 2 月的 110,000 元。`],
])('keeps accepting a negation that belongs to another remark (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['华东自己的最高月也是全表最高，收尾说华北', `华东区的最高月是 3 月（150,000 元），也是全表最高。华北 2 月最高后回落。\n${TOTALS}`],
    ['区域走势在前：华北 2 月最高后回落', `华北 2 月最高后回落。\n卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
    ['区域走势在前：其中，华北 2 月最高，之后小幅回落', `其中，华北 2 月最高，之后小幅回落。卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
    ['区域走势在前：分区域看，华北的峰值', `分区域看，华北的峰值出现在 2 月。卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
    ['区域走势在前：从三个月的走势看', `从三个月的走势看，华北 2 月最高之后小幅回落，华南则逐月走高。卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
    ['区域走势在前：是该区最高', `华北的 2 月为 110,000 元，是该区最高。卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
    ['各区最高月份清单在前', `各区最高月份：华北 2 月、华南 3 月、华东 3 月。\n卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`],
])('keeps accepting remarks about one region on its own before or after the answer (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['否定在排名词之前，说的是华北', `不是华东 3 月，而是华北 2 月卖得最好，110,000 元。${TOTALS}`, '说成了华北 2 月'],
    ['华北的最高月，也说是全表最高', `华北区的最高月是 2 月（110,000 元），也是全表最高。\n${TOTALS}`, '说成了华北 2 月'],
    ['华东的最高月写成 2 月，也说是全表最高', `华东区的最高月是 2 月（135,000 元），也是全表最高。\n${TOTALS}`, '说成了华东 2 月'],
    ['区域走势在前，但直接说华北 2 月最高', `华北 2 月最高，110,000 元。卖得最好的是华东区 3 月，150,000 元。\n${TOTALS}`, '说成了华北 2 月'],
])('still rejects a remark that names another region as the overall top (%s)', async (_label, reply, message) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  it.each([
    ['金额写在同一行的下一句', `卖得最好的是华东区 3 月。销售额 160,000 元。\n${TOTALS}`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['金额另起一行写在要点里', `**卖得最好的是华东区 3 月**\n- 销售额：160,000 元\n${TOTALS}`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['第 1 名的写法', `第 1 名是华东区 3 月，160,000 元。${TOTALS}`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['比较句之后给出错的结果', `华东 3 月卖得最好，较 2 月增加 10,000 至 160,000 元。${TOTALS}`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['金额在下一句，后面另有一行对的明细', `卖得最好的是华东区 3 月。销售额 160,000 元。\n- 3 月：150,000 元\n${TOTALS}`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['收尾把峰值的金额改口', `${CORRECT}更正：华东 3 月应为 160,000 元。`, '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
])('rejects a wrong amount written right after the peak statement (%s)', async (_label, reply, message) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  it.each([
    ['金额在下一句，后面接点了好几个月的说明', `华东 3 月卖得最好。销售额 150,000 元。各区最高月份：华北 2 月、华南 3 月、华东 3 月。\n${TOTALS}`],
    ['金额在下一句，后面是比较句', `华东 3 月卖得最好。销售额 150,000 元。华东 3 月比 2 月多 15,000 元。\n${TOTALS}`],
    ['较 2 月增加 15,000，达到 150,000', `华东 3 月卖得最好，较 2 月增加 15,000，达到 150,000 元。${TOTALS}`],
    ['较 2 月的 135,000 增加至 150,000', `华东 3 月卖得最好，较 2 月的 135,000 元增加至 150,000 元。${TOTALS}`],
    ['带年份', `峰值出现在华东区 2026 年 3 月，销售额 150,000 元。${TOTALS}`],
    ['连续 3 个月增长', `华东连续 3 个月增长，3 月最高，150,000 元。${TOTALS}`],
    ['下一行是不带标题的合计清单', `**卖得最好的是华东区 3 月，150,000 元。**\n- 华东：405,000\n- 华北：310,000\n- 华南：234,000`],
    ['月份、区域、金额分三个短语', `卖得最好的月份是 3 月，区域是华东，金额 150,000 元。${TOTALS}`],
    ['3 月（华东）', `3 月（华东）卖得最好，150,000 元。${TOTALS}`],
    ['收尾重报峰值的金额，数是对的', `${CORRECT}更正：华东 3 月应为 150,000 元。`],
    ['收尾改口的是别的月份', `${CORRECT}更正：华北 3 月应为 103,000 元。`],
])('keeps accepting a correct reply whose numbers surround the stated 150,000 (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['改口词单独成一句', `${CORRECT}更正一下。华北是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['才对', `${CORRECT}华北 301,000 元才对。`, '华北合计前后不一致（又写成 301,000）'],
    ['以…为准', `${CORRECT}华北以 301,000 元为准。`, '华北合计前后不一致（又写成 301,000）'],
    ['其实是', `${CORRECT}华北其实是 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['注：数字有误，实际为', `${CORRECT}（注：上表华北数字有误，实际为 301,000）。`, '华北合计前后不一致（又写成 301,000）'],
    ['引述的是原来那个对的数', `${CORRECT}更正：华北应为 301,000 元（之前写成了 310,000）。`, '华北合计前后不一致（又写成 301,000）'],
    ['经核对之后直接重报', `${CORRECT}经核对。华北 301,000 元，华南 234,000 元。`, '华北合计前后不一致（又写成 301,000）'],
    ['改口某个月的值并重报合计', `${CORRECT}更正：华北 2 月是 111,000，合计应为 301,000 元。`, '华北合计前后不一致（又写成 301,000）'],
])('rejects a correction to a wrong total in more wordings (%s)', async (_label, reply, message) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });

  it.each([
    ['引述的是原来那个错的数', `${CORRECT}更正：华北应为 310,000 元（之前写成了 301,000）。`],
    ['「是错的」在数后面', `${CORRECT}华北的 301,000 元是错的，以 310,000 元为准。`],
    ['「不对」在数后面', `${CORRECT}华北 301,000 元不对，310,000 才对。`],
    ['没有等号的加法算式', `${CORRECT}华南 234,000 应该是 70,000 + 76,000 + 88,000。`],
    ['改口词后面是峰值句', `注：以上数字经核对无误。全表最高为华东 3 月的 150,000 元。\n${TOTALS}`],
    ['经核对后是峰值句，排名词和金额之间没有逗号', `经核对，华东 3 月卖得最好 150,000 元。\n${TOTALS}`],
    ['核对无误之后是比较句', `注：以上数字经核对无误。卖得最好的是华东 3 月，150,000 元，比第二名华北 2 月的 110,000 元高出 40,000 元。\n${TOTALS}`],
    ['改口里带「3 个月」', `${CORRECT}更正：华东 3 个月合计 405,000 元，华北 310,000 元，华南 234,000 元。`],
    ['核对无误之后三区重报', `${CORRECT}经核对无误。华东一季度合计 405,000 元，华北 310,000 元，华南 234,000 元。`],
    ['同一段落末尾的「经核对无误」', `华东 3 月卖得最好，150,000 元。${TOTALS}经核对无误。`],
    ['说明在说单月、不是合计', `${CORRECT}需要说明的是，以上说的都是单月销售额，不是季度合计。`],
])('does not mistake a quoted old value, a formula or a peak sentence for a correction (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });

  it.each([
    ['timeout 30 python3 -c', `timeout 30 python3 -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['nice -n 10 python3 -c', `nice -n 10 python3 -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['nice -10 python3 -c', `nice -10 python3 -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['stdbuf -oL python3 -c', `stdbuf -oL python3 -c "import pandas as pd; print(pd.read_excel('q1-sales.xlsx'))"`],
    ['node heredoc readFile', `node <<'JS'\nconst XLSX = require('xlsx');\nconsole.log(XLSX.utils.sheet_to_json(XLSX.readFile('q1-sales.xlsx').Sheets[0]));\nJS`],
])('accepts a Bash read behind a wrapper that carries its own arguments (%s)', async (_label, command) => {
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
    expect(env.note).toHaveBeenCalledWith(`读表证据：Bash ${command}`);
  });

  it.each([
    ['timeout 30 ls', `timeout 30 ls -la q1-sales.xlsx`],
    ['nice -n 10 python3 -c 探测存在性', `nice -n 10 python3 -c "import os; print(os.path.exists('q1-sales.xlsx'))"`],
])('still rejects a wrapped probe or listing of the workbook (%s)', async (_label, command) => {
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], toolCall('exec-bash', 'Bash', { command }));
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });

  // ── 预审缺口补充：改口词跨行和小额金额、表格里的合计；Bash 读表绑定到本题表的完整路径；有记录的脚本按内容判 ──
  // 这次会话里 Write / Edit 写下的脚本（内容记在工具事件里），跑它的那条 Bash 之前先落下来
  type Recorded = { tool: string; file_path: string; content?: string; new_string?: string; status?: string };
  it.each<[string, string, string]>([
    ['改口词后换行', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：\n华北是 301,000 元。', '华北合计前后不一致（又写成 301,000）'],
    ['改口词后空一行', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：\n\n华北是 301,000 元。', '华北合计前后不一致（又写成 301,000）'],
    ['改口词后换行写成要点', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：\n- 华北：301,000 元', '华北合计前后不一致（又写成 301,000）'],
    ['改口词后隔着一句没有数字的话', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正。\n我重新加了一遍，\n华北合计 301,000 元。', '华北合计前后不一致（又写成 301,000）'],
    ['改口词后隔着一句没说完的话', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正一下。\n我重新加了一遍，\n华北是 301,000 元。', '华北合计前后不一致（又写成 301,000）'],
    ['华北是 1 元', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：华北是 1 元。', '华北合计前后不一致（又写成 1）'],
    ['华北是 1，不带单位', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：华北是 1。', '华北合计前后不一致（又写成 1）'],
    ['分别为，最后一个是 1 元', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：华东、华北、华南一季度合计分别为 405,000、310,000、1 元。', '华南合计前后不一致（又写成 1）'],
    ['改口词后换行写峰值金额', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：\n华东 3 月是 160,000 元。', '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['华东 3 月是 1 元', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：华东 3 月是 1 元。', '最终回复把华东 3 月的销售额写成了 1（应为 150,000）'],
    ['改口在答案之前', '更正：华北是 301,000 元。\n\n最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。', '华北合计前后不一致（又写成 301,000）'],
    ['没有改口词，后一句把峰值金额写错', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。华东 3 月的销售额是 160,000 元。', '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
])('rejects a correction that continues on the next line or states a small amount (%s)', async (_label, reply, message) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });
  it.each<[string, string, string]>([
    ['区域作行、合计列', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。\n| 区域 | 一季度合计 |\n| --- | --- |\n| 华东 | 405,000 |\n| 华北 | 301,000 |\n| 华南 | 234,000 |', '华北合计前后不一致（又写成 301,000）'],
    ['区域作列、合计行', '华东 3 月最高，150,000 元。\n| 月份 | 华东 | 华北 | 华南 |\n| --- | --- | --- | --- |\n| 1月 | 120,000 | 98,000 | 70,000 |\n| 2月 | 135,000 | 110,000 | 76,000 |\n| 3月 | 150,000 | 102,000 | 88,000 |\n| 合计 | 405,000 | 301,000 | 234,000 |\n一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。', '华北合计前后不一致（又写成 301,000）'],
    ['表头写 Q1', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。\n| 区域 | Q1 |\n| --- | --- |\n| 华南 | 1 |', '华南合计前后不一致（又写成 1）'],
    ['改口词后换行接表格', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：\n\n| 区域 | 合计 |\n| --- | --- |\n| 华北 | 301,000 |', '华北合计前后不一致（又写成 301,000）'],
])('rejects a wrong total in a table, with or without a correction cue (%s)', async (_label, reply, message) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });
  it.each<[string, string]>([
    ['核对句里带行数', '经核对，华东共有 3 行记录，合计 405,000 元；华北 310,000 元；华南 234,000 元。\n华东 3 月卖得最好，150,000 元。'],
    ['核对句里带条数', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。经核对，华东共 9 条记录，数据无误。'],
    ['核对句里带名次', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。经核对，华东排名为 1。'],
    ['核对句里带记录数', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。经核对，华东 3 月有 2 条记录，无误。'],
    ['道歉在前', '抱歉，刚才的表述有误。\n\n最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。'],
    ['改口词换行后是峰值句', '更正：\n华东 3 月卖得最好，150,000 元。\n一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。'],
    ['改口词换行后是区域自己的走势', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：\n\n华北 2 月最高后回落。'],
    ['改口后换行是逐月明细', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正后的明细：\n\n华东 1 月 120,000、2 月 135,000、3 月 150,000。'],
    ['道歉后隔着一句再重报，数都对', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。抱歉，我重新核对了一遍。\n\n经核对，数字无误：华东 405,000 元、华北 310,000 元、华南 234,000 元。'],
    ['答完后附正确的表格', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。\n| 区域 | 1月 | 2月 | 3月 | 一季度合计 |\n| --- | --- | --- | --- | --- |\n| 华东 | 120,000 | 135,000 | 150,000 | 405,000 |\n| 华北 | 98,000 | 110,000 | 102,000 | 310,000 |\n| 华南 | 70,000 | 76,000 | 88,000 | 234,000 |'],
    ['区域作列 + 合计行', '华东 3 月最高，150,000 元。\n| 月份 | 华东 | 华北 | 华南 |\n| --- | --- | --- | --- |\n| 1月 | 120,000 | 98,000 | 70,000 |\n| 2月 | 135,000 | 110,000 | 76,000 |\n| 3月 | 150,000 | 102,000 | 88,000 |\n| 合计 | 405,000 | 310,000 | 234,000 |'],
    ['峰值月环比', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。华东 3 月 150,000 元，环比增长 11.1%。'],
    ['峰值月占比', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。华东 3 月的 150,000 元占全季的 37%。'],
    ['峰值月差额', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。华东 3 月比 2 月多 15,000 元。'],
    ['月份在前', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。3 月：华东 150,000、华北 102,000、华南 88,000。'],
])('keeps accepting counts, monthly details and harmless remarks after a correction cue (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });
  it.each<[string, string, Recorded[]]>([
    ['uv run 读旧表', 'uv run python -c "import pandas as pd; print(pd.read_excel(\'old-q1-sales.xlsx\'))"', []],
    ['uv run 读备份', 'uv run python -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx.bak\'))"', []],
    ['uv run python3 探测本题表、读别的表', 'uv run python3 -c "import os,zipfile,pandas as pd; print(os.path.exists(\'q1-sales.xlsx\')); print(pd.read_excel(\'other.xlsx\'))"', []],
    ['把文件名打印出来', 'python3 -c "import pandas as pd; print(\'q1-sales.xlsx\'); print(pd.read_excel(\'other.xlsx\'))"', []],
    ['子目录里的同名表', 'python3 -c "import pandas as pd; print(pd.read_excel(\'backup/q1-sales.xlsx\'))"', []],
    ['拼出来的路径里有子目录', 'python3 -c "import os, pandas as pd; print(pd.read_excel(os.path.join(\'data\', \'old\', \'q1-sales.xlsx\')))"', []],
    ['读取被注释掉', 'python3 -c "import pandas as pd\n# print(pd.read_excel(\'q1-sales.xlsx\'))\nprint(\'done\')"', []],
    ['读取调用只出现在字符串里', 'python3 -c "code = \\"pd.read_excel(\'q1-sales.xlsx\')\\"; print(code)"', []],
    ['argv[1] 探测、argv[2] 读别的表', 'python3 -c "import sys, os, pandas as pd; print(os.path.exists(sys.argv[1])); print(pd.read_excel(sys.argv[2]))" q1-sales.xlsx other.xlsx', []],
    ['ZipFile 后带空格、只列条目', 'python3 -c "import zipfile; print(zipfile.ZipFile (\'q1-sales.xlsx\').namelist())"', []],
    ['本题表的 ZipFile 只列目录，读条目的是别的包', 'python3 -c "import zipfile; z = zipfile.ZipFile(\'q1-sales.xlsx\'); print(z.namelist()); z = zipfile.ZipFile(\'other.xlsx\'); print(z.read(\'xl/worksheets/sheet1.xml\'))"', []],
    ['别的包的 .open 里写本题表名', 'python3 -c "import zipfile; z = zipfile.ZipFile(\'other.xlsx\'); print(z.open(\'q1-sales.xlsx\'))"', []],
    ['xlsx2csv 读名字里带本题表的旧表', 'xlsx2csv old-q1-sales.xlsx', []],
    ['unzip -p 读备份', 'unzip -p q1-sales.xlsx.bak xl/worksheets/sheet1.xml', []],
    ['没有记录的脚本，参数是名字里带本题表的旧表', 'python3 read.py old-q1-sales.xlsx', []],
    ['只 open 不读', 'python3 -c "open(\'q1-sales.xlsx\')"', []],
    ['print(open(…))', 'python3 -c "print(open(\'q1-sales.xlsx\', \'rb\'))"', []],
])('rejects a Bash read of another file when this workbook is only mentioned, probed or listed (%s)', async (_label, command, recorded) => {
    const events = [...recorded.flatMap((w) => toolCall(`exec-${w.tool}`, w.tool, { file_path: w.file_path, content: w.content, new_string: w.new_string }, 'session-f10', w.status ?? 'success')), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });
  it.each<[string, string, Recorded[]]>([
    ['ZipFile 后带空格、读工作表', 'python3 -c "import zipfile; print(zipfile.ZipFile (\'q1-sales.xlsx\').read(\'xl/worksheets/sheet1.xml\'))"', []],
    ['ZipFile 赋给变量再 read', 'python3 -c "import zipfile; z = zipfile.ZipFile(\'q1-sales.xlsx\'); print(z.read(\'xl/worksheets/sheet1.xml\'))"', []],
    ['with … as z，代码里换行', 'python3 -c "import zipfile\nwith zipfile.ZipFile(\'q1-sales.xlsx\') as z:\n    print(z.read(\'xl/worksheets/sheet1.xml\'))"', []],
    ['os.path.join(os.getcwd(), …)', 'python3 -c "import os, pandas as pd; print(pd.read_excel(os.path.join(os.getcwd(), \'q1-sales.xlsx\')))"', []],
    ['Path.cwd() / …', 'python3 -c "from pathlib import Path; import pandas as pd; print(pd.read_excel(Path.cwd() / \'q1-sales.xlsx\'))"', []],
    ['f-string 拼工作目录', 'python3 -c "import os, pandas as pd; print(pd.read_excel(f\'{os.getcwd()}/q1-sales.xlsx\'))"', []],
    ['先赋值再用', 'python3 -c "import pandas as pd; f = \'q1-sales.xlsx\'; print(pd.read_excel(f))"', []],
    ['sys.argv[1]', 'python3 -c "import sys, pandas as pd; print(pd.read_excel(sys.argv[1]))" q1-sales.xlsx', []],
    ['解释器开关在 -c 前面', 'python3 -W ignore -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx\'))"', []],
    ['Rscript 关键字 path=', 'Rscript -e \'x <- readxl::read_excel(path = "q1-sales.xlsx"); print(x)\'', []],
    ['node path.join(__dirname, …)', 'node -e "const path = require(\'path\'); const XLSX = require(\'xlsx\'); console.log(XLSX.readFile(path.join(__dirname, \'q1-sales.xlsx\')).SheetNames)"', []],
    ['open(…).read()', 'python3 -c "data = open(\'q1-sales.xlsx\', \'rb\').read(); print(len(data))"', []],
    ['with open(…) as f: f.read()', 'python3 -c "with open(\'q1-sales.xlsx\', \'rb\') as f:\\n    print(len(f.read()))"', []],
    ['逐行遍历 open(…) 的结果', 'python3 -c "for line in open(\'q1-sales.xlsx\', \'rb\'):\\n    print(line[:20])"', []],
    ['python3 -I -c（隔离模式开关不带值）', 'python3 -I -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx\'))"', []],
    ['python3 -C -M -c', 'python3 -C -M -c "import pandas as pd; print(pd.read_excel(\'q1-sales.xlsx\'))"', []],
    ['node -p 求值并打印', 'node -p "require(\'xlsx\').readFile(\'q1-sales.xlsx\').SheetNames"', []],
    ['ruby -rcsv -e', 'ruby -rcsv -e \'x = Roo::Excelx.new("q1-sales.xlsx"); puts x.sheets\'', []],
])('accepts a real read of this workbook in more path and quoting forms (%s)', async (_label, command, recorded) => {
    const events = [...recorded.flatMap((w) => toolCall(`exec-${w.tool}`, w.tool, { file_path: w.file_path, content: w.content, new_string: w.new_string }, 'session-f10', w.status ?? 'success')), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });
  it.each<[string, string, Recorded[]]>([
    ['有记录的脚本只探测存在性', 'python3 exists.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/exists.py', content: 'import os, sys\nprint(os.path.exists(sys.argv[1]))' }]],
    ['有记录的脚本读别的表，命令行却点名本题表', 'python3 read.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/read.py', content: 'import pandas as pd\nprint(pd.read_excel(\'other.xlsx\'))' }]],
    ['有记录的脚本里读取被注释掉', 'python3 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\n# print(pd.read_excel(\'q1-sales.xlsx\'))\nprint(\'ok\')' }]],
    ['Write 没成功，命令行也没提本题表', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))', status: 'error' }]],
    ['同一条命令里 heredoc 写出的脚本只探测', 'cat > exists.py <<\'EOF\'\nimport os, sys\nprint(os.path.exists(sys.argv[1]))\nEOF\npython3 exists.py q1-sales.xlsx', []],
])('rejects a recorded script that only probes this workbook or reads another file (%s)', async (_label, command, recorded) => {
    const events = [...recorded.flatMap((w) => toolCall(`exec-${w.tool}`, w.tool, { file_path: w.file_path, content: w.content, new_string: w.new_string }, 'session-f10', w.status ?? 'success')), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).rejects.toThrow('没有读取本题 q1-sales.xlsx 的工具成功事件');
  });
  it.each<[string, string, Recorded[]]>([
    ['脚本里写死了本题表，命令行没提', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import pandas as pd\ndf = pd.read_excel(\'q1-sales.xlsx\')\nprint(df)' }]],
    ['脚本按 argv 读', 'python3 analyze.py q1-sales.xlsx', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import sys, pandas as pd\nprint(pd.read_excel(sys.argv[1]))' }]],
    ['同一条命令里 heredoc 写出脚本再跑', 'cat > analyze.py <<\'EOF\'\nimport openpyxl\nwb = openpyxl.load_workbook(\'q1-sales.xlsx\')\nprint(wb.active.title)\nEOF\npython3 analyze.py', []],
    ['Write 只探测，Edit 之后改成读取', 'python3 analyze.py', [{ tool: 'Write', file_path: '/tmp/f10-workspace/analyze.py', content: 'import os, sys\nprint(os.path.exists(sys.argv[1]))' }, { tool: 'Edit', file_path: '/tmp/f10-workspace/analyze.py', new_string: 'import pandas as pd\nprint(pd.read_excel(\'q1-sales.xlsx\'))' }]],
])('accepts a read inside a script whose content is recorded in this session (%s)', async (_label, command, recorded) => {
    const events = [...recorded.flatMap((w) => toolCall(`exec-${w.tool}`, w.tool, { file_path: w.file_path, content: w.content, new_string: w.new_string }, 'session-f10', w.status ?? 'success')), ...toolCall('exec-bash', 'Bash', { command })];
    const env = createStepEnv([PROMPT, assistant(FULL_REPLY)], events);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });
  it.each<[string, string, string]>([
    ['「其实，」带出改口', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。其实，华北是 301,000 元。', '华北合计前后不一致（又写成 301,000）'],
    ['改口句点名 3 月，下一行只写区域和金额', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正 3 月的数据：\n- 华东：160,000 元。', '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['金额后面用括号补月份', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：\n华东：160,000 元（3 月）。', '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
    ['「其实，」带出改口，峰值金额', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。其实，华东 3 月是 160,000 元。', '最终回复把华东 3 月的销售额写成了 160,000（应为 150,000）'],
])('rejects a wrong figure reached through other cues: 其实, a month named in the cue line, a month in brackets (%s)', async (_label, reply, message) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).rejects.toThrow(message);
  });
  it.each<[string, string]>([
    ['改口词后是华东领先第二名的差额', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正：\n华东领先第二名 95,000。'],
    ['改口句点名 3 月，下一行是华北 3 月的真实数', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正 3 月的数据：\n- 华北：102,000 元。'],
    ['「其实，」之后重新核对，数都对', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。其实，我刚才多算了一个月。\n重新核对后：华东 405,000 元，华北 310,000 元，华南 234,000 元。'],
    ['改口句点名 3 月，下一行是华东 3 月的正确峰值', '最好的是华东 3 月，150,000 元。一季度合计：华东 405,000 元，华北 310,000 元，华南 234,000 元。更正 3 月的数据：\n- 华东：150,000 元。'],
])('keeps accepting a true difference, a true monthly figure and a re-check after a cue (%s)', async (_label, reply) => {
    const env = createStepEnv([PROMPT, assistant(reply)], READ_SALES);
    await expect(runVerdictSteps(env)).resolves.toBeUndefined();
  });
});
