import { describe, expect, it } from 'vitest';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ToolSchema } from '../../../src/host/protocol/tools';
import { TOOL_ALIASES } from '../../../src/host/services/toolSearch/deferredTools';
import { detectInternalTextLeaks } from '../../../src/shared/internalTextLeakDetect';
import { resolveToolUserLabel, toolUserLabel } from '../../../src/shared/utils/toolUserLabel';
import { humanizeInternalText } from '../../../src/shared/humanizeInternalText';

const MODULES_DIR = join(__dirname, '../../../src/host/tools/modules');

// Existing read-level tools without a shared label. Shrink only: new tools must have labels.
const FALLBACK_ALLOWLIST = new Set<string>([
  'Blob', 'History', 'Skill', 'diagnostics', 'lsp',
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

async function collectSchemaAliases(): Promise<Set<string>> {
  const aliases = new Set<string>();
  for (const file of walkSchemaFiles(MODULES_DIR)) {
    const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    for (const value of Object.values(mod)) {
      const schema = value as Partial<ToolSchema>;
      if (!schema || typeof schema !== 'object') continue;
      if (typeof schema.name !== 'string' || !schema.inputSchema) continue;
      if (!Array.isArray(schema.aliases)) continue;
      for (const alias of schema.aliases) {
        if (typeof alias === 'string' && alias.trim()) aliases.add(alias.trim());
      }
    }
  }
  return aliases;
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

  it.each(['zh', 'en'] as const)('uses the structured label for every identifier-shaped registry tool in prose (%s)', async (language) => {
    const registered = await collectRegistryTools();
    for (const name of registered.keys()) {
      if (!/_|[a-z0-9][A-Z]/.test(name)) continue;
      const label = toolUserLabel(name, language);
      expect(humanizeInternalText(`Next: ${name}.`, language).text, name).toBe(`Next: ${label}.`);
      expect(label, name).not.toBe(language === 'zh' ? '操作' : 'Action');
    }
  });

  it.each(['zh', 'en'] as const)('uses the structured label and detects leaks for every identifier-shaped declared alias (%s)', async (language) => {
    const schemaAliases = await collectSchemaAliases();
    const declaredAliases = new Set<string>([...Object.keys(TOOL_ALIASES), ...schemaAliases]);
    const identifierAliases = [...declaredAliases].filter((name) => /_|[a-z0-9][A-Z]/.test(name));

    expect(identifierAliases.length).toBeGreaterThan(0);
    expect(identifierAliases).toContain('web_search');
    expect(identifierAliases).toContain('ask_user_question');

    const checked: string[] = [];
    const missed: string[] = [];
    for (const alias of identifierAliases) {
      const structured = resolveToolUserLabel(alias, language, 'structured');
      if (!structured) continue;
      checked.push(alias);
      const prose = `Next: ${alias}.`;
      const humanized = humanizeInternalText(prose, language).text;
      const leaks = detectInternalTextLeaks(prose, language);
      if (
        humanized !== `Next: ${structured}.`
        || !leaks.some((hit) => hit.format === 'internal_tool_name' && hit.sample === alias)
      ) {
        missed.push(`${alias} -> "${humanized}" (expected "Next: ${structured}.", leaks=${leaks.map((hit) => `${hit.format}:${hit.sample}`).join(',')})`);
      }
    }

    expect(checked.length).toBeGreaterThan(0);
    expect(checked).toContain('web_search');
    expect(checked).toContain('ask_user_question');
    expect(missed).toEqual([]);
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
