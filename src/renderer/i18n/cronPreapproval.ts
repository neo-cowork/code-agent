export const cronPreapprovalZh = {
  cronPreapproval: {
    preapprovalCheckFailed: '暂时无法核对任务中的免确认规则。',
    preapprovalRetry: '重试核对',
    preapprovalExactPhraseDetails: '原始触发短语见技术详情',
    preapprovalChanged: '免确认规则已变化，请重新核对。',
    preapprovalIntro: '任务提示词含有以下约定短语。勾选后，此任务每次运行时都可按对应规则直接执行。',
    preapprovalIntroWithBash: '任务提示词含有以下约定短语。请逐条确认，每条的实际效果写在下面。',
    preapprovalAccept: '允许此任务按这条规则执行，无需再问我',
    preapprovalBashHint: '定时运行时，终端命令仍会先停下来问你，说了约定的话也一样',
    preapprovalGlobal: '全局规则',
    preapprovalRole: '角色规则',
  },
};

export const cronPreapprovalEn = {
  cronPreapproval: {
    preapprovalCheckFailed: 'Could not check this task’s preapproval rules.',
    preapprovalRetry: 'Check again',
    preapprovalExactPhraseDetails: 'Exact trigger phrase in technical details',
    preapprovalChanged: 'The preapproval rules changed. Please review them again.',
    preapprovalIntro: 'The task prompt contains these trigger phrases. Checking a rule lets the task use it on every run.',
    preapprovalIntroWithBash: 'The task prompt contains these trigger phrases. Review what each rule does below and confirm each one.',
    preapprovalAccept: 'Let this task use this rule without asking me',
    preapprovalBashHint: 'On scheduled runs, terminal commands still stop and ask you, even with the phrase.',
    preapprovalGlobal: 'Global rule',
    preapprovalRole: 'Role rule',
  },
};
