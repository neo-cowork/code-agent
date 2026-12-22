import { afterEach, describe, expect, it } from 'vitest';
import type { AgentTreeNode } from '../../../src/shared/contract/agentTree';
import type { ToolCall } from '../../../src/shared/contract';
import { buildAgentRows } from '../../../src/renderer/utils/agentRows';
import { humanizeToolStep } from '../../../src/renderer/utils/humanizeToolStep';
import { deriveDelegationPresentation } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { zh, en } from '../../../src/renderer/i18n';

const longTask = 'Read the weekly meeting notes, summarize them into three bullets, and merge the completion table into the final weekly report.';
const call: ToolCall = {
  id: 'spawn-report', name: 'spawn_agent', arguments: { role: 'coder', task: longTask },
  result: { toolCallId: 'spawn-report', success: true, output: 'accepted', metadata: { agentId: 'report-agent' } },
};
function node(role: string): AgentTreeNode {
  return {
    id: 'report-agent', role, task: longTask, status: 'completed', statusLabel: '完成',
    children: [], worktreeState: { status: 'none' }, budgetSummary: {}, evidenceRefs: [], sources: ['spawnGuard'],
  };
}
afterEach(() => useAppStore.setState({ language: 'zh' }));

describe('spawned agent naming through public entries', () => {
  it.each([
    ['background', '助手', 'Background assistant'],
    ['coder', '编程员', 'Coder'],
    ['reviewer', '审阅员', 'Reviewer'],
    ['资料整理专家', '资料整理专家', '资料整理专家'],
    ['custom_ascii_role', '助手', 'Assistant'],
    ['constructor', '助手', 'Assistant'],
  ])('resolves %s without exposing the task or changing roleId', (role, chinese, english) => {
    for (const [language, t, expected] of [['zh', zh, chinese], ['en', en, english]] as const) {
      useAppStore.setState({ language });
      const source = node(role);
      const row = buildAgentRows({ members: [], tasks: [], nodes: [source] })[0];
      expect(row.name).toBe(expected);
      expect(row.roleId).toBe(role);
      expect(row.node?.task).toBe(longTask);
      const receipt = deriveDelegationPresentation(call, [], [source]);
      expect(receipt?.title).toBe(expected);
      expect(receipt?.title).not.toContain(longTask);
      const step = humanizeToolStep('spawn_agent', { role, task: longTask, description: longTask }, t);
      expect(step).toBe(t.toolStepHumanize.subagentSpawn.replace('{description}', expected));
      expect(step).not.toContain(longTask);
    }
  });

  it('uses the localized role on both surfaces when a background node has a known role', () => {
    useAppStore.setState({ language: 'en' });
    const source = { ...node('explore'), background: true, displayName: '供应商对比研究' };
    expect(buildAgentRows({ members: [], tasks: [], nodes: [source] })[0].name).toBe('Researcher');
    expect(deriveDelegationPresentation(call, [], [source])?.title).toBe('Researcher');
    useAppStore.setState({ language: 'zh' });
    // N-FIX-SUBAGENT-TASK-NAME-IN-RUN-AND-STATUS supersedes the zh role-first expectation.
    expect(buildAgentRows({ members: [], tasks: [], nodes: [source] })[0].name).toBe('供应商对比研究');
    expect(deriveDelegationPresentation(call, [], [source])?.title).toBe('供应商对比研究');
  });

  it.each([
    ['zh', ' 文档主题整理 ', '文档主题整理'],
    ['zh', 'Document topics', '调研员'],
    ['zh', '  ', '调研员'],
    ['zh', undefined, '调研员'],
    ['en', 'Document topics', 'Document topics'],
    ['en', '文档主题整理', 'Researcher'],
  ] as const)('single and parallel spawn labels in %s for %s resolve to %s', (language, name, expected) => {
    useAppStore.setState({ language });
    const t = language === 'en' ? en : zh;
    const task = '请阅读三份会议记录并按主题分类，统计每一类中的文件数量。'.repeat(6);
    const args = { role: 'explore', name, task };
    const peer = language === 'en' ? 'Weekly summary' : '周报汇总';
    const parallel = { parallel: true, agents: [args, { role: 'coder', name: peer, task }] };
    for (const status of ['pending-approval', 'running', 'completed', 'failed'] as const) {
      const single = humanizeToolStep('spawn_agent', args, t, undefined, status);
      const group = humanizeToolStep('spawn_agent', parallel, t, undefined, status);
      expect(single).toContain(expected);
      expect(group).toContain(expected + t.punctuation.listSeparator + peer);
      expect(single + group).not.toContain(task);
    }
    const source = { ...node('explore'), task, background: true, explicitName: name?.trim() || null, displayName: task };
    expect(buildAgentRows({ members: [], tasks: [], nodes: [source] })[0].name).toBe(expected);
    expect(deriveDelegationPresentation(call, [], [source])?.title).toBe(expected);
  });

  it.each([
    ['explore', 'Explorer', '调研员', 'Researcher'],
    ['coder', 'Coder', '编程员', 'Coder'],
  ])('localizes %s execution defaults on old snapshots without name provenance', (role, displayName, chinese, english) => {
    for (const [language, expected] of [['zh', chinese], ['en', english]] as const) {
      useAppStore.setState({ language });
      for (const background of [true, false]) {
        const source = { ...node(role), background, displayName };
        expect(buildAgentRows({ members: [], tasks: [], nodes: [source] })[0].name).toBe(expected);
        expect(deriveDelegationPresentation(call, [], [source])?.title).toBe(expected);
      }
    }
  });

  it('uses the existing fallback when spawn_agent has only a long task', () => {
    expect(humanizeToolStep('spawn_agent', { task: longTask }, zh)).toBe(zh.toolStepHumanize.subagentSpawnFallback);
  });

  it.each([
    ['AgentSpawn', { role: 'coder', task: longTask }, '编程员', 'Coder'],
    ['AgentSpawn', { role: '资料整理专家', task: longTask }, '资料整理专家', '资料整理专家'],
    ['AgentSpawn', { role: 'custom_ascii_role', task: longTask }, '助手', 'Assistant'],
    ['Explore', { prompt: longTask }, '调研员', 'Researcher'],
    ['Explore', { prompt: longTask, subagent_type: 'explore' }, '调研员', 'Researcher'],
    ['Task', { prompt: longTask, subagent_type: 'coder' }, '编程员', 'Coder'],
    ['Task', { prompt: longTask, subagent_type: 'reviewer', description: '  ' }, '审阅员', 'Reviewer'],
    ['Task', { prompt: longTask, subagent_type: 'custom_ascii_role' }, '助手', 'Assistant'],
  ])('schema-shaped %s resolves a short name without description (%j)', (tool, args, chinese, english) => {
    for (const [t, expected] of [[zh, chinese], [en, english]] as const) {
      const step = humanizeToolStep(tool, args, t);
      expect(step).toBe(t.toolStepHumanize.subagentSpawn.replace('{description}', expected));
      expect(step).not.toContain(longTask);
    }
  });

  it('Task keeps its optional short description ahead of subagent_type', () => {
    expect(humanizeToolStep('Task', { description: '整理周报', prompt: longTask, subagent_type: 'coder' }, zh))
      .toBe('启动了代理 — 整理周报');
  });

  it.each(['pending-approval', 'running', 'completed', 'failed'] as const)('uses a role label in the %s step', (status) => {
    for (const [tool, args, label] of [
      ['spawn_agent', { role: 'coder', task: longTask }, '编程员'],
      ['AgentSpawn', { role: 'coder', task: longTask }, '编程员'],
      ['Explore', { prompt: longTask }, '调研员'],
      ['Task', { prompt: longTask, subagent_type: 'coder' }, '编程员'],
    ] as const) {
      const step = humanizeToolStep(tool, args, zh, undefined, status);
      expect(step).toContain(label);
      expect(step).not.toContain(longTask);
    }
  });

  it('preserves Team member names', () => {
    expect(buildAgentRows({
      members: [{ key: 'team-coder', roleId: 'coder', name: 'My Team Expert', status: 'running', isLead: false }],
      tasks: [], nodes: [],
    })[0].name).toBe('My Team Expert');
  });
});
