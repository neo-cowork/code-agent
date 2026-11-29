import { describe, expect, it } from 'vitest';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ToolSchema } from '../../../src/host/protocol/tools';
import { toolUserLabel } from '../../../src/shared/utils/toolUserLabel';

const MODULES_DIR = join(__dirname, '../../../src/host/tools/modules');

// Existing registered tools without a shared label. Shrink only: new tools must have labels.
const FALLBACK_ALLOWLIST = new Set<string>([
  'AgentSpawn', 'AskUserQuestion', 'Blob', 'EpisodicRecall', 'ExcelAutomate',
  'Explore', 'ExternalSearch', 'History', 'MCPUnified', 'MemoryRead',
  'MemoryWrite', 'PdfAutomate', 'Plan', 'PlanMode', 'ProposeCanvasOps',
  'ProposeProjectMemory', 'ProposeSlidesOps', 'ProposeVideoOps', 'ReadDocument', 'RequestDesignAutonomy',
  'SessionManager', 'Skill', 'SkillCreate', 'Task', 'TaskManager',
  'ToolSearch', 'academic_search', 'agent_message', 'attempt_completion', 'cancel_task',
  'chart_generate', 'close_agent', 'collect_agent', 'confirm_action', 'decide',
  'declare_deliverables', 'delegate_session', 'delegate_task', 'diagnostics', 'enter_plan_mode',
  'exit_plan_mode', 'exit_role_flow', 'findings_write', 'git_commit', 'git_diff',
  'git_worktree', 'github_pr', 'image_analyze', 'jira', 'kill_shell',
  'list_experts', 'list_session_candidates', 'local_speech_to_text', 'lsp', 'mcp',
  'meeting_records', 'memory_amend', 'mermaid_export', 'pdf_compress', 'pdf_generate',
  'plan_read', 'plan_recover_recent_work', 'plan_review', 'plan_update', 'ppt_edit',
  'ppt_generate', 'propose_role', 'propose_team_recipe', 'qrcode_generate', 'read_clipboard',
  'read_docx', 'read_pdf', 'read_tool_result_archive', 'read_xlsx', 'recommend_capability',
  'reply_to_event', 'request_directory', 'schedule_task', 'screenshot_page', 'send_input',
  'set_role_proactivity', 'sleep_until', 'space_create', 'space_list', 'space_query',
  'spawn_agent', 'steer_task', 'task_create', 'task_get', 'task_list',
  'task_output', 'task_status', 'task_update', 'teammate', 'terminal_list',
  'terminal_open', 'terminal_read', 'terminal_wait', 'twitter_fetch', 'visual_edit',
  'wait_agent', 'wake_noop', 'wake_on', 'wake_on_event', 'workflow',
  'workflow_orchestrate', 'xlwings_execute', 'youtube_transcript',
]);

function walkSchemaFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walkSchemaFiles(p));
    else if (name.endsWith('.schema.ts')) out.push(p);
  }
  return out;
}

async function collectRegistryTools(): Promise<string[]> {
  const found = new Set<string>();
  for (const file of walkSchemaFiles(MODULES_DIR)) {
    let mod: Record<string, unknown>;
    try {
      mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    } catch (err) {
      throw new Error(`schema 文件导入失败，门无法核对注册表：${file} → ${(err as Error).message}`, { cause: err });
    }
    for (const value of Object.values(mod)) {
      const schema = value as Partial<ToolSchema>;
      if (!schema || typeof schema !== 'object') continue;
      if (typeof schema.name !== 'string' || !schema.inputSchema) continue;
      found.add(schema.name);
    }
  }
  return [...found].sort();
}

describe('registered tool user labels', () => {
  it('requires a shared label in both languages for every registered tool outside the allowlist', async () => {
    const names = await collectRegistryTools();
    expect(names.length).toBeGreaterThan(100);
    const unlisted = names.filter((name) => !FALLBACK_ALLOWLIST.has(name)
      && (toolUserLabel(name, 'zh') === '操作' || toolUserLabel(name, 'en') === 'Action'));
    expect(unlisted).toEqual([]);
  });

  it('removes allowlisted tools as soon as a label is added or the tool is removed', async () => {
    const registered = new Set(await collectRegistryTools());
    const stale = [...FALLBACK_ALLOWLIST].filter((name) => !registered.has(name)
      || toolUserLabel(name, 'zh') !== '操作' || toolUserLabel(name, 'en') !== 'Action');
    expect(stale).toEqual([]);
  });

  it.each([
    ['Write', '写入文件', 'Write file'],
    ['Edit', '编辑文件', 'Edit file'],
    ['Append', '追加到文件', 'Append to file'],
    ['notebook_edit', '编辑笔记本', 'Edit notebook'],
    ['MultiEdit', '编辑文件', 'Edit file'],
    ['ListDirectory', '查看目录', 'View directory'],
    ['list_directory', '查看目录', 'View directory'],
    ['LS', '查看目录', 'View directory'],
  ])('requires a specific shared label for %s without an exemption', (name, zh, en) => {
    expect(FALLBACK_ALLOWLIST.has(name)).toBe(false);
    expect(toolUserLabel(name, 'zh')).toBe(zh);
    expect(toolUserLabel(name, 'en')).toBe(en);
  });
});
