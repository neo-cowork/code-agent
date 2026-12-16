import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateFallbackShortDescription } from '../../../src/host/model/providers/shared';
import { humanizeToolStep } from '../../../src/renderer/utils/humanizeToolStep';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const FALLBACK_SOURCE = join(process.cwd(), 'src/host/model/providers/shared.ts');
const MCP_TOOL_NAME = 'mcp_lark_read_messages';

const chineseArgs: Record<string, string> = {
  pattern: '中文参数',
  query: '中文参数',
  file_path: '中文参数',
  path: '中文参数',
  url: '中文参数',
  command: '中文参数',
  action: '中文参数',
  targetApp: '中文参数',
  filename: '中文参数',
};

function fallbackSwitchToolNames(): string[] {
  const source = readFileSync(FALLBACK_SOURCE, 'utf8');
  const start = source.indexOf('export function generateFallbackShortDescription');
  const end = source.indexOf('\n// ----------------------------------------------------------------------------', start);
  if (start < 0 || end <= start) throw new Error('generateFallbackShortDescription source not found');
  const body = source.slice(start, end);
  const names = [...body.matchAll(/case\s+['"]([^'"]+)['"]\s*:/g)].map((match) => match[1]);
  return [...new Set([...names, MCP_TOOL_NAME])];
}

function withoutArgumentValues(text: string, args: Record<string, string>): string {
  let stripped = text;
  for (const value of new Set(Object.values(args))) {
    stripped = stripped.split(value).join('');
    for (let length = 1; length < value.length; length += 1) {
      stripped = stripped.split(`${value.slice(0, length)}…`).join('');
    }
  }
  return stripped;
}

describe('humanizeToolStep host fallback descriptions', () => {
  const toolNames = fallbackSwitchToolNames();

  it('never shows an English fallback template in the zh step row', () => {
    for (const name of toolNames) {
      const fallback = generateFallbackShortDescription(name, chineseArgs);
      const output = humanizeToolStep(name, chineseArgs, zh, fallback, 'completed');
      const stripped = withoutArgumentValues(output, chineseArgs);
      expect.soft(stripped, `${name}: zh row after removing arguments: ${JSON.stringify(output)}`).not.toMatch(/[A-Za-z]{3,}/);
      expect.soft(output, `${name}: zh row must not be the stored fallback sentence`).not.toBe(fallback);
    }
  });

  it('rejects a fallback whose only Chinese text is inside a truncated argument', () => {
    const query = '中文参数'.repeat(12);
    const fallback = generateFallbackShortDescription('WebSearch', { query });
    expect(fallback).toContain('…');
    const output = humanizeToolStep('WebSearch', { query }, zh, fallback, 'completed');
    expect(output).toBe(`搜索了网页 ${query}`);
    expect(output).not.toBe(fallback);
  });

  it('keeps the English UI output unchanged', () => {
    const expectedEn: Record<string, string> = {
      Bash: 'Ran a command',
      bash: 'Ran a command',
      Read: 'Read 中文参数',
      Write: 'Wrote 中文参数',
      Edit: 'Edited 中文参数',
      Glob: 'Searched for 中文参数',
      Grep: 'Searched for 中文参数',
      LS: 'Viewed the 中文参数 directory',
      list_directory: 'Viewed the 中文参数 directory',
      WebSearch: 'Searched the web for 中文参数',
      WebFetch: 'Opened 中文参数',
      web_fetch: 'Opened 中文参数',
      memory_search: 'Searched memory',
      memory_store: 'Store to memory',
      todo_write: 'Update task list',
      AskUserQuestion: 'Ask user a question',
      browser_action: 'Controlled the browser · 中文参数',
      computer_use: 'Controlled the computer · 中文参数',
      [MCP_TOOL_NAME]: 'Use Lark to read messages',
    };
    expect(toolNames.slice().sort()).toEqual(Object.keys(expectedEn).sort());
    for (const name of toolNames) {
      const fallback = generateFallbackShortDescription(name, chineseArgs);
      expect(humanizeToolStep(name, chineseArgs, en, fallback, 'completed')).toBe(expectedEn[name]);
    }
  });
});
