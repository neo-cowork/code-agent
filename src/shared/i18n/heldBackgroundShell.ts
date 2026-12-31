const minutesZh = (minutes: number) => `${minutes < 1 ? '不到 1' : Number(minutes.toFixed(2))} 分钟`;
const minutesEn = (minutes: number) => minutes < 1 ? 'under 1 minute' : minutes === 1 ? '1 minute' : `${Number(minutes.toFixed(2))} minutes`;

const copy = {
  zh: {
    rerunRequest: '刚才那个因运行太久被停止的后台任务，请帮我在后台重新运行一次。',
    finishing: '助手收尾（命令已超时停止）',
    limitReached: '后台命令已达到运行时限，已停止。',
    rerun: (name: string, queued: boolean) => (queued ? `已安排「${name}」重新运行，会自动开始。` : `「${name}」已重新开始，尚未完成；完成后会在这里告诉你结果。`)
      + '上一次的命令已达到运行时限并停止，没有在运行。',
    // The old helper may have reported its unfinished run in the very turn that starts the new one.
    rerunGuidance: '用户要的重跑已经安排好了。本轮里如果还有这项任务没有完成的通知，它说的就是到时限停止的上一次，不要再单独汇报，也不要问用户要不要重跑。'
      + '用一两句话说明：上一次到达运行时限后停止了，现在已经重新开始（或已排队），完成后会报告结果。',
    // The helper that watched the command often reports that it "stopped by itself", and Neo repeats that.
    limitReport: '这个任务停下的原因是已知的：它的命令到了运行时限，被自动停止。汇报的第一句就说明这个原因。不要说它自己停了、异常中止或卡住，也不要提出去查原因或排查脚本。上面的任务汇报与此不一致时，以这一条为准。下一步可以说：需要的话能重新运行。',
    unchanged: '状态没有变化。',
    timeout: (minutes: number) => `命令已达到运行时限（${minutesZh(minutes)}），已停止。此任务没有命令在运行。`,
    // The helper went on after its command was stopped.
    stoppedEarlier: (minutes: number, again: boolean) => `之前的命令已达到运行时限（${minutesZh(minutes)}）并停止。`
      + (again ? '助手随后重新启动了它，现在进行的是新的一次。' : '它没有在运行，助手还在处理其他步骤。'),
    stoppedEarlierGuidance: (again: boolean) => '不要说之前的命令仍在运行，也不要说它没有停止过。'
      + (again ? '用户问起或要求重跑时，请说明：上一次到达运行时限后停止了，助手已经重新启动，新的一次完成后会报告结果。不要再启动一次。' : '')
      + '不要在回复中提及工具名、命令、路径或运行标识。',
    timeoutGuidance: (tool: string) => `用户要求重跑已达时限的命令时，请调用 ${tool} 重新委派，拿到回执后才能说已经重新开始。不要在回复中提及工具名、命令、路径或运行标识。`,
    rerunRequested: (tool: string) => `用户刚刚要求重跑。本轮还没有调用过 ${tool} 的话，就还没有重新开始，请现在调用。`,
    rerunLeftOut: (tool: string) => `用户刚刚要求重跑到时限停止的后台任务，但本轮没有调用过 ${tool}，任务并没有重新开始。刚才那条回复没有发给用户。请现在调用 ${tool}。确实无法启动时，如实说明还没有开始和原因。`,
    rerunNotStarted: '后台任务还没有重新开始。',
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
    rerunGuidance: 'The re-run the user asked for is arranged. If this turn also holds a notice that this task did not finish, that notice is about the previous run, which stopped at the time limit: do not report it separately and do not ask whether to run it again. '
      + 'Say in one or two sentences that the previous run stopped at its time limit, that it has been started again (or is queued), and that you will report when it finishes.',
    limitReport: 'Why this task stopped is known: its command reached the run time limit and was stopped automatically. Give that reason in the first sentence of the report. Do not say that it stopped by itself, aborted or got stuck, and do not offer to look into the cause or the script. Where the task report above differs, this takes precedence. The next step to mention is that it can be run again if the user wants.',
    unchanged: 'Status unchanged.',
    timeout: (minutes: number) => `The command stopped at the time limit (${minutesEn(minutes)}). Nothing is running in the background for this command.`,
    stoppedEarlier: (minutes: number, again: boolean) => `The earlier command stopped at the time limit (${minutesEn(minutes)}). `
      + (again ? 'The helper has started it again since, and this is the new run.' : 'It is not running, and the helper is still working on other steps.'),
    stoppedEarlierGuidance: (again: boolean) => 'Never say that the earlier command is still running or that it never stopped. '
      + (again ? 'If the user asks about it or requests a re-run, say that the previous run stopped at its time limit, that the helper has already started it again, and that you will report when the new run finishes. Do not start another one. ' : '')
      + 'Keep tool names, commands, paths and run identifiers out of the reply.',
    timeoutGuidance: (tool: string) => `If the user requests a re-run of a command that reached its limit, call ${tool} again, and say it has started only after that call returns its receipt. Keep tool names, commands, paths and run identifiers out of the reply.`,
    rerunRequested: (tool: string) => `The user has just asked for that re-run. Unless ${tool} was already called for it in this turn, nothing has been started yet: call it now. `,
    rerunLeftOut: (tool: string) => `The user has just asked to run the background task that reached its time limit again, but ${tool} was not called in this turn, so nothing has been started. Your last reply was not sent to the user. Call ${tool} now. If it cannot be started, say plainly that it has not been started and why.`,
    rerunNotStarted: 'The background task has not been started again yet.',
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

export function mentionsTimeoutRerunRequest(text: string | undefined): boolean {
  return Boolean(text?.includes(copy.zh.rerunRequest) || text?.includes(copy.en.rerunRequest));
}

export function getHeldBackgroundShellCopy(locale: keyof typeof copy) {
  return copy[locale];
}
