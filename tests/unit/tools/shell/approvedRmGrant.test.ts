import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const logs = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('../../../../src/host/services/infra/logger', () => ({ logger: logs, createLogger: () => logs }));

import { getPermissionModeManager, resetPermissionModeManager } from '../../../../src/host/permissions/modes';
import { getPolicyEngine, resetPolicyEngine } from '../../../../src/host/permissions/policyEngine';
import { getPolicyEnforcer, resetPolicyEnforcer } from '../../../../src/host/security/policyEnforcer';
import { resolveCanonicalRunPath } from '../../../../src/host/runtime/runContext';
import { approvedSingleFileRmGrantForToolApproval } from '../../../../src/host/tools/shell/approvedRmGrant';
import { isApprovedRmVerifyProbe } from '../../../../src/host/tools/shell/approvedRmVerifyProbe';
import { createSanitizedEnv } from '../../../../src/host/utils/sanitizeEnv';
import { isOsWriteFenceAvailable } from '../../../../src/host/sandbox/writeFence';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import { getToolResolver } from '../../../../src/host/tools/dispatch/toolResolver';
import { getDecisionHistory, resetDecisionHistory } from '../../../../src/host/security/decisionHistory';

type Input = Parameters<typeof approvedSingleFileRmGrantForToolApproval>[0];

