// ============================================================================
// Run workbench, task rail, turn timeline, tool discovery & browser workbench copy
// zh/en per-language tables following the WAITING_ON_USER_LABELS pattern.
// ============================================================================

import type { Language } from './index';
import type { MemoryActivityEvent, RunUiStatus, TaskRecord } from '../types/runWorkbench';

export const RUN_WORKBENCH_COPY: Record<
  Language,
  {
    phase: Record<Exclude<RunUiStatus, 'waiting_approval'>, string>;
    artifactCount: (count: number) => string;
    finalReplyReady: string;
    decision: {
      capabilityScope: string;
      capabilityScopeReason: (selected: number, allowed: number, invoked: number) => string;
      resolveBlockedCapabilities: string;
      continueAllowedCapabilities: string;
      routing: string;
      artifactOwnership: string;
      artifactOwnershipReason: (count: number) => string;
      waitUserReviewOrIterate: string;
      toolRunning: string;
      toolCompleted: string;
      toolStepFallback: string;
      waitToolResult: string;
      summarizeToolOutput: string;
    };
    memoryAction: Record<MemoryActivityEvent['action'], string>;
    progressActionOf: (index: number, total: number) => string;
  }
> = {
  zh: {
    phase: {
      planning: '规划任务',
      running: '执行中',
      using_tools: '调用工具',
      verifying: '验证结果',
      completed: '已完成',
      blocked: '已阻塞',
      cancelled: '已取消',
    },
    artifactCount: (count) => `${count} 个产物`,
    finalReplyReady: '最终回复已生成',
    decision: {
      capabilityScope: '能力范围',
      capabilityScopeReason: (selected, allowed, invoked) => `已选 ${selected}，放行 ${allowed}，调用 ${invoked}`,
      resolveBlockedCapabilities: '处理未生效能力',
      continueAllowedCapabilities: '按已放行能力继续',
      routing: '路由',
      artifactOwnership: '产物归属',
      artifactOwnershipReason: (count) => `本轮产生 ${count} 个输出`,
      waitUserReviewOrIterate: '等待用户查看或继续迭代',
      toolRunning: '工具执行中',
      toolCompleted: '工具完成',
      toolStepFallback: '工具调用',
      waitToolResult: '等待工具结果',
      summarizeToolOutput: '汇总工具输出',
    },
    memoryAction: {
      used: '读取记忆',
      created: '写入记忆',
      updated: '更新记忆',
      deleted: '删除记忆',
    },
    progressActionOf: (index, total) => `第 ${index}/${total} 项操作`,
  },
  en: {
    phase: {
      planning: 'Planning',
      running: 'Running',
      using_tools: 'Using tools',
      verifying: 'Checking results',
      completed: 'Done',
      blocked: 'Blocked',
      cancelled: 'Cancelled',
    },
    artifactCount: (count) => (count === 1 ? '1 artifact' : `${count} artifacts`),
    finalReplyReady: 'Final reply ready',
    decision: {
      capabilityScope: 'Capabilities',
      capabilityScopeReason: (selected, allowed, invoked) => `${selected} selected, ${allowed} allowed, ${invoked} used`,
      resolveBlockedCapabilities: 'Resolve unavailable capabilities',
      continueAllowedCapabilities: 'Continue with allowed capabilities',
      routing: 'Routing',
      artifactOwnership: 'Outputs',
      artifactOwnershipReason: (count) => (count === 1 ? '1 output produced this turn' : `${count} outputs produced this turn`),
      waitUserReviewOrIterate: 'Waiting for your review or next step',
      toolRunning: 'Running tool',
      toolCompleted: 'Tool finished',
      toolStepFallback: 'Tool step',
      waitToolResult: 'Waiting for tool result',
      summarizeToolOutput: 'Summarizing tool output',
    },
    memoryAction: {
      used: 'Read memory',
      created: 'Saved memory',
      updated: 'Updated memory',
      deleted: 'Deleted memory',
    },
    progressActionOf: (index, total) => `Action ${index} of ${total}`,
  },
};

