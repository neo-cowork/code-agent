import { BACKGROUND_HANDOFF_REPLY } from '../../../services/commandCenter/delegationGuidance';
import type { ToolSchema } from '../../../protocol/tools';

const target = {
  type: 'string',
  description: '任务 id、task_status 返回的序号、2-4 字短名或唯一标题片段。省略时只在当前恰好一件活跃任务时生效。',
} as const;

// 描述是路由契约，不是普通文案。ADR-059 后短小文件读写由文字前台直接完成；命令、联网、
// 等审批、多步骤与生成级长任务仍通过本工具进后台槽。schema 与 system prompt 必须保持一致，
// 否则模型会优先相信工具表和工具描述，重现「环境受限」类错误解释。
export const delegateTaskSchema: ToolSchema = {
  name: 'delegate_task',
  description: '运行命令、联网查证、等待审批、多步骤执行或生成报告/网页等长任务：创建能完整执行的后台任务。短小的本地文件读写由文字前台直接完成。派发成功只代表后台已收下，不代表完成；排队或交接只代表已受理还没开始跑；后台跑完也只代表执行结束，不等于用户已收到。后台结果回来前只说「已开始／已排队」。' + ' ' + BACKGROUND_HANDOFF_REPLY,
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: '用户可读的一句话任务标题。' },
      short_name: { type: 'string', description: '中文或英文：2-4 个字符或英1-2词，如「周报」「GitHub Issues」，禁缩写，超长归一化' },
      lane_key: { type: 'string', description: '目标或主题的稳定 lane；继续处理同一对象必须沿用。' },
      submission_key: { type: 'string', description: '当前 turn 内稳定的幂等键；同一次派发重试必须原样复用。' },
      prompt: { type: 'string', description: 'Self-contained objective, requested method, constraints and acceptance criteria from the user.' },
      confirm_before_run: { type: 'boolean', description: '用户明确要求执行前先批准或确认时传 true，逐次弹审批卡，否则省略。' },
      queue_when_full: { type: 'boolean', description: '只有用户明确回复要排队后才传 true，否则不传。' },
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
  description: '给一件正在执行或排队的后台任务补充信息、修正要求或改变方向，不新开任务。',
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      instruction: { type: 'string', description: '需要追进任务的完整新要求。' },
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
  description: '取消一件后台任务。目标不唯一时返回候选，随后必须用 AskUserQuestion 让用户按短名选择。',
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
  description: '读取当前会话任务状态（含 spawn_agent 子代理）。追问进度、完成情况或有哪些活在跑时调用。',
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
