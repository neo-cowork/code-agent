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
  demoSend: 'Only delivered for forced, outside-turn browser_action.demo_send approvals. The command probe must drop it.',
  calendarApprovalSnapshotFields: 'reaches WritebackFields.tsx via rawArgs for editable calendar tools',
  calendarApprovalOriginal: 'reaches WritebackFields.tsx and PermissionCard.tsx via rawArgs for calendar_update_event',
  commandGrantTarget: 'read directly from sourceRequest.details.commandGrantTarget in PermissionCard.tsx',
  grantEligible: 'host-only auto-approval eligibility flag; not rendered on the approval card',
  filePath: 'local details.filePath is populated from request.details.path; contract filePath is not copied',
  pathDisplays: 'delivered as imagePathDisplays after each entry is checked against its details.paths entry; a bare value is rejected',
  oldContent: 'ACP file-write duplicate of preview.before, which RequestDetails renders as the diff; no direct consumer',
  newContent: 'ACP file-write duplicate of preview.after, which RequestDetails renders as the diff; no direct consumer',
  // ponytail: the rows below park known card gaps: the host sends these keys and no renderer code reads them.
  // Upgrade path: map the key in normalizePermissionRequest and render it, then delete its row; the
  // stale-exemption assertion fails until the row is gone.
  replyDestination: 'suspected silent drop (reply_to_event card): no renderer consumer; the card never names the target chat',
  replyText: 'suspected silent drop (reply_to_event card): no renderer consumer; the card never shows the reply body',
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

  const request = sourceFile.statements.filter(ts.isInterfaceDeclaration)
    .find((node) => node.name.text === 'PermissionRequest');
  const details = request?.members.filter(ts.isPropertySignature)
    .find((member) => ts.isIdentifier(member.name) && member.name.text === 'details');
  if (!details?.type || !ts.isTypeLiteralNode(details.type)) {
    throw new Error(`Failed to locate PermissionRequest['details'] in ${CONTRACT_FILE}`);
  }

  const keys = details.type.members.filter(ts.isPropertySignature).map(({ name }) =>
    ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : name.getText(sourceFile)
  );
  if (keys.length === 0) {
    throw new Error(`Failed to locate PermissionRequest['details'] keys in ${CONTRACT_FILE}`);
  }
  return keys;
}

describe('PermissionCard details whitelist drift gate', () => {
  it('preserves the complete demo preview only on a forced outside-turn send', () => {
    const demoSend = {
      host: 'finance.example', step: 'Send report', preview: 'to=finance',
      attachments: [{ name: 'report.csv', size: 300, rows: 12 }],
      prior: 'unknown' as const,
    };
    const request: ContractPermissionRequest = {
      id: 'demo-send', tool: 'browser_action.demo_send', type: 'network', timestamp: 1,
      outsideAgentTurn: true, forceConfirm: true, details: { demoSend },
    };
    expect(normalizePermissionRequest(request).details.demoSend).toEqual(demoSend);
    expect(normalizePermissionRequest({ ...request, tool: 'browser_action.upload_file' }).details.demoSend).toBeUndefined();
    expect(normalizePermissionRequest({ ...request, outsideAgentTurn: undefined }).details.demoSend).toBeUndefined();
    expect(normalizePermissionRequest({ ...request, forceConfirm: false }).details.demoSend).toBeUndefined();
  });

  it('delivers every contract PermissionRequest.details key or lists an explicit exemption', () => {
    const contractKeys = readContractDetailKeys();
    const nonEditableTool = 'bash';
    expect(isEditableTool(nonEditableTool)).toBe(false);

    for (const [key, reason] of Object.entries(EXEMPT_CONTRACT_DETAIL_KEYS)) {
      expect(reason.trim().length, `exemption reason for "${key}" must be non-empty`).toBeGreaterThan(0);
    }

    const sentinelByKey = new Map<string, string>();
    for (const key of contractKeys) {
      const sentinel = `__drift_sentinel_${key}__`;
      sentinelByKey.set(key, sentinel);
    }

    const contractRequest: ContractPermissionRequest = {
      id: 'drift-gate-req-1',
      tool: nonEditableTool,
      type: 'command',
      details: Object.fromEntries(sentinelByKey) as ContractPermissionRequest['details'],
      timestamp: 1,
    };

    const normalized = normalizePermissionRequest(contractRequest);
    expect(normalized.rawArgs).toBeUndefined();

    const deliveredValues = new Set<unknown>(Object.values(normalized.details));

    const missingKeys: string[] = [];
    for (const key of contractKeys) {
      const sentinel = sentinelByKey.get(key);
      if (!deliveredValues.has(sentinel) && !Object.hasOwn(EXEMPT_CONTRACT_DETAIL_KEYS, key)) {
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