export const TASK_RAIL_COPY: Record<
  Language,
  {
    taskStatus: Record<TaskRecord['status'], string>;
    runStatus: {
      completed: string;
      blocked: string;
      planning: string;
      inProgress: string;
      cancelled: string;
    };
  }
> = {
  zh: {
    taskStatus: {
      completed: '已完成',
      blocked: '已阻塞',
      cancelled: '已取消',
      pending: '待开始',
      needs_decision: '等你拍板',
      user_action: '等你操作',
      in_progress: '正在处理',
    },
    runStatus: {
      completed: '已完成',
      blocked: '已阻塞',
      planning: '正在分析',
      inProgress: '正在处理',
      cancelled: '已取消',
    },
  },
  en: {
    taskStatus: {
      completed: 'Done',
      blocked: 'Blocked',
      cancelled: 'Cancelled',
      pending: 'Pending',
      needs_decision: 'Needs your decision',
      user_action: 'Waiting for your action',
      in_progress: 'In progress',
    },
    runStatus: {
      completed: 'Done',
      blocked: 'Blocked',
      planning: 'Analyzing',
      inProgress: 'In progress',
      cancelled: 'Cancelled',
    },
  },
};

export const TURN_TIMELINE_COPY: Record<
  Language,
  {
    listSep: string;
    clauseSep: string;
    skillStatusDetail: string;
    skillWrittenDetail: string;
    skillTriggered: (names: string) => string;
    skillWritten: (names: string) => string;
    skillSelected: (names: string) => string;
    directDeliveredStep: (names: string) => string;
    directDeliveredFallbackStep: string;
    directMissingStep: (names: string) => string;
    directSummaryPartial: string;
    directSummaryDelivered: (names: string) => string;
    directSummaryFallback: string;
    autoDegradedDefault: (requestedId: string) => string;
    autoDegradedRerouted: (requestedId: string, agentName: string) => string;
    autoExplicitHit: (agentName: string) => string;
    autoFallbackDefault: string;
    autoRouted: (agentName: string) => string;
    autoStepDegraded: (requestedId: string) => string;
    autoStepExplicit: (agentName: string) => string;
    autoStepKeep: (agentName: string) => string;
    autoStepRouted: (agentName: string) => string;
    parallelRequested: string;
    parallelApproved: string;
    parallelRejected: string;
    parallelStarted: string;
    parallelWaiting: string;
    parallelIntentOnlySummary: string;
    parallelIntentOnlyStep: string;
  }
