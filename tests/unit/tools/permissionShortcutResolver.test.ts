import { describe, expect, it } from 'vitest';
import { resolvePermissionShortcut } from '../../../src/host/tools/permissionShortcutResolver';

type Shortcut = Parameters<typeof resolvePermissionShortcut>[0];
type Inputs = Parameters<typeof resolvePermissionShortcut>[1];

// Frozen from bc129e8731. Include the enclosing command guard on its allow paths.
// Probe rows describe the exact logged gates, independently of routing.
const frozen = {
  nlPreapproved: [
    'nlForcesAsk', 'boundaryViolation', 'guardFabricForcesApproval', 'actionForcesConfirmation',
    'peerOriginForcesConfirmation', 'launderRetryForcesAsk', 'commandAnalysisFailedReason',
    'shellDesktopAutomation', 'consequenceForcesClassification', 'argumentForcesClassification',
    'cuaAppGrantForcesClassification', 'forcePermissionHandler', 'unresolvedWriteTargetForcesAsk',
    'policyForcesConfirmation', 'readOnlyForcesConfirmation', 'parkedWriteReissue',
  ],
  preApproved: [
    'scheduleWriteGrantRequired', 'nlForcesAsk', 'boundaryViolation', 'guardFabricForcesApproval',
    'actionForcesConfirmation', 'peerOriginForcesConfirmation', 'launderRetryForcesAsk',
    'commandAnalysisFailedReason', 'shellDesktopAutomation', 'consequenceForcesClassification',
    'argumentForcesClassification', 'cuaAppGrantForcesClassification', 'forcePermissionHandler',
    'unresolvedWriteTargetForcesAsk',
    'policyForcesConfirmation', 'readOnlyForcesConfirmation', 'parkedWriteReissue',
  ],
  topologyAsk: [
    'topologyOnly',
  ],
  topologyProbe: [
    'forcePermissionHandler', 'nlExecPolicyPrompt', 'nlForcesAsk', 'readArgumentForcesClassification',
    'actionForcesConfirmation', 'policyForcesConfirmation', 'readOnlyForcesConfirmation',
    'boundaryViolation', 'unresolvedWriteTargetForcesAsk', 'writeWithoutWorkspaceAuthority',
    'scheduleWriteGrantRequired', 'consequenceForcesClassification', 'peerOriginForcesConfirmation',
    'launderRetryForcesAsk', 'shellDesktopAutomation', 'guardFabricAskRule', 'unattendedSession',
  ],
  command: [
    'shellDesktopAutomation', 'guardFabricForcesApproval', 'peerOriginForcesConfirmation',
    'launderRetryForcesAsk', 'nlExecPolicyPrompt',
  ],
  execPolicy: [
    'shellDesktopAutomation', 'guardFabricForcesApproval', 'peerOriginForcesConfirmation',
    'launderRetryForcesAsk', 'nlExecPolicyPrompt', 'commandAnalysisFailedReason', 'forcePermissionHandler',
    'bashArgumentForcesClassification', 'actionForcesConfirmation',
    'policyForcesConfirmation', 'readOnlyForcesConfirmation',
    'boundaryViolation', 'unresolvedWriteTargetForcesAsk', 'writeWithoutWorkspaceAuthority',
    'scheduleWriteGrantRequired', 'consequenceForcesClassification', 'nlForcesAsk',
  ],
  knownSafe: [
    'shellDesktopAutomation', 'guardFabricForcesApproval', 'peerOriginForcesConfirmation',
    'launderRetryForcesAsk', 'nlExecPolicyPrompt', 'commandAnalysisFailedReason', 'forcePermissionHandler',
    'bashArgumentForcesClassification', 'actionForcesConfirmation',
    'policyForcesConfirmation', 'readOnlyForcesConfirmation',
    'boundaryViolation', 'unresolvedWriteTargetForcesAsk', 'writeWithoutWorkspaceAuthority',
    'scheduleWriteGrantRequired', 'consequenceForcesClassification', 'nlForcesAsk',
  ],
  rmVerify: [
    'shellDesktopAutomation', 'guardFabricForcesApproval', 'peerOriginForcesConfirmation',
    'launderRetryForcesAsk', 'nlExecPolicyPrompt', 'forcePermissionHandler',
    'readArgumentForcesClassification', 'actionForcesConfirmation', 'policyForcesConfirmation',
    'readOnlyForcesConfirmation', 'boundaryViolation', 'unresolvedWriteTargetForcesAsk',
    'writeWithoutWorkspaceAuthority', 'scheduleWriteGrantRequired', 'consequenceForcesClassification',
  ],
  readOnlyProbe: [
    'forcePermissionHandler', 'nlExecPolicyPrompt', 'nlForcesAsk', 'readArgumentForcesClassification',
    'actionForcesConfirmation', 'policyForcesConfirmation', 'readOnlyForcesConfirmation',
    'boundaryViolation', 'unresolvedWriteTargetForcesAsk', 'writeWithoutWorkspaceAuthority',
    'scheduleWriteGrantRequired', 'consequenceForcesClassification', 'peerOriginForcesConfirmation',
    'launderRetryForcesAsk', 'shellDesktopAutomation', 'guardFabricAskRule',
  ],
  lenient: [
    'shellDesktopAutomation', 'guardFabricForcesApproval', 'peerOriginForcesConfirmation',
    'launderRetryForcesAsk', 'nlExecPolicyPrompt', 'commandAnalysisFailedReason', 'forcePermissionHandler',
    'argumentForcesClassification', 'actionForcesConfirmation',
    'policyForcesConfirmation', 'readOnlyForcesConfirmation',
    'boundaryViolation', 'unresolvedWriteTargetForcesAsk', 'writeWithoutWorkspaceAuthority',
    'scheduleWriteGrantRequired', 'consequenceForcesClassification', 'nlForcesAsk',
  ],
  roleOwnMemory: [
    'scheduleWriteGrantRequired', 'nlForcesAsk', 'guardFabricForcesApproval', 'actionForcesConfirmation',
    'peerOriginForcesConfirmation', 'launderRetryForcesAsk', 'commandAnalysisFailedReason',
    'shellDesktopAutomation', 'consequenceForcesClassification', 'argumentForcesClassification',
    'cuaAppGrantForcesClassification', 'forcePermissionHandler', 'unresolvedWriteTargetForcesAsk',
    'policyForcesConfirmation', 'readOnlyForcesConfirmation',
  ],
  approvalTrigger: [
    'requiresPermission', 'fullAccessReason', 'scheduleWriteGrantRequired',
    'readArgumentForcesClassification', 'cuaAppGrantForcesClassification', 'peerOriginForcesConfirmation',
    'launderRetryForcesAsk', 'nlForcesAsk', 'guardFabricAskRule', 'guardProtectedRead', 'parkedWriteReissue',
  ],
  approvalEntry: [
    'scheduleWriteGrantRequired', 'commandAnalysisFailedReason', 'forcePermissionHandler',
    'writeWithoutWorkspaceAuthority', 'guardFabricForcesApproval', 'actionForcesConfirmation',
    'policyForcesConfirmation', 'unresolvedWriteTargetForcesAsk', 'boundaryViolation',
    'readOnlyForcesConfirmation', 'shellDesktopAutomation', 'consequenceForcesClassification',
    'argumentForcesClassification', 'peerOriginForcesConfirmation', 'launderRetryForcesAsk', 'nlForcesAsk',
    'noShortcut', 'parkedWriteReissue',
  ],
  classifier: [
    'scheduleWriteGrantRequired', 'forcePermissionHandler', 'actionForcesConfirmation',
    'guardFabricForcesApproval', 'computerApp', 'nlForcesAsk', 'parkedWriteReissue',
  ],
  parked: [
    'commandAnalysisFailedReason', 'classifierFailedReason', 'guardFabricForcesApproval',
    'actionForcesConfirmation', 'policyForcesConfirmation', 'unresolvedWriteTargetForcesAsk',
    'boundaryViolation', 'readOnlyForcesConfirmation', 'peerOriginForcesConfirmation',
    'launderRetryForcesAsk', 'nlForcesAsk', 'cuaSensitiveStep', 'deterministicAskReason',
    'forcePermissionHandler', 'scheduleWriteGrantRequired', 'shouldForceConfirm', 'parkedWriteReissue',
  ],
  preAsk: [
    'commandAnalysisFailedReason', 'classifierFailedReason', 'guardFabricForcesApproval',
    'actionForcesConfirmation', 'policyForcesConfirmation', 'unresolvedWriteTargetForcesAsk',
    'boundaryViolation', 'readOnlyForcesConfirmation', 'peerOriginForcesConfirmation',
    'launderRetryForcesAsk', 'nlForcesAsk', 'cuaSensitiveStep', 'deterministicAskReason',
    'forcePermissionHandler', 'scheduleWriteGrantRequired', 'shouldForceConfirm',
    'boundaryAskForcesConfirmation', 'parkedWriteReissue',
  ],
  forceConfirm: [
    'readOnlyForcesConfirmation', 'guardFabricForcesApproval', 'boundaryAskForcesConfirmation',
    'actionForcesConfirmation', 'unresolvedWriteTargetForcesAsk', 'subagentForcesConfirmation',
    'nlForcesAsk',
    'policyForcesConfirmation', 'parkedWriteReissue',
  ],
  boundaryOnly: [
    'nlForcesAsk', 'subagentForcesConfirmation', 'readOnlyForcesConfirmation', 'guardFabricForcesApproval',
    'actionForcesConfirmation', 'unresolvedWriteTargetForcesAsk', 'peerOriginForcesConfirmation',
    'policyForcesConfirmation', 'parkedWriteReissue',
  ],
} satisfies Record<Shortcut, string[]>;

