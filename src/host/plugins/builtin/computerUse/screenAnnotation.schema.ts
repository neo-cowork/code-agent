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

export const nativeScreenAnnotationSchema: ToolSchema = {
  ...screenAnnotationSchema,
  description: 'Show the user where to click without clicking for them. Use pid, window_id and element_index from your latest get_window_state look with window bounds (capture_mode: "som", include_screenshot: true, only with Screen Recording granted). Each look allows only one mark: point directly at the requested command itself rather than an unrelated or preparatory toolbar button when the requested command is listed in the look. For a control inside a menu (even when the menu item has no frame), pass the menu item’s element_index in ONE call (do not split into two calls or pass only the menu title) and write both steps in instruction (menu title first, then the item label); this highlights the menu title once the app is in front, or waits briefly for the user to bring it forward. The mark lasts 5 seconds or until Esc.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['pid', 'window_id', 'element_index', 'instruction'],
    properties: {
      pid: { type: 'integer', minimum: 1, description: 'App PID from the look' },
      window_id: { type: 'integer', minimum: 1, description: 'Window ID from the look' },
      element_index: { type: 'integer', description: 'Control number in the latest look (for a menu command, pass the menu item itself even if it has no frame)' },
      instruction: { type: 'string', description: 'One short instruction shown next to the control (for a menu item, always name BOTH the menu title first and the menu item label verbatim as seen on screen, without translating UI labels). Write it in the language of the user’s original request (English request = English).' },
    },
  },
};
