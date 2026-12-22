// Schema-only file (P0-7 方案 A — single source of truth)
import { SCRIPT_RUNTIME } from '../../../../shared/constants/scriptRuntime';
import type { ToolSchema } from '../../../protocol/tools';

export const readSchema: ToolSchema = {
  name: 'Read',
  programmatic: {
    caller: SCRIPT_RUNTIME.PROGRAMMATIC_PARENT,
    version: SCRIPT_RUNTIME.PROGRAMMATIC_VERSION,
    scope: 'workspace',
    effect: 'read',
    signature: 'Read(input: { file_path: string, offset?: number, limit?: number }): Promise<ReadPage>',
  },
  description:
    'Read named files directly by workspace-relative or absolute path. No Glob first. Never Bash cat/head/tail. Count lines excluding the empty row added by a final newline. ' +
    'One value/version: limit=20, default 2000 is wrong. Grep this file, never the repo. ' +
    'Path suffix: offset=N limit=N or lines N-M. Reports unread lines. Dirs: Glob. Missing: never create.',
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      file_path: {
        type: 'string',
        description: 'Path (~ allowed).',
      },
      offset: {
        type: 'number',
        description: 'From line 1.',
      },
      limit: {
        type: 'number',
        description: 'Default 2000; small limit for one value.',
      },
      encoding: {
        type: 'string',
        enum: ['utf-8', 'gbk'],
      },
      scan: {
        type: 'object',
        description: 'Case-sensitive literal to EOF unless limited. Repeat args with cursor=next.',
        properties: { literal: { type: 'string' }, cursor: { type: 'string' } },
        required: ['literal'],
      },
    },
    required: ['file_path'],
  },
  category: 'fs',
  permissionLevel: 'read',
  allowInTextForeground: true,
  readOnly: true,
  allowInPlanMode: true,
  accesses: [
    { kind: 'read', argumentNames: ['file_path'] },
  ],
};
