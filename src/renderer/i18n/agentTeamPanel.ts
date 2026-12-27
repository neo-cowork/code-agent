// ============================================================================
// AgentTeamPanel 词条 —— zh/en 同文件相邻维护。
// ============================================================================

import type { Language } from './index';
import type { PluralTemplates } from './interpolate';

interface AgentTeamPanelCopy {
  subtitle: string;
  emptyTitle: string;
  emptyHint: string;
  running: string;
  agentCount: PluralTemplates;
  messageCount: PluralTemplates;
  taskAssignments: string;
  noMessagesForAgent: string;
  selectAgentPrompt: string;
}

export const agentTeamPanelCopy: Record<Language, AgentTeamPanelCopy> = {
  zh: {
    subtitle: 'Agent 间通信',
    emptyTitle: '暂无活跃的 Agent 团队',
    emptyHint: '当多 Agent 协作任务启动时显示',
    running: '运行中',
    agentCount: { one: '{count} 个 Agent', other: '{count} 个 Agent' },
    messageCount: { one: '{count} 条消息', other: '{count} 条消息' },
    taskAssignments: '任务分配',
    noMessagesForAgent: '暂无与 {name} 的消息',
    selectAgentPrompt: '选择一个 Agent 查看消息',
  },
  en: {
    subtitle: 'Agent messages',
    emptyTitle: 'No active agent team',
    emptyHint: 'Shown when a multi-agent task is running',
    running: 'Running',
    agentCount: { one: '{count} agent', other: '{count} agents' },
    messageCount: { one: '{count} message', other: '{count} messages' },
    taskAssignments: 'Task assignments',
    noMessagesForAgent: 'No messages with {name} yet',
    selectAgentPrompt: 'Select an agent to view messages',
  },
};
