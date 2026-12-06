import { describe, expect, it } from 'vitest';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ToolSchema } from '../../../src/host/protocol/tools';
import { toolUserLabel } from '../../../src/shared/utils/toolUserLabel';

const MODULES_DIR = join(__dirname, '../../../src/host/tools/modules');

// Existing read-level tools without a shared label. Shrink only: new tools must have labels.
const FALLBACK_ALLOWLIST = new Set<string>([
  'Blob', 'EpisodicRecall', 'History', 'MemoryRead', 'ReadDocument',
  'SessionManager', 'Skill', 'ToolSearch', 'attempt_completion', 'collect_agent',
  'declare_deliverables', 'diagnostics', 'exit_role_flow', 'list_experts', 'list_session_candidates',
  'local_speech_to_text', 'lsp', 'meeting_records', 'plan_read', 'plan_recover_recent_work',
  'plan_review', 'read_clipboard', 'read_docx', 'read_pdf', 'read_tool_result_archive',
  'read_xlsx', 'recommend_capability', 'schedule_task', 'space_list', 'space_query',
  'task_get', 'task_list', 'task_output', 'task_status', 'terminal_list',
  'terminal_open', 'terminal_read', 'terminal_wait', 'wait_agent', 'wake_noop',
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

async function collectRegistryTools(): Promise<Map<string, boolean>> {
  const found = new Map<string, boolean>();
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
      const requiresLabel = schema.permissionLevel !== 'read' || found.get(schema.name) === true;
      found.set(schema.name, requiresLabel);
    }
  }
  return found;
}

describe('registered tool user labels', () => {
  it('requires a shared label in both languages for every non-read tool and every unlisted read tool', async () => {
    const tools = await collectRegistryTools();
    expect(tools.size).toBeGreaterThan(100);
    const unlisted = [...tools].filter(([name, requiresLabel]) => (requiresLabel || !FALLBACK_ALLOWLIST.has(name))
      && (toolUserLabel(name, 'zh') === '操作' || toolUserLabel(name, 'en') === 'Action'))
      .map(([name]) => name).sort();
    expect(unlisted).toEqual([]);
  });

  it('allows only registered read tools with no label on the shrink-only allowlist', async () => {
    const registered = await collectRegistryTools();
    const stale = [...FALLBACK_ALLOWLIST].filter((name) => registered.get(name) !== false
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
