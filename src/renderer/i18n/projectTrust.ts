// ============================================================================
// ProjectTrust 词条（N-FIX-SIGNED-OUT-SEND-500-RAW-HTML-REDESIGN）
// ============================================================================
// chatTranscript.ts 已贴 max-lines 棘轮上限，本单新增的 turnRun/turnCard 键放这个
// 小模块里，由 chatTranscript 在对应块内 spread 进去（zh/en 相邻维护、键集对称）：
//   turnRun.replyGenerated / awaitingOutput —— TurnCard 轮头阶段兜底（原硬编码中文）；
//   turnCard.projectTrustConfirm —— 旧项目 Source 快照缺失时失败气泡上的
//   「确认并重发」入口与确认失败句（每种失败各一句原因，不设通用兜底句）。
// ============================================================================

export const projectTrustTurnRunZh = {
  replyGenerated: '回复已生成',
  awaitingOutput: '等待输出',
};

export const projectTrustTurnRunEn = {
  replyGenerated: 'Reply generated',
  awaitingOutput: 'Awaiting output',
};

// 「会话被旧任务占着」失败说明点名的按钮标签：说明句（httpFailureMessage）与卡片按钮
// 共用这一份，保证句子点名的控件和实际渲染的控件是同一个。
export const sessionConflictLabels: Record<'zh' | 'en', { retry: string }> = {
  zh: { retry: '重试' },
  en: { retry: 'Retry' },
};

export const projectTrustTurnCardZh = {
  sessionConflict: {
    retry: sessionConflictLabels.zh.retry,
    abandonFailed: '旧任务还在收尾，请过几秒再点「重试」。',
  },
  projectTrustConfirm: {
    button: '确认并重发',
    reselect: '重新选择文件夹',
    folder: '此文件夹',
    reasons: {
      source_missing: '找不到项目文件夹“{name}”。它可能已被移动或删除。',
      identity_changed: '项目文件夹“{name}”已被替换，请重新选择并确认。',
      not_trusted: '此项目文件夹尚未获得信任，请在项目设置中确认。',
      folder_trust_blocked: '此文件夹已被禁止访问，请在文件夹信任设置中检查。',
      folder_trust_review_required: '此文件夹有需要你审阅的配置，请先完成文件夹信任审阅。',
      folder_trust_record_failed: '未能保存文件夹信任记录，请重新确认。',
      update_rejected: '项目设置已发生变化，请检查最新设置后重新确认。',
      verification_failed: '未能核实项目文件夹，请检查文件夹后重新确认。',
      project_not_found: '此项目已不存在，请选择其他项目。',
      invalid_body: '缺少会话信息，请重新打开对话后再试。',
      session_not_found: '找不到这次对话或它所属的项目，请从项目中重新打开对话。',
      server_error: 'Neo 处理文件夹确认时出错了，请稍后再试。',
      request_rejected: 'Neo 未接受这次确认请求，请刷新页面后再试。',
      rate_limited: '操作太频繁了，请稍等片刻后再试。',
      request_failed: '没能连上 Neo 确认这个文件夹，请检查网络后再点一次。',
      nothing_to_confirm: '此项目没有需要确认的文件夹，请检查项目设置。',
      confirm_declined: 'Neo 没有通过这次文件夹确认，当前页面版本显示不了具体原因，请刷新页面后再点一次。',
      client_error: '页面在确认文件夹时出错了，请刷新页面后再点一次。',
    },
  },
};

export const projectTrustTurnCardEn = {
  sessionConflict: {
    retry: sessionConflictLabels.en.retry,
    abandonFailed: 'The earlier task is still finishing. Try Retry again in a few seconds.',
  },
  projectTrustConfirm: {
    button: 'Confirm and resend',
    reselect: 'Re-select folder',
    folder: 'this folder',
    reasons: {
      source_missing: 'Cannot find project folder “{name}”. It may have been moved or deleted.',
      identity_changed: 'Project folder “{name}” has been replaced. Re-select and confirm it.',
      not_trusted: 'This project folder is not trusted. Confirm it in project settings.',
      folder_trust_blocked: 'Access to this folder has been blocked. Check folder trust settings.',
      folder_trust_review_required: 'This folder has settings that need your review. Complete the folder trust review first.',
      folder_trust_record_failed: 'Could not save the folder trust decision. Please confirm it again.',
      update_rejected: 'Project settings have changed. Check the latest settings and confirm again.',
      verification_failed: 'Could not verify the project folder. Check the folder and confirm again.',
      project_not_found: 'This project no longer exists. Choose another project.',
      invalid_body: 'Conversation details are missing. Reopen the conversation and try again.',
      session_not_found: 'Neo could not find this conversation or its project. Reopen the conversation from the project.',
      server_error: 'Neo ran into an error while confirming this folder. Try again in a moment.',
      request_rejected: 'Neo rejected the confirmation request. Refresh the page and try again.',
      rate_limited: 'Too many requests in a short time. Wait a moment and try again.',
      request_failed: "Couldn't reach Neo to confirm this folder. Check the connection and click again.",
      nothing_to_confirm: 'This project has no folders to confirm. Check project settings.',
      confirm_declined: "Neo declined to confirm this folder, and this version of the page can't show why. Refresh the page and click again.",
      client_error: 'This page ran into an error while confirming the folder. Refresh the page and click again.',
    },
  },
};
