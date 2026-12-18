// Schema-only file (P0-7 方案 A — single source of truth)
import type { ToolSchema } from '../../../protocol/tools';

export const multiEditSchema: ToolSchema = {
  name: 'Edit',
  description: `Batch text replacements in one file.

Read before the first Edit. Reuse that Read plus successful edits across turns. Re-read on conflict or missing context. For small standalone edits already verified on disk, skip unrequested tsc/node checks unless asked.

- Each old_text must match EXACTLY and uniquely (unless replace_all: true).
- Edits run in order. Match original text adjusted for earlier replacements.
- Any failure rolls back the whole batch.
- Work bottom to top to avoid line shifts.`,
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      file_path: {
        type: 'string',
        description: 'Existing file already read. Relative to workspace or absolute.',
      },
      edits: {
        type: 'array',
        description: 'Array of edit operations to apply sequentially.',
        items: {
          type: 'object',
          properties: {
            old_text: { type: 'string' },
            new_text: { type: 'string' },
            replace_all: { type: 'boolean' },
          },
          required: ['old_text', 'new_text'],
        },
      },
      force: { type: 'boolean', description: 'Bypass safety checks (default: false); requires force_reason.' },
      force_reason: {
        type: 'string',
        description: 'Required when force=true. Explain why bypassing the read/digest safety gate is intentional.',
      },
    },
    required: ['file_path', 'edits'],
  },
  category: 'fs',
  permissionLevel: 'write',
  allowInTextForeground: true,
  pathAuthority: [{ kind: 'path', pathParameter: 'file_path' }],
  readOnly: false,
  allowInPlanMode: false,
};
