const copy = {
  zh: {
    rerunRequest: '刚才那个因运行太久被停止的后台任务，请帮我在后台重新运行一次。',
    finishing: '助手收尾（命令已超时停止）',
    limitReached: '后台命令已达到运行时限，已停止。',
    rerun: (name: string, queued: boolean) => (queued ? `已安排「${name}」重新运行，会自动开始。` : `「${name}」已重新开始，尚未完成；完成后会在这里告诉你结果。`)
      + '上一次的命令已达到运行时限并停止，没有在运行。',
    unchanged: '状态没有变化。',
    timeout: (minutes: number) => `命令已达到运行时限（${minutes < 1 ? '不到 1' : Number(minutes.toFixed(2))} 分钟），已停止。此任务没有命令在运行。`,
    timeoutGuidance: (tool: string) => `用户要求重跑已达时限的命令时，请调用 ${tool} 重新委派，拿到回执后才能说已经重新开始。不要在回复中提及工具名、命令、路径或运行标识。`,
    rerunRequested: (tool: string) => `用户刚刚要求重跑。本轮还没有调用过 ${tool} 的话，就还没有重新开始，请现在调用。`,
    stopped: '后台协作者启动了命令，随后按你的要求停止。',
    stoppedFact: '后台协作者已启动该命令并取得运行标识，用户随后主动停止了该命令。',
    stoppedGuidance: '用用户的语言说明后台工作在成功启动后按用户要求停止。答复和建议按钮里都不要复述命令、运行标识、工具名、内部状态或内部路径。',
    output: '停止前的输出',
    running: '后台协作者已启动该命令并取得运行标识。命令仍在运行，用户可以在专家面板停止它。答复和建议按钮里都不要复述命令、运行标识、工具名或内部状态。',
  },
  en: {
    rerunRequest: 'The background task that was just stopped for running too long: please run it again in the background.',
    finishing: 'Helper wrap-up (command timed out)',
    limitReached: 'The background command stopped at its time limit.',
    rerun: (name: string, queued: boolean) => (queued ? `"${name}" is set to run again and will start automatically.`
      : `"${name}" has started again and is not finished yet; I will report the result here when it is done.`)
      + ' The previous command stopped at its time limit and is not running.',
    unchanged: 'Status unchanged.',
    timeout: (minutes: number) => `The command stopped at the time limit (${minutes < 1 ? 'under 1 minute' : minutes === 1 ? '1 minute' : `${Number(minutes.toFixed(2))} minutes`}). Nothing is running in the background for this command.`,
    timeoutGuidance: (tool: string) => `If the user requests a re-run of a command that reached its limit, call ${tool} again, and say it has started only after that call returns its receipt. Keep tool names, commands, paths and run identifiers out of the reply.`,
    rerunRequested: (tool: string) => `The user has just asked for that re-run. Unless ${tool} was already called for it in this turn, nothing has been started yet: call it now. `,
    stopped: 'The background helper launched the command. It was then stopped at your request.',
    stoppedFact: 'The background helper launched the command and obtained its run identifier. The user then deliberately stopped the command.',
    stoppedGuidance: 'Tell the user in their language that the background work was stopped at their request. Never describe it as not started, failed, or missing a run identifier. Keep the command, run identifier, tool names, internal states, and internal paths out of the reply and any suggested actions.',
    output: 'Output before stopping',
    running: 'The background helper launched the command and obtained its run identifier. The command is still running and the user can stop it in the expert panel. Keep the command, run identifier, tool names, and internal states out of the reply and any suggested actions.',
  },
} as const;

export function isTimeoutRerunRequest(text: string | undefined): boolean {
  return text === copy.zh.rerunRequest || text === copy.en.rerunRequest;
}

export function getHeldBackgroundShellCopy(locale: keyof typeof copy) {
  return copy[locale];
}
