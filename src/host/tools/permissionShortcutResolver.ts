export type PermissionEscalations = Record<
  | 'writeWithoutWorkspaceAuthority' | 'subagentForcesConfirmation' | 'guardFabricForcesApproval' | 'guardFabricAskRuleOnly'
  | 'unresolvedWriteTargetForcesAsk' | 'policyForcesConfirmation' | 'actionForcesConfirmation' | 'readOnlyForcesConfirmation'
  | 'peerOriginForcesConfirmation' | 'launderRetryForcesAsk' | 'consequenceForcesClassification'
  | 'bashArgumentForcesClassification' | 'readArgumentForcesClassification' | 'readOnlyLookupAsk' | 'connectorTokenWriteForcesClassification'
  | 'argumentForcesClassification' | 'cuaAppGrantForcesClassification' | 'nlForcesAsk' | 'scheduleWriteGrantRequired'
  | 'boundaryAskForcesConfirmation' | 'shouldForceConfirm',
  boolean>;

// Each row lists blockers at that decision, not a global safety policy.
// Keep outer routing separate: e.g. exec-policy forbidden must still run
// when forcePermissionHandler suppresses an allow.
const preapproval = [
  'nlForcesAsk', 'boundaryViolation', 'guardFabricForcesApproval', 'actionForcesConfirmation',
  'peerOriginForcesConfirmation', 'launderRetryForcesAsk', 'commandAnalysisFailedReason',
  'shellDesktopAutomation', 'consequenceForcesClassification', 'argumentForcesClassification',
  'cuaAppGrantForcesClassification', 'forcePermissionHandler', 'unresolvedWriteTargetForcesAsk',
  'policyForcesConfirmation', 'readOnlyForcesConfirmation',
] as const;

const command = [
  'shellDesktopAutomation', 'guardFabricForcesApproval', 'peerOriginForcesConfirmation',
  'launderRetryForcesAsk', 'nlExecPolicyPrompt',
] as const;
const safe = [
  ...command, 'commandAnalysisFailedReason', 'forcePermissionHandler',
  'bashArgumentForcesClassification', 'actionForcesConfirmation',
  'policyForcesConfirmation', 'readOnlyForcesConfirmation',
  'boundaryViolation', 'unresolvedWriteTargetForcesAsk', 'writeWithoutWorkspaceAuthority',
  'scheduleWriteGrantRequired', 'consequenceForcesClassification', 'nlForcesAsk',
] as const;

// Order matters: the first hit is logged as the probe miss cause.
const probe = [
  'forcePermissionHandler', 'nlExecPolicyPrompt', 'nlForcesAsk', 'readArgumentForcesClassification',
  'actionForcesConfirmation', 'policyForcesConfirmation', 'readOnlyForcesConfirmation',
  'boundaryViolation', 'unresolvedWriteTargetForcesAsk', 'writeWithoutWorkspaceAuthority',
  'scheduleWriteGrantRequired', 'consequenceForcesClassification', 'peerOriginForcesConfirmation',
  'launderRetryForcesAsk', 'shellDesktopAutomation', 'guardFabricAskRule',
] as const;

const exceptBoundary = [
  'commandAnalysisFailedReason', 'classifierFailedReason', 'guardFabricForcesApproval',
  'actionForcesConfirmation', 'policyForcesConfirmation', 'unresolvedWriteTargetForcesAsk',
  'boundaryViolation', 'readOnlyForcesConfirmation', 'peerOriginForcesConfirmation',
  'launderRetryForcesAsk', 'nlForcesAsk', 'cuaSensitiveStep', 'deterministicAskReason',
  'forcePermissionHandler', 'scheduleWriteGrantRequired', 'shouldForceConfirm',
] as const;
const force = [
  'readOnlyForcesConfirmation', 'guardFabricForcesApproval', 'actionForcesConfirmation',
  'unresolvedWriteTargetForcesAsk', 'subagentForcesConfirmation', 'nlForcesAsk',
  'policyForcesConfirmation',
] as const;

