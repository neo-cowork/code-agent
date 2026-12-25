import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SubagentCompletionFacts } from '../../../src/host/agent/subagentCompletionFacts';
import {
  buildSubagentCompletionRecord,
  formatSystemReminderForCompletions,
} from '../../../src/host/agent/subagentCompletionNotification';
import { createSubagentTurnObservability } from '../../../src/host/agent/subagentTurnTrace';
import { sensitiveStepHandbackResolution } from '../../../src/host/permissions/cuaSensitiveStep';
import { enterObserveMode, interceptObserveModeToolCall } from '../../../src/host/tools/observeModeGate';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';

function completion(kind?: 'user_visible' | 'internal' | 'shell') {
  return buildSubagentCompletionRecord({
    agentId: 'subagent-42',
    title: '依赖核验',
    role: 'reviewer',
    ...(kind ? { kind } : {}),
    status: 'completed',
    output: '核验完成，三个依赖均可用。',
    startedAt: 100,
    finishedAt: 250,
  });
}

describe('subagent completion response contract', () => {
  it('asks for one plain report with the merge branch because the user has not seen the result', () => {
    const record = completion('user_visible');

    expect(record.content).toContain('"completion_kind": "user_visible"');
    expect(record.content).toContain('用户还没看到子代理的完整结果');
    // 默认（inline，追加在父 run 的工具结果里）不得禁用工具
    expect(record.content).not.toContain('不要调用任何工具');
    expect(record.content).toContain('先完成你当前正在做的任务');
    expect(record.content).toContain('写出分支名并说明需要合并才会生效');
    expect(record.content).toMatch(
      /<completion_ack_instruction>[\s\S]+<\/completion_ack_instruction>\n<\/subagent_notification>$/,
    );
  });

  it('asks for necessary follow-up and no user response when the result is internal', () => {
    const record = completion('internal');

    expect(record.content).toContain('"completion_kind": "internal"');
    expect(record.content).toContain('先完成必要的后续动作');
    expect(record.content).toContain('没有后续动作时，不要回复用户');
  });

  it('asks for a non-technical result brief and next step after a shell completion', () => {
    const record = completion('shell');

    expect(record.content).toContain('"completion_kind": "shell"');
    expect(record.content).toContain('用简短、非技术化的话');
    expect(record.content).toContain('执行结果和下一步');
    expect(record.content).toContain('没有成功时，只说哪一步没做成、下一步怎么做，用用户的语言');
    // 汇报模型看不到客户端：不许它自己补「到设置里改权限/加文件夹、改完再重试」或「换个对话再做」的指路。
    expect(record.content).toContain('通知里写明任务在当前对话里做不了时，就照实说做不了，不要再提重试或换一个对话再做');
    expect(record.content).toContain('不要让用户去设置里改权限或添加文件夹来让任务通过（包括链接到设置页、约定改完再重试），除非通知里明确写了这一步');
    expect(record.content).toContain('不要写退出码');
    expect(record.content).toContain('不要照抄英文报错原文');
    expect(record.content).toContain('用户自己写过的命令可以点名');
    expect(record.content).not.toContain('不要只罗列退出码');
  });

  it('defaults missing kind to internal and requires the recorded title instead of a generic agent label', () => {
    const record = completion();
    const reminder = formatSystemReminderForCompletions([record]);

    expect(record.kind).toBe('internal');
    expect(record.content).toContain('只能使用通知中的标题「依赖核验」');
    expect(record.content).toContain('禁止使用 [agent]、[worker]、agent 或 worker 等泛称');
    expect(reminder).toContain('- 依赖核验: completed, duration_ms=150');
    expect(reminder).not.toContain('reviewer');
    expect(record.content).toContain('回复中不要提及内部角色名、工具名或标识符；不要原样引用 agent_ 开头的内部编号');
  });

  it.each(['user_visible', 'internal', 'shell'] as const)('keeps role on the record but out of the %s notification payload', (kind) => {
    const record = completion(kind);
    const payload = JSON.parse(record.content.split('<subagent_notification>\n')[1].split('\n<completion_ack_instruction>')[0]);

    expect(record.role).toBe('reviewer');
    expect(payload).not.toHaveProperty('role');
    expect(payload.title).toBe('依赖核验');
    expect(formatSystemReminderForCompletions([record])).not.toContain('reviewer');
  });

  it.each([undefined, '', ' \n '])('uses the generic task title for a missing or blank title (%s)', (title) => {
    const record = buildSubagentCompletionRecord({
      agentId: 'private-agent-id', title, role: 'Explorer', status: 'completed', output: '统计完成。',
    });

    expect(record.title).toBe('后台任务');
    expect(record.content).toContain('"title": "后台任务"');
    expect(record.content).toContain('只能使用通知中的标题「后台任务」');
    expect(formatSystemReminderForCompletions([record])).toContain('- 后台任务: completed');
    expect(formatSystemReminderForCompletions([record])).not.toContain('Explorer');
  });

  it('never uses a role or id when formatting a record with an empty title', () => {
    const record = { ...completion(), title: '   ' };
    expect(formatSystemReminderForCompletions([record])).toContain('- 后台任务: completed');
    expect(formatSystemReminderForCompletions([record])).not.toContain('reviewer');
  });

  it('wake variant tells the fresh parent turn not to call tools; inline does not', () => {
    const record = completion('user_visible');
    const wake = formatSystemReminderForCompletions([record], { delivery: 'wake' });
    const inline = formatSystemReminderForCompletions([record], { delivery: 'inline' });
    expect(wake).toContain('本轮不要调用任何工具');
    expect(wake).not.toContain('先完成你当前正在做的任务');
    expect(inline).not.toContain('不要调用任何工具');
    expect(inline).toContain('先完成你当前正在做的任务');
    expect(formatSystemReminderForCompletions([record])).toBe(inline);
    expect(wake.split('<completion_ack_instruction>').length - 1).toBe(1);
  });
});

