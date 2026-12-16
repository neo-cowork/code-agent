import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateFallbackShortDescription } from '../../../src/host/model/providers/shared';
import { humanizeToolStep } from '../../../src/renderer/utils/humanizeToolStep';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const FALLBACK_SOURCE = join(process.cwd(), 'src/host/model/providers/shared.ts');
const MCP_TOOL_NAME = 'mcp_cua-driver_list_apps';
const DEFAULT_TOOL_NAME = 'unknown_tool';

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

const expectedZh: Record<string, string> = {
  Bash: '运行了一条命令',
  bash: '运行了一条命令',
  Read: '读取了 中文参数',
  Write: '写入了 中文参数',
  Edit: '编辑了 中文参数',
  Glob: '查看了文件夹里的文件',
  Grep: '搜索了 中文参数',
  LS: '查看了 中文参数 目录',
  list_directory: '查看了 中文参数 目录',
  WebSearch: '搜索了网页 中文参数',
  WebFetch: '打开了 中文参数',
  web_fetch: '打开了 中文参数',
  memory_search: '搜索了记忆',
  memory_store: '记住了一条信息',
  todo_write: '更新了待办清单',
  AskUserQuestion: '向你提了一个问题',
  browser_action: '操作了浏览器 · 中文参数',
  computer_use: '操作了电脑 · 中文参数',
  [MCP_TOOL_NAME]: '查看了电脑状态 · 中文参数',
  [DEFAULT_TOOL_NAME]: '执行了工具操作',
};

function fallbackSwitchToolNames(): string[] {
  const source = readFileSync(FALLBACK_SOURCE, 'utf8');
  const start = source.indexOf('export function generateFallbackShortDescription');
  const end = source.indexOf('\n// ----------------------------------------------------------------------------', start);
  if (start < 0 || end <= start) throw new Error('generateFallbackShortDescription source not found');
  const body = source.slice(start, end);
  const names = [...body.matchAll(/case\s+['"]([^'"]+)['"]\s*:/g)].map((match) => match[1]);
  return [...new Set([...names, MCP_TOOL_NAME, DEFAULT_TOOL_NAME])];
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
    expect(toolNames.slice().sort()).toEqual(Object.keys(expectedZh).sort());
    for (const name of toolNames) {
      const fallback = generateFallbackShortDescription(name, chineseArgs);
      const output = humanizeToolStep(name, chineseArgs, zh, fallback, 'completed');
      const stripped = withoutArgumentValues(output, chineseArgs);
      expect.soft(output, `${name}: zh row must use the localized template`).toBe(expectedZh[name]);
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

  it('removes overlapping argument values independently of argument order', () => {
    const overlappingArgs = [
      { action: 'type', text: '备忘', targetApp: '备忘录' },
      { action: 'type', targetApp: '备忘录', text: '备忘' },
    ];
    for (const args of overlappingArgs) {
      const fallback = generateFallbackShortDescription('computer_use', args);
      expect(fallback).toBe('type in 备忘录');
      const output = humanizeToolStep('computer_use', args, zh, fallback, 'completed');
      expect(output).toBe('操作了电脑 · 备忘录');
      expect(output).not.toBe(fallback);
    }
  });

  it('matches trimmed argument values against the trimmed description', () => {
    const overlappingArgs = [
      { action: 'type', text: '备忘', targetApp: '备忘录 ' },
      { action: 'type', targetApp: '备忘录 ', text: '备忘' },
    ];
    for (const args of overlappingArgs) {
      const fallback = generateFallbackShortDescription('computer_use', args);
      expect(fallback).toBe('type in 备忘录 ');
      const output = humanizeToolStep('computer_use', args, zh, fallback, 'completed');
      expect(output).toBe('操作了电脑 · 备忘录');
      expect(output).not.toBe(fallback);
    }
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
      [MCP_TOOL_NAME]: 'Use Cua Driver to list apps',
      [DEFAULT_TOOL_NAME]: 'Ran a tool operation',
    };
    expect(toolNames.slice().sort()).toEqual(Object.keys(expectedEn).sort());
    for (const name of toolNames) {
      const fallback = generateFallbackShortDescription(name, chineseArgs);
      expect(humanizeToolStep(name, chineseArgs, en, fallback, 'completed')).toBe(expectedEn[name]);
    }
  });
});
