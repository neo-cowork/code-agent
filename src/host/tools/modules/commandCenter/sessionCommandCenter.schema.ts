import { BACKGROUND_HANDOFF_REPLY } from '../../../services/commandCenter/delegationGuidance';
import type { ToolSchema } from '../../../protocol/tools';

const target = {
  type: 'string',
  description: 'Task ID, task_status number, short name (2-4 CJK characters or 1-2 English words), or unique title fragment. Omit only for a single active task.',
} as const;

// 描述是路由契约，不是普通文案。ADR-059 后短小文件读写由文字前台直接完成；命令、联网、
// 等审批、多步骤与生成级长任务仍通过本工具进后台槽。schema 与 system prompt 必须保持一致，
// 否则模型会优先相信工具表和工具描述，重现「环境受限」类错误解释。
export const delegateTaskSchema: ToolSchema = {
  name: 'delegate_task',
  description: 'Create a fully executable background task to run commands, verify facts online, wait for approval, handle multi-step work or long tasks like generating reports or websites. Handle small local file reads and writes directly in the text foreground. Dispatch means acceptance, not completion. Queued or handed off means accepted but not yet running. Finishing only ends execution. It does not mean the user received the result. Until results arrive, report only started or queued. ' + BACKGROUND_HANDOFF_REPLY,
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'One-sentence title in the language of the user’s latest message (English request = English).' },
      short_name: { type: 'string', description: 'Use the language of the user’s latest message: 1-2 whole English words or 2-4 CJK characters from title, no abbreviations. Longer input is normalized.' },
      lane_key: { type: 'string', description: 'Reuse for same goal.' },
      submission_key: { type: 'string', description: 'Reuse on retries.' },
      prompt: { type: 'string', description: 'Self-contained goal, method, constraints, criteria.' },
      outputs: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            format: { type: 'string' },
            file: { type: 'string' },
            edit: { type: 'boolean' },
          },
          required: ['format'],
        },
        description: 'Expected outputs (edit:true=in-place).',
      },
      inputs: { type: 'array', items: { type: 'string' }, description: 'Source/preserved/edit files.' },
      read_only: { type: 'boolean', description: 'True for read-only checks.' },
      confirm_before_run: { type: 'boolean', description: 'True only for explicit prior approval.' },
      queue_when_full: { type: 'boolean', description: 'Set true only if the user explicitly replies asking to queue. Otherwise omit.' },
    },
    required: ['title', 'short_name', 'lane_key', 'submission_key', 'prompt'],
    additionalProperties: false,
  },
  category: 'planning',
  permissionLevel: 'execute',
  allowInTextForeground: true,
  requiresPermission: false,
  // 只登记后台任务，handler 不读写会话目录。缺省会在派发时把规划目录 mkdir 出来。
  touchesWorkDirectory: false,
  accesses: [
    { kind: 'write', expression: 'resource(session, command_center)' },
  ],
};

export const steerTaskSchema: ToolSchema = {
  name: 'steer_task',
  description: 'Add information, correct requirements or redirect a running or queued background task without creating another task.',
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      instruction: { type: 'string', description: 'Complete new instructions for the task.' },
      target,
    },
    required: ['instruction'],
    additionalProperties: false,
  },
  category: 'planning',
  permissionLevel: 'execute',
  allowInTextForeground: true,
  requiresPermission: false,
  touchesWorkDirectory: false,
};

export const cancelTaskSchema: ToolSchema = {
  name: 'cancel_task',
  description: 'Cancel a background task. If the target is ambiguous, use AskUserQuestion to have the user choose by short name from the returned candidates.',
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: { target },
    required: [],
    additionalProperties: false,
  },
  category: 'planning',
  permissionLevel: 'execute',
  allowInTextForeground: true,
  requiresPermission: false,
  touchesWorkDirectory: false,
};

export const taskStatusSchema: ToolSchema = {
  name: 'task_status',
  description: 'Report session task progress, completion or running tasks on request, including spawn_agent subagents.',
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {},
    required: [],
    additionalProperties: false,
  },
  category: 'planning',
  permissionLevel: 'read',
  allowInTextForeground: true,
  requiresPermission: false,
  readOnly: true,
};
