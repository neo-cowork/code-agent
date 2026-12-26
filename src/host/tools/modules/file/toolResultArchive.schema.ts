// Schema-only file — read archived tool outputs by ArchiveRef.
import type { ToolSchema } from '../../../protocol/tools';

export const toolResultArchiveSchema: ToolSchema = {
  name: 'read_tool_result_archive',
  description:
    'Reads a previously archived large tool result by artifact_id. Use this when a tool result notice includes archive=... ' +
    'or a program outcome includes artifactId and you need the original output instead of the truncated preview. ' +
    'Supports line pagination (offset/limit) and lossless character chunk pagination (chunk_offset/chunk_size) for long single-line JSON or wide fields.',
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      artifact_id: {
        type: 'string',
        description: 'Archive artifact id from a tool result spill notice or program outcome.',
      },
      offset: {
        type: 'number',
        description: 'Line number to start reading from. Integer, 1-indexed. Default: 1.',
      },
      limit: {
        type: 'number',
        description: 'Maximum number of lines to read. Default: 2000, maximum: 5000.',
      },
      chunk_offset: {
        type: 'number',
        description: '0-indexed character offset for lossless chunk reading without line truncation (ideal for single-line JSON or long fields).',
      },
      chunk_size: {
        type: 'number',
        description: 'Maximum characters to return in chunk mode. Default: 8192, maximum: 16384.',
      },
    },
    required: ['artifact_id'],
  },
  category: 'fs',
  permissionLevel: 'read',
  readOnly: true,
  allowInPlanMode: true,
};
