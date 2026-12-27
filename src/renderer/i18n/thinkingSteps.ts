// ============================================================================
// Thinking Steps Copy (zh / en)
// Used by ThinkingDigestBanner when policy.thinkingDigestContent === 'steps'.
// ============================================================================

export const thinkingStepsZh = {
  thinkingSteps: {
    stepsSummary: '执行过程 · {count} 步',
    thoughtWithoutSteps: '已思考 {seconds} 秒',
    expandSteps: '展开执行过程',
    collapseSteps: '收起执行过程',
    pdfPageCount: {
      one: '{action}，共 {count} 页',
      other: '{action}，共 {count} 页',
    },
    noFailureReason: '没有拿到原因',
    failureReasons: {
      commandFailed: '命令运行失败',
      timeout: '这一步超时了',
      aborted: '这一步已中止',
      networkError: '网络连接出错',
      addressNotAllowed: '这个地址不能作为网页打开',
      delegationRejected: '这次交接没有成功，没有交接出去，请稍后再试',
    },
    unchangedTask: {
      steer: '没有调整后台任务',
      cancel: '没有取消后台任务',
      reasons: {
        not_created: '后台同时能做的任务已经满了，也没有加入排队',
        missing: '没有找到对应的进行中任务',
        ambiguous: '符合的任务不止一个，要先说明是哪一个',
      },
    },
    taskCommand: {
      named: '{action}：{name}',
      asked: {
        delegate_task: '已要求派出后台任务',
        steer_task: '已要求调整后台任务',
        cancel_task: '已要求取消后台任务',
      },
      queued: '后台任务已加入排队',
      reused: '没有重复派出后台任务',
      reusedReasons: {
        queued: '同一项任务已经在排队',
        running: '同一项任务已经在进行',
        completed: '同一项任务之前已经做完',
      },
      cancelled: '取消了后台任务',
      cancelProgress: {
        waiting: '还在等它停下',
        completed: '停下之前它已经做完',
        ended: '停下之前它已经结束',
      },
    },
    glob: {
      running: {
        extension: '正在查找 .{extension} 文件',
        file: '正在查找 {name}',
        browse: '正在查看文件夹里的文件',
      },
      'pending-approval': {
        extension: '请求查找 .{extension} 文件',
        file: '请求查找 {name}',
        browse: '请求查看文件夹里的文件',
      },
      failed: {
        extension: '查找 .{extension} 文件未成功',
        file: '查找 {name} 未成功',
        browse: '查看文件夹里的文件未成功',
      },
      interrupted: {
        extension: '查找 .{extension} 文件',
        file: '查找 {name}',
        browse: '查看文件夹里的文件',
      },
    },
  },
};

export const thinkingStepsEn = {
  thinkingSteps: {
    stepsSummary: 'Steps · {count}',
    thoughtWithoutSteps: 'Thought for {seconds}s',
    expandSteps: 'Expand steps',
    collapseSteps: 'Collapse steps',
    pdfPageCount: {
      one: '{action}, {count} page',
      other: '{action}, {count} pages',
    },
    noFailureReason: 'No reason was given',
    failureReasons: {
      commandFailed: 'The command failed to run',
      timeout: 'This step timed out',
      aborted: 'This step was stopped',
      networkError: 'Network request failed',
      addressNotAllowed: 'This address cannot be opened as a web page',
      delegationRejected: 'This hand-off did not go through, so nothing was handed over. Try again in a moment.',
    },
    unchangedTask: {
      steer: 'No background task was adjusted',
      cancel: 'No background task was cancelled',
      reasons: {
        not_created: 'Background work is already full, and this task was not queued',
        missing: 'No matching task is in progress',
        ambiguous: 'More than one task matches, so say which one',
      },
    },
    taskCommand: {
      named: '{action}: {name}',
      asked: {
        delegate_task: 'Asked to start a background task',
        steer_task: 'Asked to adjust a background task',
        cancel_task: 'Asked to cancel a background task',
      },
      queued: 'Queued a background task',
      reused: 'Background task not started again',
      reusedReasons: {
        queued: 'The same task is already queued',
        running: 'The same task is already in progress',
        completed: 'The same task was already finished',
      },
      cancelled: 'Cancelled a background task',
      cancelProgress: {
        waiting: 'Waiting for it to stop',
        completed: 'It finished before it could stop',
        ended: 'It ended before it could stop',
      },
    },
    glob: {
      running: {
        extension: 'Looking for .{extension} files',
        file: 'Looking for {name}',
        browse: 'Viewing files in the folder',
      },
      'pending-approval': {
        extension: 'Request to look for .{extension} files',
        file: 'Request to look for {name}',
        browse: 'Request to view files in the folder',
      },
      failed: {
        extension: 'Could not look for .{extension} files',
        file: 'Could not look for {name}',
        browse: 'Could not view files in the folder',
      },
      interrupted: {
        extension: 'Look for .{extension} files',
        file: 'Look for {name}',
        browse: 'View files in the folder',
      },
    },
  },
} satisfies typeof thinkingStepsZh;