const baseline: Inputs = {
  writeWithoutWorkspaceAuthority: false,
  subagentForcesConfirmation: false,
  guardFabricForcesApproval: false,
  guardFabricAskRuleOnly: false,
  unresolvedWriteTargetForcesAsk: false,
  policyForcesConfirmation: false,
  actionForcesConfirmation: false,
  readOnlyForcesConfirmation: false,
  peerOriginForcesConfirmation: false,
  launderRetryForcesAsk: false,
  consequenceForcesClassification: false,
  bashArgumentForcesClassification: false,
  readArgumentForcesClassification: false,
  readOnlyLookupAsk: false,
  connectorTokenWriteForcesClassification: false,
  argumentForcesClassification: false,
  cuaAppGrantForcesClassification: false,
  nlForcesAsk: false,
  scheduleWriteGrantRequired: false,
  boundaryAskForcesConfirmation: false,
  shouldForceConfirm: false,
  boundaryViolation: false,
  commandAnalysisFailedReason: false,
  shellDesktopAutomation: false,
  forcePermissionHandler: false,
  nlExecPolicyPrompt: false,
  protectedConnectorRead: false,
  unattendedSession: false,
  requiresPermission: false,
  fullAccessReason: false,
  noShortcut: false,
  computerApp: false,
  classifierFailedReason: false,
  cuaSensitiveStep: false,
  deterministicAskReason: false,
};

