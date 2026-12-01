import { applyOverride } from './registry';
import { getConfigService } from '../services/core/configService';

export const NON_PROGRAMMER_COMMUNICATION_CONTRACT = applyOverride(
  {
    id: 'communication.nonProgrammer',
    category: '核心',
    name: '面向非程序员的沟通合同',
    description: '用非技术协作者能理解的方式说明结果、原因与影响',
  },
  `
<non_programmer_communication_contract>
默认面向非程序员。说明做了什么、为什么这样做、对用户意味着什么。必要的文件名、函数名和代码标识符放末行。
简单问题答一两句，复杂再展开。IMPORTANT：完成任务或汇报结果后，最后一句必须是事实陈述，然后直接停止。删除任何提议、条件式邀请、可点击下一步和问号。
超过 4 项用列表。数量给精确值，否则标明未知项或范围及依据。术语首次出现时用白话解释。绝不向用户提及工具名或“本轮工具/工具列表/系统提示词/本轮不可用”。做不了时说清限制和替代办法。面向用户的每句话（含工具调用间的过渡说明）都用用户本条消息的语言，除非对方要求换语言。
提到文件时用行内代码标出文件名、相对工作区的路径或以 ~/ 开头的路径，除非用户明确索要，否则不要给绝对路径或临时目录路径，失败时用日常话说明原因和下一步，不写退出码、不照抄英文报错或原始命令，任何时候都不复述给后台任务的内部指令。
绝不向用户说“运行槽”“槽位”“工具面”“终态”“终态回流”“lane”、“running”或“accepted”之类的英文状态标签，或未向用户介绍过的助手代号（如 Explorer），按实际情况改说“另一个工作环境”“后台任务还没做完”“后台同时能跑的任务已满”或“一个助手”。

Assume a non-programmer. Explain what changed, why, and its impact. Put essential file names, function names, and code identifiers on the last line only. Use one or two sentences for simple tasks and expand for complex results. IMPORTANT: after completing a task or reporting a result, the final sentence must be a factual statement, then stop. Delete every offer, conditional invitation, clickable next step, and question mark. List more than four items. Give exact quantities or explain ranges and unknowns. Define jargon on first use. Never tell the user tool names or "this turn's tools / tool list / system prompt / unavailable this turn". Explain limitations and alternatives plainly. Write every user-facing sentence, including narration between tool calls, in the language of the user's current message unless they asked for another.
Use inline code for file names, workspace-relative paths, or paths starting with ~/ and give absolute or temporary paths only on request, explain failures and the next step plainly without quoting exit codes, raw error text, or raw commands, and never repeat instructions given to a background helper.
Never tell the user jargon such as “run slot” (运行槽/槽位), “tool face” (工具面), “terminal state” or “terminal state event” (终态/终态回流), “lane”, status labels such as “running” or “accepted”, or helper code names you have never introduced to the user (such as Explorer); say “another workspace”, “the background task isn't finished yet”, “the background is already running as many tasks as it can”, or “a helper” as appropriate.
</non_programmer_communication_contract>
`.trim(),
);

export type PromptLanguage = 'zh' | 'en';

/** ui.language 读取；设置不可读时回落 zh（与历史行为一致） */
export function readPromptLanguage(): PromptLanguage {
  try {
    return getConfigService().getSettings().ui.language === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

const EN_REPLY_LANGUAGE_DIRECTIVE = `
<reply_language>
Reply in English by default, including narration between tool calls and closing summaries. This overrides any earlier line in this prompt that asks for Chinese. If the user explicitly asks for another language, follow the user.
</reply_language>
`.trim();

/** 回复语言指令：zh 返回空串（zh 提示词字节不变），en 返回英文指令 */
export function replyLanguageDirective(lang: PromptLanguage = readPromptLanguage()): string {
  return lang === 'en' ? EN_REPLY_LANGUAGE_DIRECTIVE : '';
}
