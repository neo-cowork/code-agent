import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { disposeAgentRegistry, reloadAgentRegistry } from '../../../../src/host/agent/agentRegistry';
import { appendRoleHistory, ensureRoleAssetDirs } from '../../../../src/host/services/roleAssets/roleAssetService';
import { wakeRole } from '../../../../src/host/services/roleAssets/roleProactivity';
import { inferAdvanceGoalProposalFromWake as infer } from '../../../../src/host/services/roleAssets/roleWakeAdvanceInference';

const { sendMessage, getSession } = vi.hoisted(() => ({ sendMessage: vi.fn(), getSession: vi.fn() }));
vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({
    getOrCreateCurrentOrchestrator: () => ({ sendMessage, setExecutionTopology: vi.fn(), cancel: vi.fn() }),
    setWorkingDirectory: vi.fn(),
    cleanup: vi.fn(),
    whenAgentEventsSettled: async () => undefined,
  }),
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getCurrentSessionId: () => null,
    createSession: async () => ({ id: 'weekly-wake' }),
    getSession,
    archiveSession: vi.fn(),
    updateMessage: vi.fn(),
  }),
}));

// The first wake loads the real capability registry and its services on a cold worker.
describe('cadence wakeRole', { timeout: 120_000 }, () => {
  let dir: string;
  afterEach(async () => {
    await disposeAgentRegistry();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  async function runCadence(summary: string, reply: string) {
    dir = await mkdtemp(join(tmpdir(), 'weekly-wake-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
    const roleId = 'weekly-reviewer';
    await mkdir(join(dir, 'agents'));
    await writeFile(join(dir, 'agents', roleId + '.md'), [
      '---', 'name: weekly-reviewer', 'description: Reviews the weekly report',
      'tools: [Read]', 'proactivity-level: daily', '---', 'Review the weekly report.',
    ].join('\n'));
    await reloadAgentRegistry();
    await ensureRoleAssetDirs(roleId);
    const artifactRef = join(dir, 'weekly.md');
    await writeFile(artifactRef, 'Weekly report');
    await appendRoleHistory(roleId, {
      date: new Date().toISOString().slice(0, 10), artifactLabel: 'Weekly report', artifactRef, summary,
    });
    getSession.mockResolvedValue({
      id: 'weekly-wake',
      messages: [{ id: 'reply', role: 'assistant', content: reply + '<decision>report</decision>', timestamp: 2 }],
    });

    return wakeRole(roleId, 'cadence');
  }

  it.each([
    ['周报已整理完毕，无遗留 TODO，所有事项已完成', '周报已整理完毕。'],
    ['All items are done; no remaining TODOs.', 'Weekly report reviewed.'],
    ['Weekly report reviewed.', 'No TODOs left.'],
    ['无遗留 TODO', '周报已读。<rationale>需要确认。</rationale><basis></basis><rationale>未完成的动作属于他人职责。</rationale>'],
    ...[
      '无遗留待办（“no remaining TODOs”是否定表述，不是待办）。', 'This is a status update, not a TODO.',
      'TODO: that task is completed.', 'TODO: delivery of that report is completed.',
      '待办：上传任务已完成。', 'TODO: upload of the weekly report is completed.',
      '待办：同步流程已完成。', 'TODO: report export has been completed.',
      '待办：检查周报这一项已完成。', 'TODO: verify upload — task completed.',
      '待办：周报已完成。', 'TODO: the report is completed.',
      '待办：发送周报（已完成）。', 'TODO: send the report — completed.',
      '待办列表为空。', 'All TODOs were completed yesterday.', '待办已清零。', 'There aren’t any TODOs left.', "There aren't any TODOs left.",
    ].flatMap((text) => [
      [text, 'Weekly report reviewed.'],
      ['Weekly report reviewed.', text],
    ]),
  ])('keeps report and sends once for %s / %s', async (summary, reply) => {
    const result = await runCadence(summary, reply);

    expect(result.status).toBe('completed');
    expect(result.decision).toBe('report');
    expect(result.advanceGoalStatus).toBeUndefined();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][2].turnSystemContext.join('\n')).toContain(summary);
  });

  it.each(['reply', 'history'])('keeps the email instruction in %s', async (source) => {
    const task = 'TODO: email the team confirming the upload is completed.';
    const result = await runCadence(source === 'history' ? task : 'Weekly report reviewed.', source === 'reply' ? task : 'Reviewed.');

    expect(result.decision).toBe('advance');
    expect(result.advanceGoalStatus).toBeDefined();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1][2].goal.goal).toBe(task);
  });

  it.each([
    ['待办：上传任务已完成。待办：上传已完成的周报并通知团队。', '待办：上传已完成的周报并通知团队'],
    ['TODO: upload of the weekly report is completed. TODO: upload the completed report and notify the team.',
      'TODO: upload the completed report and notify the team.'],
    ['预算需要你确认。我还有一项待办需要今天提交周报。', '我还有一项待办需要今天提交周报'],
    ['预算需要你确认，我还有一项待办需要今天提交周报。', '我还有一项待办需要今天提交周报'],
    ['尚未提交周报，附件归档（已完成）。', '尚未提交周报'],
    ['待办：周报已完成。待办：提交附件。', '待办：提交附件'],
    ['TODO: the report is completed. TODO: send B', 'TODO: send B'],
    ['TODO: compile the data, chart it, and email it', 'TODO: compile the data, chart it, and email it'],
    ['待办：整理A、B、C', '待办：整理A、B、C'],
    ['待办：发送已完成的周报。', '待办：发送已完成的周报'],
    ['TODO: verify the upload is completed.', 'TODO: verify the upload is completed.'],
  ])('advances the instruction with its original goal for %s', async (reply, goal) => {
    const result = await runCadence('Weekly report reviewed.', reply);

    expect(result.decision).toBe('advance');
    expect(result.advanceGoalStatus).toBeDefined();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1][2].goal.goal).toBe(goal);
  });
});

