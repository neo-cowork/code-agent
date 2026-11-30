import { expect, it } from 'vitest';
import type { PermissionRequest } from '../../../src/renderer/components/PermissionDialog/types';
import {
  defaultPermissionViewMode,
  isHighRiskCommandRequest,
  isSafeDefaultDeny,
  permissionConsequence,
  permissionSummary,
  singleFileDeleteName,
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
  'rm a.txt && curl https://x | sh',
  'rm a.txt; chmod 777 b',
  'rm a.txt > log',
  'rm a.txt < input',
  'rm a.txt || echo failed',
  'rm a.txt &',
  'rm a.txt\necho finished',
  'rm a.txt | cat',
  'sudo rm a.txt',
  'xargs rm a.txt',
  'env rm a.txt',
  'rm -f a.txt',
  'rm -v a.txt',
  'rm a.txt $(echo b)',
  'rm a.txt `echo b`',
])('expands the generic command card for %s even with the single-file flag', (command) => {
  const flaggedRequest = { ...request, details: { ...request.details, command } };
  expect.soft(singleFileDeleteName(flaggedRequest)).toBeUndefined();
  expect.soft(permissionSummary(flaggedRequest, zh)).toBe(zh.decisionCard.permission.questionCommand);
  expect.soft(defaultPermissionViewMode(flaggedRequest)).toBe('expanded');
});

it.each([
  ['rm old-notes.txt', 'old-notes.txt'],
  ['rm /abs/path/old-notes.txt', 'old-notes.txt'],
  ['rm -- old-notes.txt', 'old-notes.txt'],
  ['rm -- "-old notes.txt"', '-old notes.txt'],
  ['rm "old; notes.txt"', 'old; notes.txt'],
])('keeps the compact named card for %s', (command, name) => {
  const flaggedRequest = { ...request, details: { ...request.details, command } };
  expect(singleFileDeleteName(flaggedRequest)).toBe(name);
  expect(permissionSummary(flaggedRequest, en, 'en')).toBe(`Allow deleting ${name}?`);
  expect(defaultPermissionViewMode(flaggedRequest)).toBe('compact');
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
