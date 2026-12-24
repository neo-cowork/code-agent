import { BACKGROUND_COMMAND_TITLE } from '../backgroundTaskTitle';

// Display names only: stored role ids and model-visible schemas stay unchanged.
export const agentRoleLabelsZh = {
  agentRoleLabels: {
    assistant: '助手',
    member: '成员',
    backgroundCommand: BACKGROUND_COMMAND_TITLE.zh,
    backgroundScript: '脚本',
    roles: {
      background: '助手',
      coder: '编程员',
      reviewer: '审阅员',
      tester: '测试员',
      architect: '架构师',
      debugger: '排障员',
      documenter: '文档员',
      explore: '调研员',
      plan: '规划员',
      awaiter: '值守员',
      dream: '复盘员',
      distill: '整理员',
    },
  },
};

export const agentRoleLabelsEn: typeof agentRoleLabelsZh = {
  agentRoleLabels: {
    assistant: 'Assistant',
    member: 'Member',
    backgroundCommand: BACKGROUND_COMMAND_TITLE.en,
    backgroundScript: 'script',
    roles: {
      background: 'Background assistant',
      coder: 'Coder',
      reviewer: 'Reviewer',
      tester: 'Tester',
      architect: 'Architect',
      debugger: 'Debugger',
      documenter: 'Writer',
      explore: 'Researcher',
      plan: 'Planner',
      awaiter: 'Monitor',
      dream: 'Reflector',
      distill: 'Organizer',
    },
  },
};