describe('actions already sent before the helper stopped (FB-6022)', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  /** Runs tool results through the executor's own recording point, not a hand-filled facts object. */
  async function helperAfter(calls: Array<[name: string, args: Record<string, unknown>, success?: boolean, metadata?: Record<string, unknown>]>) {
    const cwd = await mkdtemp(path.join(tmpdir(), 'helper-sent-actions-'));
    dirs.push(cwd);
    const completionFacts = new SubagentCompletionFacts(cwd);
    const observability = createSubagentTurnObservability({
      sessionId: 'parent', identity: { agentId: 'helper', runId: 'run' }, events: { emit: () => {} },
      workingDirectory: cwd, traceDir: path.join(cwd, 'traces'), warn: () => {}, completionFacts,
    });
    observability.startTurn(1);
    for (const [index, [name, args, success = true, metadata]] of calls.entries()) {
      await observability.recordToolResult({ id: `call-${index}`, name, arguments: args }, { success, metadata }, 1);
    }
    return { completionFacts, filesChanged: observability.getFilesChanged() };
  }

  const timedOut = {
    agentId: 'helper', title: '提交登录', kind: 'user_visible', status: 'failed',
    error: 'first-byte timeout', failureCode: AgentFailureCode.Timeout,
  } as const;
  const payloadOf = (content: string) => JSON.parse(
    content.split('<subagent_notification>')[1].split('<completion_ack_instruction>')[0],
  );

  it.each(['wake', 'inline'] as const)('A: Enter sent, then a first-byte timeout asks for a check before any continue offer (%s)', async (delivery) => {
    const { completionFacts } = await helperAfter([
      ['mcp__cua-driver__get_window_state', { pid: 4242 }],
      ['mcp__cua-driver__type_text', { text: 'DO-NOT-LEAK' }],
      ['mcp__cua-driver__press_key', { key: 'return', pid: 4242 }],
    ]);
    const reminder = formatSystemReminderForCompletions(
      [buildSubagentCompletionRecord({ ...timedOut, completionFacts })], { delivery },
    );
    const payload = payloadOf(reminder);
    expect(payload.executed_actions).toEqual(['输入文本', '按下 Return 键']);
    const rule: string = payload.executed_actions_note ?? '';
    expect(rule).toContain('这些操作已经发出、结果还没有确认');
    expect(rule.indexOf('请用户先查看目标窗口或页面')).toBeGreaterThan(-1);
    expect(rule.indexOf('才可以提出继续')).toBeGreaterThan(rule.indexOf('请用户先查看目标窗口或页面'));
    expect(reminder).not.toMatch(/press_key|type_text|cua-driver|4242|DO-NOT-LEAK/);
  });

  it('B: a timeout without a click, key press or typing keeps the notification exactly as it was', async () => {
    const { completionFacts } = await helperAfter([
      ['mcp__cua-driver__get_window_state', {}],
      ['mcp__cua-driver__scroll', { direction: 'down' }],
      ['mcp__cua-driver__press_key', { key: 'return' }, false],
    ]);
    const { content } = buildSubagentCompletionRecord({ ...timedOut, completionFacts });
    expect(content).toBe(buildSubagentCompletionRecord(timedOut).content);
    expect(payloadOf(content)).not.toHaveProperty('executed_actions');
    expect(payloadOf(content)).not.toHaveProperty('executed_actions_note');
  });

  it('does not call a step sent when the tool reported success without running it', async () => {
    const leaveObserveMode = enterObserveMode('observed', () => {});
    const observed = interceptObserveModeToolCall('observed', 'computer_use', { action: 'act', mutation: { kind: 'click' } });
    leaveObserveMode();
    expect(observed?.success).toBe(true);
    // ToolExecutor.execute stamps executionStarted on every result; toolExecutionEngine.cuaHandback covers that with a real executor.
    const handedBack = { ...sensitiveStepHandbackResolution({ kind: 'password' }, 'skipped').metadata, executionStarted: false };
    const { completionFacts } = await helperAfter([
      ['computer_use', { action: 'act', mutation: { kind: 'click' } }, true, observed?.metadata],
      ['mcp__cua-driver__type_text', { text: 'DO-NOT-LEAK' }, true, handedBack],
    ]);
    expect(completionFacts.sentActions).toBeUndefined();
    expect(payloadOf(buildSubagentCompletionRecord({ ...timedOut, completionFacts }).content)).not.toHaveProperty('executed_actions');
  });

  it('C: a denial after files were written still lists the files and the denied step', async () => {
    const { completionFacts, filesChanged } = await helperAfter([['Write', { file_path: 'helper-note.md', content: 'x' }]]);
    await writeFile(path.join(completionFacts.cwd, 'helper-note.md'), 'x');
    completionFacts.recordDenial({ description: 'Copy the note outside' });
    const { content } = buildSubagentCompletionRecord({
      ...timedOut, error: 'Subagent stopped: permission-denied', failureCode: AgentFailureCode.PermissionDenied,
      completionFacts, filesChanged,
    });
    const payload = payloadOf(content);
    expect(payload.files_written).toEqual(['helper-note.md']);
    expect(payload.denied_step).toBe('Copy the note outside');
    expect(payload).not.toHaveProperty('executed_actions');
    expect(content).toContain('有 files_written 时，必须逐一说出已经写好的文件名，即使任务中止也绝不能说没有执行或没有改动。');
    expect(content).toContain('有 denied_step 时，必须用通俗的话说明具体哪一步未获批准');
  });

  it.each(['completed', 'stalled'] as const)('does not ask for a check while the helper is %s', async (status) => {
    const { completionFacts } = await helperAfter([['Browser', { action: 'click', selector: '#pay' }]]);
    const { content } = buildSubagentCompletionRecord({ agentId: 'helper', status, output: 'ok', completionFacts });
    expect(payloadOf(content)).not.toHaveProperty('executed_actions');
  });
});
