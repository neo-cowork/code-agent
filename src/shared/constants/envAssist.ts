/** User-click capabilities expire even when a native request has not started. */
export const ENV_ASSIST_CLICK_TTL_MS = 30_000;

/**
 * osascript budget while macOS may still be showing the "allow Neo to control …" dialog: the script blocks until the
 * user answers, so the ordinary 15s connector budget would report a user who is still reading the dialog as a timeout.
 * Kept under the 120s generic tool budget so the connector, not the outer watchdog, reports a real hang.
 */
export const APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS = 90_000;

/** Let queued and follow-up scripts fail fast after an unanswered permission dialog. */
export const APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS = 5_000;

/** macOS answers the silent permission check in milliseconds, but holds it while its own dialog for that app is open. */
export const APPLE_EVENTS_PERMISSION_HELD_CHECK_MS = 5_000;

/** Authorized warm Mail.app can still stall 16-27s on the main thread when creating a new outgoing message. */
export const MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS = 45_000;

/** Includes queueing and the permission prompt, below the tool watchdog. */
export const MAIL_WRITE_TOTAL_BUDGET_MS = 110_000;

/** Loopback request timeout when calling the desktop shell env-assist endpoint. */
export const ENV_ASSIST_BRIDGE_TIMEOUT_MS = 15_000;

/** Short non-prompting probe budget before an env-assist card chooses its action. */
export const ENV_ASSIST_BRIDGE_PROBE_TIMEOUT_MS = 2_000;

/** Calendar setting grant (ADR-090 perm_calendars): passive re-read cadence and how long one click waits for the dialog. */
export const ENV_ASSIST_CALENDAR_POLL_MS = 1_000;
export const ENV_ASSIST_AUTOMATION_OBSERVE_MS = 100;
export const ENV_ASSIST_CALENDAR_CONFIRM_MS = 60_000;

/** macOS bundle identifiers for native Apple Events automation targets. */
export const AUTOMATION_BUNDLE_IDS = {
  mail: 'com.apple.mail',
  reminders: 'com.apple.reminders',
  photos: 'com.apple.Photos',
} as const;

/** Apps whose connector refusal also stops shell scripts that control the same app. */
export type ConnectorScriptTarget = 'mail' | 'calendar' | 'reminders' | 'photos';

/** Machine code of a shell script refused because its app's connector access is refused. */
export const CONNECTOR_SCRIPT_BLOCKED_CODE = 'CONNECTOR_SCRIPT_BLOCKED';
