import type { ToolSchema } from '../../../protocol/tools';

export const viewSettingsSchema: ToolSchema = {
  name: 'view_settings',
  stepLabel: { default: 'viewSettings' },
  description:
    'Show the Agent Neo app settings you can change for the user, with current values and allowed values. '
    + 'Covers appearance, language, shortcuts, default chat model, default image and video models for the design canvas, web search sources, voice calls and window captures. '
    + 'Call this before change_setting to get the exact key. Do not read or edit config.json directly.',
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      prefix: {
        type: 'string',
        description: 'Only show keys starting with this, e.g. "ui", "voice", "keybindings". Without it, shortcuts are summarised.',
      },
    },
  },
  category: 'fs',
  permissionLevel: 'read',
  readOnly: true,
  allowInPlanMode: true,
  touchesWorkDirectory: false,
};
