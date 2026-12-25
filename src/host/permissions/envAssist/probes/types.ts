/* eslint-disable @typescript-eslint/naming-convention -- Preserve native macOS API names at the injected boundary. */
export type ProbeResult =
  | { status: 'granted' | 'denied' | 'undecided' | 'not_running' }
  | { status: 'unavailable'; reason: string };

export type ReadOnlyProbe = () => Promise<ProbeResult>;

/** Native implementations must use only the non-prompting variants. */
export interface PassiveBridge {
  AXIsProcessTrusted(): Promise<boolean>;
  CGPreflightScreenCaptureAccess(): Promise<boolean>;
  IOHIDCheckAccess(): Promise<0 | 1 | 2>;
  AEDeterminePermissionToAutomateTarget(targetBundleId: string, askUserIfNeeded: false): Promise<0 | -1743 | -1744 | -600>;
  /** EKAuthorizationStatus for events: 0 notDetermined, 1 restricted, 2 denied, 3 fullAccess, 4 writeOnly. */
  EKAuthorizationStatusForEvents(): Promise<0 | 1 | 2 | 3 | 4>;
}

/** Separate from PassiveBridge: only the Reminders connector asks. Same EKAuthorizationStatus codes, for reminders. */
export interface RemindersDataBridge {
  EKAuthorizationStatusForReminders(): Promise<0 | 1 | 2 | 3 | 4>;
}

/** Declaration only; consumption is restricted to the grant boundary. */
export interface PromptingBridge {
  requestAccessibility(): Promise<void>;
  CGRequestScreenCaptureAccess(): Promise<void>;
  IOHIDRequestAccess(): Promise<void>;
  AEDeterminePermissionToAutomateTarget(targetBundleId: string, askUserIfNeeded: true): Promise<void>;
  /** Fire-and-forget: the host confirms the answer by polling EKAuthorizationStatusForEvents. */
  requestFullAccessToEvents(): Promise<void>;
}
