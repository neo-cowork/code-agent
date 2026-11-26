// ============================================================================
// PermissionCard details whitelist drift gate
// Catches any key added to shared contract PermissionRequest['details'] that
// normalizePermissionRequest silently drops without an explicit exemption.
// ============================================================================

import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { isEditableTool, type PermissionRequest as ContractPermissionRequest } from '../../../src/shared/contract';
import { normalizePermissionRequest } from '../../../src/renderer/components/PermissionDialog/normalizePermissionRequest';

const CONTRACT_FILE = path.resolve('src/shared/contract/permission.ts');

/**
 * Contract `PermissionRequest['details']` keys intentionally not copied into
 * `normalized.details` by `normalizePermissionRequest`.
 * Every entry must have a non-empty reason and is checked for staleness.
 */
const EXEMPT_CONTRACT_DETAIL_KEYS: Record<string, string> = {
  calendarApprovalSnapshotFields: 'reaches WritebackFields.tsx via rawArgs for editable calendar tools',
  commandGrantTarget: 'read directly from sourceRequest.details.commandGrantTarget in PermissionCard.tsx',
  grantEligible: 'host-only auto-approval eligibility flag; not rendered on the approval card',
  filePath: 'local details.filePath is populated from request.details.path; contract filePath is not copied',
  replyDestination: 'no renderer consumer yet (suspected silent drop; tracked outside this gate ticket)',
  replyText: 'no renderer consumer yet (suspected silent drop; tracked outside this gate ticket)',
  oldContent: 'declared in PermissionDialog/types.ts but no renderer consumer yet',
  newContent: 'declared in PermissionDialog/types.ts but no renderer consumer yet',
};

function readContractDetailKeys(): string[] {
  const sourceText = readFileSync(CONTRACT_FILE, 'utf8');
  const sourceFile = ts.createSourceFile(
    CONTRACT_FILE,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );

  let keys: string[] | null = null;
  function visit(node: ts.Node) {
    if (ts.isInterfaceDeclaration(node) && node.name.text === 'PermissionRequest') {
      for (const member of node.members) {
        if (
          ts.isPropertySignature(member)
          && ts.isIdentifier(member.name)
          && member.name.text === 'details'
          && member.type
          && ts.isTypeLiteralNode(member.type)
        ) {
          keys = member.type.members
            .filter(ts.isPropertySignature)
            .map((prop) => {
              if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) {
                return prop.name.text;
              }
              return prop.name.getText(sourceFile);
            });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);

  if (!keys || keys.length === 0) {
    throw new Error(`Failed to locate PermissionRequest['details'] keys in ${CONTRACT_FILE}`);
  }
  return keys;
}

describe('PermissionCard details whitelist drift gate', () => {
  it('delivers every contract PermissionRequest.details key or lists an explicit exemption', () => {
    const contractKeys = readContractDetailKeys();
    const nonEditableTool = 'bash';
    expect(isEditableTool(nonEditableTool)).toBe(false);

    for (const [key, reason] of Object.entries(EXEMPT_CONTRACT_DETAIL_KEYS)) {
      expect(reason.trim().length, `exemption reason for "${key}" must be non-empty`).toBeGreaterThan(0);
    }

    const sentinelByKey = new Map<string, string>();
    const fixtureDetails: Record<string, unknown> = {};
    for (const key of contractKeys) {
      const sentinel = `__drift_sentinel_${key}__`;
      sentinelByKey.set(key, sentinel);
      fixtureDetails[key] = sentinel;
    }

    const contractRequest: ContractPermissionRequest = {
      id: 'drift-gate-req-1',
      tool: nonEditableTool,
      type: 'command',
      details: fixtureDetails as ContractPermissionRequest['details'],
      timestamp: 1,
    };

    const normalized = normalizePermissionRequest(contractRequest);
    expect(normalized.rawArgs).toBeUndefined();

    const deliveredValues = new Set<unknown>(Object.values(normalized.details));

    const missingKeys: string[] = [];
    for (const key of contractKeys) {
      const sentinel = sentinelByKey.get(key);
      if (!deliveredValues.has(sentinel) && !(key in EXEMPT_CONTRACT_DETAIL_KEYS)) {
        missingKeys.push(key);
      }
    }
    expect(
      missingKeys,
      `Contract PermissionRequest.details keys silently dropped by normalizePermissionRequest: ${missingKeys.join(', ')}`
    ).toEqual([]);

    const contractKeySet = new Set(contractKeys);
    const staleRemoved = Object.keys(EXEMPT_CONTRACT_DETAIL_KEYS).filter((key) => !contractKeySet.has(key));
    expect(
      staleRemoved,
      `Stale exemptions for keys no longer in contract PermissionRequest.details: ${staleRemoved.join(', ')}`
    ).toEqual([]);

    const staleDelivered = Object.keys(EXEMPT_CONTRACT_DETAIL_KEYS).filter((key) =>
      deliveredValues.has(sentinelByKey.get(key))
    );
    expect(
      staleDelivered,
      `Stale exemptions for keys now delivered by normalizePermissionRequest: ${staleDelivered.join(', ')}`
    ).toEqual([]);
  });
});