const blockers = {
  nlPreapproved: [...preapproval, 'parkedWriteReissue'],
  preApproved: [...preapproval, 'scheduleWriteGrantRequired', 'parkedWriteReissue'],
  topologyAsk: ['topologyOnly'],
  topologyProbe: [...probe, 'unattendedSession'],
  command,
  execPolicy: safe,
  knownSafe: safe,
  rmVerify: [...command, 'forcePermissionHandler', 'readArgumentForcesClassification',
    'actionForcesConfirmation', 'policyForcesConfirmation', 'readOnlyForcesConfirmation',
    'boundaryViolation', 'unresolvedWriteTargetForcesAsk', 'writeWithoutWorkspaceAuthority',
    'scheduleWriteGrantRequired', 'consequenceForcesClassification'],
  // The ordinary probe runs inside command. Keep its diagnostic keys even on skipped routes.
  readOnlyProbe: probe,
  lenient: [...command, 'commandAnalysisFailedReason', 'forcePermissionHandler',
    'argumentForcesClassification', 'actionForcesConfirmation',
    'policyForcesConfirmation', 'readOnlyForcesConfirmation',
    'boundaryViolation', 'unresolvedWriteTargetForcesAsk', 'writeWithoutWorkspaceAuthority',
    'scheduleWriteGrantRequired', 'consequenceForcesClassification', 'nlForcesAsk'],
  roleOwnMemory: [
    'scheduleWriteGrantRequired', 'nlForcesAsk', 'guardFabricForcesApproval', 'actionForcesConfirmation',
    'peerOriginForcesConfirmation', 'launderRetryForcesAsk', 'commandAnalysisFailedReason',
    'shellDesktopAutomation', 'consequenceForcesClassification', 'argumentForcesClassification',
    'cuaAppGrantForcesClassification', 'forcePermissionHandler', 'unresolvedWriteTargetForcesAsk',
    'policyForcesConfirmation', 'readOnlyForcesConfirmation',
  ],
  // Approval requires both an applicable trigger and a failed/absent shortcut.
  approvalTrigger: ['requiresPermission', 'fullAccessReason', 'scheduleWriteGrantRequired',
    'readArgumentForcesClassification', 'cuaAppGrantForcesClassification', 'peerOriginForcesConfirmation',
    'launderRetryForcesAsk', 'guardFabricAskRule', 'guardProtectedRead', 'nlForcesAsk', 'parkedWriteReissue'],
  approvalEntry: ['scheduleWriteGrantRequired', 'commandAnalysisFailedReason', 'forcePermissionHandler',
    'writeWithoutWorkspaceAuthority', 'guardFabricForcesApproval', 'actionForcesConfirmation',
    'policyForcesConfirmation', 'unresolvedWriteTargetForcesAsk', 'boundaryViolation',
    'readOnlyForcesConfirmation', 'shellDesktopAutomation', 'consequenceForcesClassification',
    'argumentForcesClassification', 'peerOriginForcesConfirmation', 'launderRetryForcesAsk',
    'nlForcesAsk', 'parkedWriteReissue', 'noShortcut'],
  classifier: ['scheduleWriteGrantRequired', 'forcePermissionHandler', 'actionForcesConfirmation',
    'guardFabricForcesApproval', 'computerApp', 'nlForcesAsk', 'parkedWriteReissue'],
  parked: [...exceptBoundary, 'parkedWriteReissue'],
  preAsk: [...exceptBoundary, 'boundaryAskForcesConfirmation', 'parkedWriteReissue'],
  forceConfirm: [...force, 'boundaryAskForcesConfirmation', 'parkedWriteReissue'],
  boundaryOnly: [...force, 'peerOriginForcesConfirmation', 'parkedWriteReissue'],
} as const;

type Shortcut = keyof typeof blockers;
type Signal = (typeof blockers)[Shortcut][number];
type Derived = 'topologyOnly' | 'guardFabricAskRule' | 'guardProtectedRead';

// Require late inputs only at sites where they exist (e.g. after classification).
type Inputs<K extends Shortcut> = PermissionEscalations
  & Record<Exclude<(typeof blockers)[K][number], Derived | 'parkedWriteReissue'>, boolean>
  & { parkedWriteReissue?: boolean }
  & { protectedConnectorRead: boolean };

export function resolvePermissionShortcut<K extends Shortcut>(shortcut: K, inputs: Inputs<K>) {
  const signals: Partial<Record<Signal, boolean>> = {
    ...inputs,
    topologyOnly: inputs.guardFabricForcesApproval && !inputs.guardFabricAskRuleOnly,
    guardFabricAskRule: inputs.guardFabricForcesApproval && inputs.guardFabricAskRuleOnly,
    guardProtectedRead: inputs.guardFabricForcesApproval && inputs.protectedConnectorRead,
  };
  const gates: Record<string, boolean> = {};
  const blocking: string[] = [];
  for (const key of blockers[shortcut]) {
    const name = (shortcut === 'readOnlyProbe' || shortcut === 'topologyProbe') && key === 'actionForcesConfirmation'
      ? 'protectedWriteForcesConfirmation' : key;
    gates[name] = Boolean(signals[key]);
    if (gates[name]) blocking.push(name);
  }
  return { blocked: blocking.length > 0, blocking, gates };
}
