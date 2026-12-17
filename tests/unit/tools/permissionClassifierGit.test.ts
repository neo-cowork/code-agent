import { describe, expect, it } from 'vitest';
import { getPermissionClassifier } from '../../../src/host/tools/permissionClassifier';

async function classify(command: string) {
  const result = await getPermissionClassifier().classify(
    'Bash', { command }, { workingDirectory: '/tmp', permissionLevel: 'execute' },
  );
  const { decision, reason, traceStep, trustBoundary } = result;
  console.log(JSON.stringify({ command, decision, reason, traceStep: traceStep ?? null, trustBoundary }));
  return result;
}

async function expectBoundary(command: string, rule: string) {
  expect(await classify(command)).toMatchObject({
    decision: 'ask', trustBoundary: true, traceStep: { rule, result: 'ask' },
  });
}

const keys = [
  'core.hooksPath', 'core.fsmonitor', 'core.pager', 'core.editor', 'core.askPass',
  'core.gitProxy', 'core.sshCommand', 'core.alternateRefsCommand', 'sequence.editor',
  'alias.review', 'alias.review.command', 'pager.log', 'filter.demo.clean', 'filter.demo.smudge',
  'filter.demo.process', 'filter.demo.required', 'diff.external', 'diff.demo.command', 'diff.demo.textconv',
  'include.path', 'includeIf.onbranch:main.path', 'credential.helper', 'credential.demo.helper',
  'hook.demo.command', 'hook.demo.event', 'hook.demo.enabled', 'init.templateDir',
  'gc.recentObjectsHook', 'uploadpack.packObjectsHook', 'interactive.diffFilter',
  'gpg.program', 'gpg.ssh.program', 'gpg.ssh.defaultKeyCommand', 'gpg.format',
  'merge.demo.driver', 'merge.demo.recursive', 'merge.default', 'merge.tool', 'merge.guitool',
  'diff.tool', 'diff.guitool', 'difftool.demo.cmd', 'difftool.demo.path', 'mergetool.demo.cmd',
  'mergetool.demo.path', 'guitool.demo.cmd', 'browser.demo.cmd', 'browser.demo.path',
  'help.browser', 'web.browser', 'instaweb.browser', 'instaweb.httpd', 'man.viewer',
  'man.demo.cmd', 'man.demo.path', 'imap.tunnel', 'remote.demo.uploadpack',
  'remote.demo.receivepack', 'remote.demo.vcs', 'remote.demo.url', 'remote.demo.pushurl',
  'submodule.demo.update', 'submodule.demo.url', 'sendemail.ccCmd', 'sendemail.toCmd',
  'sendemail.headerCmd', 'sendemail.smtpServer', 'sendemail.demo.ccCmd',
  'trailer.demo.command', 'trailer.demo.cmd', 'tar.demo.command', 'pull.twohead',
  'pull.octopus', 'branch.demo.mergeOptions',
];

describe('Git execution config', () => {
  it.each(keys)('guards writes and preserves reads of %s', async key => {
    expect((await classify(`git config --get ${key}`)).decision).toBe('approve');
    const existing = key.startsWith('credential.') || key === 'core.sshCommand';
    await expectBoundary(`git config ${key} fixture`, existing
      ? 'B1: git_remote_or_credential_write' : 'B1: git_execution_config');
  });

  it.each([
    'set --append --global core.editor fixture', '--fil config core.editor fixture',
    '--system --add Core.HOOKSPath fixture', '--global --replace-all alias.demo fixture',
    '--local --unset-all core.editor', '--worktree --unset core.pager',
    'set --file "my config" --comment "two words" --value old diff.a.b.command fixture',
    'set -ffile --type=path include.path fixture', 'unset --all --local core.editor',
    '--file=file --remove-section filter.demo', 'rename-section demo alias',
    '--rename-section old diff.demo', 'remove-section core', '-- core.editor --get',
    '--get- core.editor fixture', '--get-c core.editor fixture', '--g core.editor fixture',
    '--file --get-al core.editor fixture', 'set --comment --get-regex core.editor fixture',
    'core.editor --get-al', '-- core.editor --get-regex', '--add --get-al core.editor fixture',
    '--get-regex --replace-all core.editor fixture',
    'core.editor "--list"', '-f file -t path core.editor fixture',
  ])('guards config %s', async args => {
    await expectBoundary(`git config ${args}`, 'B1: git_execution_config');
  });
});

describe('Git forced branch deletion', () => {
  it.each([
    '-D', '--delete --force', '--force --delete', '-df', '-fd', '-qdfr', '-qD',
    '-d --force', '-f --delete', '--del --forc', '--force old-review -d', '-Df', '-d old-review -f',
  ])('guards branch %s', async flags => {
    await expectBoundary(`git branch ${flags} old-review`, 'B1: git_forced_branch_delete');
  });
});

it.each([
  'git branch', 'git branch -d already-merged', 'git branch --delete already-merged',
  'git branch --list -- -D', 'git branch --format -D', 'git branch -uDemo', 'git branch --format=-D', 'git branch -d --force --no-force merged',
  'git config --get core.editor', 'git config get --all core.editor', 'git config core.editor',
  'git config --get-regex core.editor fixture', 'git config --get-al core.editor fixture',
  'git config --get-all core.editor fixture', 'git config --global --get-r core.editor fixture',
  'git config --get-a core.editor fixture', 'git config --get-urlm core.editor fixture',
  'git config --get-colorb core.editor fixture',
  'git config --get-regexp core.editor fixture', 'git config --get-urlmatch core.editor fixture',
  'git config list --global', 'git config user.name core.editor',
])('keeps baseline approval for %s', async command => {
  const result = await classify(command);
  expect(result.decision).toBe('approve');
  expect(result.traceStep).toBeUndefined();
});

it('keeps the existing two-operand credential query boundary', async () => {
  await expectBoundary('git config --get-urlmatch credential.helper fixture', 'B1: git_remote_or_credential_write');
});

it('checks a scoped invocation and leaves stronger denials intact', async () => {
  await expectBoundary('git -C "scratch project" branch -D old-review', 'B1: git_forced_branch_delete');
  expect((await classify('git branch -D old-review && rm -rf /')).decision).toBe('deny');
});

it.each(['--show-scope', '--show-origin'])('preserves %s credential query decisions', async display => {
  const query = '--get-urlmatch credential.helper https://example.invalid';
  await expectBoundary(`git config ${query}`, 'B1: git_remote_or_credential_write');
  expect((await classify(`git config ${display} ${query}`)).decision).toBe('approve');
  expect((await classify(`git config --get-urlmatch ${display} credential.helper https://example.invalid`)).decision)
    .toBe('approve');
});

it.each(['--get-al', '--get-regex', '--get-urlm'])('keeps credential checks for %s', async option => {
  await expectBoundary(`git config ${option} credential.helper fixture`, 'B1: git_remote_or_credential_write');
  expect((await classify(`git config --show-origin ${option} credential.helper fixture`)).decision).toBe('approve');
});
