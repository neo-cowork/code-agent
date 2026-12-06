/** Environment notices carry translation keys, never operating-system diagnostics. */
export type EnvBlockerClass =
  | 'perm_automation' | 'perm_calendars' | 'perm_accessibility' | 'perm_screen_recording'
  | 'perm_input_monitoring' | 'perm_notifications' | 'perm_files'
  | 'runtime_missing' | 'login_expired'
  | 'quota_exhausted' | 'model_capability' | 'offline' | 'first_launch';

// knip-ratchet：两个别名只在本文件内被 EnvAssistNotice/EnvAssistActRequest 引用，
// 外部无人 import，export 会被 dead-export 棘轮打红——保持文件内可见、不再导出。
type EnvAssistPhase =
  | 'diagnosing' | 'fixing' | 'needs_user' | 'verifying'
  | 'resolved' | 'unconfirmed' | 'declined' | 'unsupported';

type EnvAssistActionKind =
  | 'open_settings_pane' | 'request_grant' | 'reauthorize' | 'open_app_settings'
  | 'confirm_model_switch' | 'restart_and_continue' | 'recheck' | 'skip_step';

export interface EnvAssistNotice {
  id: string;
  sessionId: string;
  runId: string;
  class: EnvBlockerClass;
  target?: { id: string; labelKey: string };
  phase: EnvAssistPhase;
  sentenceKey: string;
  sentenceParams?: Record<string, string | number>;
  progress?: { percent: number };
  action?: {
    kind: EnvAssistActionKind;
    labelKey: string;
    payload?:
      | { pane: 'automation' | 'calendars' | 'accessibility' | 'screenCapture' | 'inputMonitoring' | 'notifications' | 'filesAndFolders' | 'fullDiskAccess' | 'network' }
      | { serverName: string; requiredScope?: string }
      | { route: string }
      | { provider: string; model: string };
  };
  resume: { mode: 'auto' | 'manual'; parkId?: string; deadlineAt?: number };
  /** Exact call that parked this run; absent for notices from ordinary tool failures. */
  parkedToolCallId?: string;
  doneKey?: string;
  updatedAt: number;
  devDiagnostic?: { rawRef: string };
}

export interface EnvAssistActRequest {
  noticeId: string;
  actionKind: EnvAssistActionKind;
  payload?: NonNullable<EnvAssistNotice['action']>['payload'];
}

export interface EnvAssistActResult {
  status: 'opened' | 'not_available' | 'rejected' | 'checked';
  outcome?: { status: 'granted' | 'denied' | 'undecided' | 'not_running' } | { status: 'unavailable'; reason: string };
  /** The card's persisted copy once it is resolved: the card applies it itself, so a missed broadcast can't leave it stale. */
  notice?: EnvAssistNotice;
}

/** Result of a permission-gated settings switch (ADR-090 perm_calendars). The host writes the setting, never the renderer. */
export interface CalendarSettingResult {
  on: boolean;
  /** Why it stayed off: write_only = 「隐私与安全性 → 日历」里只给了「仅添加事件」，要改成「完全访问」 */
  reason?: 'denied' | 'restricted' | 'write_only' | 'undecided' | 'unavailable' | 'revoked';
  /** System Settings → Privacy & Security → Calendars was opened for the user */
  opened?: boolean;
}

/** Runtime validation for durable environment checkpoints. */
export function isEnvBlockerClass(value: unknown): value is EnvBlockerClass {
  return typeof value === 'string' && Object.hasOwn({
    perm_automation: true, perm_calendars: true, perm_accessibility: true, perm_screen_recording: true,
    perm_input_monitoring: true, perm_notifications: true, perm_files: true,
    runtime_missing: true, login_expired: true, quota_exhausted: true,
    model_capability: true, offline: true, first_launch: true,
  } satisfies Record<EnvBlockerClass, true>, value);
}

/** Model-call-level environment blockers park without a toolCallId (shared with S6 quota/capability and S8 offline). */
export function isModelEnvBlockerClass(value: unknown): value is 'quota_exhausted' | 'model_capability' | 'offline' {
  return value === 'quota_exhausted' || value === 'model_capability' || value === 'offline';
}
