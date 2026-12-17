// 停车审批被自动收口（没有执行）后写进台账 denied 结果的四句大白话。
// 句子是持久化协议值：host 写入、renderer 精确匹配。只搬家，字节不变。
export const PARKED_APPROVAL_CLOSURE_SENTENCES = {
  expiredAfterRestart24h: '这一步等你确认超过 24 小时，已自动作废，没有执行。',
  workingDirectoryUnavailable: '这次对话没有工作目录，重启后无法安全执行，没有执行。',
  runEndedAfterRestart: '所属运行已结束，没有执行；下次触发会重新询问你。',
  argsUnavailable: '应用重启后找不到这一步的完整信息，为安全起见没有执行。',
} as const;
