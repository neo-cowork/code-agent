// Schema-only file — /goal 自治循环的"申请退出"信号工具
import type { ToolSchema } from '../../../protocol/tools';

export const ATTEMPT_COMPLETION_DESCRIPTION = `在 /goal 自治模式下，当你确信目标已达成时调用本工具申请退出循环。

重要：调用本工具只是"申请退出"，不是判定完成。系统会在代码层核实——先核验你提交的公开证据（闸0），再运行预先约定的验证命令（闸1/闸2）——全部通过才真正结束；不通过会把失败原因返还给你、要求继续。所以：
- 不要在没有实际完成、缺乏可验证证据时调用；
- 也无法靠"声称已完成"绕过验证。

参数：
- summary：简述你做了什么、为什么认为目标已达成。
- evidence.deliverables：本次目标的最终产物文件路径清单（系统会逐个核验文件真实存在）。
- evidence.commands：支撑完成结论的关键命令和浏览器步骤（系统会核验本次会话中真实成功的操作）。
涉及文件、命令或浏览器操作，必须提交真实证据。如果目标只需要聊天答复，给出可见的回复后留空 evidence，不要编造证据。已有充分的回复时只调用本工具，不要重复回复或添加完成说明。`;

export const attemptCompletionSchema: ToolSchema = {
  name: 'attempt_completion',
  description: ATTEMPT_COMPLETION_DESCRIPTION,
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      summary: {
        type: 'string',
        description: '简述已完成的工作与达成目标的依据',
      },
      evidence: {
        type: 'object',
        description: '文件、命令、浏览器操作的真实证据；仅需聊天回复的目标留空',
        properties: {
          deliverables: {
            type: 'array',
            items: { type: 'string' },
            description: '最终产物文件路径清单（相对工作目录或绝对路径）',
          },
          commands: {
            type: 'array',
            items: { type: 'string' },
            description: '支撑结论的关键命令或浏览器步骤（每条对应本会话内一次成功操作）',
          },
        },
      },
    },
    required: ['summary'],
  },
  category: 'planning',
  permissionLevel: 'read',
  readOnly: true,
  allowInPlanMode: false,
  accesses: [
    { kind: 'write', expression: 'resource(session, completion)' },
  ],
};
