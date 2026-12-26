// ============================================================================
// N-FIX-COMPUTERUSE-TARGET-APP-LEASE-FU1：cua-driver 步骤行应用名的共享夹具。
//
// tests/unit/agent/cuaRunningApp.test.ts 经生产链路（MessageProcessor.handleToolResponse
// → ToolExecutionEngine.executeSingleTool → 公开 ToolExecutor.execute）捕获
// tool_call_start，断言它与 RAW_TOOL_CALL_START 逐字段一致；
// tests/renderer/components/toolStepGroup.cuaRunningApp.test.tsx 把同一份原始事件喂给
// 生产渲染消费者（ToolStepGroup / ToolHeader）。两侧共用一份：渲染端回放的就是 host
// 侧证明过的事件。夹具形状与 cua-driver 0.14.2 实测一致（见
// tests/unit/permissions/toolExecutor.cuaApp.test.ts）：output 是人读文本，JSON 记录只在
// metadata.mcpStructuredContent。
// ============================================================================

import type { AgentEvent } from '../../src/shared/contract';

/** 用户任务形如「核对会议记录里的合计」：读窗口后点备忘录里的一个按钮。 */
export const NOTES_CLICK = {
  id: 'notes-totals-click',
  name: 'mcp__cua-driver__click',
  arguments: { pid: 4321, window_id: 7, element_index: 5 },
} as const;

/** 整桌面截图：不属于任何单个应用，是真实的「没有应用身份」的运行步骤。 */
export const DESKTOP_SCREENSHOT = {
  id: 'desktop-shot',
  name: 'mcp__cua-driver__screenshot',
  arguments: {},
} as const;

export const NOTES_PID = 4321;

/** 驱动 list_windows 的只读反查结果（只带 window_id 的调用走这条）。 */
export const NOTES_LIST_WINDOWS = {
  success: true,
  output: 'Found 1 window(s).',
  metadata: { mcpStructuredContent: { windows: [{ window_id: 77, pid: NOTES_PID, app_name: 'Notes' }], current_space_id: null } },
};

/** 驱动 list_apps 的只读反查结果（structuredContent 优先）。 */
export const NOTES_LIST_APPS = {
  success: true,
  output: '✅ Found 1 app(s): 1 running, 0 installed-not-running.\n- Notes (pid 4321) [com.apple.Notes]',
  metadata: {
    mcpStructuredContent: {
      apps: [{ pid: NOTES_PID, name: 'Notes', bundle_id: 'com.apple.Notes', launch_path: '/System/Applications/Notes.app' }],
    },
  },
};

/** 应用包本地化名（plutil -convert json 的输出），按语言键取。 */
export const NOTES_PLISTS = {
  '/System/Applications/Notes.app/Contents/Resources/InfoPlist.loctable': {
    zh_CN: { CFBundleDisplayName: '备忘录', CFBundleName: 'Notes' },
    en_GB: { CFBundleDisplayName: 'Notes' },
  },
};

/** 生产链路捕获的原始 tool_call_start（事件原样，未经改写）。 */
export type RawToolCallStartEvent = Extract<AgentEvent, { type: 'tool_call_start' }>;

export const RAW_TOOL_CALL_START: Record<'zh' | 'en' | 'noContext', RawToolCallStartEvent> = {
  zh: {
    type: 'tool_call_start',
    data: {
      id: NOTES_CLICK.id,
      name: NOTES_CLICK.name,
      arguments: { pid: 4321, window_id: 7, element_index: 5 },
      // 本 run 首次直接驱动该应用：同一趟解析挂上的接管披露，随事件一起到。
      guiTakeoverDisclosure: { code: 'gui_takeover', app: '备忘录' },
      targetContext: { kind: 'app', label: '备忘录', iconHint: 'com.apple.Notes' },
      _index: 0,
      turnId: 'turn-1',
    },
  },
  en: {
    type: 'tool_call_start',
    data: {
      id: NOTES_CLICK.id,
      name: NOTES_CLICK.name,
      arguments: { pid: 4321, window_id: 7, element_index: 5 },
      guiTakeoverDisclosure: { code: 'gui_takeover', app: 'Notes' },
      targetContext: { kind: 'app', label: 'Notes', iconHint: 'com.apple.Notes' },
      _index: 0,
      turnId: 'turn-1',
    },
  },
  noContext: {
    type: 'tool_call_start',
    data: {
      id: DESKTOP_SCREENSHOT.id,
      name: DESKTOP_SCREENSHOT.name,
      arguments: {},
      _index: 0,
      turnId: 'turn-1',
    },
  },
};

export const NOTES_TYPE_TEXT = {
  id: 'notes-totals-type',
  name: 'mcp__cua-driver__type_text',
  arguments: { pid: NOTES_PID, window_id: 7, text: 'Meeting total: 1,280' },
} as const;

export const RAW_TYPE_TEXT_START: Record<'zh' | 'en', RawToolCallStartEvent> = {
  zh: {
    type: 'tool_call_start',
    data: {
      ...NOTES_TYPE_TEXT,
      guiTakeoverDisclosure: { code: 'gui_takeover', app: '备忘录' },
      targetContext: { kind: 'app', label: '备忘录', iconHint: 'com.apple.Notes' },
      _index: 0,
      turnId: 'turn-1',
    },
  },
  en: {
    type: 'tool_call_start',
    data: {
      ...NOTES_TYPE_TEXT,
      guiTakeoverDisclosure: { code: 'gui_takeover', app: 'Notes' },
      targetContext: { kind: 'app', label: 'Notes', iconHint: 'com.apple.Notes' },
      _index: 0,
      turnId: 'turn-1',
    },
  },
};
