import { SCRIPT_RUNTIME } from '../../../../shared/constants/scriptRuntime';
import type { ToolSchema } from '../../../protocol/tools';

// Declaration only. Never enumerate this alongside executable workflow tools.
export const runCodeSchema: ToolSchema = {
  name: SCRIPT_RUNTIME.PROGRAMMATIC_PARENT,
  category: 'multiagent',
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
