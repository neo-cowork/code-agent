import { expect, it } from 'vitest';
import type { PermissionRequest } from '../../../src/renderer/components/PermissionDialog/types';
import {
  defaultPermissionViewMode,
  isHighRiskCommandRequest,
  isSafeDefaultDeny,
  permissionConsequence,
  permissionSummary,
} from '../../../src/renderer/components/PermissionDialog/permissionPresentation';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const target = '/Users/example/outside/old-notes.txt';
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

it('keeps the single-file deletion card compact with default deny', () => {
  expect(isHighRiskCommandRequest(request)).toBe(false);
  expect(defaultPermissionViewMode(request)).toBe('compact');
  expect(isSafeDefaultDeny(request)).toBe(true);
});

it.each([
  ['zh', zh, '允许删除 old-notes.txt？', '将永久删除 old-notes.txt，不进回收站。'],
  ['en', en, 'Allow deleting old-notes.txt?', 'Permanently deletes old-notes.txt without using Trash.'],
] as const)('%s: names the file without its path or a count', (language, t, question, consequence) => {
  expect(permissionSummary(request, t, language)).toBe(question);
  for (const homeDir of [null, '/Users/example']) {
    expect(permissionConsequence(request, t, language, { homeDir })).toBe(consequence);
  }
});

it.each(['rm -rf dir', 'rm a.txt b.txt', 'rm *.txt'])('keeps the command question for %s', (command) => {
  expect(permissionSummary({ ...request, details: { ...request.details, command } }, zh))
    .toBe(zh.decisionCard.permission.questionCommand);
});