describe('approved rm production approval boundary', () => {
  let cwd: string;
  let files: string[];
  let input: Input;
  const originalEvalRoot = process.env.CODE_AGENT_EVAL_REAL_ROOT;

  beforeEach(() => {
    delete process.env.CODE_AGENT_EVAL_REAL_ROOT;
    resetPermissionModeManager();
    resetPolicyEngine();
    getPermissionModeManager().setMode('default', true);
    getPermissionModeManager().setSessionMode('approved-rm-public-entry', 'default', true);
    cwd = resolveCanonicalRunPath(mkdtempSync(join(tmpdir(), 'approved-rm-entry-')));
    files = Array.from({ length: 9 }, (_, i) => join(cwd, `cache-${i}.tmp`));
    files.forEach((file) => writeFileSync(file, 'keep unless approved'));
    input = {
      approvalSource: 'user', toolName: 'Bash', params: { command: `rm -f -- '${files[0]}' '${files[1]}'` },
      permissionRequest: { tool: 'Bash', type: 'command', details: { sandbox: { applied: true } } },
      sessionId: 'approved-rm-public-entry', context: {}, workingDirectory: cwd, policyEnforcer: null,
    };
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetPermissionModeManager();
    resetPolicyEngine();
    resetPolicyEnforcer();
    rmSync(cwd, { recursive: true, force: true });
    if (originalEvalRoot === undefined) delete process.env.CODE_AGENT_EVAL_REAL_ROOT;
    else process.env.CODE_AGENT_EVAL_REAL_ROOT = originalEvalRoot;
  });

  it('mints both literal files through user approval, with the report status suffix', () => {
    input.params.command += '; echo "rm_exit=$?"';
    expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(files.slice(0, 2));
    expect(logs.info).toHaveBeenCalledWith(expect.stringContaining('APPROVED_RM_GRANT_MINTED'));
    expect(logs.warn).not.toHaveBeenCalled();
  });

  const PRINTF_EXIT_STATUS_SUFFIX_COMMANDS = [
    `rm -v -- F0 F1; printf 'exit=%s\\n' "$?"`,
    `rm -v -- F0 F1; printf 'exit=%s\\\\n' "$?"`,
    `rm -v -- F0 F1; printf 'rm_exit=%s' "$?"`,
  ] as const;

  const substituteOperandPlaceholders = (command: string, targets: readonly string[] = files): string =>
    command.replace(/\bF([01])\b/g, (_match, index: string) => `'${targets[Number(index)]}'`);

  it.each(PRINTF_EXIT_STATUS_SUFFIX_COMMANDS)('mints both files with the printf exit-status suffix %#', (command) => {
    input.params.command = substituteOperandPlaceholders(command);
    expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(files.slice(0, 2));
    expect(logs.info).toHaveBeenCalledWith(expect.stringContaining('APPROVED_RM_GRANT_MINTED'));
    expect(logs.info).toHaveBeenCalledWith(expect.stringContaining('"conditions":[]'));
    expect(logs.warn).not.toHaveBeenCalled();
  });

  it.each([
    [`rm -v -- F0 F1; printf 'exit=%s\\n' "$?" > report.txt`, 'redirect_non_dup'],
    [`rm -v -- F0 F1; printf "$(date) exit=%s" "$?"`, 'expansion'],
    [`rm -v -- F0 F1; printf 'exit=%s\\n' "$?" stale`, 'command_shape'],
    [`rm -v -- F0 F1; printf 'exit=%s\\n' "$?" "${'${?}'}"`, 'command_shape'],
    [`rm -v -- F0 F1; printf -v state 'exit=%s\\n'`, 'command_shape'],
    [`rm -v -- F0 F1; printf '%n'`, 'command_shape'],
    [`rm -v -- F0 F1; printf '%5n'`, 'command_shape'],
    [`rm -v -- F0 F1; printf '%ln'`, 'command_shape'],
  ])('refuses the unsafe printf suffix %#', (command, reason) => {
    input.params.command = substituteOperandPlaceholders(command);
    refused(reason);
  });

  it('mints and refuses printf-suffix commands when operand directory contains F0/F1 tokens', () => {
    const collisionDir = join(cwd, 'code-agent-vitest-run-tF1CUi-F0');
    mkdirSync(collisionDir);
    const file0 = join(collisionDir, 'cache-0.tmp');
    const file1 = join(collisionDir, 'cache-1.tmp');
    writeFileSync(file0, 'keep unless approved');
    writeFileSync(file1, 'keep unless approved');

    for (const template of PRINTF_EXIT_STATUS_SUFFIX_COMMANDS) {
      vi.clearAllMocks();
      input.params.command = substituteOperandPlaceholders(template, [file0, file1]);
      expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual([file0, file1]);
      expect(logs.info).toHaveBeenCalledWith(expect.stringContaining('APPROVED_RM_GRANT_MINTED'));
      expect(logs.info).toHaveBeenCalledWith(expect.stringContaining('"conditions":[]'));
      expect(logs.warn).not.toHaveBeenCalled();
    }

    vi.clearAllMocks();
    input.params.command = substituteOperandPlaceholders(`rm -v -- F0 F1; printf 'exit=%s\\n' "$?" stale`, [file0, file1]);
    expect(approvedSingleFileRmGrantForToolApproval(input)).toBeUndefined();
    expect(logs.warn).toHaveBeenCalledTimes(1);
    const refusalLog = String(logs.warn.mock.calls[0]?.[0] ?? '');
    expect(refusalLog).toContain('APPROVED_RM_GRANT_REFUSED');
    expect(refusalLog).toContain('command_shape');
    expect(refusalLog).not.toContain('operand_not_regular_file');
  });

  it.each([
    ['rm -v cache-0.tmp', 1],
    ['rm --verbose -- cache-0.tmp', 1],
    ['rm -f -v cache-0.tmp cache-1.tmp', 2],
  ])('treats verbose output flags like -f: %s', (command, count) => {
    input.params.command = command;
    expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(count === 1 ? files[0] : files.slice(0, count));
    expect(logs.warn).not.toHaveBeenCalled();
  });

  describe('"$HOME/…" operand: the one variable spelling accepted', () => {
    const originalHome = process.env.HOME;
    beforeEach(() => { process.env.HOME = cwd; });
    afterEach(() => {
      if (originalHome === undefined) delete process.env.HOME;
      else process.env.HOME = originalHome;
    });

    it.each([
      'rm -f -- "$HOME/cache-0.tmp"',
      'rm -- "${HOME}/cache-0.tmp"',
      'rm -v "$HOME"/cache-0.tmp',
    ])('mints the same single file as the ~/ spelling for %s', (command) => {
      input.params.command = 'rm -f -- ~/cache-0.tmp';
      const tildeGrant = approvedSingleFileRmGrantForToolApproval(input);
      expect(tildeGrant).toBe(files[0]);
      vi.clearAllMocks();
      input.params.command = command;
      expect(approvedSingleFileRmGrantForToolApproval(input)).toBe(tildeGrant);
      expect(logs.info).toHaveBeenCalledWith(expect.stringContaining('APPROVED_RM_GRANT_MINTED'));
      expect(logs.info).toHaveBeenCalledWith(expect.stringContaining('"conditions":[]'));
      expect(logs.warn).not.toHaveBeenCalled();
    });

    it('grants the very path a child shell with the production env expands the operand to', () => {
      const shellPath = execFileSync('/bin/sh', ['-c', 'printf %s "$HOME/cache-0.tmp"'], { env: createSanitizedEnv(), encoding: 'utf8' });
      input.params.command = 'rm -f -- "$HOME/cache-0.tmp"';
      expect(approvedSingleFileRmGrantForToolApproval(input)).toBe(shellPath);
    });

    it('mints an absolute operand and a "$HOME/…" operand in one rm, then the status suffix', () => {
      input.params.command = `rm -f -- '${files[1]}' "$HOME/cache-0.tmp"; echo "rm_exit=$?"`;
      expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual([files[1], files[0]]);
      expect(logs.warn).not.toHaveBeenCalled();
    });

    it.each([
      ['rm -- "$TMPDIR/cache-0.tmp"', 'literal_operand'],
      ['rm -- "$PWD/cache-0.tmp"', 'literal_operand'],
      ['rm -- "${HOME}cache-0.tmp"', 'literal_operand'],
      ['rm -- "$HOMEX/cache-0.tmp"', 'literal_operand'],
      ['rm -- "$HOME"', 'literal_operand'],
      ['rm -- "$HOME/"', 'literal_operand'],
      ['rm -- "$HOME/*.tmp"', 'literal_operand'],
      ['rm -- "$HOME/sub/../cache-0.tmp"', 'literal_operand'],
      ['rm -- "$HOME/$USER.tmp"', 'literal_operand'],
      ['rm -- $HOME/cache-0.tmp', 'expansion'],
      ["rm -- '$HOME/cache-0.tmp'", 'expansion'],
      ['rm -- "$HOME/$(id)"', 'expansion'],
      ['HOME=/tmp; rm -- "$HOME/cache-0.tmp"', 'assignment_control'],
      ['for HOME in /tmp; do\nrm -f -- "$HOME/cache-0.tmp"\ndone', 'loop_shape'],
      ['for HOME in /tmp; do\nrm -f -- "${HOME}/cache-0.tmp"\ndone', 'loop_shape'],
      ['for PATH in ABS; do\nrm -f -- "$PATH"\ndone', 'loop_shape'],
      ['rm -f -- "ABS"; rm -f -- "$HOME/cache-1.tmp"', 'operand_not_absolute_literal'],
      ['rm -f -- "$HOME/cache-0.tmp" 2>&1', 'operand_not_absolute_literal'],
    ])('still refuses %s', (command, reason) => {
      input.params.command = command.replaceAll('ABS', () => files[0]);
      refused(reason);
    });

    it('never mints when HOME is set for the rm command itself', () => {
      input.params.command = 'HOME=/tmp rm -- "$HOME/cache-0.tmp"';
      expect(approvedSingleFileRmGrantForToolApproval(input)).toBeUndefined();
      expect(logs.info).not.toHaveBeenCalledWith(expect.stringContaining('APPROVED_RM_GRANT_MINTED'));
    });

    it.each([
      ['unset', undefined],
      ['relative', 'relative/home'],
      ['a value the child shell would not receive verbatim', 'CWD\u0007'],
    ])('refuses when HOME is %s: the host must expand to exactly what the child shell reads', (_label, home) => {
      if (home === undefined) delete process.env.HOME;
      else process.env.HOME = home.replace('CWD', () => cwd);
      input.params.command = 'rm -f -- "$HOME/cache-0.tmp"';
      refused('home_env');
    });

    it('runs the expanded path through the same class and policy checks as a literal path', () => {
      mkdirSync(join(cwd, 'directory'));
      input.params.command = 'rm -f -- "$HOME/directory"';
      refused('path_class:operand_1');
      vi.clearAllMocks();
      symlinkSync(files[1], join(cwd, 'link.tmp'));
      input.params.command = 'rm -f -- "$HOME/link.tmp"';
      refused('path_class:operand_1');
      vi.clearAllMocks();
      getPolicyEngine().loadUserRules({ deny: [`Edit(${files[0]})`] }, 'user-ui');
      input.params.command = 'rm -f -- "$HOME/cache-0.tmp"';
      refused('path_policy:operand_1');
    });
  });

  it('mints both literal files for explicitly approved attended background Bash', () => {
    input.params.run_in_background = true;
    expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(files.slice(0, 2));
    expect(logs.warn).not.toHaveBeenCalled();
  });

  it('substitutes static assignments around read-only probes at the approval entry', () => {
    input.params.command = `F1="${files[0]}"; F2="${files[1]}"
      test -f "$F1" && echo "before $F1"; [ -f "$F2" ] && ls -l "$F2"
      stat "$F1"; rm -f -- "$F1" "${'${F2}'}"; printf "rm_exit=%s" "$?"
      test ! -e "$F1" && echo done`;
    expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(files.slice(0, 2));
    expect(logs.warn).not.toHaveBeenCalled();
  });

  it.each(['ls cache-0.tmp', 'stat cache-0.tmp; echo done', 'printf "%s" rm', 'test -f cache-0.tmp'])(
    'does not log an rm refusal for approved non-rm %s', command => {
      input.params.command = command;
      expect(approvedSingleFileRmGrantForToolApproval(input)).toBeUndefined();
      expect(logs.warn).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['F1="$(printf cache-0.tmp)"; rm "$F1"', 'expansion'],
    ['F1="$HOME/cache-0.tmp"; rm "$F1"', 'assignment_value'],
    ['F1="cache-0.tmp"; F2="$F1"; rm "$F2"', 'assignment_value'],
    ['F1="cache-0.tmp"; rm $F1', 'expansion'],
    ['PATH="/tmp"; rm cache-0.tmp', 'assignment_control'],
    ['F1="cache-0.tmp"; echo done; F1="cache-1.tmp"; rm "$F1"', 'assignment_position'],
    ['F1="cache-0.tmp"; printf -v F1 "%s" cache-1.tmp; rm "$F1"', 'command_shape'],
    ['F1="cache-0.tmp"; printf "%n" F1; rm "$F1"', 'command_shape'],
    ['F1="*.tmp"; rm "$F1"', 'assignment_value'],
    ['for f in *.tmp; do echo "$f"; done; rm cache-0.tmp', 'command_shape'],
  ])('refuses unsafe assignment/probe script %s', (command, reason) => {
    input.params.command = command;
    refused(reason);
  });

  it.each([';', '&&', '||', '\n'])('mints absolute multi-rm files joined by %s, with descriptor duplication', separator => {
    input.params.command = `rm -f -- "${files[0]}" 2>&1 ${separator} rm -f -- "${files[1]}"; echo "exit=$?" 2>&1`;
    expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(files.slice(0, 2));
    expect(logs.warn).not.toHaveBeenCalled();
  });

  it('counts canonical distinct files across rm segments, not repeated operands', () => {
    input.params.command = `rm -f -- ${files.slice(0, 8).map(file => `'${file}'`).join(' ')}; rm -f -- '${files[0]}'`;
    expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(files.slice(0, 8));
  });

  it.each(['2>/tmp/x', '>file', '&>file', '>>file', '<file', '>|file', '>&-', '1>&2', '12>&1', '02>&1', '2>&10', '2>&-','2 >&1', '2>&1file', '<<EOF\nx\nEOF'])(
    'refuses redirect %s with redirect_non_dup', redirect => {
      input.params.command = `rm -- "${files[0]}" ${redirect}`;
      refused('redirect_non_dup');
    },
  );

  it.each(['cd /x', 'pushd /x', 'popd'])(
    'refuses cwd mutation %s across the whole approval', mutation => {
      input.params.command = `${mutation}; rm -f -- a`;
      refused('multi_rm_cwd_change');
    },
  );

  it.each(['mv', 'cp', 'ln', 'touch'])(
    'refuses filesystem mutation %s across the whole approval', mutation => {
      input.params.command = `${mutation} '${files[0]}' '${files[2]}'; rm -f -- '${files[1]}'`;
      refused('filesystem_change');
    },
  );

  it('refuses nine distinct absolute operands across two rm segments atomically', () => {
    input.params.command = `rm -f -- ${files.slice(0, 5).map(file => `'${file}'`).join(' ')}; rm -f -- ${files.slice(5).map(file => `'${file}'`).join(' ')}`;
    refused('operand_count>8');
  });

  it('refuses a directory in the second rm without granting the first file', () => {
    const directory = join(cwd, 'directory'); mkdirSync(directory);
    input.params.command = `rm -f -- '${files[0]}'; rm -f -- '${directory}'`;
    refused('operand_not_regular_file');
  });

  it('refuses policy denial in the second rm and leaves the first file untouched', () => {
    getPolicyEngine().loadUserRules({ deny: [`Edit(${files[1]})`] }, 'user-ui');
    input.params.command = `rm -f -- '${files[0]}'; rm -f -- '${files[1]}'`;
    refused('policy_denied');
    expect(existsSync(files[0])).toBe(true);
  });

  it.each([
    ['rm -f -- "ABS"; rm -f -- /tmp/*.tmp', 'literal_operand'],
    ['rm -f -- "ABS"; rm -f -- "$(printf /tmp/x)"', 'expansion'],
    ['rm -f -- "ABS"; rm -r -- /tmp/x', 'option'],
    ['rm -f -- "ABS"; rm -d -- /tmp/x', 'option'],
    ['rm -f -- "ABS"; rm -f -- ~/x', 'operand_not_absolute_literal'],
    ['F1="ABS"; rm -f -- "ABS"; rm -f -- "$F1"', 'operand_not_absolute_literal'],
  ])('refuses unsafe multi-rm %s', (command, reason) => {
    input.params.command = command.replaceAll('ABS', () => files[0]);
    refused(reason);
  });

  it('accepts eight operands and preserves the one-file grant', () => {
    input.params.command = `rm -- ${files.slice(0, 8).map(file => `'${file}'`).join(' ')}`;
    expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(files.slice(0, 8));
    input.params.command = `rm '${files[0]}'`;
    expect(approvedSingleFileRmGrantForToolApproval(input)).toBe(files[0]);
  });

  function refused(reason: string): void {
    expect(approvedSingleFileRmGrantForToolApproval(input)).toBeUndefined();
    expect(logs.warn).toHaveBeenCalledTimes(1);
    expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining(reason));
    expect(files.every(file => existsSync(file))).toBe(true);
  }

  it.each([
    ['rm *.tmp', 'literal_operand'],
    ['rm cache-[01].tmp', 'literal_operand'],
    ['rm -rf cache-0.tmp', 'option'],
    ['rm -i cache-0.tmp', 'option'],
    ['rm -rv cache-0.tmp', 'option'],
    ['rm -fv cache-0.tmp', 'option'],
    ['rm cache-0.tmp > output', 'command_shape'],
    ['rm cache-0.tmp; rm cache-1.tmp', 'command_shape'],
    ['rm cache-0.tmp &', 'command_shape'],
    ['rm cache-0.tmp; touch other', 'command_shape'],
  ])('refuses %s atomically', (command, reason) => {
    input.params.command = command;
    refused(reason);
  });

  it('refuses nine existing operands atomically', () => {
    input.params.command = `rm -- ${files.map(file => `'${file}'`).join(' ')}`;
    refused('operand_count');
  });

  it.each(['directory', 'symlink', 'missing'])('refuses a %s operand after an eligible file atomically', shape => {
    const other = join(cwd, 'other');
    if (shape === 'directory') mkdirSync(other);
    if (shape === 'symlink') symlinkSync(files[1], other);
    input.params.command = `rm -- '${files[0]}' '${other}'`;
    refused('path_class:operand_2');
  });

  it('checks the bound filesystem policy for every operand', () => {
    writeFileSync(join(cwd, 'code-agent-policy.toml'), `[filesystem]\nwritable_paths = ["./**"]\ndenied_paths = ["${files[1]}"]\n`);
    input.policyEnforcer = getPolicyEnforcer(cwd);
    expect(input.policyEnforcer?.isActive).toBe(true);
    refused('path_policy:operand_2');
  });

  it('checks user path denies for every operand', () => {
    getPolicyEngine().loadUserRules({ deny: [`Edit(${files[1]})`] }, 'user-ui');
    refused('path_policy:operand_2');
  });

  it.each(['unattended_background', 'pty', 'unattended', 'write_fence', 'mode', 'sandboxed', 'aborted', 'eval_real_root', 'policy_unbound', 'approval_source'])(
    'keeps %s refused with exactly one reason log', condition => {
      if (condition === 'unattended_background') {
        input.params.run_in_background = true;
        getPermissionModeManager().markUnattendedSession('approved-rm-public-entry');
      }
      if (condition === 'pty') input.params.pty = true;
      if (condition === 'unattended') getPermissionModeManager().markUnattendedSession('approved-rm-public-entry');
      if (condition === 'write_fence') input.context.requiresOsWriteFence = true;
      if (condition === 'mode') getPermissionModeManager().setSessionMode('approved-rm-public-entry', 'bypassPermissions', true);
      if (condition === 'sandboxed') input.permissionRequest.details.sandbox = { applied: false };
      if (condition === 'aborted') input.abortSignal = AbortSignal.abort();
      if (condition === 'eval_real_root') process.env.CODE_AGENT_EVAL_REAL_ROOT = cwd;
      if (condition === 'policy_unbound') input.policyEnforcer = undefined;
      if (condition === 'approval_source') input.approvalSource = 'dev-auto-approve';
      refused(condition === 'unattended_background' ? 'unattended' : condition);
    },
  );
  describe('literal-path for loop around rm', () => {
    const loop = (body: string, items = `${'${F0}'} ${'${F1}'}`) => {
      const expandedItems = items.replace(/\$\{F([01])\}/g, (_match, index: string) =>
        index === '0' ? `'${files[0]}'` : `"${files[1]}"`,
      );
      input.params.command = `for f in ${expandedItems}; do\n${body}\ndone`;
    };

    it.each([
      'if rm -- "$f"; then echo "removed $f"; else echo "FAILED exit=$?"; fi',
      'echo "--- rm: $f"; rm -f -v -- "$f"; printf "rm_exit=%s" "$?"',
      'rm "$f"',
    ])('mints exactly the two literal files for body %#', (body) => {
      loop(body);
      expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(files.slice(0, 2));
      expect(logs.warn).not.toHaveBeenCalled();
      expect(logs.info).toHaveBeenCalledWith(expect.stringContaining('APPROVED_RM_GRANT_MINTED'));
    });

    it.each([
      ['rm -r "$f"', 'option'],
      ['rm -rf "$f"', 'option'],
      ['rm "$f" "${f}.bak"', 'literal_operand'],
      ['rm "${f}.bak"', 'literal_operand'],
      ['rm $f', 'expansion'],
      ['rm "$g"', 'literal_operand'],
      ['rm "$f"; touch "$f"', 'command_shape'],
      ['rm "$f"; cat "$f"', 'command_shape'],
      ['rm "$f" > out.txt', 'command_shape'],
    ])('refuses body %s with reason and a log line', (body, reason) => {
      loop(body);
      expect(approvedSingleFileRmGrantForToolApproval(input)).toBeUndefined();
      expect(logs.warn).toHaveBeenCalledTimes(1);
      expect(logs.warn).toHaveBeenCalledWith(expect.stringContaining(reason));
      expect(files.every(file => existsSync(file))).toBe(true);
    });

    it.each([
      ['/tmp/*.tmp'], ['relative.tmp'], ['"/tmp/a b.tmp"'], ['~/x.tmp'], ['$HOME/x.tmp'],
    ])('refuses non-literal loop item %s', (item) => {
      loop('rm "$f"', item);
      expect(approvedSingleFileRmGrantForToolApproval(input)).toBeUndefined();
      expect(logs.warn).toHaveBeenCalledTimes(1);
      expect(logs.warn).toHaveBeenCalledWith(expect.stringMatching(/loop_item|expansion/));
    });

    it('refuses a loop whose body has no rm, without claiming an rm refusal', () => {
      loop('echo "$f"');
      expect(approvedSingleFileRmGrantForToolApproval(input)).toBeUndefined();
      expect(logs.warn).not.toHaveBeenCalled();
    });
  });

  describe('post-delete existence check of exactly the approved files', () => {
    const SESSION = 'approved-rm-public-entry';
    const approveDelete = (command = `rm -v -- '${files[0]}' '${files[1]}'`) => {
      input.params.command = command;
      expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(files.slice(0, 2));
    };

    it.each([
      (f: string[]) => `test ! -e "${f[0]}" && echo gone`,
      (f: string[]) => `[ -e "${f[0]}" ] && echo STILL || echo GONE; ls -l ${f[1]} 2>&1; echo "exit=$?"`,
      (f: string[]) => `stat "${f[0]}"; test -f ${f[1]}`,
      (f: string[]) => `for p in ${f[0]} "${f[1]}"; do\n  if [ -e "$p" ]; then echo "STILL: $p"; ls -l "$p"; else echo "GONE: $p"; fi\ndone`,
      (f: string[]) => `for p in ${f[0]} "${f[1]}"; do if [ -e "$p" ]; then echo "STILL PRESENT: $p"; else echo "GONE: $p"; fi; done`,
    ])('answers %# without a card after the approved delete', (build) => {
      approveDelete();
      expect(isApprovedRmVerifyProbe(build(files), cwd, SESSION)).toBe(true);
      expect(logs.info).toHaveBeenCalledWith(expect.stringContaining('APPROVED_RM_VERIFY_EXEMPTION'));
    });

    it('answers the literal-path for loop without a card after the printf-suffix mint', () => {
      approveDelete(`rm -v -- '${files[0]}' '${files[1]}'; printf 'exit=%s\\n' "$?"`);
      const probe = `for p in '${files[0]}' '${files[1]}'; do\n  if [ -e "$p" ]; then echo "STILL: $p"; ls -l "$p"; else echo "GONE: $p"; fi\ndone`;
      expect(isApprovedRmVerifyProbe(probe, cwd, SESSION)).toBe(true);
      expect(logs.info).toHaveBeenCalledWith(expect.stringContaining('APPROVED_RM_VERIFY_EXEMPTION'));
    });

    it.each([
      (f: string[]) => `for p in ${f[0]} ${f[2]}; do test -e "$p"; done`,
      (_f: string[]) => `for p in ${join(cwd, '*.tmp')}; do test -e "$p"; done`,
      (_f: string[]) => 'for p in "$x"; do test -e "$p"; done',
      (f: string[]) => `for p in ${f[0]} ${f[1]}; do rm "$p"; done`,
    ])('keeps asking %#: unapproved path, glob, expansion, non-read-only body', (build) => {
      approveDelete(`rm -v -- '${files[0]}' '${files[1]}'; printf 'exit=%s\\n' "$?"`);
      expect(isApprovedRmVerifyProbe(build(files), cwd, SESSION)).toBe(false);
    });

    it.each([
      (f: string[]) => `ls -l ${f[2]}`,
      (f: string[]) => `test -e "${f[0]}" && cat "${f[0]}"`,
      (f: string[]) => `ls ${f[0]} > ${f[1]}`,
      (f: string[]) => `ls ${f[0]} $(printf x)`,
      (f: string[]) => `for p in ${f[0]}; do rm "$p"; done`,
      (f: string[]) => `for p in ${f[0]} ${f[2]}; do test -e "$p"; done`,
      (f: string[]) => `for p in ${f[0]}; do test -e "$q"; done`,
      (f: string[]) => `for p in ${f[0]}; do ls "$p" "$other"; done`,
      (f: string[]) => `while true; do test -e ${f[0]}; done`,
      (f: string[]) => `for p in ${f[0]}; do test -e "$p"; done < /etc/passwd`,
      (_f: string[]) => `ls ${join(cwd, '*.tmp')}`,
      (_f: string[]) => 'echo done',
    ])('keeps asking for %#: unrelated path, other program, redirect, expansion, loop, glob', (build) => {
      approveDelete();
      expect(isApprovedRmVerifyProbe(build(files), cwd, SESSION)).toBe(false);
    });

    it('a path not on the approved card is not covered: a probe on c alone or on a+c still asks', () => {
      approveDelete();
      expect(isApprovedRmVerifyProbe(`test -e ${files[2]}`, cwd, SESSION)).toBe(false);
      expect(isApprovedRmVerifyProbe(`ls -l ${files[0]} ${files[2]}`, cwd, SESSION)).toBe(false);
      expect(isApprovedRmVerifyProbe(`for p in ${files[0]} ${files[1]}; do test -e "$p"; done; ls -l ${files[2]}`, cwd, SESSION)).toBe(false);
    });

    it('does not answer for another session, before any approval, or after the window', () => {
      expect(isApprovedRmVerifyProbe(`test -e ${files[0]}`, cwd, SESSION)).toBe(false);
      approveDelete();
      expect(isApprovedRmVerifyProbe(`test -e ${files[0]}`, cwd, 'another-session')).toBe(false);
      expect(isApprovedRmVerifyProbe(`test -e ${files[0]}`, cwd, SESSION, Date.now() + 6 * 60 * 1000)).toBe(false);
    });

    it('does not loop over an approved path that word-splits (space) onto another path', () => {
      const spaced = join(cwd, 'cache dir.tmp');
      writeFileSync(spaced, 'x');
      input.params.command = `rm -- '${spaced}'`;
      expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(spaced);
      expect(isApprovedRmVerifyProbe(`for p in "${spaced}"; do ls -la $p; done`, cwd, SESSION)).toBe(false);
      expect(isApprovedRmVerifyProbe(`ls -la "${spaced}"`, cwd, SESSION)).toBe(true);
    });

    it('allows unquoted ~/ and double-quoted $HOME/ probes for approved files while rejecting quoted ~, unquoted/single-quoted $HOME, invalid HOME, shadowing, other $, and ..', () => {
      const homeFile = join(homedir(), `approved-rm-tilde-${process.pid}.tmp`);
      const otherHomeFile = join(homedir(), `approved-rm-other-${process.pid}.tmp`);
      writeFileSync(homeFile, 'x');
      writeFileSync(otherHomeFile, 'y');
      const originalHome = process.env.HOME;
      try {
        input.params.command = `rm -- '${files[0]}' '${homeFile}'`;
        expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual([files[0], homeFile]);
        const name = homeFile.slice(homedir().length + 1);
        const otherName = otherHomeFile.slice(homedir().length + 1);

        // Allowed: plain path, unquoted ~/, double-quoted "$HOME/", "${HOME}/", "$HOME"/, "${HOME}"/
        expect(isApprovedRmVerifyProbe(`test -e ${homeFile}`, cwd, SESSION)).toBe(true);
        expect(isApprovedRmVerifyProbe(`ls ~/${name}`, cwd, SESSION)).toBe(true);
        expect(isApprovedRmVerifyProbe(`test -e ~/${name} && echo STILL || echo GONE`, cwd, SESSION)).toBe(true);
        expect(isApprovedRmVerifyProbe(`if [ -e ~/${name} ]; then echo STILL; else echo GONE; fi`, cwd, SESSION)).toBe(true);
        expect(isApprovedRmVerifyProbe(`stat "$HOME/${name}"`, cwd, SESSION)).toBe(true);
        expect(isApprovedRmVerifyProbe(`ls -la "${'$'}{HOME}/${name}"`, cwd, SESSION)).toBe(true);
        expect(isApprovedRmVerifyProbe(`test -e "$HOME"/${name}`, cwd, SESSION)).toBe(true);
        expect(isApprovedRmVerifyProbe(`[ ! -e "${'$'}{HOME}"/${name} ] && echo GONE`, cwd, SESSION)).toBe(true);
        expect(isApprovedRmVerifyProbe(
          `for p in ${files[0]} ~/${name}; do if [ -e "$p" ]; then echo STILL; else echo GONE; fi; done`,
          cwd,
          SESSION,
        )).toBe(true);
        expect(isApprovedRmVerifyProbe(
          `for p in ${files[0]} "$HOME/${name}"; do test -e "$p" && echo STILL || echo GONE; done`,
          cwd,
          SESSION,
        )).toBe(true);
        expect(isApprovedRmVerifyProbe(
          `for p in ${files[0]} "${'$'}{HOME}/${name}"; do ls -la "$p"; done`,
          cwd,
          SESSION,
        )).toBe(true);
        expect(isApprovedRmVerifyProbe(
          `for p in ${files[0]} "$HOME"/${name}; do stat "$p"; done`,
          cwd,
          SESSION,
        )).toBe(true);

        // Preserved false assertions: quoted "~/${name}" and `..`
        expect(isApprovedRmVerifyProbe(`if [ -e "~/${name}" ]; then echo STILL; else echo GONE; fi`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`for p in "~/${name}"; do ls -l "$p"; done`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`[ -e /tmp/../${homeFile.slice(1)} ]`, cwd, SESSION)).toBe(false);

        // Every path-reading segment needs its own approved operand.
        expect.soft(isApprovedRmVerifyProbe(`ls ~/${name}; ls`, cwd, SESSION)).toBe(false);
        expect.soft(isApprovedRmVerifyProbe(`test -e ~/${name} && ls -la`, cwd, SESSION)).toBe(false);
        expect.soft(isApprovedRmVerifyProbe(`for f in ~/${name}; do ls "$f"; done; ls`, cwd, SESSION)).toBe(false);
        expect.soft(isApprovedRmVerifyProbe(`stat; ls ~/${name}`, cwd, SESSION)).toBe(false);
        expect.soft(isApprovedRmVerifyProbe(`ls ~/${name}; test -e`, cwd, SESSION)).toBe(false);
        expect.soft(isApprovedRmVerifyProbe(`ls ~/${name}; [ -e ]`, cwd, SESSION)).toBe(false);

        expect.soft(isApprovedRmVerifyProbe(`ls ~/${name}; ls -I ~/${name}`, cwd, SESSION)).toBe(false);
        expect.soft(isApprovedRmVerifyProbe(`ls ~/${name}; ls -laI ~/${name}`, cwd, SESSION)).toBe(false);
        expect.soft(isApprovedRmVerifyProbe(`ls ~/${name}; stat -f ~/${name}`, cwd, SESSION)).toBe(false);
        expect.soft(isApprovedRmVerifyProbe(`ls ~/${name}; ls -la ~/${name}`, cwd, SESSION)).toBe(true);

        expect(isApprovedRmVerifyProbe(`ls ~/${name}; ls -lu`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls -lu ~/${name}`, cwd, SESSION)).toBe(true);
        expect(logs.info).toHaveBeenLastCalledWith('APPROVED_RM_VERIFY_EXEMPTION {"pathOperands":1,"segments":1}');

        // Rejected: single-quoted/escaped/non-leading ~, unquoted/single-quoted $HOME, bare home, unapproved home path,
        // other $ vars, command substitution, globs, redirects, non-read-only, .. segments, and HOME/env loop shadowing
        expect(isApprovedRmVerifyProbe(`ls '~/${name}'`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls \\~/${name}`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls ""~/${name}`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls $HOME/${name}`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls ${'$'}{HOME}/${name}`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls '$HOME/${name}'`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls '${'$'}{HOME}/${name}'`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls "\\$HOME/${name}"`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe('ls ~', cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe('ls ~/', cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe('ls "$HOME"', cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe('ls "$HOME/"', cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe('ls "${HOME}/"', cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe('ls "$HOME"/', cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls ~/${otherName}`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls "$HOME/${otherName}"`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`test -e ~/${name} && echo "$HOME/${otherName}"`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls "$USER/${name}"`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls "$HOME/$USER"`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls "$HOME/$(id)"`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls ~/../${name}`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls "$HOME/../${name}"`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls "$HOME/sub/../${name}"`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls ~/*.tmp`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls "$HOME/*.tmp"`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls ~/${name} > /tmp/out`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`cat ~/${name}`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`test ~/${name}`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`[ ~/${name} ]`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`for HOME in ${files[0]}; do test -e "$HOME"; done`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`for PATH in ${files[0]}; do test -e "$PATH"; done`, cwd, SESSION)).toBe(false);

        // Rejected: invalid HOME env (unset, relative, disallowed control char, or glob metacharacters)
        delete process.env.HOME;
        expect(isApprovedRmVerifyProbe(`ls ~/${name}`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls "$HOME/${name}"`, cwd, SESSION)).toBe(false);
        process.env.HOME = 'relative/home';
        expect(isApprovedRmVerifyProbe(`ls ~/${name}`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls "$HOME/${name}"`, cwd, SESSION)).toBe(false);
        process.env.HOME = `${originalHome ?? homedir()}\x07evil`;
        expect(isApprovedRmVerifyProbe(`ls "$HOME/${name}"`, cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls ~/${name}`, cwd, SESSION)).toBe(false);

        // Rejected: HOME containing glob metacharacters (* ? [ ]) must not auto-approve ~/ or "$HOME/" probes
        const globHome = join(cwd, 'b[ab]');
        mkdirSync(globHome, { recursive: true });
        const globHomeFile = join(globHome, 'target.tmp');
        writeFileSync(globHomeFile, 'g');
        process.env.HOME = globHome;
        input.params.command = 'rm -- "$HOME/target.tmp"';
        expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(globHomeFile);
        expect(isApprovedRmVerifyProbe('ls ~/target.tmp', cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe('stat ~/target.tmp', cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe('test -e ~/target.tmp', cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe('ls "$HOME/target.tmp"', cwd, SESSION)).toBe(false);

        // Rejected in `for` list when expanded HOME path contains whitespace (word-splitting risk),
        // while single-operand quoted/tilde probe still allows it.
        const spacedHome = join(cwd, 'home with space');
        mkdirSync(spacedHome, { recursive: true });
        const spacedHomeFile = join(spacedHome, 'target.tmp');
        writeFileSync(spacedHomeFile, 'z');
        process.env.HOME = spacedHome;
        input.params.command = `rm -- '${spacedHomeFile}'`;
        expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual(spacedHomeFile);
        expect(isApprovedRmVerifyProbe('ls ~/target.tmp', cwd, SESSION)).toBe(true);
        expect(isApprovedRmVerifyProbe('ls "$HOME/target.tmp"', cwd, SESSION)).toBe(true);
        expect(isApprovedRmVerifyProbe('for p in ~/target.tmp; do ls $p; done', cwd, SESSION)).toBe(false);
        expect(isApprovedRmVerifyProbe('for p in "$HOME/target.tmp"; do ls $p; done', cwd, SESSION)).toBe(false);
      } finally {
        if (originalHome === undefined) delete process.env.HOME;
        else process.env.HOME = originalHome;
        rmSync(homeFile, { force: true });
        rmSync(otherHomeFile, { force: true });
      }
    });

    it('ToolExecutor.execute auto-approves ~/ and "$HOME/" post-delete probes via approved-rm-verify-probe without a second approval card', async () => {
      const homeFile = join(homedir(), `approved-rm-exec-probe-${process.pid}.tmp`);
      writeFileSync(homeFile, 'x');
      const requestPermission = vi.fn(async () => true);
      const resolver = getToolResolver();
      const getDefSpy = vi.spyOn(resolver, 'getDefinition').mockReturnValue({
        name: 'Bash',
        description: 'Run shell command',
        inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
        outputSchema: { type: 'object', properties: { output: { type: 'string' } } },
        requiresPermission: true,
        permissionLevel: 'execute',
      });
      const execSpy = vi.spyOn(resolver, 'execute').mockResolvedValue({ success: true, output: 'GONE' });
      try {
        resetDecisionHistory();
        input.params.command = `rm -- '${files[0]}' '${homeFile}'`;
        expect(approvedSingleFileRmGrantForToolApproval(input)).toEqual([files[0], homeFile]);
        const name = homeFile.slice(homedir().length + 1);
        const executor = new ToolExecutor({
          workingDirectory: cwd,
          requestPermission,
        });

        const probeCmd = `for p in ${files[0]} "$HOME/${name}"; do if [ -e "$p" ]; then echo STILL; else echo GONE; fi; done`;
        const res1 = await executor.execute('Bash', { command: probeCmd }, { sessionId: SESSION });
        expect(res1.success).toBe(true);

        const tildeCmd = `if [ -e ~/${name} ]; then echo STILL; else echo GONE; fi`;
        const res2 = await executor.execute('Bash', { command: tildeCmd }, { sessionId: SESSION });
        expect(res2.success).toBe(true);

        const bracedCmd = `if [ -e "${'$'}{HOME}/${name}" ]; then echo STILL; else echo GONE; fi`;
        const res3 = await executor.execute('Bash', { command: bracedCmd }, { sessionId: SESSION });
        expect(res3.success).toBe(true);

        expect(requestPermission).not.toHaveBeenCalled();
        const reasons = getDecisionHistory().getAll().map((entry) => entry.reason);
        expect(reasons.filter((r) => r === 'approved-rm-verify-probe')).toHaveLength(3);
      } finally {
        getDefSpy.mockRestore();
        execSpy.mockRestore();
        resetDecisionHistory();
        rmSync(homeFile, { force: true });
      }
    });

    it('does not mix files approved across two separate grants in the same session within the verify window', async () => {
      const homeFile = join(homedir(), `approved-rm-batch2-${process.pid}.tmp`);
      writeFileSync(homeFile, 'b2');
      const requestPermission = vi.fn(async () => true);
      const resolver = getToolResolver();
      const getDefSpy = vi.spyOn(resolver, 'getDefinition').mockReturnValue({
        name: 'Bash',
        description: 'Run shell command',
        inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
        outputSchema: { type: 'object', properties: { output: { type: 'string' } } },
        requiresPermission: true,
        permissionLevel: 'execute',
      });
      const execSpy = vi.spyOn(resolver, 'execute').mockResolvedValue({ success: true, output: 'GONE' });
      try {
        resetDecisionHistory();
        const batchSession = `${SESSION}-separate-batches`;
        getPermissionModeManager().setSessionMode(batchSession, 'default', true);
        const batchInput = { ...input, sessionId: batchSession };

        // Grant #1: files[0] only
        batchInput.params = { command: `rm -- '${files[0]}'` };
        expect(approvedSingleFileRmGrantForToolApproval(batchInput)).toEqual(files[0]);

        // Grant #2 (same session, within 5-minute window): homeFile only
        batchInput.params = { command: `rm -- '${homeFile}'` };
        expect(approvedSingleFileRmGrantForToolApproval(batchInput)).toEqual(homeFile);

        const name = homeFile.slice(homedir().length + 1);

        // Single-grant probes still match their own grant
        expect(isApprovedRmVerifyProbe(`test -e ${files[0]}`, cwd, batchSession)).toBe(true);
        expect(isApprovedRmVerifyProbe(`ls ~/${name}`, cwd, batchSession)).toBe(true);
        expect(isApprovedRmVerifyProbe(`stat "$HOME/${name}"`, cwd, batchSession)).toBe(true);

        // Cross-grant probes combining Grant #1 + Grant #2 must be rejected
        expect(isApprovedRmVerifyProbe(`ls -l ${files[0]} ${homeFile}`, cwd, batchSession)).toBe(false);
        expect(isApprovedRmVerifyProbe(`ls -l ${files[0]} ~/${name}`, cwd, batchSession)).toBe(false);
        expect(isApprovedRmVerifyProbe(`for p in ${files[0]} "$HOME/${name}"; do test -e "$p"; done`, cwd, batchSession)).toBe(false);
        expect(isApprovedRmVerifyProbe(`test -e ${files[0]} && ls "${'$'}{HOME}/${name}"`, cwd, batchSession)).toBe(false);

        // Production entry: the cross-grant probe gets no rm-verify pass; it runs as an ordinary sandbox-only command
        const executor = new ToolExecutor({
          workingDirectory: cwd,
          requestPermission,
        });
        const crossBatchCmd = `for p in ${files[0]} ~/${name}; do test -e "$p"; done`;
        await executor.execute('Bash', { command: crossBatchCmd }, { sessionId: batchSession });
        const reasons = getDecisionHistory().getAll().map((entry) => entry.reason);
        expect(requestPermission).toHaveBeenCalledTimes(process.platform === 'darwin' && isOsWriteFenceAvailable() ? 0 : 1);
        expect(reasons).not.toContain('approved-rm-verify-probe');
      } finally {
        getDefSpy.mockRestore();
        execSpy.mockRestore();
        resetDecisionHistory();
        rmSync(homeFile, { force: true });
      }
    });

    it('does not remember files when the approval is refused', () => {
      input.params.command = `rm -rf ${files[0]}`;
      expect(approvedSingleFileRmGrantForToolApproval(input)).toBeUndefined();
      expect(isApprovedRmVerifyProbe(`test -e ${files[0]}`, cwd, SESSION)).toBe(false);
    });
  });
});
