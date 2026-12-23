export const sessionTaskApproval = {
  en: {
    unknown: 'Task title unavailable', unknownOwner: 'Team member',
    fields: {
      description: 'Description', completionEvidence: 'Verification', blockedReason: 'Waiting for',
      cancelReason: 'Cancellation reason', owner: 'Owner', parentTaskId: 'Parent task',
      addBlockedBy: 'Depends on', addBlocks: 'Required by',
    },
    actions: {
      list: 'View the task list', get: 'View task details', create: 'Create a task',
      update: 'Update a task', replace: 'Replace the entire task list', patch: 'Add or update tasks',
      delete: 'Delete a task',
    },
    states: {
      pending: 'Pending', in_progress: 'In progress', completed: 'Completed', blocked: 'Blocked',
      cancelled: 'Cancelled', needs_decision: 'Waiting for your decision', user_action: 'Waiting for your action',
      deleted: 'Deleted',
    },
    quote: (name: string) => `“${name}”`,
    question: (title: string) => `Allow this agent to ${title[0].toLowerCase()}${title.slice(1)}?`,
  },
  zh: {
    unknown: '未找到任务标题', unknownOwner: '团队成员',
    fields: {
      description: '任务说明', completionEvidence: '完成依据', blockedReason: '等待原因',
      cancelReason: '取消原因', owner: '负责人', parentTaskId: '上级任务',
      addBlockedBy: '依赖的任务', addBlocks: '依赖此任务的工作',
    },
    actions: {
      list: '查看任务清单', get: '查看任务详情', create: '新建任务',
      update: '更新任务', replace: '替换整个任务清单', patch: '批量新增或更新任务',
      delete: '删除任务',
    },
    states: {
      pending: '待处理', in_progress: '进行中', completed: '已完成', blocked: '受阻',
      cancelled: '已取消', needs_decision: '等你决定', user_action: '等你操作', deleted: '已删除',
    },
    quote: (name: string) => `「${name}」`,
    question: (title: string) => `允许${title}吗？`,
  },
};
