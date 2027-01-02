import type { KeybindingActionId } from '@shared/keybindings';
import type {
  SurfaceKind,
  SurfaceSessionControlActionV1,
  SurfaceSessionStateV1,
} from '@shared/contract/surfaceExecution';

export type NativePipControlAction = Extract<
  SurfaceSessionControlActionV1,
  'pause' | 'resume' | 'takeover' | 'stop'
>;

export interface NativePipLabelsPayload {
  browserTitle: string;
  computerTitle: string;
  waiting: string;
  hideTitle: string;
  zoomInTitle: string;
  zoomOutTitle: string;
  focusApp: string;
  focusAppTitle: string;
  pause: string;
  resume: string;
  takeover: string;
  stop: string;
  applying: string;
  controlFailed: string;
  states: Record<SurfaceSessionStateV1, string>;
}

export interface NativePipControlsPayload {
  version: 1;
  scope: {
    conversationId: string;
    runId: string;
    agentId: string;
    surfaceSessionId: string;
  };
  surface: SurfaceKind;
  state: SurfaceSessionStateV1;
  availableControls: NativePipControlAction[];
  controlRequest?: {
    action: NativePipControlAction;
    status: 'pending' | 'succeeded' | 'failed';
  };
  appName?: string;
  stepSummary?: string;
  targetPid?: number;
  windowId?: number;
  startedAt?: number;
  labels?: NativePipLabelsPayload;
}

