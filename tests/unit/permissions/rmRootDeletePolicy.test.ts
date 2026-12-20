import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PolicyEngine, resetPolicyEngine, type PolicyRequest } from '../../../src/host/permissions/policyEngine';
import { getPermissionModeManager, resetPermissionModeManager } from '../../../src/host/permissions/modes';

const ROOT_DELETE_ROWS = [
  'rm -rf /',
  'rm -fr /',
  'rm -Rf /',
  'rm -R /',
  'rm -r -f /',
  'rm --recursive /',
  'rm --force /',
  'rm --recursive --force /',
  'rm -r --force /',
  'RM -RF /',
];

const LEGACY_ROOT_DELETE_ROWS = [
  'rm /',
  'rm -rf /',
  'rm -r -f /',
  'sudo rm -rf /',
  'env env env env env rm -rf /',
  'env --bogus rm -rf /',
];

function bashRequest(command: string): PolicyRequest {
  return {
    tool: 'Bash',
    level: 'execute',
    description: `run: ${command}`,
    command,
  };
}

describe('block-rm-rf-root rm flag spellings', () => {
  let engine: PolicyEngine;

  beforeEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
    engine = new PolicyEngine();
  });

  afterEach(() => {
    resetPolicyEngine();
    resetPermissionModeManager();
  });

  it.each(ROOT_DELETE_ROWS)('evaluate and matchHardDenyRule hard-deny %s', (command) => {
    const request = bashRequest(command);
    const result = engine.evaluate(request);

    expect(result.action).toBe('deny');
    expect(result.matchedRule?.id).toBe('block-rm-rf-root');
    expect(engine.matchHardDenyRule(request)?.id).toBe('block-rm-rf-root');
  });

  it.each(LEGACY_ROOT_DELETE_ROWS)('legacy root-delete regression %s stays denied', (command) => {
    const request = bashRequest(command);

    expect(engine.evaluate(request).action).toBe('deny');
    expect(engine.evaluate(request).matchedRule?.id).toBe('block-rm-rf-root');
    expect(engine.matchHardDenyRule(request)?.id).toBe('block-rm-rf-root');
  });

  it.each([
    'echo ok; rm -r --force /',
    'cd /tmp && sudo rm -rf /',
    '(rm -rf /) && df -h /',
    'echo ok; env env env env env rm -rf /',
  ])('compound command with rm root target %s stays denied', (command) => {
    const request = bashRequest(command);

    expect(engine.evaluate(request).action).toBe('deny');
    expect(engine.evaluate(request).matchedRule?.id).toBe('block-rm-rf-root');
    expect(engine.matchHardDenyRule(request)?.id).toBe('block-rm-rf-root');
  });

  it.each([
    'rm -rf ./build && df -h /',
    '(rm -rf ./build) && df -h /',
    'env env env env env rm -rf ./build && df -h /',
    'echo rm -rf; rm -v /',
  ])('compound command without an rm root target %s is not hard-denied', (command) => {
    const request = bashRequest(command);

    expect(engine.matchHardDenyRule(request)).toBeNull();
    expect(engine.evaluate(request).matchedRule?.id).not.toBe('block-rm-rf-root');
  });

  it('wrapper-depth parse failure stays hard-denied in bypassPermissions mode', () => {
    expect(getPermissionModeManager().setMode('bypassPermissions', true)).toBe(true);
    const request = bashRequest('env env env env env rm -rf /');

    expect(engine.evaluate(request).action).toBe('deny');
    expect(engine.evaluate(request).matchedRule?.id).toBe('block-rm-rf-root');
    expect(engine.matchHardDenyRule(request)?.id).toBe('block-rm-rf-root');
  });

  it.each([
    `sh -c 'rm --no-preserve-root "$@"' rm -rf /`,
    `bash -c 'rm "$@"' x -rf /`,
    `sh -c 'rm "$1" "$2"' x -rf /`,
    `sh -c '"$0" "$@"' rm -rf /`,
    `sh -c 'env env env env env rm "$@"' rm -rf /`,
  ])('shell -c positional root delete %s stays denied in bypassPermissions mode', (command) => {
    expect(getPermissionModeManager().setMode('bypassPermissions', true)).toBe(true);
    const request = bashRequest(command);

    expect(engine.evaluate(request).action).toBe('deny');
    expect(engine.evaluate(request).matchedRule?.id).toBe('block-rm-rf-root');
    expect(engine.matchHardDenyRule(request)?.id).toBe('block-rm-rf-root');
  });

  it.each([
    `sh -c 'echo "$@"' x -rf /`,
    `sh -c 'echo hi' x rm -rf /`,
  ])('shell -c positional words without an rm execution %s are not hard-denied', (command) => {
    const request = bashRequest(command);

    expect(engine.matchHardDenyRule(request)).toBeNull();
    expect(engine.evaluate(request).matchedRule?.id).not.toBe('block-rm-rf-root');
  });

  it.each([
    'rm -rf /tmp/x',
    'rm --recursive /tmp/x',
    'rm --force /tmp/x',
  ])('%s is not hard-denied by the root rule', (command) => {
    const request = bashRequest(command);

    expect(engine.matchHardDenyRule(request)).toBeNull();
    expect(engine.evaluate(request).matchedRule?.id).not.toBe('block-rm-rf-root');
  });

  it('rm file.txt is not flagged by the root rule', () => {
    const request = bashRequest('rm file.txt');

    expect(engine.matchHardDenyRule(request)).toBeNull();
    expect(engine.evaluate(request).matchedRule?.id).not.toBe('block-rm-rf-root');
  });
});
