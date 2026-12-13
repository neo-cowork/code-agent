// Schema-only file (P0-7 方案 A — single source of truth)
import type { ToolSchema } from '../../../protocol/tools';

export const multiEditSchema: ToolSchema = {
  name: 'Edit',
  description: `Batch text replacements in one file.

Read before the first Edit. A successful Edit updates the tracked version. Reuse the prior Read plus applied edits across follow-ups. Re-read on conflict or missing context.

How it works:
- Each edit in the edits array works like Edit: old_text must match EXACTLY
- Edits are applied sequentially — each edit operates on the result of the previous one
- If any edit fails (text not found, ambiguous match), all changes are rolled back (no partial writes)
- old_text values should reflect the ORIGINAL file content; but if earlier edits change a region, later edits must account for that

Tips:
- Order edits from bottom to top of the file to avoid line-shift issues
- Each old_text must be unique in the content at the time it is applied (or use replace_all: true)`,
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