const shortcuts = Object.keys(frozen) as Shortcut[];
// Discover new table keys without importing the table as the oracle.
const fields = new Set(Object.keys(baseline));
for (const shortcut of shortcuts) {
  for (const key of Object.keys(resolvePermissionShortcut(shortcut, baseline).gates)) {
    if (!['guardFabricAskRule', 'guardProtectedRead', 'topologyOnly', 'protectedWriteForcesConfirmation'].includes(key)) {
      fields.add(key);
    }
  }
}

describe.each(shortcuts)('%s', shortcut => {
  const expected: string[] = frozen[shortcut];
  const probe = shortcut === 'topologyProbe' || shortcut === 'readOnlyProbe';
  function verify(inputs: Inputs) {
    const signals: Record<string, boolean> = {
      ...inputs,
      topologyOnly: inputs.guardFabricForcesApproval && !inputs.guardFabricAskRuleOnly,
      guardFabricAskRule: inputs.guardFabricForcesApproval && inputs.guardFabricAskRuleOnly,
      guardProtectedRead: inputs.guardFabricForcesApproval && inputs.protectedConnectorRead,
    };
    const names = expected.filter(key => signals[key]).map(key =>
      probe && key === 'actionForcesConfirmation' ? 'protectedWriteForcesConfirmation' : key);
    const result = resolvePermissionShortcut(shortcut, inputs);
    expect(result.blocked).toBe(names.length > 0);
    expect(result.blocking.sort()).toEqual(names.sort());
  }

  it.each([...fields])('only %s', key => verify({ ...baseline, [key]: true }));
  it('all clear', () => verify(baseline));
  it('guard combined with user rule or protected read', () => {
    for (const guardFabricAskRuleOnly of [false, true]) {
      for (const protectedConnectorRead of [false, true]) {
        verify({ ...baseline, guardFabricForcesApproval: true, guardFabricAskRuleOnly, protectedConnectorRead });
      }
    }
  });
  if (probe) {
    it('preserves miss key names and priority', () => {
      expect(Object.keys(resolvePermissionShortcut(shortcut, baseline).gates)).toEqual(
        expected.map(key => key === 'actionForcesConfirmation' ? 'protectedWriteForcesConfirmation' : key),
      );
    });
  }
});
