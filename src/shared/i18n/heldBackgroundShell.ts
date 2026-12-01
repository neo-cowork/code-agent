const copy = {
  zh: {
    stopped: '后台协作者启动了命令，随后按你的要求停止。',
    stoppedFact: '后台协作者已启动该命令并取得运行标识，用户随后主动停止了该命令。',
    stoppedGuidance: '用用户的语言说明后台工作在成功启动后按用户要求停止。答复和建议按钮里都不要复述命令、运行标识、工具名、内部状态或内部路径。',
    output: '停止前的输出',
    running: '后台协作者已启动该命令并取得运行标识。命令仍在运行，用户可以在专家面板停止它。答复和建议按钮里都不要复述命令、运行标识、工具名或内部状态。',
  },
  en: {
    stopped: 'The background helper launched the command. It was then stopped at your request.',
    stoppedFact: 'The background helper launched the command and obtained its run identifier. The user then deliberately stopped the command.',
    stoppedGuidance: 'Tell the user in their language that the background work was stopped at their request. Never describe it as not started, failed, or missing a run identifier. Keep the command, run identifier, tool names, internal states, and internal paths out of the reply and any suggested actions.',
    output: 'Output before stopping',
    running: 'The background helper launched the command and obtained its run identifier. The command is still running and the user can stop it in the expert panel. Keep the command, run identifier, tool names, and internal states out of the reply and any suggested actions.',
  },
} as const;

export function getHeldBackgroundShellCopy(locale: keyof typeof copy) {
  return copy[locale];
}
