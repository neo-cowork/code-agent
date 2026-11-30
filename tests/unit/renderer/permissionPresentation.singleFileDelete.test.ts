import { expect, it } from 'vitest';
import type { PermissionRequest } from '../../../src/renderer/components/PermissionDialog/types';
import {
  defaultPermissionViewMode,
  isHighRiskCommandRequest,
  isSafeDefaultDeny,
  permissionConsequence,
} from '../../../src/renderer/components/PermissionDialog/permissionPresentation';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

it('keeps the single-file deletion card compact with a named consequence and default deny', () => {
  const target = '/workspace/old-notes.txt';
  const request: PermissionRequest = {
    id: 'permission-test',
    sessionId: 'session-test',
    type: 'command',
    tool: 'Bash',
    details: {
      command: `rm "${target}"`,
      commandRiskLevel: 'medium',
      commandSecurityFlags: ['single_file_delete'],
      affectedPath: target,
      affectedFileCount: 1,
    },
  };
  expect(isHighRiskCommandRequest(request)).toBe(false);
  expect(defaultPermissionViewMode(request)).toBe('compact');
  expect(isSafeDefaultDeny(request)).toBe(true);
  expect(permissionConsequence(request, zh, 'zh')).toContain('old-notes.txt');
  expect(permissionConsequence(request, en, 'en')).toContain('old-notes.txt');
});

function commandRequest(command: string): PermissionRequest {
  return {
    id: 'permission-test',
    sessionId: 'session-test',
    type: 'command',
    tool: 'Bash',
    details: { command },
  };
}

it.each(['rm --help', 'rm --version', 'rm -h', 'rm', 'rm --'])(
  '%s names no file and keeps the safe approval default',
  (command) => {
    const request = commandRequest(command);
    const chinese = permissionConsequence(request, zh);
    const english = permissionConsequence(request, en, 'en');
    expect(chinese).toBe('这条命令没有指定要删除的文件，不会删除任何文件。');
    expect(english).toBe('This command names no file, so it deletes nothing.');
    expect(chinese).not.toMatch(/永久删除|不进回收站|目标/u);
    expect(english).not.toMatch(/Permanently deletes|Trash|the target/u);
    expect(isSafeDefaultDeny(request)).toBe(true);
  },
);

it.each([
  ['rm a.txt', 'a.txt'],
  ['rm -', '-'],
  ['rm -- --help', '--help'],
  ['unlink --help', '--help'],
  ['unlink -- --help', '--help'],
  ['unlink --', '--'],
])('%s still names the file it would delete', (command, target) => {
  const request = commandRequest(command);
  expect(permissionConsequence(request, zh)).toBe(`将永久删除 ${target}（约 1 个文件），不进回收站。`);
  expect(permissionConsequence(request, en, 'en')).toBe(`Permanently deletes ${target} (1 file) without using Trash.`);
});

it('uses the unnamed deletion warning when xargs supplies the operands', () => {
  const request = commandRequest("find . -name '*.log' | xargs rm");
  expect(permissionConsequence(request, zh)).toBe(zh.decisionCard.permission.consequenceDeleteUnnamed);
  expect(permissionConsequence(request, en, 'en')).toBe(en.decisionCard.permission.consequenceDeleteUnnamed);
});

it.each(['rm - --help', 'rm -rf - --help'])(
  'warns about multiple possible operands for %s',
  (command) => {
    const request = commandRequest(command);
    expect(permissionConsequence(request, zh)).toBe(zh.decisionCard.permission.consequenceDeleteUnnamed);
    expect(permissionConsequence(request, en, 'en')).toBe(en.decisionCard.permission.consequenceDeleteUnnamed);
  },
);
