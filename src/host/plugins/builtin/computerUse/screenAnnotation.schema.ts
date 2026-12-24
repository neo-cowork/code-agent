import type { ToolSchema } from '../../../protocol/tools';

export const screenAnnotationSchema: ToolSchema = {
  name: 'point_on_screen',
  description: 'Point at one control from the current computer_use observation so the user can click it. Pass stateId and elementIndex from that observation. This does not click, type, or move the window. The mark lasts 5 seconds, or until the user presses Esc.',
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['stateId', 'elementIndex', 'instruction'],
    properties: {
      stateId: { type: 'string', description: 'stateId from the current computer_use observation' },
      elementIndex: { type: 'integer', description: 'elementIndex of the control in that observation' },
      instruction: { type: 'string', description: 'One short instruction shown next to the control' },
    },
  },
  category: 'vision',
  permissionLevel: 'read',
  readOnly: true,
  requiresPermission: false,
  touchesWorkDirectory: false,
  allowInPlanMode: false,
};
