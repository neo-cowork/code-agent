import { SCRIPT_RUNTIME } from '../../shared/constants/scriptRuntime';
import type { ProgrammaticDeclaration } from '../protocol/tools';
import { globSchema } from './modules/file/glob.schema';
import { readSchema } from './modules/file/read.schema';

// Declaration only. Never enumerate this alongside executable workflow tools.
export const runCodeDeclaration: ProgrammaticDeclaration = {
  name: SCRIPT_RUNTIME.PROGRAMMATIC_PARENT,
  children: [
    {
      schema: globSchema, version: SCRIPT_RUNTIME.PROGRAMMATIC_VERSION, scope: 'workspace', effect: 'read',
      signature: 'Glob(input: { pattern: string, path?: string, offset?: number, limit?: number }): Promise<GlobPage>',
    },
    {
      schema: readSchema, version: SCRIPT_RUNTIME.PROGRAMMATIC_VERSION, scope: 'workspace', effect: 'read',
      signature: 'Read(input: { file_path: string, offset?: number, limit?: number }): Promise<ReadPage>',
    },
  ],
  category: 'multiagent',
  touchesWorkDirectory: false,
  permissionLevel: 'execute',
  requiresPermission: true,
  requiresUserPresence: true,
  description: 'Run an async JavaScript function body with only the listed workspace tools.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      code: { type: 'string', minLength: 1 },
      purpose: { type: 'string', minLength: 1 },
      timeoutMs: { type: 'integer', minimum: 1 },
    },
    required: ['code', 'purpose'],
  },
  outputSchema: { type: 'object', properties: {} },
};