> = {
  zh: {
    listSep: '、',
    clauseSep: '；',
    skillStatusDetail: 'Skill 激活提示已进入会话流',
    skillWrittenDetail: 'Skill 指令已写入模型上下文',
    skillTriggered: (names) => `触发了 ${names} skill`,
    skillWritten: (names) => `${names} skill 已写入`,
    skillSelected: (names) => `挂载了 ${names} skill`,
    directDeliveredStep: (names) => `已发送给 ${names}`,
    directDeliveredFallbackStep: 'Direct 路由已发送',
    directMissingStep: (names) => `未命中 ${names}`,
    directSummaryPartial: 'Direct 已发送，部分目标未命中',
    directSummaryDelivered: (names) => `Direct 已发送给 ${names}`,
    directSummaryFallback: 'Direct 已发送',
    autoDegradedDefault: (requestedId) => `指定的 ${requestedId} 不可用，已回落默认执行`,
    autoDegradedRerouted: (requestedId, agentName) => `指定的 ${requestedId} 不可用，已自动路由到 ${agentName}`,
    autoExplicitHit: (agentName) => `已指定 ${agentName} 执行`,
    autoFallbackDefault: 'Auto 未命中特定 agent，已回落默认执行',
    autoRouted: (agentName) => `Auto 已路由到 ${agentName}`,
    autoStepDegraded: (requestedId) => `指定的 ${requestedId} 未生效`,
    autoStepExplicit: (agentName) => `已指定 ${agentName} 执行`,
    autoStepKeep: (agentName) => `保持 ${agentName} 执行`,
    autoStepRouted: (agentName) => `路由到 ${agentName}`,
    parallelRequested: '已生成并行编排请求',
    parallelApproved: '并行编排已确认',
    parallelRejected: '并行编排已取消',
    parallelStarted: '并行编排已启动',
    parallelWaiting: '等待并行编排确认',
    parallelIntentOnlySummary: 'Parallel 意图已记录，但当前轮次没有出现 launch 证据',
    parallelIntentOnlyStep: '当前只记录了并行意图，尚未进入真实编排启动',
  },
  en: {
    listSep: ', ',
    clauseSep: '; ',
    skillStatusDetail: 'Skill activation notice added to conversation',
    skillWrittenDetail: 'Skill instructions loaded into context',
    skillTriggered: (names) => `triggered ${names}`,
    skillWritten: (names) => `loaded ${names}`,
    skillSelected: (names) => `attached ${names}`,
    directDeliveredStep: (names) => `Sent to ${names}`,
    directDeliveredFallbackStep: 'Direct route sent',
    directMissingStep: (names) => `Not found: ${names}`,
    directSummaryPartial: 'Direct route sent; some targets were not found',
    directSummaryDelivered: (names) => `Sent directly to ${names}`,
    directSummaryFallback: 'Sent directly',
    autoDegradedDefault: (requestedId) => `${requestedId} was unavailable; fell back to default`,
    autoDegradedRerouted: (requestedId, agentName) => `${requestedId} was unavailable; routed to ${agentName}`,
    autoExplicitHit: (agentName) => `Assigned to ${agentName}`,
    autoFallbackDefault: 'Auto routing fell back to default',
    autoRouted: (agentName) => `Auto routed to ${agentName}`,
    autoStepDegraded: (requestedId) => `${requestedId} unavailable`,
    autoStepExplicit: (agentName) => `Assigned to ${agentName}`,
    autoStepKeep: (agentName) => `Kept ${agentName}`,
    autoStepRouted: (agentName) => `Routed to ${agentName}`,
    parallelRequested: 'Parallel run requested',
    parallelApproved: 'Parallel run approved',
    parallelRejected: 'Parallel run cancelled',
    parallelStarted: 'Parallel run started',
    parallelWaiting: 'Waiting for parallel run approval',
    parallelIntentOnlySummary: 'Parallel intent recorded, but no launch occurred in this turn',
    parallelIntentOnlyStep: 'Only parallel intent was recorded; no run was launched',
  },
};

export const TOOL_DISCOVERY_COPY: Record<
  Language,
  {
    callable: string;
    needsAuthorization: string;
    blocked: string;
    activatedForTurn: string;
  }
> = {
  zh: {
    callable: '可调用',
    needsAuthorization: '需要授权',
    blocked: '不可调用',
    activatedForTurn: '本轮临时启用',
  },
  en: {
    callable: 'Available',
    needsAuthorization: 'Needs permission',
    blocked: 'Unavailable',
    activatedForTurn: 'Enabled for this turn',
  },
};

export const WORKBENCH_PRESENTATION_COPY: Record<
  Language,
  {
    skillMountable: string;
    skillInvoked: string;
    browserManagedRunning: string;
    browserManagedStopped: string;
    computerBackground: string;
    computerForeground: string;
    computerUnavailable: string;
  }
> = {
  zh: {
    skillMountable: '可挂载',
    skillInvoked: '调用',
    browserManagedRunning: 'browser_action 会使用托管浏览器。',
    browserManagedStopped: '托管浏览器未启动。',
    computerBackground: 'computer_use 会通过 macOS Accessibility 操作指定 app/window。',
    computerForeground: 'computer_use 会作用于当前前台 app/window；没有后台隔离，高风险动作仍走确认。',
    computerUnavailable: 'Computer Surface 当前不可用。',
  },
  en: {
    skillMountable: 'mountable',
    skillInvoked: 'invoked',
    browserManagedRunning: 'Browser actions will use the managed browser.',
    browserManagedStopped: 'Managed browser is not running.',
    computerBackground: 'Desktop control uses macOS Accessibility on the selected app window.',
    computerForeground: 'Desktop control acts on the active foreground window; high-risk actions still ask for confirmation.',
    computerUnavailable: 'Desktop control is currently unavailable.',
  },
};
