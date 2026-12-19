// 停住的任务在输入框上方的一句原因（谁/为什么停）。操作入口只在输入框里（继续/放弃），这里只说明。
// 环境授权停车（env_blocked）不是中断：说清在等什么，授权后自动续做。独立词条避免 chatInput.ts / chatTranscript.ts 顶格。

export const durableStoppedZh = {
  durableStopped: {
    userStopWithDraft: '你停止了这次任务 · 现在发送会作为新消息开始；清空输入框可点「继续」接着原来的做',
    userStop: '你停止了这次任务 · 点「继续」可接着做',
    budgetExhausted: '应用多次意外退出，任务停在这里 · 点「继续」接着做',
    guardHalt: '上一步不确定有没有做完，任务停在这里 · 继续前会再确认',
    otherStopWithDraft: '任务停在这里 · 现在发送会作为新消息开始；清空输入框可点「继续」接着原来的做',
    otherStop: '任务停在这里 · 点「继续」接着做',
    envWaiting: '等你允许{target} · 允许后自动继续',
    envWaitingStep: '等你允许{target}',
    loginWaiting: '等你重新登录「{target}」 · 登录后自动继续',
    loginWaitingStep: '等你重新登录「{target}」',
    loginTargetFallback: '该账号',
    envPreparing: '正在准备{target} · 准备好后自动继续',
    envPreparingStep: '正在准备{target}',
    envWaitingModel: '等你确认切换模型',
    envTargetFallback: '所需权限',
    calendarRestartFallback: '日历已允许，上次查询被重启打断，点这里重新查',
    calendarRestartRetry: '重试',
  },
};

export const durableStoppedEn: typeof durableStoppedZh = {
  durableStopped: {
    userStopWithDraft: 'You stopped this task · sending now starts a new message; clear the box to press Continue and pick up where it stopped',
    userStop: 'You stopped this task · press Continue to pick it up',
    budgetExhausted: 'The app quit unexpectedly several times, so the task paused here · press Continue to pick it up',
    guardHalt: 'It is unclear whether the last step finished, so the task paused here · you will confirm before continuing',
    otherStopWithDraft: 'The task paused here · sending now starts a new message; clear the box to press Continue instead',
    otherStop: 'The task paused here · press Continue to pick it up',
    envWaiting: 'Waiting for you to allow {target} · it continues by itself once allowed',
    envWaitingStep: 'Waiting for you to allow {target}',
    loginWaiting: 'Waiting for you to sign in to {target} · it continues by itself once signed in',
    loginWaitingStep: 'Waiting for you to sign in to {target}',
    loginTargetFallback: 'the account',
    envPreparing: 'Preparing {target} · it continues by itself once ready',
    envPreparingStep: 'Preparing {target}',
    envWaitingModel: 'Paused until you decide whether to switch models',
    envTargetFallback: 'the needed access',
    calendarRestartFallback: 'Calendar access is allowed. The last query was interrupted by a restart. Retry to check again.',
    calendarRestartRetry: 'Retry',
  },
};
