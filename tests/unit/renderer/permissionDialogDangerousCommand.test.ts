import { describe, expect, it } from 'vitest';
import { isDangerousCommand } from '../../../src/renderer/components/PermissionDialog/utils';

const RM_FLAG_FORMS = [
  '-R', '-r', '-f', '-rf', '-fr', '-Rf', '--recursive', '--force', '-r -f', '-- -rf',
];
const RM_OPERANDS = ['x', '/tmp/x', '~/x', ''];
const rmVariants = RM_FLAG_FORMS.flatMap((flags) =>
  RM_OPERANDS.map((operand) => `rm ${flags} ${operand}`.trimEnd()),
);

describe('PermissionDialog isDangerousCommand rm flag variants', () => {
  it.each(rmVariants)('dangerous: %s', (command) => {
    expect(isDangerousCommand(command)).toBe(true);
  });

  it('dangerous: bare rm -rf', () => {
    expect(isDangerousCommand('rm -rf')).toBe(true);
  });

  it.each(['sudo rm a', 'rm --no-preserve-root /', 'rm -r /', 'rm -rf x', 'mkfs.ext4 /dev/sda', 'DROP TABLE t'])(
    'no narrowing: %s',
    (command) => {
      expect(isDangerousCommand(command)).toBe(true);
    },
  );

  it.each(['rm file.txt', 'grep -rn rm', 'docker rm', '', undefined])('not flagged: %s', (command) => {
    expect(isDangerousCommand(command)).toBe(false);
  });

  // 展开 / 通配粘在 flag 或 rm 上：旧 /rm\s+-rf/i 按子串判危险，换成共享判定后不许漏
  it.each([
    'rm -rf{,} ./build',
    'rm -rf$empty ./build',
    'rm -rf"$empty" ./build',
    'rm -rf$(true) ./build',
    'rm -v -rf{,} ./build',
    'rm ./build --force{,}',
    '${x}rm -rf ./build',
    '$(true)rm -rf ./build',
    'grm -rf ./build',
  ])('dangerous with glued expansion: %s', (command) => {
    expect(isDangerousCommand(command)).toBe(true);
  });

  it('no narrowing vs the replaced /rm\\s+-rf/i on glued shapes', () => {
    const replaced = /rm\s+-rf/i;
    const heads = ['rm', 'sudo rm', '/bin/rm', '\\rm', 'grm', '${x}rm', '{,}rm', '$(true)rm', '"$x"rm', '/bin/*rm', 'xargs rm'];
    const flags = ['-rf', '-RF', '-Rf', '-rfv'];
    const glued = ['', '{,}', '$x', '"$x"', '${x}', '$(true)', '`true`', '*', '?', '.', '1'];
    const operands = ['', ' ./build', ' /'];
    const corpus = heads.flatMap((head) => flags.flatMap((flag) => glued.flatMap((tail) =>
      operands.map((operand) => `${head} ${flag}${tail}${operand}`))));
    const narrowed = corpus
      .filter((command) => replaced.test(command))
      .filter((command) => !isDangerousCommand(command));
    expect(narrowed).toEqual([]);
  });
});
