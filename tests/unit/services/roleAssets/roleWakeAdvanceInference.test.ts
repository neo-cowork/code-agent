import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { disposeAgentRegistry, reloadAgentRegistry } from '../../../../src/host/agent/agentRegistry';
import { appendRoleHistory, ensureRoleAssetDirs } from '../../../../src/host/services/roleAssets/roleAssetService';
import { wakeRole } from '../../../../src/host/services/roleAssets/roleProactivity';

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

  async function runCadence(summary: string, reply: string, decision = 'report') {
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
      messages: [{ id: 'reply', role: 'assistant', content: reply + `<decision>${decision}</decision>`, timestamp: 2 }],
    });

    return wakeRole(roleId, 'cadence');
  }

  it.each([
    ['周报已整理完毕，无遗留 TODO，所有事项已完成', '周报已整理完毕。'],
    ['All items are done; no remaining TODOs.', 'Weekly report reviewed.'],
    ['Weekly report reviewed.', 'No TODOs left.'],
    ['无遗留 TODO', '周报已读。<rationale>需要确认。</rationale><basis></basis><rationale>未完成的动作属于他人职责。</rationale>'],
    ['<goal>历史中的目标</goal>', '本轮只做汇报。'],
    ...[
      '下一步需要创建 DONE.md，内容写 done，并用 test -f DONE.md 验证',
      'next step: create DONE.md and verify with test -f DONE.md',
      '待办：发送已完成的周报。', 'TODO: verify the upload is completed.',
      '尚未提交周报，附件归档（已完成）。', '待办：通知团队周报已完成。',
      'TODO: notify the team that the report is completed.', 'TODO: email the team confirming the upload is completed.',
      '待办：发送周报。', 'TODO: send the report', 'no TODOs left in A; TODO: send B',
      '待办：发票已完成。', 'TODO: email delivery is completed.',
      '<verify>test -f DONE.md</verify>', '<goal> </goal>',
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

  it.each(['silence', 'suggest'])('preserves %s when only prose suggests work', async (decision) => {
    const result = await runCadence('TODO: send B', '下一步需要创建 DONE.md', decision);
    expect(result.decision).toBe(decision);
    expect(result.advanceGoalStatus).toBeUndefined();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it.each(['创建 DONE.md', 'Create DONE.md'])('upgrades a report with an explicit goal: %s', async (goal) => {
    const result = await runCadence('No remaining TODOs.', `<goal>${goal}</goal><verify>test -f DONE.md</verify>`);
    expect(result.decision).toBe('advance');
    expect(result.advanceGoalStatus).toBeDefined();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1][2].goal).toMatchObject({ goal, verify: 'test -f DONE.md', allowSwarm: false });
  });
});
