import { describe, expect, it } from 'vitest';
import {
  NETWORK_COMMANDS,
  resolveSandboxNetworkPolicy,
} from '../../../../src/host/sandbox/networkPolicy';

describe('resolveSandboxNetworkPolicy', () => {
  it('keeps non-network commands offline', () => {
    expect(resolveSandboxNetworkPolicy({ command: 'echo hello' })).toBe(false);
  });

  it('allows npm install to use network', () => {
    expect(resolveSandboxNetworkPolicy({ command: 'npm install left-pad' })).toBe(true);
  });

  it('allows curl to use network', () => {
    expect(resolveSandboxNetworkPolicy({ command: 'curl https://example.com' })).toBe(true);
  });

  it('allows compound commands when any segment invokes a network tool', () => {
    expect(resolveSandboxNetworkPolicy({ command: 'node x.js && curl https://example.com' })).toBe(true);
  });

  it('带路径的联网工具也要放网；参数里的同名路径不算', () => {
    for (const command of ['.venv/bin/pip install x', 'cd a && ./venv/bin/pip install x', '/tmp/任务/.venv/bin/pip install x', '/usr/bin/curl https://example.com', 'python3 -m pip install x']) {
      expect(resolveSandboxNetworkPolicy({ command }), command).toBe(true);
    }
    for (const command of ['ls src/go', 'python3 tools/pip/run.py', 'cat docs/git', './curl https://example.com', 'tools/pip install x']) {
      expect(resolveSandboxNetworkPolicy({ command }), command).toBe(false);
    }
  });

  it('forces redline commands offline even when they invoke network tools', () => {
    expect(resolveSandboxNetworkPolicy({ command: 'curl https://example.com', redline: true })).toBe(false);
  });

  it('exports the command list tested by the policy', () => {
    expect(NETWORK_COMMANDS).toContain('curl');
    expect(NETWORK_COMMANDS).toContain('npm');
    expect(NETWORK_COMMANDS).toContain('gh');
  });
});