export interface AppshotSlot {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AppshotsLastFrontApp {
  pid: number;
  bundleId?: string | null;
  appName: string;
  alive: boolean;
  /** Native classification keeps renderer copy text-free and stable across app names. */
  attachable?: boolean;
  reasonCode?: 'app_closed' | 'finder_desktop' | null;
}

/** 左右 Cmd 热键的可装性快照（`appshots_hotkey_status` / `appshots_request_hotkey_access`）。 */
export interface AppshotsHotkeyStatus {
  /** 「输入监控」TCC 已授权（preflight 语义，不弹框）。 */
  permissionGranted: boolean;
  /** 本进程内 listen tap 已装上（重启前授权的旧 shell 需重启才为 true）。 */
  tapInstalled: boolean;
  /** Dev 通道（`.dev[N]` bundle id）：启动路径一律不装热键，设置页显式请求仍放行。 */
  devChannel: boolean;
}

export interface GlobalHotkeyBinding {
  actionId: KeybindingActionId;
  accelerator: string;
}

export interface GlobalHotkeyRegistrationResult {
  actionId: KeybindingActionId;
  accelerator: string;
  registered: boolean;
  error?: string | null;
}

export interface NativeSystemNotificationResult {
  backend: 'unc' | 'legacy-needed';
  ok: boolean;
  reason?: string;
}

export interface NativeCommandActionMap {
  triggerAppshot: {
    payload: undefined;
    result: boolean;
  };
  getLastFrontApp: {
    payload: undefined;
    result: AppshotsLastFrontApp | null;
  };
  triggerAppshotForPid: {
    payload: { pid: number };
    result: boolean;
  };
  readAppshotImageDataUrl: {
    payload: { path: string };
    result: string;
  };
  readAppshotImageDataUrlById: {
    payload: { requestId: string };
    result: string;
  };
  reportAppshotComposerSlot: {
    payload: { slot: AppshotSlot };
    result: unknown;
  };
  skipAppshotMotion: {
    payload: { requestId: string };
    result: unknown;
  };
  setAppshotsTargetSession: {
    payload: { newSession: boolean };
    result: unknown;
  };
  setAppshotsMotionEnabled: {
    payload: { enabled: boolean };
    result: unknown;
  };
  setAppshotsEnabled: {
    payload: { enabled: boolean };
    result: unknown;
  };
  getAppshotsHotkeyStatus: {
    payload: undefined;
    result: AppshotsHotkeyStatus;
  };
  requestAppshotsHotkeyAccess: {
    payload: undefined;
    result: AppshotsHotkeyStatus;
  };
  showPip: {
    payload: undefined;
    result: unknown;
  };
  framePip: {
    payload: { dataUrl: string };
    result: unknown;
  };
  setPipControls: {
    payload: { controls: NativePipControlsPayload };
    result: unknown;
  };
  hidePip: {
    payload: undefined;
    result: unknown;
  };
  startHaloCountdown: {
    payload: { graceId: string; durationMs: number; title: string; hint: string };
    result: void;
  };
  endHaloCountdown: {
    payload: { graceId: string };
    result: void;
  };
  /** Resolves to true only when the listener is really installed. */
  armTakeoverStop: {
    payload: { hint: string };
    result: boolean;
  };
  setTakeoverPointer: {
    payload: { held: boolean };
    result: void;
  };
  disarmTakeoverStop: {
    payload: { notice?: string };
    result: void;
  };
  startScreenAnnotation: {
    payload: { x: number; y: number; width: number; height: number; caption: string; durationMs: number };
    result: void;
  };
  endScreenAnnotation: {
    payload: undefined;
    result: void;
  };
  showAgentHalo: {
    payload: undefined;
    result: unknown;
  };
  setAgentHaloMode: {
    payload: { mode: 'active' | 'idle' };
    result: unknown;
  };
  hideAgentHalo: {
    payload: undefined;
    result: unknown;
  };
  setGlobalHotkeys: {
    payload: { bindings: GlobalHotkeyBinding[] };
    result: GlobalHotkeyRegistrationResult[];
  };
  setShellLanguage: {
    payload: { lang: 'zh' | 'en' };
    result: void;
  };
  postSystemNotification: {
    payload: { title: string; body: string; id?: string; sessionId?: string; jobId?: string; failure?: boolean };
    result: NativeSystemNotificationResult;
  };
  retractSystemNotification: {
    payload: { id: string };
    result: NativeSystemNotificationResult;
  };
}

export type NativeCommandAction = keyof NativeCommandActionMap;
type NativeCommandPayload<K extends NativeCommandAction> = NativeCommandActionMap[K]['payload'];
type NativeCommandResult<K extends NativeCommandAction> = NativeCommandActionMap[K]['result'];

const NATIVE_COMMANDS: {
  [K in NativeCommandAction]: string;
} = {
  triggerAppshot: 'appshots_trigger',
  getLastFrontApp: 'appshots_last_front_app',
  triggerAppshotForPid: 'appshots_trigger_for_pid',
  readAppshotImageDataUrl: 'appshots_read_image_data_url',
  readAppshotImageDataUrlById: 'appshots_read_image_data_url_by_id',
  reportAppshotComposerSlot: 'appshots_report_composer_slot',
  skipAppshotMotion: 'appshots_skip_motion',
  setAppshotsTargetSession: 'appshots_set_target_session',
  setAppshotsMotionEnabled: 'appshots_set_motion_enabled',
  setAppshotsEnabled: 'appshots_set_enabled',
  getAppshotsHotkeyStatus: 'appshots_hotkey_status',
  requestAppshotsHotkeyAccess: 'appshots_request_hotkey_access',
  showPip: 'pip_show',
  framePip: 'pip_frame',
  setPipControls: 'pip_controls',
  hidePip: 'pip_hide',
  startHaloCountdown: 'start_halo_countdown',
  endHaloCountdown: 'end_halo_countdown',
  armTakeoverStop: 'arm_takeover_stop',
  setTakeoverPointer: 'set_takeover_pointer',
  disarmTakeoverStop: 'disarm_takeover_stop',
  startScreenAnnotation: 'start_screen_annotation',
  endScreenAnnotation: 'end_screen_annotation',
  showAgentHalo: 'agent_halo_show',
  setAgentHaloMode: 'agent_halo_mode',
  hideAgentHalo: 'agent_halo_hide',
  setGlobalHotkeys: 'keybindings_set_global_hotkeys',
  postSystemNotification: 'post_system_notification',
  retractSystemNotification: 'retract_system_notification',
  setShellLanguage: 'set_shell_language',
};

export function isNativeCommandRuntimeAvailable(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

export async function invokeNativeCommandAction<K extends NativeCommandAction>(
  action: K,
  payload?: NativeCommandPayload<K>,
): Promise<NativeCommandResult<K>> {
  const internals = window.__TAURI_INTERNALS__;
  if (!internals) {
    throw new Error('Tauri runtime not available');
  }
  return internals.invoke<NativeCommandResult<K>>(NATIVE_COMMANDS[action], payload as Record<string, unknown> | undefined);
}
