// ============================================================================
// Tool Aliases — legacy/alternate names → canonical names
// ============================================================================
// Claude Code 使用 TOOL_ALIASES 将旧名称映射到新名称，确保向后兼容
// 例如 model 生成 "read_file" 时自动映射到 "Read"

export const TOOL_ALIASES: Record<string, string> = {
  // snake_case → PascalCase (legacy compatibility)
  read_file: 'Read',
  write_file: 'Write',
  append_file: 'Append',
  edit_file: 'Edit',
  list_directory: 'ListDirectory',
  web_search: 'WebSearch',
  web_fetch: 'WebFetch',
  browser_action: 'Browser',
  Computer: 'computer_use',
  // screenshot 不设别名：Computer Use 插件常驻注册它，computer_use 只在 CUA V2 下注册，改名会指向不存在的工具
  ask_user_question: 'AskUserQuestion',
  session_manager: 'SessionManager',
  create_session: 'SessionManager',
  new_session: 'SessionManager',
  archive_session: 'SessionManager',
  tool_search: 'ToolSearch',
  memory_write: 'MemoryWrite',
  memory_read: 'MemoryRead',
  // Common model hallucinations
  search: 'WebSearch',
  bash: 'Bash',
  grep: 'Grep',
  glob: 'Glob',
  read: 'Read',
  write: 'Write',
  append: 'Append',
  edit: 'Edit',
  // 会话指挥台前台派活工具 2026-08-08 改名（spawn_task → delegate_task）：语义从「开工单」
  // 改成「把写入委派出去」。历史会话的 tool_calls 里存的是旧名，模型也可能沿用旧名，两者都要能解析。
  spawn_task: 'delegate_task',
  // Multi-agent aliases
  agent_spawn: 'AgentSpawn',
  AgentMessage: 'agent_message',
  agent_message: 'agent_message',
  SendInput: 'send_input',
  send_input: 'send_input',
  WaitAgent: 'wait_agent',
  wait_agent: 'wait_agent',
  CloseAgent: 'close_agent',
  close_agent: 'close_agent',
  DynamicWorkflow: 'workflow',
  dynamic_workflow: 'workflow',
  WorkflowOrchestrate: 'workflow_orchestrate',
  workflow_orchestrate: 'workflow_orchestrate',
  // Design canvas: camelCase/lowercase 形态 → 规范 PascalCase（agent 实测搜 proposeCanvasOps 拿 not found）
  proposeCanvasOps: 'ProposeCanvasOps',
  propose_canvas_ops: 'ProposeCanvasOps',
  requestDesignAutonomy: 'RequestDesignAutonomy',
  request_design_autonomy: 'RequestDesignAutonomy',
  proposeVideoOps: 'ProposeVideoOps',
  propose_video_ops: 'ProposeVideoOps',
  proposeSlidesOps: 'ProposeSlidesOps',
  propose_slides_ops: 'ProposeSlidesOps',
};
