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
