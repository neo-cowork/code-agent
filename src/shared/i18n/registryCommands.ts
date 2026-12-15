import type { CommandDefinition } from '../commands/types';

export const commandCopy = {
  btw: {
    zh: {
      name: '只读侧聊',
      description: '顺便问一句，不影响当前任务',
      arg: '要岔开问的问题',
      usage: '用法：/btw <你的问题>',
      unavailable: '/btw 当前仅在 CLI 聊天会话中可用',
      thinking: '（侧聊·只读）思考中…',
      empty: '（侧聊没有返回内容）',
      failed: '侧聊失败：',
    },
    en: {
      name: 'Side chat',
      description: 'Ask a question without interrupting the current task',
      arg: 'Question to ask on the side',
      usage: 'Usage: /btw <your question>',
      unavailable: '/btw is only available in a CLI chat session',
      thinking: '(Read-only side chat) Thinking…',
      empty: '(No response from side chat)',
      failed: 'Side chat failed: ',
    },
  },
  compact: {
    zh: { name: '压缩上下文', description: '手动触发上下文压缩' },
    en: { name: 'Compact context', description: 'Summarize the current conversation to free up space' },
  },
  doctor: {
    zh: {
      name: '系统诊断',
      description: '运行健康检查（环境含 OS 沙箱 / 数据库 / 网络 / MCP / Hooks / 版本…）',
      running: '/doctor running... 这可能需要几秒钟',
      failures: (count: number) => `存在 ${count} 项失败，建议查看上面的修复建议`,
      warnings: (count: number) => `存在 ${count} 项警告`,
      passed: '所有检查通过',
      failed: '诊断失败：',
    },
    en: {
      name: 'System diagnostics',
      description: 'Check the environment, database, network, MCP, hooks and version',
      running: 'Running diagnostics. This may take a few seconds.',
      failures: (count: number) => `${count} checks failed. See the suggestions above.`,
      warnings: (count: number) => `Warnings: ${count}`,
      passed: 'All checks passed',
      failed: 'Diagnostics failed: ',
    },
  },
  model: {
    zh: {
      name: '模型',
      description: '查看或切换当前模型',
      arg: '切换到指定 provider/model',
      current: '当前模型: ',
    },
    en: {
      name: 'Model',
      description: 'View or switch the current model',
      arg: 'Switch to the specified provider/model',
      current: 'Current model: ',
    },
  },
  agents: {
    zh: {
      name: 'Agent 列表',
      description: '查看运行中和历史 Agent 记录',
      running: '运行中',
      none: '  (无)',
      unavailable: '  (无法获取)',
      recent: '最近完成',
      noHistory: '  (无历史记录)',
    },
    en: {
      name: 'Agents',
      description: 'View active and past agents',
      running: 'Running',
      none: '  (none)',
      unavailable: '  (unavailable)',
      recent: 'Recently completed',
      noHistory: '  (no history)',
    },
  },
  status: {
    zh: { name: '状态', description: '查看当前会话状态' },
    en: { name: 'Status', description: 'View the current session status' },
  },
  plugins: {
    zh: { name: '插件', description: '列出并管理已安装扩展（插件 + 技能）', arg: 'list | install <spec> | uninstall <id> | enable <id> | disable <id> | reload [id] | validate <id>' },
    en: { name: 'Plugins', description: 'List and manage installed plugins and skills', arg: 'list | install <spec> | uninstall <id> | enable <id> | disable <id> | reload [id] | validate <id>' },
  },
  hooks: {
    zh: { name: 'Hooks', description: '查看 Hook 配置和最近触发历史' },
    en: { name: 'Hooks', description: 'View hook settings and recent activity' },
  },
  cost: {
    zh: { name: 'Cost', description: '查看当前会话的 token 用量和成本' },
    en: { name: 'Cost', description: 'View token usage and cost for this session' },
  },
  context: {
    zh: { name: 'Context', description: '查看上下文窗口使用情况' },
    en: { name: 'Context', description: 'View context window usage' },
  },
  permissions: {
    zh: { name: 'Permissions', description: '查看安全决策链状态' },
    en: { name: 'Permissions', description: 'Review how permissions are decided' },
  },
  ps: {
    zh: {
      name: '后台任务列表',
      description: '列出后台任务（bash run_in_background / Process 工具启动）',
      empty: '没有后台任务',
      title: '后台任务:',
      hint: '（/stop <id 或前缀> 终止运行中的任务）',
    },
    en: {
      name: 'Background tasks',
      description: 'List background tasks',
      empty: 'No background tasks',
      title: 'Background tasks:',
      hint: '(Use /stop <ID or prefix> to stop a running task)',
    },
  },
  stop: {
    zh: {
      name: '终止后台任务',
      description: '终止指定后台任务（/stop <id 或前缀>）',
      arg: '任务 id 或唯一前缀',
      usage: '用法: /stop <taskId 或前缀>',
      missing: '没有匹配的后台任务: ',
      ambiguous: (count: number) => `前缀匹配到 ${count} 个任务，请输更长前缀`,
      ended: (id: string, status: string) => `任务 ${id} 已结束（${status}），无需终止`,
      failed: (id: string) => `终止任务 ${id} 失败`,
      stopped: (id: string, command: string) => `已终止后台任务 ${id}（${command}）`,
    },
    en: {
      name: 'Stop background task',
      description: 'Stop a task with /stop <ID or prefix>',
      arg: 'Task ID or unique prefix',
      usage: 'Usage: /stop <taskId or prefix>',
      missing: 'No matching background task: ',
      ambiguous: (count: number) => `The prefix matches ${count} tasks. Enter a longer prefix.`,
      ended: (id: string, status: string) => `Task ${id} has already ended (${status}).`,
      failed: (id: string) => `Failed to stop task ${id}`,
      stopped: (id: string, command: string) => `Stopped background task ${id} (${command})`,
    },
  },
  clear: {
    zh: { name: '清空对话', description: '清除当前会话消息' },
    en: { name: 'Clear chat', description: 'Clear messages in the current chat' },
  },
  sessions: {
    zh: {
      name: '会话列表',
      description: '列出最近会话',
      empty: '暂无会话',
      failed: '无法获取会话列表',
    },
    en: {
      name: 'Sessions',
      description: 'List recent sessions',
      empty: 'No sessions',
      failed: 'Could not list sessions',
    },
  },
  history: {
    zh: {
      name: '对话历史',
      description: '查看当前会话消息',
      empty: '暂无对话历史',
      user: '👤 用户',
      assistant: '🤖 助手',
      title: '对话历史:',
    },
    en: {
      name: 'Chat history',
      description: 'View messages in the current chat',
      empty: 'No chat history',
      user: '👤 User',
      assistant: '🤖 Assistant',
      title: 'Chat history:',
    },
  },
  resume: {
    zh: { name: '恢复会话', description: '恢复之前的会话上下文', arg: '要恢复的会话 ID（可选，默认恢复最近未完成会话）' },
    en: { name: 'Resume session', description: 'Restore a previous session', arg: 'Session ID (defaults to the latest unfinished session)' },
  },
  help: {
    zh: { name: '帮助', description: '显示可用命令列表' },
    en: { name: 'Help', description: 'List available commands' },
  },
  config: {
    zh: {
      name: '配置',
      description: '查看当前配置',
      missing: '未创建',
      title: '当前配置:',
      directory: '工作目录:',
      model: '模型:',
      provider: '提供商:',
      debug: '调试模式:',
      session: '会话 ID:',
    },
    en: {
      name: 'Settings',
      description: 'View current settings',
      missing: 'Not created',
      title: 'Current settings:',
      directory: 'Working directory:',
      model: 'Model:',
      provider: 'Provider:',
      debug: 'Debug mode:',
      session: 'Session ID:',
    },
  },
  tools: {
    zh: { name: '工具列表', description: '列出已加载工具' },
    en: { name: 'Tools', description: 'List loaded tools' },
  },
  skills: {
    zh: { name: '技能列表', description: '列出可用和已挂载 Skills' },
    en: { name: 'Skills', description: 'List available and mounted skills' },
  },
  mcp: {
    zh: { name: 'MCP', description: '列出 MCP server 和工具状态' },
    en: { name: 'MCP', description: 'List MCP servers and tool status' },
  },
  connectors: {
    zh: { name: '连接器', description: '列出本地 connectors 状态' },
    en: { name: 'Connectors', description: 'List local connector statuses' },
  },
};

export function getCommandCopy(def: CommandDefinition, language: 'zh' | 'en') {
  return Object.hasOwn(commandCopy, def.id)
    ? commandCopy[def.id as keyof typeof commandCopy][language]
    : def;
}