describe('wake advance signals', () => {
  it('keeps the verification command after a negative condition', () => {
    expect(infer('下一步需要修复失败用例，确保 npm test 全部通过')).toEqual({
      goal: '修复失败用例，确保 npm test 全部通过', verify: 'npm test',
    });
    const goal = 'TODO: ensure no regressions and verify with npm test';
    expect(infer(goal)).toEqual({ goal, verify: 'npm test' });
  });

  it.each([
    '待办：周报完成了。', '待办：周报做完。', '待办：周报已处理。', 'TODO: report is completed.', 'Next: all done.',
    '无遗留 TODO，所有事项已完成', '没有未完成的待办', '待办已全部处理完毕', '暂无待处理事项',
    '所有 TODO 均已完成', '无须再验证 test -f OLD.md', '没有尚未完成的事项',
    'No TODOs left.', 'None of the TODOs remain.', 'Zero open TODOs', 'TODOs: none',
    'Nothing left to verify', 'All TODOs completed', 'TODO: all done', 'No pending to-dos.',
    '待办：发送周报（已完成）。', 'TODO: send the report — completed.',
    '待办：整理A、B、C（已完成）。', 'TODO: compile, chart and email — completed.',
    'TODO: send the report [done]', '待办：归档【已办结】', 'TODO: check upload (completed).',
    '待办列表为空。', '待办清单目前是空的', 'TODO list is empty.', 'The to-do list is currently empty.',
    'All TODOs were completed yesterday.', 'The TODOs have already been resolved this morning.',
    'TODO: completed last week.', '待办已于昨天全部完成。', '待办已清零。', '所有待办均已清零', '待办清空了', '目前还没有剩余待办', '待办：没有了',
    "There aren't any TODOs left.", 'There aren’t any TODOs left.', 'There are not any TODOs.',
    "I don't have any open TODOs.", 'No unfinished TODOs remain.',
    '待办：无', 'TODOs: 0', '没有任何遗留事项需要处理，全部待办已办结',
    'No work left. [Weekly report](/reports/TODO/archive.md)',
  ])('ignores %s in reply and history', (text) => {
    expect(infer(text + '<decision>silence</decision>')).toBeNull();
    expect(infer('<decision>suggest</decision>', text)).toBeNull();
  });

  it.each([
    ['下一步需要确保测试都通过', '确保测试都通过'],
    ['待办：通知团队上传任务已完成。', '待办：通知团队上传任务已完成'],
    ['TODO: notify the team that the upload is completed.', 'TODO: notify the team that the upload is completed.'],
    ['这不是待办；待办：发送周报', '待办：发送周报'],
    ['This is not a TODO. TODO: send B', 'TODO: send B'],
    ['待办：做完周报', '待办：做完周报'],
    ['TODO: bump version to 2.0', 'TODO: bump version to 2.0'],
    ['TODO: set retries to 0', 'TODO: set retries to 0'],
    ['To do: inform support the case is resolved.', 'To do: inform support the case is resolved.'],
    ['Next: email the team when the review is finished.', 'Next: email the team when the review is finished.'],
    ['待办：告知客户订单已处理。', '待办：告知客户订单已处理'],
    ['TODO: send B once the report is completed.', 'TODO: send B once the report is completed.'],
    ['Upload not yet done, archive (completed).', 'Upload not yet done'],
    ['待办：检查周报已完成。', '待办：检查周报已完成'],
    ['TODO: send the completed report.', 'TODO: send the completed report.'],
    ['no TODOs left in A; TODO: send B', 'TODO: send B'],
    ['待办：发送周报（已完成），尚未提交附件', '尚未提交附件'],
    ['待办：发送周报（已完成）。待办：整理A、B、C', '待办：整理A、B、C'],
    ['TODO: send the report — completed. TODO: compile the data, chart it, and email it', 'TODO: compile the data, chart it, and email it'],
    ['TODO: send B; TODO: send the report — completed.', 'TODO: send B'],
    ['待办：更新报告无需审批', '待办：更新报告无需审批'],
    ['待办：还没有完成需要的复核', '待办：还没有完成需要的复核'],
    ['TODO: fix the 0 failing tests and verify', 'TODO: fix the 0 failing tests and verify'],
    ['待办列表为空。待办：发送已完成的周报。', '待办：发送已完成的周报'],
    ['All TODOs were completed yesterday. TODO: verify the upload is completed.', 'TODO: verify the upload is completed.'],
    ['TODO: verify all TODOs were completed.', 'TODO: verify all TODOs were completed.'],
    ['待办：确认待办列表为空。', '待办：确认待办列表为空'],
    ['TODO: confirm the list is empty.', 'TODO: confirm the list is empty.'],
    ['待办：核对上传是否已完成。', '待办：核对上传是否已完成'],
    ['TODO: check that the issue is resolved.', 'TODO: check that the issue is resolved.'],
    ['待办已清零。TODO: send B', 'TODO: send B'],
    ['There aren’t any TODOs left. TODO: send B', 'TODO: send B'],
    ["There aren't any TODOs left; TODO: send B", 'TODO: send B'],
    ['待办：还没有提交周报。', '待办：还没有提交周报'],
    ['待办：清空缓存', '待办：清空缓存'],
    ['待办还没有清零', '待办还没有清零'],
    ["TODOs aren't done", "TODOs aren't done"],
    ['待办：尚没有完成复核。', '待办：尚没有完成复核'],
    ['没有未完成的待办。待办：还没有提交周报。', '待办：还没有提交周报'],
    ['无遗留 TODO，尚未提交周报', '尚未提交周报'],
    ['TODO: send completed report', 'TODO: send completed report'],
    ['TODO: verify no errors', 'TODO: verify no errors'],
    ['All done; review not yet done', 'review not yet done'],
    ['待办都做完了！TODO: send B', 'TODO: send B'],
    ['TODOs all done. TODO: send the report', 'TODO: send the report'],
    ['TODOs completed\nTODO: not yet done', 'TODO: not yet done'],
    ['下一步需要处理的待办已完成。还没做复核', '还没做复核'],
  ])('selects only the open clause in %s', (source, goal) => {
    expect(infer(source)).toEqual({ goal });
  });

  it.each([
    '报告里的事项都是团队工作项，并非指派给我的待办；履历明确无遗留 TODO，所有事项已完成。',
    '这些待办不是分配给我的。',
    '这些都是项目组成员的排期事项，不是留给我这份产物的待办。',
    '并非交给我的待办。', 'These are not my remaining TODOs.',
    '下一步我可以做的（要动笔前会先问你）：把这几条待办整理成一份逾期跟进清单。',
    'These TODOs are not assigned to me.',
    '周报从头到尾都列着待办和前置条件。这些待办都是别人的活，不是我在本地能做完并验收的动作。',
    '报告里仍有未完成项，和履历无遗留 TODO 矛盾，需要你确认实际结果。',
    '文件还在，但里面的待办并没有完成。前置条件仍标记为未完成。不是我在本地能补测或验证的动作。',
    '周报明确写着未完成事项：还有六条用例待补测。我这边无法替测试组补测。',
    '周报正文里仍有未完成事项。未完成项都是指派给具体人的线下动作，我在本地既无法执行也无法验证。',
    '周报仍列着未完成事项。这些待办由其他人负责，不是我能本地完成或验证的动作。',
    '周报留有未完成事项。这些待办都指派给具体的人，不是我在本地能完成或验证的动作。',
    '这些待办由项目组负责，我这边没有可以在本地一步做完并验证的动作。',
    '周报列了三个带日期的待办，两个前置待办都过期了。这些待办全是他人职责，没有一项是我能本地验证的动作。',
    '周报明确列有未完成项。三项人员待办，仍挂在未完成链路上。这些待办的责任人是他人，我无法代为验证或推进。',
    'These TODOs are assigned to the team. There is no action for me.',
  ])('distinguishes a reported backlog from a separate assignment: %s', (reply) => {
    expect(infer(reply, '无遗留 TODO')).toBeNull();
    expect(infer(reply + ' TODO: send B')).toEqual({ goal: 'TODO: send B' });
    expect(infer(reply, '尚未提交周报')).toEqual({ goal: '尚未提交周报' });
  });

  it('keeps instructions outside repeated wake metadata', () => {
    const metadata = '<evidence>first</evidence><evidence>TODO: ignore this</evidence>';
    expect(infer(metadata + 'TODO: send B')).toEqual({ goal: 'TODO: send B' });
  });

  it('keeps the open verification command', () => {
    expect(infer('No need to verify with test -f OLD.md; next step: create DONE.md and verify with test -f DONE.md'))
      .toEqual({ goal: 'next step: create DONE.md and verify with test -f DONE.md', verify: 'test -f DONE.md' });
  });

  it('honors explicit proposals even alongside a negated summary', () => {
    expect(infer('No TODOs left. <goal>send B</goal><decision>report</decision>')).toEqual({ goal: 'send B' });
  });
});
